import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type {
  MeetingAlertCategory,
  MeetingAlertPayload,
  MeetingMonitorState,
  MeetingPlatform,
  MeetingSensitivity,
  MeetingTargetSummary,
} from './contracts.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_MESSAGE_BYTES = 1024 * 1024;
const MAX_FRAME_DECODED_BYTES = 512 * 1024;
const MAX_FRAME_BASE64_CHARS = Math.ceil(MAX_FRAME_DECODED_BYTES / 3) * 4;
const MAX_ACTIVE_TARGETS = 3;
const MAX_RECENT_ALERTS = 20;
const WORKER_REQUEST_TIMEOUT_MS = 30_000;

const VALID_PLATFORMS = new Set<MeetingPlatform>(['google_meet', 'zoom_web', 'generic']);
const EXTENSION_ORIGIN_RE = /^(?:chrome-extension|edge-extension):\/\/[^\s]+$/i;

export interface MeetingBridgeOptions {
  pythonPath: string;
  workerScript: string;
  onState: (state: MeetingMonitorState) => void;
  onAlert: (alert: MeetingAlertPayload) => void;
  onSaveRequest?: (alert: MeetingAlertPayload, caseId?: string) => Promise<{ caseId: string; evidenceId: string }>;
  requestTimeoutMs?: number;
}

interface TargetEntry {
  key: string;
  sessionId: string;
  targetId: string;
  participantLabel: string;
  platform: MeetingPlatform;
  status: MeetingTargetSummary['status'];
  note?: string;
  owner: ClientConnection;
  inFlight: boolean;
  pendingFrame: { client: ClientConnection; req: Record<string, unknown> } | null;
}

interface WorkerPendingRequest {
  req: Record<string, unknown>;
  resolve: (resp: Record<string, unknown>) => void;
  reject: (err: Error) => void;
}

interface ClientConnection {
  socket: Duplex;
  closed: boolean;
  buffer: Buffer;
  fragmentOpcode: number | null;
  fragments: Buffer[];
  fragmentBytes: number;
  sendJson: (payload: unknown) => void;
  closeWithCode: (code: number, reason?: string) => void;
}

function targetKey(sessionId: string, targetId: string): string {
  return `${sessionId}\0${targetId}`;
}

function decodedBase64Length(cleaned: string): number {
  let padding = 0;
  if (cleaned.endsWith('==')) padding = 2;
  else if (cleaned.endsWith('=')) padding = 1;
  return Math.floor((cleaned.length * 3) / 4) - padding;
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeCloseFrame(code: number, reason = ''): Buffer {
  const reasonBuf = reason ? Buffer.from(reason, 'utf8').subarray(0, 123) : Buffer.alloc(0);
  const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  if (reasonBuf.length > 0) reasonBuf.copy(payload, 2);
  return encodeWsFrame(0x8, payload);
}

function extractBearerToken(req: IncomingMessage, url: URL): { token: string | null; subprotocol: string | null } {
  const rawProto = req.headers['sec-websocket-protocol'];
  const protoHeader = Array.isArray(rawProto) ? rawProto.join(',') : rawProto || '';
  const protocols = protoHeader
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const subprotocol = protocols.includes('kaldrishti.v1') ? 'kaldrishti.v1' : protocols[0] || null;

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match && match[1].trim()) {
      return { token: match[1].trim(), subprotocol };
    }
  }

  const queryToken = url.searchParams.get('token');
  if (queryToken && queryToken.trim()) {
    return { token: queryToken.trim(), subprotocol };
  }

  for (const proto of protocols) {
    if (proto.startsWith('token.') && proto.length > 6) {
      return { token: proto.slice(6), subprotocol };
    }
  }

  return { token: null, subprotocol };
}

/**
 * Main-process loopback WebSocket bridge and supervised Python meeting triage worker host.
 */
export class MeetingBridgeService {
  private readonly options: MeetingBridgeOptions;
  private readonly requestTimeoutMs: number;
  private server: Server | null = null;
  private worker: ChildProcessWithoutNullStreams | null = null;
  private workerRestartPromise: Promise<void> | null = null;
  private workerStdoutBuffer = '';
  private workerQueue: WorkerPendingRequest[] = [];
  private workerActive: WorkerPendingRequest | null = null;
  private workerTimer: NodeJS.Timeout | null = null;
  private clients = new Set<ClientConnection>();
  private activeSockets = new Set<Duplex>();
  private targets = new Map<string, TargetEntry>();
  private recentAlerts: MeetingAlertPayload[] = [];
  private tokenHash: Buffer | null = null;
  private sensitivity: MeetingSensitivity = 'balanced';
  private useGpu = false;
  private boundPort = 0;
  private status: MeetingMonitorState['status'] = 'stopped';
  private provider = 'initializing';
  private degraded = false;
  private stopping = false;

  constructor(options: MeetingBridgeOptions) {
    this.options = options;
    const rawTimeout = options.requestTimeoutMs;
    this.requestTimeoutMs =
      typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
        ? Math.trunc(rawTimeout)
        : WORKER_REQUEST_TIMEOUT_MS;
  }

  /** Returns an immutable snapshot of the current monitor state. */
  state(): MeetingMonitorState {
    const activeTargets: MeetingTargetSummary[] = [];
    for (const entry of this.targets.values()) {
      activeTargets.push({
        sessionId: entry.sessionId,
        targetId: entry.targetId,
        participantLabel: entry.participantLabel,
        platform: entry.platform,
        status: entry.status,
        ...(entry.note !== undefined ? { note: entry.note } : {}),
      });
    }
    return {
      status: this.status,
      port: this.boundPort,
      hasToken: this.tokenHash !== null && this.tokenHash.length > 0,
      provider: this.provider,
      degraded: this.degraded,
      sensitivity: this.sensitivity,
      activeTargets,
      recentAlerts: this.recentAlerts.map((a) => ({ ...a, regionBox: { ...a.regionBox }, modelVersions: { ...a.modelVersions } })),
    };
  }

  /** Starts the loopback WebSocket bridge on 127.0.0.1 and spawns the supervised Python worker. */
  async start(port: number, tokenHash: Buffer, sensitivity: MeetingSensitivity, useGpu = false): Promise<number> {
    if (this.server || this.worker) {
      await this.stop();
    }

    this.stopping = false;
    this.tokenHash = Buffer.from(tokenHash);
    this.sensitivity = sensitivity;
    this.useGpu = useGpu;
    this.provider = 'initializing';
    this.degraded = false;
    this.recentAlerts = [];
    this.targets.clear();

    try {
      await this.spawnWorker();
      const actualPort = await this.startHttpServer(port);
      this.boundPort = actualPort;
      this.status = 'listening';
      this.emitState();

      // Configure worker sensitivity/GPU and probe provider without blocking start() on mock workers.
      void this.enqueueWorkerRequest({ op: 'set_config', sensitivity: this.sensitivity, useGpu: this.useGpu })
        .then((resp) => this.applyProviderStatus(resp))
        .catch(() => {});
      void this.enqueueWorkerRequest({ op: 'ping' })
        .then((resp) => this.applyProviderStatus(resp))
        .catch(() => {});

      return actualPort;
    } catch (err) {
      await this.stop();
      throw err;
    }
  }

  /** Closes all WebSocket connections, stops the HTTP server, and terminates the Python worker cleanly. */
  async stop(): Promise<void> {
    this.stopping = true;

    if (this.workerTimer) {
      clearTimeout(this.workerTimer);
      this.workerTimer = null;
    }

    const closeErr = new Error('Meeting bridge stopped.');
    if (this.workerActive) {
      this.workerActive.reject(closeErr);
      this.workerActive = null;
    }
    while (this.workerQueue.length > 0) {
      this.workerQueue.shift()?.reject(closeErr);
    }

    for (const client of Array.from(this.clients)) {
      client.closeWithCode(1001, 'Bridge stopping');
    }
    this.clients.clear();
    for (const sock of Array.from(this.activeSockets)) {
      try {
        sock.destroy();
      } catch {}
    }
    this.activeSockets.clear();
    this.targets.clear();

    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 500);
        try {
          server.closeAllConnections?.();
          server.close(done);
        } catch {
          done();
        }
      });
    }

    await this.terminateWorker();

    this.boundPort = 0;
    this.tokenHash = null;
    this.status = 'stopped';
    this.emitState();
  }

  /** Updates the active token SHA-256 hash and immediately closes existing sockets with close code 4401. */
  rotateToken(newTokenHash: Buffer): void {
    this.tokenHash = Buffer.from(newTokenHash);
    for (const client of Array.from(this.clients)) {
      client.closeWithCode(4401, 'Token rotated');
      this.detachClient(client);
    }
    if (this.server && this.status !== 'stopped') {
      this.status = this.clients.size > 0 ? 'connected' : 'listening';
    }
    this.emitState();
  }

  /** Updates sensitivity and optional GPU flag on the running worker. */
  setSensitivity(sensitivity: MeetingSensitivity, useGpu?: boolean): void {
    this.sensitivity = sensitivity;
    if (useGpu !== undefined) {
      this.useGpu = useGpu;
    }
    if (this.worker) {
      const payload: Record<string, unknown> = { op: 'set_config', sensitivity: this.sensitivity };
      if (useGpu !== undefined) {
        payload.useGpu = this.useGpu;
      }
      void this.enqueueWorkerRequest(payload)
        .then((resp) => this.applyProviderStatus(resp))
        .catch(() => {});
    }
    this.emitState();
  }

  /** Forwards alert dismissal to the Python worker and updates recentAlerts / target status. */
  dismissAlert(sessionId: string, targetId: string, category: MeetingAlertCategory): void {
    this.recentAlerts = this.recentAlerts.filter(
      (a) => !(a.sessionId === sessionId && a.targetId === targetId && a.category === category),
    );
    const entry = this.targets.get(targetKey(sessionId, targetId));
    if (entry) {
      this.recomputeTargetStatus(entry);
    }
    if (this.worker) {
      void this.enqueueWorkerRequest({ op: 'dismiss', sessionId, targetId, category }).catch(() => {});
    }
    this.emitState();
  }

  private emitState(): void {
    this.options.onState(this.state());
  }

  private applyProviderStatus(resp: Record<string, unknown>): void {
    let changed = false;
    if (typeof resp.provider === 'string' && resp.provider && resp.provider !== this.provider) {
      this.provider = resp.provider;
      changed = true;
    }
    if (typeof resp.degraded === 'boolean' && resp.degraded !== this.degraded) {
      this.degraded = resp.degraded;
      changed = true;
    }
    if (changed) {
      this.emitState();
    }
  }

  private recomputeTargetStatus(entry: TargetEntry): void {
    const remaining = this.recentAlerts.filter(
      (a) => a.sessionId === entry.sessionId && a.targetId === entry.targetId,
    );
    if (remaining.some((a) => a.severity === 'high')) {
      entry.status = 'high';
    } else if (remaining.length > 0) {
      entry.status = 'attention';
    } else {
      entry.status = 'monitoring';
      entry.note = undefined;
    }
  }

  private async spawnWorker(): Promise<void> {
    const prefix = this.options.pythonPath === 'py' ? ['-3'] : [];
    const child = spawn(this.options.pythonPath, [...prefix, '-s', '-B', '-u', this.options.workerScript], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1',
        HF_HUB_DISABLE_TELEMETRY: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONNOUSERSITE: '1',
      },
    });

    this.worker = child;
    this.workerStdoutBuffer = '';

    await new Promise<void>((resolve, reject) => {
      const onSpawn = () => {
        child.off('error', onEarlyError);
        resolve();
      };
      const onEarlyError = (err: Error) => {
        child.off('spawn', onSpawn);
        this.worker = null;
        reject(err);
      };
      child.once('spawn', onSpawn);
      child.once('error', onEarlyError);
    });

    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8').on('data', () => {});
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => this.onWorkerStdout(child, chunk));
    child.once('exit', () => this.onWorkerExit(child));
  }

  private onWorkerStdout(child: ChildProcessWithoutNullStreams, chunk: string): void {
    if (this.worker !== child) return;
    this.workerStdoutBuffer += chunk;
    while (this.worker === child) {
      const nl = this.workerStdoutBuffer.indexOf('\n');
      if (nl < 0) break;
      const line = this.workerStdoutBuffer.slice(0, nl).replace(/\r$/, '').trim();
      this.workerStdoutBuffer = this.workerStdoutBuffer.slice(nl + 1);
      if (!line) continue;

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        parsed = { op: 'error', error: 'Invalid JSON line from meeting worker.' };
      }

      if (this.workerTimer) {
        clearTimeout(this.workerTimer);
        this.workerTimer = null;
      }
      const active = this.workerActive;
      this.workerActive = null;
      active?.resolve(parsed);
      this.pumpWorkerQueue();
    }
  }

  private onWorkerExit(child: ChildProcessWithoutNullStreams): void {
    if (this.worker !== child) return;
    this.worker = null;

    if (this.workerTimer) {
      clearTimeout(this.workerTimer);
      this.workerTimer = null;
    }

    const err = new Error('Meeting triage worker exited unexpectedly.');
    if (this.workerActive) {
      this.workerActive.reject(err);
      this.workerActive = null;
    }
    while (this.workerQueue.length > 0) {
      this.workerQueue.shift()?.reject(err);
    }

    for (const entry of this.targets.values()) {
      entry.inFlight = false;
      entry.pendingFrame = null;
    }

    if (!this.stopping) {
      this.degraded = true;
      this.provider = 'unavailable';
      this.emitState();
    }
  }

  private enqueueWorkerRequest(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.stopping || (!this.worker && !this.workerRestartPromise)) {
      return Promise.reject(new Error('Meeting triage worker is not running.'));
    }
    return new Promise((resolve, reject) => {
      this.workerQueue.push({ req, resolve, reject });
      this.pumpWorkerQueue();
    });
  }

  private pumpWorkerQueue(): void {
    if (this.workerActive || !this.worker || this.workerRestartPromise || this.stopping) return;
    const next = this.workerQueue.shift();
    if (!next) return;

    const currentWorker = this.worker;
    this.workerActive = next;
    this.workerTimer = setTimeout(() => {
      if (this.workerActive === next) {
        this.workerTimer = null;
        this.workerActive = null;
        next.reject(new Error('Meeting triage worker request timed out.'));
        void this.restartStalledWorker(currentWorker);
      }
    }, this.requestTimeoutMs);
    this.workerTimer.unref?.();

    try {
      currentWorker.stdin.write(`${JSON.stringify(next.req)}\n`);
    } catch (err) {
      if (this.workerTimer) {
        clearTimeout(this.workerTimer);
        this.workerTimer = null;
      }
      this.workerActive = null;
      next.reject(err instanceof Error ? err : new Error(String(err)));
      this.pumpWorkerQueue();
    }
  }

  private restartStalledWorker(stalled: ChildProcessWithoutNullStreams): Promise<void> {
    if (this.workerRestartPromise) return this.workerRestartPromise;
    if (this.worker === stalled) {
      this.worker = null;
      this.workerStdoutBuffer = '';
    }

    const restart = (async () => {
      await this.terminateChild(stalled, 0);
      if (this.stopping) return;

      try {
        await this.spawnWorker();
        if (this.stopping) {
          const spawned = this.worker;
          this.worker = null;
          if (spawned) await this.terminateChild(spawned, 0);
          return;
        }
        // Re-apply sensitivity/GPU configuration before draining any queued requests.
        this.workerQueue.unshift({
          req: { op: 'set_config', sensitivity: this.sensitivity, useGpu: this.useGpu },
          resolve: (resp) => this.applyProviderStatus(resp),
          reject: () => {},
        });
      } catch {
        const err = new Error('Meeting triage worker failed to restart after timeout.');
        while (this.workerQueue.length > 0) {
          this.workerQueue.shift()?.reject(err);
        }
        if (!this.stopping) {
          this.degraded = true;
          this.provider = 'unavailable';
          this.emitState();
        }
      }
    })().finally(() => {
      if (this.workerRestartPromise === restart) {
        this.workerRestartPromise = null;
      }
      this.pumpWorkerQueue();
    });

    this.workerRestartPromise = restart;
    return restart;
  }

  private async terminateWorker(): Promise<void> {
    const child = this.worker;
    this.worker = null;
    if (this.workerRestartPromise) {
      await this.workerRestartPromise.catch(() => {});
    }
    if (!child) return;
    await this.terminateChild(child, 500);
  }

  private async terminateChild(child: ChildProcessWithoutNullStreams, graceMs: number): Promise<void> {
    if (child.exitCode !== null || child.killed) return;

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(graceTimer);
        clearTimeout(forceTimer);
        resolve();
      };

      child.once('exit', done);
      try {
        child.stdin.end();
      } catch {}

      const killNow = () => {
        if (child.exitCode !== null) {
          done();
          return;
        }
        if (process.platform === 'win32' && child.pid) {
          execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => {
            try {
              if (child.exitCode === null) child.kill('SIGKILL');
            } catch {}
            done();
          });
        } else {
          try {
            child.kill('SIGTERM');
          } catch {}
        }
      };

      const graceTimer = setTimeout(killNow, graceMs);

      const forceTimer = setTimeout(() => {
        try {
          if (child.exitCode === null) child.kill('SIGKILL');
        } catch {}
        done();
      }, 3000);
    });
  }

  private startHttpServer(port: number): Promise<number> {
    const server = http.createServer((_req, res) => {
      res.writeHead(426, { Connection: 'close', 'Content-Type': 'text/plain' });
      res.end('Upgrade Required');
    });

    server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });

    this.server = server;
    return new Promise<number>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed to resolve bound loopback port.'));
          return;
        }
        resolve(addr.port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const rejectHttp = (statusLine: string) => {
      try {
        socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
      } catch {}
      socket.destroy();
    };

    if (this.stopping) {
      rejectHttp('503 Service Unavailable');
      return;
    }

    if (req.method !== 'GET') {
      rejectHttp('405 Method Not Allowed');
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      rejectHttp('400 Bad Request');
      return;
    }

    if (url.pathname !== '/ws' && url.pathname !== '/') {
      rejectHttp('404 Not Found');
      return;
    }

    const rawOrigin = req.headers.origin;
    const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
    if (!origin || !EXTENSION_ORIGIN_RE.test(origin.trim())) {
      rejectHttp('403 Forbidden');
      return;
    }

    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    const wsKey = req.headers['sec-websocket-key'];
    if (upgrade !== 'websocket' || typeof wsKey !== 'string' || !wsKey.trim()) {
      rejectHttp('400 Bad Request');
      return;
    }

    const { token, subprotocol } = extractBearerToken(req, url);
    let authorized = false;
    if (token && this.tokenHash) {
      const candidateHash = createHash('sha256').update(token, 'utf8').digest();
      authorized = candidateHash.length === this.tokenHash.length && timingSafeEqual(candidateHash, this.tokenHash);
    }

    const acceptKey = createHash('sha1').update(`${wsKey.trim()}${WS_GUID}`, 'utf8').digest('base64');
    const responseHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
    ];
    if (subprotocol) {
      responseHeaders.push(`Sec-WebSocket-Protocol: ${subprotocol}`);
    }

    try {
      socket.write(`${responseHeaders.join('\r\n')}\r\n\r\n`);
    } catch {
      socket.destroy();
      return;
    }

    if (!authorized) {
      try {
        socket.write(encodeCloseFrame(4401, 'Unauthorized'));
        socket.end();
      } catch {
        socket.destroy();
      }
      return;
    }

    this.attachClient(socket, head);
  }

  private attachClient(socket: Duplex, head: Buffer): void {
    const netSocket = socket as Duplex & { setNoDelay?: (noDelay?: boolean) => void };
    netSocket.setNoDelay?.(true);

    const client: ClientConnection = {
      socket,
      closed: false,
      buffer: head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0),
      fragmentOpcode: null,
      fragments: [],
      fragmentBytes: 0,
      sendJson: (payload: unknown) => {
        if (client.closed) return;
        try {
          socket.write(encodeWsFrame(0x1, Buffer.from(JSON.stringify(payload), 'utf8')));
        } catch {}
      },
      closeWithCode: (code: number, reason = '') => {
        if (client.closed) return;
        client.closed = true;
        try {
          socket.write(encodeCloseFrame(code, reason));
          socket.end();
        } catch {
          socket.destroy();
          return;
        }
        const destroyTimer = setTimeout(() => {
          try {
            if (!socket.destroyed) socket.destroy();
          } catch {}
        }, 150);
        destroyTimer.unref?.();
      },
    };

    this.activeSockets.add(socket);
    this.clients.add(client);
    this.status = 'connected';
    this.emitState();

    socket.on('data', (chunk: Buffer) => {
      client.buffer = Buffer.concat([client.buffer, chunk]);
      this.consumeClientFrames(client);
    });

    const cleanup = () => {
      this.activeSockets.delete(socket);
      client.closed = true;
      this.detachClient(client);
    };
    socket.once('close', cleanup);
    socket.once('error', cleanup);

    if (client.buffer.length > 0) {
      this.consumeClientFrames(client);
    }
  }

  private detachClient(client: ClientConnection): void {
    if (!this.clients.delete(client)) return;

    const removedEntries: Array<{ sessionId: string; targetId: string }> = [];
    for (const [key, entry] of Array.from(this.targets.entries())) {
      if (entry.owner === client) {
        entry.pendingFrame = null;
        this.targets.delete(key);
        removedEntries.push({ sessionId: entry.sessionId, targetId: entry.targetId });
      }
    }

    for (const { sessionId, targetId } of removedEntries) {
      this.notifyWorkerRemoveTarget(sessionId, targetId);
    }

    const removedTargets = removedEntries.length > 0;
    if (this.server && this.status !== 'stopped') {
      const nextStatus: MeetingMonitorState['status'] = this.clients.size > 0 ? 'connected' : 'listening';
      if (nextStatus !== this.status || removedTargets) {
        this.status = nextStatus;
        this.emitState();
      }
    } else if (removedTargets) {
      this.emitState();
    }
  }

  private notifyWorkerRemoveTarget(sessionId: string, targetId: string): void {
    if (this.stopping || (!this.worker && !this.workerRestartPromise)) return;
    void this.enqueueWorkerRequest({ op: 'remove_target', sessionId, targetId }).catch(() => {});
  }

  private consumeClientFrames(client: ClientConnection): void {
    while (!client.closed && client.buffer.length >= 2) {
      const b0 = client.buffer[0];
      const b1 = client.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0 || !masked) {
        client.closeWithCode(1002, 'Protocol error');
        this.detachClient(client);
        return;
      }

      if (payloadLen === 126) {
        if (client.buffer.length < 4) return;
        payloadLen = client.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (client.buffer.length < 10) return;
        const bigLen = client.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_MESSAGE_BYTES)) {
          client.closeWithCode(1009, 'Message too large');
          this.detachClient(client);
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (opcode >= 0x8) {
        if (!fin || payloadLen > 125) {
          client.closeWithCode(1002, 'Invalid control frame');
          this.detachClient(client);
          return;
        }
      } else if (payloadLen > MAX_WS_MESSAGE_BYTES || client.fragmentBytes + payloadLen > MAX_WS_MESSAGE_BYTES) {
        client.closeWithCode(1009, 'Message too large');
        this.detachClient(client);
        return;
      }

      if (client.buffer.length < offset + 4 + payloadLen) return;

      const maskKey = client.buffer.subarray(offset, offset + 4);
      const rawPayload = client.buffer.subarray(offset + 4, offset + 4 + payloadLen);
      client.buffer = client.buffer.subarray(offset + 4 + payloadLen);

      const unmasked = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i += 1) {
        unmasked[i] = rawPayload[i] ^ maskKey[i & 3];
      }

      // Control frames (Close, Ping, Pong)
      if (opcode >= 0x8) {
        if (!fin || payloadLen > 125) {
          client.closeWithCode(1002, 'Invalid control frame');
          this.detachClient(client);
          return;
        }
        if (opcode === 0x8) {
          const code = unmasked.length >= 2 ? unmasked.readUInt16BE(0) : 1000;
          client.closeWithCode(code);
          this.detachClient(client);
          return;
        }
        if (opcode === 0x9) {
          try {
            client.socket.write(encodeWsFrame(0xa, unmasked));
          } catch {}
        }
        continue;
      }

      // Data frames
      if (opcode === 0x1 || opcode === 0x2) {
        if (client.fragmentOpcode !== null) {
          client.closeWithCode(1002, 'Unexpected new data frame during fragmentation');
          this.detachClient(client);
          return;
        }
        if (!fin) {
          client.fragmentOpcode = opcode;
          client.fragments = [unmasked];
          client.fragmentBytes = unmasked.length;
          continue;
        }
        if (opcode === 0x2) {
          client.sendJson({ op: 'error', code: 'UNSUPPORTED_FRAME', message: 'Binary WebSocket frames are not supported.' });
          continue;
        }
        this.handleClientText(client, unmasked.toString('utf8'));
      } else if (opcode === 0x0) {
        if (client.fragmentOpcode === null) {
          client.closeWithCode(1002, 'Unexpected continuation frame');
          this.detachClient(client);
          return;
        }
        client.fragments.push(unmasked);
        client.fragmentBytes += unmasked.length;
        if (fin) {
          const full = Buffer.concat(client.fragments);
          const fullOpcode = client.fragmentOpcode;
          client.fragmentOpcode = null;
          client.fragments = [];
          client.fragmentBytes = 0;
          if (fullOpcode === 0x2) {
            client.sendJson({ op: 'error', code: 'UNSUPPORTED_FRAME', message: 'Binary WebSocket frames are not supported.' });
            continue;
          }
          this.handleClientText(client, full.toString('utf8'));
        }
      } else {
        client.closeWithCode(1002, 'Unsupported opcode');
        this.detachClient(client);
        return;
      }
    }
  }

  private handleClientText(client: ClientConnection, rawText: string): void {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Message must be a JSON object.');
      }
      msg = parsed as Record<string, unknown>;
    } catch {
      client.sendJson({ op: 'error', code: 'INVALID_JSON', message: 'Malformed JSON payload.' });
      return;
    }

    const op = msg.op;
    if (op === 'register_targets') {
      this.handleRegisterTargets(client, msg);
      return;
    }
    if (op === 'frame') {
      this.handleFrameMessage(client, msg);
      return;
    }
    if (op === 'reset_target') {
      this.handleResetTarget(msg);
      return;
    }
    if (op === 'dismiss') {
      this.handleDismissMessage(msg);
      return;
    }
    if (op === 'save_alert_request') {
      void this.handleSaveAlertRequest(client, msg);
      return;
    }

    client.sendJson({ op: 'error', code: 'UNKNOWN_OP', message: `Unsupported op: ${String(op)}` });
  }

  private handleRegisterTargets(client: ClientConnection, msg: Record<string, unknown>): void {
    const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId.trim() : '';
    const platformRaw = typeof msg.platform === 'string' ? msg.platform : 'generic';
    const platform: MeetingPlatform = VALID_PLATFORMS.has(platformRaw as MeetingPlatform)
      ? (platformRaw as MeetingPlatform)
      : 'generic';
    const rawTargets = Array.isArray(msg.targets) ? msg.targets : null;

    if (!sessionId || !rawTargets) {
      client.sendJson({ op: 'error', code: 'INVALID_MESSAGE', message: 'register_targets requires sessionId and targets array.' });
      return;
    }

    const deduped = new Map<string, { targetId: string; participantLabel: string }>();
    for (const item of rawTargets) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const targetId = typeof obj.targetId === 'string' ? obj.targetId.trim() : '';
      if (!targetId) continue;
      const label = typeof obj.participantLabel === 'string' && obj.participantLabel.trim()
        ? obj.participantLabel.trim()
        : targetId;
      deduped.set(targetKey(sessionId, targetId), { targetId, participantLabel: label });
    }

    // Compute resulting target count if this (client, sessionId) target set is replaced.
    let preservedCount = 0;
    for (const [key, entry] of this.targets.entries()) {
      if (entry.owner === client && entry.sessionId === sessionId) continue;
      if (!deduped.has(key)) preservedCount += 1;
    }

    if (preservedCount + deduped.size > MAX_ACTIVE_TARGETS) {
      client.sendJson({
        op: 'error',
        code: 'TARGET_LIMIT_REACHED',
        message: 'Maximum 3 active targets allowed.',
      });
      return;
    }

    // Remove previous targets owned by this client for this sessionId if not in the new set.
    for (const [key, entry] of Array.from(this.targets.entries())) {
      if (entry.owner === client && entry.sessionId === sessionId && !deduped.has(key)) {
        entry.pendingFrame = null;
        this.targets.delete(key);
        this.notifyWorkerRemoveTarget(entry.sessionId, entry.targetId);
      }
    }

    // Add or update incoming targets.
    for (const [key, info] of deduped.entries()) {
      const existing = this.targets.get(key);
      if (existing) {
        existing.participantLabel = info.participantLabel;
        existing.platform = platform;
        existing.owner = client;
      } else {
        this.targets.set(key, {
          key,
          sessionId,
          targetId: info.targetId,
          participantLabel: info.participantLabel,
          platform,
          status: 'monitoring',
          owner: client,
          inFlight: false,
          pendingFrame: null,
        });
      }
    }

    this.emitState();
  }

  private handleFrameMessage(client: ClientConnection, msg: Record<string, unknown>): void {
    const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId.trim() : '';
    const targetId = typeof msg.targetId === 'string' ? msg.targetId.trim() : '';
    const rawB64 = msg.frameJpegBase64;
    if (!sessionId || !targetId || typeof rawB64 !== 'string') {
      client.sendJson({ op: 'error', code: 'INVALID_FRAME', message: 'frame requires sessionId, targetId, and frameJpegBase64.' });
      return;
    }

    const cleanedB64 = rawB64.replace(/\s+/g, '');
    if (!cleanedB64) {
      client.sendJson({ op: 'error', code: 'INVALID_FRAME', message: 'frameJpegBase64 must not be empty.' });
      return;
    }

    if (cleanedB64.length > MAX_FRAME_BASE64_CHARS || decodedBase64Length(cleanedB64) > MAX_FRAME_DECODED_BYTES) {
      client.sendJson({
        op: 'error',
        code: 'FRAME_TOO_LARGE',
        message: 'Frame payload exceeds 512 KB limit.',
      });
      return;
    }

    const platformRaw = typeof msg.platform === 'string' ? msg.platform : undefined;
    const platform: MeetingPlatform | undefined = platformRaw && VALID_PLATFORMS.has(platformRaw as MeetingPlatform)
      ? (platformRaw as MeetingPlatform)
      : undefined;
    const participantLabel = typeof msg.participantLabel === 'string' && msg.participantLabel.trim()
      ? msg.participantLabel.trim()
      : undefined;

    const key = targetKey(sessionId, targetId);
    let entry = this.targets.get(key);
    if (!entry) {
      if (this.targets.size >= MAX_ACTIVE_TARGETS) {
        client.sendJson({
          op: 'error',
          code: 'TARGET_LIMIT_REACHED',
          message: 'Maximum 3 active targets allowed.',
        });
        return;
      }
      entry = {
        key,
        sessionId,
        targetId,
        participantLabel: participantLabel || targetId,
        platform: platform || 'generic',
        status: 'monitoring',
        owner: client,
        inFlight: false,
        pendingFrame: null,
      };
      this.targets.set(key, entry);
      this.emitState();
    } else {
      entry.owner = client;
      if (participantLabel) entry.participantLabel = participantLabel;
      if (platform) entry.platform = platform;
    }

    const timestampMs = typeof msg.timestampMs === 'number' && Number.isFinite(msg.timestampMs)
      ? Math.trunc(msg.timestampMs)
      : Date.now();

    const workerReq: Record<string, unknown> = {
      op: 'frame',
      sessionId,
      targetId,
      participantLabel: entry.participantLabel,
      platform: entry.platform,
      timestampMs,
      frameJpegBase64: cleanedB64,
      sensitivity: this.sensitivity,
    };

    if (entry.inFlight) {
      // 1-slot overwrite pending buffer (drop-oldest backpressure).
      entry.pendingFrame = { client, req: workerReq };
      return;
    }

    entry.inFlight = true;
    this.dispatchFrame(entry, client, workerReq);
  }

  private dispatchFrame(entry: TargetEntry, client: ClientConnection, req: Record<string, unknown>): void {
    void this.enqueueWorkerRequest(req)
      .then((resp) => {
        if (this.stopping) return;

        this.applyProviderStatus(resp);

        const activeEntry = this.targets.get(entry.key);
        if (activeEntry === entry && !client.closed) {
          client.sendJson(resp);
        }

        const alert = resp.alert as MeetingAlertPayload | null | undefined;
        if (alert && typeof alert === 'object') {
          this.recentAlerts.push(alert);
          if (this.recentAlerts.length > MAX_RECENT_ALERTS) {
            this.recentAlerts.splice(0, this.recentAlerts.length - MAX_RECENT_ALERTS);
          }
          if (activeEntry === entry) {
            entry.status = alert.severity === 'high' ? 'high' : 'attention';
            entry.note = alert.reason;
          }
          this.options.onAlert(alert);
          this.emitState();
        }
      })
      .catch((err) => {
        if (this.stopping) return;
        if (!client.closed) {
          client.sendJson({
            op: 'error',
            code: 'WORKER_ERROR',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      })
      .finally(() => {
        if (this.stopping || this.targets.get(entry.key) !== entry) {
          entry.inFlight = false;
          entry.pendingFrame = null;
          return;
        }
        const next = entry.pendingFrame;
        if (next) {
          entry.pendingFrame = null;
          this.dispatchFrame(entry, next.client, next.req);
        } else {
          entry.inFlight = false;
        }
      });
  }

  private handleResetTarget(msg: Record<string, unknown>): void {
    const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId.trim() : '';
    const targetId = typeof msg.targetId === 'string' ? msg.targetId.trim() : '';
    if (!sessionId || !targetId) return;

    const entry = this.targets.get(targetKey(sessionId, targetId));
    if (entry) {
      entry.pendingFrame = null;
      entry.status = 'monitoring';
      entry.note = undefined;
      this.emitState();
    }
    if (this.worker) {
      void this.enqueueWorkerRequest({ op: 'reset_target', sessionId, targetId }).catch(() => {});
    }
  }

  private handleDismissMessage(msg: Record<string, unknown>): void {
    const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId.trim() : '';
    const targetId = typeof msg.targetId === 'string' ? msg.targetId.trim() : '';
    const category = typeof msg.category === 'string' ? (msg.category as MeetingAlertCategory) : null;
    if (!sessionId || !targetId || !category) return;
    this.dismissAlert(sessionId, targetId, category);
  }

  private async handleSaveAlertRequest(client: ClientConnection, msg: Record<string, unknown>): Promise<void> {
    const alert = msg.alert as MeetingAlertPayload | undefined;
    const caseId = typeof msg.caseId === 'string' && msg.caseId.trim() ? msg.caseId.trim() : undefined;
    if (!alert || typeof alert !== 'object' || typeof alert.alertId !== 'string' || !alert.alertId) {
      client.sendJson({ op: 'error', code: 'SAVE_FAILED', message: 'Invalid alert payload for save_alert_request.' });
      return;
    }

    if (!this.options.onSaveRequest) {
      client.sendJson({ op: 'error', code: 'SAVE_FAILED', message: 'Save handler is not configured.' });
      return;
    }

    try {
      const saved = await this.options.onSaveRequest(alert, caseId);
      client.sendJson({
        op: 'saved',
        alertId: alert.alertId,
        caseId: saved.caseId,
        evidenceId: saved.evidenceId,
      });
    } catch (err) {
      client.sendJson({
        op: 'error',
        code: 'SAVE_FAILED',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

import http from 'node:http';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const sha256Hex = (input) => createHash('sha256').update(input).digest('hex');

function normalizeQuery(searchParams) {
  const out = {};
  for (const [k, v] of searchParams.entries()) {
    out[k] = v;
  }
  return out;
}

function detectProvider(pathname) {
  if (pathname === '/search') return 'serper-search';
  if (pathname === '/news') return 'serper-news';
  if (pathname === '/images') return 'serper-images';
  if (pathname === '/res/v1/web/search') return 'brave';
  if (pathname === '/v1/images:annotate') return 'google-vision';
  return 'unknown';
}

function extractPayloadSha256(provider, query, jsonBody) {
  if (provider === 'serper-search' || provider === 'serper-news' || provider === 'serper-images') {
    if (jsonBody && typeof jsonBody.q === 'string') {
      return sha256Hex(jsonBody.q.trim());
    }
    return null;
  }
  if (provider === 'brave') {
    if (typeof query.q === 'string') {
      return sha256Hex(query.q.trim());
    }
    return null;
  }
  if (provider === 'google-vision') {
    const b64 = jsonBody?.requests?.[0]?.image?.content;
    if (typeof b64 === 'string' && b64.length > 0) {
      return sha256Hex(Buffer.from(b64, 'base64'));
    }
    return null;
  }
  return null;
}

function buildDefaultResponse(provider, query, jsonBody) {
  const q = String(jsonBody?.q ?? query.q ?? '').trim();
  const gl = String(jsonBody?.gl ?? 'us');
  const hl = String(jsonBody?.hl ?? 'en');
  const num = Number(jsonBody?.num ?? 10);

  if (provider === 'serper-search') {
    return {
      searchParameters: { q, gl, hl, num, type: 'search' },
      organic: [
        {
          title: 'Verified Origin Report',
          link: 'https://example.com/report/1',
          snippet: `Corroborating article for ${q}.`,
          position: 1,
          date: '2026-11-20',
        },
        {
          title: 'Secondary Archive Mirror',
          link: 'https://example.org/archive/2',
          snippet: 'Reference mirror.',
          position: 2,
        },
      ],
      relatedSearches: [{ query: `${q} fact check` }],
    };
  }
  if (provider === 'serper-news') {
    return {
      searchParameters: { q, gl, hl, type: 'news' },
      news: [
        {
          title: 'Wire Dispatch: Incident Photo',
          link: 'https://news.example.com/story/10',
          snippet: `Published coverage for ${q}.`,
          source: 'Example Wire',
          date: '2 days ago',
          imageUrl: 'https://news.example.com/img/10.jpg',
          position: 1,
        },
      ],
    };
  }
  if (provider === 'serper-images') {
    return {
      searchParameters: { q, gl, hl, type: 'images' },
      images: [
        {
          title: 'Original Press Still',
          imageUrl: 'https://images.example.com/full.jpg',
          imageWidth: 1200,
          imageHeight: 800,
          thumbnailUrl: 'https://images.example.com/thumb.jpg',
          thumbnailWidth: 300,
          thumbnailHeight: 200,
          source: 'Example Press',
          domain: 'images.example.com',
          link: 'https://example.com/article',
          position: 1,
        },
      ],
    };
  }
  if (provider === 'brave') {
    return {
      web: {
        results: [
          {
            title: 'Brave Reference Hit',
            url: 'https://example.com/brave/1',
            description: `Brave match for ${q}`,
          },
        ],
      },
    };
  }
  if (provider === 'google-vision') {
    return {
      responses: [
        {
          webDetection: {
            pagesWithMatchingImages: [
              {
                pageTitle: 'Vision Candidate Page',
                url: 'https://example.org/vision/1',
              },
            ],
          },
        },
      ],
    };
  }
  return { error: 'Unknown mock endpoint' };
}

function buildUnsafeLinksResponse(provider, query, jsonBody) {
  const q = String(jsonBody?.q ?? query.q ?? '').trim();
  if (provider === 'serper-search') {
    return {
      searchParameters: { q, type: 'search' },
      organic: [
        { title: 'XSS Link', link: 'javascript:alert(1)', snippet: 'Blocked scheme', position: 1 },
        { title: 'Credentialed Link', link: 'https://user:pass@example.com/secret', snippet: 'Blocked creds', position: 2 },
        { title: 'Safe Link', link: 'https://example.com/safe', snippet: 'Allowed link', position: 3 },
      ],
    };
  }
  if (provider === 'serper-news') {
    return {
      searchParameters: { q, type: 'news' },
      news: [
        { title: 'XSS News', link: 'javascript:alert(1)', snippet: 'Blocked scheme', source: 'Bad', position: 1 },
        { title: 'Credentialed News', link: 'https://user:pass@example.com/news', snippet: 'Blocked creds', source: 'Bad', position: 2 },
        { title: 'Safe News', link: 'https://news.example.com/safe', snippet: 'Allowed news', source: 'Good', position: 3 },
      ],
    };
  }
  if (provider === 'serper-images') {
    return {
      searchParameters: { q, type: 'images' },
      images: [
        { title: 'XSS Image', link: 'javascript:alert(1)', imageUrl: 'https://images.example.com/1.jpg', position: 1 },
        { title: 'Credentialed Image', link: 'https://user:pass@example.com/img', imageUrl: 'https://images.example.com/2.jpg', position: 2 },
        { title: 'Safe Image', link: 'https://images.example.com/safe', imageUrl: 'https://images.example.com/3.jpg', position: 3 },
      ],
    };
  }
  if (provider === 'brave') {
    return {
      web: {
        results: [
          { title: 'XSS Brave', url: 'javascript:alert(1)', description: 'Blocked' },
          { title: 'Credentialed Brave', url: 'https://user:pass@example.com/', description: 'Blocked' },
          { title: 'Safe Brave', url: 'https://example.com/brave/safe', description: 'Allowed' },
        ],
      },
    };
  }
  return {
    responses: [
      {
        webDetection: {
          pagesWithMatchingImages: [
            { pageTitle: 'XSS Vision', url: 'javascript:alert(1)' },
            { pageTitle: 'Credentialed Vision', url: 'https://user:pass@example.com/' },
            { pageTitle: 'Safe Vision', url: 'https://example.org/vision/safe' },
          ],
        },
      },
    ],
  };
}

function buildEmptyResultsResponse(provider, query, jsonBody) {
  const q = String(jsonBody?.q ?? query.q ?? '').trim();
  if (provider === 'serper-search') return { searchParameters: { q, type: 'search' }, organic: [] };
  if (provider === 'serper-news') return { searchParameters: { q, type: 'news' }, news: [] };
  if (provider === 'serper-images') return { searchParameters: { q, type: 'images' }, images: [] };
  if (provider === 'brave') return { web: { results: [] } };
  if (provider === 'google-vision') return { responses: [{ webDetection: { pagesWithMatchingImages: [] } }] };
  return {};
}

function resolveScenarioConfig(activeScenario, reqCtx) {
  if (typeof activeScenario === 'function') {
    return activeScenario(reqCtx);
  }
  if (activeScenario && typeof activeScenario === 'object') {
    return activeScenario;
  }
  return { preset: String(activeScenario || '200') };
}

/**
 * Start a local 127.0.0.1 HTTP mock server for Serper, Brave, and Google Vision.
 */
export async function startMockSerper(options = {}) {
  const host = options.host || '127.0.0.1';
  const port = options.port ?? 0;
  const requireAuth = options.requireAuth === true;
  const forbiddenSecrets = Array.isArray(options.forbiddenSecrets) ? options.forbiddenSecrets.filter(Boolean) : [];

  const requests = [];
  let scenario = '200';
  let seq = 0;
  const activeTimers = new Set();
  const activeSockets = new Set();

  const waitCancellable = (ms, socket) => new Promise((resolve) => {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      socket.off('close', onClose);
      resolve(true);
    }, ms);
    activeTimers.add(timer);
    const onClose = () => {
      clearTimeout(timer);
      activeTimers.delete(timer);
      resolve(false);
    };
    socket.once('close', onClose);
  });

  const server = http.createServer(async (req, res) => {
    const reqSocket = req.socket;
    if (!activeSockets.has(reqSocket)) {
      activeSockets.add(reqSocket);
      reqSocket.once('close', () => activeSockets.delete(reqSocket));
    }

    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const rawBuf = Buffer.concat(chunks);
    const rawBody = rawBuf.toString('utf8');
    let jsonBody = null;
    if (rawBody.length > 0) {
      try {
        jsonBody = JSON.parse(rawBody);
      } catch {
        jsonBody = null;
      }
    }

    const parsedUrl = new URL(req.url || '/', `http://${host}`);
    const pathname = parsedUrl.pathname;
    const query = normalizeQuery(parsedUrl.searchParams);
    const provider = detectProvider(pathname);

    const apiKeyHeaderPresent =
      provider.startsWith('serper-') ? Boolean(String(req.headers['x-api-key'] || '').trim())
      : provider === 'brave' ? Boolean(String(req.headers['x-subscription-token'] || '').trim())
      : provider === 'google-vision' ? Boolean(String(query.key || '').trim())
      : false;

    const record = {
      id: ++seq,
      at: new Date().toISOString(),
      method: req.method || 'GET',
      url: req.url || '/',
      pathname,
      query,
      headers: { ...req.headers },
      rawBody,
      jsonBody,
      bodySha256: sha256Hex(rawBuf),
      payloadSha256: extractPayloadSha256(provider, query, jsonBody),
      provider,
      apiKeyHeaderPresent,
      originalHost: req.headers['x-kd-original-host'] || null,
    };
    requests.push(record);

    for (const secret of forbiddenSecrets) {
      if (record.url.includes(secret) || record.rawBody.includes(secret)) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'Forbidden secret leaked in mock request' }));
        return;
      }
    }

    const cfg = await resolveScenarioConfig(scenario, record);
    const preset = cfg.preset || (cfg.reset ? 'reset' : cfg.hangMs ? 'timeout' : undefined);

    if (preset === 'reset' || cfg.reset) {
      reqSocket.destroy();
      return;
    }

    if (preset === 'timeout' || cfg.hangMs) {
      const hangMs = Number(cfg.hangMs ?? 35000);
      await waitCancellable(hangMs, reqSocket);
      if (!reqSocket.destroyed && !res.writableEnded) {
        reqSocket.destroy();
      }
      return;
    }

    if (preset === 'delay' || cfg.delayMs) {
      const delayMs = Number(cfg.delayMs ?? 1500);
      const ok = await waitCancellable(delayMs, reqSocket);
      if (!ok || reqSocket.destroyed) return;
    }

    if (provider === 'unknown') {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Unknown mock endpoint' }));
      return;
    }

    // Check method matching per endpoint
    const expectedMethod = provider === 'brave' ? 'GET' : 'POST';
    if (record.method !== expectedMethod) {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: `Method ${record.method} not allowed for ${pathname}` }));
      return;
    }

    if (requireAuth && !apiKeyHeaderPresent && !preset) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ message: 'Unauthorized.', statusCode: 401 }));
      return;
    }

    // Validate required inputs on default 200 scenario
    if (!preset || preset === '200' || preset === '200-unsafe-links' || preset === 'empty-results') {
      const missingInput =
        provider.startsWith('serper-') ? !(jsonBody && typeof jsonBody.q === 'string' && jsonBody.q.trim())
        : provider === 'brave' ? !(typeof query.q === 'string' && query.q.trim())
        : provider === 'google-vision' ? !(typeof jsonBody?.requests?.[0]?.image?.content === 'string' && jsonBody.requests[0].image.content.length > 0)
        : false;
      if (missingInput && !cfg.status) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ message: 'Bad Request: missing required parameter', statusCode: 400 }));
        return;
      }
    }

    if (cfg.headers && typeof cfg.headers === 'object') {
      for (const [k, v] of Object.entries(cfg.headers)) {
        res.setHeader(k, v);
      }
    }

    if (preset === '400') {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ message: 'Bad Request: invalid query', statusCode: 400 }));
      return;
    }
    if (preset === '401') {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ message: 'Unauthorized.', statusCode: 401 }));
      return;
    }
    if (preset === '403') {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ message: 'Forbidden or no credits remaining.', statusCode: 403 }));
      return;
    }
    if (preset === '429') {
      res.statusCode = 429;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Retry-After', '1');
      res.end(JSON.stringify({ message: 'Too Many Requests', statusCode: 429 }));
      return;
    }
    if (preset === 'provider-error-200') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      const body = provider === 'google-vision'
        ? { responses: [{ error: { code: 400, message: 'Bad image' } }] }
        : { error: { code: 400, message: 'Provider error' } };
      res.end(JSON.stringify(body));
      return;
    }
    if (preset === 'malformed-json') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end('{"organic":[{"title":');
      return;
    }
    if (preset === 'empty-body') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end();
      return;
    }
    if (preset === 'oversized') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      const pad = 'x'.repeat(2_100_000);
      res.end(JSON.stringify({ organic: [{ title: pad, link: 'https://example.com/big' }] }));
      return;
    }
    if (preset === 'empty-results') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(buildEmptyResultsResponse(provider, query, jsonBody)));
      return;
    }
    if (preset === '200-unsafe-links') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(buildUnsafeLinksResponse(provider, query, jsonBody)));
      return;
    }

    res.statusCode = Number(cfg.status ?? 200);
    if (!res.hasHeader('Content-Type')) {
      res.setHeader('Content-Type', 'application/json');
    }
    if (cfg.body !== undefined) {
      res.end(typeof cfg.body === 'string' ? cfg.body : JSON.stringify(cfg.body));
      return;
    }
    res.end(JSON.stringify(buildDefaultResponse(provider, query, jsonBody)));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const baseUrl = `http://${host}:${actualPort}`;

  const setScenario = (next) => {
    scenario = next ?? '200';
  };
  const resetScenario = () => {
    scenario = '200';
  };
  const clearRequests = () => {
    requests.length = 0;
  };

  const assertNoSecretLeak = (secret, extraValues = [], forbiddenEvidenceMarkers = []) => {
    assert.ok(typeof secret === 'string' && secret.length > 0, 'secret must be a non-empty string');
    for (const r of requests) {
      if (r.provider === 'google-vision') {
        assert.equal(r.rawBody.includes(secret), false, `Secret leaked in Vision request body (#${r.id})`);
      } else {
        assert.equal(r.url.includes(secret), false, `Secret leaked in ${r.provider} request URL (#${r.id})`);
        assert.equal(r.rawBody.includes(secret), false, `Secret leaked in ${r.provider} request body (#${r.id})`);
      }
      for (const marker of [...forbiddenSecrets, ...forbiddenEvidenceMarkers]) {
        if (!marker) continue;
        assert.equal(r.url.includes(marker), false, `Forbidden marker leaked in request URL (#${r.id})`);
        assert.equal(r.rawBody.includes(marker), false, `Forbidden marker leaked in request body (#${r.id})`);
      }
    }
    for (const item of extraValues) {
      if (item === undefined || item === null) continue;
      const serialized = typeof item === 'string' ? item : JSON.stringify(item);
      assert.equal(serialized.includes(secret), false, 'Secret leaked in inspected artifact/output');
    }
  };

  const assertDigestMatches = (expectedSha256, index = -1) => {
    assert.ok(requests.length > 0, 'No requests have been recorded');
    const resolvedIdx = index < 0 ? requests.length + index : index;
    assert.ok(resolvedIdx >= 0 && resolvedIdx < requests.length, `Request index out of range: ${index}`);
    assert.equal(
      requests[resolvedIdx].payloadSha256,
      expectedSha256,
      `Expected payloadSha256 ${expectedSha256}, got ${requests[resolvedIdx].payloadSha256}`,
    );
  };

  const close = async () => {
    for (const t of activeTimers) {
      clearTimeout(t);
    }
    activeTimers.clear();
    for (const s of activeSockets) {
      try { s.destroy(); } catch {}
    }
    activeSockets.clear();
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await new Promise((resolve) => {
      server.close(() => resolve());
    });
  };

  return {
    baseUrl,
    port: actualPort,
    searchUrl: `${baseUrl}/search`,
    newsUrl: `${baseUrl}/news`,
    imagesUrl: `${baseUrl}/images`,
    braveUrl: `${baseUrl}/res/v1/web/search`,
    visionUrl: `${baseUrl}/v1/images:annotate`,
    requests,
    setScenario,
    resetScenario,
    clearRequests,
    assertNoSecretLeak,
    assertDigestMatches,
    close,
  };
}

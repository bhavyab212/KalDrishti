import { randomUUID, createHash } from 'node:crypto';

type Candidate = { title: string; url: string; description?: string; date?: string; source?: string };
type Prepared = {
  id: string; provider: string; requestType: 'web' | 'news' | 'image'; locale?: string;
  destination: string; payload: string; sha256: string; note?: string;
};
type Request = Prepared & {
  secret: string; kind: 'serper' | 'brave' | 'image'; searchType: 'web' | 'news' | 'image';
  queryText?: string; expires: number;
};
const digest = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');

export interface TextSearchOptions {
  provider?: 'serper' | 'brave';
  searchType?: 'web' | 'news';
  gl?: string;
  hl?: string;
  num?: number;
}

export class SourceService {
  private readonly requests = new Map<string, Request>();
  constructor(private readonly transport: typeof fetch = fetch) {}

  prepareText(query: string, secret: string, options: TextSearchOptions = {}): Prepared {
    const cleanQuery = query.trim();
    const provider = options.provider === 'brave' ? 'brave' : 'serper';
    if (!cleanQuery || cleanQuery.length > 1000 || !secret) {
      throw new Error('Enter a search query and configure the provider key.');
    }
    if (provider === 'brave') {
      return this.prepare(
        'brave',
        'web',
        'Brave Search',
        'https://api.search.brave.com/res/v1/web/search',
        cleanQuery,
        secret,
        digest(cleanQuery),
        cleanQuery,
      );
    }
    const searchType = options.searchType === 'news' ? 'news' : 'web';
    const gl = /^[a-z]{2}$/i.test(options.gl || '') ? options.gl!.toLowerCase() : 'us';
    const hl = /^[a-z]{2}(?:-[a-z]{2,4})?$/i.test(options.hl || '') ? options.hl! : 'en';
    const num = Number.isFinite(options.num) ? Math.max(1, Math.min(20, Math.round(options.num!))) : 10;
    const body = JSON.stringify({ q: cleanQuery, gl, hl, num });
    const destination = searchType === 'news' ? 'https://google.serper.dev/news' : 'https://google.serper.dev/search';
    const label = searchType === 'news' ? 'Serper News Search' : 'Serper Web Search';
    return this.prepare('serper', searchType, label, destination, body, secret, digest(body), cleanQuery, `${gl}/${hl}`);
  }

  prepareImage(bytes: Buffer, secret: string): Prepared {
    if (!bytes.length || bytes.length > 20_000_000 || !secret) throw new Error('Choose a supported image and configure the provider key.');
    return this.prepare('image', 'image', 'Google Cloud Vision', 'https://vision.googleapis.com/v1/images:annotate', bytes.toString('base64'), secret, digest(bytes));
  }

  private prepare(
    kind: Request['kind'],
    searchType: Request['searchType'],
    provider: string,
    destination: string,
    payload: string,
    secret: string,
    sha256: string,
    queryText?: string,
    locale?: string,
  ): Prepared {
    const id = randomUUID();
    const request: Request = { id, kind, searchType, requestType: searchType, locale, provider, destination, payload, secret, sha256, queryText, expires: Date.now() + 300_000 };
    this.requests.set(id, request);
    setTimeout(() => this.requests.delete(id), 300_000).unref();
    return {
      id,
      provider,
      requestType: searchType,
      locale,
      destination,
      payload: kind === 'image' ? '[selected image bytes]' : payload,
      sha256,
      note: kind === 'image' ? 'Image bytes will be sent to Google Cloud Vision for web detection.' : 'No evidence file bytes are uploaded for text or news search.',
    };
  }

  cancel(id: string) { this.requests.delete(id); }

  async submit(id: string): Promise<{
    provider: string; requestType: 'web' | 'news' | 'image'; locale?: string; status: 'completed' | 'empty';
    at: string; payloadSha256: string; query?: string; candidates: Candidate[];
  }> {
    const request = this.requests.get(id);
    this.requests.delete(id);
    if (!request || request.expires < Date.now()) throw new Error('This request has expired. Prepare it again.');
    const url = new URL(request.destination);
    let options: RequestInit;
    if (request.kind === 'serper') {
      options = {
        method: 'POST',
        headers: { 'X-API-KEY': request.secret, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: request.payload,
      };
    } else if (request.kind === 'brave') {
      url.searchParams.set('q', request.payload);
      options = { headers: { 'X-Subscription-Token': request.secret, Accept: 'application/json' } };
    } else {
      url.searchParams.set('key', request.secret);
      options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requests: [{ image: { content: request.payload }, features: [{ type: 'WEB_DETECTION' }] }] }) };
    }
    let response: Response;
    try {
      response = await this.transport(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new Error('The provider request failed or timed out.');
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new Error(`${request.provider} rejected the API key (HTTP ${response.status}). Check credentials in Integrations.`);
      if (response.status === 402) throw new Error(`${request.provider} reported insufficient credits (HTTP 402). Check your account balance.`);
      if (response.status === 429) throw new Error(`${request.provider} rate limit exceeded (HTTP 429). Retry shortly.`);
      throw new Error(`Search provider returned HTTP ${response.status}. Check credentials and quota.`);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('The provider returned an empty response.');
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.byteLength;
      if (total > 2_000_000) { await reader.cancel(); throw new Error('Search response exceeded the size limit.'); }
      chunks.push(item.value);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw.trim()) throw new Error('The provider returned an empty response.');
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      throw new Error('The search provider returned a malformed response.');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('The search provider returned a malformed response.');
    const gResponses = Array.isArray(data.responses) ? data.responses as Array<Record<string, unknown>> : [];
    if (data.error || gResponses[0]?.error) throw new Error('The provider could not process this request.');

    const entries: Array<Record<string, unknown>> =
      request.kind === 'serper'
        ? (request.searchType === 'news'
          ? (Array.isArray(data.news) ? data.news : [])
          : (Array.isArray(data.organic) ? data.organic : []))
        : request.kind === 'brave'
          ? (Array.isArray((data.web as Record<string, unknown> | undefined)?.results) ? ((data.web as Record<string, unknown>).results as Array<Record<string, unknown>>) : [])
          : (Array.isArray(((gResponses[0]?.webDetection as Record<string, unknown> | undefined)?.pagesWithMatchingImages))
            ? ((gResponses[0].webDetection as Record<string, unknown>).pagesWithMatchingImages as Array<Record<string, unknown>>)
            : []);

    const candidates: Candidate[] = [];
    for (const item of entries.slice(0, 100)) {
      try {
        const rawUrl = typeof item.link === 'string' ? item.link : typeof item.url === 'string' ? item.url : '';
        if (!rawUrl) continue;
        const link = new URL(rawUrl);
        if (!['http:', 'https:'].includes(link.protocol) || link.username || link.password) continue;
        const desc = item.snippet ?? item.description;
        candidates.push({
          title: String(item.title || item.pageTitle || link.hostname).slice(0, 500),
          url: link.href,
          description: desc ? String(desc).slice(0, 1000) : undefined,
          ...(item.date ? { date: String(item.date).slice(0, 100) } : {}),
          ...(item.source ? { source: String(item.source).slice(0, 200) } : {}),
        });
      } catch { continue; }
    }
    return {
      provider: request.provider,
      requestType: request.searchType,
      ...(request.locale ? { locale: request.locale } : {}),
      status: candidates.length ? 'completed' : 'empty',
      at: new Date().toISOString(),
      payloadSha256: request.sha256,
      query: request.queryText,
      candidates,
    };
  }
}

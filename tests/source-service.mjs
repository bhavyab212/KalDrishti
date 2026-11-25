import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SourceService } from '../dist-main/source-service.js';

test('prepares and submits Serper web search with X-API-KEY and normalized organic candidates', async () => {
  let req;
  const service = new SourceService(async (url, options) => {
    req = { url: String(url), method: options.method, headers: options.headers, body: JSON.parse(options.body) };
    return new Response(JSON.stringify({
      organic: [
        { title: 'Verified Report', link: 'https://example.org/report', snippet: 'Primary source summary.', date: '2 days ago', position: 1 },
        { title: 'Unsafe Script', link: 'javascript:alert(1)', snippet: 'Should be filtered' },
      ],
    }), { status: 200 });
  });
  const prepared = service.prepareText('atmospheric event photo', 'serper-secret-key', { searchType: 'web', gl: 'in', hl: 'en', num: 5 });
  assert.equal(prepared.provider, 'Serper Web Search');
  assert.equal(prepared.requestType, 'web');
  assert.equal(prepared.locale, 'in/en');
  assert.equal(prepared.destination, 'https://google.serper.dev/search');
  assert.equal(req, undefined);
  const result = await service.submit(prepared.id);
  assert.equal(req.method, 'POST');
  assert.equal(req.headers['X-API-KEY'], 'serper-secret-key');
  assert.deepEqual(req.body, { q: 'atmospheric event photo', gl: 'in', hl: 'en', num: 5 });
  assert.equal(result.payloadSha256, prepared.sha256);
  assert.equal(result.requestType, 'web');
  assert.equal(result.locale, 'in/en');
  assert.equal(result.status, 'completed');
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].url, 'https://example.org/report');
  assert.equal(result.candidates[0].description, 'Primary source summary.');
  assert.equal(JSON.stringify(result).includes('serper-secret-key'), false);
});

test('prepares and submits Serper news search and handles empty results', async () => {
  const service = new SourceService(async (url) => {
    assert.equal(String(url), 'https://google.serper.dev/news');
    return new Response(JSON.stringify({
      news: [
        { title: 'Breaking Wire', link: 'https://news.example.com/wire', snippet: 'Wire copy.', date: '1 hour ago', source: 'Wire News' },
      ],
    }), { status: 200 });
  });
  const prepared = service.prepareText('wire claim', 'serper-secret', { searchType: 'news' });
  const result = await service.submit(prepared.id);
  assert.equal(result.provider, 'Serper News Search');
  assert.equal(result.requestType, 'news');
  assert.equal(result.candidates[0].source, 'Wire News');
  assert.equal(result.candidates[0].date, '1 hour ago');

  const emptyService = new SourceService(async () => new Response(JSON.stringify({ news: [] }), { status: 200 }));
  const emptyPrepared = emptyService.prepareText('no hits claim', 'serper-secret', { searchType: 'news' });
  const emptyResult = await emptyService.submit(emptyPrepared.id);
  assert.equal(emptyResult.status, 'empty');
  assert.equal(emptyResult.candidates.length, 0);
});

test('requires a one-time prepared request for Brave and validates returned links', async () => {
  let calls = 0;
  const service = new SourceService(async () => {
    calls++;
    return new Response(JSON.stringify({ web: { results: [
      { title: 'Source', url: 'https://example.com/a' },
      { title: 'Unsafe', url: 'javascript:alert(1)' },
    ] } }), { status: 200 });
  });
  const prepared = service.prepareText('news claim', 'secret', { provider: 'brave' });
  assert.equal(calls, 0);
  const result = await service.submit(prepared.id);
  assert.equal(calls, 1);
  assert.equal(result.candidates.length, 1);
  await assert.rejects(service.submit(prepared.id));
  const cancelled = service.prepareText('other claim', 'secret', { provider: 'brave' });
  service.cancel(cancelled.id);
  await assert.rejects(service.submit(cancelled.id));
  assert.equal(calls, 1);
});

test('sends the selected image only after approval and records its digest', async () => {
  let request;
  const service = new SourceService(async (url, options) => {
    request = { url: String(url), body: JSON.parse(options.body) };
    return new Response(JSON.stringify({ responses: [{ webDetection: { pagesWithMatchingImages: [{ pageTitle: 'Candidate', url: 'https://example.org/source' }] } }] }), { status: 200 });
  });
  const bytes = Buffer.from('example image');
  const prepared = service.prepareImage(bytes, 'api-key');
  assert.equal(request, undefined);
  const result = await service.submit(prepared.id);
  assert.equal(request.body.requests[0].image.content, bytes.toString('base64'));
  assert.equal(result.payloadSha256, prepared.sha256);
  assert.equal(result.candidates[0].url, 'https://example.org/source');
  assert.equal(JSON.stringify(result).includes('api-key'), false);
});

test('reports provider errors (401/402/403/429/malformed/empty) without leaking keys', async () => {
  for (const status of [401, 402, 403, 429]) {
    const service = new SourceService(async () => new Response('', { status }));
    const request = service.prepareText('claim', 'private-api-key');
    await assert.rejects(service.submit(request.id), error => error.message.includes(String(status)) && !error.message.includes('private-api-key'));
  }
  const malformed = new SourceService(async () => new Response('not-json', { status: 200 }));
  const badReq = malformed.prepareText('claim', 'private-api-key');
  await assert.rejects(malformed.submit(badReq.id), error => /malformed/i.test(error.message) && !error.message.includes('private-api-key'));

  const empty = new SourceService(async () => new Response('', { status: 200 }));
  const emptyReq = empty.prepareText('claim', 'private-api-key');
  await assert.rejects(empty.submit(emptyReq.id), error => /empty/i.test(error.message) && !error.message.includes('private-api-key'));
});

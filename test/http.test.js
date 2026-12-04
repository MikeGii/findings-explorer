import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';

let server;
let base;

before(async () => {
  const app = await createApp({ findingsPath: fileURLToPath(new URL('./fixtures/findings.sample.json', import.meta.url)) });
  server = app.server;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

const get = async (p) => {
  const r = await fetch(base + p);
  return { status: r.status, headers: r.headers, json: await r.json().catch(() => null) };
};

test('GET /api/findings with query, filter, pagination', async () => {
  const r = await get('/api/findings?q=%C3%B5ngitsus&type=alias&limit=1');
  assert.equal(r.status, 200);
  assert.equal(r.json.limit, 1);
  assert.ok(r.json.total >= 1);
  assert.equal(r.json.items[0].type, 'alias');
  assert.ok('facets' in r.json && 'highlights' in r.json.items[0]);
});

test('GET /api/findings/:id (incl. the renamed duplicate id) and 404', async () => {
  assert.equal((await get('/api/findings/F-23')).json.finding.id, 'F-23');
  assert.equal((await get('/api/findings/F-6~2')).json.finding.type, 'wallet');
  const miss = await get('/api/findings/F-0');
  assert.equal(miss.status, 404);
  assert.equal(miss.json.error.code, 'not_found');
});

test('bad parameters are 400 with a readable message', async () => {
  for (const q of ['type=banana', 'limit=abc', 'limit=0', 'from=nope']) {
    const r = await get(`/api/findings?${q}`);
    assert.equal(r.status, 400, q);
    assert.ok(r.json.error.message.length > 5);
  }
});

test('GET /api/cases, /api/types, /api/quality, /healthz', async () => {
  assert.ok((await get('/api/cases')).json.cases.length > 5);
  assert.ok((await get('/api/types')).json.types.wallet > 0);
  assert.ok((await get('/api/quality')).json.flags['id-collision']);
  assert.equal((await get('/healthz')).json.status, 'ok');
  assert.equal((await get('/api/nope')).status, 404);
});

test('static UI is served with a locked-down CSP', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(base + '/app.js')).status, 200);
  assert.equal((await fetch(base + '/../package.json')).status, 404);
});

test('hostile notes stay inert strings in the JSON API', async () => {
  const r = await get('/api/findings/F-18');
  assert.equal(r.json.finding.notes, "<script>alert('escape your output')</script>");
  assert.equal(r.json.finding.sourceUrl, null);
});

test('POST /mcp end to end', async () => {
  const meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  const r = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'tools/call',
      'mcp-name': 'search_findings',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'search_findings', arguments: { query: 'phishing' }, _meta: meta } }),
  });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/json/);
  const j = await r.json();
  assert.equal(j.id, 7);
  assert.ok(j.result.structuredContent.total >= 2);

  const g = await fetch(`${base}/mcp`);
  assert.equal(g.status, 405);
  assert.equal(g.headers.get('allow'), 'POST');
});

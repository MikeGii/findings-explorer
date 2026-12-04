import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createApp, readConfig } from '../src/server.js';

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
  const bg = await fetch(base + '/bg.webp');
  assert.equal(bg.status, 200);
  assert.equal(bg.headers.get('content-type'), 'image/webp');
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

// fetch() does not let a script choose the Host header, so these use node:http.
function rawGet(path, host, { port = server.address().port, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { Host: host } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(body || 'null') }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('a foreign Host header is refused everywhere (DNS rebinding)', async () => {
  for (const p of ['/', '/api/findings', '/healthz']) {
    const r = await rawGet(p, 'evil.example:8080');
    assert.equal(r.status, 403, p);
    assert.equal(r.json.error.code, 'host_not_allowed');
  }
  const m = await rawGet('/mcp', 'evil.example:8080', { method: 'POST' });
  assert.equal(m.status, 403);
  assert.equal(m.json.error.code, -32600);
  for (const host of ['localhost:8080', '127.0.0.1', '[::1]:8080', 'LOCALHOST']) {
    assert.equal((await rawGet('/healthz', host)).status, 200, host);
  }
});

test('ALLOWED_HOSTS adds names the service answers to', async () => {
  const app = await createApp({
    findingsPath: fileURLToPath(new URL('./fixtures/findings.sample.json', import.meta.url)),
    allowedHosts: ['Findings.Internal'],
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  try {
    const port = app.server.address().port;
    assert.equal((await rawGet('/healthz', 'findings.internal:8080', { port })).status, 200);
    assert.equal((await rawGet('/healthz', 'other.internal', { port })).status, 403);
  } finally {
    await new Promise((r) => app.server.close(r));
  }
});

test('without HOST the server listens on loopback only (there is no authentication)', () => {
  assert.equal(readConfig({}).host, '127.0.0.1');
  assert.equal(readConfig({ HOST: '0.0.0.0' }).host, '0.0.0.0');
  assert.deepEqual(readConfig({ ALLOWED_HOSTS: ' a.example , b.example ' }).allowedHosts, ['a.example', 'b.example']);
});

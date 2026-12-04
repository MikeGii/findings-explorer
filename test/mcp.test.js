import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FindingsIndex } from '../src/search.js';
import { createMcpHandler, PROTOCOL_VERSION } from '../src/mcp.js';

const doc = JSON.parse(readFileSync(new URL('./fixtures/findings.sample.json', import.meta.url), 'utf8'));
const handle = createMcpHandler(new FindingsIndex(doc), { allowedOrigins: ['https://inspector.example'] });

const META = {
  'io.modelcontextprotocol/protocolVersion': PROTOCOL_VERSION,
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '0' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

function call(method, params = {}, { id = 1, headers = {}, meta = META, raw } = {}) {
  const body = raw ?? JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: meta } });
  const h = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    host: 'localhost:8080',
    'mcp-protocol-version': PROTOCOL_VERSION,
    'mcp-method': method,
    ...(method === 'tools/call' ? { 'mcp-name': params.name } : {}),
    ...headers,
  };
  for (const [k, v] of Object.entries(h)) if (v === undefined) delete h[k];
  return handle({ method: 'POST', headers: h, body });
}

const tool = (name, args) => call('tools/call', { name, arguments: args });

test('server/discover works without any handshake', () => {
  const r = call('server/discover');
  assert.equal(r.status, 200);
  assert.equal(r.payload.result.resultType, 'complete');
  assert.deepEqual(r.payload.result.supportedVersions, [PROTOCOL_VERSION]);
  assert.ok(r.payload.result.capabilities.tools);
  assert.equal(r.payload.result._meta['io.modelcontextprotocol/serverInfo'].name, 'findings-explorer');
});

test('tools/list exposes the three tools with schemas', () => {
  const r = call('tools/list');
  const names = r.payload.result.tools.map((t) => t.name);
  assert.deepEqual(names, ['search_findings', 'get_finding', 'list_cases']);
  for (const t of r.payload.result.tools) assert.equal(t.inputSchema.type, 'object');
  assert.equal(typeof r.payload.result.ttlMs, 'number');
});

test('search_findings returns text + structuredContent', () => {
  const r = tool('search_findings', { query: 'õngitsus', limit: 5 });
  assert.equal(r.status, 200);
  const res = r.payload.result;
  assert.equal(res.isError, false);
  assert.ok(res.structuredContent.total >= 2);
  assert.ok(res.structuredContent.results.length <= 5);
  assert.match(res.content[0].text, /untrusted/i);
  assert.ok(res.structuredContent.results.every((f) => 'notes' in f && 'caseIds' in f));
});

test('search_findings filters', () => {
  const r = tool('search_findings', { type: 'wallet', caseId: 'C-125' });
  const ids = r.payload.result.structuredContent.results.map((x) => x.id).sort();
  assert.deepEqual(ids, ['F-23', 'F-24']);
});

test('get_finding found / related / not found is a tool error, not a protocol error', () => {
  const ok = tool('get_finding', { id: 'F-23' }).payload.result;
  assert.equal(ok.structuredContent.finding.id, 'F-23');
  assert.deepEqual(ok.structuredContent.related.map((x) => x.id), ['F-24']);
  const missing = tool('get_finding', { id: 'F-99999' });
  assert.equal(missing.status, 200);
  assert.equal(missing.payload.result.isError, true);
  assert.equal(missing.payload.error, undefined);
});

test('list_cases', () => {
  const r = tool('list_cases', {}).payload.result.structuredContent;
  assert.ok(r.cases.find((c) => c.caseId === 'C-104'));
  assert.equal(r.unassignedFindings, 1);
});

test('structuredContent satisfies each tool\'s outputSchema (required keys and basic types)', () => {
  const tools = Object.fromEntries(call('tools/list').payload.result.tools.map((t) => [t.name, t]));
  const cases = { search_findings: { query: 'phishing' }, get_finding: { id: 'F-23' }, list_cases: {} };
  for (const [name, args] of Object.entries(cases)) {
    const sc = tool(name, args).payload.result.structuredContent;
    const schema = tools[name].outputSchema;
    for (const key of schema.required) assert.ok(key in sc, `${name}: missing ${key}`);
    for (const [k, def] of Object.entries(schema.properties)) {
      if (def.type === 'array') assert.ok(Array.isArray(sc[k]), `${name}.${k} should be an array`);
      if (def.type === 'integer') assert.ok(Number.isInteger(sc[k]), `${name}.${k} should be an integer`);
    }
  }
  const f = tool('get_finding', { id: 'F-23' }).payload.result.structuredContent.finding;
  for (const key of tools.get_finding.outputSchema.properties.finding.required) assert.ok(key in f, `finding.${key}`);
});

test('invalid tool arguments are tool execution errors the model can fix', () => {
  for (const [name, args] of [
    ['search_findings', { limit: 500 }],
    ['search_findings', { type: 'banana' }],
    ['search_findings', { nope: 1 }],
    ['search_findings', { from: 'whenever' }],
    ['get_finding', {}],
    ['list_cases', { x: 1 }],
  ]) {
    const r = tool(name, args);
    assert.equal(r.status, 200, name);
    assert.equal(r.payload.result.isError, true, `${name} ${JSON.stringify(args)}`);
  }
});

test('unknown tool -> -32602, unknown method -> 404 / -32601', () => {
  const t = tool('nope', {});
  assert.equal(t.status, 400);
  assert.equal(t.payload.error.code, -32602);
  const m = call('resources/list');
  assert.equal(m.status, 404);
  assert.equal(m.payload.error.code, -32601);
});

test('missing MCP-Protocol-Version header -> 400 / -32020 (e.g. a legacy initialize)', () => {
  const r = call('initialize', {}, { headers: { 'mcp-protocol-version': undefined } });
  assert.equal(r.status, 400);
  assert.equal(r.payload.error.code, -32020);
  assert.match(r.payload.error.message, /2026-07-28/);
});

test('unsupported version -> 400 / -32022 with the supported list', () => {
  const r = call('tools/list', {}, { headers: { 'mcp-protocol-version': '1900-01-01' }, meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } });
  assert.equal(r.status, 400);
  assert.equal(r.payload.error.code, -32022);
  assert.deepEqual(r.payload.error.data, { supported: [PROTOCOL_VERSION], requested: '1900-01-01' });
});

test('header/body mismatches -> 400 / -32020', () => {
  assert.equal(call('tools/list', {}, { headers: { 'mcp-method': 'tools/call' } }).payload.error.code, -32020);
  assert.equal(call('tools/call', { name: 'list_cases' }, { headers: { 'mcp-name': 'get_finding' } }).payload.error.code, -32020);
  assert.equal(call('tools/call', { name: 'list_cases' }, { headers: { 'mcp-name': undefined } }).payload.error.code, -32020);
  assert.equal(call('tools/list', {}, { headers: { 'mcp-protocol-version': '2025-11-25' } }).payload.error.code, -32020);
  // base64 sentinel form of the name is accepted
  const b64 = `=?base64?${Buffer.from('list_cases').toString('base64')}?=`;
  assert.equal(call('tools/call', { name: 'list_cases' }, { headers: { 'mcp-name': b64 } }).status, 200);
});

test('missing required _meta fields -> 400 / -32602', () => {
  const noCaps = { 'io.modelcontextprotocol/protocolVersion': PROTOCOL_VERSION };
  const r = call('tools/list', {}, { meta: noCaps });
  assert.equal(r.status, 400);
  assert.equal(r.payload.error.code, -32602);
});

test('notifications get 202 and no body', () => {
  const r = handle({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/anything' }),
  });
  assert.equal(r.status, 202);
  assert.equal(r.payload, null);
});

test('transport rules: GET/DELETE 405, bad JSON, batches, null id, bad origin', () => {
  for (const method of ['GET', 'DELETE']) {
    const r = handle({ method, headers: {}, body: '' });
    assert.equal(r.status, 405);
    assert.equal(r.headers.Allow, 'POST');
  }
  assert.equal(call('x', {}, { raw: '{nope' }).payload.error.code, -32700);
  assert.equal(call('x', {}, { raw: '[]' }).payload.error.code, -32600);
  assert.equal(call('x', {}, { raw: JSON.stringify({ jsonrpc: '2.0', id: null, method: 'tools/list' }) }).status, 400);
  assert.equal(call('tools/list', {}, { headers: { origin: 'https://evil.example' } }).status, 403);
  assert.equal(call('tools/list', {}, { headers: { origin: 'http://localhost:8080' } }).status, 200); // same host
  assert.equal(call('tools/list', {}, { headers: { origin: 'https://inspector.example' } }).status, 200); // allow-listed
  assert.equal(call('tools/list', {}, { headers: { 'content-type': 'text/plain' } }).status, 415);
});

test('string ids are echoed back untouched', () => {
  assert.equal(call('tools/list', {}, { id: 'abc-1' }).payload.id, 'abc-1');
});

test('ping was removed in 2026-07-28 -> 404 / -32601', () => {
  const r = call('ping');
  assert.equal(r.status, 404);
  assert.equal(r.payload.error.code, -32601);
});

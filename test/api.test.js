import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FindingsIndex } from '../src/search.js';
import { handleApi } from '../src/api.js';

const doc = JSON.parse(readFileSync(new URL('./fixtures/findings.sample.json', import.meta.url), 'utf8'));
const idx = new FindingsIndex(doc);
const api = (p, method = 'GET') => handleApi(idx, method, new URL(p, 'http://localhost'));

test('trailing slashes are ignored', () => {
  assert.equal(api('/api/types').status, 200);
  assert.equal(api('/api/types/').status, 200);
  assert.equal(api('/api/findings/F-23///').body.finding.id, 'F-23');
});

test('a path made of slashes is answered at once (no quadratic regex)', () => {
  const started = performance.now();
  const r = api(`/api/${'/'.repeat(200_000)}x`);
  assert.equal(r.status, 404);
  assert.ok(performance.now() - started < 500, 'took too long');
});

test('only GET and HEAD are allowed', () => {
  assert.equal(api('/api/types', 'POST').status, 405);
});

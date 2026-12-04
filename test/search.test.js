import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FindingsIndex, ValidationError } from '../src/search.js';

const doc = JSON.parse(readFileSync(new URL('./fixtures/findings.sample.json', import.meta.url), 'utf8'));
const idx = new FindingsIndex(doc);
const ids = (res) => res.items.map((i) => i.id);

test('empty query lists everything, newest first', () => {
  const r = idx.search({ limit: 100 });
  assert.equal(r.total, doc.findings.length);
  const times = r.items.map((i) => i.observedAt).filter(Boolean);
  assert.deepEqual(times, [...times].sort().reverse());
});

test('Estonian query finds English notes and vice versa', () => {
  assert.ok(ids(idx.search({ q: 'õngitsus' })).includes('F-3'), 'phishing kit config (English) found by Estonian word');
  assert.ok(ids(idx.search({ q: 'phishing' })).includes('F-5'), 'õngitsuskampaanias found by English word');
  assert.ok(ids(idx.search({ q: 'encrypted' })).includes('F-9'), 'Šifreeritud fail');
  assert.ok(ids(idx.search({ q: 'šifreeritud' })).includes('F-10'), 'Encrypted file');
});

test('diacritics are optional, case is ignored', () => {
  const a = ids(idx.search({ q: 'Öökull' }));
  assert.deepEqual(ids(idx.search({ q: 'ookull' })), a);
  assert.deepEqual(ids(idx.search({ q: 'ÖÖKULL' })), a);
  assert.ok(a.includes('F-4') && a.includes('F-5'));
  assert.ok(ids(idx.search({ q: 'sokolaadimees' })).includes('F-21'));
});

test('entities: substring on IPs, e-mails, domains and wallets; case-insensitive', () => {
  assert.deepEqual(ids(idx.search({ q: '198.51.100' })).sort(), ['F-1', 'F-25']);
  assert.ok(ids(idx.search({ q: 'harbor.sable@raven-tundra.test' })).includes('F-7'));
  assert.ok(ids(idx.search({ q: 'RAVEN-TUNDRA' })).includes('F-7'));
  assert.ok(ids(idx.search({ q: '0xb102a05' })).includes('F-23'));
});

test('an exact entity match outranks a mention in somebody else\'s notes', () => {
  const r = idx.search({ q: '198.51.100.46' });
  assert.equal(r.items[0].id, 'F-25');
});

test('multiple words are ANDed', () => {
  const both = idx.search({ q: 'phishing config' });
  assert.deepEqual(ids(both).sort(), ['F-22', 'F-25', 'F-3']); // the three "Seen in phishing kit config" notes
  assert.equal(idx.search({ q: 'phishing zzzzzz' }).total, 0);
});

test('a concept never leaks into an unrelated entity type (stem collisions)', () => {
  const r = idx.search({ q: 'encrypted', limit: 100 });
  assert.ok(r.items.length > 0 && r.items.every((i) => i.type !== 'wallet' || /šifree|encrypt/i.test(i.notes)));
});

test('"krüpteeritud" means encrypted, not every crypto wallet (shared 5-letter stem)', () => {
  const r = idx.search({ q: 'krüpteeritud', limit: 100 });
  assert.deepEqual(ids(r).sort(), ids(idx.search({ q: 'encrypted', limit: 100 })).sort());
  assert.ok(ids(r).includes('F-9') && ids(r).includes('F-10'));
  // ...and the wallet words still find wallets only, not the "encrypted" notes.
  for (const q of ['krüptorahakott', 'krüptorahakotid', 'rahakotid', 'wallets']) {
    const w = idx.search({ q, limit: 100 });
    assert.ok(w.items.length >= 3 && w.items.every((i) => i.type === 'wallet'), q);
  }
});

test('type words are searchable ("rahakott" = wallet)', () => {
  const r = idx.search({ q: 'rahakott', limit: 100 });
  assert.ok(r.items.length >= 3 && r.items.every((i) => i.type === 'wallet'));
});

test('hyphenated type words are searchable too ("e-post", "ip-aadress")', () => {
  for (const [q, type] of [['e-post', 'email'], ['E-posti', 'email'], ['ip-aadress', 'ip'], ['IP-aadressid', 'ip']]) {
    const r = idx.search({ q, limit: 100 });
    assert.equal(r.total, idx.typeCounts()[type], q);
    assert.ok(r.items.every((i) => i.type === type), q);
  }
  assert.equal(idx.search({ q: 'e-postkast' }).total, 0);
});

test('highlight offsets point at the matched text in the original strings', () => {
  const r = idx.search({ q: 'ookull' });
  const f = r.items.find((i) => i.id === 'F-4');
  const [[s, e]] = f.highlights.entity;
  assert.equal(f.entity.slice(s, e), 'Öökull');
  const g = idx.search({ q: 'domeen' }).items.find((i) => i.id === 'F-4');
  const [[s2, e2]] = g.highlights.notes;
  assert.equal(g.notes.slice(s2, e2), 'Domeen');
  const p = idx.search({ q: 'phishing' }).items.find((i) => i.id === 'F-5');
  assert.equal(p.notes.slice(...p.highlights.notes[0]), 'õngitsuskampaanias');
});

test('filters: type, case (incl. multi-case findings and messy input), dates', () => {
  assert.ok(idx.search({ type: 'wallet', limit: 100 }).items.every((i) => i.type === 'wallet'));
  assert.ok(idx.search({ type: 'IPv4', limit: 100 }).items.every((i) => i.type === 'ip'));
  assert.deepEqual(ids(idx.search({ caseId: 'c-122' })).sort(), ['F-16', 'F-8']);
  assert.ok(ids(idx.search({ caseId: 'C-104' })).includes('F-16'));
  assert.ok(ids(idx.search({ caseId: 'C117' })).includes('F-15'));
  const day = idx.search({ from: '2026-09-10', to: '2026-09-10', limit: 100 });
  assert.deepEqual(ids(day), ['F-1']);
  assert.equal(idx.search({ from: '2027-01-01' }).total, 0);
});

test('facets count types for the query but ignore the type filter', () => {
  const all = idx.search({ q: 'phishing' });
  const onlyEmail = idx.search({ q: 'phishing', type: 'email' });
  assert.deepEqual(onlyEmail.facets, all.facets);
  assert.equal(Object.values(all.facets.types).reduce((a, b) => a + b, 0), all.total);
});

test('pagination', () => {
  const p1 = idx.search({ limit: 5, offset: 0 });
  const p2 = idx.search({ limit: 5, offset: 5 });
  assert.equal(p1.items.length, 5);
  assert.ok(!p1.items.some((a) => p2.items.some((b) => a.id === b.id)));
  assert.equal(idx.search({ limit: 5, offset: 1000 }).items.length, 0);
});

test('get / related / cases', () => {
  assert.equal(idx.get('f-6').type, 'domain');
  assert.equal(idx.get('F-6~2').type, 'wallet');
  assert.equal(idx.get('nope'), null);
  assert.deepEqual(idx.related('F-23').map((r) => r.id), ['F-24']);
  const { cases, unassignedFindings } = idx.cases();
  assert.equal(unassignedFindings, 1);
  assert.deepEqual(cases.map((c) => c.caseId).slice(0, 2), ['C-101', 'C-103']);
  assert.equal(cases.find((c) => c.caseId === 'C-104').count, 2);
});

test('bad input is a ValidationError, not a crash', () => {
  for (const bad of [{ type: 'banana' }, { limit: 0 }, { limit: 1000 }, { offset: -1 }, { from: 'yesterday-ish' }, { sort: 'x' }, { q: 'x'.repeat(500) }, { from: '2026-10-01', to: '2026-09-01' }]) {
    assert.throws(() => idx.search(bad), ValidationError, JSON.stringify(bad).slice(0, 40));
  }
});

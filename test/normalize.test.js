import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeDataset, detectShape, canonicalType } from '../src/normalize.js';

const doc = JSON.parse(readFileSync(new URL('./fixtures/findings.sample.json', import.meta.url), 'utf8'));
const { findings, report } = normalizeDataset(doc);
const byId = (id) => findings.find((f) => f.id === id);

test('keeps every record, including the ones with a duplicate id', () => {
  assert.equal(findings.length, doc.findings.length);
  const ids = findings.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique after normalisation');
  assert.equal(byId('F-6').type, 'domain');
  assert.equal(byId('F-6~2').type, 'wallet');
  assert.equal(byId('F-6~2').rawId, 'F-6');
  assert.ok(byId('F-6~2').flags.includes('id-collision'));
  assert.deepEqual(report.idCollisions, [{ id: 'F-6', renamedTo: 'F-6~2' }]);
});

test('type is corrected from the entity shape and the raw label is kept', () => {
  assert.equal(byId('F-8').type, 'domain'); // labelled "ipv4" but a domain
  assert.equal(byId('F-9').type, 'handle'); // labelled "IP" but a handle
  assert.equal(byId('F-10').type, 'email'); // " email " with spaces
  assert.equal(byId('F-11').type, 'email'); // labelled "url"
  assert.equal(byId('F-12').type, 'ip'); // labelled "Domain"
  assert.equal(byId('F-13').type, 'alias'); // "ALIAS": handle vs alias cannot be told apart, so the (cleaned) label wins
  assert.ok(byId('F-13').flags.includes('type-label-cleaned'));
  assert.equal(byId('F-14').type, 'email'); // labelled "Handle"
  assert.equal(byId('F-8').typeRaw, 'ipv4');
  assert.ok(byId('F-8').flags.includes('type-corrected'));
  assert.equal(byId('F-4').type, 'alias');
  assert.equal(byId('F-4').typeRaw, undefined, 'no typeRaw when the label was already right');
});

test('entities are trimmed but keep their case; raw value is preserved', () => {
  assert.equal(byId('F-23').entity, '0xb102a0507088360300ae70ab6ba2f2ed83b367a6');
  assert.equal(byId('F-23').entityRaw, '  0xb102a0507088360300ae70ab6ba2f2ed83b367a6 ');
  assert.equal(byId('F-7').entity, 'HARBOR.SABLE@RAVEN-TUNDRA.TEST');
  assert.equal(byId('F-5').entity, 'Öökull');
});

test('case ids: trimmed/uppercased, arrays kept, null becomes empty', () => {
  assert.deepEqual(byId('F-15').caseIds, ['C-117']);
  assert.deepEqual(byId('F-16').caseIds, ['C-104', 'C-122']);
  assert.ok(byId('F-16').flags.includes('case-multiple'));
  assert.deepEqual(byId('F-17').caseIds, []);
  assert.ok(byId('F-17').flags.includes('case-missing'));
});

test('timestamps: offsets and epoch milliseconds become UTC ISO strings', () => {
  assert.equal(byId('F-1').observedAt, '2026-09-10T11:11:30Z');
  assert.equal(byId('F-1').observedAtRaw, '2026-09-10T14:11:30+03:00');
  assert.equal(byId('F-5').observedAt, new Date(1790806458000).toISOString().replace('.000Z', 'Z'));
  assert.equal(byId('F-5').observedAtRaw, 1790806458000);
  assert.ok(byId('F-5').flags.includes('timestamp-epoch'));
  assert.equal(byId('F-2').observedAtRaw, undefined);
});

test('source urls: only http(s) is linkable, tracking params are stripped, the rest is explained', () => {
  assert.equal(byId('F-15').sourceUrl, 'https://chat.example/65984');
  assert.equal(byId('F-15').sourceUrlRaw, 'https://chat.example/65984?utm_source=telegram&utm_medium=share');
  assert.equal(byId('F-17').sourceUrl, null);
  assert.equal(byId('F-17').sourceUrlStatus, 'missing-scheme');
  assert.equal(byId('F-17').sourceUrlRaw, 'forum.example/thread/88');
  assert.equal(byId('F-18').sourceUrl, null);
  assert.equal(byId('F-18').sourceUrlStatus, 'unsafe-scheme');
  assert.equal(byId('F-19').sourceUrlStatus, 'unsafe-scheme');
  assert.equal(byId('F-20').sourceUrlStatus, 'missing');
  assert.equal(byId('F-2').sourceUrl, 'https://forum.example/31463');
});

test('notes: null/absent become an empty string and are flagged; markup is flagged but never altered', () => {
  assert.equal(byId('F-13').notes, '');
  assert.ok(byId('F-13').flags.includes('notes-missing'));
  assert.ok(byId('F-27').flags.includes('notes-missing'));
  assert.equal(byId('F-18').notes, "<script>alert('escape your output')</script>");
  assert.ok(byId('F-18').flags.includes('notes-contains-markup'));
  assert.ok(byId('F-20').flags.includes('notes-html-entities'));
  assert.equal(byId('F-20').notes, 'Price was 5 &lt; 9 & rising');
});

test('report counts what was repaired', () => {
  assert.equal(report.total, doc.findings.length);
  assert.ok(report.flags['type-corrected'].count === 5);
  assert.ok(report.flags['id-collision'].count === 1);
});

test('detectShape / canonicalType', () => {
  assert.equal(detectShape('198.51.100.4'), 'ip');
  assert.equal(detectShape('999.1.1.1'), null); // not an IP, and a TLD cannot start with a digit
  assert.equal(detectShape('2001:db8::1'), 'ip');
  assert.equal(detectShape('a@b.test'), 'email');
  assert.equal(detectShape('0x502ed0bf2a35bc83220658a70a09f2d4b69fc2d0'), 'wallet');
  assert.equal(detectShape('sable-nimbus.test'), 'domain');
  assert.equal(detectShape('Öökull'), null);
  assert.equal(canonicalType(' IPv4 '), 'ip');
  assert.equal(canonicalType('nonsense'), null);
});

test('rejects a file that is not a findings document', () => {
  assert.throws(() => normalizeDataset({ nope: 1 }), /findings/);
  assert.equal(normalizeDataset([{ id: 'F-1', type: 'ip', entity: '1.2.3.4' }]).findings.length, 1);
});

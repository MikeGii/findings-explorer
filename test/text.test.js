import test from 'node:test';
import assert from 'node:assert/strict';
import { fold, tokenize, stem, parseQuery, matchWord, conceptStems } from '../src/text.js';

test('fold keeps the string length and strips Estonian diacritics', () => {
  for (const s of ['Öökull', 'Šokolaadimees', 'Õunavaras', 'Žiletiterav', 'Mürgimadu', 'ABC-123', 'İstanbul']) {
    assert.equal(fold(s).length, s.length, s);
  }
  assert.equal(fold('Öökull'), 'ookull');
  assert.equal(fold('Šokolaadimees'), 'sokolaadimees');
  assert.equal(fold('Põrgupuur'), 'porgupuur');
});

test('tokenize returns offsets into the folded (= original-length) string', () => {
  const t = tokenize(fold('Ping 198.51.100.4, Öökull'));
  assert.deepEqual(t.map((x) => x.t), ['ping', '198', '51', '100', '4', 'ookull']);
  assert.equal('Ping 198.51.100.4, Öökull'.slice(t[5].start, t[5].end), 'Öökull');
});

test('stem is a crude 5-letter prefix for long words', () => {
  assert.equal(stem('domeen'), stem('domeeni'));
  assert.equal(stem('ip'), 'ip');
});

test('parseQuery: words vs literals, quotes trimmed, capped', () => {
  const q = parseQuery('  "Öökull" 198.51.100.4  C-104 ');
  assert.deepEqual(q.map((x) => [x.t, x.literal]), [['ookull', false], ['198.51.100.4', true], ['c-104', true]]);
  assert.equal(parseQuery('').length, 0);
  assert.equal(parseQuery('a b c d e f g h i j k').length, 8);
});

test('matchWord ranks exact > prefix > stem > synonym', () => {
  const [domeeni] = parseQuery('domeeni');
  assert.equal(matchWord(domeeni, 'domeeni'), 4);
  assert.equal(matchWord(domeeni, 'domeen'), 2); // same stem
  const [phish] = parseQuery('phishing');
  assert.equal(matchWord(phish, 'ongitsuskampaanias'), 1); // synonym across languages
  assert.equal(matchWord(phish, 'banana'), 0);
  const [reg] = parseQuery('reg');
  assert.equal(matchWord(reg, 'registreeriti'), 3); // prefix
});

test('concepts link the Estonian and English wording of the same idea', () => {
  assert.ok(conceptStems('ongitsus').has(stem('phishing')));
  assert.ok(conceptStems('serverist').size === 0);
});

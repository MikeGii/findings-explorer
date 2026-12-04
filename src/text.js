// Text helpers for Estonian + English search.
//
// - fold():     lower-case and strip diacritics WITHOUT changing the string
//               length, so match offsets found on the folded text can be used
//               to highlight the original text (õ->o, š->s, ä->a ...).
// - stem():     a deliberately crude stemmer (first 5 letters of words with 6+
//               letters). It makes "domeen"/"domeeni"/"domeenid" meet without
//               a morphology library. Imprecise, but cheap and predictable.
// - sameWord(): the stem alone is too greedy ("krüpteeritud" and
//               "krüptorahakott" share "krupt"), so two words only count as
//               forms of each other when they also differ just in the ending.
// - CONCEPTS:   a small ET<->EN glossary so that "phishing" finds
//               "õngitsuskampaanias" and the other way round.

const MARKS = /\p{M}/gu;

export function foldChar(ch) {
  const f = ch.normalize('NFD').replace(MARKS, '').toLowerCase();
  if (f.length === 1) return f;
  const l = ch.toLowerCase();
  return l.length === 1 ? l : ch;
}

export function fold(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) out += foldChar(s[i]);
  return out;
}

/** Letter/number runs of an already folded string, with offsets into it. */
export function tokenize(folded) {
  const out = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m;
  while ((m = re.exec(folded))) out.push({ t: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

export function stem(token) {
  return token.length >= 6 ? token.slice(0, 5) : token;
}

const CONCEPTS = [
  ['phishing', 'õngitsus', 'õngitsuskampaania', 'kalastus'],
  // "krüpteeritud" shares its 5-letter stem ("krupt") with "krüptorahakott" (wallet);
  // sameWord() below keeps the two apart.
  ['encrypted', 'encryption', 'šifreeritud', 'krüpteeritud'],
  ['domain', 'domeen'],
  ['log', 'logs', 'logi', 'žurnaal', 'journal'],
  ['login', 'logins', 'sisselogimine', 'sisselogimisi'],
  ['night', 'öö', 'öösel', 'öine'],
  ['user', 'kasutaja', 'account', 'konto'],
  ['message', 'sõnum', 'teade'],
  ['source', 'allikas'],
  ['unreliable', 'uncertain', 'unverified', 'ebakindel', 'kontrolli', 'kontrollima'],
  ['registered', 'registration', 'registreeriti', 'registreeritud', 'registreerimine'],
  ['attack', 'incident', 'rünnak', 'rünnakut', 'intsident'],
  ['password', 'parool', 'paroolid'],
  ['wallet', 'rahakott', 'krüptorahakott'],
  ['repeated', 'repeat', 'korduv', 'korduvaid', 'korduvalt'],
  ['leaked', 'leak', 'leke', 'lekkinud'],
  ['chat', 'vestlus'],
  ['file', 'fail', 'faili'],
  ['found', 'finding', 'leid', 'leiti', 'leitud'],
  ['same', 'sama', 'samalt'],
  ['day', 'days', 'päev', 'päeva', 'päevad'],
  ['address', 'aadress', 'aadressilt'],
  ['known', 'tuntud', 'teada'],
  ['config', 'configuration', 'seadistus', 'konfiguratsioon'],
  ['beacon', 'beaconing', 'majakas'],
];

function commonPrefix(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/**
 * Are two folded words forms of the same word? Same stem, and the shorter one
 * may differ from the longer one only in its last two letters (case endings):
 * domeen/domeenid, rünnak/rünnakut, õngitsus/õngitsuskampaanias are, but
 * krüpteeritud/krüptorahakott are not.
 */
export function sameWord(a, b) {
  return stem(a) === stem(b) && commonPrefix(a, b) >= Math.min(a.length, b.length) - 2;
}

const GROUP_WORDS = CONCEPTS.map((words) => words.map(fold));
const GROUP_STEMS = GROUP_WORDS.map((words) => new Set(words.map(stem)));

function conceptGroup(word) {
  let g = GROUP_WORDS.findIndex((words) => words.includes(word));
  if (g !== -1) return g;
  // Not a glossary word itself: take the group with the closest word form
  // ("krüpto" is nearer to "krüptorahakott" than to "krüpteeritud").
  let best = 0;
  GROUP_WORDS.forEach((words, i) => {
    for (const w of words) {
      const n = sameWord(w, word) ? commonPrefix(w, word) : 0;
      if (n > best) [best, g] = [n, i];
    }
  });
  return g;
}

/** Stems of every word that means the same as `word` (empty set if unknown). */
export function conceptStems(word) {
  const g = conceptGroup(word);
  return g === -1 ? new Set() : GROUP_STEMS[g];
}

/** Every (folded) word that means the same as `word` (empty array if unknown). */
export function conceptWords(word) {
  const g = conceptGroup(word);
  return g === -1 ? [] : GROUP_WORDS[g];
}

// Words people use for the entity *type*; they are searchable like any text.
export const TYPE_WORDS = {
  ip: ['ip', 'ip-aadress', 'ip address'],
  domain: ['domain', 'domeen'],
  email: ['email', 'e-post', 'epost'],
  wallet: ['wallet', 'rahakott', 'krüptorahakott'],
  handle: ['handle', 'username', 'kasutajanimi'],
  alias: ['alias', 'pseudonym', 'pseudonüüm', 'varjunimi'],
};

const MAX_TERMS = 8;
const MAX_TERM_LEN = 100;

/**
 * Splits a free-text query on whitespace. A chunk that is a single word is a
 * "word term" (prefix/stem/synonym matching); a chunk with punctuation such as
 * `198.51.100.4`, `C-104` or `a@b.test` is a "literal term" (substring match).
 */
export function parseQuery(q) {
  const terms = [];
  for (const chunk of String(q ?? '').trim().split(/\s+/)) {
    const t = fold(chunk.slice(0, MAX_TERM_LEN)).replace(/^["'(]+|["'),;:]+$/g, '');
    if (!t) continue;
    const toks = tokenize(t);
    if (toks.length === 0) continue;
    const literal = !(toks.length === 1 && toks[0].end - toks[0].start === t.length);
    terms.push({
      t,
      literal,
      stem: !literal && t.length >= 6 ? stem(t) : null,
      syn: literal ? null : conceptWords(t),
    });
    if (terms.length >= MAX_TERMS) break;
  }
  return terms;
}

/** How well does a document token satisfy a word term? 0 = not at all, 4 = exact. */
export function matchWord(term, tok) {
  if (tok === term.t) return 4;
  if (tok.startsWith(term.t) && term.t.length >= 2) return 3;
  if (term.stem && tok.length >= 5 && sameWord(term.t, tok)) return 2;
  if (term.syn && term.syn.some((w) => sameWord(w, tok))) return 1;
  return 0;
}

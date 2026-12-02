// Text helpers for Estonian + English search.
//
// - fold():     lower-case and strip diacritics WITHOUT changing the string
//               length, so match offsets found on the folded text can be used
//               to highlight the original text (õ->o, š->s, ä->a ...).
// - stem():     a deliberately crude stemmer (first 5 letters of words with 6+
//               letters). It makes "domeen"/"domeeni"/"domeenid" meet without
//               a morphology library. Imprecise, but cheap and predictable.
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
  // No "krüpteeritud": its 5-letter stem ("krupt") collides with "krüptorahakott" (wallet).
  ['encrypted', 'encryption', 'šifreeritud'],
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

const STEM_TO_GROUP = new Map();
const GROUP_STEMS = CONCEPTS.map((words, i) => {
  const stems = new Set(words.map((w) => stem(fold(w))));
  for (const s of stems) {
    if (!STEM_TO_GROUP.has(s)) STEM_TO_GROUP.set(s, i);
  }
  return stems;
});

/** Stems of every word that means the same as `word` (empty set if unknown). */
export function conceptStems(word) {
  const g = STEM_TO_GROUP.get(stem(word));
  return g === undefined ? new Set() : GROUP_STEMS[g];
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
      syn: literal ? null : conceptStems(t),
    });
    if (terms.length >= MAX_TERMS) break;
  }
  return terms;
}

/** How well does a document token satisfy a word term? 0 = not at all, 4 = exact. */
export function matchWord(term, tok) {
  if (tok === term.t) return 4;
  if (tok.startsWith(term.t) && term.t.length >= 2) return 3;
  if (term.stem && tok.length >= 5 && stem(tok) === term.stem) return 2;
  if (term.syn && term.syn.size > 0 && term.syn.has(stem(tok))) return 1;
  return 0;
}

// In-memory search over ~1000 findings. See README "Arhitektuur" for why this
// is a linear scan with precomputed folded/tokenised fields and not a database.

import { normalizeDataset, TYPES, canonicalType } from './normalize.js';
import { fold, tokenize, parseQuery, matchWord, TYPE_WORDS } from './text.js';

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

const MAX_QUERY_LEN = 200;
const MAX_LIMIT = 100;

function parseBound(value, name, endOfDay) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new ValidationError(`"${name}" must be an ISO date or date-time string`);
  const s = value.trim();
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
  const ms = Date.parse(dateOnly ? `${s}T00:00:00Z` : /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : `${s}Z`);
  if (!Number.isFinite(ms)) throw new ValidationError(`"${name}" is not a valid date: ${value}`);
  return dateOnly && endOfDay ? ms + 86_400_000 - 1 : ms;
}

function mergeRanges(ranges) {
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  for (const r of ranges) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

function occurrences(haystack, needle) {
  const out = [];
  if (!needle) return out;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) {
    out.push([i, i + needle.length]);
  }
  return out;
}

// Weights: entity matches matter most, then case/id, then notes, then the type words.
const NOTES_W = [0, 5, 7, 9, 12];
const META_W = [0, 6, 8, 10, 15];

export class FindingsIndex {
  constructor(rawDoc) {
    const { findings, report } = normalizeDataset(rawDoc);
    this.report = report;
    this.meta = report.meta;
    this.byId = new Map();
    this.docs = findings.map((f) => {
      const entityF = fold(f.entity);
      const notesF = fold(f.notes);
      const doc = {
        f,
        entityF,
        entityKey: `${f.type}:${f.entity.toLowerCase()}`,
        notesF,
        notesTok: tokenize(notesF),
        metaTok: tokenize(fold(TYPE_WORDS[f.type].join(' '))),
        metaF: TYPE_WORDS[f.type].map(fold),
        caseF: f.caseIds.map(fold),
        idF: fold(f.id),
        ts: f.observedAt ? Date.parse(f.observedAt) : null,
      };
      this.byId.set(f.id.toLowerCase(), doc);
      return doc;
    });
    this.byEntity = new Map();
    for (const d of this.docs) {
      if (!this.byEntity.has(d.entityKey)) this.byEntity.set(d.entityKey, []);
      this.byEntity.get(d.entityKey).push(d);
    }
  }

  get size() {
    return this.docs.length;
  }

  get(id) {
    return this.byId.get(String(id).trim().toLowerCase())?.f ?? null;
  }

  /** Other findings about the same entity (same type + same value, case-insensitive). */
  related(id, max = 50) {
    const doc = this.byId.get(String(id).trim().toLowerCase());
    if (!doc) return [];
    return (this.byEntity.get(doc.entityKey) ?? [])
      .filter((d) => d !== doc)
      .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0))
      .slice(0, max)
      .map((d) => ({ id: d.f.id, caseIds: d.f.caseIds, observedAt: d.f.observedAt }));
  }

  cases() {
    const map = new Map();
    let unassigned = 0;
    for (const { f } of this.docs) {
      if (f.caseIds.length === 0) unassigned++;
      for (const c of f.caseIds) {
        let e = map.get(c);
        if (!e) map.set(c, (e = { caseId: c, count: 0, types: {}, firstObservedAt: null, lastObservedAt: null }));
        e.count++;
        e.types[f.type] = (e.types[f.type] ?? 0) + 1;
        if (f.observedAt) {
          if (!e.firstObservedAt || f.observedAt < e.firstObservedAt) e.firstObservedAt = f.observedAt;
          if (!e.lastObservedAt || f.observedAt > e.lastObservedAt) e.lastObservedAt = f.observedAt;
        }
      }
    }
    const cases = [...map.values()].sort((a, b) => a.caseId.localeCompare(b.caseId, 'en', { numeric: true }));
    return { cases, unassignedFindings: unassigned };
  }

  typeCounts() {
    return this.report.typeCounts;
  }

  /**
   * @param {{q?: string, type?: string, caseId?: string, from?: string, to?: string,
   *          limit?: number, offset?: number, sort?: 'relevance'|'newest'|'oldest'}} opts
   */
  search(opts = {}) {
    const q = opts.q ?? '';
    if (typeof q !== 'string') throw new ValidationError('"q" must be a string');
    if (q.length > MAX_QUERY_LEN) throw new ValidationError(`"q" is longer than ${MAX_QUERY_LEN} characters`);

    let type = null;
    if (opts.type !== undefined && opts.type !== null && opts.type !== '') {
      type = canonicalType(opts.type);
      if (!type) throw new ValidationError(`Unknown type "${opts.type}". Allowed: ${TYPES.join(', ')}`);
    }
    let caseId = null;
    if (opts.caseId !== undefined && opts.caseId !== null && opts.caseId !== '') {
      if (typeof opts.caseId !== 'string') throw new ValidationError('"case" must be a string');
      const m = /^c-?(\d+)$/i.exec(opts.caseId.trim());
      caseId = m ? `C-${m[1]}` : opts.caseId.trim().toUpperCase();
    }
    const from = parseBound(opts.from, 'from', false);
    const to = parseBound(opts.to, 'to', true);
    if (from !== null && to !== null && from > to) throw new ValidationError('"from" is after "to"');

    const limit = opts.limit === undefined ? 20 : opts.limit;
    const offset = opts.offset === undefined ? 0 : opts.offset;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new ValidationError(`"limit" must be an integer between 1 and ${MAX_LIMIT}`);
    }
    if (!Number.isInteger(offset) || offset < 0) throw new ValidationError('"offset" must be an integer >= 0');
    const sort = opts.sort ?? (q.trim() ? 'relevance' : 'newest');
    if (!['relevance', 'newest', 'oldest'].includes(sort)) {
      throw new ValidationError('"sort" must be relevance, newest or oldest');
    }

    const terms = parseQuery(q);
    const facets = Object.fromEntries(TYPES.map((t) => [t, 0]));
    const hits = [];
    for (const doc of this.docs) {
      if (caseId && !doc.f.caseIds.includes(caseId)) continue;
      if (from !== null && (doc.ts === null || doc.ts < from)) continue;
      if (to !== null && (doc.ts === null || doc.ts > to)) continue;
      const score = terms.length ? this.#score(doc, terms) : 1;
      if (score === 0) continue;
      facets[doc.f.type]++; // type counts ignore the type filter on purpose
      if (type && doc.f.type !== type) continue;
      hits.push({ doc, score });
    }

    const byTime = (a, b) => (b.doc.ts ?? -Infinity) - (a.doc.ts ?? -Infinity);
    if (sort === 'relevance') hits.sort((a, b) => b.score - a.score || byTime(a, b) || a.doc.f.id.localeCompare(b.doc.f.id));
    else if (sort === 'newest') hits.sort((a, b) => byTime(a, b) || a.doc.f.id.localeCompare(b.doc.f.id));
    else hits.sort((a, b) => byTime(b, a) || a.doc.f.id.localeCompare(b.doc.f.id));

    const items = hits.slice(offset, offset + limit).map(({ doc, score }) => ({
      ...doc.f,
      score: terms.length ? score : undefined,
      highlights: terms.length ? this.#highlights(doc, terms) : { entity: [], notes: [] },
    }));
    return { total: hits.length, limit, offset, sort, facets: { types: facets }, items };
  }

  // ---- scoring ---------------------------------------------------------

  /** Sum of the best score per term; 0 as soon as one term matches nowhere (AND semantics). */
  #score(doc, terms) {
    let total = 0;
    for (const term of terms) {
      const s = this.#termScore(doc, term);
      if (s === 0) return 0;
      total += s;
    }
    return total;
  }

  #termScore(doc, term) {
    let best = 0;
    const t = term.t;
    const e = doc.entityF;
    if (e === t) best = 120;
    else if (t.length >= 3 || term.literal) {
      if (e.startsWith(t)) best = 90;
      else if (e.includes(t)) best = 60;
    }
    if (doc.idF === t) best = Math.max(best, 100);
    if (term.literal) {
      for (const c of doc.caseF) if (c === t) best = Math.max(best, 80);
      if (best < 10 && doc.notesF.includes(t)) best = 10;
      // Type words with punctuation ("e-post", "ip-aadress"), optionally with a short case ending ("e-posti").
      if (best < META_W[4] && doc.metaF.some((w) => t.startsWith(w) && t.length - w.length <= 2)) best = META_W[4];
    } else {
      let w = 0;
      for (const k of doc.notesTok) {
        const m = matchWord(term, k.t);
        if (m > w) w = m;
        if (w === 4) break;
      }
      best = Math.max(best, NOTES_W[w]);
      w = 0;
      for (const k of doc.metaTok) {
        const m = matchWord(term, k.t);
        if (m > w) w = m;
      }
      best = Math.max(best, META_W[w]);
    }
    return best;
  }

  /** Offsets [start, end) into f.entity and f.notes that the query matched. */
  #highlights(doc, terms) {
    const entity = [];
    const notes = [];
    for (const term of terms) {
      const t = term.t;
      if (doc.entityF === t) entity.push([0, t.length]);
      else if (t.length >= 3 || term.literal) entity.push(...occurrences(doc.entityF, t));
      if (term.literal) notes.push(...occurrences(doc.notesF, t));
      else {
        for (const k of doc.notesTok) if (matchWord(term, k.t) > 0) notes.push([k.start, k.end]);
      }
    }
    return { entity: mergeRanges(entity), notes: mergeRanges(notes) };
  }
}

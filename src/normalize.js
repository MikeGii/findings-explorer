// Turns the messy findings.json records into one consistent shape.
//
// Principle: never throw a record away and never silently "fix" it. Every
// repair is recorded in `flags` and the original value is kept next to the
// cleaned one (`typeRaw`, `observedAtRaw`, ...), so an analyst can always see
// what the source said.

export const TYPES = Object.freeze(['ip', 'domain', 'email', 'wallet', 'handle', 'alias']);

// Labels seen in the data (and a few obvious relatives) -> canonical type.
const LABELS = new Map(
  Object.entries({
    ip: 'ip', ipv4: 'ip', ipv6: 'ip', 'ip-address': 'ip', 'ip address': 'ip',
    domain: 'domain', hostname: 'domain', host: 'domain',
    email: 'email', 'e-mail': 'email', mail: 'email',
    wallet: 'wallet', 'crypto wallet': 'wallet', cryptowallet: 'wallet',
    handle: 'handle', username: 'handle', user: 'handle',
    alias: 'alias', nickname: 'alias', pseudonym: 'alias',
  }),
);

/** Canonical type for a user supplied label (also used for the API/MCP type filter). */
export function canonicalType(label) {
  if (typeof label !== 'string') return null;
  return LABELS.get(label.trim().toLowerCase()) ?? null;
}

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4 = new RegExp(`^${OCTET}(?:\\.${OCTET}){3}$`);
const IPV6 = /^(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const WALLET_EVM = /^0x[0-9a-f]{40}$/i;
const WALLET_OTHER = /^(?:bc1[0-9a-z]{25,60}|[13][1-9A-HJ-NP-Za-km-z]{25,34}|T[1-9A-HJ-NP-Za-km-z]{33})$/;
const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i;

/** What the entity string itself looks like. Returns null for "free-form name". */
export function detectShape(entity) {
  if (IPV4.test(entity) || IPV6.test(entity)) return 'ip';
  if (EMAIL.test(entity)) return 'email';
  if (WALLET_EVM.test(entity) || WALLET_OTHER.test(entity)) return 'wallet';
  if (DOMAIN.test(entity)) return 'domain';
  return null;
}

function resolveType(rawType, entity, flags) {
  const label = canonicalType(rawType);
  const shape = detectShape(entity);
  let type;
  if (shape) {
    // The entity's own shape is stronger evidence than a (possibly wrong) label.
    type = shape;
  } else if (label === 'handle' || label === 'alias') {
    type = label;
  } else {
    // handle vs alias cannot be told apart reliably; a single capitalised word
    // (Öökull, Šokolaadimees) is how the pseudonyms in this data look.
    type = /^\p{Lu}\p{L}+$/u.test(entity) ? 'alias' : 'handle';
    flags.push('type-guessed');
  }
  if (label !== type) flags.push('type-corrected');
  else if (typeof rawType === 'string' && rawType !== type) flags.push('type-label-cleaned');
  return type;
}

function normalizeCaseIds(raw, flags) {
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,;|]+/) : [];
  const out = [];
  for (const p of parts) {
    if (typeof p !== 'string') continue;
    const s = p.trim();
    if (!s) continue;
    const m = /^c-?(\d+)$/i.exec(s);
    const id = m ? `C-${m[1]}` : s.toUpperCase();
    if (!m) flags.push('case-unrecognised');
    if (!out.includes(id)) out.push(id);
    if (s !== id) flags.push('case-cleaned');
  }
  if (out.length === 0) flags.push('case-missing');
  if (out.length > 1) flags.push('case-multiple');
  return out;
}

function normalizeTime(raw, flags) {
  if (raw === null || raw === undefined || raw === '') {
    flags.push('timestamp-missing');
    return null;
  }
  let ms = NaN;
  if (typeof raw === 'number' || (typeof raw === 'string' && /^\d{9,}$/.test(raw.trim()))) {
    let n = Number(raw);
    if (n < 1e11) n *= 1000; // looks like epoch seconds
    ms = n;
    flags.push('timestamp-epoch');
  } else if (typeof raw === 'string') {
    let s = raw.trim().replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T');
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += 'T00:00:00';
    const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s);
    if (!hasZone) {
      s += 'Z';
      flags.push('timestamp-assumed-utc');
    } else if (!/Z$/i.test(s)) {
      flags.push('timestamp-offset');
    }
    ms = Date.parse(s);
  }
  if (!Number.isFinite(ms)) {
    flags.push('timestamp-invalid');
    return null;
  }
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

function normalizeUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return { url: null, status: 'missing' };
  const s = raw.trim();
  let u;
  try {
    u = new URL(s);
  } catch {
    // "forum.example/thread/88": looks like a link but has no scheme. Guessing
    // http vs https would be inventing data, so it is shown but not linked.
    return { url: null, status: /^[\w-]+(?:\.[\w-]+)+(?:[/?#]|$)/.test(s) ? 'missing-scheme' : 'invalid' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { url: null, status: 'unsafe-scheme' };
  let stripped = false;
  for (const k of [...u.searchParams.keys()]) {
    if (/^utm_/i.test(k)) {
      u.searchParams.delete(k);
      stripped = true;
    }
  }
  return { url: u.toString(), status: stripped || s !== u.toString() ? 'cleaned' : 'ok' };
}

/**
 * @param {unknown} doc  parsed findings.json (`{_meta, findings: []}` or a bare array)
 * @returns {{findings: object[], report: object}}
 */
export function normalizeDataset(doc) {
  const rows = Array.isArray(doc) ? doc : Array.isArray(doc?.findings) ? doc.findings : null;
  if (!rows) throw new Error('findings.json: expected an array or an object with a "findings" array');

  const seenIds = new Map();
  const findings = [];
  const flagCounts = {};
  const flagExamples = {};
  const collisions = [];

  rows.forEach((raw, i) => {
    const flags = [];
    const r = raw && typeof raw === 'object' ? raw : {};

    // id: must be unique, the data has two ids that point at different findings.
    let id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `UNKNOWN-${i + 1}`;
    const rawId = id;
    if (id.startsWith('UNKNOWN-')) flags.push('id-missing');
    const n = (seenIds.get(rawId) ?? 0) + 1;
    seenIds.set(rawId, n);
    if (n > 1) {
      id = `${rawId}~${n}`;
      flags.push('id-collision');
      collisions.push({ id: rawId, renamedTo: id });
    }

    const entityRaw = typeof r.entity === 'string' ? r.entity : String(r.entity ?? '');
    const entity = entityRaw.trim();
    if (entity !== entityRaw) flags.push('entity-trimmed');
    if (!entity) flags.push('entity-missing');

    const type = resolveType(r.type, entity, flags);
    const caseFlags = [];
    const caseIds = normalizeCaseIds(r.caseId, caseFlags);
    flags.push(...caseFlags);
    const observedAt = normalizeTime(r.observedAt, flags);
    const src = normalizeUrl(r.sourceUrl);
    if (src.status !== 'ok') flags.push(`source-${src.status}`);

    let notes = '';
    if (typeof r.notes === 'string') notes = r.notes.trim();
    if (!notes) flags.push('notes-missing');
    if (/<\/?[a-z!][^>]*>/i.test(notes)) flags.push('notes-contains-markup');
    if (/&(?:[a-z]+|#\d+);/i.test(notes)) flags.push('notes-html-entities');

    const f = { id, type, entity, caseIds, observedAt, sourceUrl: src.url, notes, flags: [...new Set(flags)] };
    if (id !== rawId) f.rawId = rawId;
    if (typeof r.type !== 'string' || r.type !== type) f.typeRaw = r.type ?? null;
    if (entityRaw !== entity) f.entityRaw = entityRaw;
    if (f.observedAt !== r.observedAt) f.observedAtRaw = r.observedAt ?? null;
    if (src.status !== 'ok') f.sourceUrlStatus = src.status;
    if (src.url !== r.sourceUrl) f.sourceUrlRaw = r.sourceUrl ?? null;
    findings.push(f);

    for (const fl of f.flags) {
      flagCounts[fl] = (flagCounts[fl] ?? 0) + 1;
      (flagExamples[fl] ??= []).length < 5 && flagExamples[fl].push(f.id);
    }
  });

  const typeCounts = Object.fromEntries(TYPES.map((t) => [t, findings.filter((f) => f.type === t).length]));
  const report = {
    total: findings.length,
    meta: !Array.isArray(doc) && doc?._meta ? doc._meta : null,
    typeCounts,
    flags: Object.fromEntries(
      Object.entries(flagCounts)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => [k, { count: v, examples: flagExamples[k] }]),
    ),
    idCollisions: collisions,
  };
  return { findings, report };
}

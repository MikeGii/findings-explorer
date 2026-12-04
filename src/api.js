// JSON HTTP API used by the web UI.
//
//   GET /api/findings?q=&type=&case=&from=&to=&sort=&limit=&offset=
//   GET /api/findings/:id          (one finding + other findings about the same entity)
//   GET /api/cases                 (cases with counts)
//   GET /api/types                 (type counts)
//   GET /api/quality               (what was repaired/flagged while loading the data)

import { ValidationError } from './search.js';

function intParam(params, name) {
  const v = params.get(name);
  if (v === null || v === '') return undefined;
  if (!/^-?\d+$/.test(v)) throw new ValidationError(`"${name}" must be an integer`);
  return Number(v);
}

const err = (status, code, message) => ({ status, body: { error: { code, message } } });

/** @returns {{status: number, body: unknown}} */
export function handleApi(index, method, url) {
  if (method !== 'GET' && method !== 'HEAD') return err(405, 'method_not_allowed', 'Only GET is supported');
  // Trailing slashes are trimmed with a loop: /\/+$/ backtracks quadratically on a
  // path made of slashes, and the path length is only bounded by Node's header limit.
  let end = url.pathname.length;
  while (end > 0 && url.pathname.charCodeAt(end - 1) === 47) end--;
  const path = url.pathname.slice(0, end);
  const p = url.searchParams;

  try {
    if (path === '/api/findings') {
      const res = index.search({
        q: p.get('q') ?? '',
        type: p.get('type') ?? undefined,
        caseId: p.get('case') ?? undefined,
        from: p.get('from') ?? undefined,
        to: p.get('to') ?? undefined,
        sort: p.get('sort') ?? undefined,
        limit: intParam(p, 'limit'),
        offset: intParam(p, 'offset'),
      });
      return { status: 200, body: res };
    }

    const m = /^\/api\/findings\/(.+)$/.exec(path);
    if (m) {
      let id;
      try {
        id = decodeURIComponent(m[1]);
      } catch {
        return err(400, 'bad_request', 'Malformed id');
      }
      const finding = index.get(id);
      if (!finding) return err(404, 'not_found', `No finding with id "${id}"`);
      return { status: 200, body: { finding, related: index.related(finding.id) } };
    }

    if (path === '/api/cases') return { status: 200, body: index.cases() };
    if (path === '/api/types') return { status: 200, body: { types: index.typeCounts(), total: index.size } };
    if (path === '/api/quality') return { status: 200, body: index.report };
  } catch (e) {
    if (e instanceof ValidationError) return err(400, 'bad_request', e.message);
    console.error('API internal error:', e);
    return err(500, 'internal', 'Internal error');
  }
  return err(404, 'not_found', 'Unknown API endpoint');
}

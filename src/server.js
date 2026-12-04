// HTTP server: JSON API (/api/*). The UI and the MCP endpoint are added on top of this.
// No third-party dependencies on purpose (see README).

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { FindingsIndex } from './search.js';
import { handleApi } from './api.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

const sendJson = (res, status, obj, headers = {}) =>
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });

export async function createApp({ findingsPath }) {
  let raw;
  try {
    raw = await readFile(findingsPath, 'utf8');
  } catch (e) {
    throw new Error(`Cannot read findings file "${findingsPath}": ${e.message}. Put findings.json there or set FINDINGS_PATH.`);
  }
  const index = new FindingsIndex(JSON.parse(raw));

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');

      if (url.pathname === '/healthz') return sendJson(res, 200, { status: 'ok', findings: index.size });

      if (url.pathname.startsWith('/api/')) {
        const r = handleApi(index, req.method, url);
        return sendJson(res, r.status, r.body);
      }

      return sendJson(res, 404, { error: { code: 'not_found', message: 'Not found' } });
    } catch (e) {
      console.error('Unhandled error:', e);
      if (!res.headersSent) sendJson(res, 500, { error: { code: 'internal', message: 'Internal error' } });
      else res.end();
    }
  });

  return { server, index };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? '0.0.0.0';
  const findingsPath = process.env.FINDINGS_PATH ?? path.join(here, '..', 'data', 'findings.json');
  try {
    const { server, index } = await createApp({ findingsPath });
    server.listen(port, host, () => console.log(`findings-explorer: ${index.size} findings loaded, listening on http://${host}:${port}`));
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

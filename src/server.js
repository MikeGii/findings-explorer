// HTTP server: static UI, JSON API (/api/*) and the MCP endpoint (/mcp).
// No third-party dependencies on purpose (see README).

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { FindingsIndex } from './search.js';
import { handleApi } from './api.js';
import { createMcpHandler } from './mcp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 1024 * 1024;

// Names this service answers to. A web page that reaches the server through DNS
// rebinding still sends its own name in the Host header, so every other name is
// refused. This is what makes the same-host Origin check in mcp.js trustworthy.
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

function hostName(header) {
  if (!header) return null;
  try {
    return new URL(`http://${header}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/bg.webp': ['bg.webp', 'image/webp'],
};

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

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Body too large'), { code: 'TOO_LARGE' }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function createApp({ findingsPath, publicDir = path.join(here, '..', 'public'), allowedOrigins = [], allowedHosts = [] }) {
  const hosts = new Set([...LOCAL_HOSTS, ...allowedHosts.map((h) => h.toLowerCase())]);
  let raw;
  try {
    raw = await readFile(findingsPath, 'utf8');
  } catch (e) {
    throw new Error(`Cannot read findings file "${findingsPath}": ${e.message}. Put findings.json there or set FINDINGS_PATH.`);
  }
  const index = new FindingsIndex(JSON.parse(raw));
  const mcp = createMcpHandler(index, { allowedOrigins });

  const files = {};
  for (const [route, [file, type]] of Object.entries(STATIC)) {
    files[route] = { body: await readFile(path.join(publicDir, file)), type };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');

      if (!hosts.has(hostName(req.headers.host))) {
        const message = 'Host header not allowed. Use localhost or list the name in ALLOWED_HOSTS.';
        return url.pathname === '/mcp'
          ? sendJson(res, 403, { jsonrpc: '2.0', id: null, error: { code: -32600, message } })
          : sendJson(res, 403, { error: { code: 'host_not_allowed', message } });
      }

      if (url.pathname === '/mcp') {
        let body = '';
        if (req.method === 'POST') {
          try {
            body = await readBody(req);
          } catch (e) {
            if (e.code === 'TOO_LARGE') {
              return sendJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request body too large' } });
            }
            throw e;
          }
        }
        const r = mcp({ method: req.method, headers: req.headers, body });
        if (r.payload === null) return send(res, r.status, '', { 'Cache-Control': 'no-store', ...r.headers });
        return sendJson(res, r.status, r.payload, r.headers);
      }

      if (url.pathname === '/healthz') return sendJson(res, 200, { status: 'ok', findings: index.size });

      if (url.pathname.startsWith('/api/')) {
        const r = handleApi(index, req.method, url);
        return sendJson(res, r.status, r.body);
      }

      const file = files[url.pathname];
      if (file && (req.method === 'GET' || req.method === 'HEAD')) {
        return send(res, 200, req.method === 'HEAD' ? '' : file.body, { 'Content-Type': file.type, 'Cache-Control': 'no-cache' });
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

/** Settings from the environment. The service has no authentication, so it listens on loopback unless told otherwise. */
export function readConfig(env = process.env) {
  const list = (v) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '127.0.0.1',
    findingsPath: env.FINDINGS_PATH ?? path.join(here, '..', 'data', 'findings.json'),
    allowedOrigins: list(env.MCP_ALLOWED_ORIGINS),
    allowedHosts: list(env.ALLOWED_HOSTS),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { port, host, findingsPath, allowedOrigins, allowedHosts } = readConfig();
  try {
    const { server, index } = await createApp({ findingsPath, allowedOrigins, allowedHosts });
    server.listen(port, host, () => console.log(`findings-explorer: ${index.size} findings loaded, listening on http://${host}:${port}`));
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

// Local UI server: static UI, report files,
// Server-Sent Events for live updates, JSON POST for commands and hook events.
// Security: binds to 127.0.0.1 only, rejects foreign Host headers (DNS rebinding)
// and foreign Origins, only accepts application/json POSTs (forces CORS preflight),
// and – when a token is set – requires it for everything except the static UI files:
// header X-Publish-Check-Token for POSTs, query parameter ?t= for /events and /files.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const BASE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-cache' };
const CSP_UI = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const CSP_REPORT = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const TOKEN_HEADER = 'x-publish-check-token';

function send(res, code, body = '', headers = {}) {
  if (res.headersSent) return res.destroy();
  res.writeHead(code, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

function serveFile(req, res, file, { report = false, sandbox = false } = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'nicht gefunden');
    const ext = path.extname(file).toLowerCase();
    // Agent-generated files are shown as plain text, never executed under the studio origin.
    const type = sandbox && !['.json', '.md'].includes(ext) ? 'text/plain; charset=utf-8' : TYPES[ext] || 'application/octet-stream';
    const headers = { ...BASE_HEADERS, 'Content-Type': type, 'Content-Security-Policy': report || sandbox ? CSP_REPORT : CSP_UI };
    if (sandbox) headers['Content-Security-Policy'] += '; sandbox';
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
}

const sameToken = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * @param {object} o
 * @param {number} [o.port] preferred port (0 = any free port); if taken, the next ones are tried
 * @param {string} [o.token] secret required for API, events, files and hooks (recommended)
 * @param {(urlPath: string) => string|null} o.resolveFile maps /files/... to an absolute file (or null)
 * @param {() => object} o.snapshot
 * @param {(cmd: object) => any} o.onCommand
 * @param {(path: string, body: object) => any} [o.onPost] extra POST routes (e.g. hooks)
 */
export function createHub({ port = 0, token, resolveFile, snapshot, onCommand, onPost }) {
  const clients = new Set();
  let actualPort = port;

  const allowedHost = (h) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(h || '');
  const allowedOrigin = (o) => !o || o === `http://localhost:${actualPort}` || o === `http://127.0.0.1:${actualPort}`;
  const authorized = (req, url) => !token || sameToken(req.headers[TOKEN_HEADER], token) || sameToken(url.searchParams.get('t'), token);

  async function handle(req, res) {
    if (!allowedHost(req.headers.host) || !allowedOrigin(req.headers.origin)) return send(res, 403, 'verboten');
    let url, p;
    try { url = new URL(req.url, 'http://x'); p = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'ungültige Anfrage'); }
    if (p.includes('\0')) return send(res, 400, 'ungültige Anfrage');

    if (req.method === 'POST') {
      if (!/^application\/json(;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415, 'nur application/json');
      if (!authorized(req, url)) return send(res, 401, 'Schlüssel fehlt oder ist falsch');
      let body = '';
      for await (const c of req) { body += c; if (body.length > 1e6) return res.destroy(); }
      let data;
      try { data = JSON.parse(body || '{}'); } catch { return send(res, 400, 'kein gültiges JSON'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return send(res, 400, 'JSON-Objekt erwartet');
      try {
        const result = p === '/api/cmd' ? await onCommand(data) : onPost ? await onPost(p, data) : undefined;
        if (result === undefined && p !== '/api/cmd') return send(res, 404, 'nicht gefunden');
        send(res, 200, JSON.stringify({ ok: true, ...(result && typeof result === 'object' ? result : {}) }), { 'Content-Type': 'application/json; charset=utf-8' });
      } catch (e) {
        send(res, 200, JSON.stringify({ ok: false, error: e.message }), { 'Content-Type': 'application/json; charset=utf-8' });
      }
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Methode nicht erlaubt', { Allow: 'GET, HEAD, POST' });

    if (p === '/events') {
      if (!authorized(req, url)) return send(res, 401, 'Schlüssel fehlt oder ist falsch');
      res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.socket?.setNoDelay(true);
      res.write(`data: ${JSON.stringify({ type: 'snapshot', ...snapshot() })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 15000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (p.startsWith('/files/')) {
      if (!authorized(req, url)) return send(res, 401, 'Schlüssel fehlt oder ist falsch');
      const file = resolveFile?.(p.slice(7));
      if (!file) return send(res, 404, 'nicht gefunden');
      const report = p.endsWith('/bericht.html');
      return serveFile(req, res, file, { report, sandbox: !report });
    }
    const file = path.resolve(PUBLIC, p === '/' ? 'index.html' : p.slice(1));
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'verboten');
    serveFile(req, res, file);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => send(res, 500, 'interner Fehler'));
  });

  function broadcast(msg) {
    const data = `data: ${JSON.stringify(msg)}\n\n`;
    for (const c of clients) c.write(data);
  }

  const listening = new Promise((resolve, reject) => {
    const tryListen = (p, attempt = 0) => {
      server.once('error', (e) => {
        if (e.code === 'EADDRINUSE' && attempt < 20) tryListen(p ? p + 1 : 0, attempt + 1);
        else reject(e);
      });
      server.listen(p, '127.0.0.1', () => { actualPort = server.address().port; resolve(`http://localhost:${actualPort}`); });
    };
    tryListen(port);
  });

  function close() {
    for (const c of clients) c.destroy();
    clients.clear();
    return new Promise((r) => server.close(() => r()));
  }

  return { broadcast, listening, close, get port() { return actualPort; } };
}

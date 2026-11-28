// Tests for plugin/server/hub.mjs (local HTTP server) and plugin/hooks/relay.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-test-'));
process.env.PUBLISH_CHECK_HOME = path.join(TMP, 'home');
const TOKEN = 'geheim-123';
let hub, port, posts = [];

before(async () => {
  const { createHub } = await import(path.join(ROOT, 'plugin', 'server', 'hub.mjs'));
  fs.writeFileSync(path.join(TMP, 'bericht.html'), '<h1>Bericht</h1>');
  fs.writeFileSync(path.join(TMP, 'agent.html'), '<script>alert(1)</script>');
  hub = createHub({
    port: 0, token: TOKEN,
    resolveFile: (rel) => ({ 'r1/bericht.html': path.join(TMP, 'bericht.html'), 'r1/agent.html': path.join(TMP, 'agent.html') }[rel] || null),
    snapshot: () => ({ runs: [] }),
    onCommand: (m) => { if (m.cmd === 'boom') throw new Error('kaputt'); return { echo: m.cmd }; },
    onPost: (p, body) => { if (p !== '/hook') return undefined; posts.push(body); return { output: { ok: 1 } }; },
  });
  await hub.listening;
  port = hub.port;
});
after(async () => { await hub.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

function req(p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; if (res.headers['content-type']?.startsWith('text/event-stream')) { res.destroy(); resolve({ status: res.statusCode, headers: res.headers, body: data }); } });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
const json = (p, data, headers = {}) => req(p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Publish-Check-Token': TOKEN, ...headers }, body: JSON.stringify(data) });

test('liefert die Oberfläche mit Sicherheits-Headern', async () => {
  const r = await req('/');
  assert.equal(r.status, 200);
  assert.match(r.body, /<html lang="de">/);
  assert.match(r.headers['content-security-policy'], /script-src 'self'/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
  assert.equal((await req('/app.js')).status, 200);
});

test('403 bei fremdem Host oder Origin', async () => {
  assert.equal((await req('/', { headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await req('/', { headers: { Host: `localhost.evil.example:${port}` } })).status, 403);
  assert.equal((await req('/', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await req('/', { headers: { Origin: 'null' } })).status, 403);
  assert.equal((await json('/api/cmd', { cmd: 'x' }, { Origin: 'http://localhost:1' })).status, 403);
  assert.equal((await req('/', { headers: { Origin: `http://localhost:${port}` } })).status, 200);
});

test('400 bei kaputter URL (GET /% und Nullbyte), Server läuft weiter', async () => {
  assert.equal((await req('/%')).status, 400);
  assert.equal((await req('/%00')).status, 400);
  assert.equal((await req('/files/r1/%E0%A4%A')).status, 400);
  assert.equal((await req('/')).status, 200);
});

test('415 bei POST ohne JSON, 400 bei ungültigem JSON', async () => {
  assert.equal((await req('/api/cmd', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal((await req('/api/cmd', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await req('/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/jsonx', 'X-Publish-Check-Token': TOKEN }, body: '{}' })).status, 415);
  assert.equal((await req('/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Publish-Check-Token': TOKEN }, body: '{x' })).status, 400);
  assert.equal((await req('/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Publish-Check-Token': TOKEN }, body: '[1]' })).status, 400);
});

test('Token: ohne Schlüssel 401 für API, Hook, Events und Dateien', async () => {
  assert.equal((await json('/api/cmd', { cmd: 'x' }, { 'X-Publish-Check-Token': 'falsch' })).status, 401);
  assert.equal((await req('/hook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await req('/events')).status, 401);
  assert.equal((await req('/files/r1/bericht.html')).status, 401);
  assert.equal(posts.length, 0);
});

test('Befehle und Hooks mit Schlüssel', async () => {
  const ok = await json('/api/cmd', { cmd: 'start' });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), { ok: true, echo: 'start' });
  assert.deepEqual(JSON.parse((await json('/api/cmd', { cmd: 'boom' })).body), { ok: false, error: 'kaputt' });
  const h = await json('/hook', { hook_event_name: 'PreToolUse' });
  assert.deepEqual(JSON.parse(h.body), { ok: true, output: { ok: 1 } });
  assert.equal(posts.length, 1);
  assert.equal((await json('/gibtsnicht', {})).status, 404);
});

test('Events und Dateien mit ?t=; Agenten-HTML nur als Text', async () => {
  const ev = await req(`/events?t=${TOKEN}`);
  assert.equal(ev.status, 200);
  assert.match(ev.body, /"type":"snapshot"/);
  const rep = await req(`/files/r1/bericht.html?t=${TOKEN}`);
  assert.equal(rep.status, 200);
  assert.match(rep.headers['content-type'], /text\/html/);
  assert.match(rep.headers['content-security-policy'], /default-src 'none'/);
  const ag = await req(`/files/r1/agent.html?t=${TOKEN}`);
  assert.match(ag.headers['content-type'], /text\/plain/);
  assert.match(ag.headers['content-security-policy'], /sandbox/);
  assert.equal((await req(`/files/r1/../../etc/passwd?t=${TOKEN}`)).status, 404);
});

test('Pfad-Traversal und fremde Methoden', async () => {
  assert.equal((await req('/..%2F..%2Fpackage.json')).status, 403);
  assert.equal((await req('/nix.js')).status, 404);
  assert.equal((await req('/', { method: 'PUT' })).status, 405);
  assert.equal((await req('/', { method: 'HEAD' })).status, 200);
});

function runRelay(env, ev) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'plugin', 'hooks', 'relay.mjs')], { env: { ...process.env, ...env } });
    let out = '';
    p.stdout.on('data', (c) => (out += c));
    p.on('close', (code) => resolve({ code, out }));
    p.stdin.end(JSON.stringify(ev));
  });
}

test('relay.mjs sendet den Schlüssel aus der Port-Datei mit und ignoriert veraltete Port-Dateien', async () => {
  const { portFile } = await import(path.join(ROOT, 'plugin', 'server', 'portfile.mjs'));
  const project = path.join(TMP, 'projekt');
  const pf = portFile(project);
  assert.ok(pf.startsWith(process.env.PUBLISH_CHECK_HOME));
  fs.mkdirSync(path.dirname(pf), { recursive: true });
  fs.writeFileSync(pf, JSON.stringify({ port, pid: process.pid, token: TOKEN }));
  const before = posts.length;
  const r = await runRelay({ CLAUDE_PROJECT_DIR: project }, { hook_event_name: 'PostToolUse', tool_name: 'Read' });
  assert.equal(r.code, 0);
  assert.equal(r.out, '{"ok":1}');
  assert.equal(posts.length, before + 1);
  // wrong token: request is refused, relay stays silent and never blocks Claude Code
  fs.writeFileSync(pf, JSON.stringify({ port, pid: process.pid, token: 'falsch' }));
  assert.deepEqual(await runRelay({ CLAUDE_PROJECT_DIR: project }, {}), { code: 0, out: '' });
  // server process gone: nothing is sent
  fs.writeFileSync(pf, JSON.stringify({ port, pid: 2 ** 22 + 12345, token: TOKEN }));
  assert.deepEqual(await runRelay({ CLAUDE_PROJECT_DIR: project }, {}), { code: 0, out: '' });
  assert.equal(posts.length, before + 1);
  // no port file at all
  assert.deepEqual(await runRelay({ CLAUDE_PROJECT_DIR: path.join(TMP, 'anderes') }, {}), { code: 0, out: '' });
});

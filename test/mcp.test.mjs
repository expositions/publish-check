// Smoke test for plugin/server/mcp.mjs over stdio: handshake, tools, port file, clean shutdown.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-test-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('MCP-Server: Handshake, Werkzeuge, Port-Datei 0600, sauberes Beenden', async () => {
  const project = path.join(TMP, 'projekt');
  fs.mkdirSync(project);
  const env = { ...process.env, PUBLISH_CHECK_HOME: path.join(TMP, 'home'), PUBLISH_CHECK_PORT: '0', PUBLISH_CHECK_NO_BROWSER: '1', CLAUDE_PROJECT_DIR: project };
  const p = spawn(process.execPath, [path.join(ROOT, 'plugin', 'server', 'mcp.mjs')], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let buf = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); pending.get(m.id)?.(m); }
  });
  let id = 0;
  const call = (method, params) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  try {
    const init = await call('initialize', { protocolVersion: '2025-06-18' });
    const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin', '.claude-plugin', 'plugin.json'), 'utf8')).version;
    assert.equal(init.result.serverInfo.version, version);
    const tools = (await call('tools/list')).result.tools.map((t) => t.name);
    assert.deepEqual(tools, ['pc_start', 'pc_oberflaeche', 'pc_next', 'pc_begin', 'pc_done', 'pc_status']);
    const status = (await call('tools/call', { name: 'pc_status', arguments: {} })).result.content[0].text;
    assert.match(status, /Live-Oberfläche: http:\/\/localhost:\d+\/\?t=[0-9a-f]{48}/);
    const next = JSON.parse((await call('tools/call', { name: 'pc_next', arguments: { wait_seconds: 0 } })).result.content[0].text);
    assert.equal(next.status, 'idle');
    const invalid = await call('tools/call', { name: 'pc_start', arguments: { ziel: project, modus: 'turbo' } });
    assert.equal(invalid.result.isError, true);
    assert.match(invalid.result.content[0].text, /Ungültige Eingabe: „modus“ muss einer dieser Werte sein/);
    const bad = await call('tools/call', { name: 'pc_done', arguments: { task_id: 'gibtsnicht' } });
    assert.equal(bad.result.isError, true);
    assert.equal((await call('quatsch')).error.code, -32601);

    const { portFile } = await import(path.join(ROOT, 'plugin', 'server', 'portfile.mjs'));
    process.env.PUBLISH_CHECK_HOME = env.PUBLISH_CHECK_HOME;
    const pf = portFile(project);
    const info = JSON.parse(fs.readFileSync(pf, 'utf8'));
    assert.equal(info.pid, p.pid);
    assert.match(info.token, /^[0-9a-f]{48}$/);
    assert.ok(status.includes(info.token));
    if (process.platform !== 'win32') assert.equal(fs.statSync(pf).mode & 0o777, 0o600);

    const exited = new Promise((r) => p.on('exit', r));
    p.stdin.end();
    assert.equal(await exited, 0);
    assert.ok(!fs.existsSync(pf), 'Port-Datei wird beim Beenden entfernt');
  } finally {
    p.kill();
  }
});

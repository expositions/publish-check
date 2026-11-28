#!/usr/bin/env node
// publish-check MCP server (stdio JSON-RPC, no npm dependencies). Hosts the live UI.
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createHub } from './hub.mjs';
import { Studio } from './studio.mjs';
import { portFile, writePrivate } from './portfile.mjs';
import { DEFAULT_AREAS } from '../scripts/pc.mjs';
import { nodeVersionProblem, validateCommand, validateToolArgs } from './validate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch { return '0.0.0'; } })();

const envOk = (v) => v && !v.includes('${');
const PROJECT = envOk(process.env.CLAUDE_PROJECT_DIR) ? process.env.CLAUDE_PROJECT_DIR : process.cwd();
const log = (...a) => process.stderr.write(a.join(' ') + '\n');

// Too old Node: warn on stderr and in every tool answer, but keep running as far as possible.
const NODE_WARNUNG = nodeVersionProblem();
if (NODE_WARNUNG) log(`WARNUNG: ${NODE_WARNUNG}`);

// never let one bad request or timer take the whole server (and the running check) down
process.on('uncaughtException', (e) => log('Unerwarteter Fehler:', e?.stack || e));
process.on('unhandledRejection', (e) => log('Unerwarteter Fehler:', e?.stack || e));

// Secret for the UI, the API and the hook relay. Changes on every server start.
const TOKEN = randomBytes(24).toString('hex');
const studio = new Studio();
const hub = createHub({
  port: /^\d+$/.test(process.env.PUBLISH_CHECK_PORT || '') ? +process.env.PUBLISH_CHECK_PORT : 4360,
  token: TOKEN,
  resolveFile: (rel) => studio.resolveFile(rel),
  snapshot: () => ({ ...studio.snapshot(), projekt: PROJECT, bereichsVorlagen: Object.entries(DEFAULT_AREAS).map(([slug, a]) => ({ slug, titel: a.titel })) }),
  onCommand: async (raw) => {
    const m = validateCommand(raw);
    switch (m.cmd) {
      case 'start': { const r = studio.start({ ziel: m.ziel, bereiche: m.bereiche, modus: m.modus, neu: !!m.neu }); return { id: r.id, dispatcher: studio.dispatcherOnline() }; }
      case 'stop': return studio.stop(m.id);
      case 'retry': return studio.retry(m.id, m.area, m.stage);
      case 'send': return studio.send(m.id, m.area, m.text);
      case 'remove': return studio.remove(m.id);
      case 'maxParallel': return studio.setMaxParallel(m.value);
      case 'getLog': return { events: studio.getLog(m.id, m.area, m.stage) };
      default: throw new Error(`Unbekannter Befehl ${m.cmd}`);
    }
  },
  onPost: (p, body) => (p === '/hook' ? studio.hook(body) : undefined),
});
studio.on('msg', hub.broadcast);
const BASE_URL = await hub.listening.catch((e) => { log('UI-Server:', e.message); return null; });
const UI_URL = BASE_URL ? `${BASE_URL}/?t=${TOKEN}` : null;
const uiText = () => UI_URL || 'nicht verfügbar (der lokale Server konnte keinen Port öffnen – PUBLISH_CHECK_PORT setzen)';
setInterval(() => hub.broadcast({ type: 'dispatcher', online: studio.dispatcherOnline() }), 15000).unref();
setInterval(() => studio.sweep(), 60000).unref();

const PORT_FILE = portFile(PROJECT);
if (BASE_URL) {
  try { writePrivate(PORT_FILE, JSON.stringify({ port: hub.port, pid: process.pid, project: PROJECT, token: TOKEN })); } catch (e) { log('Port-Datei:', e.message); }
}
const cleanup = () => {
  studio.flush();
  try { if (JSON.parse(fs.readFileSync(PORT_FILE, 'utf8')).pid === process.pid) fs.unlinkSync(PORT_FILE); } catch {}
};

let opened = false;
function openBrowser() {
  if (opened || !UI_URL || process.env.PUBLISH_CHECK_NO_BROWSER) return;
  opened = true;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [UI_URL]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', UI_URL]] : ['xdg-open', [UI_URL]];
  try { spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', (e) => log('Browser nicht geöffnet:', e.message)).unref(); } catch (e) { log('Browser nicht geöffnet:', e.message); }
}

const text = (t) => ({ content: [{ type: 'text', text: NODE_WARNUNG ? `WARNUNG: ${NODE_WARNUNG}\n${t}` : t }] });
const TOOLS = [
  {
    name: 'pc_start',
    description: 'Startet einen Veröffentlichungscheck für einen Ordner und öffnet die Live-Oberfläche. modus: schnell (nur kritische/hohe Punkte, wenige Minuten) oder gruendlich.',
    inputSchema: { type: 'object', properties: { ziel: { type: 'string', description: 'Absoluter Pfad des zu prüfenden Ordners' }, bereiche: { type: 'array', items: { type: 'string' }, description: 'Bereiche (Standardnamen oder freie Namen); weglassen = alle mitgelieferten' }, modus: { type: 'string', enum: ['schnell', 'gruendlich'] }, neu: { type: 'boolean', description: 'Checklisten neu recherchieren' } }, required: ['ziel'] },
    run: (a) => { const r = studio.start(a); openBrowser(); return text(`Lauf ${r.id} gestartet (${r.modus}, ${r.bereiche.length} Bereiche). Live-Oberfläche: ${uiText()}\nRufe jetzt pc_next auf.`); },
  },
  {
    name: 'pc_oberflaeche',
    description: 'Öffnet die Live-Oberfläche, ohne einen Lauf zu starten (Prüfungen lassen sich dort starten).',
    inputSchema: { type: 'object', properties: {} },
    run: () => { opened = false; openBrowser(); return text(`Live-Oberfläche: ${uiText()}\nRufe jetzt pc_next mit bleiben=true auf, um Prüfungen aus der Oberfläche abzuarbeiten.`); },
  },
  {
    name: 'pc_next',
    description: 'Liefert die nächsten Aufgaben, die als Subagenten laufen sollen (status tasks), oder wartet (waiting/bereit). idle = alles erledigt. Mit bleiben=true wartet es auch ohne laufenden Lauf auf Prüfungen aus der Oberfläche.',
    inputSchema: { type: 'object', properties: { wait_seconds: { type: 'integer', minimum: 0, maximum: 115 }, bleiben: { type: 'boolean' } } },
    run: async (a) => {
      const secs = Math.max(0, Math.min(115, Number.isFinite(+a.wait_seconds) ? +a.wait_seconds : 90));
      const r = await studio.waitNext(1000 * secs, !!a.bleiben);
      if (r.status === 'tasks') return text(JSON.stringify({ status: 'tasks', note: 'Starte jede Aufgabe als eigenen Subagenten (subagent_type, model, effort, prompt unverändert), alle parallel und im Hintergrund. Dann sofort pc_next erneut.', tasks: r.tasks }, null, 1));
      if (r.status === 'waiting') return text('{"status":"waiting","note":"Subagenten arbeiten. pc_next erneut aufrufen."}');
      if (r.status === 'bereit') return text('{"status":"bereit","note":"Kein Lauf aktiv. Weiter warten mit pc_next(bleiben=true), solange der Nutzer die Oberfläche nutzt."}');
      return text(JSON.stringify({ status: 'idle', note: 'Alles erledigt. Fasse das Ergebnis zusammen.', ueberblick: studio.statusText(), ui: uiText() }));
    },
  },
  { name: 'pc_begin', description: 'Subagent meldet den Start seiner Aufgabe. Als erstes aufrufen.', inputSchema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'] }, run: (a) => text(studio.begin(a.task_id)) },
  {
    name: 'pc_done',
    description: 'Subagent meldet, dass seine Ergebnisdatei geschrieben ist. Prüft die Datei; bei Fehlern korrigieren und erneut aufrufen.',
    inputSchema: { type: 'object', properties: { task_id: { type: 'string' }, abgebrochen: { type: 'boolean' }, hinweis: { type: 'string' } }, required: ['task_id'] },
    run: (a) => text(studio.done(a.task_id, a)),
  },
  { name: 'pc_status', description: 'Stand des letzten Prüflaufs und Adresse der Live-Oberfläche.', inputSchema: { type: 'object', properties: {} }, run: () => text(`Live-Oberfläche: ${uiText()}\n${studio.statusText()}`) },
];

function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }
async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return;
  try {
    let result;
    if (method === 'initialize') result = { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'publish-check', version: VERSION } };
    else if (method === 'ping') result = {};
    else if (method === 'tools/list') result = { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
    else if (method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) throw Object.assign(new Error(`Unbekanntes Tool ${params?.name}`), { code: -32602 });
      try { result = await tool.run(validateToolArgs(tool.name, params.arguments)); } catch (e) { result = { content: [{ type: 'text', text: `Fehler: ${e.message}` }], isError: true }; }
    } else if (method === 'resources/list') result = { resources: [] };
    else if (method === 'prompts/list') result = { prompts: [] };
    else throw Object.assign(new Error(`Methode nicht unterstützt: ${method}`), { code: -32601 });
    send({ jsonrpc: '2.0', id, result });
  } catch (e) { send({ jsonrpc: '2.0', id, error: { code: e.code || -32603, message: e.message } }); }
}
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) { try { handle(JSON.parse(l)); } catch (e) { log('Ungültig', e.message); } } } });
let down = false;
const shutdown = () => { if (down) return; down = true; cleanup(); process.exit(0); };
process.stdin.on('end', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
log(`publish-check MCP bereit · UI ${BASE_URL || 'nicht verfügbar'}`);

// Input validation (/api/cmd, MCP tools) and the Node version check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { validateCommand, validateToolArgs, nodeVersionProblem } = await import(path.join(ROOT, 'plugin', 'server', 'validate.mjs'));

test('Node-Version: ab 22 ok, darunter deutsche Meldung', () => {
  assert.equal(nodeVersionProblem('22.0.0'), '');
  assert.equal(nodeVersionProblem('24.1.0'), '');
  assert.match(nodeVersionProblem('20.11.1'), /braucht Node\.js 22 oder neuer, gefunden: 20\.11\.1/);
  assert.equal(nodeVersionProblem(), '', 'Testlauf selbst nutzt Node ≥ 22');
});

test('/api/cmd start: erlaubte Werte, Längen, unbekannte Felder fallen weg', () => {
  assert.deepEqual(validateCommand({ cmd: 'start', ziel: '/x', bereiche: ['lizenzen'], modus: 'schnell', neu: true, boese: 1 }), { cmd: 'start', ziel: '/x', bereiche: ['lizenzen'], modus: 'schnell', neu: true });
  assert.deepEqual(validateCommand({ cmd: 'start', ziel: '/x', bereiche: 'a,b' }).bereiche, ['a', 'b']);
  assert.throws(() => validateCommand({ cmd: 'start', ziel: '/x', modus: 'turbo' }), /„modus“ muss einer dieser Werte sein: schnell, gruendlich/);
  assert.throws(() => validateCommand({ cmd: 'start' }), /„ziel“ fehlt/);
  assert.throws(() => validateCommand({ cmd: 'start', ziel: 'x'.repeat(1001) }), /zu lang \(höchstens 1000/);
  assert.throws(() => validateCommand({ cmd: 'start', ziel: '/x', bereiche: Array(21).fill('a') }), /Zu viele Bereiche/);
  assert.throws(() => validateCommand({ cmd: 'start', ziel: '/x', bereiche: ['a'.repeat(81)] }), /Bereich Nr\. 1 ist zu lang/);
  assert.throws(() => validateCommand({ cmd: 'start', ziel: '/x', bereiche: [3] }), /muss ein Text sein/);
  assert.throws(() => validateCommand({ cmd: 'start', ziel: '/x', neu: 'ja' }), /„neu“ muss true oder false/);
  assert.throws(() => validateCommand({ cmd: 'start', ziel: 42 }), /„ziel“ muss ein Text sein/);
});

test('/api/cmd übrige Befehle', () => {
  assert.deepEqual(validateCommand({ cmd: 'retry', id: 'r1', area: 'lizenzen', stage: 'pruefung', x: 1 }), { cmd: 'retry', id: 'r1', area: 'lizenzen', stage: 'pruefung' });
  assert.throws(() => validateCommand({ cmd: 'retry', id: 'r1', area: 'a', stage: 'bericht' }), /„stage“ muss einer dieser Werte sein: recherche, pruefung, gegenpruefung/);
  assert.throws(() => validateCommand({ cmd: 'getLog', id: 'r1', area: 'a' }), /„stage“ fehlt/);
  assert.throws(() => validateCommand({ cmd: 'send', id: 'r1', area: 'a', text: 'x'.repeat(4001) }), /höchstens 4000/);
  assert.throws(() => validateCommand({ cmd: 'stop' }), /„id“ fehlt/);
  assert.deepEqual(validateCommand({ cmd: 'maxParallel', value: '4' }), { cmd: 'maxParallel', value: 4 });
  assert.throws(() => validateCommand({ cmd: 'maxParallel', value: 99 }), /ganze Zahl von 1 bis 12/);
  assert.throws(() => validateCommand({ cmd: 'rm -rf' }), /unbekannter Befehl/);
  assert.throws(() => validateCommand([]), /JSON-Objekt erwartet/);
});

test('MCP-Tool-Argumente', () => {
  assert.deepEqual(validateToolArgs('pc_start', { ziel: '/x', foo: 1 }), { ziel: '/x' });
  assert.throws(() => validateToolArgs('pc_start', { ziel: '/x', modus: 'schnellstens' }), /modus/);
  assert.deepEqual(validateToolArgs('pc_next', { wait_seconds: 30, bleiben: true }), { wait_seconds: 30, bleiben: true });
  assert.throws(() => validateToolArgs('pc_next', { wait_seconds: 500 }), /0 bis 115/);
  assert.throws(() => validateToolArgs('pc_begin', {}), /„task_id“ fehlt/);
  assert.throws(() => validateToolArgs('pc_done', { task_id: 't', hinweis: 'x'.repeat(4001) }), /höchstens 4000/);
  assert.deepEqual(validateToolArgs('pc_status', { egal: 1 }), {});
  assert.deepEqual(validateToolArgs('pc_next', undefined), {});
});

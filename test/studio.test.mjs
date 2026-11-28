// Tests for plugin/server/studio.mjs: dispatch, pc_done validation, skipping the
// counter-check, stop, SubagentStop without pc_done, watchdog, retry, persistence.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
process.env.PUBLISH_CHECK_HOME = path.join(TMP, 'home'); // nothing may land in the real home folder
let Studio, STAGES;

before(async () => ({ Studio, STAGES } = await import(path.join(ROOT, 'plugin', 'server', 'studio.mjs'))));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

let n = 0;
function setup(opts = {}) {
  const dir = path.join(TMP, `p${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(1)\n');
  const studio = new Studio({ stateFile: path.join(TMP, `state${n}.json`), stopDelay: 0, ...opts });
  return { dir, studio };
}
const out = (dir) => path.join(dir, 'veroeffentlichungscheck');
const listOf = (dir, slug) => JSON.parse(fs.readFileSync(path.join(out(dir), 'checklisten', `${slug}.json`), 'utf8'));
const writeJson = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof d === 'string' ? d : JSON.stringify(d)); };
const beleg = [{ datei: 'index.js', zeile: 1, auszug: 'console.log' }];

/** Findings for all points the mode requires; `worst` sets one finding's severity. */
function findings(dir, slug, modus, worst) {
  const pts = listOf(dir, slug).punkte.filter((p) => modus !== 'schnell' || ['kritisch', 'hoch'].includes(p.schwere));
  const ergebnisse = pts.map((p) => ({ id: p.id, status: 'erfuellt', befund: 'passt' }));
  if (worst) Object.assign(ergebnisse[0], { status: 'mangel', schwere: worst, befund: 'fehlt', empfehlung: 'beheben', belege: beleg });
  writeJson(path.join(out(dir), 'befunde', `${slug}.json`), { bereich: slug, ergebnisse });
  return ergebnisse[0].id;
}
const hook = (studio, ev) => studio.hook({ agent_id: 'agent-1', ...ev });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('Start im Schnellmodus: Checkliste aus Bibliothek, Prüfung wird als Aufgabe vergeben', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen', 'datenschutz'], modus: 'schnell' });
  assert.equal(run.status, 'laeuft');
  assert.equal(run.bereiche[0].stufen.recherche.status, 'uebersprungen');
  assert.ok(run.bereiche[0].checkliste.geprueft < run.bereiche[0].checkliste.punkte);
  const tasks = studio.nextTasks();
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].subagent_type, 'publish-check:pruefer');
  assert.equal(tasks[0].model, 'sonnet');
  assert.equal(tasks[0].effort, 'low');
  assert.match(tasks[0].prompt, /Deine task_id ist: /);
  assert.equal(run.bereiche[0].stufen.pruefung.status, 'laeuft');
  assert.equal(studio.nextTasks().length, 0, 'laufende Aufgaben werden nicht doppelt vergeben');
  assert.throws(() => studio.start({ ziel: dir }), /läuft bereits ein Check/);
  assert.throws(() => studio.start({ ziel: path.join(dir, 'nix') }), /Ordner nicht gefunden/);
  assert.throws(() => studio.start({}), /Kein Zielordner/);
});

test('maxParallel begrenzt gleichzeitige Aufgaben', () => {
  const { dir, studio } = setup();
  studio.setMaxParallel(2);
  studio.start({ ziel: dir });
  assert.equal(studio.nextTasks().length, 2);
  assert.equal(studio.nextTasks().length, 0);
});

test('pc_done prüft die Datei, Gegenprüfung entfällt ohne kritische Befunde (schnell)', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen'], modus: 'schnell' });
  const [t] = studio.nextTasks();
  assert.match(studio.begin(t.task_id), /OK/);
  assert.match(studio.done(t.task_id), /noch nicht gültig[\s\S]*Datei fehlt/);
  assert.equal(run.bereiche[0].stufen.pruefung.status, 'laeuft');
  findings(dir, 'lizenzen', 'schnell', 'hoch');
  assert.match(studio.done(t.task_id), /Ergebnis gespeichert/);
  assert.equal(run.bereiche[0].stufen.pruefung.status, 'fertig');
  assert.equal(run.bereiche[0].ampel, 'rot');
  assert.deepEqual(studio.nextTasks(), []);
  assert.equal(run.bereiche[0].stufen.gegenpruefung.status, 'uebersprungen');
  assert.equal(run.bereiche[0].stufen.gegenpruefung.hinweis, 'keine kritischen Befunde');
  assert.equal(run.status, 'fertig');
  assert.equal(run.bericht.maengel, 1);
  assert.equal(run.bericht.bestaetigt, 0);
  assert.ok(fs.existsSync(path.join(out(dir), 'MAENGELLISTE.md')));
  assert.throws(() => studio.done(t.task_id), /Unbekannte oder beendete task_id/);
});

test('kritischer Befund → Gegenprüfung mit Urteil', async () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['sicherheit'], modus: 'schnell' });
  const [t] = studio.nextTasks();
  const id = findings(dir, 'sicherheit', 'schnell', 'kritisch');
  studio.done(t.task_id);
  const [v] = studio.nextTasks();
  assert.equal(v.stufe, 'gegenpruefung');
  assert.equal(v.subagent_type, 'publish-check:gegenpruefer');
  writeJson(path.join(out(dir), 'verifikation', 'sicherheit.json'), { urteile: [{ id, urteil: 'vielleicht' }] });
  assert.match(studio.done(v.task_id), /urteil muss/);
  writeJson(path.join(out(dir), 'verifikation', 'sicherheit.json'), { urteile: [{ id, urteil: 'bestaetigt', begruendung: 'stimmt' }] });
  studio.done(v.task_id);
  assert.equal(run.bereiche[0].maengel[0].urteil, 'bestaetigt');
  assert.equal(run.status, 'fertig');
  assert.equal(run.bericht.bestaetigt, 1);
  assert.deepEqual(await studio.waitNext(0, false), { status: 'idle' });
});

test('gründlich ohne Mängel: Gegenprüfung übersprungen', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen'], modus: 'gruendlich' });
  const [t] = studio.nextTasks();
  assert.equal(t.effort, 'medium');
  findings(dir, 'lizenzen', 'gruendlich');
  studio.done(t.task_id);
  studio.nextTasks();
  assert.equal(run.bereiche[0].stufen.gegenpruefung.hinweis, 'keine Mängel');
  assert.equal(run.bereiche[0].ampel, 'gruen');
  assert.equal(run.status, 'fertig');
});

test('dreimal ungültig → Fehler; Folgestufe abgebrochen, Lauf endet trotzdem', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen'] });
  const [t] = studio.nextTasks();
  writeJson(path.join(out(dir), 'befunde', 'lizenzen.json'), { ergebnisse: [] });
  studio.done(t.task_id); studio.done(t.task_id);
  assert.match(studio.done(t.task_id), /Zu viele Fehlversuche/);
  const a = run.bereiche[0];
  assert.equal(a.stufen.pruefung.status, 'fehler');
  assert.equal(a.stufen.gegenpruefung.status, 'abgebrochen');
  assert.equal(run.status, 'fertig');
  assert.deepEqual(run.bericht.nichtGeprueft, ['Lizenzen & Urheberrecht']);
});

test('freier Bereich: Recherche, Bibliothek, dann Prüfung', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['Jugendschutz'], modus: 'schnell' });
  const [t] = studio.nextTasks();
  assert.equal(t.stufe, 'recherche');
  assert.equal(t.subagent_type, 'publish-check:checklisten-recherche');
  const pt = (i, schwere) => ({ id: `JUG-0${i}`, kriterium: 'Altersfreigabe ist angegeben', warum: 'Pflicht in Stores.', pruefung: 'README und Store-Texte lesen.', schwere, quellen: ['Q1'] });
  writeJson(path.join(out(dir), 'checklisten', 'jugendschutz.json'), { bereich: 'jugendschutz', titel: 'Jugendschutz', stand: '2026-01-01', quellen: [{ id: 'Q1', titel: 'Q', url: 'https://example.org' }], punkte: [1, 2, 3, 4, 5].map((i) => pt(i, 'mittel')) });
  assert.match(studio.done(t.task_id), /gespeichert/);
  assert.ok(fs.existsSync(path.join(process.env.PUBLISH_CHECK_HOME, 'checklisten', 'jugendschutz.json')), 'in der Bibliothek gemerkt');
  assert.equal(run.bereiche[0].checkliste.geprueft, 5, 'ohne kritische/hohe Punkte werden im Schnellmodus alle geprüft');
  const [p] = studio.nextTasks();
  assert.equal(p.stufe, 'pruefung');
  assert.match(p.prompt, /bewerte deshalb alle Punkte/);
  fs.rmSync(path.join(process.env.PUBLISH_CHECK_HOME, 'checklisten', 'jugendschutz.json'));
});

test('Stoppen: Hooks lehnen Tools ab, pc_done bricht ab, Lauf bleibt gestoppt', async () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen', 'datenschutz'] });
  studio.setMaxParallel(1);
  const [t] = studio.nextTasks();
  assert.deepEqual(hook(studio, { hook_event_name: 'PreToolUse', tool_name: 'mcp__plugin_publish-check_pc__pc_begin', tool_input: { task_id: t.task_id } }), {});
  studio.begin(t.task_id);
  assert.deepEqual(hook(studio, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/x/a.js' } }), {});
  assert.equal(run.bereiche[0].stufen.pruefung.aktivitaet, 'Read a.js');
  studio.stop(run.id);
  assert.equal(run.status, 'gestoppt');
  assert.equal(run.bereiche[1].stufen.pruefung.status, 'abgebrochen');
  const r = hook(studio, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.equal(r.output.hookSpecificOutput.permissionDecision, 'deny');
  assert.deepEqual(hook(studio, { hook_event_name: 'PreToolUse', tool_name: 'mcp__plugin_publish-check_pc__pc_done', tool_input: { task_id: t.task_id } }), {}, 'pc_done bleibt erlaubt');
  assert.match(studio.done(t.task_id), /Abbruch registriert/);
  assert.equal(run.bereiche[0].stufen.pruefung.status, 'abgebrochen');
  assert.equal(run.status, 'gestoppt');
  assert.equal(studio.activeCount(), 0);
  assert.deepEqual(await studio.waitNext(0, false), { status: 'idle' });
  assert.deepEqual(await studio.waitNext(0, true), { status: 'bereit' });
});

test('Hinweise des Nutzers werden nach dem nächsten Tool-Aufruf zugestellt', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen'] });
  const [t] = studio.nextTasks();
  assert.throws(() => studio.send(run.id, 'datenschutz', 'x'), /kein Agent/);
  studio.send(run.id, 'lizenzen', 'Bitte auch docs/ ansehen');
  hook(studio, { hook_event_name: 'PreToolUse', tool_name: 'x__pc_begin', tool_input: { task_id: t.task_id } });
  const r = hook(studio, { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_response: 'inhalt' });
  assert.match(r.output.hookSpecificOutput.additionalContext, /Bitte auch docs\/ ansehen/);
  assert.deepEqual(hook(studio, { hook_event_name: 'PostToolUse', tool_name: 'Read' }), {});
  assert.deepEqual(studio.hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { task_id: t.task_id } }), {}, 'Hauptsitzung ohne agent_id wird ignoriert');
});

test('SubagentStop ohne pc_done: gültige Datei wird übernommen', async () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen'], modus: 'schnell' });
  const [t] = studio.nextTasks();
  hook(studio, { hook_event_name: 'PreToolUse', tool_name: 'x__pc_begin', tool_input: { task_id: t.task_id } });
  findings(dir, 'lizenzen', 'schnell');
  hook(studio, { hook_event_name: 'SubagentStop' });
  await wait(20);
  assert.equal(run.bereiche[0].stufen.pruefung.status, 'fertig');
  assert.match(run.bereiche[0].stufen.pruefung.hinweis, /ohne pc_done/);
});

test('SubagentStop mit ungültiger Datei: einmal automatisch nachbessern, dann Fehler', async () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen'], modus: 'schnell' });
  const [t] = studio.nextTasks();
  hook(studio, { hook_event_name: 'PreToolUse', tool_name: 'x__pc_begin', tool_input: { task_id: t.task_id } });
  writeJson(path.join(out(dir), 'befunde', 'lizenzen.json'), '{ kaputt');
  hook(studio, { hook_event_name: 'SubagentStop' });
  await wait(20);
  const st = () => run.bereiche[0].stufen.pruefung;
  assert.equal(st().status, 'nachbessern');
  const [t2] = studio.nextTasks();
  assert.match(t2.prompt, /NACHBESSERUNG/);
  assert.equal(st().versuche, 2);
  studio.hook({ agent_id: 'agent-2', hook_event_name: 'PreToolUse', tool_name: 'x__pc_begin', tool_input: { task_id: t2.task_id } });
  studio.hook({ agent_id: 'agent-2', hook_event_name: 'SubagentStop' });
  await wait(20);
  assert.equal(st().status, 'fehler');
  assert.equal(run.status, 'fertig');
});

test('Wachhund: nie gestartete oder verstummte Subagenten blockieren den Lauf nicht', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen', 'datenschutz'] });
  const [a, b] = studio.nextTasks();
  studio.begin(b.task_id);
  studio.sweep(Date.now() + 5 * 60e3);
  assert.equal(studio.activeCount(), 2, 'vor Ablauf passiert nichts');
  studio.sweep(Date.now() + 11 * 60e3);
  assert.equal(run.bereiche[0].stufen.pruefung.status, 'fehler');
  assert.match(run.bereiche[0].stufen.pruefung.hinweis, /nicht gemeldet/);
  assert.equal(run.bereiche[1].stufen.pruefung.status, 'laeuft');
  studio.sweep(Date.now() + 31 * 60e3);
  assert.equal(run.bereiche[1].stufen.pruefung.status, 'fehler');
  assert.equal(run.status, 'fertig');
  assert.throws(() => studio.done(a.task_id), /Unbekannte/);
});

test('Neustart einer Stufe verwirft alte Ergebnisse und setzt den Lauf fort', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen'], modus: 'schnell' });
  const [t] = studio.nextTasks();
  findings(dir, 'lizenzen', 'schnell', 'hoch');
  studio.done(t.task_id);
  studio.nextTasks();
  assert.equal(run.status, 'fertig');
  assert.throws(() => studio.retry(run.id, 'nix', 'pruefung'), /gibt es in diesem Lauf nicht/);
  assert.throws(() => studio.retry(run.id, 'lizenzen', 'quatsch'), /Unbekannte Stufe/);
  assert.deepEqual(studio.retry(run.id, 'lizenzen', 'pruefung'), { ab: 'pruefung' });
  assert.equal(run.status, 'laeuft');
  assert.equal(run.bericht, null);
  assert.equal(run.bereiche[0].maengel.length, 0);
  assert.ok(!fs.existsSync(path.join(out(dir), 'befunde', 'lizenzen.json')), 'alte Befunde gelöscht');
  const [t2] = studio.nextTasks();
  assert.equal(t2.stufe, 'pruefung');
  assert.throws(() => studio.retry(run.id, 'lizenzen', 'pruefung'), /läuft noch ein Subagent/);
});

test('Neustart der Gegenprüfung nach gescheiterter Prüfung beginnt bei der Prüfung', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen'] });
  studio.nextTasks();
  studio.sweep(Date.now() + 11 * 60e3);
  assert.equal(run.status, 'fertig');
  assert.deepEqual(studio.retry(run.id, 'lizenzen', 'gegenpruefung'), { ab: 'pruefung' });
  assert.equal(studio.nextTasks()[0].stufe, 'pruefung');
});

test('Entfernen eines gestoppten Laufs mit noch aktivem Agenten stürzt nicht ab', async () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen'] });
  const [t] = studio.nextTasks();
  hook(studio, { hook_event_name: 'PreToolUse', tool_name: 'x__pc_begin', tool_input: { task_id: t.task_id } });
  assert.throws(() => studio.remove(run.id), /erst stoppen/);
  studio.stop(run.id);
  studio.remove(run.id);
  assert.equal(studio.activeCount(), 0);
  assert.deepEqual(hook(studio, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} }), {});
  assert.deepEqual(hook(studio, { hook_event_name: 'SubagentStop' }), {});
  assert.throws(() => studio.done(t.task_id), /Unbekannte/);
  assert.throws(() => studio.get(run.id), /nicht gefunden/);
});

test('Zustand wird gespeichert; nach Neustart gelten laufende Läufe als abgebrochen', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen', 'datenschutz'] });
  studio.setMaxParallel(1);
  studio.nextTasks();
  studio.flush();
  const file = studio.stateFile;
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const again = new Studio({ stateFile: file });
  const r = again.get(run.id);
  assert.equal(r.status, 'abgebrochen');
  assert.equal(r.bereiche[0].stufen.pruefung.status, 'abgebrochen');
  assert.equal(r.bereiche[1].stufen.pruefung.status, 'abgebrochen', 'offene Stufen laufen nicht unerwartet weiter');
  assert.deepEqual(again.nextTasks(), []);
  assert.deepEqual(again.retry(run.id, 'datenschutz', 'pruefung'), { ab: 'pruefung' });
  assert.equal(again.nextTasks().length, 1);
});

test('kaputte Zustandsdatei wird beiseitegelegt statt überschrieben', () => {
  const file = path.join(TMP, 'kaputt.json');
  fs.writeFileSync(file, '{ nicht json');
  const s = new Studio({ stateFile: file });
  assert.equal(s.snapshot().runs.length, 0);
  assert.ok(!fs.existsSync(file));
  assert.ok(fs.readdirSync(TMP).some((f) => f.startsWith('kaputt.json.defekt-')));
  fs.writeFileSync(file, JSON.stringify({ runs: [{ id: 'x' }, null, { id: 'y', out: '/tmp', bereiche: [{ slug: 'a', stufen: {} }] }] }));
  assert.equal(new Studio({ stateFile: file }).snapshot().runs.length, 0, 'ungültige Einträge werden übersprungen');
});

test('resolveFile bleibt im Ergebnisordner', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['lizenzen'] });
  assert.equal(studio.resolveFile(`${run.id}/inventar.md`), path.join(out(dir), 'inventar.md'));
  assert.equal(studio.resolveFile(`${run.id}/../index.js`), null);
  assert.equal(studio.resolveFile(`${run.id}`), null);
  assert.equal(studio.resolveFile('gibtsnicht/inventar.md'), null);
});

test('Merken der Checkliste scheitert: Hinweis an der Stufe statt stillem Verschlucken', () => {
  const { dir, studio } = setup();
  const run = studio.start({ ziel: dir, bereiche: ['Kinderschutz'], modus: 'schnell' });
  const [t] = studio.nextTasks();
  const pt = (i) => ({ id: `KIN-0${i}`, kriterium: 'Altersfreigabe ist angegeben', warum: 'Pflicht in Stores.', pruefung: 'README und Store-Texte lesen.', schwere: 'mittel', quellen: ['Q1'] });
  writeJson(path.join(out(dir), 'checklisten', 'kinderschutz.json'), { bereich: 'kinderschutz', titel: 'Kinderschutz', stand: '2026-01-01', quellen: [{ id: 'Q1', titel: 'Q', url: 'https://example.org' }], punkte: [1, 2, 3, 4, 5].map(pt) });
  const home = process.env.PUBLISH_CHECK_HOME;
  const blocker = path.join(TMP, 'kein-ordner');
  fs.writeFileSync(blocker, 'x');
  process.env.PUBLISH_CHECK_HOME = blocker; // library folder cannot be created below a file
  const origWrite = process.stderr.write;
  let stderr = '';
  process.stderr.write = (c) => { stderr += c; return true; };
  try { assert.match(studio.done(t.task_id), /gespeichert/); } finally { process.stderr.write = origWrite; process.env.PUBLISH_CHECK_HOME = home; }
  const st = run.bereiche[0].stufen.recherche;
  assert.equal(st.status, 'fertig');
  assert.match(st.hinweis, /nicht in der Bibliothek gemerkt/);
  assert.match(stderr, /nicht in der Bibliothek gemerkt/);
  assert.equal(run.bereiche[0].checkliste.punkte, 5, 'der Lauf geht trotzdem weiter');
});

test('Stufen-Konstante', () => assert.deepEqual(STAGES, ['recherche', 'pruefung', 'gegenpruefung']));

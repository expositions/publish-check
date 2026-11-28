// Tests for plugin/scripts/pc.mjs: validation, quick-mode filter, initRun, prompts, report.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PC = path.join(ROOT, 'plugin', 'scripts', 'pc.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-test-'));
process.env.PUBLISH_CHECK_HOME = path.join(TMP, 'home'); // nothing may land in the real home folder
let pc;

before(async () => { pc = await import(PC); });
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const point = (id, schwere) => ({ id, kriterium: `Kriterium ${id} ist erfüllt`, warum: 'Weil es wichtig ist.', pruefung: 'Dateien lesen und prüfen.', schwere, quellen: ['Q1'] });
const checklist = (punkte) => ({ bereich: 'test', titel: 'Test', stand: '2026-01-01', quellen: [{ id: 'Q1', titel: 'Quelle', url: 'https://example.org' }], punkte });
const LIST = checklist([point('T-01', 'kritisch'), point('T-02', 'hoch'), point('T-03', 'mittel'), point('T-04', 'niedrig'), point('T-05', 'mittel')]);
const ok = (id) => ({ id, status: 'erfuellt', befund: 'passt' });
const project = (name) => { const d = path.join(TMP, name); fs.mkdirSync(path.join(d, 'src'), { recursive: true }); fs.writeFileSync(path.join(d, 'src', 'a.js'), 'x'); fs.writeFileSync(path.join(d, 'README.md'), '# x'); return d; };

test('mitgelieferte Checklisten sind gültig', () => {
  const dir = path.join(ROOT, 'plugin', 'checklisten');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 9);
  for (const f of files) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.deepEqual(pc.validateChecklist(d), [], f);
    assert.equal(d.bereich, f.replace(/\.json$/, ''), `${f}: bereich passt zum Dateinamen`);
  }
});

test('validateChecklist meldet Formfehler, ohne abzustürzen', () => {
  assert.deepEqual(pc.validateChecklist(LIST), []);
  assert.deepEqual(pc.validateChecklist(null), ['Kein JSON-Objekt']);
  assert.deepEqual(pc.validateChecklist([]), ['Kein JSON-Objekt']);
  const bad = checklist([point('T-01', 'kritisch'), point('T-01', 'extrem'), null, { id: 'T-04', kriterium: 'kurz', schwere: 'hoch', quellen: ['Q9'] }, point('T-05', 'hoch')]);
  bad.quellen.push({ id: 'Q2', url: 'ftp://x' }, null);
  const e = pc.validateChecklist(bad).join('\n');
  assert.match(e, /T-01 doppelt/);
  assert.match(e, /schwere muss/);
  assert.match(e, /punkte\[2\]: kein Objekt/);
  assert.match(e, /Quelle Q9 nicht in quellen/);
  assert.match(e, /kriterium fehlt\/zu kurz/);
  assert.match(e, /quellen\[1\]: id oder gültige url fehlt/);
  assert.match(e, /quellen\[2\]/);
  assert.match(pc.validateChecklist({ ...LIST, punkte: LIST.punkte.slice(0, 3) }).join(), /< 5 Punkte/);
});

test('validateFindings: gründlich verlangt alle Punkte, schnell nur kritisch/hoch', () => {
  const all = { ergebnisse: LIST.punkte.map((p) => ok(p.id)) };
  assert.deepEqual(pc.validateFindings(all, LIST, 'gruendlich'), []);
  const quick = { ergebnisse: [ok('T-01'), ok('T-02')] };
  assert.deepEqual(pc.validateFindings(quick, LIST, 'schnell'), []);
  assert.match(pc.validateFindings(quick, LIST, 'gruendlich').join(), /T-03 wurde nicht bewertet/);
  assert.match(pc.validateFindings({ ergebnisse: [ok('T-01')] }, LIST, 'schnell').join(), /T-02 wurde nicht bewertet/);
});

test('validateFindings: unbekannte/doppelte IDs, fehlende Belege, kaputte Zusatzbefunde', () => {
  const d = {
    ergebnisse: [ok('T-01'), ok('T-01'), ok('X-99'), { id: 'T-02', status: 'mangel', befund: 'fehlt', schwere: 'hoch', empfehlung: 'beheben' }, { id: 'T-03', status: 'unklar', befund: '?' }, null, { id: 'T-04', status: 'vielleicht', befund: 'x', belege: 'a.js' }],
    zusatzbefunde: [{ titel: '', befund: 'x', schwere: 'hoch', belege: [{}] }],
  };
  const e = pc.validateFindings(d, LIST, 'gruendlich').join('\n');
  assert.match(e, /T-01\): id doppelt/);
  assert.match(e, /X-99\): id steht nicht in der Checkliste/);
  assert.match(e, /T-02\): mangel ohne belege/);
  assert.match(e, /T-03\): schwere muss/);
  assert.match(e, /T-03\): empfehlung fehlt/);
  assert.match(e, /ergebnisse\[5\]: kein Objekt/);
  assert.match(e, /T-04\): status muss/);
  assert.match(e, /T-04\): belege muss eine Liste sein/);
  assert.match(e, /zusatzbefunde\[0\]: titel fehlt/);
  assert.match(e, /zusatzbefunde\[0\]: belege\[0\] braucht/);
  assert.match(e, /T-05 wurde nicht bewertet/);
  assert.deepEqual(pc.validateFindings({}, LIST), ['ergebnisse fehlt']);
});

test('validateVerification', () => {
  assert.deepEqual(pc.validateVerification({ urteile: [{ id: 'T-01', urteil: 'bestaetigt', schwere: 'hoch' }, { id: 'Z-1', urteil: 'widerlegt' }] }), []);
  const e = pc.validateVerification({ urteile: [{ id: 'T-01', urteil: 'ja' }, { urteil: 'unsicher', schwere: 'egal' }] }).join('\n');
  assert.match(e, /urteil muss/);
  assert.match(e, /urteile\[1\]: id fehlt/);
  assert.match(e, /schwere muss/);
  assert.deepEqual(pc.validateVerification({}), ['urteile fehlt']);
});

test('pointsFor: Schnellmodus filtert, fällt ohne kritische/hohe Punkte auf alle zurück', () => {
  assert.deepEqual(pc.pointsFor(LIST, 'schnell').map((p) => p.id), ['T-01', 'T-02']);
  assert.equal(pc.pointsFor(LIST, 'gruendlich').length, 5);
  const mild = checklist([point('M-01', 'mittel'), point('M-02', 'niedrig')]);
  assert.equal(pc.pointsFor(mild, 'schnell').length, 2);
  assert.deepEqual(pc.pointsFor(null, 'schnell'), []);
});

test('areaInfo: Slugs, Titel und freie Bereichsnamen', () => {
  assert.equal(pc.areaInfo('lizenzen').titel, 'Lizenzen & Urheberrecht');
  assert.equal(pc.areaInfo('Lizenzen & Urheberrecht').slug, 'lizenzen');
  assert.equal(pc.areaInfo('Installierbarkeit').slug, 'installation');
  const free = pc.areaInfo('  Jugendschutz für Kinder-Apps ');
  assert.equal(free.slug, 'jugendschutz-fur-kinder-apps');
  assert.equal(free.titel, 'Jugendschutz für Kinder-Apps');
  assert.equal(free.prefix, 'JUG');
  assert.equal(pc.areaInfo('Größe/../../etc').slug, 'grosse-etc');
  assert.equal(pc.areaInfo('日本語').slug, 'bereich');
  assert.ok(pc.areaInfo('x'.repeat(500)).titel.length <= 80);
});

test('initRun auf einem Ordner ohne git', () => {
  const dir = project('ohne-git');
  const r = pc.initRun({ ziel: dir, bereiche: ['lizenzen', 'Lizenzen & Urheberrecht', 'Jugendschutz', ' '], modus: 'schnell' });
  assert.equal(r.modus, 'schnell');
  assert.deepEqual(r.plan.map((p) => [p.bereich, p.checkliste]), [['lizenzen', 'vorhanden'], ['jugendschutz', 'recherche-noetig']]);
  assert.equal(r.dateien, 2);
  const out = path.join(dir, 'veroeffentlichungscheck');
  assert.equal(fs.readFileSync(path.join(out, '.gitignore'), 'utf8'), '*\n');
  assert.ok(fs.existsSync(path.join(out, 'checklisten', 'lizenzen.json')));
  const inv = JSON.parse(fs.readFileSync(path.join(out, 'inventar.json'), 'utf8'));
  assert.equal(inv.dateienQuelle, 'Verzeichnis-Scan');
  assert.match(fs.readFileSync(path.join(out, 'inventar.md'), 'utf8'), /kein Git-Repository/);
  // a second run must not inventory its own output folder
  const again = pc.initRun({ ziel: dir, bereiche: 'datenschutz' });
  assert.equal(again.dateien, 2);
  assert.equal(again.modus, 'gruendlich');
  assert.throws(() => pc.initRun({ ziel: path.join(dir, 'README.md') }), /Zielordner nicht gefunden/);
  assert.throws(() => pc.initRun({ ziel: path.join(dir, 'gibtsnicht') }), /Zielordner nicht gefunden/);
  assert.equal(pc.initRun({ ziel: dir, bereiche: [] }).plan.length, 9, 'leere Liste = alle Bereiche');
});

test('initRun mit git: Dateiliste aus git ls-files, Bibliothek hat Vorrang', (t) => {
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { return t.skip('git nicht installiert'); }
  const dir = project('mit-git');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'src/\n');
  execFileSync('git', ['init', '-q', dir]);
  const lib = path.join(process.env.PUBLISH_CHECK_HOME, 'checklisten');
  fs.mkdirSync(lib, { recursive: true });
  fs.writeFileSync(path.join(lib, 'jugendschutz.json'), JSON.stringify({ ...LIST, bereich: 'jugendschutz' }));
  const r = pc.initRun({ ziel: dir, bereiche: ['Jugendschutz'] });
  assert.equal(r.plan[0].checkliste, 'vorhanden');
  assert.equal(r.plan[0].quelle, path.join(lib, 'jugendschutz.json'));
  const inv = JSON.parse(fs.readFileSync(path.join(dir, 'veroeffentlichungscheck', 'inventar.json'), 'utf8'));
  assert.match(inv.dateienQuelle, /git ls-files/);
  assert.deepEqual(inv.dateien.sort(), ['.gitignore', 'README.md']);
  fs.rmSync(lib, { recursive: true });
});

test('promptFor: Schnellmodus nennt nur kritische/hohe Punkte; ohne Checkliste klarer Fehler', () => {
  const dir = project('prompt');
  const { out } = pc.initRun({ ziel: dir, bereiche: ['lizenzen', 'Energieverbrauch'], modus: 'schnell' });
  const p = pc.promptFor('pruefung', 'lizenzen', out, 'task');
  const liste = JSON.parse(fs.readFileSync(path.join(out, 'checklisten', 'lizenzen.json'), 'utf8'));
  const quick = liste.punkte.filter((x) => ['kritisch', 'hoch'].includes(x.schwere)).map((x) => x.id);
  assert.match(p, new RegExp(`Bewerte NUR diese Punkte \\(Schwere kritisch/hoch\\): ${quick.join(', ')}\\.`));
  assert.match(p, /Pflichtprüfungen unabhängig von der Checkliste[\s\S]*HTTP_PROXY[\s\S]*expunge\/close/);
  assert.match(pc.promptFor('recherche', 'Energieverbrauch', out), /Prüfbereich „Energieverbrauch“/);
  assert.throws(() => pc.promptFor('pruefung', 'Energieverbrauch', out), /noch keine Checkliste/);
  // freshly researched checklist without critical/high points → all points are rated
  fs.writeFileSync(path.join(out, 'checklisten', 'energieverbrauch.json'), JSON.stringify(checklist([point('ENE-01', 'mittel'), point('ENE-02', 'niedrig')])));
  assert.match(pc.promptFor('pruefung', 'energieverbrauch', out), /keine Punkte der Schwere kritisch\/hoch – bewerte deshalb alle Punkte/);
  assert.throws(() => pc.promptFor('quatsch', 'lizenzen', out), /Unbekannte Prompt-Art/);
});

function sampleRun(name, modus) {
  const dir = project(name);
  const { out } = pc.initRun({ ziel: dir, bereiche: ['lizenzen', 'Jugendschutz'], modus });
  const liste = { ...LIST, bereich: 'lizenzen' };
  fs.writeFileSync(path.join(out, 'checklisten', 'lizenzen.json'), JSON.stringify(liste));
  const beleg = [{ datei: 'src/a.js', zeile: 1, auszug: 'x' }];
  fs.mkdirSync(path.join(out, 'befunde'), { recursive: true });
  fs.writeFileSync(path.join(out, 'befunde', 'lizenzen.json'), JSON.stringify({
    bereich: 'lizenzen', zusammenfassung: 'gemischt',
    ergebnisse: [
      { id: 'T-01', status: 'mangel', schwere: 'kritisch', befund: 'Keine <script>alert(1)</script> Lizenz', empfehlung: 'LICENSE anlegen', belege: beleg },
      { id: 'T-02', status: 'mangel', schwere: 'hoch', befund: 'Fehlalarm', empfehlung: 'nichts', belege: beleg },
      { id: 'T-03', status: 'unklar', schwere: 'mittel', befund: 'nicht entscheidbar', empfehlung: 'prüfen' },
      ok('T-04'), { id: 'T-05', status: 'nicht_anwendbar', befund: '-' },
    ],
    zusatzbefunde: [{ titel: 'Pipe | im Titel', schwere: 'niedrig', befund: 'mehrzeilig\n## keine Überschrift', empfehlung: 'x', belege: beleg }],
  }));
  return out;
}

test('buildReport aus Beispieldaten (gründlich, mit Gegenprüfung)', () => {
  const out = sampleRun('bericht', 'gruendlich');
  fs.mkdirSync(path.join(out, 'verifikation'), { recursive: true });
  fs.writeFileSync(path.join(out, 'verifikation', 'lizenzen.json'), JSON.stringify({ urteile: [
    { id: 'T-01', urteil: 'bestaetigt', begruendung: 'stimmt' },
    { id: 'T-02', urteil: 'widerlegt', begruendung: 'Lizenz ist da' },
    { id: 'Z-1', urteil: 'bestaetigt', begruendung: 'ok', schwere: 'mittel' },
  ] }));
  const b = pc.buildReport(out);
  assert.equal(b.maengel, 2);
  assert.equal(b.bestaetigt, 2);
  assert.equal(b.kritisch, 1);
  assert.equal(b.mittel, 1, 'Schwere aus der Gegenprüfung übernommen');
  assert.equal(b.widerlegt, 1);
  assert.equal(b.offen, 1);
  assert.deepEqual(b.nichtGeprueft, ['Jugendschutz']);
  assert.equal(b.ampel['Lizenzen & Urheberrecht'], 'rot');
  const md = fs.readFileSync(b.maengelliste, 'utf8');
  assert.match(md, /\*\*Ergebnis:\*\* 2 Mängel \(1 kritisch, 0 hoch, 1 mittel, 0 niedrig\), davon 2 durch Gegenprüfung bestätigt/);
  assert.match(md, /\| Jugendschutz \| – \| – \| nicht geprüft/);
  assert.match(md, /Pipe \| im Titel/);
  assert.match(md, /\*\*Befund:\*\* mehrzeilig ## keine Überschrift/, 'mehrzeilige Texte bleiben einzeilig');
  assert.doesNotMatch(md, /Schnell-Check/);
  const html = fs.readFileSync(b.html, 'utf8');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /<h3 class="sev-kritisch">/);
  const e = JSON.parse(fs.readFileSync(path.join(out, 'ergebnis.json'), 'utf8'));
  assert.equal(e.statistik[0].widerlegt, 1);
  assert.equal(e.statistik[0].mangel, 1);
  assert.equal(e.statistik[1].fehlt, true);
});

test('buildReport im Schnellmodus: Hinweis, ohne Gegenprüfung nichts „bestätigt“, defekte Dateien gemeldet', () => {
  const out = sampleRun('bericht-schnell', 'schnell');
  fs.mkdirSync(path.join(out, 'befunde'), { recursive: true });
  fs.writeFileSync(path.join(out, 'befunde', 'jugendschutz.json'), '{ kaputt');
  const b = pc.buildReport(out);
  assert.equal(b.bestaetigt, 0);
  const md = fs.readFileSync(b.maengelliste, 'utf8');
  assert.match(md, /Schnell-Check:/);
  assert.match(md, /Gegenprüfung:\*\* ohne Gegenprüfung/);
  assert.match(md, /befunde\/jugendschutz\.json/);
});

test('CLI: Exit-Codes und Hilfe', () => {
  const run = (...a) => spawnSync(process.execPath, [PC, ...a], { encoding: 'utf8', env: process.env });
  const f = path.join(TMP, 'liste.json');
  fs.writeFileSync(f, JSON.stringify(LIST));
  assert.equal(run('pruefe-liste', f).status, 0);
  fs.writeFileSync(f, '{}');
  const bad = run('pruefe-liste', f);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /FEHLER/);
  assert.equal(run('pruefe-liste').status, 1);
  assert.match(run().stdout, /Befehle:/);
  assert.equal(run('unbekannt').status, 1);
  assert.match(run('bibliothek').stdout, new RegExp(JSON.stringify(path.join(process.env.PUBLISH_CHECK_HOME, 'checklisten')).slice(1, -1).replace(/[\\.]/g, '\\$&')));
});

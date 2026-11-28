#!/usr/bin/env node
// publish-check: deterministic helper for the release-check pipeline.
// No npm dependencies (Node ≥ 22). Subcommands:
//   init     --ziel <dir> [--bereiche a,b] [--out <dir>] [--modus schnell|gruendlich] [--neu]
//   prompt   <recherche|pruefung|gegenpruefung> <bereich> --out <dir>
//   pruefe-liste <datei>          validate a checklist JSON
//   pruefe-befund <datei>         validate a findings JSON
//   merken   <bereich> --out <dir> store a researched checklist in the library
//   bericht  --out <dir>           build MAENGELLISTE.md and bericht.html
//   bibliothek                     show where checklists are stored
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { homeDir } from '../server/portfile.mjs';
import { nodeVersionProblem } from '../server/validate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHIPPED = path.join(ROOT, 'checklisten');
/** Library of researched checklists (takes precedence over the shipped ones). */
export const libraryDir = () => path.join(homeDir(), 'checklisten');
const OUT_DIR = 'veroeffentlichungscheck';
const MAX_AREAS = 30;

export const DEFAULT_AREAS = {
  lizenzen: { titel: 'Lizenzen & Urheberrecht', prefix: 'LIZ', fokus: 'Lizenzwahl und -datei, Copyright-Hinweise, SPDX-Angaben, Lizenzen und Kompatibilität aller Abhängigkeiten (auch transitiv), Drittinhalte (Fonts, Bilder, Code-Schnipsel), Marken- und Namensrechte, Nutzungsbedingungen genutzter Dienste/APIs' },
  fehler: { titel: 'Fehler & Bugs', prefix: 'BUG', fokus: 'Funktionsfehler, Fehlerbehandlung, Randfälle, Abstürze, Ressourcen-Lecks, Nebenläufigkeit, Plattformabhängigkeiten, Tests und ihre Ausführbarkeit, statische Prüfungen, toter Code' },
  behauptungen: { titel: 'Korrekte Behauptungen', prefix: 'BEH', fokus: 'Stimmen Aussagen in README, Doku, Beschreibungen, UI-Texten und Kommentaren mit dem tatsächlichen Verhalten des Codes überein? Funktionsversprechen, Kosten-/Leistungsangaben, Sicherheitsversprechen, Plattform- und Versionsangaben, Installationsanweisungen, Beispiele' },
  sicherheit: { titel: 'Sicherheit', prefix: 'SEC', fokus: 'Secrets im Repo, Eingabevalidierung, lokale Server und ihre Angriffsfläche (CSRF, DNS-Rebinding, Origin), Ausführung fremden Codes, Pfad-Traversal, verwundbare Abhängigkeiten, Berechtigungen, Sicherheitsrichtlinie (SECURITY.md)' },
  datenschutz: { titel: 'Datenschutz', prefix: 'DSG', fokus: 'Verarbeitung personenbezogener Daten (DSGVO), Datenübermittlung an Dritte und KI-Dienste, Telemetrie, Speicherorte und -dauer, Protokolle, Transparenzhinweise für Nutzende, Datensparsamkeit' },
  barrierefreiheit: { titel: 'Barrierefreiheit', prefix: 'BFR', fokus: 'WCAG 2.2 für Web-Oberflächen: Tastaturbedienung, Fokus, Kontraste, Alternativtexte, Semantik/ARIA, Zoom, Bewegung reduzieren, Untertitel für Medien; Barrierefreiheit von Doku und CLI-Ausgaben' },
  rechte: { titel: 'Rechte (Urheber-, Marken-, Persönlichkeitsrechte)', prefix: 'REC', fokus: 'Markennamen Dritter in Name/Logo/Doku, Nutzungsbedingungen genutzter Dienste und APIs, Urheberrecht an generierten oder eingebundenen Inhalten, Persönlichkeitsrechte, Impressum/Kontakt bei Veröffentlichung, Haftungshinweise' },
  bedienung: { titel: 'Verständliche Bedienung', prefix: 'BED', fokus: 'Verständliche Sprache in UI und Doku, klare Fehlermeldungen mit Lösungsweg, sinnvolle Voreinstellungen, Rückmeldung über Zustand und Kosten, Konsistenz der Begriffe, Einstieg für Neulinge, Rückgängig/Abbruch' },
  installation: { titel: 'Installierbarkeit & Dokumentation', prefix: 'INS', fokus: 'Voraussetzungen klar benannt, Installation von null an reproduzierbar, Versionsangaben, Plattformen, Konfiguration, Fehlermeldungen bei fehlenden Voraussetzungen, Deinstallation, Changelog/Versionierung, Beitragshinweise, Repo-Hygiene (.gitignore, keine Build-Artefakte)' },
};

// ---------- small utils ----------
function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[k] = true;
      else { out[k] = next; i++; }
    } else out._.push(a);
  }
  return out;
}
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJson = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d, null, 2)); };
export const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'bereich';
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
const oneLine = (s) => String(s ?? '').replace(/\s*\n\s*/g, ' ').trim();
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const SEVERITIES = ['kritisch', 'hoch', 'mittel', 'niedrig'];
const VERDICT_DE = { bestaetigt: 'bestätigt', widerlegt: 'widerlegt', unsicher: 'unsicher', ungeprueft: 'nicht gegengeprüft' };
const STATUSES = ['erfuellt', 'mangel', 'unklar', 'nicht_anwendbar'];
const VERDICTS = ['bestaetigt', 'widerlegt', 'unsicher'];

/** Maps a user-given area name (slug, title or free text) to area metadata. */
export function areaInfo(name) {
  const raw = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const key = slug(raw);
  const known = DEFAULT_AREAS[key] ? key : Object.keys(DEFAULT_AREAS).find((k) => slug(DEFAULT_AREAS[k].titel) === key || slug(DEFAULT_AREAS[k].titel.split(/[ &(]/)[0]) === key);
  if (known) return { slug: known, ...DEFAULT_AREAS[known] };
  return { slug: key, titel: raw || key, prefix: key.replace(/-/g, '').slice(0, 3).toUpperCase().padEnd(3, 'X'), fokus: raw || key };
}

export function findChecklist(s) {
  for (const dir of [libraryDir(), SHIPPED]) {
    const f = path.join(dir, `${s}.json`);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

// ---------- inventory ----------
const MAX_WALK = 20000;
const quiet = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, windowsHide: true };

function listFiles(dir) {
  try {
    const out = execFileSync('git', ['-C', dir, 'ls-files', '--cached', '--others', '--exclude-standard'], { ...quiet, maxBuffer: 100e6 });
    // a folder inside a git repo that only holds ignored files would look empty – fall back to a scan then
    const files = out.split('\n').filter(Boolean).filter((f) => !f.startsWith(`${OUT_DIR}/`));
    if (files.length) return { viaGit: true, files, gekuerzt: false };
  } catch {}
  const files = [];
  const skip = new Set(['node_modules', '.git', 'dist', 'build', '.venv', 'venv', '__pycache__', OUT_DIR]);
  let gekuerzt = false;
  const stack = [['', dir]];
  while (stack.length && !gekuerzt) {
    const [rel, d] = stack.pop();
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; } // unreadable folder: skip
    entries.sort((a, b) => (a.name < b.name ? 1 : -1));
    for (const e of entries) {
      if (skip.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) stack.push([r, path.join(d, e.name)]);
      else files.push(r);
      if (files.length >= MAX_WALK) { gekuerzt = true; break; }
    }
  }
  return { viaGit: false, files: files.sort(), gekuerzt };
}

function npmLicenses(ziel) {
  const lock = path.join(ziel, 'package-lock.json');
  const rows = [];
  if (fs.existsSync(lock)) {
    try {
      const l = readJson(lock);
      for (const [p, info] of Object.entries(l.packages || {})) {
        if (!p || !info || typeof info !== 'object') continue;
        const name = p.replace(/^.*node_modules\//, '');
        let license = info.license;
        if (!license) {
          const pj = path.resolve(ziel, p, 'package.json');
          if (!pj.startsWith(path.resolve(ziel) + path.sep)) continue; // lockfile paths must stay inside the project
          if (fs.existsSync(pj)) { try { const j = readJson(pj); license = j.license || (j.licenses && JSON.stringify(j.licenses)); } catch {} }
        }
        rows.push({ name, version: info.version, license: license || 'UNBEKANNT', dev: !!info.dev, optional: !!info.optional });
      }
    } catch {}
  }
  return rows;
}

function gitInfo(ziel) {
  const run = (...a) => { try { return execFileSync('git', ['-C', ziel, ...a], { ...quiet, maxBuffer: 50e6 }).trim(); } catch { return ''; } };
  // strip credentials from remotes like https://user:token@host/repo
  const remote = run('remote', 'get-url', 'origin').replace(/\/\/[^/@]*@/, '//');
  return { remote, branch: run('rev-parse', '--abbrev-ref', 'HEAD'), commit: run('rev-parse', '--short', 'HEAD'), dirty: run('status', '--porcelain', '--untracked-files=no').split('\n').filter(Boolean).length };
}

function inventory(ziel) {
  const { viaGit, files, gekuerzt } = listFiles(ziel);
  const byExt = {};
  let bytes = 0;
  for (const [i, f] of files.entries()) {
    const ext = path.extname(f) || '(ohne)';
    byExt[ext] = (byExt[ext] || 0) + 1;
    if (i < 50000) try { bytes += fs.statSync(path.join(ziel, f)).size; } catch {} // large repos: size of the first 50 000 files
  }
  const manifests = files.filter((f) => /(^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|Cargo\.toml|go\.mod|Gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?|plugin\.json|marketplace\.json)$/.test(f) && !f.includes('node_modules/'));
  const docs = files.filter((f) => /(^|\/)(README|LICENSE|LICENCE|COPYING|NOTICE|CHANGELOG|CONTRIBUTING|SECURITY|CODE_OF_CONDUCT)[^/]*$/i.test(f));
  const deps = npmLicenses(ziel);
  return { ziel, erstellt: new Date().toISOString(), git: gitInfo(ziel), dateienQuelle: viaGit ? 'git ls-files (ohne ignorierte)' : gekuerzt ? `Verzeichnis-Scan, nach ${MAX_WALK} Dateien abgebrochen` : 'Verzeichnis-Scan', gekuerzt, anzahlDateien: files.length, bytes, dateitypen: byExt, manifeste: manifests, dokumente: docs, npmPakete: deps, dateien: files.slice(0, 2000) };
}

function inventoryMd(inv) {
  const lic = {};
  for (const d of inv.npmPakete) lic[d.license] = (lic[d.license] || 0) + 1;
  return `# Inventar: ${inv.ziel}

Erstellt: ${inv.erstellt}
Git: ${inv.git.commit ? inv.git.remote || '(kein Remote)' : 'kein Git-Repository'} · Branch ${inv.git.branch || '-'} · Commit ${inv.git.commit || '-'} · ${inv.git.dirty} geänderte, nicht committete Dateien
Dateien (${inv.dateienQuelle}): ${inv.anzahlDateien}, ${(inv.bytes / 1024).toFixed(0)} KB
Dateitypen: ${Object.entries(inv.dateitypen).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}

## Manifeste
${inv.manifeste.map((f) => `- ${f}`).join('\n') || '- keine'}

## Dokumente
${inv.dokumente.map((f) => `- ${f}`).join('\n') || '- keine'}

## npm-Pakete aus package-lock.json (${inv.npmPakete.length})
Lizenzen: ${Object.entries(lic).map(([k, v]) => `${k} ×${v}`).join(', ') || '–'}

| Paket | Version | Lizenz | dev |
|---|---|---|---|
${inv.npmPakete.map((d) => `| ${cell(d.name)} | ${cell(d.version || '')} | ${cell(d.license)} | ${d.dev ? 'ja' : ''} |`).join('\n')}

## Dateiliste${inv.anzahlDateien > inv.dateien.length ? ` (erste ${inv.dateien.length} von ${inv.anzahlDateien})` : ''}
${inv.dateien.map((f) => `- ${f}`).join('\n')}
`;
}

// ---------- schemas ----------
const CHECKLIST_SCHEMA = `{
  "bereich": "<slug>",
  "titel": "<Titel>",
  "stand": "<JJJJ-MM-TT>",
  "geltungsbereich": "<für welche Art Software die Liste gilt, 1 Satz>",
  "quellen": [ { "id": "Q1", "titel": "...", "url": "https://..." } ],
  "punkte": [
    {
      "id": "<PREFIX>-01",
      "kriterium": "<eine prüfbare Aussage, die bei guter Software zutrifft>",
      "warum": "<1–2 Sätze Begründung>",
      "pruefung": "<konkretes Vorgehen am Repository: welche Dateien lesen, welche Befehle, worauf achten>",
      "schwere": "kritisch | hoch | mittel | niedrig",
      "quellen": ["Q1"]
    }
  ]
}`;

const FINDINGS_SCHEMA = `{
  "bereich": "<slug>",
  "ziel": "<Pfad>",
  "geprueft_am": "<ISO-Zeit>",
  "zusammenfassung": "<2–4 Sätze Gesamteindruck>",
  "ergebnisse": [
    {
      "id": "<Checklisten-ID, z. B. LIZ-03>",
      "status": "erfuellt | mangel | unklar | nicht_anwendbar",
      "schwere": "kritisch | hoch | mittel | niedrig",
      "befund": "<was konkret vorgefunden wurde>",
      "belege": [ { "datei": "<relativer Pfad>", "zeile": 12, "auszug": "<max. 200 Zeichen>" } ],
      "empfehlung": "<konkrete Abhilfe, nur bei mangel/unklar>"
    }
  ],
  "zusatzbefunde": [ { "titel": "...", "schwere": "...", "befund": "...", "belege": [], "empfehlung": "..." } ]
}`;

const VERIFY_SCHEMA = `{
  "bereich": "<slug>",
  "urteile": [
    { "id": "<ID des Befunds oder Z-<n> für Zusatzbefund n (ab 1)>", "urteil": "bestaetigt | widerlegt | unsicher", "begruendung": "<1–3 Sätze mit Beleg>", "schwere": "<ggf. korrigierte Schwere>" }
  ]
}`;

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const text = (x) => (typeof x === 'string' ? x.trim() : '');

/** Checks a researched checklist. Returns a list of German error messages (empty = valid). */
export function validateChecklist(d) {
  const e = [];
  if (!isObj(d)) return ['Kein JSON-Objekt'];
  for (const k of ['bereich', 'titel', 'stand']) if (!text(d[k])) e.push(`Feld ${k} fehlt`);
  if (!Array.isArray(d.quellen) || !d.quellen.length) e.push('quellen fehlt oder leer');
  if (!Array.isArray(d.punkte) || d.punkte.length < 5) e.push('punkte fehlt oder < 5 Punkte');
  const quellen = Array.isArray(d.quellen) ? d.quellen : [];
  const punkte = Array.isArray(d.punkte) ? d.punkte : [];
  const qids = new Set(quellen.filter(isObj).map((q) => q.id));
  for (const [i, q] of quellen.entries()) if (!isObj(q) || !text(q.id) || !/^https?:\/\/\S+$/.test(text(q.url))) e.push(`quellen[${i}]: id oder gültige url fehlt`);
  const ids = new Set();
  for (const [i, p] of punkte.entries()) {
    const at = `punkte[${i}]`;
    if (!isObj(p)) { e.push(`${at}: kein Objekt`); continue; }
    if (!text(p.id)) e.push(`${at}: id fehlt`); else if (ids.has(p.id)) e.push(`${at}: id ${p.id} doppelt`); else ids.add(p.id);
    for (const k of ['kriterium', 'warum', 'pruefung']) if (text(p[k]).length < 10) e.push(`${at} (${p.id}): ${k} fehlt/zu kurz`);
    if (!SEVERITIES.includes(p.schwere)) e.push(`${at} (${p.id}): schwere muss ${SEVERITIES.join('|')} sein`);
    if (p.quellen !== undefined && !Array.isArray(p.quellen)) e.push(`${at} (${p.id}): quellen muss eine Liste sein`);
    for (const q of Array.isArray(p.quellen) ? p.quellen : []) if (!qids.has(q)) e.push(`${at} (${p.id}): Quelle ${q} nicht in quellen`);
  }
  return e;
}

function validateBelege(belege, at, e) {
  if (belege === undefined) return;
  if (!Array.isArray(belege)) { e.push(`${at}: belege muss eine Liste sein`); return; }
  for (const [j, b] of belege.entries()) if (!isObj(b) || !text(b.datei)) e.push(`${at}: belege[${j}] braucht mindestens "datei"`);
}

/**
 * Checks a findings file against its checklist. In quick mode only the
 * quick-mode points (see pointsFor) must be rated; rating more is allowed.
 */
export function validateFindings(d, checklist, modus) {
  const e = [];
  if (!isObj(d)) return ['Kein JSON-Objekt'];
  if (!Array.isArray(d.ergebnisse)) return ['ergebnisse fehlt'];
  const known = checklist ? new Set((checklist.punkte || []).map((p) => p?.id)) : null;
  const seen = new Set();
  for (const [i, r] of d.ergebnisse.entries()) {
    if (!isObj(r)) { e.push(`ergebnisse[${i}]: kein Objekt`); continue; }
    const at = `ergebnisse[${i}] (${r.id})`;
    if (!text(r.id)) e.push(`ergebnisse[${i}]: id fehlt`);
    else if (seen.has(r.id)) e.push(`${at}: id doppelt bewertet`);
    else if (known && !known.has(r.id)) e.push(`${at}: id steht nicht in der Checkliste – eigene Funde gehören in "zusatzbefunde"`);
    seen.add(r.id);
    if (!STATUSES.includes(r.status)) e.push(`${at}: status muss ${STATUSES.join('|')} sein`);
    if (!text(r.befund)) e.push(`${at}: befund fehlt`);
    if (['mangel', 'unklar'].includes(r.status)) {
      if (!SEVERITIES.includes(r.schwere)) e.push(`${at}: schwere muss ${SEVERITIES.join('|')} sein`);
      if (!text(r.empfehlung)) e.push(`${at}: empfehlung fehlt`);
    }
    validateBelege(r.belege, at, e);
    if (r.status === 'mangel' && !(Array.isArray(r.belege) && r.belege.length)) e.push(`${at}: mangel ohne belege`);
  }
  if (d.zusatzbefunde !== undefined && !Array.isArray(d.zusatzbefunde)) e.push('zusatzbefunde muss eine Liste sein');
  for (const [i, z] of (Array.isArray(d.zusatzbefunde) ? d.zusatzbefunde : []).entries()) {
    const at = `zusatzbefunde[${i}]`;
    if (!isObj(z)) { e.push(`${at}: kein Objekt`); continue; }
    if (!text(z.titel)) e.push(`${at}: titel fehlt`);
    if (!text(z.befund)) e.push(`${at}: befund fehlt`);
    if (!SEVERITIES.includes(z.schwere)) e.push(`${at}: schwere muss ${SEVERITIES.join('|')} sein`);
    validateBelege(z.belege, at, e);
  }
  if (checklist) for (const p of pointsFor(checklist, modus)) if (!seen.has(p.id)) e.push(`Checklistenpunkt ${p.id} wurde nicht bewertet`);
  return e;
}

/** Checks a verification file (urteile of the counter-check). */
export function validateVerification(d) {
  const e = [];
  if (!isObj(d)) return ['Kein JSON-Objekt'];
  if (!Array.isArray(d.urteile)) return ['urteile fehlt'];
  for (const [i, u] of d.urteile.entries()) {
    if (!isObj(u)) { e.push(`urteile[${i}]: kein Objekt`); continue; }
    if (!text(u.id)) e.push(`urteile[${i}]: id fehlt`);
    if (!VERDICTS.includes(u.urteil)) e.push(`urteile[${i}] (${u.id}): urteil muss ${VERDICTS.join('|')} sein`);
    if (u.schwere !== undefined && u.schwere !== '' && !SEVERITIES.includes(u.schwere)) e.push(`urteile[${i}] (${u.id}): schwere muss ${SEVERITIES.join('|')} sein oder fehlen`);
  }
  return e;
}

// ---------- quick mode ----------
export const QUICK_SEVERITIES = ['kritisch', 'hoch'];
/**
 * Points to rate in a mode. Quick mode keeps only critical/high points; if a
 * (e.g. freshly researched) checklist has none of those, all points are rated.
 */
export function pointsFor(liste, modus) {
  const all = (liste?.punkte || []).filter(isObj);
  if (modus !== 'schnell') return all;
  const quick = all.filter((p) => QUICK_SEVERITIES.includes(p.schwere));
  return quick.length ? quick : all;
}

// ---------- prompts ----------
function paths(out, s) {
  return {
    liste: path.join(out, 'checklisten', `${s}.json`),
    befund: path.join(out, 'befunde', `${s}.json`),
    verifikation: path.join(out, 'verifikation', `${s}.json`),
    inventar: path.join(out, 'inventar.md'),
  };
}

export function promptFor(kind, bereich, out, extra = '') {
  const meta = readJson(path.join(out, 'lauf.json'));
  const a = meta.bereiche.find((b) => b.slug === slug(bereich)) || areaInfo(bereich);
  const p = paths(out, a.slug);
  const ziel = meta.ziel;
  const quick = meta.modus === 'schnell';
  const common = `Du arbeitest als Subagent in einer Veröffentlichungsprüfung („publish-check“). Arbeite selbstständig, ohne Rückfragen.${extra ? '\n' + extra : '\nAntworte am Ende nur mit einer Zeile: FERTIG <Datei> oder FEHLER <Grund>.'}`;
  const liste = fs.existsSync(p.liste) ? readJson(p.liste) : null;
  if (kind !== 'recherche' && !liste) throw new Error(`Für den Bereich „${a.titel}“ gibt es noch keine Checkliste (${p.liste}). Zuerst die Recherche ausführen.`);
  const quickPoints = quick && liste ? pointsFor(liste, 'schnell') : [];
  const quickNote = quickPoints.some((x) => QUICK_SEVERITIES.includes(x.schwere))
    ? `Bewerte NUR diese Punkte (Schwere kritisch/hoch): ${quickPoints.map((x) => x.id).join(', ')}. Alle anderen Punkte weglassen.`
    : 'Die Checkliste enthält keine Punkte der Schwere kritisch/hoch – bewerte deshalb alle Punkte.';
  if (kind === 'recherche') {
    return `${common}

AUFTRAG: Recherchiere aktuelle Best Practices für den Prüfbereich „${a.titel}“ bei der Veröffentlichung von Software (Open-Source-Repositories, Tools, Plugins, Bibliotheken, kleine Apps) und mache daraus eine feste, wiederverwendbare Checkliste.

Schwerpunkte: ${a.fokus}

Vorgehen:
1. Nutze WebSearch und WebFetch. Bevorzuge Primärquellen und anerkannte Standards (z. B. OSI, SPDX, REUSE, OpenSSF Scorecard/Best Practices Badge, OWASP, GitHub Docs, Linux Foundation/TODO Group, offizielle Doku von Paketmanagern und Plattformen, einschlägige Gesetze/Behörden). Höchstens 15 Abrufe. Keine erfundenen Quellen – jede URL muss tatsächlich abgerufen oder in Suchergebnissen gesehen worden sein.
2. Leite 12–25 Punkte ab. Jeder Punkt ist EINE konkret prüfbare Aussage über ein Repository, allgemeingültig formuliert (nicht auf ein bestimmtes Projekt zugeschnitten), mit nachvollziehbarem Prüfvorgehen. Keine Dopplungen, keine vagen Punkte wie „Code ist gut“.
3. Schwere nach Auswirkung bei Verstoß: kritisch = rechtliches Risiko, Sicherheitslücke oder Software unbrauchbar; hoch = deutliche Fehlfunktion/Fehlinformation; mittel = merkliche Schwäche; niedrig = Feinschliff.
4. IDs mit Präfix ${a.prefix}-01, ${a.prefix}-02, …; bereich = "${a.slug}", titel = "${a.titel}", stand = heutiges Datum.

Schreibe die Checkliste als JSON (UTF-8, ohne Kommentare) nach:
${p.liste}

Schema:
${CHECKLIST_SCHEMA}`;
  }
  if (kind === 'pruefung') {
    return `${common}

AUFTRAG: Prüfe die Software im Ordner ${ziel} gegen die Checkliste „${a.titel}“.

Checkliste: ${p.liste}
Inventar (Dateien, Manifeste, Lizenzen der Abhängigkeiten): ${p.inventar}

${quick ? `SCHNELL-CHECK: ${quickNote} Arbeite zügig: höchstens etwa 20 Tool-Aufrufe, keine Zusatzbefunde außer kritischen und denen aus den Pflichtprüfungen.\n\n` : ''}Regeln:
- Bewerte JEDEN ${quick ? 'genannten ' : ''}Checklistenpunkt genau einmal (gleiche id). status: erfuellt | mangel | unklar (nicht entscheidbar mit den verfügbaren Mitteln) | nicht_anwendbar.
- Belege jeden Mangel mit Datei (relativ zu ${ziel}), Zeile und kurzem Auszug. Keine Behauptung ohne Beleg. Lies die Dateien tatsächlich; rate nicht.
- Du darfst prüfende Befehle ausführen (z. B. node --check, vorhandene Tests, npm ls, git log, grep), aber: nichts im Zielordner verändern, nichts installieren, keine Server oder lang laufenden Prozesse starten, keine Netzwerkzugriffe außer lesend auf öffentliche Doku, Befehle mit Zeitlimit (≤ 60 s).
- Schreibe ausschließlich die Ergebnisdatei unten.
- Mängel, die die Checkliste nicht abdeckt, aber für diesen Bereich klar relevant sind, kommen in "zusatzbefunde" (höchstens 8, nur mit Beleg).
- Sei streng, aber fair: „mangel“ nur, wenn der Beleg den Verstoß wirklich zeigt.

Pflichtprüfungen unabhängig von der Checkliste (auch im Schnell-Check):
- Datenflüsse nachverfolgen: Wohin gehen Nutzerdaten? Auch über Umgebungsvariablen (HTTP_PROXY/HTTPS_PROXY, Basis-URLs), Standardverhalten von Bibliotheken und Logs.
- Zerstörerische oder irreversible Operationen (Löschen, Überschreiben, expunge/close, rm, DROP, force): Können sie fremde oder nur markierte Daten treffen?
- Funde dazu gehören als Zusatzbefunde mit Beleg (Datei, Zeile, Auszug) in die Ergebnisdatei.

Schreibe das Ergebnis als JSON nach:
${p.befund}

Schema:
${FINDINGS_SCHEMA}`;
  }
  if (kind === 'gegenpruefung') {
    return `${common}

AUFTRAG: Gegenprüfung. Ein anderer Prüfer hat die Software in ${ziel} im Bereich „${a.titel}“ geprüft. Deine Aufgabe ist, jeden gemeldeten Mangel unabhängig zu überprüfen und Fehlalarme auszusortieren.

Befunddatei: ${p.befund}
Checkliste: ${p.liste}

${quick ? 'SCHNELL-CHECK: Prüfe nur Ergebnisse und Zusatzbefunde mit Schwere „kritisch“; höchstens etwa 12 Tool-Aufrufe.\n\n' : ''}Für JEDES ${quick ? 'kritische ' : ''}Ergebnis mit status "mangel" oder "unklar" und für JEDEN ${quick ? 'kritischen ' : ''}Zusatzbefund (id "Z-1", "Z-2", … in Reihenfolge):
- Lies die angegebenen Belegstellen und den umliegenden Code selbst. Versuche aktiv, den Befund zu widerlegen (z. B. ist das Problem an anderer Stelle doch gelöst? stimmt die Zeile? trifft der Checklistenpunkt überhaupt zu?).
- urteil: bestaetigt (Mangel ist real und korrekt beschrieben), widerlegt (kein Mangel oder falsch belegt), unsicher (nicht entscheidbar).
- Korrigiere die schwere, falls sie offensichtlich falsch ist.
- Dieselben Regeln für Befehle wie beim Prüfer: nichts verändern, nichts installieren, keine Server.

Schreibe das Ergebnis als JSON nach:
${p.verifikation}

Schema:
${VERIFY_SCHEMA}`;
  }
  throw new Error(`Unbekannte Prompt-Art ${kind}`);
}

// ---------- report ----------
/** Reads a JSON file; missing or broken files yield null (a broken file is reported as such in the report). */
function readOptional(f, broken) {
  if (!fs.existsSync(f)) return null;
  try { return readJson(f); } catch { broken.push(path.basename(path.dirname(f)) + '/' + path.basename(f)); return null; }
}

export function loadRun(out) {
  const meta = readJson(path.join(out, 'lauf.json'));
  const defekt = [];
  const areas = (meta.bereiche || []).map((a) => {
    const p = paths(out, a.slug);
    const liste = readOptional(p.liste, defekt);
    const befund = readOptional(p.befund, defekt);
    const verif = readOptional(p.verifikation, defekt);
    return { ...a, liste: Array.isArray(liste?.punkte) ? liste : null, befund: Array.isArray(befund?.ergebnisse) ? befund : null, verif: Array.isArray(verif?.urteile) ? verif : null };
  });
  return { meta, areas, defekt };
}

export function collect(run) {
  const maengel = [], offen = [], widerlegt = [], stats = [];
  const rank = (s) => { const i = SEVERITIES.indexOf(s); return i < 0 ? 9 : i; };
  for (const a of run.areas) {
    const st = { bereich: a.titel, erfuellt: 0, mangel: 0, unklar: 0, nicht_anwendbar: 0, widerlegt: 0, fehlt: !a.befund };
    if (!a.befund) { stats.push(st); continue; }
    const obj = (x) => x && typeof x === 'object';
    const verdicts = new Map((a.verif?.urteile || []).filter(obj).map((u) => [u.id, u]));
    const point = new Map((a.liste?.punkte || []).filter(obj).map((p) => [p.id, p]));
    const items = [
      ...a.befund.ergebnisse.filter(obj).map((r) => ({ ...r, id: String(r.id ?? '?'), kriterium: point.get(r.id)?.kriterium || '' })),
      ...(Array.isArray(a.befund.zusatzbefunde) ? a.befund.zusatzbefunde : []).filter(obj).map((z, i) => ({ ...z, id: `Z-${i + 1}`, status: 'mangel', kriterium: z.titel, zusatz: true })),
    ];
    for (const r of items) {
      if (!r.zusatz && STATUSES.includes(r.status)) st[r.status]++;
      if (!['mangel', 'unklar'].includes(r.status)) continue;
      const v = verdicts.get(r.id);
      const row = { ...r, bereich: a.titel, bslug: a.slug, urteil: v?.urteil || (a.verif ? 'ungeprueft' : 'ohne Gegenprüfung'), begruendung: v?.begruendung || '', schwere: (v?.schwere && SEVERITIES.includes(v.schwere)) ? v.schwere : r.schwere };
      if (row.urteil === 'widerlegt') { widerlegt.push(row); if (!r.zusatz) { st.widerlegt++; st[r.status]--; } }
      else if (r.status === 'mangel' && row.urteil !== 'unsicher') maengel.push(row);
      else offen.push(row);
    }
    if (st.mangel < 0) st.mangel = 0;
    const mine = maengel.filter((m) => m.bslug === a.slug);
    st.ampel = mine.some((m) => ['kritisch', 'hoch'].includes(m.schwere)) ? 'rot' : (mine.length || offen.some((m) => m.bslug === a.slug)) ? 'gelb' : 'gruen';
    stats.push(st);
  }
  const sort = (a, b) => rank(a.schwere) - rank(b.schwere) || a.bereich.localeCompare(b.bereich) || a.id.localeCompare(b.id);
  maengel.sort(sort); offen.sort(sort); widerlegt.sort(sort);
  return { maengel, offen, widerlegt, stats };
}

const belegMd = (b) => (Array.isArray(b) ? b : []).filter((x) => x && typeof x === 'object').map((x) => `\`${oneLine(x.datei).replace(/`/g, "'")}${x.zeile ? ':' + oneLine(x.zeile) : ''}\`${x.auszug ? ` – „${oneLine(x.auszug).slice(0, 160)}“` : ''}`).join('; ');

function reportMd(run, c) {
  const { meta } = run;
  const count = (s) => c.maengel.filter((m) => m.schwere === s).length;
  const lines = [];
  lines.push(`# Mängelliste – Veröffentlichungscheck`, '');
  lines.push(`**Ziel:** \`${meta.ziel}\`${meta.git?.remote ? ` (${meta.git.remote}, Commit ${meta.git.commit})` : ''}  `);
  lines.push(`**Geprüft:** ${new Date(meta.gestartet).toLocaleString('de-DE')}  `);
  lines.push(`**Bereiche:** ${run.areas.map((a) => a.titel).join(', ')}  `);
  const verified = c.maengel.filter((m) => m.urteil === 'bestaetigt').length;
  lines.push(`**Ergebnis:** ${c.maengel.length} Mängel (${SEVERITIES.map((s) => `${count(s)} ${s}`).join(', ')}), davon ${verified} durch Gegenprüfung bestätigt · ${c.offen.length} offene Punkte · ${c.widerlegt.length} Fehlalarme aussortiert`, '');
  if (meta.modus === 'schnell') lines.push(`> **Schnell-Check:** geprüft wurden nur Checklistenpunkte der Schwere kritisch und hoch (bei Checklisten ohne solche Punkte alle); gegengeprüft nur kritische Befunde. Für eine vollständige Prüfung den gründlichen Modus nutzen.`, '');
  if (run.defekt?.length) lines.push(`> **Hinweis:** Diese Ergebnisdateien waren kein gültiges JSON und wurden ignoriert: ${run.defekt.join(', ')}`, '');
  lines.push(`## Übersicht`, '', `| Bereich | Ampel | erfüllt | Mängel | unklar | n. a. | widerlegt | Checkliste |`, `|---|---|---|---|---|---|---|---|`);
  for (const [i, s] of c.stats.entries()) {
    const a = run.areas[i];
    lines.push(`| ${cell(s.bereich)} | ${s.fehlt ? '–' : { rot: '🔴 rot', gelb: '🟡 gelb', gruen: '🟢 grün' }[s.ampel]} | ${s.fehlt ? '–' : s.erfuellt} | ${s.fehlt ? 'nicht geprüft' : s.mangel} | ${s.fehlt ? '–' : s.unklar} | ${s.fehlt ? '–' : s.nicht_anwendbar} | ${s.widerlegt} | ${a.liste ? `${a.liste.punkte.length} Punkte, Stand ${cell(a.liste.stand)}` : 'fehlt'} |`);
  }
  const block = (r, n) => [
    `### ${n}. [${SEVERITIES.includes(r.schwere) ? r.schwere.toUpperCase() : '?'}] ${oneLine(r.id)} · ${r.bereich}${r.zusatz ? ' (Zusatzbefund)' : ''}`,
    r.kriterium ? `**Kriterium:** ${oneLine(r.kriterium)}  ` : '',
    `**Befund:** ${oneLine(r.befund)}  `,
    r.belege?.length ? `**Belege:** ${belegMd(r.belege)}  ` : '',
    r.empfehlung ? `**Empfehlung:** ${oneLine(r.empfehlung)}  ` : '',
    `**Gegenprüfung:** ${VERDICT_DE[r.urteil] || r.urteil}${r.begruendung ? ` – ${oneLine(r.begruendung)}` : ''}`,
    '',
  ].filter((l) => l !== '').join('\n') + '\n';
  lines.push('', `## Mängel (nach Schwere)`, '');
  if (!c.maengel.length) lines.push('Keine Mängel.', '');
  c.maengel.forEach((r, i) => lines.push(block(r, i + 1)));
  lines.push(`## Offene Punkte (unklar oder Gegenprüfung unsicher)`, '');
  if (!c.offen.length) lines.push('Keine.', '');
  c.offen.forEach((r, i) => lines.push(block(r, i + 1)));
  lines.push(`## Anhang: aussortierte Fehlalarme`, '');
  if (!c.widerlegt.length) lines.push('Keine.', '');
  c.widerlegt.forEach((r) => lines.push(`- **${oneLine(r.id)}** (${r.bereich}): ${oneLine(r.befund)} → widerlegt: ${oneLine(r.begruendung)}`));
  lines.push('', `## Anhang: Checklisten und Quellen`, '');
  for (const a of run.areas) {
    if (!a.liste) continue;
    const quellen = (Array.isArray(a.liste.quellen) ? a.liste.quellen : []).filter((q) => q && /^https?:\/\/[^\s)]+$/.test(q.url || ''));
    lines.push(`- **${a.titel}** (${a.liste.punkte.length} Punkte, Stand ${oneLine(a.liste.stand)}): ${quellen.map((q) => `[${oneLine(q.titel || q.url).replace(/[[\]]/g, '')}](${q.url})`).join(', ') || 'keine Quellen'}`);
  }
  lines.push('', `_Erstellt mit publish-check. Befunde stammen von KI-Subagenten und wurden gegengeprüft; sie ersetzen keine Rechtsberatung oder Sicherheitsprüfung durch Fachleute._`, '');
  return lines.join('\n');
}

function reportHtml(md, run, c) {
  // Minimal Markdown → HTML for our own, known report structure.
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>').replace(/^_(.+)_$/, '<em>$1</em>');
  const out = [];
  let table = null, list = false;
  for (const raw of md.split('\n')) {
    const l = raw.replace(/\s+$/, '');
    if (l.startsWith('|')) {
      const cells = l.split(/(?<!\\)\|/).slice(1, -1).map((x) => x.trim().replace(/\\\|/g, '|'));
      if (cells.every((x) => /^-+$/.test(x))) continue;
      if (!table) { table = []; out.push('<table><thead><tr>' + cells.map((x) => `<th>${inline(x)}</th>`).join('') + '</tr></thead><tbody>'); }
      else out.push('<tr>' + cells.map((x) => `<td>${inline(x)}</td>`).join('') + '</tr>');
      continue;
    } else if (table) { out.push('</tbody></table>'); table = null; }
    if (l.startsWith('> ')) { out.push(`<blockquote>${inline(l.slice(2))}</blockquote>`); continue; }
    if (l.startsWith('- ')) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(l.slice(2))}</li>`); continue; }
    else if (list) { out.push('</ul>'); list = false; }
    if (l.startsWith('### ')) {
      const sev = (/\[(KRITISCH|HOCH|MITTEL|NIEDRIG)\]/.exec(l) || [])[1]?.toLowerCase() || '';
      out.push(`<h3 class="sev-${sev}">${inline(l.slice(4))}</h3>`);
    } else if (l.startsWith('## ')) out.push(`<h2>${inline(l.slice(3))}</h2>`);
    else if (l.startsWith('# ')) out.push(`<h1>${inline(l.slice(2))}</h1>`);
    else if (l) out.push(`<p>${inline(l)}</p>`);
  }
  if (table) out.push('</tbody></table>');
  if (list) out.push('</ul>');
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="referrer" content="no-referrer"><title>Mängelliste – ${esc(path.basename(run.meta.ziel))}</title>
<style>
:root{--ink:#1d2430;--muted:#5d6878;--line:#d8dee6;--k:#b3261e;--h:#d9480f;--m:#b7791f;--n:#4a6fa5}
body{font:15px/1.55 "Iowan Old Style","Palatino Linotype",Georgia,serif;color:var(--ink);max-width:880px;margin:40px auto;padding:0 20px;background:#fbfaf7}
h1{font-size:30px;margin:0 0 12px}h2{font:600 19px/1.3 "Avenir Next",system-ui,sans-serif;margin:36px 0 10px;border-bottom:2px solid var(--ink);padding-bottom:4px}
h3{font:600 15px/1.35 "Avenir Next",system-ui,sans-serif;margin:24px 0 6px;padding-left:10px;border-left:5px solid var(--line)}
h3.sev-kritisch{border-color:var(--k)}h3.sev-hoch{border-color:var(--h)}h3.sev-mittel{border-color:var(--m)}h3.sev-niedrig{border-color:var(--n)}
p{margin:4px 0}code{font:13px "SF Mono",Menlo,monospace;background:#eef1f4;padding:1px 4px;border-radius:3px}
table{border-collapse:collapse;width:100%;font:14px "Avenir Next",system-ui,sans-serif}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:500}
a{color:#1f4fd1}li{margin:3px 0}em{color:var(--muted)}blockquote{margin:10px 0;padding:8px 12px;border-left:4px solid var(--m);background:#f3efe4}
table{display:block;overflow-x:auto}@media (min-width:700px){table{display:table}}
</style></head><body>${out.join('\n')}</body></html>`;
}

// ---------- report build (library) ----------
export function buildReport(out) {
  const run = loadRun(out);
  const c = collect(run);
  const md = reportMd(run, c);
  fs.writeFileSync(path.join(out, 'MAENGELLISTE.md'), md);
  fs.writeFileSync(path.join(out, 'bericht.html'), reportHtml(md, run, c));
  writeJson(path.join(out, 'ergebnis.json'), { maengel: c.maengel, offen: c.offen, widerlegt: c.widerlegt, statistik: c.stats });
  const n = (s) => c.maengel.filter((m) => m.schwere === s).length;
  return { maengelliste: path.join(out, 'MAENGELLISTE.md'), html: path.join(out, 'bericht.html'), maengel: c.maengel.length, bestaetigt: c.maengel.filter((m) => m.urteil === 'bestaetigt').length, kritisch: n('kritisch'), hoch: n('hoch'), mittel: n('mittel'), niedrig: n('niedrig'), offen: c.offen.length, widerlegt: c.widerlegt.length, nichtGeprueft: c.stats.filter((s) => s.fehlt).map((s) => s.bereich), ampel: Object.fromEntries(c.stats.map((s) => [s.bereich, s.fehlt ? null : s.ampel])) };
}

export function rememberChecklist(slugName, out) {
  const s = slug(slugName);
  const src = paths(out, s).liste;
  const errs = validateChecklist(readJson(src));
  if (errs.length) throw new Error(`Checkliste ungültig: ${errs.join('; ')}`);
  const dest = path.join(libraryDir(), `${s}.json`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  return dest;
}
export { paths, readJson, SHIPPED };

// ---------- commands ----------
export function initRun(o) {
  const ziel = path.resolve(o.ziel || process.cwd());
  if (!fs.existsSync(ziel) || !fs.statSync(ziel).isDirectory()) throw new Error(`Zielordner nicht gefunden: ${ziel}`);
  const out = path.resolve(o.out || path.join(ziel, OUT_DIR));
  const given = Array.isArray(o.bereiche) ? o.bereiche : typeof o.bereiche === 'string' ? o.bereiche.split(',') : [];
  const names = given.map((s) => String(s ?? '').trim()).filter(Boolean);
  const areas = [];
  for (const a of (names.length ? names : Object.keys(DEFAULT_AREAS)).map(areaInfo)) if (!areas.some((x) => x.slug === a.slug)) areas.push(a);
  if (areas.length > MAX_AREAS) throw new Error(`Höchstens ${MAX_AREAS} Bereiche je Lauf (angegeben: ${areas.length}).`);
  const modus = o.modus === 'schnell' || o.schnell === true ? 'schnell' : 'gruendlich';
  fs.mkdirSync(out, { recursive: true });
  // the report folder must not end up in the release itself
  const gi = path.join(out, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, '*\n');
  for (const d of ['befunde', 'verifikation']) fs.rmSync(path.join(out, d), { recursive: true, force: true });
  for (const f of ['MAENGELLISTE.md', 'bericht.html', 'ergebnis.json']) fs.rmSync(path.join(out, f), { force: true });
  const inv = inventory(ziel);
  writeJson(path.join(out, 'inventar.json'), inv);
  fs.writeFileSync(path.join(out, 'inventar.md'), inventoryMd(inv));
  const plan = [];
  for (const a of areas) {
    const target = paths(out, a.slug).liste;
    const existing = o.neu ? null : findChecklist(a.slug);
    if (existing) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(existing, target);
      plan.push({ bereich: a.slug, titel: a.titel, checkliste: 'vorhanden', quelle: existing });
    } else {
      fs.rmSync(target, { force: true });
      plan.push({ bereich: a.slug, titel: a.titel, checkliste: 'recherche-noetig' });
    }
  }
  writeJson(path.join(out, 'lauf.json'), { ziel, out, modus, gestartet: new Date().toISOString(), git: inv.git, bereiche: areas });
  return { ziel, out, modus, dateien: inv.anzahlDateien, npmPakete: inv.npmPakete.length, plan, areas };
}

function main() {
  const nodeProblem = nodeVersionProblem();
  if (nodeProblem) { console.error(`Fehler: ${nodeProblem}`); process.exit(1); }
  const [cmd, ...rest] = process.argv.slice(2);
  const o = args(rest);
  try {
    switch (cmd) {
      case 'init': { const r = initRun(o); delete r.areas; return console.log(JSON.stringify(r, null, 2)); }
      case 'prompt': {
        const [kind, bereich] = o._;
        if (!kind || !bereich || !o.out) throw new Error('Aufruf: prompt <recherche|pruefung|gegenpruefung> <bereich> --out <dir>');
        return console.log(promptFor(kind, bereich, path.resolve(o.out)));
      }
      case 'pruefe-liste': {
        const f = o._[0];
        if (!f) throw new Error('Aufruf: pruefe-liste <datei>');
        const errs = fs.existsSync(f) ? (() => { try { return validateChecklist(readJson(f)); } catch (e) { return [`Ungültiges JSON: ${e.message}`]; } })() : [`Datei fehlt: ${f}`];
        console.log(errs.length ? `FEHLER\n- ${errs.join('\n- ')}` : 'OK');
        process.exitCode = errs.length ? 1 : 0;
        return;
      }
      case 'pruefe-befund': {
        const f = o._[0];
        if (!f) throw new Error('Aufruf: pruefe-befund <datei>');
        let errs;
        try {
          const d = readJson(f);
          const lf = path.join(path.dirname(path.dirname(f)), 'checklisten', path.basename(f));
          const lauf = path.join(path.dirname(path.dirname(f)), 'lauf.json');
          errs = validateFindings(d, fs.existsSync(lf) ? readJson(lf) : null, fs.existsSync(lauf) ? readJson(lauf).modus : undefined);
        } catch (e) { errs = [fs.existsSync(f) ? `Ungültiges JSON: ${e.message}` : `Datei fehlt: ${f}`]; }
        console.log(errs.length ? `FEHLER\n- ${errs.join('\n- ')}` : 'OK');
        process.exitCode = errs.length ? 1 : 0;
        return;
      }
      case 'merken': {
        if (!o._[0] || !o.out) throw new Error('Aufruf: merken <bereich> --out <dir>');
        return console.log(`Gespeichert: ${rememberChecklist(o._[0], path.resolve(o.out))}`);
      }
      case 'bericht': {
        if (!o.out) throw new Error('Aufruf: bericht --out <dir>');
        return console.log(JSON.stringify(buildReport(path.resolve(o.out)), null, 2));
      }
      case 'bibliothek':
        return console.log(JSON.stringify({ bibliothek: libraryDir(), mitgeliefert: SHIPPED, listen: [...new Set([libraryDir(), SHIPPED].flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [])))] }, null, 2));
      default:
        console.log('Befehle: init, prompt, pruefe-liste, pruefe-befund, merken, bericht, bibliothek');
        process.exitCode = cmd ? 1 : 0;
    }
  } catch (e) {
    console.error(`Fehler: ${e.message}`);
    process.exitCode = 1;
  }
}

function isMain() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1])); } catch { return false; }
}
if (isMain()) main();

// Live state + scheduler for publish-check runs. Claude Code (main session) asks
// for tasks via pc_next and runs them as subagents; hooks report every tool call.
//
// Stage states: offen → laeuft → fertig | fehler | abgebrochen | nachbessern (→ laeuft again)
//               offen → uebersprungen (checklist from library, nothing to verify, previous stage failed)
// Run states:   laeuft → fertig | gestoppt; after a server restart laeuft → abgebrochen.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  initRun, promptFor, validateChecklist, validateFindings, validateVerification, buildReport, rememberChecklist,
  paths, readJson, pointsFor, SEVERITIES,
} from '../scripts/pc.mjs';
import { homeDir, writePrivate } from './portfile.mjs';

export const STAGES = ['recherche', 'pruefung', 'gegenpruefung'];
const AGENT = { recherche: 'publish-check:checklisten-recherche', pruefung: 'publish-check:pruefer', gegenpruefung: 'publish-check:gegenpruefer' };
const DONE = ['fertig', 'uebersprungen'];
const FAILED = ['fehler', 'abgebrochen'];
const PENDING = ['offen', 'nachbessern'];
const MAX_RUNS_SAVED = 50;
const warn = (msg, e) => { process.stderr.write(`publish-check: ${msg}${e ? `: ${e.message || e}` : ''}\n`); return `${msg}${e ? ` (${short(e.message || String(e), 160)})` : ''}`; };
const short = (v, n = 400) => { const s = typeof v === 'string' ? v : JSON.stringify(v ?? ''); return s.length > n ? s.slice(0, n) + ' …' : s; };

// model/effort/turn budget per mode and stage
const PROFILE = {
  schnell: { recherche: ['sonnet', 'low', 25], pruefung: ['sonnet', 'low', 25], gegenpruefung: ['sonnet', 'low', 15] },
  gruendlich: { recherche: ['sonnet', 'medium', 40], pruefung: ['sonnet', 'medium', 60], gegenpruefung: ['opus', 'medium', 40] },
};

// Watchdog: a dispatched subagent that never reports, or goes silent, must not block a run forever.
export const DEFAULT_TIMEOUTS = {
  start: 10 * 60e3, // no pc_begin within 10 min after dispatch
  idle: 30 * 60e3, // no hook event / MCP call for 30 min
  stopped: 3 * 60e3, // run stopped, agent silent for 3 min
};

function toolLabel(name, input = {}) {
  const n = String(name).replace(/^mcp__.*?__/, '');
  if (input.file_path) return `${n} ${path.basename(String(input.file_path))}`;
  if (input.query) return `${n} „${short(input.query, 80)}“`;
  if (input.url) return `${n} ${short(input.url, 120)}`;
  if (input.pattern) return `${n} ${short(input.pattern, 80)}`;
  if (input.command) return `${n} ${String(input.command).slice(0, 80)}`;
  return n;
}
function readable(r) {
  if (typeof r === 'string') return r;
  if (Array.isArray(r)) return r.map((c) => (c?.type === 'text' ? c.text : `[${c?.type}]`)).join('\n');
  if (Array.isArray(r?.content)) return r.content.map((c) => (c?.type === 'text' ? c.text : `[${c?.type}]`)).join('\n');
  if (r?.file?.content !== undefined) return `${path.basename(r.file.filePath || '')} gelesen`;
  if (r?.type === 'create' || r?.type === 'update') return `${path.basename(r.filePath || '')} geschrieben`;
  if (r?.stdout !== undefined) return (r.stdout || '') + (r.stderr ? `\n${r.stderr}` : '');
  if (Array.isArray(r?.filenames)) return `${r.filenames.length} Dateien`;
  return JSON.stringify(r);
}
function validRun(r) {
  return r && typeof r.id === 'string' && typeof r.out === 'string' && Array.isArray(r.bereiche)
    && r.bereiche.every((a) => a && typeof a.slug === 'string' && a.stufen && STAGES.every((s) => a.stufen[s] && typeof a.stufen[s].status === 'string'));
}

export class Studio extends EventEmitter {
  /**
   * @param {object} [o]
   * @param {string} [o.stateFile] where runs are persisted (default <home>/laeufe.json)
   * @param {object} [o.timeouts] watchdog timeouts in ms (see DEFAULT_TIMEOUTS)
   * @param {number} [o.stopDelay] ms to wait after SubagentStop before judging the result
   */
  constructor({ stateFile, timeouts, stopDelay = 1500 } = {}) {
    super();
    this.stateFile = stateFile || path.join(homeDir(), 'laeufe.json');
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...timeouts };
    this.stopDelay = stopDelay;
    this.runs = new Map();
    this.order = [];
    this.tasks = new Map(); // taskId -> { id, runId, area, stage, agentId, inbox, turns, maxTurns, begun, lastSeen }
    this.agents = new Map(); // agentId -> taskId
    this.logs = new Map();
    this.waiters = new Set();
    this.maxParallel = 6;
    this.lastDispatch = 0;
    this.load();
  }

  // ---------- persistence ----------
  load() {
    let s;
    try { s = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch (e) {
      if (e.code === 'ENOENT') return;
      // keep the broken file for inspection instead of silently overwriting it
      const aside = `${this.stateFile}.defekt-${Date.now()}`;
      try { fs.renameSync(this.stateFile, aside); } catch (e2) { warn('Defekte Zustandsdatei konnte nicht beiseitegelegt werden', e2); }
      process.stderr.write(`publish-check: Zustandsdatei unlesbar, beiseitegelegt als ${aside}\n`);
      return;
    }
    for (const r of Array.isArray(s?.runs) ? s.runs : []) {
      if (!validRun(r) || this.runs.has(r.id)) continue;
      // nothing survives a restart: running/pending work of unfinished runs is marked as aborted
      if (r.status === 'laeuft') { r.status = 'abgebrochen'; r.hinweis = 'Server wurde beendet, während der Lauf lief'; }
      if (r.status !== 'fertig') {
        for (const a of r.bereiche) for (const st of STAGES) {
          const x = a.stufen[st];
          if (x.status === 'laeuft' || PENDING.includes(x.status)) Object.assign(x, { status: 'abgebrochen', aktivitaet: '', hinweis: x.hinweis || 'Server neu gestartet' });
        }
      }
      this.runs.set(r.id, r);
      this.order.push(r.id);
    }
  }
  save() {
    clearTimeout(this._t);
    this._t = setTimeout(() => this.flush(), 300);
    this._t.unref?.();
  }
  /** Writes the state now (atomic, owner-only). Called on shutdown. */
  flush() {
    clearTimeout(this._t);
    try {
      const runs = this.order.map((id) => this.runs.get(id)).filter(Boolean).slice(0, MAX_RUNS_SAVED);
      writePrivate(this.stateFile, JSON.stringify({ runs }, null, 1));
    } catch (e) { process.stderr.write(`publish-check: Zustand nicht gespeichert: ${e.message}\n`); }
  }
  snapshot() { return { runs: this.order.map((id) => this.runs.get(id)).filter(Boolean), dispatcher: this.dispatcherOnline(), maxParallel: this.maxParallel }; }
  push(r) { r.updatedAt = Date.now(); this.emit('msg', { type: 'run', run: r }); this.save(); }
  wake() { for (const w of this.waiters) w(); this.waiters.clear(); }
  dispatcherOnline() { return Date.now() - this.lastDispatch < 150000; }

  log(runId, area, stage, ev) {
    ev.t = Date.now();
    this.emit('msg', { type: 'log', runId, area, stage, ev });
    const k = `${runId}/${area}/${stage}`;
    let arr = this.logs.get(k);
    if (!arr) this.logs.set(k, (arr = []));
    arr.push(ev);
    if (arr.length > 2000) arr.splice(0, 400);
  }
  getLog(runId, area, stage) { return this.logs.get(`${runId}/${area}/${stage}`) || []; }

  // ---------- runs ----------
  start({ ziel, bereiche, modus = 'gruendlich', neu = false } = {}) {
    if (typeof ziel !== 'string' || !ziel.trim()) throw new Error('Kein Zielordner angegeben.');
    const abs = path.resolve(ziel.trim().replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(`Ordner nicht gefunden: ${abs}`);
    const busy = [...this.runs.values()].find((r) => r.status === 'laeuft' && r.ziel === abs);
    if (busy) throw new Error(`Für diesen Ordner läuft bereits ein Check (${busy.id}). Erst stoppen oder abwarten.`);
    const m = modus === 'schnell' ? 'schnell' : 'gruendlich';
    const list = Array.isArray(bereiche) ? bereiche : typeof bereiche === 'string' ? bereiche.split(',') : undefined;
    const init = initRun({ ziel: abs, bereiche: list?.length ? list : undefined, modus: m, neu: !!neu });
    const id = `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}-${randomUUID().slice(0, 4)}`;
    const run = {
      id, ziel: init.ziel, out: init.out, modus: init.modus, status: 'laeuft', gestartet: Date.now(),
      dateien: init.dateien, npmPakete: init.npmPakete, bericht: null,
      bereiche: init.plan.map((pl) => ({
        slug: pl.bereich, titel: pl.titel, ampel: null, zaehler: null, maengel: [], zusammenfassung: '',
        stufen: {
          recherche: { status: pl.checkliste === 'vorhanden' ? 'uebersprungen' : 'offen', hinweis: pl.checkliste === 'vorhanden' ? 'Checkliste aus Bibliothek' : '' },
          pruefung: { status: 'offen' },
          gegenpruefung: { status: 'offen' },
        },
      })),
    };
    for (const a of run.bereiche) {
      if (a.stufen.recherche.status !== 'uebersprungen') continue;
      const w = this.loadChecklistInfo(run, a);
      if (w) a.stufen.recherche.hinweis = [a.stufen.recherche.hinweis, w].filter(Boolean).join(' · ');
    }
    this.runs.set(id, run);
    this.order.unshift(id);
    this.push(run);
    this.wake();
    return run;
  }

  /** Reads point counts of the area's checklist for the UI. Returns a warning text on failure ('' = ok). */
  loadChecklistInfo(run, a) {
    try {
      const l = readJson(paths(run.out, a.slug).liste);
      a.checkliste = { punkte: l.punkte.length, geprueft: pointsFor(l, run.modus).length, stand: l.stand, quellen: l.quellen.length };
      return '';
    } catch (e) { return warn(`Checklisten-Info für „${a.titel || a.slug}“ nicht lesbar`, e); }
  }

  activeCount() { return this.tasks.size; }

  nextTasks() {
    const out = [];
    const runs = this.order.map((id) => this.runs.get(id)).filter((r) => r?.status === 'laeuft').reverse();
    for (const run of runs) {
      for (const a of run.bereiche) {
        if (this.activeCount() >= this.maxParallel) return out;
        if (run.status !== 'laeuft') break;
        const stage = STAGES.find((s) => PENDING.includes(a.stufen[s].status));
        if (!stage) continue;
        const prev = STAGES[STAGES.indexOf(stage) - 1];
        if (prev && !DONE.includes(a.stufen[prev].status)) continue;
        if (stage === 'gegenpruefung' && !this.needsVerification(run, a)) {
          a.stufen.gegenpruefung = { status: 'uebersprungen', hinweis: run.modus === 'schnell' ? 'keine kritischen Befunde' : 'keine Mängel' };
          this.push(run);
          this.maybeFinish(run);
          continue;
        }
        out.push(this.makeTask(run, a, stage));
      }
    }
    return out;
  }

  needsVerification(run, a) {
    try {
      const b = readJson(paths(run.out, a.slug).befund);
      const items = [...(b.ergebnisse || []).filter((r) => ['mangel', 'unklar'].includes(r?.status)), ...(Array.isArray(b.zusatzbefunde) ? b.zusatzbefunde : [])];
      return run.modus === 'schnell' ? items.some((r) => r?.schwere === 'kritisch') : items.length > 0;
    } catch (e) { warn(`Befund für „${a.slug}“ nicht lesbar, Gegenprüfung entfällt`, e); return false; }
  }

  makeTask(run, a, stage) {
    const taskId = `${run.id}:${a.slug}:${stage}:${randomUUID().slice(0, 4)}`;
    const st = a.stufen[stage];
    const fix = st.status === 'nachbessern' ? `\nNACHBESSERUNG: Die vorige Ergebnisdatei ist ungültig. Fehler:\n- ${(st.fehler || []).join('\n- ')}\nLies die vorhandene Datei, korrigiere sie und melde dich dann mit pc_done.` : '';
    const extra = `Deine task_id ist: ${taskId}\nRufe als ERSTES das Tool pc_begin mit dieser task_id auf. Wenn deine Datei geschrieben ist, rufe pc_done mit task_id auf; meldet pc_done Fehler in der Datei, korrigiere sie und rufe pc_done erneut auf. Wird ein Tool-Aufruf mit „gestoppt“ abgelehnt, rufe sofort pc_done mit abgebrochen=true auf und beende dich.${fix}`;
    const prompt = promptFor(stage, a.slug, run.out, extra);
    const [model, effort, maxTurns] = PROFILE[run.modus]?.[stage] || PROFILE.gruendlich[stage];
    this.tasks.set(taskId, { id: taskId, runId: run.id, area: a.slug, stage, turns: 0, inbox: [], maxTurns, begun: false, lastSeen: Date.now() });
    a.stufen[stage] = { status: 'laeuft', startedAt: Date.now(), versuche: (st.versuche || 0) + 1, model, effort, aktivitaet: 'Claude Code startet den Subagenten …' };
    this.log(run.id, a.slug, stage, { kind: 'section', text: `${stage} · Versuch ${a.stufen[stage].versuche} · ${model}/${effort}` });
    this.log(run.id, a.slug, stage, { kind: 'prompt', text: prompt });
    this.push(run);
    return { task_id: taskId, bereich: a.titel, stufe: stage, subagent_type: AGENT[stage], model, effort, prompt };
  }

  async waitNext(ms, stay) {
    this.lastDispatch = Date.now();
    this.emit('msg', { type: 'dispatcher', online: true });
    const end = Date.now() + ms;
    while (true) {
      this.sweep();
      const tasks = this.nextTasks();
      if (tasks.length) return { status: 'tasks', tasks };
      const running = [...this.runs.values()].some((r) => r.status === 'laeuft');
      if (!running && !stay) return { status: 'idle' };
      const left = end - Date.now();
      if (left <= 0) return { status: running ? 'waiting' : 'bereit' };
      await new Promise((r) => { const t = setTimeout(r, Math.min(left, 30000)); this.waiters.add(() => { clearTimeout(t); r(); }); });
      this.lastDispatch = Date.now();
    }
  }

  task(id) { const t = this.tasks.get(id); if (!t) throw new Error(`Unbekannte oder beendete task_id ${id}. Beende dich.`); return t; }
  ctx(t) {
    const run = this.runs.get(t.runId);
    const a = run?.bereiche.find((x) => x.slug === t.area);
    return run && a ? { run, a } : null;
  }
  ctxOrDrop(t) {
    const c = this.ctx(t);
    if (!c) { this.drop(t); throw new Error('Der Lauf zu dieser Aufgabe wurde entfernt. Beende dich.'); }
    return c;
  }
  drop(t) { this.tasks.delete(t.id); if (t.agentId) this.agents.delete(t.agentId); }

  /** Ends a task and records the stage result. */
  endTask(t, status, extra = {}) {
    this.drop(t);
    const c = this.ctx(t);
    if (!c) { this.wake(); return; }
    const { run, a } = c;
    const st = a.stufen[t.stage];
    if (FAILED.includes(status)) {
      // an invalid or half-written result must not show up in the report as if the stage had passed
      const f = this.stageFile(run, a, t.stage);
      try { if (fs.existsSync(f)) fs.renameSync(f, f.replace(/\.json$/, '.ungueltig.json')); } catch (e) { warn(`Ungültige Ergebnisdatei ${f} konnte nicht umbenannt werden`, e); }
    }
    Object.assign(st, { status, endedAt: Date.now(), aktivitaet: '' }, extra);
    this.log(run.id, a.slug, t.stage, { kind: 'result', status, text: extra.hinweis || status });
    this.push(run);
    this.maybeFinish(run);
    this.wake();
  }

  begin(taskId) {
    const t = this.task(taskId);
    const { run, a } = this.ctxOrDrop(t);
    t.begun = true;
    t.lastSeen = Date.now();
    a.stufen[t.stage].aktivitaet = 'Subagent arbeitet …';
    this.log(run.id, a.slug, t.stage, { kind: 'status', text: 'Subagent gestartet' });
    this.push(run);
    return run.status === 'gestoppt' ? 'Lauf wurde gestoppt. Rufe sofort pc_done mit abgebrochen=true auf.' : 'OK – lege los.';
  }

  /** Validation errors of a stage's result file (empty = valid). */
  check(run, a, stage) {
    const p = paths(run.out, a.slug);
    try {
      if (stage === 'recherche') return validateChecklist(readJson(p.liste));
      if (stage === 'pruefung') return validateFindings(readJson(p.befund), readJson(p.liste), run.modus);
      return validateVerification(readJson(p.verifikation));
    } catch (e) { return [`Datei fehlt oder ist kein gültiges JSON: ${e.message}`]; }
  }
  stageFile(run, a, stage) { const p = paths(run.out, a.slug); return { recherche: p.liste, pruefung: p.befund, gegenpruefung: p.verifikation }[stage]; }

  /** Applies a validated stage result to the live state. Returns warnings for the stage's hinweis (empty = none). */
  accept(run, a, stage) {
    const w = [];
    if (stage === 'recherche') {
      try { rememberChecklist(a.slug, run.out); } catch (e) { w.push(warn('Checkliste konnte nicht in der Bibliothek gemerkt werden', e)); }
      w.push(this.loadChecklistInfo(run, a));
    }
    if (stage === 'pruefung') w.push(this.applyFindings(run, a));
    if (stage === 'gegenpruefung') this.applyVerification(run, a);
    return w.filter(Boolean);
  }
  static joinHinweis(...parts) { return parts.flat().filter(Boolean).join(' · '); }

  /** Subagent reports its file is written. Validates and advances. */
  done(taskId, { abgebrochen = false, hinweis = '' } = {}) {
    const t = this.task(taskId);
    const { run, a } = this.ctxOrDrop(t);
    t.lastSeen = Date.now();
    const st = a.stufen[t.stage];
    if (run.status === 'gestoppt') { this.endTask(t, 'abgebrochen', { hinweis: 'vom Nutzer gestoppt' }); return 'Abbruch registriert. Beende dich jetzt.'; }
    if (abgebrochen) { this.endTask(t, 'abgebrochen', { hinweis: hinweis ? `Subagent hat abgebrochen: ${short(hinweis, 200)}` : 'vom Subagenten abgebrochen' }); return 'Abbruch registriert. Beende dich jetzt.'; }

    const errs = this.check(run, a, t.stage);
    if (errs.length) {
      st.fehler = errs;
      st.korrekturen = (st.korrekturen || 0) + 1;
      if (st.korrekturen > 2) { this.endTask(t, 'fehler', { hinweis: `Datei auch nach Korrektur ungültig: ${errs.slice(0, 3).join('; ')}` }); return 'Zu viele Fehlversuche – der Schritt wurde als Fehler markiert. Beende dich.'; }
      this.log(run.id, a.slug, t.stage, { kind: 'status', text: `Datei ungültig (${errs.length} Fehler) – Subagent bessert nach` });
      this.push(run);
      return `Die Datei ist noch nicht gültig. Korrigiere bitte:\n- ${errs.join('\n- ')}\nDanach pc_done erneut aufrufen.`;
    }
    const warnings = this.accept(run, a, t.stage);
    this.endTask(t, 'fertig', { fehler: undefined, hinweis: Studio.joinHinweis(hinweis ? short(hinweis, 200) : '', warnings) });
    return 'Danke, Ergebnis gespeichert. Beende dich jetzt.';
  }

  /** A subagent ended without (successful) pc_done: accept a valid file, retry once on an invalid one, else fail. */
  settleStopped(taskId) {
    const t = this.tasks.get(taskId);
    if (!t) return;
    const c = this.ctx(t);
    if (!c) { this.drop(t); return; }
    const { run, a } = c;
    if (run.status !== 'laeuft') return this.endTask(t, 'abgebrochen', { hinweis: 'vom Nutzer gestoppt' });
    const errs = this.check(run, a, t.stage);
    if (!errs.length) {
      const warnings = this.accept(run, a, t.stage);
      return this.endTask(t, 'fertig', { fehler: undefined, hinweis: Studio.joinHinweis('ohne pc_done beendet, Ergebnisdatei gültig', warnings) });
    }
    const st = a.stufen[t.stage];
    if (fs.existsSync(this.stageFile(run, a, t.stage)) && (st.versuche || 1) < 2) {
      return this.endTask(t, 'nachbessern', { fehler: errs, hinweis: 'Ergebnisdatei ungültig – ein neuer Subagent bessert nach' });
    }
    return this.endTask(t, 'fehler', { fehler: errs, hinweis: 'Subagent beendet ohne gültiges Ergebnis. „Ab hier neu starten“ versucht es erneut.' });
  }

  /** Watchdog: ends tasks whose subagent never started, went silent, or ignores a stop. */
  sweep(now = Date.now()) {
    for (const t of [...this.tasks.values()]) {
      const c = this.ctx(t);
      if (!c) { this.drop(t); continue; }
      const idle = now - t.lastSeen;
      const min = Math.max(1, Math.round(idle / 60000));
      if (c.run.status !== 'laeuft') { if (idle > this.timeouts.stopped) this.endTask(t, 'abgebrochen', { hinweis: 'gestoppt' }); }
      else if (!t.begun && idle > this.timeouts.start) this.endTask(t, 'fehler', { hinweis: `Subagent hat sich ${min} Minuten lang nicht gemeldet (nicht gestartet?). „Ab hier neu starten“ versucht es erneut.` });
      else if (t.begun && idle > this.timeouts.idle) this.endTask(t, 'fehler', { hinweis: `Keine Aktivität seit ${min} Minuten. „Ab hier neu starten“ versucht es erneut.` });
    }
  }

  applyFindings(run, a) {
    const b = readJson(paths(run.out, a.slug).befund);
    const z = { erfuellt: 0, mangel: 0, unklar: 0, nicht_anwendbar: 0 };
    for (const r of b.ergebnisse) if (r?.status in z) z[r.status]++;
    a.zaehler = z;
    a.zusammenfassung = typeof b.zusammenfassung === 'string' ? b.zusammenfassung : '';
    let punkte = new Map();
    let hinweis = '';
    try { punkte = new Map(readJson(paths(run.out, a.slug).liste).punkte.map((p) => [p.id, p])); } catch (e) { hinweis = warn('Checkliste nicht lesbar, Kriterientexte fehlen in den Befunden', e); }
    a.maengel = [
      ...b.ergebnisse.filter((r) => ['mangel', 'unklar'].includes(r?.status)).map((r) => ({ id: r.id, status: r.status, schwere: r.schwere, kriterium: punkte.get(r.id)?.kriterium || '', befund: r.befund, empfehlung: r.empfehlung, belege: r.belege || [], urteil: 'ungeprueft' })),
      ...(b.zusatzbefunde || []).map((r, i) => ({ id: `Z-${i + 1}`, status: 'mangel', zusatz: true, schwere: r.schwere, kriterium: r.titel, befund: r.befund, empfehlung: r.empfehlung, belege: r.belege || [], urteil: 'ungeprueft' })),
    ];
    this.updateAmpel(a);
    return hinweis;
  }
  applyVerification(run, a) {
    const v = readJson(paths(run.out, a.slug).verifikation);
    const m = new Map(v.urteile.map((u) => [u.id, u]));
    for (const x of a.maengel) {
      const u = m.get(x.id);
      if (!u) continue;
      x.urteil = u.urteil; x.begruendung = u.begruendung;
      if (SEVERITIES.includes(u.schwere)) x.schwere = u.schwere;
    }
    this.updateAmpel(a);
  }
  updateAmpel(a) {
    const real = a.maengel.filter((x) => x.urteil !== 'widerlegt');
    a.ampel = real.some((x) => x.status === 'mangel' && ['kritisch', 'hoch'].includes(x.schwere)) ? 'rot' : real.length ? 'gelb' : 'gruen';
  }

  maybeFinish(run) {
    if (run.status !== 'laeuft') return;
    // a stage cannot run when the one before it failed – mark it so the run can finish
    for (const a of run.bereiche) for (let i = 1; i < STAGES.length; i++) {
      if (PENDING.includes(a.stufen[STAGES[i]].status) && FAILED.includes(a.stufen[STAGES[i - 1]].status)) a.stufen[STAGES[i]] = { status: 'abgebrochen', hinweis: 'vorige Stufe ohne Ergebnis' };
    }
    const open = run.bereiche.some((a) => STAGES.some((s) => [...PENDING, 'laeuft'].includes(a.stufen[s].status)));
    if (open) return;
    try { run.bericht = buildReport(run.out); } catch (e) { run.bericht = { fehler: e.message }; }
    run.status = 'fertig';
    run.beendet = Date.now();
    this.push(run);
  }

  // ---------- hooks ----------
  resolveTask(ev) {
    const input = ev.tool_input || {};
    if (typeof input.task_id === 'string' && this.tasks.has(input.task_id)) {
      const t = this.tasks.get(input.task_id);
      if (!ev.agent_id) return null; // main session, not a subagent
      if (!t.agentId) { t.agentId = ev.agent_id; this.agents.set(ev.agent_id, t.id); }
      return t;
    }
    if (ev.agent_id && this.agents.has(ev.agent_id)) return this.tasks.get(this.agents.get(ev.agent_id)) || null;
    return null;
  }

  hook(ev) {
    if (!ev || typeof ev !== 'object') return {};
    if (ev.hook_event_name === 'SubagentStop') {
      const t = ev.agent_id ? this.tasks.get(this.agents.get(ev.agent_id)) : null;
      if (t) {
        // give a pc_done that is still in flight a moment to arrive
        const timer = setTimeout(() => { try { this.settleStopped(t.id); } catch (e) { process.stderr.write(`publish-check: ${e.message}\n`); } }, this.stopDelay);
        timer.unref?.();
      }
      return {};
    }
    const t = this.resolveTask(ev);
    if (!t) return {};
    const c = this.ctx(t);
    if (!c) { this.drop(t); return {}; }
    const { run, a } = c;
    t.lastSeen = Date.now();
    const tool = String(ev.tool_name || '');
    const own = /__pc_(begin|done)$/.test(tool);
    const st = a.stufen[t.stage];
    if (ev.hook_event_name === 'PreToolUse') {
      if (!own) {
        t.turns++;
        st.aktivitaet = toolLabel(tool, ev.tool_input || {});
        this.log(run.id, a.slug, t.stage, { kind: 'tool', id: ev.tool_use_id, label: st.aktivitaet, input: short(ev.tool_input, 500) });
        this.push(run);
      }
      if (run.status === 'gestoppt' && !own) return deny('Vom Nutzer gestoppt. Rufe sofort pc_done mit abgebrochen=true auf und beende dich.');
      if (!own && t.turns > t.maxTurns + 5) return deny('Zug-Limit erreicht. Schreibe jetzt deine Ergebnisdatei fertig und rufe pc_done auf.');
      return {};
    }
    if (ev.hook_event_name === 'PostToolUse') {
      if (!own) this.log(run.id, a.slug, t.stage, { kind: 'tool_result', id: ev.tool_use_id, text: short(readable(ev.tool_response ?? ''), 600) });
      if (t.inbox.length) return { output: { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: t.inbox.splice(0).map((m) => `[Nachricht vom Nutzer – hat Vorrang] ${m}`).join('\n') } } };
    }
    return {};
  }

  // ---------- UI controls ----------
  get(id) { const r = this.runs.get(id); if (!r) throw new Error('Lauf nicht gefunden.'); return r; }
  stop(id) {
    const r = this.get(id);
    if (r.status !== 'laeuft') return;
    r.status = 'gestoppt';
    r.beendet = Date.now();
    for (const a of r.bereiche) for (const s of STAGES) {
      const st = a.stufen[s];
      if (PENDING.includes(st.status)) Object.assign(st, { status: 'abgebrochen', hinweis: 'gestoppt' });
      else if (st.status === 'laeuft') st.aktivitaet = 'wird gestoppt …';
    }
    this.push(r);
    this.wake();
  }
  /** Restarts one area from `stage` (or from an earlier stage that has no result yet). Discards results of the reset stages. */
  retry(id, area, stage) {
    const r = this.get(id);
    const a = r.bereiche.find((x) => x.slug === area);
    if (!a) throw new Error(`Bereich ${area} gibt es in diesem Lauf nicht.`);
    if (!STAGES.includes(stage)) throw new Error(`Unbekannte Stufe ${stage}.`);
    if ([...this.tasks.values()].some((t) => t.runId === id && t.area === area)) throw new Error('In diesem Bereich läuft noch ein Subagent. Warte, bis er fertig ist, oder stoppe den Lauf.');
    if (r.status !== 'laeuft') {
      const busy = [...this.runs.values()].find((x) => x !== r && x.status === 'laeuft' && x.ziel === r.ziel);
      if (busy) throw new Error('Für diesen Ordner läuft gerade ein anderer Check.');
    }
    const firstOpen = STAGES.findIndex((s) => !DONE.includes(a.stufen[s].status));
    const i = Math.min(STAGES.indexOf(stage), firstOpen < 0 ? STAGES.length : firstOpen);
    for (const s of STAGES.slice(i)) {
      a.stufen[s] = { status: 'offen' };
      try { fs.rmSync(this.stageFile(r, a, s), { force: true }); } catch (e) { warn(`Alte Ergebnisdatei für „${a.slug}/${s}“ nicht gelöscht`, e); }
    }
    if (i <= 1) { a.maengel = []; a.ampel = null; a.zaehler = null; a.zusammenfassung = ''; }
    else { for (const m of a.maengel) { m.urteil = 'ungeprueft'; delete m.begruendung; } this.updateAmpel(a); }
    if (i === 0) delete a.checkliste;
    r.status = 'laeuft';
    r.bericht = null;
    delete r.beendet;
    delete r.hinweis;
    this.push(r);
    this.wake();
    return { ab: STAGES[i] };
  }
  send(id, area, text) {
    const t = [...this.tasks.values()].find((x) => x.runId === id && x.area === area);
    if (!t) throw new Error('In diesem Bereich arbeitet gerade kein Agent.');
    const msg = String(text || '').trim();
    if (!msg) throw new Error('Leere Nachricht.');
    t.inbox.push(msg);
    this.log(id, area, t.stage, { kind: 'user', text: `${msg} (wird nach dem nächsten Tool-Aufruf zugestellt)` });
  }
  remove(id) {
    const r = this.get(id);
    if (r.status === 'laeuft') throw new Error('Lauf läuft noch – erst stoppen.');
    for (const t of [...this.tasks.values()]) if (t.runId === id) this.drop(t);
    for (const k of [...this.logs.keys()]) if (k.startsWith(`${id}/`)) this.logs.delete(k);
    this.runs.delete(id);
    this.order = this.order.filter((x) => x !== id);
    this.emit('msg', { type: 'removed', id });
    this.save();
  }
  setMaxParallel(n) { this.maxParallel = Math.max(1, Math.min(12, Math.round(+n) || 6)); this.wake(); }

  resolveFile(rel) {
    const [runId, ...rest] = String(rel).split('/');
    const run = this.runs.get(runId);
    if (!run || !rest.length) return null;
    const base = path.resolve(run.out);
    const f = path.resolve(base, rest.join('/'));
    return f.startsWith(base + path.sep) && fs.existsSync(f) ? f : null;
  }

  statusText() {
    const r = this.runs.get(this.order[0]);
    if (!r) return 'Noch keine Prüfläufe.';
    const st = (x) => `${x.status}${FAILED.includes(x.status) && x.hinweis ? ` (${x.hinweis})` : ''}`;
    return `${r.ziel} [${r.modus}, ${r.status}]\n` + r.bereiche.map((a) => `• ${a.titel}: ${STAGES.map((s) => `${s} ${st(a.stufen[s])}`).join(', ')}${a.ampel ? ` → ${a.ampel}` : ''}`).join('\n') + (r.bericht?.maengelliste ? `\nMängelliste: ${r.bericht.maengelliste}` : '');
  }
}

function deny(reason) {
  return { output: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } } };
}

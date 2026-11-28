// Strict allowlist validation for /api/cmd commands and MCP tool arguments, plus the Node version check.
// Unknown fields are dropped; invalid values are rejected with a German message (never silently repaired).

export const MIN_NODE = 22;

/** Returns a German error text if the Node version is too old, else ''. */
export function nodeVersionProblem(version = process.versions.node) {
  const major = parseInt(String(version).split('.')[0], 10);
  if (Number.isFinite(major) && major >= MIN_NODE) return '';
  return `publish-check braucht Node.js ${MIN_NODE} oder neuer, gefunden: ${version}. Bitte Node.js aktualisieren (https://nodejs.org) und Claude Code neu starten.`;
}

export const LIMITS = { ziel: 1000, bereiche: 20, bereich: 80, text: 4000, id: 100 };
const STAGES = ['recherche', 'pruefung', 'gegenpruefung'];
const MODI = ['schnell', 'gruendlich'];

const fail = (msg) => { throw Object.assign(new Error(`Ungültige Eingabe: ${msg}`), { status: 400 }); };

function str(v, feld, max, { required = false } = {}) {
  if (v === undefined || v === null) { if (required) fail(`„${feld}“ fehlt.`); return undefined; }
  if (typeof v !== 'string') fail(`„${feld}“ muss ein Text sein.`);
  if (required && !v.trim()) fail(`„${feld}“ darf nicht leer sein.`);
  if (v.length > max) fail(`„${feld}“ ist zu lang (höchstens ${max} Zeichen).`);
  return v;
}
function bool(v, feld) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') fail(`„${feld}“ muss true oder false sein.`);
  return v;
}
function oneOf(v, feld, allowed, opts) {
  const s = str(v, feld, 40, opts);
  if (s !== undefined && !allowed.includes(s)) fail(`„${feld}“ muss einer dieser Werte sein: ${allowed.join(', ')}.`);
  return s;
}
function bereiche(v) {
  if (v === undefined || v === null) return undefined;
  const list = typeof v === 'string' ? v.split(',') : v;
  if (!Array.isArray(list)) fail('„bereiche“ muss eine Liste von Texten sein.');
  if (list.length > LIMITS.bereiche) fail(`Zu viele Bereiche (höchstens ${LIMITS.bereiche}).`);
  return list.map((b, i) => {
    if (typeof b !== 'string') fail(`Bereich Nr. ${i + 1} muss ein Text sein.`);
    if (b.length > LIMITS.bereich) fail(`Bereich Nr. ${i + 1} ist zu lang (höchstens ${LIMITS.bereich} Zeichen).`);
    return b;
  });
}
function int(v, feld, min, max) {
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? +v : v;
  if (!Number.isInteger(n) || n < min || n > max) fail(`„${feld}“ muss eine ganze Zahl von ${min} bis ${max} sein.`);
  return n;
}
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const startArgs = (m) => clean({ ziel: str(m.ziel, 'ziel', LIMITS.ziel, { required: true }), bereiche: bereiche(m.bereiche), modus: oneOf(m.modus, 'modus', MODI), neu: bool(m.neu, 'neu') });
const id = (m) => str(m.id, 'id', LIMITS.id, { required: true });
const area = (m) => str(m.area, 'area', LIMITS.bereich, { required: true });

/** Validates a /api/cmd body; returns a cleaned copy with only allowed fields. */
export function validateCommand(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) fail('JSON-Objekt erwartet.');
  switch (m.cmd) {
    case 'start': return { cmd: 'start', ...startArgs(m) };
    case 'stop': case 'remove': return { cmd: m.cmd, id: id(m) };
    case 'retry': return { cmd: 'retry', id: id(m), area: area(m), stage: oneOf(m.stage, 'stage', STAGES, { required: true }) };
    case 'getLog': return { cmd: 'getLog', id: id(m), area: area(m), stage: oneOf(m.stage, 'stage', STAGES, { required: true }) };
    case 'send': return { cmd: 'send', id: id(m), area: area(m), text: str(m.text, 'text', LIMITS.text, { required: true }) };
    case 'maxParallel': return { cmd: 'maxParallel', value: int(m.value, 'value', 1, 12) };
    default: fail(`unbekannter Befehl ${typeof m.cmd === 'string' ? m.cmd.slice(0, 40) : String(m.cmd)}.`);
  }
}

/** Validates MCP tool arguments; returns a cleaned copy with only allowed fields. */
export function validateToolArgs(name, a) {
  if (a === undefined || a === null) a = {};
  if (typeof a !== 'object' || Array.isArray(a)) fail('Argumente müssen ein Objekt sein.');
  switch (name) {
    case 'pc_start': return startArgs(a);
    case 'pc_next': return clean({ wait_seconds: a.wait_seconds === undefined || a.wait_seconds === null ? undefined : int(a.wait_seconds, 'wait_seconds', 0, 115), bleiben: bool(a.bleiben, 'bleiben') });
    case 'pc_begin': return { task_id: str(a.task_id, 'task_id', LIMITS.id, { required: true }) };
    case 'pc_done': return clean({ task_id: str(a.task_id, 'task_id', LIMITS.id, { required: true }), abgebrochen: bool(a.abgebrochen, 'abgebrochen'), hinweis: str(a.hinweis, 'hinweis', LIMITS.text) });
    default: return {};
  }
}

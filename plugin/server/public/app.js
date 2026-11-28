const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STAGES = [['recherche', 'Checkliste'], ['pruefung', 'Prüfung'], ['gegenpruefung', 'Gegenprüfung']];
const ST_DE = { offen: 'wartet', laeuft: 'läuft', fertig: 'fertig', uebersprungen: 'übersprungen', fehler: 'Fehler', abgebrochen: 'abgebrochen', nachbessern: 'bessert nach' };
const RUN_DE = { laeuft: 'läuft', fertig: 'fertig', gestoppt: 'gestoppt', abgebrochen: 'abgebrochen' };
const AMPEL_DE = { rot: 'rot', gelb: 'gelb', gruen: 'grün' };
const VERDICT_DE = { bestaetigt: 'bestätigt', widerlegt: 'widerlegt', unsicher: 'unsicher', ungeprueft: 'nicht gegengeprüft' };
const SEV = ['kritisch', 'hoch', 'mittel', 'niedrig'];
const S = { runs: new Map(), order: [], sel: null, areas: [], picked: new Set(), extra: [], dispatcher: false, projekt: '', sev: new Set(SEV), drawer: null, seen: new Map() };

// ---------- access token (from ?t=…, kept for this tab) ----------
const TOKEN = (() => {
  const q = new URLSearchParams(location.search).get('t');
  try {
    if (q) { sessionStorage.setItem('pcToken', q); history.replaceState(null, '', location.pathname); return q; }
    return sessionStorage.getItem('pcToken') || '';
  } catch { return q || ''; }
})();
const withToken = (u) => `${u}${u.includes('?') ? '&' : '?'}t=${encodeURIComponent(TOKEN)}`;

/** Re-renders a container without losing keyboard focus or opened <details> (keyed by data-k). */
function render(el, html) {
  const active = el.contains(document.activeElement) ? document.activeElement.closest('[data-k]')?.dataset.k : null;
  const open = new Set([...el.querySelectorAll('details[open][data-k]')].map((d) => d.dataset.k));
  el.innerHTML = html;
  for (const d of el.querySelectorAll('details[data-k]')) if (open.has(d.dataset.k)) d.open = true;
  if (active) [...el.querySelectorAll('[data-k]')].find((x) => x.dataset.k === active)?.focus();
}
function announce(t) { const el = $('#announce'); el.textContent = ''; setTimeout(() => { el.textContent = t; }, 50); }

// ---------- connection ----------
let es;
function connect() {
  es = new EventSource(withToken('/events'));
  es.onopen = () => { $('#conn').textContent = 'live verbunden'; $('#conn').className = 'ok'; $('#auth').hidden = true; };
  es.onerror = async () => {
    $('#conn').textContent = 'getrennt – verbinde neu …'; $('#conn').className = '';
    if (es.readyState !== EventSource.CLOSED) return;
    // closed for good: wrong/missing token (server restarted?) or server gone
    try { const r = await fetch(withToken('/files/-'), { method: 'HEAD' }); if (r.status === 401) { $('#auth').hidden = false; $('#conn').textContent = 'kein Zugang'; return; } } catch {}
    setTimeout(connect, 3000);
  };
  es.onmessage = (e) => handle(JSON.parse(e.data));
}
async function cmd(c, data = {}) {
  try {
    const r = await fetch('/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Publish-Check-Token': TOKEN }, body: JSON.stringify({ cmd: c, ...data }) });
    if (r.status === 401) { $('#auth').hidden = false; toast('Kein Zugang – Seite über Claude Code neu öffnen.'); return { ok: false }; }
    const j = await r.json();
    if (!j.ok) toast(j.error || 'Unbekannter Fehler.');
    return j;
  } catch { toast('Keine Verbindung zum Prüf-Server. Läuft Claude Code noch?'); return { ok: false }; }
}
function noteChanges(r) {
  const prev = S.seen.get(r.id);
  const now = { status: r.status, ampel: r.bereiche.map((a) => a.ampel).join() };
  S.seen.set(r.id, now);
  if (!prev) return;
  if (prev.status !== now.status) announce(`Prüflauf ${base(r.ziel)}: ${RUN_DE[r.status] || r.status}${r.bericht && !r.bericht.fehler ? `, ${r.bericht.maengel} Mängel` : ''}.`);
  else if (prev.ampel !== now.ampel) { const a = r.bereiche.find((x, i) => x.ampel && x.ampel !== prev.ampel.split(',')[i]); if (a) announce(`${a.titel} geprüft: Ampel ${AMPEL_DE[a.ampel]}.`); }
}
function handle(m) {
  if (m.type === 'snapshot') {
    S.runs = new Map(m.runs.map((r) => [r.id, r]));
    S.order = m.runs.map((r) => r.id);
    m.runs.forEach(noteChanges);
    S.dispatcher = m.dispatcher;
    S.projekt = m.projekt;
    if (!S.areas.length) { S.areas = m.bereichsVorlagen; S.areas.forEach((a) => S.picked.add(a.slug)); }
    if (!$('#ziel').value) $('#ziel').value = m.projekt || '';
    if (!S.runs.has(S.sel)) S.sel = S.order[0] || null;
    renderChips(); renderAll();
  } else if (m.type === 'run') {
    if (!S.runs.has(m.run.id)) S.order.unshift(m.run.id);
    S.runs.set(m.run.id, m.run);
    noteChanges(m.run);
    renderRuns();
    if (S.sel === m.run.id) { renderRun(); renderFindings(); }
    if (S.drawer?.id === m.run.id) renderDrawerHead();
  } else if (m.type === 'removed') {
    S.runs.delete(m.id); S.order = S.order.filter((x) => x !== m.id);
    if (S.sel === m.id) S.sel = S.order[0] || null;
    if (S.drawer?.id === m.id) $('#drawer').close();
    renderAll();
  } else if (m.type === 'dispatcher') {
    if (S.dispatcher !== m.online) { S.dispatcher = m.online; renderDispatch(); }
  } else if (m.type === 'log') {
    const d = S.drawer;
    if (d && d.id === m.runId && d.area === m.area && d.stage === m.stage) {
      const l = $('#dLog'); const atEnd = l.scrollHeight - l.scrollTop - l.clientHeight < 40;
      addEv(m.ev); if (atEnd) l.scrollTop = l.scrollHeight;
    }
  }
}

// ---------- new check form ----------
function renderChips() {
  const all = [...S.areas, ...S.extra.map((t) => ({ slug: t, titel: t }))];
  render($('#areaChips'), all.map((a) => `<button type="button" class="chip" data-k="chip-${esc(a.slug)}" data-slug="${esc(a.slug)}" aria-pressed="${S.picked.has(a.slug)}">${esc(a.titel)}</button>`).join(''));
}
$('#areaChips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-slug]'); if (!b) return;
  const s = b.dataset.slug;
  S.picked.has(s) ? S.picked.delete(s) : S.picked.add(s);
  renderChips();
});
function addExtra() {
  const inp = $('#extraArea');
  const t = inp.value.replace(/\s+/g, ' ').trim().slice(0, 80); if (!t) return inp.focus();
  if (S.areas.some((a) => a.titel.toLowerCase() === t.toLowerCase() || a.slug === t.toLowerCase())) { toast(`„${t}“ ist schon in der Liste.`); return; }
  if (!S.extra.includes(t)) S.extra.push(t);
  S.picked.add(t); inp.value = ''; renderChips();
  announce(`Bereich „${t}“ hinzugefügt und ausgewählt.`);
}
$('#extraArea').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addExtra(); } });
$('#extraAdd').addEventListener('click', addExtra);
$('#newForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const bereiche = [...S.picked];
  if (!$('#ziel').value.trim()) { toast('Bitte einen Ordner angeben.'); return $('#ziel').focus(); }
  if (!bereiche.length) { toast('Bitte mindestens einen Bereich wählen.'); return $('#areaChips button')?.focus(); }
  const modus = document.querySelector('input[name=modus]:checked').value;
  $('#startBtn').disabled = true;
  const r = await cmd('start', { ziel: $('#ziel').value.trim(), bereiche, modus, neu: $('#neu').checked });
  $('#startBtn').disabled = false;
  if (r.ok) {
    S.sel = r.id; renderAll();
    toast(r.dispatcher ? 'Check gestartet.' : 'Check angelegt. Claude Code ist noch nicht verbunden – „Befehl kopieren“ und in Claude Code einfügen.');
  }
});
function renderDispatch() {
  const el = $('#dispatch');
  if (S.dispatcher) { el.className = 'dispatch'; el.textContent = 'Claude Code arbeitet Prüfungen ab'; return; }
  el.className = 'dispatch off';
  el.innerHTML = '<span>Claude Code nicht verbunden</span><button type="button" id="copyCmd">Befehl kopieren</button>';
  $('#copyCmd').onclick = async () => {
    const c = '/publish-check:pruefen oberfläche';
    try { await navigator.clipboard.writeText(c); toast('Kopiert – in Claude Code einfügen.'); } catch { prompt('In Claude Code einfügen:', c); }
  };
}

// ---------- runs ----------
function renderAll() { renderRuns(); renderRun(); renderFindings(); renderDispatch(); }
const base = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || p;
const fmtTime = (t) => new Date(t).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
function ampelSummary(r) {
  const n = { rot: 0, gelb: 0, gruen: 0 };
  for (const a of r.bereiche) if (a.ampel) n[a.ampel]++;
  const parts = Object.entries(n).filter(([, v]) => v).map(([k, v]) => `${v} ${AMPEL_DE[k]}`);
  return parts.length ? `Ampeln: ${parts.join(', ')}` : 'noch keine Ergebnisse';
}
function renderRuns() {
  render($('#runList'), S.order.length ? S.order.map((id) => {
    const r = S.runs.get(id);
    return `<li class="${S.sel === id ? 'sel' : ''}"><button type="button" data-k="run-${esc(id)}" data-id="${esc(id)}" ${S.sel === id ? 'aria-current="true"' : ''}><span class="t">${esc(base(r.ziel))}</span><span class="m">${r.modus === 'schnell' ? 'Schnell' : 'Gründlich'} · ${RUN_DE[r.status] || r.status} · ${fmtTime(r.gestartet)}</span><span class="dots" aria-hidden="true">${r.bereiche.map((a) => `<i class="${a.ampel || ''}"></i>`).join('')}</span><span class="sr-only">${ampelSummary(r)}</span></button></li>`;
  }).join('') : '<li class="empty">Noch keine Prüfläufe.</li>');
}
$('#runList').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) { S.sel = b.dataset.id; renderAll(); } });

function renderRun() {
  const r = S.runs.get(S.sel);
  if (!r) { render($('#run'), '<p class="muted">Wähle links einen Prüflauf oder starte oben einen neuen Check.</p>'); return; }
  const total = r.bereiche.length * 3;
  const done = r.bereiche.reduce((n, a) => n + STAGES.filter(([k]) => ['fertig', 'uebersprungen', 'fehler', 'abgebrochen'].includes(a.stufen[k].status)).length, 0);
  const b = r.bericht;
  render($('#run'), `
    <div class="run-head">
      <div><h2>${esc(r.ziel)}</h2>
        <div><span class="badge ${esc(r.modus)}">${r.modus === 'schnell' ? 'Schnell-Check' : 'Gründlich'}</span><span class="badge ${esc(r.status)}">${RUN_DE[r.status] || esc(r.status)}</span>
        <span class="muted">${fmtTime(r.gestartet)} · ${r.dateien} Dateien · ${r.npmPakete} npm-Pakete</span></div>
        ${r.hinweis ? `<div class="muted">${esc(r.hinweis)}</div>` : ''}</div>
      <div class="acts">
        ${b?.html ? `<a class="button primary" data-k="report" href="${withToken(`/files/${encodeURIComponent(r.id)}/bericht.html`)}" target="_blank" rel="noopener noreferrer">Mängelliste öffnen<span class="sr-only"> (neuer Tab)</span></a>` : ''}
        ${r.status === 'laeuft' ? '<button type="button" class="danger" data-k="stop" data-x="stop">Stoppen</button>' : '<button type="button" class="ghost" data-k="remove" data-x="remove">Aus Liste entfernen</button>'}
      </div>
    </div>
    <div class="progress-row"><progress max="${total}" value="${done}" aria-label="Fortschritt"></progress><span class="muted">${done} von ${total} Schritten</span></div>
    <table class="matrix"><caption class="sr-only">Stufen je Bereich. Ein Klick auf eine Stufe öffnet ihren Verlauf.</caption>
    <thead><tr><th scope="col">Bereich</th>${STAGES.map(([, t]) => `<th scope="col">${t}</th>`).join('')}<th scope="col">Ergebnis</th></tr></thead><tbody>
    ${r.bereiche.map((a) => `<tr>
      <th scope="row" class="area"><span class="lamp ${a.ampel || ''}" aria-hidden="true"></span> ${esc(a.titel)}${a.checkliste ? `<div class="muted">${a.checkliste.geprueft} von ${a.checkliste.punkte} Punkten</div>` : ''}</th>
      ${STAGES.map(([k, t]) => { const st = a.stufen[k]; return `<td><button type="button" class="stage ${esc(st.status)}" data-k="st-${esc(a.slug)}-${k}" data-area="${esc(a.slug)}" data-stage="${k}"><span class="sr-only">${esc(a.titel)}, ${t}: </span><span class="s">${ST_DE[st.status] || esc(st.status)}${st.versuche > 1 ? ` · Versuch ${st.versuche}` : ''}</span><span class="a">${esc(st.aktivitaet || st.hinweis || (st.model ? `${st.model} · ${st.effort}` : ''))}</span></button></td>`; }).join('')}
      <td class="cnt">${a.ampel ? `<span class="ampel ${a.ampel}">Ampel ${AMPEL_DE[a.ampel]}</span><br>` : ''}${a.zaehler ? `${a.zaehler.erfuellt} erfüllt<br>${a.maengel.filter((m) => m.urteil !== 'widerlegt').length} Mängel/offen` : ''}</td>
    </tr>`).join('')}
    </tbody></table>
    ${b && !b.fehler ? `<div class="summary"><b>${b.maengel} Mängel</b> – ${b.kritisch} kritisch, ${b.hoch} hoch, ${b.mittel} mittel, ${b.niedrig} niedrig · davon ${b.bestaetigt ?? '?'} durch Gegenprüfung bestätigt · ${b.offen} offen · ${b.widerlegt} Fehlalarme aussortiert${b.nichtGeprueft?.length ? `<br>Nicht geprüft: ${esc(b.nichtGeprueft.join(', '))}` : ''}<br><span class="muted">${esc(b.maengelliste)}</span></div>` : ''}
    ${b?.fehler ? `<div class="summary" role="alert">Bericht konnte nicht erstellt werden: ${esc(b.fehler)}</div>` : ''}`);
}
$('#run').addEventListener('click', async (e) => {
  const r = S.runs.get(S.sel); if (!r) return;
  const st = e.target.closest('[data-stage]');
  if (st) return openDrawer(r.id, st.dataset.area, st.dataset.stage, st);
  const x = e.target.closest('[data-x]')?.dataset.x;
  if (x === 'remove' && !confirm('Lauf aus der Liste entfernen? Die Ergebnisdateien im Zielordner bleiben erhalten.')) return;
  if (x === 'stop' && !confirm('Lauf stoppen? Laufende Subagenten werden bei ihrem nächsten Schritt abgebrochen; bisherige Ergebnisse bleiben erhalten.')) return;
  if (x) cmd(x, { id: r.id });
});

// ---------- findings ----------
function renderSevFilter() {
  render($('#sevFilter'), SEV.map((s) => `<button type="button" data-k="sev-${s}" data-sev="${s}" aria-pressed="${S.sev.has(s)}">${s}</button>`).join(''));
}
$('#sevFilter').addEventListener('click', (e) => { const b = e.target.closest('[data-sev]'); if (!b) return; const s = b.dataset.sev; S.sev.has(s) ? S.sev.delete(s) : S.sev.add(s); renderSevFilter(); renderFindings(); });
function renderFindings() {
  const r = S.runs.get(S.sel);
  const all = r ? r.bereiche.flatMap((a) => a.maengel.map((m) => ({ ...m, bereich: a.titel, bslug: a.slug }))) : [];
  const rank = (m) => (m.urteil === 'widerlegt' ? 10 : 0) + (SEV.indexOf(m.schwere) < 0 ? 5 : SEV.indexOf(m.schwere));
  const list = all.filter((m) => S.sev.has(m.schwere) || !SEV.includes(m.schwere)).sort((a, b) => rank(a) - rank(b));
  render($('#findingList'), list.length ? list.map((m) => `
    <article class="f ${esc(m.schwere)} ${esc(m.urteil)}" aria-label="${esc(m.id)}, ${esc(m.schwere)}, ${esc(VERDICT_DE[m.urteil] || m.urteil)}">
      <div class="h"><span><b>${esc(m.id)}</b> · ${esc(m.bereich)} · <span class="sev">${esc(m.schwere)}</span>${m.status === 'unklar' ? ' · unklar' : ''}</span><span class="verdict ${esc(m.urteil)}">${esc(VERDICT_DE[m.urteil] || m.urteil)}</span></div>
      ${m.kriterium ? `<div class="k">${esc(m.kriterium)}</div>` : ''}
      <p>${esc(m.befund)}</p>
      <details data-k="f-${esc(m.bslug)}-${esc(m.id)}"><summary>Empfehlung &amp; Belege</summary>
        ${m.empfehlung ? `<p><b>Empfehlung:</b> ${esc(m.empfehlung)}</p>` : ''}
        ${(m.belege || []).map((b) => `<p><code>${esc(b.datei)}${b.zeile ? ':' + esc(b.zeile) : ''}</code> ${esc(b.auszug || '')}</p>`).join('')}
        ${m.begruendung ? `<p><b>Gegenprüfung:</b> ${esc(m.begruendung)}</p>` : ''}
      </details>
    </article>`).join('') : `<p class="empty">${r ? (r.status === 'laeuft' ? 'Mängel erscheinen hier, sobald ein Bereich geprüft ist.' : 'Keine Mängel in dieser Auswahl.') : 'Noch kein Lauf ausgewählt.'}</p>`);
}

// ---------- drawer (modal dialog with the live log of one stage) ----------
let opener = null;
async function openDrawer(id, area, stage, from) {
  S.drawer = { id, area, stage };
  opener = from || document.activeElement;
  const dlg = $('#drawer');
  if (!dlg.open) dlg.showModal();
  renderDrawerHead();
  $('#dClose').focus();
  $('#dLog').innerHTML = '<div class="ev status">lade …</div>';
  const r = await cmd('getLog', { id, area, stage });
  if (S.drawer?.id !== id || S.drawer.area !== area || S.drawer.stage !== stage) return;
  $('#dLog').innerHTML = '';
  (r.events || []).forEach(addEv);
  if (!(r.events || []).length) $('#dLog').innerHTML = '<div class="ev status">Noch keine Aktivität in diesem Schritt. Nach einem Neustart des Servers ist der Verlauf leer.</div>';
}
$('#drawer').addEventListener('close', () => {
  S.drawer = null;
  const k = opener?.dataset?.k;
  const target = (k && [...document.querySelectorAll('[data-k]')].find((x) => x.dataset.k === k)) || opener;
  target?.focus?.();
});
function renderDrawerHead() {
  const { id, area, stage } = S.drawer;
  const r = S.runs.get(id); const a = r?.bereiche.find((x) => x.slug === area); if (!a) return;
  const st = a.stufen[stage];
  $('#dSub').textContent = `${a.titel} · ${base(r.ziel)}`;
  $('#dTitle').textContent = `${STAGES.find(([k]) => k === stage)[1]} – ${ST_DE[st.status] || st.status}`;
  const busy = st.status === 'laeuft';
  render($('#dActions'), `${!busy ? `<button type="button" data-k="retry" data-r="${stage}">Ab hier neu starten</button>` : ''}${st.hinweis ? `<span class="muted">${esc(st.hinweis)}</span>` : ''}${(st.fehler || []).length ? `<span class="muted">Letzte Formatfehler: ${esc(st.fehler.slice(0, 3).join('; '))}</span>` : ''}`);
  $('#dSay').hidden = !busy;
}
$('#dActions').addEventListener('click', (e) => {
  const b = e.target.closest('[data-r]'); if (!b) return;
  if (!confirm('Diesen Schritt und alle folgenden neu starten? Ihre bisherigen Ergebnisse werden verworfen, und es fallen erneut Kosten an.')) return;
  cmd('retry', { id: S.drawer.id, area: S.drawer.area, stage: b.dataset.r }).then((r) => r.ok && toast('Neustart angefordert.'));
});
$('#dClose').onclick = () => $('#drawer').close();
$('#dSay').onsubmit = async (e) => {
  e.preventDefault();
  const t = $('#dSayText').value.trim(); if (!t) return;
  const r = await cmd('send', { id: S.drawer.id, area: S.drawer.area, text: t });
  if (r.ok) { $('#dSayText').value = ''; toast('Hinweis wird nach dem nächsten Tool-Aufruf zugestellt.'); }
};
function addEv(ev) {
  const log = $('#dLog');
  if (ev.kind === 'tool_result') {
    const t = log.querySelector(`[data-tool="${CSS.escape(ev.id || '')}"]`);
    if (t) { const s = document.createElement('div'); s.className = 'res'; s.textContent = ev.text || '(leer)'; t.append(s); }
    return;
  }
  let el;
  if (ev.kind === 'prompt' || ev.kind === 'tool') {
    el = document.createElement('details');
    const sum = document.createElement('summary');
    const body = document.createElement('div');
    body.className = 'body';
    if (ev.kind === 'prompt') { sum.textContent = 'Auftrag an den Subagenten'; body.textContent = ev.text; }
    else { sum.textContent = ev.label; body.textContent = ev.input || ''; }
    el.append(sum, body);
    if (ev.kind === 'tool') { const w = document.createElement('div'); w.dataset.tool = ev.id || ''; w.className = 'ev tool'; w.append(el); el = w; }
  } else {
    el = document.createElement('div');
    el.textContent = ev.kind === 'result' ? `Ergebnis: ${ST_DE[ev.status] || ev.status}${ev.text && ev.text !== ev.status ? ' – ' + ev.text : ''}` : ev.text;
  }
  el.classList.add('ev', ev.kind);
  log.append(el);
}

let tt;
function toast(t) {
  const el = $('#toast');
  el.textContent = t; el.classList.add('show');
  clearTimeout(tt); tt = setTimeout(() => { el.classList.remove('show'); el.textContent = ''; }, 8000);
}
renderSevFilter();
if (!TOKEN) $('#auth').hidden = false;
connect();

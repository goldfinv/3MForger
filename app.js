/* HueForge 3MF Workbench — interface (v1.1). All conversion logic lives in engine.js. */
(() => {
'use strict';
const HF = window.HFEngine;
if (!HF || !self.HF_TEMPLATE_B64) { document.body.innerHTML = '<p style="padding:24px;font:16px system-ui">engine.js or template-data.js did not load. Keep all Workbench files together in one folder and open index.html from there.</p>'; return; }
const $ = id => document.getElementById(id);
const esc = HF.xmlEscape;
const STORE_KEY = 'hfWorkbench.v10';
const INSPECT_KEY = 'hfWorkbench.inspect';

const state = {
  files: { stl: [], txt: [] }, forced: [], projects: [], activeId: null, tpl: null, tplPromise: null,
  view: 'flat', yaw: -0.5, pitch: 0.95, zoom: 1, drag: null,
  logs: [], showAllMappings: false, busy: false, queue: Promise.resolve()
};

/* ------------------------------------------------------------ settings */
const PS_FIELDS = ['wallLoops', 'infillDensity', 'topShellLayers', 'bottomShellLayers', 'solidPattern', 'topSurfacePattern', 'bottomSurfacePattern', 'wallGenerator', 'verticalShell', 'outerSpeed', 'topSpeed', 'firstSpeed'];
const DEFAULTS = { recalcPurge: true, flushMult: '', psMode: 'keep', suffix: '_HueForge', printerProfile: 'none', bedW: 256, bedD: 256, ps: { ...HF.DEFAULT_PRINT_SETTINGS } };
let settings = loadSettings();
function loadSettings() {
  let out = clone(DEFAULTS);
  try { const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); if (s) out = { ...DEFAULTS, ...s, ps: { ...DEFAULTS.ps, ...(s.ps || {}) } }; } catch (e) { /* storage unavailable */ }
  try { out.inspect = localStorage.getItem(INSPECT_KEY) === '1'; } catch (e) { out.inspect = false; }
  return out;
}
function clone(o) { return JSON.parse(JSON.stringify(o)); }
const neutral = () => settings.printerProfile !== 'p2s';
function settingsToForm() {
  $('useP2S').checked = !neutral();
  $('bedW').value = settings.bedW; $('bedD').value = settings.bedD;
  $('bedFields').classList.toggle('off', !neutral()); $('bedNote').classList.toggle('faint', !neutral());
  $('recalcPurge').checked = !!settings.recalcPurge;
  $('flushMult').value = settings.flushMult !== '' ? settings.flushMult : (state.tpl ? state.tpl.flushMultiplier : '');
  $('psKeep').checked = settings.psMode !== 'apply'; $('psApply').checked = settings.psMode === 'apply';
  $('psFields').classList.toggle('off', settings.psMode !== 'apply');
  for (const k of PS_FIELDS) $(k).value = settings.ps[k];
  $('suffix').value = settings.suffix;
}
function formToSettings() {
  settings.printerProfile = $('useP2S').checked ? 'p2s' : 'none';
  settings.bedW = HF.num($('bedW').value, 256); settings.bedD = HF.num($('bedD').value, 256);
  $('bedFields').classList.toggle('off', !neutral()); $('bedNote').classList.toggle('faint', !neutral());
  settings.recalcPurge = $('recalcPurge').checked;
  const fm = $('flushMult').value.trim();
  settings.flushMult = state.tpl && fm !== '' && Math.abs(Number(fm) - state.tpl.flushMultiplier) < 1e-9 ? '' : fm;
  settings.psMode = $('psApply').checked ? 'apply' : 'keep';
  for (const k of PS_FIELDS) settings.ps[k] = $(k).value;
  settings.suffix = $('suffix').value;
  $('psFields').classList.toggle('off', settings.psMode !== 'apply');
  for (const p of state.projects) if (p.mesh) p.issues = HF.validateProject(p, vctx());
  renderAll();
}

/* ------------------------------------------------------------ logging */
function log(level, msg) {
  const line = `${new Date().toLocaleTimeString()}  ${level.padEnd(5)} ${msg}`;
  state.logs.push(line); if (state.logs.length > 600) state.logs.shift();
  const el = $('log'); el.textContent = state.logs.join('\n'); el.scrollTop = el.scrollHeight;
}
let toastTimer;
function toast(msg) {
  let t = document.querySelector('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.className = 'toast'; t.textContent = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), 3600);
}
function progress(frac) { $('progress').style.width = frac === null ? '0' : Math.round(frac * 100) + '%'; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ------------------------------------------------------------ template */
function ensureTemplate() {
  if (!state.tplPromise) {
    state.tplPromise = HF.loadTemplate(HF.base64ToBytes(self.HF_TEMPLATE_B64)).then(t => {
      state.tpl = t;
      $('tplInfo').innerHTML = `<dt>Process</dt><dd>${esc(t.process)}</dd><dt>Filament</dt><dd>${esc((t.settings.filament_settings_id || [])[0] || 'PLA')}</dd><dt>Saved with</dt><dd>Bambu Studio ${esc(t.version)}</dd>`;
      $('flushNote').textContent = `Template value ${t.flushMultiplier}. Bambu Studio's default is 1.0; raise it if thin layers show colour bleed.`;
      if (settings.flushMult === '') $('flushMult').value = t.flushMultiplier;
      log('INFO', `Template ready: ${t.process}, ${t.slots} slots, minimum purge ${t.flushMinimum} mm³.`);
      for (const p of state.projects) if (p.mesh) p.issues = HF.validateProject(p, vctx());
      renderAll();
      return t;
    }).catch(e => { log('ERROR', e.message); state.tplPromise = null; throw e; });
  }
  return state.tplPromise;
}
const vctx = () => {
  if (!state.tpl) return {};
  if (neutral()) return { bed: HF.bedFromSize(settings.bedW, settings.bedD), minLayer: 0.08, neutral: true };
  return { bed: state.tpl.bed, minLayer: state.tpl.minLayer };
};

/* ------------------------------------------------------------ files & pairing */
const fileKey = f => `${f.name}|${f.size}|${f.lastModified}`;
const kindOf = f => { const ext = (f.name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase(); return ext === 'stl' ? 'stl' : ext === 'txt' ? 'txt' : null; };
const stem = s => s.replace(/\.[^.]+$/, '').replace(/[_\- .]?describe$/i, '').replace(/[_\- .]?hueforge$/i, '').toLowerCase().replace(/[_\- .]+/g, '');
function putInPool(f) {
  const bucket = state.files[kindOf(f)];
  const i = bucket.findIndex(x => x.name === f.name);
  if (i >= 0) { const old = bucket[i]; state.forced = state.forced.filter(x => x.stl !== fileKey(old) && x.txt !== fileKey(old)); bucket.splice(i, 1); }
  bucket.push(f);
}
/** Files dropped or picked together: paired by name (or 1 + 1). */
function addFiles(list) {
  const files = [...list].filter(f => { if (kindOf(f)) return true; toast(`${f.name} isn't an STL or .txt file`); return false; });
  if (!files.length) return;
  for (const f of files) putInPool(f);
  rebuildProjects(fileKey(files[0]));
  nudgeMissing();
}
/** A file chosen through slot 1 or 2: replaces that file of the current project and pairs with its partner. */
function setSlotFile(kind, file) {
  if (kindOf(file) !== kind) { toast(kind === 'stl' ? `${file.name} isn't an STL file` : `${file.name} isn't a .txt file`); return; }
  const p = active();
  const current = p ? (kind === 'stl' ? p.stlFile : p.descFile) : null;
  const partner = p ? (kind === 'stl' ? p.descFile : p.stlFile) : null;
  if (current) {
    const bucket = state.files[kind]; const i = bucket.indexOf(current); if (i >= 0) bucket.splice(i, 1);
    state.forced = state.forced.filter(x => x[kind] !== fileKey(current));
  }
  putInPool(file);
  if (partner) state.forced.push(kind === 'stl' ? { stl: fileKey(file), txt: fileKey(partner) } : { stl: fileKey(partner), txt: fileKey(file) });
  rebuildProjects(fileKey(file));
  nudgeMissing();
}
function nudgeMissing() {
  const p = active();
  if (!p || (p.stlFile && p.descFile)) {
    for (const id of ['slotStl', 'slotDesc']) $(id).classList.remove('pulse');
    const t = document.querySelector('.toast.nudge'); if (t) t.remove();
    return;
  }
  const el = p.stlFile ? $('slotDesc') : $('slotStl');
  el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse');
  toast(p.stlFile ? 'STL added. Now choose its describe.txt.' : 'describe.txt added. Now choose its STL.');
  document.querySelector('.toast')?.classList.add('nudge');
}
function rebuildProjects(focusKey) {
  const stl = [...state.files.stl], txt = [...state.files.txt], pairs = [];
  const usedS = new Set(), usedT = new Set();
  for (const f of state.forced) {
    const s = stl.find(x => fileKey(x) === f.stl), t = txt.find(x => fileKey(x) === f.txt);
    if (s && t && !usedS.has(s) && !usedT.has(t)) { pairs.push({ stl: s, desc: t }); usedS.add(s); usedT.add(t); }
  }
  const rs = stl.filter(s => !usedS.has(s)), rt = txt.filter(t => !usedT.has(t));
  if (rs.length === 1 && rt.length === 1) pairs.push({ stl: rs[0], desc: rt[0] });
  else {
    const used = new Set();
    for (const d of rt) {
      const i = rs.findIndex((s, k) => !used.has(k) && stem(s.name) === stem(d.name));
      if (i >= 0) { used.add(i); pairs.push({ stl: rs[i], desc: d }); } else pairs.push({ desc: d });
    }
    rs.forEach((s, k) => { if (!used.has(k)) pairs.push({ stl: s }); });
  }
  const old = new Map(state.projects.map(p => [p.key, p]));
  state.projects = pairs.map(pair => {
    const key = (pair.stl ? fileKey(pair.stl) : '-') + '#' + (pair.desc ? fileKey(pair.desc) : '-');
    if (old.has(key)) return old.get(key);
    const name = pair.stl ? pair.stl.name.replace(/\.stl$/i, '') : pair.desc.name.replace(/\.txt$/i, '').replace(/[_\- .]?describe$/i, '');
    return {
      key, id: Math.random().toString(36).slice(2), name, stlFile: pair.stl || null, descFile: pair.desc || null,
      stlName: pair.stl?.name || null, descName: pair.desc?.name || null, manual: {}, parsed: null, resolved: null, mesh: null, field: null,
      issues: [], layerIdx: null, status: pair.stl && pair.desc ? 'loading' : 'incomplete', error: null
    };
  });
  const focus = focusKey && state.projects.find(p => (p.stlFile && fileKey(p.stlFile) === focusKey) || (p.descFile && fileKey(p.descFile) === focusKey));
  if (focus) state.activeId = focus.id;
  else if (!state.projects.some(p => p.id === state.activeId)) state.activeId = (state.projects.find(p => p.status !== 'incomplete') || state.projects[0])?.id || null;
  renderAll();
  for (const p of [...state.projects].sort((a, b) => (b.id === state.activeId) - (a.id === state.activeId))) if (p.status === 'loading') enqueue(p);
}
function enqueue(p) { state.queue = state.queue.then(() => loadProject(p)).catch(e => log('ERROR', e.message)); }
async function loadProject(p) {
  if (p.status !== 'loading' || !state.projects.includes(p)) return;
  try {
    p.parsed = HF.parseDescription(await p.descFile.text());
    p.resolved = HF.resolveProject(p.parsed, p.manual);
    log('INFO', `${p.descName}: ${p.parsed.filaments.length} filaments, ${p.parsed.swaps.length} swaps, ${p.parsed.layer} mm layers on a ${p.parsed.first} mm first layer.`);
    renderAll();
    await sleep(16);
    const t0 = performance.now();
    p.mesh = HF.parseSTL(await p.stlFile.arrayBuffer());
    log('INFO', `${p.stlName}: ${p.mesh.triangleCount.toLocaleString()} triangles, ${p.mesh.size.map(v => v.toFixed(2)).join(' × ')} mm, read in ${Math.round(performance.now() - t0)} ms.`);
    p.field = HF.heightField(p.mesh, 640);
    p.issues = HF.validateProject(p, vctx());
    p.status = 'ready';
  } catch (e) {
    p.status = 'error';
    p.error = e.parseErrors ? `${p.descName} doesn't look like a HueForge describe file. ${e.message}` : e.message;
    log('ERROR', `${p.name}: ${e.message}`);
  }
  renderAll();
}
const active = () => state.projects.find(p => p.id === state.activeId) || null;
function refreshProject(p) {
  p.resolved = HF.resolveProject(p.parsed, p.manual);
  if (p.mesh) p.issues = HF.validateProject(p, vctx());
  p.imgKey = null;
}
const viewMode = () => settings.inspect ? state.view : 'flat';
const changedColours = p => p?.parsed ? p.parsed.filaments.filter(f => f.color !== f.originalColor) : [];
function resetColours(p) {
  const n = changedColours(p).length;
  if (!n) return;
  for (const f of p.parsed.filaments) f.color = f.originalColor;
  p.issues = p.mesh ? HF.validateProject(p, vctx()) : p.issues; p.imgKey = null;
  renderAll();
  log('INFO', `${p.name}: ${n} filament colour${n > 1 ? 's' : ''} reset to the describe file.`);
  toast(`Colours reset to the describe file`);
}

/* ------------------------------------------------------------ geometry helpers */
function layerInfo(p) {
  const top = p.mesh ? p.mesh.size[2] : Math.max(p.parsed.actualThickness || 0, ...p.parsed.swaps.map(s => s.z), p.parsed.first);
  const count = Math.max(1, Math.round((top - p.parsed.first) / p.parsed.layer) + 1);
  return { top, count, topOf: k => k <= 1 ? p.parsed.first : p.parsed.first + (k - 1) * p.parsed.layer };
}
function layerBands(p, count) {
  const out = []; let fil = p.resolved.start?.id, from = 1;
  for (const s of p.resolved.swaps) { out.push({ filId: fil, a: from, b: Math.min(count, s.layer - 1) }); if (s.toId) fil = s.toId; from = s.layer; }
  out.push({ filId: fil, a: from, b: count });
  return out;
}
function filamentAtLayer(p, k) {
  let fil = p.resolved.start;
  for (const s of p.resolved.swaps) if (s.layer <= k && s.toId) fil = p.resolved.byId(s.toId);
  return fil;
}
const currentLayer = p => { const { count } = layerInfo(p); return p.layerIdx === null || !settings.inspect ? count : Math.min(count, Math.max(1, p.layerIdx)); };
const cutZFor = p => p.layerIdx === null || !settings.inspect ? Infinity : layerInfo(p).topOf(currentLayer(p)) + 1e-6;

/* ------------------------------------------------------------ rendering */
function renderAll() {
  const p = active();
  const complete = !!(p && p.stlFile && p.descFile);
  renderPicker(p);
  $('work').classList.toggle('hidden', !complete);
  $('work').classList.toggle('inspect', !!settings.inspect);
  $('inspect').checked = !!settings.inspect;
  $('dock').classList.toggle('hidden', !state.projects.some(x => x.stlFile && x.descFile));
  if (complete) renderProject();
  renderDock();
}
function projectTone(p) {
  if (p.status === 'incomplete') return '';
  if (p.status === 'loading') return 'busy';
  if (p.status === 'error') return 'bad';
  return p.issues.some(i => i.level === 'warning' || i.level === 'error') ? 'warn' : 'ok';
}
function renderPicker(p) {
  const stl = p?.stlFile || null, txt = p?.descFile || null;
  const set = (slot, label, act, file, emptyLabel, emptyAct, need) => {
    $(slot).classList.toggle('done', !!file); $(slot).classList.toggle('need', need);
    $(slot).querySelector('.badge').textContent = file ? '✓' : (slot === 'slotStl' ? '1' : '2');
    $(label).textContent = file ? file.name : emptyLabel;
    $(act).textContent = file ? 'Change' : emptyAct;
    $(slot).setAttribute('aria-label', file ? `${slot === 'slotStl' ? 'STL model' : 'describe.txt'}: ${file.name}. Change` : emptyAct);
  };
  set('slotStl', 'stlLabel', 'stlAct', stl, 'The .stl file HueForge exported', 'Choose STL', !stl && !!txt);
  set('slotDesc', 'descLabel', 'descAct', txt, 'The description HueForge saved with it', 'Choose describe.txt', !txt && !!stl);
  $('picker').classList.toggle('compact', !!(stl && txt));
  const msg = $('pickerMsg');
  msg.classList.toggle('warn', !!(stl || txt) && !(stl && txt));
  msg.textContent = stl && txt ? '' : stl ? `Now choose the describe.txt saved with ${stl.name}.` : txt ? `Now choose the STL that goes with ${txt.name}.` : 'You can also drop both files onto this page. Nothing is uploaded.';
  renderChips();
}
function renderChips() {
  const foot = $('pickerFoot');
  if (state.projects.length < 2) { foot.innerHTML = state.projects.length ? '<div class="spacer"></div><button class="linkish" id="clearFiles">Start over</button>' : ''; }
  else {
    foot.innerHTML = '<div class="row">' + state.projects.map(p => {
      const label = p.stlName || p.descName, tone = projectTone(p);
      const tip = p.status === 'incomplete' ? (p.stlFile ? 'Needs its describe.txt' : 'Needs its STL') : (p.error || label);
      return `<button class="chip${p.status === 'incomplete' ? ' inc' : ''}" data-id="${p.id}" aria-pressed="${p.id === state.activeId}" title="${esc(tip)}"><span class="dot ${tone}"></span><span class="n">${esc(label)}</span></button>`;
    }).join('') + '</div><div class="spacer"></div><button class="linkish" id="clearFiles">Start over</button>';
    for (const b of foot.querySelectorAll('.chip')) b.onclick = () => { state.activeId = b.dataset.id; renderAll(); };
  }
  const c = $('clearFiles'); if (c) c.onclick = clearAll;
}
function clearAll() { state.files = { stl: [], txt: [] }; state.forced = []; state.projects = []; state.activeId = null; renderAll(); log('INFO', 'Cleared all files.'); }

function renderProject() {
  const p = active();
  if (!p) return;
  $('projTitle').textContent = p.name;
  $('projDims').textContent = p.mesh ? `${p.mesh.size[0].toFixed(1)} × ${p.mesh.size[1].toFixed(1)} × ${p.mesh.size[2].toFixed(2)} mm` : '';
  renderStatus(p);
  renderSummary(p);
  if (!p.parsed) {
    $('plan').innerHTML = ''; $('fils').innerHTML = ''; $('mapBox').innerHTML = ''; $('planAside').textContent = '';
    $('stripBands').innerHTML = ''; $('stripTicks').innerHTML = ''; $('readLayer').textContent = 'Layer –'; $('readZ').textContent = ''; $('readFil').innerHTML = ''; $('scaleTop').textContent = '';
    stageMessage(p.status === 'loading' ? 'Reading files…' : p.error);
    drawStage();
    return;
  }
  renderPlan(p); renderFils(p); renderScrub(p);
  stageMessage(p.mesh ? null : p.status === 'loading' ? 'Reading the STL…' : (p.error || 'The STL could not be read.'));
  drawStage();
}
function stageMessage(msg) { $('stageMsg').classList.toggle('hidden', !msg); $('stageMsg').textContent = msg || ''; }

function renderStatus(p) {
  const el = $('status');
  if (p.status === 'loading' && !p.parsed) { el.innerHTML = '<span class="dot busy"></span><div>Reading files…</div>'; return; }
  if (p.status === 'error') { el.innerHTML = `<span class="dot bad"></span><div><b>Can't make a 3MF from these files</b><div class="muted" style="font-size:13px;margin-top:2px">${esc(p.error)}</div></div>`; return; }
  if (!p.mesh) { el.innerHTML = '<span class="dot busy"></span><div>Reading the STL…</div>'; return; }
  const warn = p.issues.filter(i => i.level === 'warning' || i.level === 'error'), info = p.issues.filter(i => i.level === 'info');
  const head = warn.length ? `Ready, ${warn.length} thing${warn.length > 1 ? 's' : ''} to check` : 'Ready to export';
  const more = info.length ? `<span class="more">${info.length} note${info.length > 1 ? 's' : ''}</span>` : '';
  const list = [...warn, ...info];
  el.innerHTML = `<span class="dot ${warn.length ? 'warn' : 'ok'}"></span>` + (list.length
    ? `<details ${warn.length ? 'open' : ''}><summary>${head}${more}</summary><ul class="issues">${list.map(i => `<li class="${i.level}">${esc(i.text)}</li>`).join('')}</ul></details>`
    : `<div><b>${head}</b></div>`);
}
function renderSummary(p) {
  if (!p.parsed) { $('factLayers').textContent = '–'; $('factFils').textContent = '–'; $('factSwaps').textContent = '–'; $('miniStrip').innerHTML = ''; $('colourNote').innerHTML = ''; $('attention').innerHTML = ''; $('nextSteps').innerHTML = ''; return; }
  $('factLayers').textContent = `${HF.fmt(p.parsed.layer, 3)} mm, first ${HF.fmt(p.parsed.first, 3)}`;
  $('factFils').textContent = String(p.parsed.filaments.length);
  $('factSwaps').textContent = String(p.resolved.swaps.length);
  const { count } = layerInfo(p);
  $('miniStrip').innerHTML = layerBands(p, count).filter(b => b.b >= b.a).map(b => `<i style="width:${(b.b - b.a + 1) / count * 100}%;background:${p.resolved.byId(b.filId)?.color || '#888'}"></i>`).join('');
  const changed = changedColours(p);
  $('colourNote').innerHTML = changed.length && !settings.inspect
    ? `<p class="colnote"><span>${changed.length} colour${changed.length > 1 ? 's' : ''} changed from the describe file</span><span class="sws">${changed.map(f => `<span class="sw" style="background:${f.color}" title="Slot ${f.id}: ${esc(f.name)}, was ${f.originalColor}"></span>`).join('')}</span><button class="btn small" id="resetColoursSum">Reset colours</button></p>` : '';
  if ($('resetColoursSum')) $('resetColoursSum').onclick = () => resetColours(p);
  // Things that need a decision are shown here even when "Inspect" is off.
  const flagged = p.resolved.resolutions.filter(r => r.status === 'ambiguous' || r.status === 'unmatched');
  const guessed = p.parsed.filaments.filter(f => f.colorGuessed && f.color === f.originalColor);
  $('nextSteps').innerHTML = settings.inspect ? '' : `<p class="next-title">After exporting</p><ol class="next">
    <li><span>Open the 3MF in <b>Bambu Studio</b> or <b>OrcaSlicer</b>.</span></li>
    ${neutral() ? '<li><span>Pick <b>your printer</b> in the printer list (it opens on a placeholder called "Select your printer"). The settings and filament changes stay.</span></li>' : '<li><span>It opens on the <b>Bambu Lab P2S 0.4 nozzle</b> profile.</span></li>'}
    <li><span>Map the ${p.parsed.filaments.length} filament slots to your AMS or loaded spools, slice, and check the filament changes in the preview.</span></li></ol>`;
  if (settings.inspect || (!flagged.length && !guessed.length)) { $('attention').innerHTML = ''; return; }
  let html = '<div class="attn">';
  if (flagged.length) html += `<p>${flagged.length === 1 ? 'This name matches' : 'These names match'} more than one filament, or none. Pick the right slot:</p><div class="map" style="border:0;padding:0;margin:0 0 6px">` +
    flagged.map(r => `<label><span title="${esc(r.label)}">${esc(r.label)}</span><select data-key="${esc(r.key)}">${p.parsed.filaments.map(f => `<option value="${f.id}" ${f.id === r.selectedId ? 'selected' : ''}>${f.id}  ${esc(f.name)}</option>`).join('')}</select></label>`).join('') + '</div>';
  if (guessed.length) html += `<p>${guessed.length === p.parsed.filaments.length ? 'The describe file has no colour codes, so these colours are guesses.' : 'These colours are guesses.'} Click a square to set the real colour:</p><ul class="fils">` +
    guessed.map(f => `<li><span class="slot">${f.id}</span><input type="color" value="${f.color.toLowerCase()}" data-fid="${f.id}" aria-label="Colour of ${esc(f.name)}"><span class="nm">${esc(f.name)}</span><span></span></li>`).join('') + '</ul>';
  $('attention').innerHTML = html + '</div>';
  for (const sel of $('attention').querySelectorAll('select')) sel.onchange = () => { p.manual[sel.dataset.key] = +sel.value; refreshProject(p); renderAll(); };
  for (const inp of $('attention').querySelectorAll('input[type=color]')) inp.onchange = () => {
    const f = p.parsed.filaments.find(x => x.id === +inp.dataset.fid); f.color = inp.value.toUpperCase();
    p.issues = HF.validateProject(p, vctx()); p.imgKey = null; renderAll();
  };
}

function renderPlan(p) {
  const { count } = layerInfo(p);
  const k = currentLayer(p);
  const rows = [{ layer: 1, z: p.parsed.first, fil: p.resolved.start, label: 'Start', redundant: false }]
    .concat(p.resolved.swaps.map(s => ({ layer: s.layer, z: s.z, fil: p.resolved.byId(s.toId), label: `Layer ${s.layer}`, redundant: s.redundant, seq: s.sequence })));
  let on = 0; rows.forEach((r, i) => { if (r.layer <= k) on = i; });
  $('planAside').textContent = `${p.resolved.swaps.length} change${p.resolved.swaps.length === 1 ? '' : 's'}, ${count} layers`;
  $('plan').innerHTML = rows.map((r, i) => `<li data-layer="${r.layer}" class="${i === on ? 'on' : ''}" tabindex="0" title="Preview up to layer ${r.layer}">
    <span class="l">${r.label}</span><span class="z">${HF.fmt(r.z, 2)} mm</span><span class="sw" style="background:${r.fil?.color || '#888'}"></span>
    <span class="nm">${esc(r.fil?.name || 'Unresolved')}${r.redundant ? '<small title="This filament is already loaded; the change is kept as written">no change</small>' : ''}</span><span class="slot">slot ${r.fil?.id ?? '–'}</span></li>`).join('');
  for (const li of $('plan').querySelectorAll('li')) {
    const go = () => { p.layerIdx = +li.dataset.layer; renderProject(); };
    li.onclick = go; li.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
  }
}

function renderFilsAside(p) {
  const n = changedColours(p).length;
  $('filsAside').innerHTML = n ? `<button class="btn small" id="resetColoursInsp" title="Put every slot back to the colour in the describe file">Reset ${n} colour${n > 1 ? 's' : ''}</button>` : 'click a colour to correct it';
  if (n) $('resetColoursInsp').onclick = () => resetColours(p);
}
function renderFils(p) {
  const usedBy = new Map();
  for (const r of p.resolved.resolutions) { if (!usedBy.has(r.selectedId)) usedBy.set(r.selectedId, []); usedBy.get(r.selectedId).push(r.label); }
  $('fils').innerHTML = p.parsed.filaments.map(f => `<li><span class="slot">${f.id}</span>
    <input type="color" value="${f.color.toLowerCase()}" data-fid="${f.id}" aria-label="Colour of ${esc(f.name)}">
    <span class="nm" title="${esc(f.name)}">${esc(f.name)}<span class="flag guess"${f.colorGuessed && f.color === f.originalColor ? '' : ' hidden'}>colour guessed</span><span class="flag chg" style="color:var(--muted)" title="From the describe file: ${f.originalColor}"${f.color !== f.originalColor ? '' : ' hidden'}>changed</span>${!usedBy.has(f.id) ? '<span class="flag" style="color:var(--faint)">not used</span>' : ''}</span>
    <span class="td num">TD ${f.td}</span></li>`).join('');
  for (const inp of $('fils').querySelectorAll('input[type=color]')) inp.oninput = () => {
    const f = p.parsed.filaments.find(x => x.id === +inp.dataset.fid); f.color = inp.value.toUpperCase();
    const li = inp.closest('li');
    li.querySelector('.chg').hidden = f.color === f.originalColor;
    li.querySelector('.guess').hidden = !(f.colorGuessed && f.color === f.originalColor);
    p.issues = p.mesh ? HF.validateProject(p, vctx()) : p.issues; p.imgKey = null;
    scheduleRender(() => { renderFilsAside(p); renderPlan(p); renderScrub(p); renderStatus(p); renderSummary(p); renderChips(); drawStage(); });
  };
  renderFilsAside(p);
  const flagged = p.resolved.resolutions.filter(r => r.status === 'ambiguous' || r.status === 'unmatched');
  const show = state.showAllMappings || flagged.length;
  const list = state.showAllMappings ? p.resolved.resolutions : flagged;
  $('mapBox').innerHTML = show ? `<div class="map"><p>${flagged.length ? 'These describe-file names match more than one filament, or none. Pick the right slot:' : 'Which slot each name in the describe file uses:'}</p>
    ${list.map(r => `<label><span title="${esc(r.label)}">${esc(r.label)}${r.status === 'unmatched' ? '<em>no match</em>' : r.status === 'ambiguous' ? '<em>' + r.candidates.length + ' matches</em>' : ''}</span>
      <select data-key="${esc(r.key)}">${p.parsed.filaments.map(f => `<option value="${f.id}" ${f.id === r.selectedId ? 'selected' : ''}>${f.id}  ${esc(f.name)}</option>`).join('')}</select></label>`).join('')}
    <button class="linkish" id="mapToggle">${state.showAllMappings ? 'Show only the ones to check' : 'Show all names'}</button></div>`
    : `<p style="margin:10px 0 0"><button class="linkish" id="mapToggle">Change which slot a name uses</button></p>`;
  for (const sel of $('mapBox').querySelectorAll('select')) sel.onchange = () => { p.manual[sel.dataset.key] = +sel.value; refreshProject(p); renderAll(); };
  $('mapToggle').onclick = () => { state.showAllMappings = !state.showAllMappings; renderFils(p); };
}

function renderScrub(p) {
  const { count, topOf } = layerInfo(p);
  const k = currentLayer(p);
  const bands = layerBands(p, count);
  $('stripBands').innerHTML = bands.filter(b => b.b >= b.a).map(b => `<i style="width:${(b.b - b.a + 1) / count * 100}%;background:${p.resolved.byId(b.filId)?.color || '#888'}" title="Layers ${b.a}–${b.b}: ${esc(p.resolved.byId(b.filId)?.name || '')}"></i>`).join('');
  $('stripTicks').innerHTML = bands.slice(1).map(b => `<b style="left:${(b.a - 1) / count * 100}%"></b>`).join('');
  $('stripShade').style.width = p.layerIdx === null ? '0' : `${(1 - k / count) * 100}%`;
  const r = $('layerRange'); r.max = String(count); r.value = String(k);
  r.setAttribute('aria-valuetext', `Layer ${k} of ${count}, ${HF.fmt(topOf(k), 2)} millimetres`);
  const fil = filamentAtLayer(p, k);
  $('readLayer').textContent = p.layerIdx === null ? `All ${count} layers` : `Layer ${k} of ${count}`;
  $('readZ').textContent = `${HF.fmt(topOf(k), 2)} mm`;
  $('readFil').innerHTML = fil ? `<span class="sw" style="background:${fil.color}"></span><span>${esc(fil.name)}</span>` : '';
  $('showAll').classList.toggle('hidden', p.layerIdx === null);
  $('scaleTop').textContent = `${HF.fmt(topOf(count), 2)} mm`;
}

let rafPending = null;
function scheduleRender(fn) { if (rafPending) cancelAnimationFrame(rafPending); rafPending = requestAnimationFrame(() => { rafPending = null; fn(); }); }

/* ------------------------------------------------------------ preview drawing */
function canvasSetup() {
  const c = $('canvas'), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = c.clientWidth || 800, H = c.clientHeight || 600;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  const ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  return { ctx, W, H };
}
function shadedImage(p, forThumb = false) {
  const flat = viewMode() === 'flat' && !forThumb;
  const cut = cutZFor(p), key = `${flat}|${cut}|${p.parsed.filaments.map(f => f.color).join()}|${p.resolved.swaps.map(s => s.toId).join()}`;
  if (p.imgKey === key && p.imgCanvas) return p.imgCanvas;
  const f = p.field, id = new ImageData(f.w, f.h);
  HF.shadeHeightField(f, HF.buildBands(p.parsed, p.resolved, p.mesh.size[2]), p.resolved.byId, cut, id.data, { flat });
  const oc = p.imgCanvas || document.createElement('canvas'); oc.width = f.w; oc.height = f.h; oc.getContext('2d').putImageData(id, 0, 0);
  p.imgCanvas = oc; p.imgKey = key; p.imgData = id;
  return oc;
}
function drawStage() {
  const p = active();
  const stage = $('stage');
  stage.classList.toggle('rot', viewMode() === '3d');
  $('stageHint').classList.toggle('hidden', viewMode() !== '3d' || !p?.mesh);
  const { ctx, W, H } = canvasSetup();
  if (!p || !p.mesh || !p.parsed) return;
  if (viewMode() === '3d') draw3D(p, ctx, W, H); else drawTop(p, ctx, W, H);
}
function drawTop(p, ctx, W, H) {
  const img = shadedImage(p), m = p.mesh, pad = 28;
  const s = Math.min((W - pad * 2) / m.size[0], (H - pad * 2) / m.size[1]);
  const dw = m.size[0] * s, dh = m.size[1] * s, x0 = (W - dw) / 2, y0 = (H - dh) / 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.045)'; ctx.lineWidth = 1; ctx.beginPath();
  const step = 10 * s; // 10 mm grid, like the build plate
  for (let x = x0 % step; x < W; x += step) { ctx.moveTo(Math.round(x) + .5, 0); ctx.lineTo(Math.round(x) + .5, H); }
  for (let y = y0 % step; y < H; y += step) { ctx.moveTo(0, Math.round(y) + .5); ctx.lineTo(W, Math.round(y) + .5); }
  ctx.stroke();
  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, x0, y0, dw, dh); ctx.restore();
}
function draw3D(p, ctx, W, H) {
  shadedImage(p, true);
  const f = p.field, data = p.imgData.data, m = p.mesh, cut = cutZFor(p), EX = 4;
  const G = 150, gs = Math.max(f.w, f.h) / G, gw = Math.max(2, Math.round(f.w / gs)), gh = Math.max(2, Math.round(f.h / gs));
  const cellZ = new Float32Array((gw + 1) * (gh + 1)), cellC = new Array(gw * gh);
  for (let j = 0; j <= gh; j++) for (let i = 0; i <= gw; i++) {
    const px = Math.min(f.w - 1, Math.round(i / gw * (f.w - 1))), py = Math.min(f.h - 1, Math.round(j / gh * (f.h - 1)));
    const z = f.z[py * f.w + px]; cellZ[j * (gw + 1) + i] = z < 0 ? -1 : Math.min(z, cut);
  }
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const px = Math.min(f.w - 1, Math.round((i + .5) / gw * (f.w - 1))), py = Math.min(f.h - 1, Math.round((j + .5) / gh * (f.h - 1))), o = (py * f.w + px) * 4;
    cellC[j * gw + i] = data[o + 3] ? [data[o], data[o + 1], data[o + 2]] : null;
  }
  const sx = m.size[0], sy = m.size[1], scale = Math.min(W, H) * 0.78 / Math.max(sx, sy) * state.zoom;
  const cy = Math.cos(state.yaw), sy_ = Math.sin(state.yaw), cp = Math.cos(state.pitch), sp = Math.sin(state.pitch);
  const proj = (x, y, z) => { const X = x - sx / 2, Y = sy / 2 - y, Z = z * EX; const xr = X * cy - Y * sy_, yr = X * sy_ + Y * cy; const up = yr * sp + Z * cp, depth = Z * sp - yr * cp; return [W / 2 + xr * scale, H / 2 - up * scale, depth]; };
  const faces = [];
  const P = (i, j) => { const z = cellZ[j * (gw + 1) + i]; return [i / gw * sx, j / gh * sy, Math.max(0, z)]; };
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const col = cellC[j * gw + i]; if (!col) continue;
    const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
    const nx = ((b[2] - a[2]) + (c[2] - d[2])) * EX / (2 * sx / gw), ny = ((d[2] - a[2]) + (c[2] - b[2])) * EX / (2 * sy / gh);
    const light = Math.max(0.55, Math.min(1.15, 0.95 - nx * 0.35 + ny * 0.25));
    const pts = [a, b, c, d].map(v => proj(...v));
    faces.push({ pts, depth: (pts[0][2] + pts[1][2] + pts[2][2] + pts[3][2]) / 4, fill: `rgb(${col[0] * light | 0},${col[1] * light | 0},${col[2] * light | 0})` });
  }
  const wall = (pts2, col, shade) => { const pts = pts2.map(v => proj(...v)); faces.push({ pts, depth: pts.reduce((s, q) => s + q[2], 0) / pts.length, fill: `rgb(${col[0] * shade | 0},${col[1] * shade | 0},${col[2] * shade | 0})` }); };
  for (let i = 0; i < gw; i++) for (const j of [0, gh]) { const c = cellC[Math.min(gh - 1, j) * gw + i]; if (!c) continue; const a = P(i, j), b = P(i + 1, j); wall([[a[0], a[1], 0], [b[0], b[1], 0], b, a], c, j ? 0.5 : 0.7); }
  for (let j = 0; j < gh; j++) for (const i of [0, gw]) { const c = cellC[j * gw + Math.min(gw - 1, i)]; if (!c) continue; const a = P(i, j), b = P(i, j + 1); wall([[a[0], a[1], 0], [b[0], b[1], 0], b, a], c, i ? 0.6 : 0.45); }
  faces.sort((u, v) => u.depth - v.depth);
  for (const fc of faces) { ctx.beginPath(); ctx.moveTo(fc.pts[0][0], fc.pts[0][1]); for (let q = 1; q < fc.pts.length; q++) ctx.lineTo(fc.pts[q][0], fc.pts[q][1]); ctx.closePath(); ctx.fillStyle = fc.fill; ctx.fill(); ctx.strokeStyle = fc.fill; ctx.lineWidth = 0.6; ctx.stroke(); }
  ctx.fillStyle = 'rgba(155,166,182,.8)'; ctx.font = '12px system-ui,sans-serif'; ctx.fillText('Height shown 4× for clarity', 14, 22);
}

/* ------------------------------------------------------------ export */
function outName(p, ext = '.3mf') { const base = (p.stlName || p.name).replace(/\.stl$/i, ''); return base + (settings.suffix || '') + ext; }
function renderDock() {
  const p = active();
  const ready = p && p.status === 'ready';
  $('download').disabled = !ready || state.busy;
  const readyCount = state.projects.filter(x => x.status === 'ready').length;
  $('downloadAll').hidden = readyCount < 2;
  $('downloadAll').disabled = state.busy;
  $('downloadAll').textContent = `Export all as ZIP (${readyCount})`;
  $('fileName').textContent = p && p.stlFile && p.descFile ? outName(p) : '–';
  if (!state.busy) $('dockNote').textContent = neutral()
    ? 'No printer profile. Open in Bambu Studio or OrcaSlicer and pick your printer; the settings and filament changes stay.'
    : 'Includes the Bambu Lab P2S 0.4 nozzle profile. Opens in Bambu Studio and OrcaSlicer ready to slice.';
}
async function thumbnail(p, size) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const ctx = c.getContext('2d'), saved = p.layerIdx; p.layerIdx = null;
  const img = shadedImage(p, true); p.layerIdx = saved;
  const m = p.mesh, pad = size * 0.06, s = Math.min((size - pad * 2) / m.size[0], (size - pad * 2) / m.size[1]);
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, (size - m.size[0] * s) / 2, (size - m.size[1] * s) / 2, m.size[0] * s, m.size[1] * s);
  p.imgKey = null;
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
async function buildOne(p, onProgress) {
  const thumb = await thumbnail(p, 512), small = await thumbnail(p, 256);
  const tpl = await ensureTemplate();
  const built = await HF.buildProject3MF(p, tpl, {
    target: 'project', printerProfile: neutral() ? 'none' : 'p2s', bed: { width: settings.bedW, depth: settings.bedD },
    thumbnail: thumb, thumbnailSmall: small, onProgress, log,
    recalcPurge: settings.recalcPurge, flushMultiplier: settings.flushMult === '' ? null : settings.flushMult,
    applyPrintSettings: settings.psMode === 'apply', printSettings: settings.ps
  });
  const verify = await HF.verifyPackage(built.blob, p, tpl, 'project');
  return { blob: built.blob, name: outName(p), notes: built.notes, report: HF.makeReport(p, { printer_profile: neutral() ? 'none' : tpl.printer, verification: verify, notes: built.notes, issues: p.issues, settings_written: built.manifest.settings_written, log: state.logs.slice(-80) }) };
}
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function runExport(all) {
  if (state.busy) return;
  const list = all ? state.projects.filter(p => p.status === 'ready') : [active()].filter(p => p && p.status === 'ready');
  if (!list.length) return;
  state.busy = true; renderDock(); progress(0.02);
  try {
    const results = [];
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      $('dockNote').textContent = `Building ${p.name}${list.length > 1 ? ` (${i + 1} of ${list.length})` : ''}…`;
      await sleep(20);
      const r = await buildOne(p, f => progress((i + f * 0.9) / list.length));
      p.lastReport = r.report; results.push(r);
      log('PASS', `${r.name}: ${(r.blob.size / 1e6).toFixed(1)} MB, checks passed (${r.report.verification.checks.join('; ')}).`);
      for (const n of r.notes || []) log('INFO', `${p.name}: ${n}`);
    }
    if (all && results.length > 1) {
      const zip = new HF.ZipWriter();
      for (const r of results) await zip.add(r.name, new Uint8Array(await r.blob.arrayBuffer()), false);
      await zip.add('HueForge_batch_report.json', JSON.stringify({ created: new Date().toISOString(), projects: results.map(r => r.report) }, null, 2));
      saveBlob(zip.finish('application/zip'), 'HueForge_projects.zip');
      toast(`Exported ${results.length} projects in one ZIP`);
    } else { saveBlob(results[0].blob, results[0].name); toast(neutral() ? `Exported ${results[0].name}. Pick your printer after opening it.` : `Exported ${results[0].name}`); }
    progress(1); setTimeout(() => progress(null), 900);
  } catch (e) {
    log('ERROR', e.message); toast('Export failed: ' + e.message); progress(null);
  } finally { state.busy = false; renderDock(); }
}

/* ------------------------------------------------------------ events */
$('fileInput').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
$('stlInput').onchange = e => { if (e.target.files[0]) setSlotFile('stl', e.target.files[0]); e.target.value = ''; };
$('descInput').onchange = e => { if (e.target.files[0]) setSlotFile('txt', e.target.files[0]); e.target.value = ''; };
$('slotStl').onclick = () => $('stlInput').click();
$('slotDesc').onclick = () => $('descInput').click();
for (const id of ['slotStl', 'slotDesc']) {
  const el = $(id), kind = el.dataset.kind;
  el.addEventListener('drop', e => {
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length === 1 && kindOf(files[0]) === kind) { e.preventDefault(); e.stopPropagation(); dragDepth = 0; document.body.classList.remove('dragging'); setSlotFile(kind, files[0]); }
  });
}
let dragDepth = 0;
window.addEventListener('dragenter', e => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging'); if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files); });

$('inspect').onchange = e => {
  settings.inspect = e.target.checked;
  try { localStorage.setItem(INSPECT_KEY, settings.inspect ? '1' : '0'); } catch (err) { /* ignore */ }
  const p = active(); if (p) p.imgKey = null;
  renderAll();
};
$('layerRange').oninput = e => { const p = active(); if (!p?.parsed) return; const v = Math.max(1, +e.target.value); p.layerIdx = v >= layerInfo(p).count ? null : v; scheduleRender(() => { renderScrub(p); renderPlan(p); drawStage(); }); };
$('showAll').onclick = () => { const p = active(); if (p) { p.layerIdx = null; renderProject(); } };
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => {
  state.view = b.dataset.view;
  for (const o of document.querySelectorAll('[data-view]')) o.setAttribute('aria-pressed', String(o === b));
  drawStage();
};
const cv = $('canvas');
cv.addEventListener('pointerdown', e => { if (viewMode() !== '3d') return; state.drag = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); });
cv.addEventListener('pointermove', e => { if (!state.drag) return; state.yaw += (e.clientX - state.drag.x) * 0.008; state.pitch = Math.max(0.05, Math.min(1.5, state.pitch + (e.clientY - state.drag.y) * 0.006)); state.drag = { x: e.clientX, y: e.clientY }; scheduleRender(drawStage); });
cv.addEventListener('pointerup', () => { state.drag = null; }); cv.addEventListener('pointercancel', () => { state.drag = null; });
cv.addEventListener('wheel', e => { if (viewMode() !== '3d') return; e.preventDefault(); state.zoom = Math.max(0.4, Math.min(4, state.zoom * (e.deltaY < 0 ? 1.1 : 0.9))); scheduleRender(drawStage); }, { passive: false });
window.addEventListener('resize', () => scheduleRender(drawStage));

$('download').onclick = () => runExport(false);
$('downloadAll').onclick = () => runExport(true);

$('openSettings').onclick = () => { settingsToForm(); $('settings').showModal(); };
$('closeSettings').onclick = () => $('settings').close();
$('settings').addEventListener('click', e => { if (e.target === $('settings')) $('settings').close(); });
$('settings').addEventListener('input', formToSettings);
$('settings').addEventListener('change', formToSettings);
$('saveDefaults').onclick = () => { formToSettings(); try { const { inspect, ...rest } = settings; localStorage.setItem(STORE_KEY, JSON.stringify(rest)); toast('Saved as your defaults'); } catch (e) { toast('This browser blocked saving settings'); } };
$('resetDefaults').onclick = () => { settings = { ...clone(DEFAULTS), inspect: settings.inspect }; settingsToForm(); renderAll(); try { localStorage.removeItem(STORE_KEY); } catch (e) { /* ignore */ } toast('Recommended settings restored'); };
$('runTests').onclick = async () => {
  $('testOut').innerHTML = '<li>Running…</li>';
  const res = await HF.selfTest(HF.base64ToBytes(self.HF_TEMPLATE_B64));
  const failed = res.filter(r => !r.pass).length;
  $('testOut').innerHTML = `<li><b>${failed ? failed + ' failed' : 'All ' + res.length + ' checks passed'}</b></li>` + res.map(r => `<li class="${r.pass ? '' : 'f'}">${r.pass ? 'Pass' : 'Fail'}: ${esc(r.name)}${!r.pass && r.detail ? ' (' + esc(r.detail) + ')' : ''}</li>`).join('');
  log(failed ? 'ERROR' : 'PASS', `Self-test: ${res.length - failed}/${res.length} passed.`);
};
$('downloadReport').onclick = () => {
  const p = active(); if (!p) { toast('Load a project first'); return; }
  const r = p.lastReport || HF.makeReport(p, { issues: p.issues, log: state.logs.slice(-80) });
  saveBlob(new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }), `${p.name}_report.json`);
};
$('copyLog').onclick = async () => { try { await navigator.clipboard.writeText(state.logs.join('\n')); toast('Log copied'); } catch (e) { toast('Clipboard is blocked here; select the log text instead'); } };

/* ------------------------------------------------------------ start */
settingsToForm();
renderAll();
log('INFO', `HueForge 3MF Workbench ${HF.VERSION} ready. Files are processed in this tab only.`);
ensureTemplate().catch(() => toast('The bundled template could not be read'));
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('./sw.js').catch(e => log('WARN', 'Offline cache unavailable: ' + e.message));
})();

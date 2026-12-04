/*
 * HueForge 3MF Workbench — conversion engine (v1.1)
 * Pure logic, no DOM access: parsing, filament matching, validation, STL inspection,
 * Bambu Studio / OrcaSlicer project building, plain 3MF building and package verification.
 * Loaded by index.html as a classic script (works from file://) and by Node for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HFEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const VERSION = '1.1';
const enc = new TextEncoder();
const dec = new TextDecoder();
const MAX_TRIANGLES = 5_000_000;
const EDGE_CHECK_LIMIT = 1_500_000;
const MAX_SLOTS_WARN = 16;

/* ---------------------------------------------------------------- helpers */
const xmlEscape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const num = (v, d = 0) => { if (v === null || v === undefined || String(v).trim() === '') return d; const n = Number(v); return Number.isFinite(n) ? n : d; };
const fmt = (v, dp = 4) => { const p = Math.pow(10, dp); const r = Math.round(Number(v) * p) / p; return Object.is(r, -0) ? '0' : String(r); };
const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const clone = o => JSON.parse(JSON.stringify(o));

function base64ToBytes(b64) {
  if (typeof atob === 'function') { const raw = atob(b64), out = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i); return out; }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/* ------------------------------------------------------- HueForge parsing */
const COLOUR_GUESSES = [
  ['jade white', '#FFFFFF'], ['ivory white', '#FFFFF0'], ['bone white', '#CBC6B8'], ['cool white', '#F5F7F9'], ['white', '#FFFFFF'],
  ['charcoal', '#36454F'], ['black', '#000000'], ['dark gray', '#545454'], ['dark grey', '#545454'], ['light gray', '#D1D3D5'], ['light grey', '#D1D3D5'],
  ['gray', '#8E9089'], ['grey', '#8E9089'], ['silver', '#A6A9AA'], ['ice blue', '#8BD5EE'], ['sky blue', '#73B2E5'], ['navy', '#0C2340'],
  ['cyan', '#0086D6'], ['blue', '#0A2989'], ['scarlet', '#DE4343'], ['crimson', '#990033'], ['red', '#C12E1F'], ['magenta', '#EC008C'],
  ['pink', '#F55A74'], ['purple', '#5E43B7'], ['violet', '#7F3F98'], ['lime', '#A6D608'], ['mint', '#A5DAB7'], ['olive', '#748C45'],
  ['green', '#00AE42'], ['lemon', '#F7E85A'], ['yellow', '#F4EE2A'], ['gold', '#E4BD68'], ['orange', '#FF6A13'], ['bronze', '#847D48'],
  ['brown', '#9D432C'], ['chocolate', '#4D3324'], ['beige', '#F7E6DE'], ['tan', '#D2B48C'], ['cream', '#F3E0B5'], ['skin', '#E8C4A2'],
  ['latte', '#D3B7A7'], ['terracotta', '#B15533'], ['teal', '#008080'], ['turquoise', '#00B1B7']
];
function guessColour(name) {
  const n = norm(name);
  for (const [k, hex] of COLOUR_GUESSES) if (n.includes(k)) return { color: hex, matched: k };
  return { color: '#808080', matched: null };
}

function parseDescription(text) {
  text = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const grab = re => { const m = text.match(re); return m ? Number(m[1]) : NaN; };
  const layer = grab(/layer height of\s*([\d.]+)\s*mm/i);
  const first = grab(/base layer of\s*([\d.]+)\s*mm/i);
  const sizeMatch = text.match(/model is\s*([\d.]+)\s*x\s*([\d.]+)\s*mm/i);
  const baseThickness = grab(/Base Thickness (?:of|is)\s*([\d.]+)\s*mm/i);
  const actualThickness = grab(/Actual Thickness is\s*([\d.]+)\s*mm/i);
  const maxThickness = grab(/Max allowed Thickness is\s*([\d.]+)\s*mm/i);
  const filaments = [];
  const filRe = /^[ \t]*(?:(#[0-9a-fA-F]{6})[ \t]*[-–:]?[ \t]+)?(.+?)[ \t]*[-–,]?[ \t]*Transmission Distance\s*:?\s*([\d.]+)/gim;
  let m;
  while ((m = filRe.exec(text))) {
    const name = m[2].replace(/^[-–:\s]+|[-–:,\s]+$/g, '').trim();
    if (!name) continue;
    let color = m[1] ? m[1].toUpperCase() : null, colorGuessed = false, guessKey = null;
    if (!color) { const g = guessColour(name); color = g.color; colorGuessed = true; guessKey = g.matched; }
    filaments.push({
      id: filaments.length + 1, color, originalColor: color, colorGuessed, guessKey, name,
      td: Number(m[3]),
      material: ((name.match(/\b(PLA\+?|PETG|TPU|ABS|ASA|PA|PC|HIPS|PVA)\b/i) || [])[1] || 'PLA').toUpperCase()
    });
  }
  const startMatch = text.match(/^[ \t]*Start with\s+(.+?)[ \t]*$/im);
  const start = startMatch ? startMatch[1].replace(/\.$/, '').trim() : null;
  const swaps = [];
  const swapRe = /At layer\s*#?\s*(\d+)\s*\(\s*([\d.]+)\s*mm\s*\)\s*swap to\s+(.+?)[ \t]*$/gim;
  while ((m = swapRe.exec(text))) {
    const label = m[3].replace(/\s+for the rest.*$/i, '').replace(/\.$/, '').trim();
    swaps.push({ sequence: swaps.length + 1, layer: Number(m[1]), z: Number(m[2]), label });
  }
  const errors = [];
  if (!(layer > 0)) errors.push('Layer height not found (expected "layer height of 0.08mm").');
  if (!(first > 0)) errors.push('First-layer height not found (expected "base layer of 0.16mm").');
  if (!filaments.length) errors.push('No filaments found (expected lines ending in "Transmission Distance: 3").');
  if (!start) errors.push('Starting filament not found (expected "Start with …").');
  for (const s of swaps) if (!(s.layer > 0) || !(s.z >= 0) || !s.label) errors.push(`Swap ${s.sequence} is incomplete.`);
  if (errors.length) { const e = new Error(errors.join(' ')); e.parseErrors = errors; throw e; }
  const project = (text.match(/^[ \t]*Project:\s*(.+?)\s*$/im) || [])[1] || null;
  return {
    project, layer, first,
    size: sizeMatch ? [Number(sizeMatch[1]), Number(sizeMatch[2])] : null,
    baseThickness: Number.isFinite(baseThickness) ? baseThickness : null,
    actualThickness: Number.isFinite(actualThickness) ? actualThickness : null,
    maxThickness: Number.isFinite(maxThickness) ? maxThickness : null,
    filaments, start, swaps
  };
}

/* ------------------------------------------------------ filament matching */
function candidatesFor(label, filaments) {
  const n = norm(label);
  const exact = filaments.filter(f => norm(f.name) === n);
  if (exact.length) return { kind: 'exact', list: exact };
  const suffix = filaments.filter(f => norm(f.name).endsWith(' ' + n));
  if (suffix.length) return { kind: 'suffix', list: suffix };
  const word = new RegExp('(^|\\s)' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s|$)');
  const contains = filaments.filter(f => word.test(norm(f.name)));
  return { kind: contains.length ? 'contains' : 'none', list: contains };
}

/**
 * Resolve every HueForge label (start + swap targets) to a filament slot.
 * Longer labels claim their filament first, so "Blue" is not confused with "Ice Blue"
 * when both appear. Remaining ambiguity picks the first listed filament and is reported.
 */
function resolveProject(parsed, manual = {}) {
  const fil = parsed.filaments;
  const seen = new Map();
  for (const l of [parsed.start, ...parsed.swaps.map(s => s.label)]) if (l && !seen.has(norm(l))) seen.set(norm(l), l);
  const labels = [...seen.values()];
  const info = new Map(labels.map(l => [norm(l), { label: l, key: norm(l), ...candidatesFor(l, fil) }]));
  const claimed = new Map();
  const order = [...info.values()].sort((a, b) => (a.kind === 'exact' ? 0 : 1) - (b.kind === 'exact' ? 0 : 1) || b.key.length - a.key.length);
  const resolutions = new Map();
  for (const r of order) {
    const ids = r.list.map(f => f.id);
    let status, selectedId, note = '';
    const manualId = manual[r.key];
    if (manualId && fil.some(f => f.id === manualId)) { status = 'manual'; selectedId = manualId; }
    else if (!ids.length) { status = 'unmatched'; selectedId = fil[0]?.id || null; note = 'No filament name matches; using the first listed filament.'; }
    else if (ids.length === 1) { status = 'matched'; selectedId = ids[0]; }
    else {
      const free = ids.filter(id => !claimed.has(id));
      if (free.length === 1) { status = 'matched'; selectedId = free[0]; note = `Matched by elimination (other candidates belong to ${ids.filter(id => claimed.has(id)).map(id => '"' + claimed.get(id) + '"').join(', ')}).`; }
      else { status = 'ambiguous'; selectedId = (free[0] || ids[0]); note = `Matches ${ids.length} filaments; using the first one listed.`; }
    }
    if (selectedId && status !== 'unmatched' && !claimed.has(selectedId)) claimed.set(selectedId, r.label);
    resolutions.set(r.key, { label: r.label, key: r.key, kind: r.kind, candidates: ids, selectedId, status, note });
  }
  const list = labels.map(l => resolutions.get(norm(l)));
  const byId = id => fil.find(f => f.id === id) || null;
  const startRes = resolutions.get(norm(parsed.start));
  const start = byId(startRes?.selectedId);
  let current = start;
  const swaps = parsed.swaps.map(s => {
    const target = byId(resolutions.get(norm(s.label))?.selectedId);
    const out = { ...s, fromId: current?.id || null, toId: target?.id || null, fromName: current?.name || 'Unresolved', toName: target?.name || 'Unresolved', redundant: !!current && !!target && current.id === target.id };
    if (target) current = target;
    return out;
  });
  return { resolutions: list, start, swaps, byId };
}

/** Print-order colour bands. Swap at layer N (top Z) means layer N is printed in the new filament. */
function buildBands(parsed, resolved, topZ) {
  const bands = [];
  let bottom = 0, filId = resolved.start?.id || null, fromSwap = null, layerStart = 1;
  for (const s of resolved.swaps) {
    const thick = s.layer <= 1 ? parsed.first : parsed.layer;
    const b = Math.max(bottom, s.z - thick);
    bands.push({ filId, z0: bottom, z1: b, layerStart, swap: fromSwap });
    bottom = b; if (s.toId) filId = s.toId; fromSwap = s; layerStart = s.layer;
  }
  const top = Math.max(topZ || 0, bottom, parsed.actualThickness || 0);
  bands.push({ filId, z0: bottom, z1: top, layerStart, swap: fromSwap });
  return bands;
}

function nominalZ(parsed, layerNo) { return parsed.first + (layerNo - 1) * parsed.layer; }

/* --------------------------------------------------------------- STL parsing */
/**
 * Binary/ASCII STL → indexed mesh. Vertices are de-duplicated by exact float32 bit pattern
 * with an open-addressing hash table (fast and memory-light for multi-million-triangle reliefs).
 */
function parseSTL(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let count = bytes.length >= 84 ? dv.getUint32(80, true) : 0;
  const head = dec.decode(bytes.subarray(0, Math.min(80, bytes.length))).trim().toLowerCase();
  let binary = bytes.length >= 84 && 84 + count * 50 === bytes.length;
  if (!binary && bytes.length >= 84 && 84 + count * 50 <= bytes.length && count > 0 && !head.startsWith('solid')) binary = true;
  let raw; // Float32Array of 9 floats per triangle
  if (binary) {
    if (count > MAX_TRIANGLES) throw new Error(`The STL has ${count.toLocaleString()} triangles; the limit is ${MAX_TRIANGLES.toLocaleString()}.`);
    raw = new Float32Array(count * 9);
    for (let i = 0, o = 84; i < count; i++, o += 50) {
      const b = i * 9;
      for (let j = 0; j < 9; j++) raw[b + j] = dv.getFloat32(o + 12 + j * 4, true);
    }
  } else {
    const text = dec.decode(bytes), re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g, vals = [];
    let m; while ((m = re.exec(text))) vals.push(+m[1], +m[2], +m[3]);
    count = Math.floor(vals.length / 9);
    if (count > MAX_TRIANGLES) throw new Error(`The STL has ${count.toLocaleString()} triangles; the limit is ${MAX_TRIANGLES.toLocaleString()}.`);
    raw = new Float32Array(vals.slice(0, count * 9));
  }
  if (!count) throw new Error('No triangles found. The file is not a readable binary or ASCII STL.');
  for (let i = 0; i < raw.length; i++) if (!Number.isFinite(raw[i])) throw new Error('The STL contains an invalid (non-finite) vertex coordinate.');
  for (let i = 0; i < raw.length; i++) if (raw[i] === 0) raw[i] = 0; // fold -0 into +0 so bit patterns match
  const bits = new Uint32Array(raw.buffer, raw.byteOffset, raw.length);

  let cap = 1; while (cap < Math.max(1024, count * 2)) cap <<= 1;
  let table = new Int32Array(cap).fill(-1), mask = cap - 1;
  let vcap = Math.max(1024, Math.ceil(count * 0.75));
  let vbits = new Uint32Array(vcap * 3), vcount = 0;
  const tris = new Uint32Array(count * 3);
  const hash = (a, b, c) => { // multiply-xor then murmur3 finaliser so round coordinates don't cluster
    let h = Math.imul(a ^ (a >>> 15), 0x2c1b3c6d) ^ Math.imul(b ^ (b >>> 15), 0x297a2d39) ^ Math.imul(c ^ (c >>> 15), 0x1b873593);
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; return h >>> 0;
  };
  const rehash = () => {
    cap <<= 1; mask = cap - 1; table = new Int32Array(cap).fill(-1);
    for (let v = 0; v < vcount; v++) { let h = hash(vbits[v * 3], vbits[v * 3 + 1], vbits[v * 3 + 2]) & mask; while (table[h] !== -1) h = (h + 1) & mask; table[h] = v; }
  };
  for (let i = 0, n = count * 3; i < n; i++) {
    const a = bits[i * 3], b = bits[i * 3 + 1], c = bits[i * 3 + 2];
    let h = hash(a, b, c) & mask, id = -1;
    for (;;) {
      const t = table[h];
      if (t === -1) break;
      if (vbits[t * 3] === a && vbits[t * 3 + 1] === b && vbits[t * 3 + 2] === c) { id = t; break; }
      h = (h + 1) & mask;
    }
    if (id === -1) {
      if (vcount >= vcap) { vcap = Math.ceil(vcap * 1.6); const nb = new Uint32Array(vcap * 3); nb.set(vbits); vbits = nb; }
      id = vcount++; vbits[id * 3] = a; vbits[id * 3 + 1] = b; vbits[id * 3 + 2] = c; table[h] = id;
      if (vcount * 2 > cap) rehash();
    }
    tris[i] = id;
  }
  const vf = new Float32Array(vbits.buffer, 0, vcount * 3);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vcount * 3; i += 3) for (let k = 0; k < 3; k++) { const v = vf[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  const vertices = new Float32Array(vcount * 3);
  for (let i = 0; i < vcount * 3; i++) vertices[i] = vf[i] - min[i % 3];
  let degenerate = 0;
  for (let t = 0; t < count; t++) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    if (a === b || b === c || a === c) { degenerate++; continue; }
    const ux = vertices[b * 3] - vertices[a * 3], uy = vertices[b * 3 + 1] - vertices[a * 3 + 1], uz = vertices[b * 3 + 2] - vertices[a * 3 + 2];
    const wx = vertices[c * 3] - vertices[a * 3], wy = vertices[c * 3 + 1] - vertices[a * 3 + 1], wz = vertices[c * 3 + 2] - vertices[a * 3 + 2];
    const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
    if (cx * cx + cy * cy + cz * cz < 1e-18) degenerate++;
  }
  let boundaryEdges = null, nonManifoldEdges = null;
  if (count <= EDGE_CHECK_LIMIT) {
    const keys = new Float64Array(count * 3);
    for (let t = 0; t < count; t++) for (let e = 0; e < 3; e++) {
      const p = tris[t * 3 + e], q = tris[t * 3 + (e + 1) % 3];
      keys[t * 3 + e] = p < q ? p * vcount + q : q * vcount + p;
    }
    keys.sort();
    boundaryEdges = 0; nonManifoldEdges = 0;
    for (let i = 0; i < keys.length;) { let j = i + 1; while (j < keys.length && keys[j] === keys[i]) j++; const n = j - i; if (n === 1) boundaryEdges++; else if (n > 2) nonManifoldEdges++; i = j; }
  }
  return {
    vertices, triangles: tris, vertexCount: vcount, triangleCount: count,
    min, max, size: max.map((v, i) => v - min[i]), binary, degenerate, boundaryEdges, nonManifoldEdges
  };
}

/* ---------------------------------------------------- relief height field */
/** Rasterise the mesh from above into a max-Z height field (used for preview and thumbnails). */
function heightField(mesh, maxPx = 640) {
  const [sx, sy] = mesh.size;
  const scale = maxPx / Math.max(sx, sy, 1e-6);
  const w = Math.max(1, Math.round(sx * scale)), h = Math.max(1, Math.round(sy * scale));
  const z = new Float32Array(w * h).fill(-1);
  const V = mesh.vertices, T = mesh.triangles;
  for (let t = 0; t < mesh.triangleCount; t++) {
    const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
    const ax = V[a] * scale, ay = (sy - V[a + 1]) * scale, az = V[a + 2];
    const bx = V[b] * scale, by = (sy - V[b + 1]) * scale, bz = V[b + 2];
    const cx = V[c] * scale, cy = (sy - V[c + 1]) * scale, cz = V[c + 2];
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let py = y0; py <= y1; py++) {
      const fy = py + 0.5;
      for (let px = x0; px <= x1; px++) {
        const fx = px + 0.5;
        const w0 = ((bx - fx) * (cy - fy) - (cx - fx) * (by - fy)) / area;
        const w1 = ((cx - fx) * (ay - fy) - (ax - fx) * (cy - fy)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        const zz = w0 * az + w1 * bz + w2 * cz, i = py * w + px;
        if (zz > z[i]) z[i] = zz;
      }
    }
  }
  return { w, h, z, scale };
}

const hexRgb = hex => { const h = String(hex).replace('#', ''); return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0]; };

/**
 * Approximate HueForge appearance: bands composited bottom-up, each with Beer–Lambert opacity
 * 1 − exp(−3·t / TD), i.e. about 95 % opaque at the transmission distance.
 * opts.flat shows the filament printed on top at each point instead (no blending).
 * Writes RGBA into `out` (Uint8ClampedArray).
 */
function shadeHeightField(field, bands, filById, cutZ, out, opts = {}) {
  const { w, h, z } = field;
  const bandCols = bands.map(b => { const f = filById(b.filId); return { z0: b.z0, z1: b.z1, rgb: hexRgb(f?.color || '#888888'), td: Math.max(0.05, f?.td || 1) }; });
  const light = opts.shade !== false, flat = !!opts.flat;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 4, top = z[i];
    if (top < 0) { out[o + 3] = 0; continue; }
    const hz = Math.min(top, cutZ);
    let r = 0, g = 0, b = 0, first = true;
    for (const bc of bandCols) {
      if (bc.z0 >= hz) break;
      const t = Math.min(hz, bc.z1) - bc.z0;
      if (t <= 0) continue;
      const a = first || flat ? 1 : 1 - Math.exp(-3 * t / bc.td);
      r += (bc.rgb[0] - r) * a; g += (bc.rgb[1] - g) * a; b += (bc.rgb[2] - b) * a; first = false;
    }
    let s = 1;
    if (light) {
      const zl = z[y * w + Math.max(0, x - 1)], zr = z[y * w + Math.min(w - 1, x + 1)];
      const zu = z[Math.max(0, y - 1) * w + x], zd = z[Math.min(h - 1, y + 1) * w + x];
      const k = field.scale * 0.5;
      const dx = (Math.min(zr < 0 ? top : zr, cutZ) - Math.min(zl < 0 ? top : zl, cutZ)) * k;
      const dy = (Math.min(zd < 0 ? top : zd, cutZ) - Math.min(zu < 0 ? top : zu, cutZ)) * k;
      s = Math.max(0.72, Math.min(1.18, 1 + (-dx + dy) * 1.6));
    }
    out[o] = r * s; out[o + 1] = g * s; out[o + 2] = b * s; out[o + 3] = 255;
  }
  return out;
}

/* ------------------------------------------------------------- validation */
function validateProject(p, ctx = {}) {
  const issues = [];
  const add = (level, text, group = 'general') => issues.push({ level, text, group });
  const parsed = p.parsed, resolved = p.resolved, mesh = p.mesh;
  if (!parsed) return issues;
  for (const r of resolved.resolutions) {
    if (r.status === 'unmatched') add('warning', `"${r.label}" doesn't match any filament name, so slot ${r.selectedId} is used. Check the mapping.`, 'mapping');
    else if (r.status === 'ambiguous') add('warning', `"${r.label}" matches ${r.candidates.length} filaments; slot ${r.selectedId} is used. Check the mapping.`, 'mapping');
  }
  const guessed = parsed.filaments.filter(f => f.colorGuessed && f.color === f.originalColor);
  if (guessed.length) add('warning', guessed.length === parsed.filaments.length
    ? `The describe file has no colour codes, so all ${guessed.length} colours were guessed from the filament names. Check them before exporting; they set the slicer colours and purge volumes.`
    : `No colour code for ${guessed.map(f => '"' + f.name + '"').join(', ')}; guessed from the name. Check ${guessed.length > 1 ? 'them' : 'it'} before exporting.`, 'colour');
  let prevLayer = -Infinity, prevZ = -Infinity;
  for (const s of parsed.swaps) {
    const expect = nominalZ(parsed, s.layer), d = Math.abs(expect - s.z);
    if (d > 0.025) add('warning', `Layer ${s.layer} is listed at ${fmt(s.z, 3)} mm, but ${fmt(parsed.first, 3)} mm + ${s.layer - 1} × ${fmt(parsed.layer, 3)} mm gives ${fmt(expect, 3)} mm.`, 'layers');
    if (s.layer < prevLayer || s.z < prevZ) add('warning', `Swap ${s.sequence} is out of order; the original order is kept.`, 'layers');
    else if (s.layer === prevLayer) add('info', `Layer ${s.layer} has more than one swap; all are kept in order.`, 'layers');
    if (mesh && s.z > mesh.size[2] + 0.03) add('warning', `Swap ${s.sequence} at ${fmt(s.z, 3)} mm is above the top of the STL (${fmt(mesh.size[2], 3)} mm).`, 'layers');
    prevLayer = s.layer; prevZ = s.z;
  }
  const redundant = resolved.swaps.filter(s => s.redundant).length;
  if (redundant) add('info', `${redundant} swap${redundant > 1 ? 's go' : ' goes'} to the filament already loaded; kept as written.`, 'layers');
  if (mesh) {
    if (parsed.actualThickness && Math.abs(parsed.actualThickness - mesh.size[2]) > 0.08) add('warning', `STL height is ${fmt(mesh.size[2], 3)} mm but HueForge says ${fmt(parsed.actualThickness, 3)} mm. Check the files belong together and Z wasn't scaled.`, 'geometry');
    if (parsed.size && (Math.abs(parsed.size[0] - mesh.size[0]) > 0.5 || Math.abs(parsed.size[1] - mesh.size[1]) > 0.5)) add('info', `STL footprint is ${fmt(mesh.size[0], 1)} × ${fmt(mesh.size[1], 1)} mm; the describe file says ${parsed.size[0]} × ${parsed.size[1]} mm.`, 'geometry');
    if (mesh.min[2] < -0.02 || mesh.min[2] > 0.1) add('info', `STL bottom is at Z ${fmt(mesh.min[2], 3)} mm; it will be dropped to the bed.`, 'geometry');
    if (mesh.degenerate > 0) add('info', `${mesh.degenerate.toLocaleString()} zero-area triangles (usually harmless).`, 'geometry');
    if (mesh.boundaryEdges) add('warning', `${mesh.boundaryEdges.toLocaleString()} open edges; the STL may not be watertight.`, 'geometry');
    if (mesh.nonManifoldEdges) add('warning', `${mesh.nonManifoldEdges.toLocaleString()} edges are shared by more than two triangles.`, 'geometry');
    if (parsed.maxThickness && mesh.size[2] > parsed.maxThickness + 0.08) add('warning', `STL is taller than HueForge's maximum thickness (${fmt(parsed.maxThickness, 3)} mm).`, 'geometry');
    if (ctx.bed && (mesh.size[0] > ctx.bed.width - 2 || mesh.size[1] > ctx.bed.height - 2)) add('warning', `The model (${fmt(mesh.size[0], 1)} × ${fmt(mesh.size[1], 1)} mm) is bigger than the ${ctx.bed.width} × ${ctx.bed.height} mm bed. Scale X/Y in the slicer (never Z).`, 'geometry');
  }
  if (ctx.minLayer && parsed.layer < ctx.minLayer - 1e-9) add('info', ctx.neutral
    ? `${fmt(parsed.layer, 3)} mm layers are finer than many printer profiles allow (often 0.08 mm). If the slicer refuses, lower your printer's minimum layer height.`
    : `${fmt(parsed.layer, 3)} mm layers are below the printer profile's ${fmt(ctx.minLayer, 3)} mm minimum; the project lowers that minimum so it slices.`, 'layers');
  if (parsed.filaments.length > MAX_SLOTS_WARN) add('warning', `${parsed.filaments.length} filament slots is more than most AMS setups hold; you will need manual swaps for some.`, 'mapping');
  if (!issues.some(i => i.level !== 'info')) add('ok', 'Everything checks out.', 'general');
  return issues;
}

/* ------------------------------------------------------------- ZIP reading */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a valid ZIP/3MF archive (end record missing).');
  const count = view.getUint16(eocd + 10, true);
  let off = view.getUint32(eocd + 16, true);
  const parts = new Map();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(off, true) !== 0x02014b50) throw new Error('ZIP central directory is malformed.');
    const method = view.getUint16(off + 10, true), crc = view.getUint32(off + 16, true), csize = view.getUint32(off + 20, true), usize = view.getUint32(off + 24, true);
    const nl = view.getUint16(off + 28, true), xl = view.getUint16(off + 30, true), cl = view.getUint16(off + 32, true), lo = view.getUint32(off + 42, true);
    const name = dec.decode(bytes.subarray(off + 46, off + 46 + nl));
    if (view.getUint32(lo, true) !== 0x04034b50) throw new Error(`ZIP local header missing for ${name}.`);
    const start = lo + 30 + view.getUint16(lo + 26, true) + view.getUint16(lo + 28, true);
    parts.set(name, { name, method, crc, csize, usize, data: bytes.subarray(start, start + csize) });
    off += 46 + nl + xl + cl;
  }
  return parts;
}
async function streamToBytes(readable) {
  const reader = readable.getReader(), chunks = []; let len = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); len += value.length; }
  const out = new Uint8Array(len); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; } return out;
}
async function inflatePart(part) {
  if (part.method === 0) return part.data;
  if (part.method !== 8) throw new Error(`Unsupported ZIP compression in ${part.name}.`);
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot decompress ZIP data. Use a current Chrome, Edge, Firefox or Safari.');
  return streamToBytes(new Blob([part.data]).stream().pipeThrough(new DecompressionStream('deflate-raw')));
}

/* ------------------------------------------------------------- ZIP writing */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[i] = c >>> 0; } return t; })();
function crcUpdate(crc, bytes) { for (let i = 0, n = bytes.length; i < n; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8); return crc; }
function crc32(bytes) { return (crcUpdate(0xFFFFFFFF, bytes) ^ 0xFFFFFFFF) >>> 0; }

class ZipWriter {
  constructor() {
    this.parts = []; this.central = []; this.offset = 0; this.names = new Set();
    const d = new Date();
    this.dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    this.dosDate = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  }
  /** data: string | Uint8Array | (sync/async) iterable of Uint8Array or string chunks */
  async add(name, data, compress = true) {
    if (this.names.has(name)) throw new Error(`Duplicate ZIP entry ${name}`);
    this.names.add(name);
    const iter = (typeof data === 'string' || data instanceof Uint8Array) ? [data] : data;
    let crc = 0xFFFFFFFF, rawLen = 0, outChunks = [], outLen = 0, method = 0;
    const canDeflate = compress && typeof CompressionStream !== 'undefined';
    if (canDeflate) {
      method = 8;
      const cs = new CompressionStream('deflate-raw'), writer = cs.writable.getWriter(), reader = cs.readable.getReader();
      const pump = (async () => { for (;;) { const { done, value } = await reader.read(); if (done) break; outChunks.push(value); outLen += value.length; } })();
      for await (let c of iter) { if (typeof c === 'string') c = enc.encode(c); if (!c.length) continue; crc = crcUpdate(crc, c); rawLen += c.length; await writer.write(c); }
      await writer.close(); await pump;
    } else {
      for await (let c of iter) { if (typeof c === 'string') c = enc.encode(c); crc = crcUpdate(crc, c); rawLen += c.length; outChunks.push(c); outLen += c.length; }
    }
    crc = (crc ^ 0xFFFFFFFF) >>> 0;
    if (rawLen > 0xFFFFFFFE || this.offset > 0xFFFFFFFE) throw new Error('Output exceeds the 4 GB ZIP limit.');
    const nameBytes = enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, method, true);
    lv.setUint16(10, this.dosTime, true); lv.setUint16(12, this.dosDate, true); lv.setUint32(14, crc, true);
    lv.setUint32(18, outLen, true); lv.setUint32(22, rawLen, true); lv.setUint16(26, nameBytes.length, true); lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    const cen = new Uint8Array(46 + nameBytes.length), cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, method, true);
    cv.setUint16(12, this.dosTime, true); cv.setUint16(14, this.dosDate, true); cv.setUint32(16, crc, true); cv.setUint32(20, outLen, true); cv.setUint32(24, rawLen, true);
    cv.setUint16(28, nameBytes.length, true); cv.setUint32(42, this.offset, true); cen.set(nameBytes, 46);
    this.parts.push(local, ...outChunks); this.central.push(cen);
    this.offset += local.length + outLen;
    return { name, rawLen, outLen, crc };
  }
  finish(type = 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml') {
    const cenLen = this.central.reduce((n, c) => n + c.length, 0);
    const end = new Uint8Array(22), ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, this.central.length, true); ev.setUint16(10, this.central.length, true);
    ev.setUint32(12, cenLen, true); ev.setUint32(16, this.offset, true);
    return new Blob([...this.parts, ...this.central, end], { type });
  }
}

/* ------------------------------------------------------------ mesh → XML */
const coord = v => { const r = Math.round(v * 100000) / 100000; return r === 0 ? '0' : String(r); };
function* meshXmlChunks(mesh, offset = [0, 0, 0], onProgress) {
  const V = mesh.vertices, T = mesh.triangles, nv = mesh.vertexCount, nt = mesh.triangleCount, LIMIT = 1 << 20;
  let s = '<mesh><vertices>';
  for (let i = 0; i < nv; i++) {
    s += '<vertex x="' + coord(V[i * 3] - offset[0]) + '" y="' + coord(V[i * 3 + 1] - offset[1]) + '" z="' + coord(V[i * 3 + 2] - offset[2]) + '"/>';
    if (s.length > LIMIT) { yield enc.encode(s); s = ''; if (onProgress) onProgress(i / (nv + nt)); }
  }
  s += '</vertices><triangles>';
  for (let i = 0; i < nt; i++) {
    s += '<triangle v1="' + T[i * 3] + '" v2="' + T[i * 3 + 1] + '" v3="' + T[i * 3 + 2] + '"/>';
    if (s.length > LIMIT) { yield enc.encode(s); s = ''; if (onProgress) onProgress((nv + i) / (nv + nt)); }
  }
  s += '</triangles></mesh>';
  yield enc.encode(s);
}
function* wrapChunks(prefix, gen, suffix) { yield enc.encode(prefix); yield* gen; yield enc.encode(suffix); }

/* --------------------------------------------------------- purge volumes */
function rgb2hsvBBS(r, g, b) {
  const cmax = Math.max(r, g, b), cmin = Math.min(r, g, b), d = cmax - cmin;
  let h;
  if (Math.abs(d) < 0.001) h = 0;
  else if (cmax === r) h = 60 * (((g - b) / d) % 6);
  else if (cmax === g) h = 60 * ((b - r) / d + 2);
  else h = 60 * ((r - g) / d + 4);
  return [h, Math.abs(cmax) < 0.001 ? 0 : d / cmax, cmax];
}
/** Bambu Studio's colour-based purge estimate (FlushVolCalculator::calc_flush_vol_rgb), before the printer minimum is added. */
function flushRaw(srcHex, dstHex) {
  const s = hexRgb(srcHex).map(v => v / 255), d = hexRgb(dstHex).map(v => v / 255);
  const [h1, s1, v1] = rgb2hsvBBS(...s), [h2, s2, v2] = rgb2hsvBBS(...d);
  const rad = x => x / 180 * Math.PI;
  const dx = Math.cos(rad(h1)) * s1 * v1 - Math.cos(rad(h2)) * s2 * v2, dy = Math.sin(rad(h1)) * s1 * v1 - Math.sin(rad(h2)) * s2 * v2;
  let hs = Math.min(1.2, Math.sqrt(dx * dx + dy * dy));
  const lum = c => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
  const fl = lum(s), tl = lum(d);
  let lf;
  if (tl >= fl) lf = Math.pow(tl - fl, 0.7) * 560;
  else { lf = (fl - tl) * 80; hs = Math.min(0.67 * v2 + 0.33 * v1, hs); }
  const hf = 230 * hs;
  const v = Math.sqrt(hf * hf + lf * lf - 2 * hf * lf * Math.cos(rad(120)));
  return Math.max(v, 60);
}
function computeFlushMatrix(colors, minVol, maxVol = 900) {
  const out = [];
  for (let i = 0; i < colors.length; i++) for (let j = 0; j < colors.length; j++) out.push(i === j ? '0' : String(Math.min(maxVol, Math.floor(flushRaw(colors[i], colors[j]) + minVol))));
  return out;
}
/** Recover the printer's minimum purge from a template matrix computed by Bambu Studio for the template colours. */
function inferFlushMinimum(settings) {
  const cols = settings.filament_colour || [], m = (settings.flush_volumes_matrix || []).map(Number), n = cols.length;
  if (!n || m.length !== n * n) return null;
  const diffs = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) diffs.push(m[i * n + j] - Math.floor(flushRaw(cols[i], cols[j])));
  if (!diffs.length) return null;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

/* ------------------------------------------------------------- template */
const TEMPLATE_REQUIRED = ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model', '3D/Objects/object_1.model', '3D/_rels/3dmodel.model.rels',
  'Metadata/custom_gcode_per_layer.xml', 'Metadata/project_settings.config', 'Metadata/model_settings.config', 'Metadata/plate_1.json'];

async function loadTemplate(bytes) {
  const zip = readZip(bytes), parts = new Map();
  for (const [name, part] of zip) parts.set(name, await inflatePart(part));
  for (const name of TEMPLATE_REQUIRED) if (!parts.has(name)) throw new Error(`The bundled project template is missing ${name}. Re-extract the Workbench ZIP.`);
  const text = name => dec.decode(parts.get(name));
  if (!text('3D/3dmodel.model').includes('BambuStudio')) throw new Error('The bundled template is not a Bambu Studio project.');
  const settings = JSON.parse(text('Metadata/project_settings.config'));
  const slots = (settings.filament_colour || []).length;
  if (!slots) throw new Error('The template has no filament slots.');
  const bed = bedFromSettings(settings);
  return {
    parts, settings, slots, bed,
    plate: JSON.parse(text('Metadata/plate_1.json')),
    printer: settings.printer_settings_id || settings.printer_model || 'Bambu Lab printer',
    process: settings.print_settings_id || '',
    version: settings.version || '',
    minLayer: num((settings.min_layer_height || [])[0], 0) || null,
    maxLayer: num((settings.max_layer_height || [])[0], 0) || null,
    flushMultiplier: num((settings.flush_multiplier || [])[0], 1),
    flushMinimum: inferFlushMinimum(settings)
  };
}
function bedFromSettings(settings) {
  const pts = (settings.printable_area || []).map(v => String(v).split('x').map(Number)).filter(v => v.length === 2 && v.every(Number.isFinite));
  if (!pts.length) return { minX: 0, minY: 0, maxX: 256, maxY: 256, width: 256, height: 256, cx: 128, cy: 128 };
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const b = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  return { ...b, width: b.maxX - b.minX, height: b.maxY - b.minY, cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2 };
}

/* Per-filament arrays in project_settings.config. Everything else that happens to have a
   multiple-of-slots length is listed here so it is never resized. */
const NOT_PER_FILAMENT = new Set(['printable_area', 'wrapping_exclude_area', 'bed_exclude_area', 'extruder_printable_area', 'extruder_printable_height',
  'head_wrap_detect_zone', 'thumbnails', 'upward_compatible_machine', 'compatible_printers', 'print_compatible_printers', 'different_settings_to_system',
  'flush_volumes_matrix', 'filament_self_index', 'extruder_ams_count', 'start_end_points', 'inherits_group', 'compatible_machine_expression_group',
  'compatible_process_expression_group', 'extruder_variant_list', 'print_extruder_id', 'print_extruder_variant', 'printer_extruder_id', 'printer_extruder_variant',
  'nozzle_diameter', 'extruder_type', 'nozzle_volume_type', 'nozzle_type', 'nozzle_volume', 'flush_multiplier', 'flush_multiplier_fast',
  'wipe_tower_x', 'wipe_tower_y', 'min_layer_height', 'max_layer_height', 'filament_dev_value_count']);

function perFilamentKeys(settings, T) {
  const variants = (settings.extruder_variant_list || [''])[0].split(',').filter(Boolean).length || 1;
  if (T === variants || T === 6 || T === 2) throw new Error(`Cannot safely resize a template with ${T} filament slots.`);
  const keys = [];
  for (const [k, v] of Object.entries(settings)) {
    if (!Array.isArray(v) || !v.length || NOT_PER_FILAMENT.has(k) || v.length % T) continue;
    const block = v.length / T;
    if (block >= 1 && block <= 4) keys.push([k, block]);
  }
  return keys;
}
/** Grow or shrink every per-filament array from T template slots to N HueForge slots (new slots copy the last template slot). */
function resizeFilamentSlots(settings, T, N) {
  const keys = perFilamentKeys(settings, T);
  for (const [k, block] of keys) {
    const v = settings[k], out = [];
    for (let i = 0; i < N; i++) { const src = Math.min(i, T - 1); out.push(...v.slice(src * block, src * block + block)); }
    settings[k] = out;
  }
  if (Array.isArray(settings.filament_self_index)) {
    const per = settings.filament_self_index.length / T || 1, out = [];
    for (let i = 0; i < N; i++) for (let j = 0; j < per; j++) out.push(String(i + 1));
    settings.filament_self_index = out;
  }
  const diff = Array.isArray(settings.different_settings_to_system) ? settings.different_settings_to_system : [];
  const proc = diff[0] || '', printer = diff.length >= T + 2 ? diff[T + 1] : (diff[diff.length - 1] || '');
  const fils = []; for (let i = 0; i < N; i++) fils.push(diff[1 + Math.min(i, T - 1)] || '');
  settings.different_settings_to_system = [proc, ...fils, printer];
  return keys;
}
function addDiffKeys(settings, index, keys) {
  const list = settings.different_settings_to_system;
  const cur = (list[index] || '').split(';').map(s => s.trim()).filter(Boolean);
  for (const k of keys) if (!cur.includes(k)) cur.push(k);
  list[index] = cur.sort().join(';');
}

/* ---------------------------------------------------------- placement */
function overlaps(a, b, gap) { return a[0] < b[2] + gap && a[2] > b[0] - gap && a[1] < b[3] + gap && a[3] > b[1] - gap; }
/** Put the model as close to bed centre as possible and move the prime tower out of its way. Never blocks export. */
function planPlacement(mesh, tpl) {
  const bed = tpl.bed, gap = 5, w = mesh.size[0], d = mesh.size[1];
  const fitsBed = w <= bed.width && d <= bed.height;
  const m = fitsBed ? Math.max(0, Math.min(5, (bed.width - w) / 2, (bed.height - d) / 2)) : 0;
  const s = tpl.settings;
  const towerObj = (tpl.plate.bbox_objects || []).find(o => String(o.name || '').toLowerCase() === 'wipe_tower' && Array.isArray(o.bbox));
  const tx0 = num((s.wipe_tower_x || [])[0], bed.maxX - 60), ty0 = num((s.wipe_tower_y || [])[0], bed.maxY - 60);
  const tb = towerObj ? towerObj.bbox : [tx0 - 2, ty0 - 2, tx0 + 34, ty0 + 34];
  const tw = tb[2] - tb[0], td = tb[3] - tb[1], bx = tx0 - tb[0], by = ty0 - tb[1];
  const warnings = [];
  const modelXs = fitsBed ? [bed.cx, bed.minX + m + w / 2, bed.maxX - m - w / 2] : [bed.cx];
  const modelYs = fitsBed ? [bed.cy, bed.minY + m + d / 2, bed.maxY - m - d / 2] : [bed.cy];
  const tm = 5; // prime tower keeps 5 mm from the bed edge
  const towerSpots = [[tb[0], tb[1]], [bed.maxX - tm - tw, bed.maxY - tm - td], [bed.minX + tm, bed.maxY - tm - td], [bed.maxX - tm - tw, bed.minY + tm], [bed.minX + tm, bed.minY + tm],
    [bed.cx - tw / 2, bed.maxY - tm - td], [bed.maxX - tm - tw, bed.cy - td / 2], [bed.minX + tm, bed.cy - td / 2], [bed.cx - tw / 2, bed.minY + tm]];
  const models = [];
  for (const x of modelXs) for (const y of modelYs) models.push({ x, y, dist: Math.hypot(x - bed.cx, y - bed.cy) });
  models.sort((a, b) => a.dist - b.dist);
  let pick = null;
  outer: for (const mc of models) {
    const box = [mc.x - w / 2, mc.y - d / 2, mc.x + w / 2, mc.y + d / 2];
    for (const [x, y] of towerSpots) {
      const tbox = [x, y, x + tw, y + td];
      if (tbox[0] < bed.minX || tbox[1] < bed.minY || tbox[2] > bed.maxX || tbox[3] > bed.maxY) continue;
      if (!overlaps(box, tbox, gap)) { pick = { ...mc, box, tbox }; break outer; }
    }
  }
  if (!pick) {
    const box = [bed.cx - w / 2, bed.cy - d / 2, bed.cx + w / 2, bed.cy + d / 2];
    pick = { x: bed.cx, y: bed.cy, dist: 0, box, tbox: tb };
    warnings.push(fitsBed ? 'The model fills most of the bed, so the prime tower overlaps it. Move the prime tower (or turn it off) in the slicer before slicing.'
      : 'The model is larger than the bed. Scale X/Y in the slicer (never Z) and move the prime tower clear.');
  }
  const towerMoved = Math.abs(pick.tbox[0] - tb[0]) > 0.01 || Math.abs(pick.tbox[1] - tb[1]) > 0.01;
  return { x: pick.x, y: pick.y, box: pick.box, shifted: pick.dist > 0.01, towerBox: pick.tbox, towerX: pick.tbox[0] + bx, towerY: pick.tbox[1] + by, towerMoved, warnings };
}

/* ---------------------------------------------------- printer-neutral */
// Printer-profile keys in a Bambu Studio / OrcaSlicer project (printer options, machine limits and
// per-extruder printer values, from Bambu Studio's preset option lists). A printer-neutral project drops
// them, so the slicer opens it with a placeholder printer and the user picks their own; process and
// filament settings, colours and filament changes stay with the project.
const PRINTER_PROFILE_KEYS = 'ams_filament_load_time_ams ams_filament_load_time_ams_lite ams_filament_load_time_n3f_s ams_filament_unload_time_ams ams_filament_unload_time_ams_lite ams_filament_unload_time_n3f_s auxiliary_fan bed_custom_model bed_custom_texture bed_exclude_area bed_heat_soak_area bed_temperature_formula before_layer_change_gcode best_object_pos change_filament_gcode cooling_filter_enabled default_ams_type default_nozzle_volume_type default_print_profile deretraction_speed enable_long_retraction_when_cut enable_pre_heating extruder_ams_count extruder_clearance_dist_to_rod extruder_clearance_height_to_lid extruder_clearance_height_to_rod extruder_clearance_max_radius extruder_colour extruder_max_nozzle_count extruder_nozzle_stats extruder_nozzle_stats_new extruder_offset extruder_printable_area extruder_printable_height extruder_type extruder_variant_list fan_direction farthest_point_timelapse gcode_flavor grab_length group_algo_with_time head_wrap_detect_zone host_type hotend_cooling_rate hotend_heating_rate layer_change_gcode long_retractions_when_cut machine_bed_mass_Y machine_end_gcode machine_hotend_change_time machine_load_filament_time machine_max_acceleration_e machine_max_acceleration_extruding machine_max_acceleration_retracting machine_max_acceleration_travel machine_max_acceleration_x machine_max_acceleration_y machine_max_acceleration_z machine_max_force_Y machine_max_jerk_e machine_max_jerk_x machine_max_jerk_y machine_max_jerk_z machine_max_printed_mass machine_max_speed_e machine_max_speed_x machine_max_speed_y machine_max_speed_z machine_min_extruding_rate machine_min_travel_rate machine_pause_gcode machine_prepare_compensation_time machine_start_gcode machine_switch_extruder_time machine_unload_filament_time master_extruder_id max_layer_height min_layer_height nozzle_diameter nozzle_flush_dataset nozzle_height nozzle_type nozzle_volume nozzle_volume_type physical_extruder_map print_in_clockwise printable_area printable_height printer_extruder_id printer_extruder_variant printer_model printer_notes printer_structure printer_technology printer_variant printhost_authorization_type printhost_ssl_ignore_revoke printing_by_object_gcode retract_before_wipe retract_length_toolchange retract_lift_above retract_lift_below retract_restart_extra retract_restart_extra_toolchange retract_when_changing_layer retraction_distances_when_cut retraction_length retraction_minimum_travel retraction_speed scan_first_layer silent_mode single_extruder_multi_material start_end_points support_air_filtration support_chamber_temp_control support_cooling_filter support_fast_purge_mode support_object_skip_flush template_custom_gcode thumbnail_size time_lapse_gcode upward_compatible_machine use_firmware_retraction use_relative_e_distances wipe wipe_distance wrapping_detection_gcode wrapping_detection_layers wrapping_exclude_area z_hop z_hop_types'.split(' ');
// Structural values both slicers need to read the per-filament arrays; harmless on any printer.
const NEUTRAL_KEEP = new Set(['printer_technology', 'printable_area', 'single_extruder_multi_material', 'extruder_type', 'nozzle_volume_type',
  'extruder_variant_list', 'printer_extruder_variant', 'printer_extruder_id', 'nozzle_diameter', 'min_layer_height', 'max_layer_height']);
const IDENTITY_KEYS = ['print_compatible_printers', 'default_print_profile', 'default_filament_profile', 'inherits', 'inherits_group',
  'compatible_printers', 'compatible_printers_condition', 'compatible_machine_expression_group', 'compatible_process_expression_group', 'different_settings_to_system'];
const PLACEHOLDER_PRINTER = 'Select your printer';
function bedFromSize(width, depth) {
  const w = Math.max(50, Math.min(1000, num(width, 256))), d = Math.max(50, Math.min(1000, num(depth, 256)));
  return { minX: 0, minY: 0, maxX: w, maxY: d, width: w, height: d, cx: w / 2, cy: d / 2 };
}
/** Remove the printer profile from project settings, leaving process, filament and project values. */
function neutraliseSettings(settings, parsed, bed) {
  for (const k of PRINTER_PROFILE_KEYS) if (!NEUTRAL_KEEP.has(k)) delete settings[k];
  for (const k of IDENTITY_KEYS) delete settings[k];
  settings.printable_area = [`0x0`, `${fmt(bed.width, 3)}x0`, `${fmt(bed.width, 3)}x${fmt(bed.height, 3)}`, `0x${fmt(bed.height, 3)}`];
  settings.printer_technology = 'FFF';
  settings.single_extruder_multi_material = '1';
  // Unknown names make both slicers create clearly labelled project presets instead of matching a real profile.
  settings.printer_settings_id = PLACEHOLDER_PRINTER;
  settings.print_settings_id = `HueForge ${fmt(parsed.layer, 3)} mm layers`;
  settings.filament_settings_id = parsed.filaments.map(f => `HueForge ${f.name}`);
  return settings;
}
function filamentVariantsValid(settings) {
  const n = (settings.filament_colour || []).length;
  const self = (settings.filament_self_index || []).length || n, variants = (settings.filament_extruder_variant || []).length;
  return !settings.extruder_variant_list || (variants === self && variants >= n);
}

/* -------------------------------------------------------- print settings */
const PRINT_SETTING_KEYS = ['wall_loops', 'sparse_infill_density', 'sparse_infill_pattern', 'top_shell_layers', 'bottom_shell_layers', 'internal_solid_infill_pattern',
  'top_surface_pattern', 'bottom_surface_pattern', 'wall_generator', 'ensure_vertical_shell_thickness', 'outer_wall_speed', 'top_surface_speed', 'initial_layer_speed'];
const DEFAULT_PRINT_SETTINGS = {
  wallLoops: 2, infillDensity: 100, topShellLayers: 0, bottomShellLayers: 0, solidPattern: 'zig-zag', topSurfacePattern: 'monotonicline',
  bottomSurfacePattern: 'monotonic', wallGenerator: 'arachne', verticalShell: 'enabled', outerSpeed: 100, topSpeed: 60, firstSpeed: 35
};
function applyPrintSettings(settings, ps) {
  const p = { ...DEFAULT_PRINT_SETTINGS, ...ps };
  const setArr = (k, v) => { settings[k] = Array.isArray(settings[k]) ? settings[k].map(() => String(v)) : String(v); };
  settings.wall_loops = String(Math.round(num(p.wallLoops, 2)));
  settings.sparse_infill_density = Math.max(0, Math.min(100, num(p.infillDensity, 100))) + '%';
  settings.sparse_infill_pattern = 'zig-zag'; // Bambu/Orca key for rectilinear; valid at 100 % density
  settings.top_shell_layers = String(Math.round(num(p.topShellLayers, 0)));
  settings.bottom_shell_layers = String(Math.round(num(p.bottomShellLayers, 0)));
  settings.internal_solid_infill_pattern = p.solidPattern;
  settings.top_surface_pattern = p.topSurfacePattern;
  settings.bottom_surface_pattern = p.bottomSurfacePattern;
  settings.wall_generator = p.wallGenerator;
  settings.ensure_vertical_shell_thickness = p.verticalShell;
  setArr('outer_wall_speed', num(p.outerSpeed, 100)); setArr('top_surface_speed', num(p.topSpeed, 60)); setArr('initial_layer_speed', num(p.firstSpeed, 35));
  return PRINT_SETTING_KEYS;
}

/* ------------------------------------------------------- project building */
function customGcodeXml(swaps, filById) {
  const rows = swaps.map(s => `<layer top_z="${fmt(s.topZ ?? s.z, 4)}" type="2" extruder="${s.toId}" color="${filById(s.toId)?.color || '#FFFFFF'}" extra="" gcode="tool_change"/>`);
  return `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n<plate>\n<plate_info id="1"/>\n${rows.join('\n')}${rows.length ? '\n' : ''}<mode value="MultiAsSingle"/>\n</plate>\n</custom_gcodes_per_layer>\n`;
}
/** Use the slicer's own layer top when HueForge's printed Z only differs by rounding. */
function swapTopZ(parsed, s) { const nz = nominalZ(parsed, s.layer); return Math.abs(nz - s.z) < 0.011 ? nz : s.z; }

function manifestFor(p, extra = {}) {
  const fil = p.parsed.filaments;
  return {
    schema: 'hueforge-workbench/2', app_version: VERSION, project: p.name,
    source: { stl: p.stlName || null, description: p.descName || null },
    layer_height: p.parsed.layer, first_layer_height: p.parsed.first,
    filaments: fil.map(f => ({ slot: f.id, name: f.name, color: f.color, color_from_file: !f.colorGuessed, transmission_distance: f.td })),
    starting_slot: p.resolved.start?.id || null,
    swaps: p.resolved.swaps.map(s => ({ sequence: s.sequence, layer: s.layer, z_mm: s.z, top_z_written: swapTopZ(p.parsed, s), from_slot: s.fromId, to_slot: s.toId, to: s.toName, redundant: s.redundant })),
    geometry: p.mesh ? { size_mm: p.mesh.size.map(v => +v.toFixed(4)), triangles: p.mesh.triangleCount, vertices: p.mesh.vertexCount } : null,
    ...extra
  };
}

/**
 * Build a Bambu Studio project (also opened natively by OrcaSlicer) from the bundled template.
 * opts: { thumbnail, thumbnailSmall (PNG bytes), applyPrintSettings, printSettings, recalcPurge, flushMultiplier, onProgress, log }
 */
async function buildProject3MF(p, tpl, opts = {}) {
  const log = opts.log || (() => {});
  const { parsed, resolved, mesh } = p;
  if (!mesh) throw new Error('The STL has not been loaded.');
  if (!resolved.start) throw new Error('The starting filament could not be resolved.');
  const N = parsed.filaments.length, T = tpl.slots;
  const filById = id => parsed.filaments.find(f => f.id === id);
  const settings = clone(tpl.settings);
  const notes = [];
  const neutral = opts.printerProfile !== 'p2s';
  const bed = neutral ? bedFromSize(opts.bed?.width, opts.bed?.depth) : tpl.bed;
  const ptpl = neutral ? { ...tpl, bed } : tpl;

  resizeFilamentSlots(settings, T, N);
  if (N > T) notes.push(`Project has ${N} filament slots; slots ${T + 1}–${N} reuse the PLA filament settings of slot ${T}.`);
  else if (N < T) notes.push(`Project trimmed to ${N} filament slot${N > 1 ? 's' : ''} (template has ${T}).`);
  const colours = parsed.filaments.map(f => f.color);
  settings.filament_colour = [...colours];
  if (Array.isArray(settings.filament_multi_colour)) settings.filament_multi_colour = [...colours];

  const matrixOk = Array.isArray(tpl.settings.flush_volumes_matrix) && tpl.settings.flush_volumes_matrix.length === T * T;
  const minPurge = tpl.flushMinimum ?? 110;
  if (opts.recalcPurge !== false || N !== T || !matrixOk) {
    settings.flush_volumes_matrix = computeFlushMatrix(colours, minPurge);
    notes.push(`Purge volumes recalculated for the HueForge colours (Bambu formula, ${minPurge} mm³ printer minimum).`);
  }
  if (opts.flushMultiplier !== undefined && opts.flushMultiplier !== null && opts.flushMultiplier !== '') {
    const fm = Math.max(0, Math.min(3, num(opts.flushMultiplier, tpl.flushMultiplier)));
    settings.flush_multiplier = (Array.isArray(settings.flush_multiplier) ? settings.flush_multiplier : ['1']).map(() => fmt(fm, 3));
  }

  settings.layer_height = fmt(parsed.layer, 4);
  settings.initial_layer_print_height = fmt(parsed.first, 4);
  const processKeys = ['layer_height', 'initial_layer_print_height'], printerKeys = [];
  const minLayer = num((settings.min_layer_height || [])[0], 0), maxLayer = num((settings.max_layer_height || [])[0], 0);
  const lowest = Math.min(parsed.layer, parsed.first), highest = Math.max(parsed.layer, parsed.first);
  if (minLayer && lowest < minLayer - 1e-9) { settings.min_layer_height = settings.min_layer_height.map(() => fmt(lowest, 4)); printerKeys.push('min_layer_height'); if (!neutral) notes.push(`Printer minimum layer height lowered from ${minLayer} to ${fmt(lowest, 4)} mm so the HueForge layers slice.`); }
  if (maxLayer && highest > maxLayer + 1e-9) { settings.max_layer_height = settings.max_layer_height.map(() => fmt(highest, 4)); printerKeys.push('max_layer_height'); if (!neutral) notes.push(`Printer maximum layer height raised to ${fmt(highest, 4)} mm.`); }
  if (opts.applyPrintSettings) { processKeys.push(...applyPrintSettings(settings, opts.printSettings || {})); notes.push('Workbench print settings applied instead of the template process values.'); }
  // Bambu Studio and OrcaSlicer reset any process/printer value that is not listed here back to the system preset on load.
  addDiffKeys(settings, 0, processKeys);
  if (printerKeys.length) addDiffKeys(settings, N + 1, printerKeys);

  const place = planPlacement(mesh, ptpl);
  if (Array.isArray(settings.wipe_tower_x)) settings.wipe_tower_x = settings.wipe_tower_x.map(() => fmt(place.towerX, 3)); else settings.wipe_tower_x = [fmt(place.towerX, 3)];
  if (Array.isArray(settings.wipe_tower_y)) settings.wipe_tower_y = settings.wipe_tower_y.map(() => fmt(place.towerY, 3)); else settings.wipe_tower_y = [fmt(place.towerY, 3)];
  if (place.shifted) notes.push(`Model moved ${fmt(Math.hypot(place.x - bed.cx, place.y - bed.cy), 1)} mm from bed centre to make room for the prime tower.`);
  if (place.towerMoved) notes.push(`Prime tower moved to X ${fmt(place.towerX, 1)}, Y ${fmt(place.towerY, 1)} to clear the model.`);
  notes.push(...place.warnings);
  if (neutral) {
    neutraliseSettings(settings, parsed, bed);
    notes.unshift(`No printer profile: the project opens with a placeholder printer called "${PLACEHOLDER_PRINTER}". Choose your printer in the slicer; the process and filament settings, colours and filament changes stay.`);
    if (minLayer && lowest < minLayer - 1e-9) notes.push(`If your own printer profile's minimum layer height is above ${fmt(lowest, 3)} mm, lower it in the slicer so the HueForge layers slice.`);
  }

  const parts = new Map(tpl.parts);
  const H = mesh.size[2];
  let main = dec.decode(parts.get('3D/3dmodel.model'));
  const today = new Date().toISOString().slice(0, 10), title = xmlEscape(p.name);
  main = main.replace(/(<metadata name="Title">)[\s\S]*?(<\/metadata>)/, (_, a, b) => a + title + b)
    .replace(/<metadata name="Title"\/>/, () => `<metadata name="Title">${title}</metadata>`)
    .replace(/(<metadata name="(?:CreationDate|ModificationDate)">)[\s\S]*?(<\/metadata>)/g, (_, a, b) => a + today + b)
    .replace(/(<item\b[^>]*\btransform=")[^"]+(")/, (_, a, b) => `${a}1 0 0 0 1 0 0 0 1 ${fmt(place.x, 6)} ${fmt(place.y, 6)} ${fmt(H / 2, 6)}${b}`);
  parts.set('3D/3dmodel.model', enc.encode(main));

  const objectTpl = dec.decode(parts.get('3D/Objects/object_1.model'));
  const ms = objectTpl.indexOf('<mesh>'), me = objectTpl.indexOf('</mesh>');
  if (ms < 0 || me < 0) throw new Error('The template object has no replaceable mesh.');
  const objPrefix = objectTpl.slice(0, ms), objSuffix = objectTpl.slice(me + 7);
  parts.delete('3D/Objects/object_1.model');

  parts.set('Metadata/project_settings.config', enc.encode(JSON.stringify(settings, null, 4)));

  let mcfg = dec.decode(parts.get('Metadata/model_settings.config'));
  mcfg = mcfg.replace(/(<metadata key="name" value=")[^"]*(")/g, (_, a, b) => a + title + b)
    .replace(/(<object id="\d+">\s*<metadata key="name" value="[^"]*"\/>\s*<metadata key="extruder" value=")\d+(")/, (_, a, b) => a + resolved.start.id + b)
    .replace(/face_count="\d+"/g, () => `face_count="${mesh.triangleCount}"`)
    .replace(/degenerate_facets="\d+"/g, () => `degenerate_facets="${mesh.degenerate}"`)
    .replace(/(<metadata key="filament_maps" value=")[^"]*(")/, (_, a, b) => a + Array(N).fill('1').join(' ') + b)
    .replace(/(<metadata key="filament_volume_maps" value=")[^"]*(")/, (_, a, b) => a + Array(N).fill('0').join(' ') + b)
    .replace(/(<assemble_item\b[^>]*\binstance_id="0"[^>]*\btransform=")[^"]+(")/, (_, a, b) => `${a}1 0 0 0 1 0 0 0 1 ${fmt(place.x - bed.cx, 6)} ${fmt(place.y - bed.cy, 6)} ${fmt(H / 2, 6)}${b}`);
  parts.set('Metadata/model_settings.config', enc.encode(mcfg));

  const plate = clone(tpl.plate);
  plate.bbox_objects = plate.bbox_objects || [];
  for (const o of plate.bbox_objects) {
    if (String(o.name || '').toLowerCase() === 'wipe_tower') o.bbox = place.towerBox.map(v => +v.toFixed(5));
    else { o.bbox = place.box.map(v => +v.toFixed(5)); o.area = mesh.size[0] * mesh.size[1]; o.name = p.name; o.layer_height = parsed.layer; }
  }
  const boxes = plate.bbox_objects.map(o => o.bbox).filter(b => Array.isArray(b) && b.length === 4);
  if (boxes.length) plate.bbox_all = [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])), Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))];
  plate.filament_colors = [...colours]; plate.first_extruder = resolved.start.id - 1; plate.layer_height = parsed.layer;
  parts.set('Metadata/plate_1.json', enc.encode(JSON.stringify(plate)));

  const swapsOut = resolved.swaps.map(s => ({ ...s, topZ: swapTopZ(parsed, s) }));
  parts.set('Metadata/custom_gcode_per_layer.xml', enc.encode(customGcodeXml(swapsOut, filById)));

  if (opts.thumbnail) for (const n of ['Metadata/plate_1.png', 'Metadata/plate_no_light_1.png', 'Metadata/top_1.png', 'Metadata/pick_1.png']) if (parts.has(n)) parts.set(n, opts.thumbnail);
  if (opts.thumbnailSmall && parts.has('Metadata/plate_1_small.png')) parts.set('Metadata/plate_1_small.png', opts.thumbnailSmall);

  let types = dec.decode(parts.get('[Content_Types].xml'));
  for (const [ext, ct] of [['json', 'application/json'], ['config', 'text/xml'], ['xml', 'application/xml']]) if (!new RegExp(`Extension="${ext}"`, 'i').test(types)) types = types.replace('</Types>', ` <Default Extension="${ext}" ContentType="${ct}"/>\n</Types>`);
  parts.set('[Content_Types].xml', enc.encode(types));

  const manifest = manifestFor(p, {
    target: opts.target || 'project', printer_profile: neutral ? 'none (placeholder: ' + PLACEHOLDER_PRINTER + ')' : tpl.printer,
    bed_mm: [bed.width, bed.height], template: { process: tpl.process, bambu_studio_version: tpl.version },
    placement: { model_centre_xy_mm: [+place.x.toFixed(3), +place.y.toFixed(3)], prime_tower_xy_mm: [+place.towerX.toFixed(3), +place.towerY.toFixed(3)] },
    settings_written: { layer_height: settings.layer_height, initial_layer_print_height: settings.initial_layer_print_height, flush_multiplier: settings.flush_multiplier, printer_settings_id: settings.printer_settings_id, print_settings_id: settings.print_settings_id, different_settings_to_system: settings.different_settings_to_system || null },
    notes
  });
  parts.set('Metadata/hueforge_swaps.json', enc.encode(JSON.stringify(manifest, null, 2)));

  const zip = new ZipWriter();
  const order = ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model', '3D/_rels/3dmodel.model.rels'];
  for (const n of order) await zip.add(n, parts.get(n), true);
  log('INFO', `Writing mesh: ${mesh.vertexCount.toLocaleString()} vertices, ${mesh.triangleCount.toLocaleString()} triangles.`);
  const off = [mesh.size[0] / 2, mesh.size[1] / 2, mesh.size[2] / 2];
  const meshEntry = await zip.add('3D/Objects/object_1.model', wrapChunks(objPrefix, meshXmlChunks(mesh, off, opts.onProgress), objSuffix), true);
  for (const [n, data] of parts) if (!order.includes(n)) await zip.add(n, data, !/\.png$/i.test(n));
  return { blob: zip.finish(), notes, settings, manifest, placement: place, meshEntry, neutral };
}

/** Plain core-3MF: geometry only plus the swap manifest. No slicer-native swaps. */
async function buildPlain3MF(p, opts = {}) {
  const { mesh } = p;
  if (!mesh) throw new Error('The STL has not been loaded.');
  const types = '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n <Default Extension="png" ContentType="image/png"/>\n <Default Extension="json" ContentType="application/json"/>\n</Types>\n';
  const rels = '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
    (opts.thumbnail ? '\n <Relationship Target="/Metadata/thumbnail.png" Id="rel1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>' : '') + '\n</Relationships>\n';
  const head = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n <metadata name="Application">HueForge 3MF Workbench ${VERSION}</metadata>\n <metadata name="Title">${xmlEscape(p.name)}</metadata>\n <resources>\n  <object id="1" type="model" name="${xmlEscape(p.name)}">`;
  const tail = `</object>\n </resources>\n <build>\n  <item objectid="1"/>\n </build>\n</model>\n`;
  const zip = new ZipWriter();
  await zip.add('[Content_Types].xml', types); await zip.add('_rels/.rels', rels);
  const meshEntry = await zip.add('3D/3dmodel.model', wrapChunks(head, meshXmlChunks(mesh, [0, 0, 0], opts.onProgress), tail), true);
  if (opts.thumbnail) await zip.add('Metadata/thumbnail.png', opts.thumbnail, false);
  const manifest = manifestFor(p, { target: 'plain', notes: ['Geometry only. The swap schedule is documented here but no slicer will apply it automatically.'] });
  await zip.add('Metadata/hueforge_swaps.json', JSON.stringify(manifest, null, 2));
  return { blob: zip.finish(), notes: manifest.notes, manifest, meshEntry };
}

/* --------------------------------------------------- package verification */
function countTag(text, tag) { let n = 0, i = 0; const t = '<' + tag + ' '; while ((i = text.indexOf(t, i)) !== -1) { n++; i += t.length; } return n; }
/** Re-open a generated package and check that what the slicer will read matches the project. */
async function verifyPackage(blob, p, tpl, target) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const zip = readZip(bytes), checks = [], fail = msg => { throw new Error(msg); };
  const read = async n => { const part = zip.get(n); if (!part) fail(`Package is missing ${n}.`); return dec.decode(await inflatePart(part)); };
  for (const n of ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model', 'Metadata/hueforge_swaps.json']) if (!zip.has(n)) fail(`Package is missing ${n}.`);
  for (const [name, part] of zip) { if (part.usize < 4096 * 1024) { const data = await inflatePart(part); if (crc32(data) !== part.crc) fail(`CRC mismatch in ${name}.`); } }
  checks.push('ZIP structure and CRCs');
  const N = p.parsed.filaments.length;
  const meshName = target === 'plain' ? '3D/3dmodel.model' : '3D/Objects/object_1.model';
  const meshPart = zip.get(meshName);
  if (!meshPart) fail(`Package is missing ${meshName}.`);
  if (meshPart.usize < 64 * 1024 * 1024) {
    const t = await read(meshName);
    const nv = countTag(t, 'vertex'), nt = countTag(t, 'triangle');
    if (nv !== p.mesh.vertexCount || nt !== p.mesh.triangleCount) fail(`Mesh count mismatch: ${nv}/${nt}, expected ${p.mesh.vertexCount}/${p.mesh.triangleCount}.`);
    checks.push('mesh vertex/triangle counts');
  } else checks.push('mesh written (too large to re-count in memory)');
  if (target !== 'plain') {
    const main = await read('3D/3dmodel.model');
    if (!main.includes('/3D/Objects/object_1.model')) fail('Main model does not reference the object mesh.');
    const g = await read('Metadata/custom_gcode_per_layer.xml');
    const layers = [...g.matchAll(/<layer top_z="([\d.]+)" type="2" extruder="(\d+)"/g)];
    if (layers.length !== p.resolved.swaps.length) fail(`Filament-change count mismatch: ${layers.length} written, ${p.resolved.swaps.length} expected.`);
    for (const l of layers) if (+l[2] < 1 || +l[2] > N) fail(`Filament change refers to slot ${l[2]}, outside 1–${N}.`);
    checks.push(`${layers.length} filament changes`);
    const s = JSON.parse(await read('Metadata/project_settings.config'));
    if (s.filament_colour.length !== N) fail('filament_colour does not have one entry per slot.');
    const T = tpl.slots;
    for (const [k, block] of perFilamentKeys(tpl.settings, T)) if (!Array.isArray(s[k]) || s[k].length !== block * N) fail(`${k} has ${s[k]?.length} values, expected ${block * N}.`);
    if (s.flush_volumes_matrix.length !== N * N) fail('Purge matrix is not N × N.');
    const neutral = s.printer_settings_id === PLACEHOLDER_PRINTER;
    if (neutral) {
      const left = PRINTER_PROFILE_KEYS.filter(k => !NEUTRAL_KEEP.has(k) && k in s);
      if (left.length) fail(`Printer-profile settings left in a printer-neutral project: ${left.slice(0, 5).join(', ')}.`);
      for (const k of IDENTITY_KEYS) if (k in s) fail(`${k} must not be in a printer-neutral project.`);
      if (!Array.isArray(s.filament_settings_id) || s.filament_settings_id.length !== N) fail('filament_settings_id does not name every slot.');
      checks.push('no printer profile (placeholder printer)');
    } else {
      if (s.different_settings_to_system.length !== N + 2) fail('different_settings_to_system has the wrong length.');
      for (const k of ['layer_height', 'initial_layer_print_height']) if (!s.different_settings_to_system[0].split(';').includes(k)) fail(`${k} is not flagged as a project override.`);
      checks.push('P2S profile with flagged overrides');
    }
    if (!filamentVariantsValid(s)) fail('Filament variant arrays do not cover every slot (the slicer would reject the settings).');
    if (Math.abs(+s.layer_height - p.parsed.layer) > 1e-6 || Math.abs(+s.initial_layer_print_height - p.parsed.first) > 1e-6) fail('Layer heights do not match HueForge.');
    if (Array.isArray(s.filament_self_index) && Array.isArray(s.filament_extruder_variant) && s.filament_self_index.length !== s.filament_extruder_variant.length) fail('filament_self_index and filament_extruder_variant lengths differ.');
    checks.push('project settings arrays sized for ' + N + ' slots');
    const mc = await read('Metadata/model_settings.config');
    const fm = (mc.match(/key="filament_maps" value="([^"]*)"/) || [])[1];
    if (fm !== undefined && fm.trim().split(/\s+/).length !== N) fail('filament_maps does not list every slot.');
    const ex = (mc.match(/<metadata key="extruder" value="(\d+)"/) || [])[1];
    if (ex && +ex !== p.resolved.start.id) fail('Object starting filament is wrong.');
    checks.push('model settings');
    if (typeof DOMParser !== 'undefined') {
      for (const n of ['3D/3dmodel.model', 'Metadata/model_settings.config', 'Metadata/custom_gcode_per_layer.xml', '[Content_Types].xml', '_rels/.rels']) {
        const doc = new DOMParser().parseFromString(await read(n), 'application/xml');
        if (doc.getElementsByTagName('parsererror').length) fail(`${n} is not well-formed XML.`);
      }
      checks.push('XML well-formed');
    }
  }
  return { bytes: bytes.length, entries: zip.size, checks, meshBytes: meshPart.usize };
}

/* ---------------------------------------------------------------- report */
function makeReport(p, extra = {}) {
  return {
    app: 'HueForge 3MF Workbench', version: VERSION, created: new Date().toISOString(), project: p.name,
    inputs: { stl: p.stlName || null, description: p.descName || null },
    hueforge: p.parsed ? { layer_height_mm: p.parsed.layer, first_layer_mm: p.parsed.first, declared_xy_mm: p.parsed.size, base_thickness_mm: p.parsed.baseThickness, actual_thickness_mm: p.parsed.actualThickness } : null,
    mapping: p.resolved ? p.resolved.resolutions.map(r => ({ label: r.label, slot: r.selectedId, status: r.status, note: r.note })) : null,
    stl: p.mesh ? { size_mm: p.mesh.size, triangles: p.mesh.triangleCount, vertices: p.mesh.vertexCount, binary: p.mesh.binary, degenerate: p.mesh.degenerate, open_edges: p.mesh.boundaryEdges, non_manifold_edges: p.mesh.nonManifoldEdges } : null,
    manifest: p.parsed && p.resolved ? manifestFor(p) : null,
    ...extra
  };
}

/* ------------------------------------------------------------- self-test */
const FIXTURE = `Project: test.hfp
Print at 100% infill with a layer height of 0.08mm with a base layer of 0.16mm

The Model is 40x30mm in size
The Base Thickness of 0.48mm
The Max allowed Thickness is 1.2mm and the Actual Thickness is 1.2mm

Filaments Used:
#000000 PLA BambuLab Basic Black Transmission Distance: 0.6
#0A2989 PLA BambuLab Basic Blue Transmission Distance: 4
#8BD5EE PLA BambuLab Matte Ice Blue Transmission Distance: 3.5
#FFFFFF PLA Default White Transmission Distance: 5
#FFFFFF PLA BambuLab Basic Jade White Transmission Distance: 3
Swap Instructions:
Start with Black
At layer #2 (0.24mm) swap to Black
At layer #5 (0.48mm) swap to Blue
At layer #8 (0.72mm) swap to Ice Blue
At layer #10 (0.88mm) swap to White
At layer #12 (1.04mm) swap to Jade White for the rest.`;

function boxSTL(w, d, h) {
  const v = [[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, h], [w, 0, h], [w, d, h], [0, d, h]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const buf = new ArrayBuffer(84 + f.length * 50), dv = new DataView(buf);
  dv.setUint32(80, f.length, true);
  f.forEach((t, i) => t.forEach((vi, j) => v[vi].forEach((c, k) => dv.setFloat32(84 + i * 50 + 12 + j * 12 + k * 4, c, true))));
  return buf;
}

async function selfTest(templateBytes) {
  const results = [], check = (name, ok, detail = '') => results.push({ name, pass: !!ok, detail });
  try {
    const parsed = parseDescription(FIXTURE);
    check('Parses layer heights, size, thickness', parsed.layer === 0.08 && parsed.first === 0.16 && parsed.size[0] === 40 && parsed.baseThickness === 0.48);
    check('Parses 5 filaments and 5 swaps', parsed.filaments.length === 5 && parsed.swaps.length === 5);
    const r = resolveProject(parsed, {});
    const slot = l => r.resolutions.find(x => x.label === l)?.selectedId;
    check('"Blue" and "Ice Blue" resolve to different slots', slot('Blue') === 2 && slot('Ice Blue') === 3, `Blue→${slot('Blue')}, Ice Blue→${slot('Ice Blue')}`);
    check('"White" and "Jade White" resolve to different slots', slot('White') === 4 && slot('Jade White') === 5, `White→${slot('White')}, Jade White→${slot('Jade White')}`);
    check('Same-filament swap kept and flagged', r.swaps.length === 5 && r.swaps[0].redundant);
    const noHex = parseDescription(FIXTURE.replace(/^#[0-9A-F]{6} /gim, ''));
    check('Filament lines without colour codes are accepted', noHex.filaments.length === 5 && noHex.filaments[0].colorGuessed && noHex.filaments[0].color === '#000000');
    const unknown = resolveProject({ ...parsed, start: 'Unlisted' }, {});
    check('Unmatched label falls back to slot 1', unknown.start?.id === 1 && unknown.resolutions[0].status === 'unmatched');
    const bands = buildBands(parsed, r, 1.2);
    check('Colour bands follow swap layers', bands.length === 6 && Math.abs(bands[2].z0 - 0.4) < 1e-9 && bands[2].filId === 2);
    check('Layer Z formula', Math.abs(nominalZ(parsed, 12) - 1.04) < 1e-9);
    const tplSettingsCols = ['#070409', '#319FFF', '#FB0A09', '#FEFDED'];
    const expected = [0, 581, 508, 665, 217, 0, 346, 564, 204, 515, 0, 666, 198, 329, 351, 0];
    const got = computeFlushMatrix(tplSettingsCols, 110).map(Number);
    check('Purge formula reproduces Bambu Studio\'s template matrix', got.every((v, i) => v === expected[i]), got.join(','));
    if (templateBytes) {
      const tpl = await loadTemplate(templateBytes);
      check('Template loads', tpl.slots === 4 && tpl.flushMinimum === 110, `${tpl.printer}, ${tpl.slots} slots, min purge ${tpl.flushMinimum}`);
      for (const N of [2, 4, 7]) {
        const s = clone(tpl.settings); resizeFilamentSlots(s, tpl.slots, N);
        const bad = perFilamentKeys(tpl.settings, tpl.slots).filter(([k, b]) => s[k].length !== b * N).map(([k]) => k);
        check(`Template resizes to ${N} slots`, !bad.length && s.different_settings_to_system.length === N + 2 && s.filament_self_index.length === s.filament_extruder_variant.length, bad.join(', '));
      }
      const mesh = parseSTL(boxSTL(40, 30, 1.2));
      check('STL parser de-duplicates vertices', mesh.vertexCount === 8 && mesh.triangleCount === 12 && mesh.boundaryEdges === 0);
      const p = { name: 'selftest', parsed, resolved: r, mesh, stlName: 'selftest.stl', descName: 'selftest_describe.txt' };
      const built = await buildProject3MF(p, tpl, { recalcPurge: true });
      const v = await verifyPackage(built.blob, p, tpl, 'project');
      check('Printer-neutral 3MF builds and verifies', v.checks.includes('no printer profile (placeholder printer)') && built.settings.printer_settings_id === PLACEHOLDER_PRINTER && !('machine_start_gcode' in built.settings), v.checks.join('; '));
      const builtP2S = await buildProject3MF(p, tpl, { recalcPurge: true, printerProfile: 'p2s' });
      const v3 = await verifyPackage(builtP2S.blob, p, tpl, 'project');
      check('Optional P2S-profile 3MF builds and verifies', v3.checks.includes('P2S profile with flagged overrides') && builtP2S.settings.printer_settings_id === tpl.printer, v3.checks.join('; '));
      const plain = await buildPlain3MF(p);
      const v2 = await verifyPackage(plain.blob, p, tpl, 'plain');
      check('Plain 3MF builds and verifies', v2.checks.length >= 2);
    }
  } catch (e) { check('Self-test crashed', false, e.message); }
  return results;
}

return {
  VERSION, parseDescription, resolveProject, buildBands, nominalZ, parseSTL, heightField, shadeHeightField, hexRgb,
  validateProject, loadTemplate, buildProject3MF, buildPlain3MF, verifyPackage, makeReport, selfTest,
  computeFlushMatrix, flushRaw, inferFlushMinimum, resizeFilamentSlots, perFilamentKeys, planPlacement, readZip, inflatePart,
  base64ToBytes, xmlEscape, fmt, num, norm, DEFAULT_PRINT_SETTINGS, ZipWriter, crc32, swapTopZ, boxSTL,
  neutraliseSettings, bedFromSize, PLACEHOLDER_PRINTER, PRINTER_PROFILE_KEYS, filamentVariantsValid
};
});

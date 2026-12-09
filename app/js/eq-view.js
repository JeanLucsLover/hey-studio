// The EQ display. How you work it is modelled on FabFilter Pro-Q 4 (our own code and drawing):
//   double-click (or click, when nothing is selected) the display: add a band, its shape picked by where you click
//   (far left: low cut, far right: high cut, bottom: notch); drag the curve itself to add a bell (a shelf at the ends)
//   drag a dot: frequency and gain (cuts, notches: frequency and width) · Shift: fine · Ctrl: width · Alt: one direction
//   wheel over a dot: width (cuts: slope) · Ctrl+wheel: gain · Shift: fine
//   Alt-click a dot: bypass · Ctrl+Alt-click: next shape · Alt+Shift-click: next slope · double-click a dot: type values
//   drag the background: select several · Ctrl-click: add to the selection · Shift-click: a run of bands
//   rest the mouse on the spectrum line: its peaks light up; drag one to make a bell there (Spectrum Grab)
//   the band bar under a selected band: bypass, shape, slope, frequency / gain / width (drag, wheel or type),
//   previous / next band, Solo (hold to listen to just what that band touches, drag to move it), delete
//   keys (display focused): arrows move the selected bands, Delete removes them, Esc deselects, Ctrl+A selects all
import { bandNodes, cleanBand, EQ, shapeOf, SR } from './plugins.js';
import { GRID, gridFreq } from './spectrum.js';

const C = {
  bg: '#101216', grid: '#232831', zero: '#3a4150', text: '#8b93a1', curve: '#f4f6fa',
  pre: 'rgba(139,147,161,0.14)', preLine: 'rgba(139,147,161,0.42)', post: 'rgba(235,240,248,0.55)', live: 'rgba(76,194,255,0.85)',
};
const BAND_COLORS = ['#ff7b72', '#ffb454', '#e6d25a', '#7bd88f', '#3fc7b4', '#4cc2ff', '#8a9bff', '#c38bff', '#ff7eb6', '#ff9e64'];
export const bandColor = (i) => BAND_COLORS[i % BAND_COLORS.length];
const RANGES = [3, 6, 12, 30];
const SQ = 0.7071;
const LIVE_OFFSET = 9; // the analyser's dB sit about this far below the line average's
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const { FMIN, FMAX } = EQ;

export const fmtHz = (f) => (f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 1 : 2) + ' kHz' : f.toFixed(f < 100 ? 1 : 0) + ' Hz');
const fmtDb = (g) => (g > 0 ? '+' : g < 0 ? '−' : '') + Math.abs(g).toFixed(1) + ' dB';
export function noteOf(f) {
  const n = 69 + 12 * Math.log2(f / 440), r = Math.round(n), c = Math.round((n - r) * 100);
  return NOTE[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1) + (c ? ` ${c > 0 ? '+' : '−'}${Math.abs(c)}¢` : '');
}
/** "2k", "2.5 kHz", "440", "A4", "C#2", "Bb3" -> Hz (NaN if it isn't one). */
export function parseHz(s) {
  s = String(s).trim().toLowerCase().replace(/\s+/g, '');
  const m = /^([a-g])([#b]?)(-?\d)$/.exec(s);
  if (m) {
    const k = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
    return 440 * Math.pow(2, ((+m[3] + 1) * 12 + k - 69) / 12);
  }
  const k = /^(\d*\.?\d+)(k|khz|hz)?$/.exec(s);
  return k ? +k[1] * (k[2] === 'k' || k[2] === 'khz' ? 1000 : 1) : NaN;
}
const parseNum = (s) => parseFloat(String(s).replace('−', '-').replace(/[^\d.+-]/g, ''));

const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const tidy = (b) => cleanBand({ ...b, f: +b.f.toPrecision(4), g: Math.round(b.g * 100) / 100, q: b.q === SQ ? SQ : +b.q.toPrecision(3) });
const isCut = (b) => shapeOf(b.shape).cut;
const usesGain = (b) => !!shapeOf(b.shape).gain;
const usesQ = (b) => !(isCut(b) && b.slope === 6);

/** What you hear when a band is soloed: the part of the sound the band works on. */
function soloSpec(b) {
  if (b.shape === 'lowcut' || b.shape === 'lowshelf') return { type: 'lowpass', f: b.f, q: 0 }; // Q in dB here
  if (b.shape === 'highcut' || b.shape === 'highshelf') return { type: 'highpass', f: b.f, q: 0 };
  return { type: 'bandpass', f: b.f, q: b.shape === 'tilt' ? 0.5 : b.q };
}
/** A band-pass's edges (Hz) for a Q, to shade what a solo lets through. */
function soloEdges(s) {
  if (s.type === 'lowpass') return [FMIN, s.f];
  if (s.type === 'highpass') return [s.f, FMAX];
  const oct = (2 / Math.LN2) * Math.asinh(1 / (2 * s.q));
  return [s.f * Math.pow(2, -oct / 2), s.f * Math.pow(2, oct / 2)];
}

let oc = null; // an OfflineAudioContext only used to ask filters for their curves
function dbResponse(nodes, freqs, out = new Float32Array(freqs.length)) {
  const mag = new Float32Array(freqs.length), ph = new Float32Array(freqs.length);
  for (const n of nodes) {
    n.getFrequencyResponse(freqs, mag, ph);
    for (let i = 0; i < freqs.length; i++) out[i] += 20 * Math.log10(mag[i] + 1e-12);
  }
  return out;
}
const GRID_F = Float32Array.from({ length: GRID }, (_, i) => gridFreq(i));

const memo = new Map(); // module id -> {sel, primary}: the selection survives the panel being rebuilt
let gesture = 0; // numbers undo steps: one per drag, click or typed value

/**
 * Put the EQ display into wrap.
 * @param {{edit:(key:string, what:string, fn:(p:object)=>void)=>void, done:()=>void, note:(t:string)=>void,
 *   spectrum:()=>Float32Array|null, live:()=>Float32Array|null, solo:(spec:object|null)=>void}} o
 *   edit changes the settings (same key = same undo step), done = a gesture ended
 * @returns {(() => void) & {destroy: () => void, live: true}} redraw
 */
export function mountEQ(wrap, mod, o) {
  oc ??= new OfflineAudioContext(1, 1, SR);
  const st = memo.get(mod.id) ?? { sel: new Set(), primary: -1 };
  memo.set(mod.id, st);
  const bands = () => mod.p.bands;
  const fixSel = () => {
    const n = bands().length;
    st.sel = new Set([...st.sel].filter((i) => i < n));
    if (!(st.primary < n) || (st.primary >= 0 && !st.sel.has(st.primary))) st.primary = st.sel.size ? Math.max(...st.sel) : -1;
  };
  fixSel();

  const cv = el('canvas', { className: 'view', tabIndex: 0 });
  cv.setAttribute('aria-label', 'EQ display. Double-click to add a band. With a band selected: arrows move it, Delete removes it, Esc deselects.');
  const rangeSel = el('select', { className: 'eqrange', title: 'How far up and down the EQ scale goes (it grows by itself when a band needs more)' },
    ...RANGES.map((r) => el('option', { value: r, textContent: `±${r} dB` })));
  const chosenRange = () => +(localStorage.getItem('hey.eq.range') ?? 12);
  rangeSel.value = chosenRange();
  rangeSel.onchange = () => { localStorage.setItem('hey.eq.range', rangeSel.value); rangeSel.blur(); draw(); };
  const bar = el('div', { className: 'eqbar', hidden: true });
  const box = el('div', { className: 'viewbox eq' }, cv, rangeSel, bar);
  wrap.replaceChildren(box, el('p', {
    className: 'eqhint dim small',
    innerHTML: '<b>Double-click</b> to add a band · <b>drag</b> a dot (<kbd>Shift</kbd> fine, <kbd>Ctrl</kbd> width, <kbd>Alt</kbd> one direction) · '
      + '<b>wheel</b>: width (<kbd>Ctrl</kbd>: gain) · <b>Alt-click</b>: bypass · <b>Ctrl+Alt-click</b>: shape · '
      + '<b>drag the background</b> to select several · rest on the spectrum to grab a peak · <kbd>Del</kbd> removes',
  }));

  // ---------- geometry (device pixels) ----------
  let G = null;
  function geo() {
    const dpr = globalThis.devicePixelRatio || 1, r = cv.getBoundingClientRect();
    const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const plotH = H - 18 * dpr, cy = plotH / 2;
    let need = 0;
    for (const b of bands()) if (usesGain(b)) need = Math.max(need, Math.abs(b.g));
    const range = RANGES.find((x) => x >= Math.max(chosenRange(), need - 0.01)) ?? 30;
    const ys = (plotH / 2 - 10 * dpr) / range;
    return {
      dpr, W, H, plotH, cy, range,
      x: (f) => (Math.log(f / FMIN) / Math.log(FMAX / FMIN)) * W,
      f: (x) => FMIN * Math.pow(FMAX / FMIN, x / W),
      y: (d) => cy - clamp(d, -range * 1.08, range * 1.08) * ys,
      d: (y) => (cy - y) / ys,
      ys,
    };
  }
  const pos = (e) => {
    const r = cv.getBoundingClientRect(), dpr = globalThis.devicePixelRatio || 1;
    return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr };
  };

  // ---------- curves (cached until the bands or the width change) ----------
  let cache = { key: '' };
  function curves(g) {
    const key = JSON.stringify(bands()) + '|' + g.W;
    if (cache.key === key) return cache;
    const fx = Float32Array.from({ length: g.W }, (_, i) => g.f(i));
    const per = bands().map((b) => dbResponse(bandNodes(oc, { ...b, on: true }), fx));
    const total = new Float32Array(g.W), totalGrid = new Float32Array(GRID);
    bands().forEach((b, i) => {
      if (!b.on) return;
      for (let k = 0; k < g.W; k++) total[k] += per[i][k];
      dbResponse(bandNodes(oc, b), GRID_F, totalGrid);
    });
    const dots = bands().map((b) => {
      let d = 0;
      if (b.shape === 'bell') d = b.g;
      else if (usesGain(b)) d = b.g / 2;
      else if (isCut(b)) d = dbResponse(bandNodes(oc, { ...b, on: true }), Float32Array.of(b.f))[0];
      return d;
    });
    cache = { key, per, total, totalGrid, dots };
    return cache;
  }
  const dotXY = (g, c, i) => ({ x: g.x(bands()[i].f), y: g.y(c.dots[i]) });

  // ---------- spectrum scale ----------
  let specScale = { pre: null, top: 0 };
  function specY(g, pre) {
    if (specScale.pre !== pre) {
      let mx = -200;
      for (const v of pre) mx = Math.max(mx, v);
      specScale = { pre, top: Math.ceil((mx + 14) / 6) * 6 };
    }
    const top = specScale.top;
    return (db) => clamp(((top - db) / 90) * g.plotH, 0, g.plotH);
  }
  const postOf = (pre, c) => pre.map((v, i) => v + c.totalGrid[i]);

  // Spectrum Grab: the clear peaks of the spectrum after the EQ
  let peakCache = { key: null, list: [] };
  function peaks(post) {
    if (peakCache.key === post) return peakCache.list;
    const found = [];
    for (let i = 8; i < GRID - 8; i++) {
      const f = gridFreq(i);
      if (f < 60 || f > 16000) continue;
      let top = true;
      for (let k = i - 6; k <= i + 6 && top; k++) if (post[k] > post[i]) top = false;
      if (!top) continue;
      let lo = Infinity;
      for (let k = Math.max(0, i - 20); k <= Math.min(GRID - 1, i + 20); k++) lo = Math.min(lo, post[k]);
      const prom = post[i] - lo;
      if (prom < 3) continue;
      let a = i, b = i; // width where it is 3 dB down: the Q of the bell it makes
      while (a > 0 && post[a] > post[i] - 3) a--;
      while (b < GRID - 1 && post[b] > post[i] - 3) b++;
      const bw = Math.log2(gridFreq(b) / gridFreq(a));
      found.push({ i, f, prom, q: clamp(1 / (2 * Math.sinh((Math.LN2 / 2) * Math.max(bw, 0.05))), 1, 12) });
    }
    found.sort((p, q) => q.prom - p.prom);
    const list = [];
    for (const p of found) if (list.length < 6 && list.every((x) => Math.abs(x.i - p.i) > 14)) list.push(p);
    peakCache = { key: post, list };
    return list;
  }

  // ---------- state of the pointer ----------
  let hover = null; // {x, y, dot, nearCurve}
  let act = null; // what the pointer is doing
  let grab = { on: false, since: 0, timer: 0 };
  let soloIdx = -1, latched = false, soloKey = '';
  let justCreated = 0, doneTimer = 0;

  const ed = (key, what, fn) => {
    o.edit(key, what, fn);
    if (soloIdx >= 0 && bands()[soloIdx]) o.solo(soloSpec(bands()[soloIdx]));
  };
  const doneSoon = () => { clearTimeout(doneTimer); doneTimer = setTimeout(o.done, 400); };
  const setBand = (i, patch, key, what) => ed(key, what, (p) => { p.bands[i] = tidy({ ...p.bands[i], ...patch }); });
  const select = (ids, primary = ids.at(-1) ?? -1) => { st.sel = new Set(ids); st.primary = primary; };

  function addBand(b, key = `act:${++gesture}`) {
    if (bands().length >= EQ.MAX_BANDS) { o.note(`An EQ can have up to ${EQ.MAX_BANDS} bands.`); return -1; }
    let idx = -1;
    ed(key, `Added an EQ band (${shapeOf(b.shape).l.toLowerCase()})`, (p) => { p.bands.push(tidy(b)); idx = p.bands.length - 1; });
    select([idx]);
    justCreated = performance.now();
    return idx;
  }
  function removeSel() {
    const idx = [...st.sel].sort((a, b) => b - a);
    if (!idx.length) return;
    stopSolo();
    ed(`act:${++gesture}`, idx.length > 1 ? `Removed ${idx.length} EQ bands` : 'Removed an EQ band', (p) => { for (const i of idx) p.bands.splice(i, 1); });
    select([]);
    o.done();
  }
  function toggleBypass(ids) {
    const on = !ids.every((i) => bands()[i].on);
    ed(`act:${++gesture}`, on ? 'Turned an EQ band back on' : 'Bypassed an EQ band', (p) => { for (const i of ids) p.bands[i] = { ...p.bands[i], on }; });
    o.done();
  }
  function nextShape(i) {
    const k = EQ.SHAPES.findIndex((s) => s.k === bands()[i].shape), s = EQ.SHAPES[(k + 1) % EQ.SHAPES.length];
    setShape(i, s.k);
  }
  function setShape(i, k) {
    const b = bands()[i], plain = k !== 'bell' && k !== 'notch' && k !== 'bandpass';
    const q = plain === (b.shape !== 'bell' && b.shape !== 'notch' && b.shape !== 'bandpass') ? b.q : plain ? SQ : 1;
    setBand(i, { shape: k, q, slope: shapeOf(k).cut && !isCut(b) ? 12 : b.slope }, `act:${++gesture}`, `EQ band ${i + 1}: ${shapeOf(k).l.toLowerCase()}`);
    o.done();
  }
  function stepSlope(i, d) {
    const k = EQ.SLOPES.indexOf(bands()[i].slope), s = EQ.SLOPES[clamp(k + d, 0, EQ.SLOPES.length - 1)];
    setBand(i, { slope: s }, `slope:${i}`, `EQ band ${i + 1} slope`);
  }
  function startSolo(i) {
    soloIdx = i;
    latched = false;
    o.solo(soloSpec(bands()[i]));
    draw();
  }
  function stopSolo() {
    if (soloIdx < 0) return;
    soloIdx = -1;
    latched = false;
    o.solo(null);
    draw();
  }

  // ---------- hit tests ----------
  function dotAt(g, c, p) {
    let best = -1, bd = 12 * g.dpr;
    for (let i = bands().length - 1; i >= 0; i--) {
      const d = dotXY(g, c, i), dist = Math.hypot(d.x - p.x, d.y - p.y);
      if (dist < bd) { bd = dist; best = i; }
    }
    return best;
  }
  const nearCurve = (g, c, p) => p.y < g.plotH && Math.abs(g.y(c.total[clamp(Math.round(p.x), 0, g.W - 1)]) - p.y) < 7 * g.dpr;
  function newBandAt(g, p, onCurve) {
    const f = clamp(g.f(p.x), FMIN, FMAX);
    if (onCurve) return { shape: p.x < g.W * 0.06 ? 'lowshelf' : p.x > g.W * 0.94 ? 'highshelf' : 'bell', f, g: 0, q: p.x < g.W * 0.06 || p.x > g.W * 0.94 ? SQ : 1 };
    if (p.x < g.W * 0.04) return { shape: 'lowcut', f: Math.max(f, 30), slope: 12, q: SQ };
    if (p.x > g.W * 0.96) return { shape: 'highcut', f: Math.min(f, 16000), slope: 12, q: SQ };
    if (p.y > g.plotH * 0.88) return { shape: 'notch', f, q: 4 };
    return { shape: 'bell', f, g: clamp(g.d(p.y), -EQ.GMAX, EQ.GMAX), q: 1 };
  }

  // ---------- drawing ----------
  function draw() {
    if (!cv.isConnected) return;
    fixSel();
    const g = (G = geo()), c = curves(g), cx = cv.getContext('2d'), { dpr, W, H, plotH } = g;
    cx.setTransform(1, 0, 0, 1, 0, 0);
    cx.fillStyle = C.bg;
    cx.fillRect(0, 0, W, H);
    cx.font = Math.round(10 * dpr) + 'px Segoe UI, sans-serif';
    cx.textBaseline = 'top';
    // grid
    cx.lineWidth = 1;
    for (const f of [20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 20000]) {
      const x = Math.round(g.x(f)) + 0.5, major = [50, 100, 200, 500, 1000, 2000, 5000, 10000].includes(f);
      cx.strokeStyle = major ? '#2b313b' : '#1b1f26';
      cx.beginPath(); cx.moveTo(x, 0); cx.lineTo(x, plotH); cx.stroke();
      if (major) { cx.fillStyle = C.text; cx.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), x + 3 * dpr, plotH + 3 * dpr); }
    }
    const step = g.range <= 3 ? 1 : g.range <= 6 ? 2 : g.range <= 12 ? 3 : 6;
    for (let d = -g.range; d <= g.range + 1e-9; d += step) {
      const y = Math.round(g.y(d)) + 0.5;
      cx.strokeStyle = d === 0 ? C.zero : C.grid;
      cx.beginPath(); cx.moveTo(0, y); cx.lineTo(W, y); cx.stroke();
      if (d) { cx.fillStyle = C.text; cx.fillText((d > 0 ? '+' : '') + d, 4 * dpr, y + 2 * dpr); }
    }
    // spectrums
    const pre = o.spectrum(), liveNow = o.live();
    let post = null, sy = null;
    if (pre) {
      sy = specY(g, pre);
      post = postOf(pre, c);
      const xs = (i) => g.x(gridFreq(i));
      cx.beginPath();
      cx.moveTo(0, plotH);
      for (let i = 0; i < GRID; i++) cx.lineTo(xs(i), sy(pre[i]));
      cx.lineTo(W, plotH);
      cx.closePath();
      cx.fillStyle = C.pre;
      cx.fill();
      cx.strokeStyle = C.preLine;
      cx.stroke();
      cx.beginPath();
      for (let i = 0; i < GRID; i++) (i ? cx.lineTo : cx.moveTo).call(cx, xs(i), sy(post[i]));
      cx.strokeStyle = grab.on ? '#ffffff' : C.post;
      cx.lineWidth = grab.on ? 1.6 * dpr : 1;
      cx.stroke();
      cx.lineWidth = 1;
      if (liveNow) {
        cx.beginPath();
        for (let i = 0; i < GRID; i++) (i ? cx.lineTo : cx.moveTo).call(cx, xs(i), sy(liveNow[i] + LIVE_OFFSET));
        cx.strokeStyle = C.live;
        cx.stroke();
      }
    }
    // the solo region
    const dim = grab.on || soloIdx >= 0;
    if (soloIdx >= 0 && bands()[soloIdx]) {
      const [a, b] = soloEdges(soloSpec(bands()[soloIdx]));
      cx.fillStyle = 'rgba(0,0,0,0.45)';
      cx.fillRect(0, 0, g.x(a), plotH);
      cx.fillRect(g.x(b), 0, W - g.x(b), plotH);
      cx.fillStyle = bandColor(soloIdx) + '22';
      cx.fillRect(g.x(a), 0, g.x(b) - g.x(a), plotH);
    }
    // each band's own curve, filled in its colour
    bands().forEach((b, i) => {
      const sel = st.sel.has(i), hot = sel || hover?.dot === i || act?.idx?.includes(i);
      if (dim && i !== soloIdx) return;
      const r = c.per[i];
      cx.beginPath();
      cx.moveTo(0, g.cy);
      for (let k = 0; k < W; k++) cx.lineTo(k, g.y(r[k]));
      cx.lineTo(W, g.cy);
      cx.closePath();
      cx.fillStyle = bandColor(i) + (!b.on ? '10' : hot ? '40' : '1c');
      cx.fill();
      if (hot) {
        cx.beginPath();
        for (let k = 0; k < W; k++) { const y = g.y(r[k]); if (k) cx.lineTo(k, y); else cx.moveTo(k, y); }
        cx.strokeStyle = bandColor(i) + (b.on ? 'cc' : '66');
        cx.stroke();
      }
    });
    // what a click would add
    if (hover && !act && hover.dot < 0 && !grab.on && soloIdx < 0 && hover.y < plotH && bands().length < EQ.MAX_BANDS) {
      const nb = cleanBand(newBandAt(g, hover, hover.nearCurve));
      const r = dbResponse(bandNodes(oc, nb), Float32Array.from({ length: W }, (_, k) => g.f(k)));
      cx.setLineDash([4 * dpr, 4 * dpr]);
      cx.strokeStyle = 'rgba(255,255,255,0.35)';
      cx.beginPath();
      for (let k = 0; k < W; k++) {
        const y = g.y(r[k] + (hover.nearCurve ? c.total[k] : 0));
        if (k) cx.lineTo(k, y); else cx.moveTo(k, y);
      }
      cx.stroke();
      cx.setLineDash([]);
      if (hover.nearCurve) {
        cx.fillStyle = C.curve;
        cx.beginPath(); cx.arc(hover.x, g.y(c.total[clamp(Math.round(hover.x), 0, W - 1)]), 3.5 * dpr, 0, Math.PI * 2); cx.fill();
      }
    }
    // the EQ curve
    cx.beginPath();
    for (let k = 0; k < W; k++) { const y = g.y(c.total[k]); if (k) cx.lineTo(k, y); else cx.moveTo(k, y); }
    cx.strokeStyle = dim ? 'rgba(244,246,250,0.35)' : C.curve;
    cx.lineWidth = 2 * dpr;
    cx.stroke();
    cx.lineWidth = 1;
    // dots
    bands().forEach((b, i) => {
      const { x, y } = dotXY(g, c, i), sel = st.sel.has(i), r = (sel ? 8 : 7) * dpr;
      cx.globalAlpha = dim && i !== soloIdx ? 0.3 : 1;
      cx.beginPath();
      cx.arc(x, y, r, 0, Math.PI * 2);
      cx.fillStyle = b.on ? bandColor(i) : C.bg;
      cx.fill();
      cx.lineWidth = (sel ? 2.5 : 1.5) * dpr;
      cx.strokeStyle = sel ? '#ffffff' : b.on ? 'rgba(0,0,0,0.5)' : bandColor(i);
      cx.stroke();
      cx.lineWidth = 1;
      cx.fillStyle = b.on ? '#101216' : bandColor(i);
      cx.textAlign = 'center';
      cx.textBaseline = 'middle';
      cx.font = `600 ${Math.round(9.5 * dpr)}px Segoe UI, sans-serif`;
      cx.fillText(String(i + 1), x, y + 0.5 * dpr);
      cx.textAlign = 'left';
      cx.textBaseline = 'top';
      cx.font = Math.round(10 * dpr) + 'px Segoe UI, sans-serif';
      cx.globalAlpha = 1;
    });
    // Spectrum Grab's peaks
    if (grab.on && post) {
      for (const p of peaks(post)) {
        const x = g.x(p.f), y = sy(post[p.i]), near = hover && Math.hypot(hover.x - x, hover.y - y) < 14 * dpr;
        cx.beginPath();
        cx.arc(x, y, (near ? 6 : 4) * dpr, 0, Math.PI * 2);
        cx.fillStyle = near ? '#ffffff' : 'rgba(255,255,255,0.75)';
        cx.fill();
        cx.fillStyle = '#ffffff';
        cx.textAlign = 'center';
        cx.fillText(fmtHz(p.f), x, Math.max(2 * dpr, y - 18 * dpr));
        cx.textAlign = 'left';
      }
    }
    // selection rectangle
    if (act?.kind === 'rect') {
      cx.strokeStyle = 'rgba(255,255,255,0.6)';
      cx.fillStyle = 'rgba(255,255,255,0.06)';
      const x = Math.min(act.x0, act.x1), y = Math.min(act.y0, act.y1), w = Math.abs(act.x1 - act.x0), h = Math.abs(act.y1 - act.y0);
      cx.fillRect(x, y, w, h);
      cx.strokeRect(x + 0.5, y + 0.5, w, h);
    }
    // labels
    cx.fillStyle = C.text;
    if (!bands().length && !hover) {
      cx.textAlign = 'center';
      cx.font = Math.round(13 * dpr) + 'px Segoe UI, sans-serif';
      cx.fillText('Flat. Double-click to add a band.', W / 2, g.cy - 24 * dpr);
      cx.font = Math.round(10 * dpr) + 'px Segoe UI, sans-serif';
      cx.textAlign = 'left';
    }
    if (pre) legend(cx, g, !!liveNow);
    else if (!grab.on) { cx.textAlign = 'right'; cx.fillText('Pick a line above to see its spectrum', W - 80 * dpr, 6 * dpr); cx.textAlign = 'left'; }
    if (grab.on) { cx.fillStyle = '#ffffff'; cx.fillText('Spectrum Grab: drag a peak to make a bell there', 34 * dpr, 20 * dpr); }
    // read-out for the band under the mouse (or being dragged)
    const ri = act?.kind === 'drag' ? act.idx.at(-1) : hover?.dot ?? -1;
    if (ri >= 0 && bands()[ri]) readout(cx, g, c, ri);
    paintBar(g, c);
  }

  function legend(cx, g, liveNow) {
    const { dpr } = g, items = [['before EQ', C.preLine], ['after EQ', C.post]];
    if (liveNow) items.push(['playing now', C.live]);
    let x = 34 * dpr;
    for (const [t, col] of items) {
      cx.fillStyle = col;
      cx.fillRect(x, 10 * dpr, 12 * dpr, 2 * dpr);
      cx.fillStyle = C.text;
      cx.fillText(t, x + 16 * dpr, 5 * dpr);
      x += cx.measureText(t).width + 30 * dpr;
    }
  }

  function readout(cx, g, c, i) {
    const b = bands()[i], { dpr } = g, { x, y } = dotXY(g, c, i);
    const lines = [`${i + 1} · ${shapeOf(b.shape).l}${b.on ? '' : ' (bypassed)'}`, `${fmtHz(b.f)} · ${noteOf(b.f)}`];
    const third = [usesGain(b) ? fmtDb(b.g) : '', usesQ(b) ? 'Q ' + b.q.toFixed(2) : '', isCut(b) ? b.slope + ' dB/oct' : ''].filter(Boolean).join(' · ');
    if (third) lines.push(third);
    const w = Math.max(...lines.map((t) => cx.measureText(t).width)) + 14 * dpr, h = lines.length * 14 * dpr + 8 * dpr;
    let bx = x + 14 * dpr, by = y - h - 10 * dpr;
    if (bx + w > g.W - 4 * dpr) bx = x - 14 * dpr - w;
    if (by < 4 * dpr) by = y + 14 * dpr;
    cx.fillStyle = 'rgba(16,18,22,0.92)';
    cx.strokeStyle = bandColor(i);
    cx.fillRect(bx, by, w, h);
    cx.strokeRect(bx + 0.5, by + 0.5, w, h);
    lines.forEach((t, k) => { cx.fillStyle = k ? '#d6dbe3' : bandColor(i); cx.fillText(t, bx + 7 * dpr, by + 5 * dpr + k * 14 * dpr); });
  }

  // ---------- the band bar ----------
  let barSig = '', fields = {};
  const barEls = {};
  function paintBar(g) {
    const i = st.primary, b = bands()[i];
    if (!b || act?.kind === 'rect') { bar.hidden = true; barSig = ''; return; }
    const sig = [i, b.shape, st.sel.size, bands().length].join();
    if (sig !== barSig) buildBar(i, b);
    barSig = sig;
    bar.hidden = false;
    bar.style.setProperty('--bc', bandColor(i));
    barEls.on.classList.toggle('off', !b.on);
    barEls.on.title = b.on ? 'Bypass this band (Alt-click its dot)' : 'Turn this band back on';
    barEls.solo.classList.toggle('on', soloIdx === i);
    if (barEls.shape !== document.activeElement) barEls.shape.value = b.shape;
    if (barEls.slope && barEls.slope !== document.activeElement) barEls.slope.value = b.slope;
    for (const k of ['f', 'g', 'q']) fields[k]?.sync(b);
    const bx = g.x(b.f) / g.dpr, bw = bar.offsetWidth, room = box.clientWidth;
    bar.style.left = clamp(bx - bw / 2, 4, Math.max(4, room - bw - 4)) + 'px';
  }

  function buildBar(i, b) {
    const btn = (text, title, onclick, cls = '') => {
      const x = el('button', { type: 'button', textContent: text, title, className: cls });
      x.onclick = onclick;
      return x;
    };
    const ids = () => (st.sel.has(i) ? [...st.sel] : [i]);
    barEls.on = btn('●', '', () => toggleBypass(ids()), 'pw');
    barEls.on.setAttribute('aria-label', 'Bypass');
    barEls.shape = el('select', { title: 'Shape (Ctrl+Alt-click a dot to step through them)' },
      ...EQ.SHAPES.map((s) => el('option', { value: s.k, textContent: s.l })));
    barEls.shape.onchange = () => setShape(i, barEls.shape.value);
    barEls.slope = null;
    const kids = [el('span', { className: 'eqn', textContent: String(i + 1) }), barEls.on, barEls.shape];
    if (isCut(b)) {
      barEls.slope = el('select', { title: 'Slope: how steep the cut is (wheel over the dot steps it)' },
        ...EQ.SLOPES.map((s) => el('option', { value: s, textContent: `${s} dB/oct` })));
      barEls.slope.onchange = () => { setBand(i, { slope: +barEls.slope.value }, `act:${++gesture}`, `EQ band ${i + 1} slope`); o.done(); };
      kids.push(barEls.slope);
    }
    fields = {
      f: valueField(i, 'f', 'Freq', 'Frequency: drag up or down, use the wheel, or click to type (2k, 440, A4…)'),
      g: valueField(i, 'g', 'Gain', 'Gain: drag up or down, use the wheel, or click to type'),
      q: valueField(i, 'q', 'Q', 'Width (Q): higher is narrower. Drag up or down, use the wheel, or click to type'),
    };
    kids.push(fields.f.el, fields.g.el, fields.q.el);
    const n = bands().length;
    kids.push(btn('‹', 'Previous band', () => { select([(i - 1 + n) % n]); draw(); }, 'nav'),
      btn('›', 'Next band', () => { select([(i + 1) % n]); draw(); }, 'nav'));
    barEls.solo = btn('Solo', 'Hold to hear only what this band works on (drag sideways while holding to move it). A quick click keeps it on.', null, 'solo');
    barEls.solo.onpointerdown = (e) => soloPress(e, i);
    barEls.solo.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (soloIdx === i) stopSolo(); else { startSolo(i); latched = true; } } };
    kids.push(barEls.solo, btn('✕', 'Remove ' + (st.sel.size > 1 && st.sel.has(i) ? `the ${st.sel.size} selected bands` : 'this band') + ' (Delete)', () => { if (!st.sel.has(i)) select([i]); removeSel(); }, 'del'));
    if (st.sel.size > 1) kids.push(el('span', { className: 'dim small', textContent: `+${st.sel.size - 1} selected` }));
    bar.replaceChildren(...kids);
  }

  function soloPress(e, i) {
    e.preventDefault();
    if (soloIdx === i && latched) { stopSolo(); return; }
    const t0 = performance.now(), x0 = e.clientX, y0 = e.clientY, b0 = { ...bands()[i] }, b = barEls.solo;
    let moved = false;
    soloKey = `solo:${++gesture}`;
    b.setPointerCapture(e.pointerId);
    startSolo(i);
    b.onpointermove = (ev) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      const fine = ev.shiftKey ? 0.1 : 1, patch = { f: clamp(b0.f * Math.pow(2, (dx * fine) / 60), FMIN, FMAX) };
      if (ev.ctrlKey && usesQ(b0)) patch.q = clamp(b0.q * Math.pow(2, (-dy * fine) / 80), EQ.QMIN, EQ.QMAX);
      setBand(i, patch, soloKey, `Moved EQ band ${i + 1}`);
    };
    b.onpointerup = b.onpointercancel = () => {
      b.onpointermove = b.onpointerup = b.onpointercancel = null;
      if (!moved && performance.now() - t0 < 350) { latched = true; draw(); return; }
      stopSolo();
      if (moved) o.done();
    };
  }

  /** A value you can drag up/down, scroll, or click and type (Enter keeps it, Esc puts it back). */
  function valueField(i, k, label, title) {
    const inp = el('input', { type: 'text', className: 'eqv', spellcheck: false, title });
    inp.setAttribute('aria-label', label);
    const lab = el('label', { className: 'eqk' }, el('span', { textContent: label }), inp);
    const fmt = (b) => (k === 'f' ? fmtHz(b.f) : k === 'g' ? (usesGain(b) ? fmtDb(b.g) : '—') : usesQ(b) ? b.q.toFixed(2) : '—');
    const bump = (b, amount) => // amount: drag pixels up (or wheel steps × 12)
      k === 'f' ? { f: clamp(b.f * Math.pow(2, amount / 60), FMIN, FMAX) }
        : k === 'g' ? { g: clamp(b.g + amount * 0.1, -EQ.GMAX, EQ.GMAX) }
          : { q: clamp(b.q * Math.pow(2, amount / 80), EQ.QMIN, EQ.QMAX) };
    const what = `EQ band ${i + 1} ${k === 'f' ? 'frequency' : k === 'g' ? 'gain' : 'width'}`;
    const off = (b) => (k === 'g' && !usesGain(b)) || (k === 'q' && !usesQ(b));
    let shown = '';
    const sync = (b) => {
      inp.disabled = off(b);
      if (document.activeElement === inp) return;
      shown = fmt(b);
      if (inp.value !== shown) inp.value = shown;
    };
    const commit = () => {
      const b = bands()[i];
      if (!b || inp.value === shown) return;
      const v = k === 'f' ? parseHz(inp.value) : parseNum(inp.value);
      if (!isFinite(v)) { o.note(`"${inp.value}" isn't a ${k === 'f' ? 'frequency (try 2k, 440 or A4)' : 'number'}.`); inp.value = shown; return; }
      shown = inp.value; // so leaving the field does not apply it twice
      setBand(i, { [k]: v }, `act:${++gesture}`, what);
      o.done();
    };
    inp.onpointerdown = (e) => {
      if (document.activeElement === inp || inp.disabled) return;
      e.preventDefault();
      const y0 = e.clientY, b0 = { ...bands()[i] }, key = `field:${++gesture}`;
      let moved = false;
      inp.setPointerCapture(e.pointerId);
      inp.onpointermove = (ev) => {
        const dy = y0 - ev.clientY;
        if (!moved && Math.abs(dy) < 3) return;
        moved = true;
        setBand(i, bump(b0, dy * (ev.shiftKey ? 0.1 : 1)), key, what);
      };
      inp.onpointerup = inp.onpointercancel = () => {
        inp.onpointermove = inp.onpointerup = inp.onpointercancel = null;
        if (moved) o.done();
        else { inp.focus(); inp.select(); }
      };
    };
    inp.onwheel = (e) => {
      if (inp.disabled) return;
      e.preventDefault();
      setBand(i, bump(bands()[i], (e.deltaY < 0 ? 12 : -12) * (e.shiftKey ? 0.1 : 1) * (k === 'g' ? 5 / 12 : 1)), `wheel:${i}:${k}`, what);
      doneSoon();
    };
    inp.onkeydown = (e) => {
      e.stopPropagation(); // typing here never reaches the Mix tab's keys
      if (e.key === 'Enter') { commit(); cv.focus({ preventScroll: true }); }
      if (e.key === 'Escape') { inp.value = shown; cv.focus({ preventScroll: true }); }
    };
    inp.onblur = () => { commit(); draw(); };
    return { el: lab, sync, focus: () => { if (!inp.disabled) { inp.focus(); inp.select(); } } };
  }

  // ---------- the mouse on the display ----------
  cv.onpointerdown = (e) => {
    if (e.button !== 0) return;
    cv.focus({ preventScroll: true });
    const g = G ?? geo(), c = curves(g), p = pos(e);
    clearTimeout(grab.timer);
    // Spectrum Grab: a peak becomes a bell
    if (grab.on) {
      const pre = o.spectrum(), post = pre && postOf(pre, c), sy = pre && specY(g, pre);
      const pk = post && peaks(post).find((q) => Math.hypot(g.x(q.f) - p.x, sy(post[q.i]) - p.y) < 14 * g.dpr);
      grab.on = false;
      if (pk) {
        const key = `drag:${++gesture}`, idx = addBand({ shape: 'bell', f: pk.f, g: 0, q: pk.q }, key);
        if (idx >= 0) beginDrag(e, p, [idx], key, true);
        draw();
        return;
      }
    }
    const i = dotAt(g, c, p);
    if (i >= 0 && e.altKey) { beginDrag(e, p, st.sel.has(i) ? [...st.sel] : [i], `drag:${++gesture}`, false, i); return; } // Alt: click = bypass etc., drag = one direction
    if (i >= 0) {
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && !e.altKey) { // Ctrl-click: add to (or take out of) the selection
        if (st.sel.has(i)) { st.sel.delete(i); select([...st.sel], st.sel.size ? Math.max(...st.sel) : -1); } else select([...st.sel, i], i);
      } else if (e.shiftKey && !e.altKey && st.primary >= 0) { // Shift-click: every band from the last one to this
        const a = Math.min(st.primary, i), b = Math.max(st.primary, i);
        select([...new Set([...st.sel, ...Array.from({ length: b - a + 1 }, (_, k) => a + k)])], i);
      } else if (!st.sel.has(i)) select([i]);
      else st.primary = i;
      if (st.sel.has(i)) beginDrag(e, p, [...st.sel], `drag:${++gesture}`, false, i);
      draw();
      return;
    }
    if (nearCurve(g, c, p) && !e.ctrlKey && !e.altKey && !e.shiftKey) { // drag the curve: a new band right there
      const key = `drag:${++gesture}`, idx = addBand(newBandAt(g, p, true), key);
      if (idx >= 0) beginDrag(e, p, [idx], key, true);
      draw();
      return;
    }
    act = { kind: 'bg', x0: p.x, y0: p.y, x1: p.x, y1: p.y, add: e.ctrlKey || e.shiftKey ? [...st.sel] : [], create: e.ctrlKey || e.metaKey };
    cv.setPointerCapture(e.pointerId);
  };

  function beginDrag(e, p, idx, key, created, clicked = idx.at(-1)) {
    act = { kind: 'drag', idx, key, created, clicked, x0: p.x, y0: p.y, orig: idx.map((k) => ({ ...bands()[k] })), moved: false, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey };
    cv.setPointerCapture(e.pointerId);
  }

  cv.onpointermove = (e) => {
    const g = G ?? geo(), c = curves(g), p = pos(e);
    if (!act) { hoverAt(g, c, p); return; }
    if (act.kind === 'bg') {
      if (Math.hypot(p.x - act.x0, p.y - act.y0) < 4 * g.dpr) return;
      act.kind = 'rect';
    }
    if (act.kind === 'rect') {
      act.x1 = p.x; act.y1 = p.y;
      const x0 = Math.min(act.x0, p.x), x1 = Math.max(act.x0, p.x), y0 = Math.min(act.y0, p.y), y1 = Math.max(act.y0, p.y);
      const inside = bands().map((_, k) => k).filter((k) => { const d = dotXY(g, c, k); return d.x >= x0 && d.x <= x1 && d.y >= y0 && d.y <= y1; });
      select([...new Set([...act.add, ...inside])]);
      draw();
      return;
    }
    // dragging bands
    let dx = p.x - act.x0, dy = p.y - act.y0;
    if (!act.moved && Math.hypot(dx, dy) < 3 * g.dpr) return;
    act.moved = true;
    const fine = e.shiftKey ? 0.1 : 1, ctrl = e.ctrlKey || e.metaKey;
    if (e.altKey) { if (ctrl) dx = 0; else dy = 0; } // Alt: one direction only (Ctrl+Alt: up and down)
    const ratio = Math.pow(FMAX / FMIN, (dx * fine) / g.W), dGain = (-dy * fine) / g.ys, qk = Math.pow(2, (-dy * fine) / (50 * g.dpr));
    ed(act.key, act.created ? 'Added an EQ band' : act.idx.length > 1 ? `Moved ${act.idx.length} EQ bands` : `Moved EQ band ${act.idx[0] + 1}`, (prm) => {
      act.idx.forEach((k, n) => {
        const b0 = act.orig[n], nb = { ...b0, f: clamp(b0.f * ratio, FMIN, FMAX) };
        if (ctrl || !usesGain(b0)) { if (usesQ(b0)) nb.q = clamp(b0.q * qk, EQ.QMIN, EQ.QMAX); }
        else nb.g = clamp(b0.g + dGain, -EQ.GMAX, EQ.GMAX);
        prm.bands[k] = tidy(nb);
      });
    });
  };

  cv.onpointerup = (e) => {
    const a = act;
    act = null;
    if (!a) return;
    const g = G ?? geo();
    if (a.kind === 'drag') {
      if (a.moved || a.created) { o.done(); draw(); return; }
      const i = a.clicked, ctrl = a.ctrl || e.ctrlKey || e.metaKey, alt = a.alt || e.altKey, shift = a.shift || e.shiftKey;
      if (alt && ctrl) nextShape(i);
      else if (alt && shift) { if (isCut(bands()[i])) { stepSlope(i, 1 - (bands()[i].slope === 96 ? 8 : 0)); o.done(); } }
      else if (alt) toggleBypass([i]);
      draw();
      return;
    }
    if (a.kind === 'rect') { draw(); return; }
    // a click on the background: add a band (when nothing is selected, or with Ctrl), else deselect
    if (a.create || !st.sel.size) { addBand(newBandAt(g, { x: a.x0, y: a.y0 }, false)); o.done(); }
    else select([]);
    draw();
  };
  cv.onpointercancel = () => { act = null; draw(); };

  function hoverAt(g, c, p) {
    const dot = dotAt(g, c, p), near = dot < 0 && nearCurve(g, c, p);
    hover = { x: p.x, y: p.y, dot, nearCurve: near };
    cv.style.cursor = dot >= 0 ? 'grab' : near ? 'ns-resize' : grab.on ? 'pointer' : 'crosshair';
    // Spectrum Grab: rest on the spectrum line for a moment
    const pre = o.spectrum();
    if (pre && dot < 0 && !near && soloIdx < 0) {
      const sy = specY(g, pre), post = postOf(pre, c);
      const i = clamp(Math.round((Math.log(g.f(p.x) / FMIN) / Math.log(FMAX / FMIN)) * (GRID - 1)), 0, GRID - 1);
      const dist = Math.abs(sy(post[i]) - p.y);
      if (grab.on && dist > 40 * g.dpr) grab.on = false;
      else if (!grab.on && dist < 10 * g.dpr) {
        if (!grab.timer) grab.timer = setTimeout(() => { grab.timer = 0; if (hover && !act) { grab.on = true; draw(); } }, 600);
      } else if (!grab.on) { clearTimeout(grab.timer); grab.timer = 0; }
    } else if (grab.on && (dot >= 0 || near)) grab.on = false;
    draw();
  }

  cv.onpointerleave = () => {
    if (act) return;
    hover = null;
    clearTimeout(grab.timer);
    grab = { on: false, since: 0, timer: 0 };
    draw();
  };

  cv.ondblclick = (e) => {
    if (performance.now() - justCreated < 600) return; // the double-click that just made a band
    const g = G ?? geo(), i = dotAt(g, curves(g), pos(e));
    if (i >= 0) { select([i]); draw(); fields.f?.focus(); } // type its values (Tab: frequency, gain, width)
  };

  cv.onwheel = (e) => {
    const g = G ?? geo(), c = curves(g), p = pos(e), i = dotAt(g, c, p);
    let ids;
    if (i >= 0) { if (!st.sel.has(i)) select([i]); ids = st.sel.has(i) ? [...st.sel] : [i]; } else if (st.sel.size && document.activeElement === cv) ids = [...st.sel]; else return; // else the page scrolls
    e.preventDefault();
    const up = e.deltaY < 0, fine = e.shiftKey, ctrl = e.ctrlKey || e.metaKey;
    ed(`wheel:${ids.join()}:${ctrl ? 'g' : 'q'}`, ctrl ? 'Changed EQ gain' : 'Changed EQ width', (prm) => {
      for (const k of ids) {
        const b = prm.bands[k];
        if (ctrl) { if (usesGain(b)) prm.bands[k] = tidy({ ...b, g: clamp(b.g + (up ? 1 : -1) * (fine ? 0.1 : 0.5), -EQ.GMAX, EQ.GMAX) }); }
        else if (isCut(b)) {
          const s = EQ.SLOPES.indexOf(b.slope);
          prm.bands[k] = tidy({ ...b, slope: EQ.SLOPES[clamp(s + (up ? 1 : -1), 0, EQ.SLOPES.length - 1)] });
        } else prm.bands[k] = tidy({ ...b, q: clamp(b.q * Math.pow(fine ? 1.02 : 1.12, up ? 1 : -1), EQ.QMIN, EQ.QMAX) });
      }
    });
    doneSoon();
  };

  cv.onkeydown = (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key.toLowerCase() === 'a') { e.preventDefault(); select(bands().map((_, k) => k)); draw(); return; }
    if (e.key === 'Escape') { if (soloIdx >= 0) stopSolo(); else { select([]); draw(); } e.preventDefault(); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && st.sel.size) { e.preventDefault(); removeSel(); return; }
    if (e.key === 'Enter' && st.primary >= 0) { e.preventDefault(); fields.f?.focus(); return; }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!arrows || !st.sel.size || ctrl) return;
    e.preventDefault();
    const [h, v] = arrows, fine = e.shiftKey, ids = [...st.sel];
    ed(`key:${ids.join()}:${h ? 'f' : 'v'}`, 'Moved EQ band', (prm) => {
      for (const k of ids) {
        const b = prm.bands[k];
        if (h) prm.bands[k] = tidy({ ...b, f: clamp(b.f * Math.pow(2, (h * (fine ? 1 : 4)) / 48), FMIN, FMAX) });
        else if (usesGain(b)) prm.bands[k] = tidy({ ...b, g: clamp(b.g + v * (fine ? 0.1 : 0.5), -EQ.GMAX, EQ.GMAX) });
        else if (usesQ(b)) prm.bands[k] = tidy({ ...b, q: clamp(b.q * Math.pow(2, (v * (fine ? 1 : 4)) / 24), EQ.QMIN, EQ.QMAX) });
      }
    });
    doneSoon();
  };
  cv.oncontextmenu = (e) => e.preventDefault();

  const redraw = () => draw();
  redraw.live = true;
  redraw.destroy = () => { clearTimeout(grab.timer); clearTimeout(doneTimer); if (soloIdx >= 0) { soloIdx = -1; o.solo(null); } };
  draw();
  return redraw;
}

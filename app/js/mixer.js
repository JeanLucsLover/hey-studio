// Rendering a mix: clean-up plugins, the mix's plugin chain, then Game fit. Navi Studio's settings (SPEC below) still
// load: legacyMix turns them into the same chain, which renders identically to Navi Studio's Mixer.
//
// The mix chain from Navi Studio's Mixer, unchanged in sound: input gain -> 2x high-pass -> EQ (low shelf, three
// bells, high shelf) -> compressor -> makeup -> reverb (generated impulse) -> fades -> cut to the original's length
// -> loudness to the target (BS.1770 LUFS) with a look-ahead limiter -> fades again at the cut.
// Rendering uses OfflineAudioContext (browser only).

import { SR, TYPES } from './plugins.js';

// ---------- settings ----------

export const SPEC = [
  { sec: 'Input & rumble' },
  { k: 'inGain', l: 'Input gain', min: -12, max: 12, step: 0.1, u: 'dB', d: 0 },
  { k: 'hpF', l: 'High-pass', min: 20, max: 300, step: 1, u: 'Hz', d: 75 },
  { sec: 'EQ' },
  { k: 'lsF', l: 'Low shelf', min: 40, max: 400, step: 1, u: 'Hz', d: 120 },
  { k: 'lsG', l: 'gain', min: -12, max: 12, step: 0.1, u: 'dB', d: 0 },
  { k: 'b1F', l: 'Bell 1 (mud)', min: 120, max: 700, step: 1, u: 'Hz', d: 280 },
  { k: 'b1G', l: 'gain', min: -12, max: 12, step: 0.1, u: 'dB', d: -2 },
  { k: 'b1Q', l: 'Q', min: 0.3, max: 6, step: 0.05, u: '', d: 1 },
  { k: 'b2F', l: 'Bell 2', min: 400, max: 2500, step: 5, u: 'Hz', d: 1000 },
  { k: 'b2G', l: 'gain', min: -12, max: 12, step: 0.1, u: 'dB', d: 0 },
  { k: 'b2Q', l: 'Q', min: 0.3, max: 6, step: 0.05, u: '', d: 1 },
  { k: 'b3F', l: 'Bell 3 (presence)', min: 1500, max: 8000, step: 10, u: 'Hz', d: 3000 },
  { k: 'b3G', l: 'gain', min: -12, max: 12, step: 0.1, u: 'dB', d: 3 },
  { k: 'b3Q', l: 'Q', min: 0.3, max: 6, step: 0.05, u: '', d: 0.8 },
  { k: 'hsF', l: 'High shelf', min: 3000, max: 14000, step: 50, u: 'Hz', d: 6500 },
  { k: 'hsG', l: 'gain', min: -12, max: 12, step: 0.1, u: 'dB', d: 2 },
  { sec: 'Compressor' },
  { k: 'cTh', l: 'Threshold', min: -50, max: 0, step: 0.5, u: 'dB', d: -20 },
  { k: 'cRa', l: 'Ratio', min: 1, max: 12, step: 0.1, u: ':1', d: 2.5 },
  { k: 'cAt', l: 'Attack', min: 1, max: 100, step: 1, u: 'ms', d: 15 },
  { k: 'cRe', l: 'Release', min: 20, max: 600, step: 5, u: 'ms', d: 140 },
  { k: 'cKn', l: 'Knee', min: 0, max: 30, step: 1, u: 'dB', d: 6 },
  { k: 'cMk', l: 'Makeup', min: 0, max: 12, step: 0.1, u: 'dB', d: 1.5 },
  { sec: 'Reverb' },
  { k: 'rvOn', l: 'Reverb', min: 0, max: 1, step: 1, u: '', d: 1, toggle: true },
  { k: 'rvRT', l: 'Tail (RT60)', min: 0.1, max: 2.5, step: 0.05, u: 's', d: 0.8 },
  { k: 'rvPre', l: 'Pre-delay', min: 0, max: 80, step: 1, u: 'ms', d: 12 },
  { k: 'rvDamp', l: 'Tail brightness', min: 1500, max: 14000, step: 100, u: 'Hz', d: 6000 },
  { k: 'rvHP', l: 'Wet high-pass', min: 20, max: 600, step: 5, u: 'Hz', d: 120 },
  { k: 'rvWet', l: 'Wet level', min: -30, max: 0, step: 0.5, u: 'dB', d: -9 },
  { sec: 'Edges (anti-pop)' },
  { k: 'fadeIn', l: 'Fade in', min: 0, max: 50, step: 0.5, u: 'ms', d: 6 },
  { k: 'fadeOut', l: 'Fade out', min: 0, max: 100, step: 0.5, u: 'ms', d: 20 },
  { sec: 'Loudness & limiter' },
  { k: 'ldMode', l: 'Loudness target', d: 0, choices: [[0, 'Original line + offset'], [2, 'Fixed level']] },
  { k: 'ldOff', l: 'Offset', min: -10, max: 12, step: 0.1, u: 'dB', d: 4 },
  { k: 'ldFix', l: 'Fixed target', min: -40, max: -6, step: 0.5, u: 'LUFS', d: -20 },
  { k: 'ceil', l: 'Ceiling', min: -6, max: 0, step: 0.1, u: 'dBFS', d: -1 },
];
export const DEFAULTS = Object.fromEntries(SPEC.filter((s) => s.k).map((s) => [s.k, s.d]));

const KEY = 'hey.mix';
export function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}
export function saveSettings(P) {
  localStorage.setItem(KEY, JSON.stringify(P));
}
/** Settings from a file: Navi Studio's mix_settings.json ({params}) or an exported Hey! Studio file. */
export function settingsFromJson(j) {
  const p = j?.params ?? j;
  if (!p || typeof p !== 'object') throw new Error('No mix settings in that file');
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (typeof p[k] === 'number' && isFinite(p[k])) out[k] = p[k];
  if (out.ldMode === 1) out.ldMode = 0; // Navi Studio's "Deku average" target: use the original line instead
  return out;
}

// ---------- measuring ----------

function biq(x, b, a) {
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
function kweight(x) {
  const s1 = biq(x, [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]);
  return biq(s1, [1, -2, 1], [1, -1.99004745483398, 0.99007225036621]);
}
/** Integrated loudness (BS.1770, gated) in LUFS; -120 for silence. */
export function lufsOf(x) {
  if (!x || x.length < 480) return -120;
  const y = kweight(x), blk = 19200, hop = 4800, ms = [];
  const sq = new Float64Array(y.length + 1);
  for (let i = 0; i < y.length; i++) sq[i + 1] = sq[i] + y[i] * y[i];
  if (y.length < blk) return -0.691 + 10 * Math.log10(sq[y.length] / y.length + 1e-14);
  for (let s = 0; s + blk <= y.length; s += hop) ms.push((sq[s + blk] - sq[s]) / blk);
  const L = (v) => -0.691 + 10 * Math.log10(v + 1e-14);
  let g = ms.filter((v) => L(v) > -70);
  if (!g.length) return -120;
  const rel = L(g.reduce((a, b) => a + b, 0) / g.length) - 10;
  g = g.filter((v) => L(v) > rel);
  return g.length ? L(g.reduce((a, b) => a + b, 0) / g.length) : -120;
}
export function peakDb(x) {
  let p = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; }
  return 20 * Math.log10(p + 1e-9);
}

// ---------- limiter ----------

function slidingMin(a, r) {
  const n = a.length, out = new Float32Array(n), dq = new Int32Array(n);
  let h = 0, t = 0;
  for (let i = 0, j = 0; i < n; i++) {
    const hi = Math.min(n - 1, i + r);
    for (; j <= hi; j++) {
      while (t > h && a[dq[t - 1]] >= a[j]) t--;
      dq[t++] = j;
    }
    while (dq[h] < i - r) h++;
    out[i] = a[dq[h]];
  }
  return out;
}
function boxAvg(a, r) {
  const n = a.length, c = new Float64Array(n + 1), out = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i + 1] = c[i] + a[i];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - r), hi = Math.min(n - 1, i + r);
    out[i] = (c[hi + 1] - c[lo]) / (hi - lo + 1);
  }
  return out;
}
export function limitSignal(x, ceil) {
  const n = x.length, need = new Float32Array(n);
  for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); need[i] = a > ceil ? ceil / a : 1; }
  const la = Math.round(0.0025 * SR), g = boxAvg(slidingMin(need, 2 * la), la), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = x[i] * g[i];
    if (v > ceil) v = ceil; else if (v < -ceil) v = -ceil;
    out[i] = v;
  }
  return out;
}

function fadeEdges(x, inMs, outMs) {
  const n = x.length, fi = Math.min(n, Math.round(inMs / 1000 * SR)), fo = Math.min(n, Math.round(outMs / 1000 * SR));
  for (let i = 0; i < fi; i++) x[i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / fi);
  for (let i = 0; i < fo; i++) x[n - 1 - i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / fo);
  return x;
}

/** Game fit leaves takes quieter than this alone, and never boosts anything by more than MAX_BOOST_DB. */
export const NEAR_SILENT_LUFS = -60, MAX_BOOST_DB = 40;

export function targetLufs(origLufs, P) {
  return Math.round(P.ldMode) === 2 ? P.ldFix : (origLufs > -100 ? origLufs : P.ldFix) + P.ldOff;
}

/** Run samples through plugins in order (bypassed ones skipped). onTrace(moduleId, trace) gets JS plugins' traces. */
export async function renderChain(x, modules, onTrace) {
  const live = modules.filter((m) => m.on !== false && TYPES[m.type]);
  for (let i = 0; i < live.length;) {
    const t = TYPES[live[i].type];
    if (t.process) {
      const r = await t.process(x, live[i].p);
      onTrace?.(live[i].id, r.trace ?? null);
      x = r.y;
      i++;
      continue;
    }
    let j = i;
    while (j < live.length && TYPES[live[j].type].graph) j++;
    x = await renderGraph(x, live.slice(i, j));
    i = j;
  }
  return x;
}

// Consecutive graph plugins share one OfflineAudioContext (exactly as Navi Studio rendered its fixed chain).
async function renderGraph(x, mods) {
  let tail = 0, lat = 0;
  for (const m of mods) {
    tail += TYPES[m.type].tail?.(m.p) ?? 0;
    lat += TYPES[m.type].latency?.(m.p) ?? 0;
  }
  const oc = new OfflineAudioContext(1, x.length + tail + lat, SR), b = oc.createBuffer(1, Math.max(1, x.length), SR);
  b.copyToChannel(x, 0);
  const src = oc.createBufferSource();
  src.buffer = b;
  let node = src;
  for (const m of mods) node = TYPES[m.type].graph(oc, node, m.p);
  node.connect(oc.destination);
  src.start();
  const out = (await oc.startRendering()).getChannelData(0);
  return lat ? out.slice(lat) : out;
}

/**
 * Mix a recording for a line.
 * @param {Float32Array} raw   your take, mono 48 kHz
 * @param {Float32Array} orig  the original line, mono 48 kHz (sets the length and, by default, the loudness)
 * @param {{chain: object[], fit: object}} mix
 * @param {Function} [onTrace]
 * @param {{keepLength?: boolean}} [opts]  keepLength: a take longer than the original is kept whole
 * @returns {Promise<{y: Float32Array, lufs:number, peak:number, gain:number, target:number}>} y is orig.length long
 *   (or the take's length, if that is longer and keepLength is set)
 */
export async function renderMix(raw, orig, mix, onTrace, { keepLength = false } = {}) {
  const F = mix.fit;
  const src = fadeEdges(Float32Array.from(raw), F.fadeIn, F.fadeOut);
  const full = await renderChain(src, mix.chain, onTrace);
  const outLen = keepLength ? Math.max(orig.length, raw.length) : orig.length, y = new Float32Array(outLen);
  y.set(full.subarray(0, Math.min(outLen, full.length)));
  const tgt = targetLufs(lufsOf(orig), F), ceil = Math.pow(10, F.ceil / 20), l0 = lufsOf(y);
  // a take that's next to silent (room tone, to mute a line) stays as quiet as it was: lifting it to speech level
  // would only turn its hiss up by 40 dB or more
  const nearSilent = !(l0 > NEAR_SILENT_LUFS);
  let gdb = nearSilent ? 0 : Math.min(tgt - l0, MAX_BOOST_DB), z = y;
  for (let it = 0; it < (nearSilent ? 1 : 3); it++) {
    const k = Math.pow(10, gdb / 20), t = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) t[i] = y[i] * k;
    z = limitSignal(t, ceil);
    const err = tgt - lufsOf(z);
    if (nearSilent || Math.abs(err) < 0.25) break;
    gdb = Math.min(gdb + err, MAX_BOOST_DB);
  }
  fadeEdges(z, F.fadeIn, F.fadeOut);
  return { y: z, lufs: lufsOf(z), peak: peakDb(z), gain: gdb, target: tgt };
}

/**
 * What a JavaScript stage (the de-esser) takes out of a line: the sound going into it minus the sound coming out,
 * at the level it has in the finished mix (gainDb: Game fit's gain from renderMix). Same length as renderMix's output.
 */
export async function renderRemoved(raw, orig, mix, id, gainDb, { keepLength = false } = {}) {
  const F = mix.fit, k = mix.chain.findIndex((m) => m.id === id), mod = mix.chain[k];
  const n = keepLength ? Math.max(orig.length, raw.length) : orig.length, out = new Float32Array(n);
  if (!mod || !TYPES[mod.type].process) return out;
  const x = await renderChain(fadeEdges(Float32Array.from(raw), F.fadeIn, F.fadeOut), mix.chain.slice(0, k));
  const { y } = await TYPES[mod.type].process(x, mod.p), g = Math.pow(10, gainDb / 20);
  for (let i = 0, e = Math.min(n, x.length); i < e; i++) out[i] = (x[i] - y[i]) * g;
  return out;
}

/** Navi Studio's fixed chain with its settings, as a mix: [gain], EQ, compressor, [reverb]. */
export function legacyMix(P, name = 'Clean dialogue') {
  P = { ...DEFAULTS, ...P };
  const pick = (keys) => Object.fromEntries(keys.map((k) => [k, P[k]]));
  const chain = [];
  if (P.inGain) chain.push({ type: 'gain', p: { gain: P.inGain } });
  chain.push({ type: 'eq', p: pick(['hpF', 'lsF', 'lsG', 'b1F', 'b1G', 'b1Q', 'b2F', 'b2G', 'b2Q', 'b3F', 'b3G', 'b3Q', 'hsF', 'hsG']) });
  chain.push({ type: 'comp', p: pick(['cTh', 'cRa', 'cAt', 'cRe', 'cKn', 'cMk']) });
  chain.push({ type: 'reverb', on: !!P.rvOn, p: pick(['rvRT', 'rvPre', 'rvDamp', 'rvHP', 'rvWet']) });
  return { name, chain, fit: pick(['ldMode', 'ldOff', 'ldFix', 'ceil', 'fadeIn', 'fadeOut']) };
}

/** Navi Studio's render, kept for comparisons: renderMix with legacyMix(P). */
export const renderLine = (raw, orig, P) => renderMix(raw, orig, legacyMix(P));

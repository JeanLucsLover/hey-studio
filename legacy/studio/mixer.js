'use strict';
const $ = id => document.getElementById(id);
const SR = 48000;
const store = {
  get(k, d){ try { const v = localStorage.getItem('navistudio.mx.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v){ try { localStorage.setItem('navistudio.mx.' + k, JSON.stringify(v)); } catch {} },
};
const idb = {
  open(){ return new Promise((res, rej) => { const r = indexedDB.open('navistudio-mx', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async get(k){ try { const db = await this.open(); return await new Promise(res => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); }); } catch { return null; } },
  async set(k, v){ try { const db = await this.open(); await new Promise(res => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = res; }); } catch {} },
};

/* =================================================================
   RIFF helpers (INFO tags in, 24-bit WAV out)
   ================================================================= */
const dec8 = new TextDecoder('utf-8'), enc8 = new TextEncoder();
function readInfo(u8) {
  const out = {}; let p = 12;
  const id = o => String.fromCharCode(u8[o], u8[o+1], u8[o+2], u8[o+3]);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  while (p + 8 <= u8.length) {
    const cid = id(p), len = dv.getUint32(p + 4, true), b = p + 8;
    if (cid === 'LIST' && id(b) === 'INFO') {
      let q = b + 4;
      while (q + 8 <= b + len) {
        const sid = id(q), sl = dv.getUint32(q + 4, true); let e = q + 8 + sl; while (e > q + 8 && u8[e - 1] === 0) e--;
        const v = dec8.decode(u8.subarray(q + 8, e));
        if (sid === 'IPRD') out.album = v; else if (sid === 'IART') out.artist = v; else if (sid === 'INAM') out.title = v; else if (sid === 'ICMT') out.comment = v;
        q += 8 + sl + (sl & 1);
      }
    }
    p = b + len + (len & 1);
  }
  return out;
}
function encodeWav24(f32, tags) {
  const dataLen = f32.length * 3, parts = []; let infoLen = 4;
  for (const [id, v] of [['INAM', tags.title], ['IART', tags.artist], ['ICMT', tags.comment]]) {
    if (!v) continue; const b = enc8.encode(v), l = b.length + 1, sub = new Uint8Array(8 + l + (l & 1));
    for (let i = 0; i < 4; i++) sub[i] = id.charCodeAt(i); new DataView(sub.buffer).setUint32(4, l, true); sub.set(b, 8); parts.push(sub); infoLen += sub.length;
  }
  const info = parts.length ? 8 + infoLen : 0, total = 4 + 8 + 16 + 8 + dataLen + (dataLen & 1) + info;
  const out = new Uint8Array(8 + total), dv = new DataView(out.buffer), w4 = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  w4(0, 'RIFF'); dv.setUint32(4, total, true); w4(8, 'WAVE'); w4(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, SR, true); dv.setUint32(28, SR * 3, true); dv.setUint16(32, 3, true); dv.setUint16(34, 24, true); w4(36, 'data'); dv.setUint32(40, dataLen, true);
  let o = 44;
  for (let i = 0; i < f32.length; i++) { const s = Math.max(-1, Math.min(1, f32[i])), v = Math.round(s < 0 ? s * 8388608 : s * 8388607); out[o] = v & 255; out[o+1] = (v >> 8) & 255; out[o+2] = (v >> 16) & 255; o += 3; }
  if (dataLen & 1) o++;
  if (parts.length) { w4(o, 'LIST'); dv.setUint32(o + 4, infoLen, true); w4(o + 8, 'INFO'); o += 12; for (const p of parts) { out.set(p, o); o += p.length; } }
  return out;
}

/* =================================================================
   DSP: loudness (BS.1770 K-weighted, gated), limiter, FFT
   ================================================================= */
function biq(x, b, a) {
  const y = new Float64Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = b[0]*x[i] + b[1]*x1 + b[2]*x2 - a[1]*y1 - a[2]*y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; }
  return y;
}
function kweight(x) {
  const s1 = biq(x, [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]);
  return biq(s1, [1, -2, 1], [1, -1.99004745483398, 0.99007225036621]);
}
function lufsOf(x) {
  if (!x || x.length < 480) return -120;
  const y = kweight(x), blk = 19200, hop = 4800, ms = [];
  const sq = new Float64Array(y.length + 1); for (let i = 0; i < y.length; i++) sq[i + 1] = sq[i] + y[i] * y[i];
  if (y.length < blk) return -0.691 + 10 * Math.log10(sq[y.length] / y.length + 1e-14);
  for (let s = 0; s + blk <= y.length; s += hop) ms.push((sq[s + blk] - sq[s]) / blk);
  const L = v => -0.691 + 10 * Math.log10(v + 1e-14);
  let g = ms.filter(v => L(v) > -70); if (!g.length) return -120;
  const rel = L(g.reduce((a, b) => a + b, 0) / g.length) - 10; g = g.filter(v => L(v) > rel);
  return g.length ? L(g.reduce((a, b) => a + b, 0) / g.length) : -120;
}
function peakDb(x) { let p = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; } return 20 * Math.log10(p + 1e-9); }
function slidingMin(a, r) {                    // min over [i-r, i+r]
  const n = a.length, out = new Float32Array(n), dq = new Int32Array(n); let h = 0, t = 0;
  for (let i = 0, j = 0; i < n; i++) {
    const hi = Math.min(n - 1, i + r);
    for (; j <= hi; j++) { while (t > h && a[dq[t - 1]] >= a[j]) t--; dq[t++] = j; }
    while (dq[h] < i - r) h++;
    out[i] = a[dq[h]];
  }
  return out;
}
function boxAvg(a, r) {
  const n = a.length, c = new Float64Array(n + 1), out = new Float32Array(n); for (let i = 0; i < n; i++) c[i + 1] = c[i] + a[i];
  for (let i = 0; i < n; i++) { const lo = Math.max(0, i - r), hi = Math.min(n - 1, i + r); out[i] = (c[hi + 1] - c[lo]) / (hi - lo + 1); }
  return out;
}
function limitSignal(x, ceil) {
  const n = x.length, need = new Float32Array(n);
  for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); need[i] = a > ceil ? ceil / a : 1; }
  const la = Math.round(0.0025 * SR), g = boxAvg(slidingMin(need, 2 * la), la), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { let v = x[i] * g[i]; if (v > ceil) v = ceil; else if (v < -ceil) v = -ceil; out[i] = v; }
  return out;
}
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) {
      const ur = re[i+k], ui = im[i+k], vr = re[i+k+len/2]*cr - im[i+k+len/2]*ci, vi = re[i+k+len/2]*ci + im[i+k+len/2]*cr;
      re[i+k] = ur + vr; im[i+k] = ui + vi; re[i+k+len/2] = ur - vr; im[i+k+len/2] = ui - vi; const t = cr*wr - ci*wi; ci = cr*wi + ci*wr; cr = t; } }
  }
}
const SPEC_F = []; for (let f = 60; f <= 16000; f *= Math.pow(2, 1/6)) SPEC_F.push(f);
function avgSpectrum(x) {                      // long-term spectrum of the voiced frames, 1/6-octave points, in dB
  const N = 2048, hop = 1024, win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  const rms = []; for (let s = 0; s + N <= x.length; s += hop) { let e = 0; for (let i = 0; i < N; i++) e += x[s + i] * x[s + i]; rms.push(Math.sqrt(e / N)); }
  if (!rms.length) return SPEC_F.map(() => -120);
  const thr = Math.max(...rms) * 0.2, acc = new Float64Array(N / 2 + 1); let cnt = 0;
  for (let k = 0, s = 0; s + N <= x.length; s += hop, k++) {
    if (rms[k] < thr) continue; const re = new Float64Array(N), im = new Float64Array(N); for (let i = 0; i < N; i++) re[i] = x[s + i] * win[i];
    fft(re, im); for (let i = 0; i <= N / 2; i++) acc[i] += re[i]*re[i] + im[i]*im[i]; cnt++;
  }
  const bin = SR / N, out = [];
  for (const f of SPEC_F) { const lo = Math.max(1, Math.floor(f / Math.pow(2, 1/12) / bin)), hi = Math.max(lo, Math.ceil(f * Math.pow(2, 1/12) / bin)); let a = 0, c = 0; for (let i = lo; i <= hi && i <= N / 2; i++) { a += acc[i]; c++; } out.push(10 * Math.log10(a / Math.max(c, 1) / Math.max(cnt, 1) + 1e-20)); }
  return out;
}

/* =================================================================
   The chain
   ================================================================= */
const SPEC = [
  { sec: 'Input & rumble' },
  { k: 'inGain', l: 'Input gain', min: -12, max: 12, step: .1, u: 'dB', d: 0 },
  { k: 'hpF', l: 'High-pass', min: 20, max: 300, step: 1, u: 'Hz', d: 75 },
  { sec: 'EQ' },
  { k: 'lsF', l: 'Low shelf', min: 40, max: 400, step: 1, u: 'Hz', d: 120 }, { k: 'lsG', l: '  gain', min: -12, max: 12, step: .1, u: 'dB', d: 0 },
  { k: 'b1F', l: 'Bell 1 (mud)', min: 120, max: 700, step: 1, u: 'Hz', d: 280 }, { k: 'b1G', l: '  gain', min: -12, max: 12, step: .1, u: 'dB', d: -2 }, { k: 'b1Q', l: '  Q', min: .3, max: 6, step: .05, u: '', d: 1 },
  { k: 'b2F', l: 'Bell 2', min: 400, max: 2500, step: 5, u: 'Hz', d: 1000 }, { k: 'b2G', l: '  gain', min: -12, max: 12, step: .1, u: 'dB', d: 0 }, { k: 'b2Q', l: '  Q', min: .3, max: 6, step: .05, u: '', d: 1 },
  { k: 'b3F', l: 'Bell 3 (presence)', min: 1500, max: 8000, step: 10, u: 'Hz', d: 3000 }, { k: 'b3G', l: '  gain', min: -12, max: 12, step: .1, u: 'dB', d: 3 }, { k: 'b3Q', l: '  Q', min: .3, max: 6, step: .05, u: '', d: .8 },
  { k: 'hsF', l: 'High shelf', min: 3000, max: 14000, step: 50, u: 'Hz', d: 6500 }, { k: 'hsG', l: '  gain', min: -12, max: 12, step: .1, u: 'dB', d: 2 },
  { sec: 'Compressor' },
  { k: 'cTh', l: 'Threshold', min: -50, max: 0, step: .5, u: 'dB', d: -20 }, { k: 'cRa', l: 'Ratio', min: 1, max: 12, step: .1, u: ':1', d: 2.5 },
  { k: 'cAt', l: 'Attack', min: 1, max: 100, step: 1, u: 'ms', d: 15 }, { k: 'cRe', l: 'Release', min: 20, max: 600, step: 5, u: 'ms', d: 140 },
  { k: 'cKn', l: 'Knee', min: 0, max: 30, step: 1, u: 'dB', d: 6 }, { k: 'cMk', l: 'Makeup', min: 0, max: 12, step: .1, u: 'dB', d: 1.5 },
  { sec: 'Reverb' },
  { k: 'rvOn', l: 'On (1) / off (0)', min: 0, max: 1, step: 1, u: '', d: 1 },
  { k: 'rvRT', l: 'Tail (RT60)', min: .1, max: 2.5, step: .05, u: 's', d: .8 }, { k: 'rvPre', l: 'Pre-delay', min: 0, max: 80, step: 1, u: 'ms', d: 12 },
  { k: 'rvDamp', l: 'Tail brightness', min: 1500, max: 14000, step: 100, u: 'Hz', d: 6000 }, { k: 'rvHP', l: 'Wet high-pass', min: 20, max: 600, step: 5, u: 'Hz', d: 120 },
  { k: 'rvWet', l: 'Wet level', min: -30, max: 0, step: .5, u: 'dB', d: -9 },
  { sec: 'Edges (anti-pop)' },
  { k: 'fadeIn', l: 'Fade in', min: 0, max: 50, step: .5, u: 'ms', d: 6 }, { k: 'fadeOut', l: 'Fade out', min: 0, max: 100, step: .5, u: 'ms', d: 20 },
  { sec: 'Loudness & limiter' },
  { k: 'ldMode', l: 'Target: 0 orig · 1 Deku · 2 fixed', min: 0, max: 2, step: 1, u: '', d: 0 },
  { k: 'ldOff', l: 'Offset', min: -10, max: 12, step: .1, u: 'dB', d: 4 }, { k: 'ldFix', l: 'Fixed target', min: -40, max: -6, step: .5, u: 'LUFS', d: -20 },
  { k: 'ceil', l: 'Ceiling', min: -6, max: 0, step: .1, u: 'dBFS', d: -1 },
];
const DEF = {}; for (const s of SPEC) if (s.k) DEF[s.k] = s.d;
const BUILTIN = { 'Current chain (installed)': { ...DEF } };

let irCache = { key: '', buf: null };
function makeIR(rt, pre, damp) {
  const key = [rt, pre, damp].join('|'); if (irCache.key === key) return irCache.buf;
  let s = 0x9e3779b9; const rnd = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const n = Math.round((rt * 1.3 + pre / 1000) * SR), ir = new Float32Array(n), a = Math.exp(-2 * Math.PI * damp / SR), p0 = Math.round(pre / 1000 * SR);
  let y = 0, e = 0;
  for (let i = 0; i < n; i++) {
    const env = i < p0 ? 0 : Math.pow(10, -3 * ((i - p0) / SR) / rt), g = (rnd() + rnd() + rnd() + rnd() - 2) * 1.7;
    y = (1 - a) * g * env + a * y; ir[i] = y; e += y * y;
  }
  const k = 1 / Math.sqrt(e + 1e-12); for (let i = 0; i < n; i++) ir[i] *= k;
  irCache = { key, buf: ir }; return ir;
}
const CPRE = Math.round(0.006 * SR);            // DynamicsCompressorNode's built-in look-ahead delay
async function runChain(x, P) {
  const tail = P.rvOn ? Math.round((P.rvRT * 1.3 + P.rvPre / 1000) * SR) : 0, N = x.length + tail + CPRE;
  const oc = new OfflineAudioContext(1, N, SR), b = oc.createBuffer(1, x.length, SR); b.copyToChannel(x, 0);
  const src = oc.createBufferSource(); src.buffer = b; let node = src;
  const add = n => { node.connect(n); node = n; return n; };
  const bq = (type, f, g, q) => { const n = oc.createBiquadFilter(); n.type = type; n.frequency.value = f; if (g != null) n.gain.value = g; if (q != null) n.Q.value = q; return add(n); };
  add(Object.assign(oc.createGain(), {})).gain.value = Math.pow(10, P.inGain / 20);
  bq('highpass', P.hpF, null, 0.7071); bq('highpass', P.hpF, null, 0.7071);
  if (P.lsG) bq('lowshelf', P.lsF, P.lsG); if (P.b1G) bq('peaking', P.b1F, P.b1G, P.b1Q); if (P.b2G) bq('peaking', P.b2F, P.b2G, P.b2Q); if (P.b3G) bq('peaking', P.b3F, P.b3G, P.b3Q); if (P.hsG) bq('highshelf', P.hsF, P.hsG);
  const comp = oc.createDynamicsCompressor(); comp.threshold.value = P.cTh; comp.knee.value = P.cKn; comp.ratio.value = P.cRa; comp.attack.value = P.cAt / 1000; comp.release.value = P.cRe / 1000; add(comp);
  add(oc.createGain()).gain.value = Math.pow(10, P.cMk / 20);
  const sum = oc.createGain(); node.connect(sum);
  if (P.rvOn) {
    const hp = oc.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = P.rvHP; const cv = oc.createConvolver(); cv.normalize = false;
    const ir = makeIR(P.rvRT, P.rvPre, P.rvDamp), ib = oc.createBuffer(1, ir.length, SR); ib.copyToChannel(ir, 0); cv.buffer = ib;
    const wet = oc.createGain(); wet.gain.value = Math.pow(10, P.rvWet / 20); node.connect(hp); hp.connect(cv); cv.connect(wet); wet.connect(sum);
  }
  sum.connect(oc.destination); src.start();
  const out = (await oc.startRendering()).getChannelData(0);
  return out.slice(CPRE);
}
function targetLufs(e, P) {
  const mode = Math.round(P.ldMode);
  if (mode === 2) return P.ldFix;
  if (mode === 1 && M.dekuAvg != null) return M.dekuAvg + P.ldOff;
  return (e.lufsO != null ? e.lufsO : P.ldFix) + P.ldOff;
}
// returns { y, lufs, peak, gain }
function fadeEdges(x, inMs, outMs) {             // short raised-cosine ramps in place: stops clicks at the start and end
  const n = x.length, fi = Math.min(n, Math.round(inMs / 1000 * SR)), fo = Math.min(n, Math.round(outMs / 1000 * SR));
  for (let i = 0; i < fi; i++) x[i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / fi);
  for (let i = 0; i < fo; i++) x[n - 1 - i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / fo);
  return x;
}
// returns { y, lufs, peak, gain }.  y is always exactly as long as the original Navi line.
async function renderLine(e, P) {
  await ensureLine(e);
  const src = fadeEdges(Float32Array.from(e.raw), P.fadeIn, P.fadeOut);            // fade the recording itself first
  const full = await runChain(src, P);
  const outLen = e.bufO ? e.bufO.length : e.raw.length, y = new Float32Array(outLen);
  y.set(full.subarray(0, Math.min(outLen, full.length)));
  const tgt = targetLufs(e, P), ceil = Math.pow(10, P.ceil / 20), l0 = lufsOf(y);
  let gdb = tgt - l0, z = y;
  for (let it = 0; it < 3; it++) {
    const k = Math.pow(10, gdb / 20), t = new Float32Array(outLen); for (let i = 0; i < outLen; i++) t[i] = y[i] * k;
    z = limitSignal(t, ceil); const err = tgt - lufsOf(z); if (Math.abs(err) < 0.25) break; gdb += err;
  }
  fadeEdges(z, P.fadeIn, P.fadeOut);                                                 // and the finished line, where the original length cuts it
  return { y: z, lufs: lufsOf(z), peak: peakDb(z), gain: gdb, target: tgt };
}

/* =================================================================
   State, loading
   ================================================================= */
const M = { dir: null, procDir: null, entries: [], view: [], sel: -1, refs: [], refSel: -1, P: { ...DEF }, snapB: null, ab: 'proc', gen: 0,
            naviAvg: null, dekuAvg: null, procAvg: null, playing: null, spec: {} };
let actx = null, outGain = null, mixLimiter = null;
function ctx() {
  if (!actx) {
    actx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR, latencyHint: 'interactive' });
    outGain = actx.createGain(); mixLimiter = actx.createDynamicsCompressor(); mixLimiter.threshold.value = -1; mixLimiter.knee.value = 0; mixLimiter.ratio.value = 20; mixLimiter.attack.value = 0.002; mixLimiter.release.value = 0.05;
    outGain.connect(mixLimiter); mixLimiter.connect(actx.destination);
  }
  if (actx.state === 'suspended') actx.resume();
  return actx;
}
async function decodeFile(h) {
  const f = await h.getFile(), ab = await f.arrayBuffer(), b = await ctx().decodeAudioData(ab.slice(0));
  const mono = new Float32Array(b.length); const c0 = b.getChannelData(0); mono.set(c0);
  if (b.numberOfChannels > 1) { const c1 = b.getChannelData(1); for (let i = 0; i < mono.length; i++) mono[i] = (c0[i] + c1[i]) / 2; }
  return mono;
}
async function ensureLine(e) {
  if (!e.bufO) { e.bufO = await decodeFile(e.origH); e.lufsO = lufsOf(e.bufO); e.peakO = peakDb(e.bufO); }
  if (!e.raw && e.recH) { e.raw = await decodeFile(e.recH); e.lufsR = lufsOf(e.raw); e.peakR = peakDb(e.raw); }
}
function setStatus(t, cls) { $('stMsg').textContent = t; $('stMsg').className = cls || ''; }

async function openRoot(dir) {
  stopPlay(); M.dir = dir; $('empty').style.display = 'none'; $('folderName').textContent = dir.name; setStatus('Reading folder…');
  let man = []; try { man = JSON.parse(await (await (await dir.getFileHandle('manifest.json')).getFile()).text()); } catch {}
  const names = async (sub) => { const m = new Map(); try { const d = await dir.getDirectoryHandle(sub); for await (const [n, h] of d.entries()) if (h.kind === 'file' && /\.wav$/i.test(n)) m.set(n, h); } catch {} return m; };
  const rec = await names('recorded'), cl = await names('cleaned');
  M.procDir = await dir.getDirectoryHandle('processed', { create: true });
  const origs = new Map(); for await (const [n, h] of dir.entries()) if (h.kind === 'file' && /\.wav$/i.test(n)) origs.set(n, h);
  const order = man.length ? man : [...origs.keys()].sort().map(f => ({ file: f, line: f.replace(/\.wav$/i, ''), type: 'cutscene', seconds: 0, text: '' }));
  M.entries = order.filter(m => origs.has(m.file)).map((m, i) => {
    const cleaned = cl.get(m.file), recorded = rec.get(m.file);
    return { n: i + 1, file: m.file, line: m.line, type: m.type, text: m.text || '', seconds: m.seconds || 0, origH: origs.get(m.file), recH: cleaned || recorded || null, kind: cleaned ? 'cleaned' : (recorded ? 'recorded' : null) };
  });
  // settings
  try { const j = JSON.parse(await (await (await dir.getFileHandle('mix_settings.json')).getFile()).text()); if (j && j.params) { M.P = { ...DEF, ...j.params }; buildControls(); } } catch {}
  // reference lines
  M.refs = []; try {
    const rd = await dir.getDirectoryHandle('reference_voices'); let idx = [];
    try { idx = JSON.parse(await (await (await rd.getFileHandle('index.json')).getFile()).text()); } catch {}
    const meta = new Map(idx.map(r => [r.file, r]));
    for await (const [n, h] of rd.entries()) if (h.kind === 'file' && /\.wav$/i.test(n)) { const m = meta.get(n) || {}; M.refs.push({ file: n, h, event: m.event || '', line: m.line || n.replace(/\.wav$/i, ''), text: m.text || '', tag: '', buf: null }); }
    M.refs.sort((a, b) => a.file.localeCompare(b.file, undefined, { numeric: true }));
  } catch {}
  M.gen++; applyView(); refreshRefs(); setStatus(M.entries.length + ' lines · ' + M.entries.filter(e => e.recH).length + ' with a recording' + (M.refs.length ? ' · ' + M.refs.length + ' reference lines' : ' · no reference_voices folder'));
  readRefTags();
}
async function readRefTags() {
  for (const r of M.refs) { try { const f = await r.h.getFile(); { const t = readInfo(new Uint8Array(await f.arrayBuffer())); r.tag = (t.artist || '') + ' ' + (t.album || ''); } } catch {} }
  refreshRefs();
}

/* ---------- list ---------- */
function applyView() {
  const keep = M.view[M.sel] || null, all = $('listMode').value === 'all';
  M.view = M.entries.filter(e => all || e.recH); M.sel = keep ? M.view.indexOf(keep) : -1;
  const L = $('list'); L.textContent = '';
  M.view.forEach((e, i) => {
    const d = document.createElement('div'); d.className = 'li' + (i === M.sel ? ' sel' : '') + (e.recH ? '' : ' nrec'); d.dataset.i = i;
    d.innerHTML = '<div class="t"></div><div class="x"></div>'; d.firstChild.textContent = (e.proc ? '✓ ' : '') + e.line; d.lastChild.textContent = (e.kind ? '[' + e.kind + '] ' : '') + (e.text || '');
    L.appendChild(d);
  });
  $('count').textContent = M.view.length + ' lines';
}
$('list').addEventListener('mousedown', ev => { const d = ev.target.closest('.li'); if (d) { ctx(); selectIndex(+d.dataset.i); } $('list').focus({ preventScroll: true }); });
$('listMode').onchange = () => { applyView(); $('listMode').blur(); };

let renderTimer = 0, renderTok = 0;
async function selectIndex(i) {
  if (!M.view.length) return; i = Math.max(0, Math.min(M.view.length - 1, i));
  const was = M.playing; stopPlay(); M.sel = i; const e = M.view[i];
  for (const d of $('list').children) d.classList.toggle('sel', +d.dataset.i === i);
  const el = $('list').children[i]; if (el) el.scrollIntoView({ block: 'nearest' });
  if (e.recH) { setStatus('Loading ' + e.line + '…'); await ensureLine(e); if (M.view[M.sel] !== e) return; await renderCurrent(); if (M.view[M.sel] !== e) return; }
  else { try { await ensureLine(e); } catch {} }
  if (!e.recH && M.ab !== 'orig' && M.ab !== 'ref') M.ab = 'orig';
  refreshAll(); setStatus(e.line + (e.recH ? '' : ' — not recorded yet'));
  if (was && e.recH !== null) play(M.ab, 0);
}
async function renderCurrent() {
  const e = M.view[M.sel]; if (!e || !e.recH) return; const tok = ++renderTok;
  const r = await renderLine(e, M.P); if (tok !== renderTok) return;
  e.proc = r.y; e.mProc = r; e.procGen = M.gen;
  if (M.snapB) { const rb = await renderLine(e, M.snapB); if (tok !== renderTok) return; e.procB = rb.y; e.mProcB = rb; }
  const li = $('list').children[M.sel]; if (li && !li.firstChild.textContent.startsWith('✓')) li.firstChild.textContent = '✓ ' + e.line;
}
function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(async () => { const was = M.playing && M.playing.k; const pos = curPos(); await renderCurrent(); refreshAll();
    if (was && (was === 'proc' || was === 'procB')) play(was, pos); }, 140);
}

/* =================================================================
   Sources, playback
   ================================================================= */
const COL = { orig: '#4cc2ff', raw: '#8b93a1', proc: '#ffb454', procB: '#ff8f5a', ref: '#6bdc8c' };
const NAMES = { orig: 'Original Navi', raw: 'Mine · raw', proc: 'Mine · processed', procB: 'Mine · snapshot B', ref: 'Reference' };
function refCur() { return M.refs.length && M.refSel >= 0 ? M.refsView[M.refSel] : null; }
function srcOf(k, e) {
  if (!e) return null;
  if (k === 'orig') return e.bufO; if (k === 'raw') return e.raw; if (k === 'proc') return e.proc; if (k === 'procB') return e.procB;
  if (k === 'ref') { const r = refCur(); return r && r.buf; } return null;
}
function lufsFor(k, e) {
  if (k === 'orig') return e.lufsO; if (k === 'raw') return e.lufsR; if (k === 'proc') return e.mProc && e.mProc.lufs; if (k === 'procB') return e.mProcB && e.mProcB.lufs;
  if (k === 'ref') { const r = refCur(); return r && r.lufs; } return null;
}
const abCache = new WeakMap();
function toAB(f32) { let b = abCache.get(f32); if (!b) { b = ctx().createBuffer(1, Math.max(1, f32.length), SR); b.copyToChannel(f32, 0); abCache.set(f32, b); } return b; }
function curPos() { const p = M.playing; return p ? (actx.currentTime - p.t0) + p.off : 0; }
function stopPlay() { const p = M.playing; if (p) { p.src.onended = null; try { p.src.stop(); } catch {} try { p.src.disconnect(); p.g.disconnect(); } catch {} M.playing = null; } cancelAnimationFrame(raf); drawOver(); paintAB(); }
let raf = 0;
async function play(k, from) {
  const e = M.view[M.sel]; if (!e) return;
  if (k === 'ref') await ensureRef(); if (k === 'proc' && !e.proc && e.recH) await renderCurrent();
  const f32 = srcOf(k, e); if (!f32) { setStatus('Nothing to play for ' + NAMES[k]); return; }
  const was = M.playing; if (was) { was.src.onended = null; try { was.src.stop(); } catch {} try { was.src.disconnect(); was.g.disconnect(); } catch {} M.playing = null; }
  const c = ctx(), src = c.createBufferSource(); src.buffer = toAB(f32); src.loop = false;
  const g = c.createGain(); let gain = 1;
  if ($('chkMatch').checked && e.mProc) { const l = lufsFor(k, e); if (l != null && k !== 'proc') gain = Math.pow(10, (e.mProc.lufs - l) / 20); }
  g.gain.value = gain; src.connect(g); g.connect(outGain);
  const dur = f32.length / SR; let off = from == null ? 0 : from; if (off >= dur - 0.02) off = 0;
  src.onended = () => { if (M.playing && M.playing.src === src) { M.playing = null; if ($('chkLoop').checked) play(k, 0); else { drawOver(); paintAB(); } } };
  src.start(0, off); M.playing = { k, src, g, t0: c.currentTime, off, dur }; M.ab = k;
  cancelAnimationFrame(raf); const tick = () => { drawOver(); if (M.playing) raf = requestAnimationFrame(tick); }; raf = requestAnimationFrame(tick);
  paintAB();
}
async function ensureRef() {
  const r = refCur(); if (!r) return; if (!r.buf) { r.buf = await decodeFile(r.h); r.lufs = lufsOf(r.buf); r.peak = peakDb(r.buf); refreshAll(); }
}
function switchTo(k) {
  const e = M.view[M.sel]; if (!e) return; if (k === 'procB' && !M.snapB) return;
  const pos = M.playing ? curPos() : 0; M.ab = k; if (M.playing || true) play(k, pos);
}

/* =================================================================
   Display
   ================================================================= */
function paintAB() {
  for (const b of document.querySelectorAll('#tab-mx .ab')) b.classList.toggle('on', !!M.playing && M.playing.k === b.dataset.k || (!M.playing && M.ab === b.dataset.k));
}
function fmtLU(v) { return v == null || v < -100 ? '—' : v.toFixed(1); }
function refreshRefs() {
  const tagged = M.refs.some(r => /deku/i.test(r.tag)), only = $('chkDeku').checked && tagged;
  M.refsView = M.refs.filter(r => !only || /deku/i.test(r.tag));
  const sel = $('refSel'), cur = refCur(), curFile = cur && cur.file; sel.textContent = '';
  M.refsView.forEach((r, i) => { const o = document.createElement('option'); o.value = i; o.textContent = (r.event ? r.event.replace('Dm_', '') + ' · ' : '') + (r.line.replace(/^Dm_[A-Za-z]+_\d+_/, '')) + (r.text ? ' — ' + r.text.slice(0, 40) : ''); sel.appendChild(o); });
  M.refSel = M.refsView.length ? Math.max(0, M.refsView.findIndex(r => r.file === curFile)) : -1; if (M.refSel >= 0) sel.value = M.refSel;
  $('chkDeku').parentElement.style.opacity = tagged ? 1 : .5; $('chkDeku').title = tagged ? '' : 'Tag Deku Tree lines (Artist = Great Deku Tree, the D key) in the Browser tab and they will show here';
  refreshAll();
}
function refreshAll() {
  const e = M.view[M.sel];
  $('sub-orig').textContent = e && e.lufsO != null ? fmtLU(e.lufsO) + ' LUFS' : ' '; $('sub-raw').textContent = e && e.lufsR != null ? fmtLU(e.lufsR) + ' LUFS' : ' ';
  $('sub-proc').textContent = e && e.mProc ? fmtLU(e.mProc.lufs) + ' LUFS' : ' '; $('sub-procB').textContent = e && e.mProcB ? fmtLU(e.mProcB.lufs) + ' LUFS' : ' ';
  const r = refCur(); $('sub-ref').textContent = r ? (r.lufs != null ? fmtLU(r.lufs) + ' LUFS' : 'click to load') : 'no reference'; $('abB').style.display = M.snapB ? '' : 'none';
  paintAB(); drawLanes(); drawSpec(); drawLoud();
}
function sizeC(c) { const dpr = window.devicePixelRatio || 1, r = c.getBoundingClientRect(), w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr)); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return dpr; }
function laneList(e) { const L = [['orig', e.bufO], ['raw', e.raw], ['proc', e.proc]]; if (M.snapB) L.push(['procB', e.procB]); const r = refCur(); L.push(['ref', r && r.buf]); return L; }
function axisT(e) { let t = 0.5; for (const [, b] of laneList(e)) if (b) t = Math.max(t, b.length / SR); return t * 1.02; }
function drawLanes() {
  const c = $('cLanes'), dpr = sizeC(c), g = c.getContext('2d'), W = c.width, H = c.height; g.clearRect(0, 0, W, H);
  const e = M.view[M.sel]; if (!e) { drawOver(); return; }
  const L = laneList(e), T = axisT(e), RUL = Math.round(16 * dpr), lh = (H - RUL) / L.length;
  g.font = Math.round(10 * dpr) + 'px Segoe UI, sans-serif'; g.textBaseline = 'top'; g.strokeStyle = '#2b3039'; g.fillStyle = '#9aa3b2';
  const step = [0.25, 0.5, 1, 2, 5].find(s => T / s <= 14) || 5;
  for (let t = 0; t <= T; t += step) { const x = Math.round(t / T * (W - 1)) + .5; g.beginPath(); g.moveTo(x, RUL - 4 * dpr); g.lineTo(x, H); g.stroke(); g.fillText(t.toFixed(step < 1 ? 2 : 0) + 's', x + 3 * dpr, 2 * dpr); }
  // draw all lanes at one shared scale so level differences show
  let pk = 0.05; for (const [, b] of L) if (b) for (let i = 0; i < b.length; i += 7) { const a = Math.abs(b[i]); if (a > pk) pk = a; }
  L.forEach(([k, b], li) => {
    const y0 = RUL + li * lh, mid = y0 + lh / 2, amp = lh / 2 - 3 * dpr; g.fillStyle = li % 2 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0)'; g.fillRect(0, y0, W, lh);
    g.strokeStyle = '#2b3039'; g.beginPath(); g.moveTo(0, Math.round(mid) + .5); g.lineTo(W, Math.round(mid) + .5); g.stroke();
    if (b) { const spp = T * SR / W, used = Math.min(W, Math.ceil(b.length / spp)); g.fillStyle = COL[k];
      for (let x = 0; x < used; x++) { const a = Math.floor(x * spp), z = Math.min(b.length, Math.max(a + 1, Math.floor((x + 1) * spp))); let mn = 1, mx = -1; for (let j = a; j < z; j++) { const v = b[j]; if (v < mn) mn = v; if (v > mx) mx = v; } g.fillRect(x, mid - mx / pk * amp, 1, Math.max(1, (mx - mn) / pk * amp)); } }
    g.fillStyle = COL[k]; g.fillText(NAMES[k] + (b ? '' : ' — none'), 6 * dpr, y0 + 3 * dpr);
  });
  drawOver();
}
function drawOver() {
  const c = $('cOver'), dpr = sizeC(c), g = c.getContext('2d'), W = c.width, H = c.height; g.clearRect(0, 0, W, H);
  const e = M.view[M.sel]; if (!e || !M.playing) return; const T = axisT(e), x = Math.round(Math.min(curPos(), M.playing.dur) / T * (W - 1)) + .5;
  g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, dpr); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
}
$('cOver').addEventListener('mousedown', ev => { const e = M.view[M.sel]; if (!e) return; ctx(); const r = $('cOver').getBoundingClientRect(), t = (ev.clientX - r.left) / r.width * axisT(e); play(M.playing ? M.playing.k : M.ab, t); });
async function specOf(k, e) {
  const f = srcOf(k, e); if (!f) return null; const key = k === 'ref' ? 'ref:' + (refCur() && refCur().file) : k + ':' + e.file + ':' + M.gen + (k === 'proc' ? ':' + e.procGen : '');
  let s = M.spec[key]; if (!s) { s = avgSpectrum(f); M.spec[key] = s; const keys = Object.keys(M.spec); if (keys.length > 60) delete M.spec[keys[0]]; } return s;
}
async function drawSpec() {
  const c = $('cSpec'), dpr = sizeC(c), g = c.getContext('2d'), W = c.width, H = c.height; g.clearRect(0, 0, W, H);
  const e = M.view[M.sel]; if (!e) return; const ks = ['orig', 'raw', 'proc'].concat(M.snapB ? ['procB'] : []).concat(['ref']), cur = e;
  const sp = {}; for (const k of ks) sp[k] = await specOf(k, e); if (M.view[M.sel] !== cur) return;
  const m = $('chkMatch').checked; let top = -200;
  for (const k of ks) if (sp[k]) { const off = m && k !== 'proc' && lufsFor(k, e) != null && e.mProc ? e.mProc.lufs - lufsFor(k, e) : 0; sp[k] = sp[k].map(v => v + off); top = Math.max(top, ...sp[k]); }
  const L = 34 * dpr, B = 18 * dpr, T0 = 6 * dpr, pw = W - L - 8 * dpr, ph = H - B - T0, lo = Math.log(60), hi = Math.log(16000), range = 70;
  g.font = Math.round(10 * dpr) + 'px Segoe UI, sans-serif'; g.textBaseline = 'middle'; g.strokeStyle = '#242830'; g.fillStyle = '#7d8593';
  for (let d = 0; d <= range; d += 10) { const y = T0 + d / range * ph; g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke(); g.fillText('-' + d, 4 * dpr, y); }
  g.textBaseline = 'top'; for (const f of [100, 200, 500, 1000, 2000, 5000, 10000]) { const x = L + (Math.log(f) - lo) / (hi - lo) * pw; g.beginPath(); g.moveTo(x, T0); g.lineTo(x, T0 + ph); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + 'k' : f, x - 8 * dpr, T0 + ph + 3 * dpr); }
  g.lineWidth = 1.6 * dpr;
  for (const k of ks) { const s = sp[k]; if (!s) continue; g.strokeStyle = COL[k]; g.beginPath(); s.forEach((v, i) => { const x = L + (Math.log(SPEC_F[i]) - lo) / (hi - lo) * pw, y = T0 + Math.min(range, Math.max(0, top - v)) / range * ph; i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke(); }
}
function drawLoud() {
  const e = M.view[M.sel], rows = []; const sw = k => '<span class="sw" style="background:' + COL[k] + '"></span>';
  const row = (k, l, p, d) => '<tr><td>' + sw(k) + NAMES[k] + '</td><td>' + fmtLU(l) + '</td><td>' + (p == null ? '—' : p.toFixed(1)) + '</td><td>' + (d == null ? '—' : d.toFixed(2) + 's') + '</td></tr>';
  if (e) { const r = refCur();
    rows.push(row('orig', e.lufsO, e.peakO, e.bufO && e.bufO.length / SR)); rows.push(row('raw', e.lufsR, e.peakR, e.raw && e.raw.length / SR));
    rows.push(row('proc', e.mProc && e.mProc.lufs, e.mProc && e.mProc.peak, e.proc && e.proc.length / SR));
    if (M.snapB) rows.push(row('procB', e.mProcB && e.mProcB.lufs, e.mProcB && e.mProcB.peak, e.procB && e.procB.length / SR));
    rows.push(row('ref', r && r.lufs, r && r.peak, r && r.buf && r.buf.length / SR)); }
  const avg = (n, v) => '<tr class="avg"><td>' + n + '</td><td>' + fmtLU(v) + '</td><td colspan="2"></td></tr>';
  $('loud').innerHTML = '<table><tr><th>Source (this line)</th><th>LUFS</th><th>Peak dBFS</th><th>Length</th></tr>' + rows.join('') + '<tr><th colspan="4" style="text-align:left;padding-top:8px">Whole library</th></tr>' +
    avg('All original Navi lines (avg)', M.naviAvg) + avg('Deku Tree reference lines (avg' + (M.dekuN ? ', ' + M.dekuN : '') + ')', M.dekuAvg) + avg('My rendered lines (avg)', M.procAvg) + '</table>' +
    '<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap"><button id="btnAnalyse">Analyse library loudness</button>' +
    (M.naviAvg != null ? '<button id="btnSetNavi">Target = Navi avg</button>' : '') + (M.dekuAvg != null ? '<button id="btnSetDeku">Target = Deku avg</button>' : '') + '</div>' +
    '<div class="dim" style="margin-top:6px;font-size:11.5px">Target now: ' + (e ? fmtLU(targetLufs(e, M.P)) + ' LUFS' : '—') + ' (' + ['per-line original + offset', 'Deku average + offset', 'fixed'][Math.round(M.P.ldMode)] + ')</div>';
  const a = $('btnAnalyse'); if (a) a.onclick = analyseLibrary; const n = $('btnSetNavi'); if (n) n.onclick = () => { setParam('ldMode', 2); setParam('ldFix', Math.round(M.naviAvg * 2) / 2); setParam('ldOff', 0); }; const d = $('btnSetDeku'); if (d) d.onclick = () => { setParam('ldMode', 1); setParam('ldOff', 0); };
}
async function analyseLibrary() {
  const btn = $('btnAnalyse'); if (btn) btn.disabled = true; const vals = [];
  let i = 0; for (const e of M.entries) { if (!e.bufO) { try { e.bufO = await decodeFile(e.origH); e.lufsO = lufsOf(e.bufO); e.peakO = peakDb(e.bufO); } catch {} } if (e.lufsO != null && e.lufsO > -100) vals.push(e.lufsO); if (++i % 10 === 0) setStatus('Analysing originals… ' + i + '/' + M.entries.length); await new Promise(r => setTimeout(r)); }
  M.naviAvg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  const tagged = M.refs.some(r => /deku/i.test(r.tag)), pool = tagged ? M.refs.filter(r => /deku/i.test(r.tag)) : M.refs, dv = []; i = 0;
  for (const r of pool) { if (!r.buf) { try { r.buf = await decodeFile(r.h); r.lufs = lufsOf(r.buf); r.peak = peakDb(r.buf); } catch {} } if (r.lufs != null && r.lufs > -100) dv.push(r.lufs); if (++i % 10 === 0) setStatus('Analysing reference lines… ' + i + '/' + pool.length); await new Promise(r => setTimeout(r)); }
  M.dekuAvg = dv.length ? dv.reduce((a, b) => a + b, 0) / dv.length : null; M.dekuN = dv.length + (tagged ? ' tagged' : ' – none tagged, using all');
  const pv = M.entries.filter(e => e.mProc).map(e => e.mProc.lufs); M.procAvg = pv.length ? pv.reduce((a, b) => a + b, 0) / pv.length : null;
  setStatus('Library analysed'); refreshAll();
}

/* =================================================================
   Controls
   ================================================================= */
const inputs = {};
function setParam(k, v) { M.P[k] = v; const i = inputs[k]; if (i) { i.r.value = v; i.t.value = fmtV(k, v); } presetDirty(); M.gen++; for (const e of M.entries) { e.proc = null; e.mProc = null; } scheduleRender(); }
function fmtV(k, v) { const s = SPEC.find(x => x.k === k), d = s.step < 1 ? (s.step < .1 ? 2 : 1) : 0; return (+v).toFixed(d) + (s.u ? ' ' + s.u : ''); }
function buildControls() {
  const R = $('right'); R.textContent = '';
  for (const s of SPEC) {
    if (s.sec) { const d = document.createElement('div'); d.className = 'sec'; d.textContent = s.sec; R.appendChild(d); continue; }
    const row = document.createElement('div'); row.className = 'prm'; const lab = document.createElement('span'); lab.textContent = s.l; lab.title = s.l;
    const r = document.createElement('input'); r.type = 'range'; r.min = s.min; r.max = s.max; r.step = s.step; r.value = M.P[s.k];
    const t = document.createElement('input'); t.type = 'text'; t.value = fmtV(s.k, M.P[s.k]); t.readOnly = true;
    r.oninput = () => { M.P[s.k] = +r.value; t.value = fmtV(s.k, +r.value); presetDirty(); invalidate(); scheduleRender(); };
    r.ondblclick = () => setParam(s.k, s.d); r.onchange = () => r.blur();
    row.append(lab, r, t); R.appendChild(row); inputs[s.k] = { r, t };
  }
}
function invalidate() { M.gen++; for (const e of M.entries) { e.proc = null; e.mProc = null; e.procB = e.procB; } }

/* ---------- presets ---------- */
function allPresets() { return { ...BUILTIN, ...store.get('presets', {}) }; }
function fillPresets(sel) {
  const p = allPresets(), el = $('preset'); el.textContent = '';
  for (const n of Object.keys(p)) { const o = document.createElement('option'); o.value = n; o.textContent = n; el.appendChild(o); }
  const d = document.createElement('option'); d.value = '__mod'; d.textContent = '(modified)'; d.hidden = true; el.appendChild(d); el.value = sel && p[sel] ? sel : Object.keys(p)[0];
}
function presetDirty() { $('preset').value = '__mod'; }
$('preset').onchange = () => { const p = allPresets()[$('preset').value]; if (p) { M.P = { ...DEF, ...p }; buildControls(); invalidate(); scheduleRender(); } $('preset').blur(); };
$('btnSavePreset').onclick = () => { const n = prompt('Preset name'); if (!n) return; const p = store.get('presets', {}); p[n] = { ...M.P }; store.set('presets', p); fillPresets(n); setStatus('Saved preset "' + n + '"'); };
$('btnDelPreset').onclick = () => { const n = $('preset').value, p = store.get('presets', {}); if (p[n]) { delete p[n]; store.set('presets', p); fillPresets(); setStatus('Deleted preset "' + n + '"'); } else setStatus('Built-in presets can not be deleted'); };
$('btnExport').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify({ params: M.P }, null, 1)], { type: 'application/json' })); a.download = 'navi-chain-preset.json'; a.click(); };
$('btnImport').onclick = () => { const i = document.createElement('input'); i.type = 'file'; i.accept = '.json'; i.onchange = async () => { try { const j = JSON.parse(await i.files[0].text()); M.P = { ...DEF, ...(j.params || j) }; buildControls(); invalidate(); scheduleRender(); presetDirty(); } catch (err) { setStatus('Could not read that file'); } }; i.click(); };
$('btnSnap').onclick = () => { M.snapB = { ...M.P }; invalidate(); renderCurrent().then(refreshAll); setStatus('Snapshot B stored — change the chain, then press 3 / 4 to compare'); };

/* ---------- rendering to disk ---------- */
async function writeProc(e, r) {
  const fh = await M.procDir.getFileHandle(e.file, { create: true }), w = await fh.createWritable();
  await w.write(encodeWav24(r.y, { title: e.line, artist: 'Navi', comment: e.text })); await w.close();
}
async function renderAll(only) {
  const list = only ? [only] : M.entries.filter(e => e.recH); if (!list.length) { setStatus('Nothing to render'); return; }
  $('btnRenderAll').disabled = $('btnRender1').disabled = true; let n = 0; const vals = [];
  try {
    for (const e of list) { setStatus('Rendering ' + (++n) + ' / ' + list.length + ' — ' + e.line); const r = await renderLine(e, M.P); await writeProc(e, r); e.proc = r.y; e.mProc = r; e.procGen = M.gen; vals.push(r.lufs); await new Promise(res => setTimeout(res)); }
    if (!only) { const w = await (await M.dir.getFileHandle('mix_settings.json', { create: true })).createWritable(); await w.write(JSON.stringify({ params: M.P, rendered: list.length, when: new Date().toISOString() }, null, 1)); await w.close(); }
    M.procAvg = M.entries.filter(e => e.mProc).reduce((a, e, _, arr) => a + e.mProc.lufs / arr.length, 0);
    setStatus('Rendered ' + list.length + ' line' + (list.length > 1 ? 's' : '') + ' to processed/ — run the installer to put them in the game', 's-ok');
  } catch (err) { setStatus('Render failed: ' + (err && err.message || err), 's-bad'); console.error(err); }
  $('btnRenderAll').disabled = $('btnRender1').disabled = false; applyView(); refreshAll();
}
$('btnRenderAll').onclick = () => renderAll(); $('btnRender1').onclick = () => { const e = M.view[M.sel]; if (e && e.recH) renderAll(e); };

/* ---------- misc UI ---------- */
for (const b of document.querySelectorAll('#tab-mx .ab')) b.onclick = () => { ctx(); switchTo(b.dataset.k); };
$('refSel').onchange = async () => { M.refSel = +$('refSel').value; $('refSel').blur(); await ensureRef(); refreshAll(); if (M.playing && M.playing.k === 'ref') play('ref', 0); };
$('refPrev').onclick = () => stepRef(-1); $('refNext').onclick = () => stepRef(1);
async function stepRef(d) { if (!M.refsView || !M.refsView.length) return; M.refSel = (M.refSel + d + M.refsView.length) % M.refsView.length; $('refSel').value = M.refSel; await ensureRef(); refreshAll(); if (M.playing && M.playing.k === 'ref') play('ref', 0); }
$('chkDeku').onchange = () => { refreshRefs(); $('chkDeku').blur(); }; $('chkLoop').onchange = () => $('chkLoop').blur(); $('chkMatch').onchange = () => { $('chkMatch').blur(); if (M.playing) play(M.playing.k, curPos()); drawSpec(); };
new ResizeObserver(() => { drawLanes(); drawSpec(); }).observe($('lanes'));
async function pickFolder() { try { const d = await window.showDirectoryPicker({ id: 'navistudio', mode: 'readwrite' }); await idb.set('last', d); ctx(); await openRoot(d); } catch (err) { if (err && err.name !== 'AbortError') alert('Could not open folder: ' + err.message); } }
$('btnOpen').onclick = pickFolder; $('btnOpen2').onclick = pickFolder;
$('btnReopen2').onclick = $('btnReopen').onclick = async () => { const h = await idb.get('last'); if (!h) return; try { if ((await h.requestPermission({ mode: 'readwrite' })) !== 'granted') return; ctx(); await openRoot(h); } catch (err) { alert('Could not reopen: ' + err.message); } };
document.addEventListener('keydown', ev => {
  if (STUDIO.cur !== 'mx') return; const tg = ev.target.tagName; if (tg === 'SELECT' || (tg === 'INPUT' && ev.target.type === 'text')) return;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return; const n = M.view.length;
  switch (ev.key) {
    case 'ArrowDown': ev.preventDefault(); if (n) selectIndex(M.sel < 0 ? 0 : M.sel + 1); break;
    case 'ArrowUp': ev.preventDefault(); if (n) selectIndex(M.sel < 0 ? 0 : M.sel - 1); break;
    case ' ': ev.preventDefault(); ctx(); if (M.playing) stopPlay(); else play(M.ab, 0); break;
    case '1': ctx(); switchTo('orig'); break; case '2': ctx(); switchTo('raw'); break; case '3': ctx(); switchTo('proc'); break; case '4': ctx(); switchTo('procB'); break; case '5': ctx(); switchTo('ref'); break;
    case 'm': case 'M': $('chkMatch').checked = !$('chkMatch').checked; $('chkMatch').onchange(); break;
    case 'l': case 'L': $('chkLoop').checked = !$('chkLoop').checked; break;
    case '[': stepRef(-1); break; case ']': stepRef(1); break;
    case 'r': case 'R': $('btnRender1').click(); break;
  }
});
(async () => {
  fillPresets(); buildControls();
  if (!('showDirectoryPicker' in window)) { $('unsupported').style.display = 'block'; $('btnOpen').disabled = $('btnOpen2').disabled = true; return; }
  const h = await idb.get('last'); if (h) { for (const id of ['btnReopen','btnReopen2']) { $(id).style.display = ''; $(id).textContent = 'Reopen “' + h.name + '”'; } }
})();
window.__mx = { M, lufsOf, limitSignal, runChain, renderLine, avgSpectrum, encodeWav24, DEF };
return { show() { setTimeout(() => { drawLanes(); drawSpec(); }, 30); }, hide() { stopPlay(); }, busy() { return false; } };

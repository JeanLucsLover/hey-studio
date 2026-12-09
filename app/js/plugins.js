// The four stages of a mix (EQ, Compressor, De-ess, Reverb, always in that order). Each has its controls (params),
// what it does to the sound, and a one-line summary for its tile. Two kinds:
//   graph(oc, input, p)  -> output node, built in an OfflineAudioContext (filters, compressor, reverb)
//   process(x, p)        -> {y, trace?}, plain JavaScript on the samples (de-ess); trace = gain reduction
//                           in dB every 10 ms, drawn on the stage's display
// latency(p) and tail(p) are in samples: a graph stage that delays the sound (the compressor's look-ahead) or
// keeps ringing after the input ends (reverb) says so, so the renderer can make room and line things up.

export const SR = 48000;
export const CPRE = Math.round(0.006 * SR); // DynamicsCompressorNode's built-in look-ahead delay

export const CATS = {
  clean: { label: 'Clean-up', color: 'teal' },
  tone: { label: 'Tone', color: 'blue' },
  dyn: { label: 'Dynamics', color: 'amber' },
  space: { label: 'Space', color: 'purple' },
};

const db = (v) => Math.pow(10, v / 20);
const hz = (f) => (f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 0 : 1) + ' kHz' : Math.round(f) + ' Hz');

// ---------- small DSP helpers (JavaScript plugins) ----------

/** RBJ biquad coefficients. */
export function biquadCoefs(type, f, q = 0.7071, gainDb = 0) {
  const w = (2 * Math.PI * Math.min(f, SR * 0.49)) / SR, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q);
  const A = Math.pow(10, gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'highpass') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'lowpass') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'bandpass') { b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; } // peaking
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
export function biquad(x, k) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = k[0] * x[i] + k[1] * x1 + k[2] * x2 - k[3] * y1 - k[4] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
const coef = (ms) => (ms <= 0 ? 0 : Math.exp(-1 / ((ms / 1000) * SR)));

/** Gain reduction (dB, positive) every 10 ms: the largest in each block. */
function traceOf(red) {
  const blk = SR / 100, out = new Float32Array(Math.ceil(red.length / blk));
  for (let i = 0; i < red.length; i++) { const k = (i / blk) | 0; if (red[i] > out[k]) out[k] = red[i]; }
  return out;
}

// ---------- the reverb's impulse (Navi Studio's, unchanged) ----------

let irCache = { key: '', buf: null };
export function makeIR(rt, pre, damp) {
  const key = [rt, pre, damp].join('|');
  if (irCache.key === key) return irCache.buf;
  let s = 0x9e3779b9;
  const rnd = () => {
    s |= 0; s = s + 0x6D2B79F5 | 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  const n = Math.round((rt * 1.3 + pre / 1000) * SR), ir = new Float32Array(n), a = Math.exp(-2 * Math.PI * damp / SR);
  const p0 = Math.round(pre / 1000 * SR);
  let y = 0, e = 0;
  for (let i = 0; i < n; i++) {
    const env = i < p0 ? 0 : Math.pow(10, -3 * ((i - p0) / SR) / rt), g = (rnd() + rnd() + rnd() + rnd() - 2) * 1.7;
    y = (1 - a) * g * env + a * y;
    ir[i] = y;
    e += y * y;
  }
  const k = 1 / Math.sqrt(e + 1e-12);
  for (let i = 0; i < n; i++) ir[i] *= k;
  irCache = { key, buf: ir };
  return ir;
}

// ---------- graph helpers ----------

function bq(oc, type, f, g, q) {
  const n = oc.createBiquadFilter();
  n.type = type;
  n.frequency.value = f;
  if (g != null) n.gain.value = g;
  if (q != null) n.Q.value = q;
  return n;
}
function chainNodes(input, nodes) {
  let node = input;
  for (const n of nodes) { node.connect(n); node = n; }
  return node;
}
function gainNode(oc, v) {
  const g = oc.createGain();
  g.gain.value = v;
  return g;
}

// ---------- EQ bands ----------

const SQ = 0.7071; // Q of a plain stage (exactly what Navi Studio used, so old mixes render identically)

/** The EQ's band shapes, in the order its shape menu lists them. gain: uses Gain. */
export const EQ = {
  SHAPES: [
    { k: 'bell', l: 'Bell', gain: true },
    { k: 'lowshelf', l: 'Low shelf', gain: true },
    { k: 'lowcut', l: 'Low cut', cut: true },
    { k: 'highshelf', l: 'High shelf', gain: true },
    { k: 'highcut', l: 'High cut', cut: true },
    { k: 'notch', l: 'Notch' },
    { k: 'bandpass', l: 'Band pass' },
    { k: 'tilt', l: 'Tilt shelf', gain: true },
  ],
  SLOPES: [6, 12, 18, 24, 36, 48, 72, 96], // dB per octave, low and high cuts
  FMIN: 20, FMAX: 20000, GMAX: 30, QMIN: 0.1, QMAX: 20, MAX_BANDS: 24,
};
export const shapeOf = (k) => EQ.SHAPES.find((s) => s.k === k) ?? EQ.SHAPES[0];
const clampN = (v, lo, hi, d) => (typeof v === 'number' && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** A band with every setting present and in range. */
export function cleanBand(b = {}) {
  const shape = shapeOf(b.shape).k, plainQ = shape !== 'bell' && shape !== 'notch' && shape !== 'bandpass';
  return {
    shape, on: b.on !== false,
    f: clampN(b.f, EQ.FMIN, EQ.FMAX, 1000),
    g: clampN(b.g, -EQ.GMAX, EQ.GMAX, 0),
    q: clampN(b.q, EQ.QMIN, EQ.QMAX, plainQ ? SQ : 1),
    slope: EQ.SLOPES.includes(b.slope) ? b.slope : 12,
    ...(b.old && shape === 'lowcut' && b.slope === 24 && b.q === SQ ? { old: true } : {}), // see bandNodes
  };
}

// The EQ before it had bands: a low cut, a low shelf, three bells and a high shelf (Navi Studio's).
const OLD_EQ = [
  { k: 'hpF', min: 20, max: 400, d: 75 }, { k: 'lsF', min: 40, max: 400, d: 120 }, { k: 'lsG', min: -12, max: 12, d: 0 },
  { k: 'b1F', min: 120, max: 700, d: 280 }, { k: 'b1G', min: -12, max: 12, d: -2 }, { k: 'b1Q', min: 0.3, max: 6, d: 1 },
  { k: 'b2F', min: 400, max: 2500, d: 1000 }, { k: 'b2G', min: -12, max: 12, d: 0 }, { k: 'b2Q', min: 0.3, max: 6, d: 1 },
  { k: 'b3F', min: 1500, max: 8000, d: 3000 }, { k: 'b3G', min: -12, max: 12, d: 3 }, { k: 'b3Q', min: 0.3, max: 6, d: 0.8 },
  { k: 'hsF', min: 3000, max: 14000, d: 6500 }, { k: 'hsG', min: -12, max: 12, d: 2 },
];

/**
 * An EQ's bands. Old settings (hpF, b1G…) become the same filters in the same order, so they sound identical:
 * a 24 dB/oct low cut, then the shelves and bells that had any gain.
 */
export function eqBands(p) {
  if (Array.isArray(p?.bands)) return p.bands.slice(0, EQ.MAX_BANDS).map(cleanBand);
  const o = cleanParams(OLD_EQ, p ?? {});
  const bands = [{ shape: 'lowcut', f: o.hpF, slope: 24, q: SQ, old: true }];
  if (o.lsG) bands.push({ shape: 'lowshelf', f: o.lsF, g: o.lsG, q: SQ });
  for (const n of [1, 2, 3]) if (o[`b${n}G`]) bands.push({ shape: 'bell', f: o[`b${n}F`], g: o[`b${n}G`], q: o[`b${n}Q`] });
  if (o.hsG) bands.push({ shape: 'highshelf', f: o.hsF, g: o.hsG, q: SQ });
  return bands.map(cleanBand);
}

/** RBJ shelf with a width (Web Audio's shelves have none), as [feedforward, feedback]. */
function shelfCoefs(high, f, g, q) {
  const w = (2 * Math.PI * Math.min(f, SR * 0.49)) / SR, c = Math.cos(w), A = Math.pow(10, g / 40);
  const al = Math.sin(w) / (2 * q), k = 2 * Math.sqrt(A) * al, s = high ? -1 : 1;
  return [
    [A * ((A + 1) - s * (A - 1) * c + k), 2 * s * A * ((A - 1) - s * (A + 1) * c), A * ((A + 1) - s * (A - 1) * c - k)],
    [(A + 1) + s * (A - 1) * c + k, -2 * s * ((A - 1) + s * (A + 1) * c), (A + 1) + s * (A - 1) * c - k],
  ];
}
function shelf(oc, high, f, g, q) {
  if (Math.abs(q - SQ) < 1e-3) return bq(oc, high ? 'highshelf' : 'lowshelf', f, g); // Web Audio's own shelf (its slope is this Q)
  const [ff, fb] = shelfCoefs(high, f, g, q);
  return oc.createIIRFilter(ff, fb);
}
/** First-order (6 dB/oct) low or high pass. */
function onePole(oc, high, f) {
  const K = Math.tan((Math.PI * Math.min(f, SR * 0.49)) / SR);
  return oc.createIIRFilter(high ? [1, -1] : [K, K], [1 + K, K - 1]);
}

/** One band's filters (none when it is bypassed or does nothing). */
export function bandNodes(oc, b) {
  if (!b.on) return [];
  const sh = shapeOf(b.shape);
  if (sh.gain && !b.g) return [];
  switch (b.shape) {
    case 'bell': return [bq(oc, 'peaking', b.f, b.g, b.q)];
    case 'lowshelf': return [shelf(oc, false, b.f, b.g, b.q)];
    case 'highshelf': return [shelf(oc, true, b.f, b.g, b.q)];
    case 'tilt': return [shelf(oc, false, b.f, -b.g / 2, b.q), shelf(oc, true, b.f, b.g / 2, b.q)];
    case 'notch': return [bq(oc, 'notch', b.f, null, b.q)];
    case 'bandpass': return [bq(oc, 'bandpass', b.f, null, b.q)];
    default: { // low or high cut
      const high = b.shape === 'lowcut', type = high ? 'highpass' : 'lowpass';
      // Navi Studio's low cut (two stages, Web Audio Q 0.7071), until its slope or Q is changed: old mixes stay identical
      if (b.old) return [bq(oc, type, b.f, null, SQ), bq(oc, type, b.f, null, SQ)];
      // a Butterworth cut of the slope's order (flat, 3 dB down at the frequency); the band's Q above 0.71 adds a
      // resonant bump at the frequency (on the sharpest stage). Web Audio wants these stages' Q in dB.
      const n = Math.floor(b.slope / 12), odd = b.slope % 12 !== 0, N = 2 * n + (odd ? 1 : 0), out = [];
      for (let k = 1; k <= n; k++) {
        const qk = 1 / (2 * Math.cos(odd ? (k * Math.PI) / N : ((2 * k - 1) * Math.PI) / (2 * N)));
        out.push(bq(oc, type, b.f, null, 20 * Math.log10(k === n ? qk * (b.q / SQ) : qk)));
      }
      if (odd) out.push(onePole(oc, high, b.f));
      return out;
    }
  }
}

// ---------- the plugins ----------

/**
 * params: {k, l (label), min, max, step, u (unit), d (default), log (frequency slider), choices [[v, text]], toggle}
 */
export const TYPES = {
  eq: {
    label: 'EQ', cat: 'tone', desc: 'As many bands as you like: bells, shelves, cuts, notches. Double-click the display to add one.',
    params: [], // the EQ keeps a list of bands instead (see EQ below)
    make: () => ({ bands: [] }),
    presets: [
      { name: 'Flat', desc: 'Nothing changed', p: { bands: [] } },
      { name: 'Rumble cut', desc: 'Only takes away the low rumble (traffic, air con, mic stand knocks)', p: { bands: [{ shape: 'lowcut', f: 80, slope: 24 }] } },
      { name: 'Clean dialogue', desc: 'Rumble cut, a little less mud, a little more presence and air', p: { bands: [{ shape: 'lowcut', f: 80, slope: 24 }, { shape: 'bell', f: 250, g: -2, q: 1 }, { shape: 'bell', f: 3000, g: 2, q: 1 }, { shape: 'highshelf', f: 10000, g: 1.5 }] } },
      { name: 'Warm and full', desc: 'More body in the low end, gently clearer on top', p: { bands: [{ shape: 'lowcut', f: 60, slope: 18 }, { shape: 'lowshelf', f: 150, g: 2.5 }, { shape: 'bell', f: 3500, g: 1, q: 0.8 }] } },
      { name: 'Bright and clear', desc: 'Less mud, more top end: cuts through music and effects', p: { bands: [{ shape: 'lowcut', f: 90, slope: 24 }, { shape: 'bell', f: 300, g: -2, q: 1.2 }, { shape: 'highshelf', f: 6000, g: 3 }] } },
      { name: 'Less boxy', desc: 'Takes out the hollow, cardboard-box sound of a small room', p: { bands: [{ shape: 'lowcut', f: 80, slope: 24 }, { shape: 'bell', f: 450, g: -4, q: 1.4 }] } },
      { name: 'Less nasal', desc: 'Takes out the honk around 1 kHz', p: { bands: [{ shape: 'lowcut', f: 80, slope: 24 }, { shape: 'bell', f: 1000, g: -3, q: 1.6 }] } },
      { name: 'Small and airy', desc: 'A light, small voice: thin low end, lots of air (fairies, small creatures)', p: { bands: [{ shape: 'lowcut', f: 180, slope: 18 }, { shape: 'bell', f: 3000, g: 2, q: 1 }, { shape: 'highshelf', f: 8000, g: 4 }] } },
      { name: 'Radio', desc: 'Telephone, radio or a voice through a speaker', p: { bands: [{ shape: 'lowcut', f: 400, slope: 24 }, { shape: 'bell', f: 1500, g: 4, q: 0.9 }, { shape: 'highcut', f: 3400, slope: 24 }] } },
    ],
    clean: (p) => ({ bands: eqBands(p) }),
    summary(p) {
      const b = eqBands(p).filter((x) => x.on), cut = b.find((x) => x.shape === 'lowcut'), rest = b.length - (cut ? 1 : 0);
      if (!b.length) return 'flat';
      return [cut ? `cut ${hz(cut.f)}` : '', rest ? `${rest} band${rest === 1 ? '' : 's'}` : ''].filter(Boolean).join(' + ');
    },
    // the filters as Web Audio makes them, also used to draw the curve
    filters: (oc, p) => eqBands(p).flatMap((b) => bandNodes(oc, b)),
    graph(oc, input, p) { return chainNodes(input, this.filters(oc, p)); },
  },

  comp: {
    label: 'Compressor', cat: 'dyn', desc: 'Evens out loud and quiet words.',
    params: [
      { k: 'cTh', l: 'Threshold', min: -50, max: 0, step: 0.5, u: 'dB', d: -20 },
      { k: 'cRa', l: 'Ratio', min: 1, max: 12, step: 0.1, u: ':1', d: 2.5 },
      { k: 'cAt', l: 'Attack', min: 1, max: 100, step: 1, u: 'ms', d: 15 },
      { k: 'cRe', l: 'Release', min: 20, max: 600, step: 5, u: 'ms', d: 140 },
      { k: 'cKn', l: 'Knee', min: 0, max: 30, step: 1, u: 'dB', d: 6 },
      { k: 'cMk', l: 'Makeup', min: 0, max: 12, step: 0.1, u: 'dB', d: 1.5 },
    ],
    presets: [
      { name: 'Gentle', desc: 'Just takes the edge off the loudest words', p: { cTh: -18, cRa: 2, cAt: 20, cRe: 150, cKn: 8, cMk: 1.5 } },
      { name: 'Dialogue', desc: 'Even, natural speech: a good place to start', p: { cTh: -22, cRa: 3, cAt: 10, cRe: 120, cKn: 6, cMk: 3 } },
      { name: 'Firm and even', desc: 'Keeps every word at much the same level', p: { cTh: -28, cRa: 4, cAt: 5, cRe: 100, cKn: 6, cMk: 5 } },
      { name: 'Shouts and screams', desc: 'Catches loud, sudden peaks fast', p: { cTh: -16, cRa: 6, cAt: 2, cRe: 80, cKn: 4, cMk: 3 } },
      { name: 'Whispers and quiet lines', desc: 'Lifts quiet detail without pumping', p: { cTh: -35, cRa: 2.5, cAt: 15, cRe: 200, cKn: 10, cMk: 6 } },
      { name: 'Squashed', desc: 'Heavy and obvious, on purpose (radio, announcer, effect)', p: { cTh: -35, cRa: 8, cAt: 1, cRe: 60, cKn: 3, cMk: 8 } },
    ],
    summary: (p) => `${p.cRa.toFixed(1)}:1 at ${p.cTh} dB`,
    latency: () => CPRE,
    graph(oc, input, p) {
      const c = oc.createDynamicsCompressor();
      c.threshold.value = p.cTh; c.knee.value = p.cKn; c.ratio.value = p.cRa;
      c.attack.value = p.cAt / 1000; c.release.value = p.cRe / 1000;
      return chainNodes(input, [c, gainNode(oc, db(p.cMk))]);
    },
  },

  deess: {
    label: 'De-ess', cat: 'clean', desc: 'Softens harsh "s" and "sh" sounds only when they happen.',
    params: [
      { k: 'freq', l: 'Frequency', min: 3000, max: 10000, step: 50, u: 'Hz', d: 6000, log: true },
      { k: 'thr', l: 'Threshold', min: -60, max: 0, step: 0.5, u: 'dB', d: -30 },
      { k: 'range', l: 'Most it can cut', min: 0, max: 20, step: 0.5, u: 'dB', d: 8 },
    ],
    presets: [
      { name: 'Gentle', desc: 'A light touch on the sharpest esses', p: { freq: 6500, thr: -28, range: 4 } },
      { name: 'Standard', desc: 'Most voices', p: { freq: 6000, thr: -32, range: 8 } },
      { name: 'Strong', desc: 'Very sibilant takes, or a bright mic', p: { freq: 5500, thr: -38, range: 12 } },
      { name: 'Deep voice', desc: 'Esses sit lower in a deep voice', p: { freq: 4500, thr: -32, range: 8 } },
      { name: 'High voice', desc: 'Esses sit higher in a high or small voice', p: { freq: 7500, thr: -32, range: 8 } },
    ],
    summary: (p) => `${hz(p.freq)}, ${p.thr} dB`,
    process(x, p) {
      const h = biquad(x, biquadCoefs('highpass', p.freq, 0.7071)), n = x.length;
      const y = new Float32Array(n), red = new Float32Array(n), ca = coef(0.5), cr = coef(60);
      let env = 0;
      for (let i = 0; i < n; i++) {
        const a = Math.abs(h[i]);
        env = a > env ? ca * env + (1 - ca) * a : cr * env + (1 - cr) * a;
        const over = 20 * Math.log10(env + 1e-9) - p.thr;
        const r = over > 0 ? Math.min(p.range, over * 0.75) : 0;
        red[i] = r;
        y[i] = x[i] - (1 - db(-r)) * h[i];
      }
      return { y, trace: traceOf(red) };
    },
  },

  reverb: {
    label: 'Reverb', cat: 'space', desc: 'Puts the voice in a room, from a small space to a cavern.',
    params: [
      { k: 'rvRT', l: 'Tail (RT60)', min: 0.1, max: 4, step: 0.05, u: 's', d: 0.8 },
      { k: 'rvPre', l: 'Pre-delay', min: 0, max: 120, step: 1, u: 'ms', d: 12 },
      { k: 'rvDamp', l: 'Tail brightness', min: 1500, max: 14000, step: 100, u: 'Hz', d: 6000, log: true },
      { k: 'rvHP', l: 'Wet low cut', min: 20, max: 600, step: 5, u: 'Hz', d: 120, log: true },
      { k: 'rvWet', l: 'Wet level', min: -40, max: 0, step: 0.5, u: 'dB', d: -9 },
      // 1: each line gets the reverb its original has in the game (game-reverb.js); drawn as its own switch
      { k: 'rvMatch', l: 'Match the original line', d: 0, choices: [[0, 'Off'], [1, 'On']], own: true },
    ],
    presets: [
      { name: 'Just a touch', desc: 'Barely there: takes the dryness off a close mic', p: { rvRT: 0.6, rvPre: 10, rvDamp: 6000, rvHP: 150, rvWet: -20 } },
      { name: 'Small room', desc: 'A small indoor space: a house, a shop', p: { rvRT: 0.4, rvPre: 5, rvDamp: 7000, rvHP: 150, rvWet: -16 } },
      { name: 'Medium room', desc: 'A larger room or a hall corridor', p: { rvRT: 0.9, rvPre: 15, rvDamp: 6000, rvHP: 120, rvWet: -12 } },
      { name: 'Large hall', desc: 'A castle hall, a big open interior', p: { rvRT: 2, rvPre: 25, rvDamp: 5000, rvHP: 150, rvWet: -12 } },
      { name: 'Temple', desc: 'Stone and bright: long and shimmering', p: { rvRT: 2.8, rvPre: 30, rvDamp: 7000, rvHP: 200, rvWet: -10 } },
      { name: 'Cave', desc: 'Dark, damp and deep: dungeons and caverns', p: { rvRT: 3.2, rvPre: 40, rvDamp: 3500, rvHP: 120, rvWet: -9 } },
      { name: 'Dream or inner voice', desc: 'Big, bright and far away: thoughts, spirits, visions', p: { rvRT: 3.5, rvPre: 60, rvDamp: 9000, rvHP: 250, rvWet: -6 } },
      // Measured on the game's own lines: how fast each syllable dies away, matched to this reverb.
      { group: 'From the game', name: 'Navi (cutscenes)', desc: 'The reverb on almost all of Navi\'s cutscene lines', p: { rvRT: 0.8, rvPre: 10, rvDamp: 8000, rvHP: 150, rvWet: -17 } },
      { group: 'From the game', name: 'Navi (call-outs)', desc: 'Navi\'s in-game call-outs ("Hey!", "Listen!"): a little shorter, wetter and darker', p: { rvRT: 0.6, rvPre: 20, rvDamp: 5000, rvHP: 150, rvWet: -14 } },
      { group: 'From the game', name: 'Zelda in the crystal', desc: 'Zelda trapped in the crystal (Ganon\'s Castle, the Temple of Time): very wet', p: { rvRT: 0.7, rvPre: 20, rvDamp: 5000, rvHP: 150, rvWet: -8 } },
      { group: 'From the game', name: 'Zelda, Temple of Time', desc: 'Zelda telling her story in the Temple of Time: a long, quiet hall tail', p: { rvRT: 1.7, rvPre: 20, rvDamp: 4000, rvHP: 150, rvWet: -26 } },
      { group: 'From the game', name: 'Phantom Ganon\'s voice', desc: 'Ganondorf speaking from above after the Forest Temple boss: huge and wet', p: { rvRT: 2.4, rvPre: 20, rvDamp: 6000, rvHP: 150, rvWet: -7 } },
      { group: 'From the game', name: 'Ganondorf, sealed away', desc: 'Ganondorf\'s "Curse you..." as the sages seal him', p: { rvRT: 0.5, rvPre: 40, rvDamp: 5000, rvHP: 150, rvWet: -11 } },
    ],
    summary: (p) => (p.rvMatch ? 'Matches the original' : `${p.rvRT.toFixed(2)} s, ${p.rvWet} dB`),
    tail: (p) => Math.round((p.rvRT * 1.3 + p.rvPre / 1000) * SR),
    graph(oc, input, p) {
      const sum = oc.createGain();
      input.connect(sum);
      const hp = bq(oc, 'highpass', p.rvHP), cv = oc.createConvolver();
      cv.normalize = false;
      const ir = makeIR(p.rvRT, p.rvPre, p.rvDamp), ib = oc.createBuffer(1, ir.length, SR);
      ib.copyToChannel(ir, 0);
      cv.buffer = ib;
      const wet = gainNode(oc, db(p.rvWet));
      input.connect(hp); hp.connect(cv); cv.connect(wet); wet.connect(sum);
      return sum;
    },
  },
};

/** Game fit: always last. Fades, cut to the original's length, loudness to a target, peak limit. */
export const FIT = {
  label: 'Game fit',
  desc: 'Always last: cut to the original line\'s length (scenes are timed to it), match the loudness, limit the peaks.',
  params: [
    { k: 'ldMode', l: 'Loudness', d: 0, choices: [[0, 'Original line + offset'], [2, 'Fixed level']] },
    { k: 'ldOff', l: 'Offset from original', min: -10, max: 12, step: 0.1, u: 'dB', d: 4 },
    { k: 'ldFix', l: 'Fixed level', min: -40, max: -6, step: 0.5, u: 'LUFS', d: -20 },
    { k: 'ceil', l: 'Peak ceiling', min: -6, max: 0, step: 0.1, u: 'dBFS', d: -1 },
    { k: 'fadeIn', l: 'Fade in', min: 0, max: 50, step: 0.5, u: 'ms', d: 6 },
    { k: 'fadeOut', l: 'Fade out', min: 0, max: 100, step: 0.5, u: 'ms', d: 20 },
  ],
  // only what differs from the defaults
  presets: [
    { name: 'Standard', desc: 'A little louder than the original line (+4 dB): the default', p: {} },
    { name: 'Same as the original', desc: 'As loud as the line it replaces', p: { ldOff: 0 } },
    { name: 'Louder', desc: '+8 dB on the original: for lines that get lost in the game', p: { ldOff: 8 } },
    { name: 'Quieter', desc: '2 dB under the original: asides, whispers', p: { ldOff: -2 } },
    { name: 'Fixed: dialogue level', desc: 'Every line at -20 LUFS, whatever the original was', p: { ldMode: 2, ldFix: -20 } },
    { name: 'Fixed: loud', desc: 'Every line at -16 LUFS', p: { ldMode: 2, ldFix: -16 } },
  ],
};

export const defaultsOf = (params) => Object.fromEntries(params.map((s) => [s.k, s.d]));

/** A plugin's settings when it is added (or reset). */
export const defaultsFor = (type) => (TYPES[type].make ? TYPES[type].make() : defaultsOf(TYPES[type].params));
/** A plugin's settings, complete and in range. */
export const paramsFor = (type, p) => (TYPES[type].clean ? TYPES[type].clean(p) : cleanParams(TYPES[type].params, p));

/** A preset's complete settings: its values over the defaults. T = a stage (TYPES.comp…) or FIT. */
export const presetValues = (T, pr) => (T.clean ? T.clean(pr.p) : cleanParams(T.params, { ...defaultsOf(T.params), ...pr.p }));
/** Which of T's presets these settings are (-1: none of them). */
export function presetIndex(T, p) {
  const now = JSON.stringify(T.clean ? T.clean(p) : cleanParams(T.params, p));
  return (T.presets ?? []).findIndex((pr) => JSON.stringify(presetValues(T, pr)) === now);
}

/** Fill in missing or bad values with the defaults and keep everything in range. */
export function cleanParams(params, p = {}) {
  const out = {};
  for (const s of params) {
    let v = typeof p[s.k] === 'number' && isFinite(p[s.k]) ? p[s.k] : s.d;
    if (s.choices) v = s.choices.some(([c]) => c === v) ? v : s.d;
    else if (s.min != null) v = Math.min(s.max, Math.max(s.min, v));
    out[s.k] = v;
  }
  return out;
}

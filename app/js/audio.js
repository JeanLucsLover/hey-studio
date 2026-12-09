// One shared AudioContext (48 kHz) and one sound playing at a time, for every tab.

let ctx, bus, an, solo = null;

// Where everything plays: the speakers or headphones you chose (remembered), else the system's default.
const OUT_KEY = 'hey.out';
let outId = localStorage.getItem(OUT_KEY) ?? '';
/** Can this browser (or the app) send sound to a chosen output? */
export const outputChoosable = () => typeof AudioContext !== 'undefined' && typeof AudioContext.prototype.setSinkId === 'function';
export const outputId = () => outId;
/** Play everything through this output device ('' = the system's default). */
export async function setOutput(id) {
  outId = id;
  localStorage.setItem(OUT_KEY, id);
  if (ctx && outputChoosable()) await ctx.setSinkId(id);
}
export function audioCtx() {
  if (!ctx) {
    ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    if (outId && outputChoosable()) ctx.setSinkId(outId).catch(() => { outId = ''; }); // that device is gone: the default
    bus = ctx.createGain(); // everything plays into this
    an = ctx.createAnalyser();
    an.fftSize = 8192;
    an.smoothingTimeConstant = 0.8;
    bus.connect(ctx.destination);
    bus.connect(an);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/** What is playing, as the ear hears it (before any solo filter). */
export const analyser = () => an ?? null;

/**
 * Listen to one region only (an EQ band's solo): {type: 'bandpass' | 'lowpass' | 'highpass', f, q}, or null for
 * everything. Changes glide, so dragging a band while soloing sounds smooth.
 */
export function setSolo(spec) {
  const c = audioCtx();
  if (!spec) {
    if (!solo) return;
    bus.disconnect();
    bus.connect(c.destination);
    bus.connect(an);
    solo = null;
    return;
  }
  if (!solo) {
    const f = c.createBiquadFilter(), g = c.createGain();
    f.connect(g);
    g.connect(c.destination);
    bus.disconnect();
    bus.connect(f);
    bus.connect(an);
    solo = { f, g };
    f.type = spec.type;
    f.frequency.value = spec.f;
    f.Q.value = spec.q;
  }
  const t = c.currentTime;
  if (solo.f.type !== spec.type) solo.f.type = spec.type;
  solo.f.frequency.setTargetAtTime(spec.f, t, 0.015);
  solo.f.Q.setTargetAtTime(spec.q, t, 0.015);
  solo.g.gain.setTargetAtTime(spec.type === 'bandpass' ? Math.min(4, Math.max(1, spec.q / 1.5)) : 1, t, 0.015); // a narrow band is quiet
}

let cur = null;

/**
 * Play samples; stops whatever was playing (its onEnd still runs).
 * @param {Float32Array[]} channels
 * @returns {{tag:any, position():number, dur:number}}
 */
export function playSamples(channels, sampleRate, { from = 0, gain = 1, onEnd, tag = null } = {}) {
  stopSamples();
  const c = audioCtx();
  const n = Math.max(1, channels[0]?.length ?? 0);
  const buf = c.createBuffer(channels.length || 1, n, sampleRate);
  channels.forEach((ch, i) => buf.copyToChannel(ch, i));
  const src = c.createBufferSource();
  src.buffer = buf;
  const g = c.createGain();
  g.gain.value = gain;
  src.connect(g);
  g.connect(bus);
  const start = Math.max(0, Math.min(from, buf.duration - 0.01));
  const me = {
    src, tag, dur: buf.duration, t0: c.currentTime, from: start,
    position() { return Math.min(this.dur, this.from + (c.currentTime - this.t0)); },
  };
  src.onended = () => {
    if (cur === me) cur = null;
    onEnd?.();
  };
  src.start(0, start);
  cur = me;
  return me;
}

export function stopSamples() {
  if (!cur) return;
  const s = cur.src;
  cur = null;
  try { s.stop(); } catch { /* already stopped */ }
}

export const nowPlaying = () => cur;

/** A short beep at time `at` (the AudioContext's clock), e.g. for a count-in. Returns it, so it can be stopped. */
export function beep(at, { freq = 1000, dur = 0.07, gain = 0.25 } = {}) {
  const c = audioCtx(), o = c.createOscillator(), g = c.createGain();
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(gain, at + 0.005);
  g.gain.setValueAtTime(gain, at + dur - 0.01);
  g.gain.linearRampToValueAtTime(0, at + dur);
  o.connect(g);
  g.connect(c.destination);
  o.start(at);
  o.stop(at + dur + 0.01);
  return o;
}

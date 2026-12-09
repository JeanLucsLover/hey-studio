// Microphone input, from Navi Studio's Recorder: raw input (no echo cancelling, noise suppression or auto gain),
// one chosen channel of the interface (or both mixed), level meter, recording at 48 kHz.
import { audioCtx } from './audio.js';

const WORKLET = `class Rec extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.ch = 0; this.n = 0; this.pk = 0;
    this.port.onmessage = (e) => { const d = e.data; if ('ch' in d) this.ch = d.ch;
      if ('on' in d) { const was = this.on; this.on = d.on; if (was && !d.on) this.port.postMessage({ done: true }); } }; }
  process(inputs) { const inp = inputs[0]; if (!inp || !inp.length) return true;
    const L = inp[0].length, out = new Float32Array(L);
    if (this.ch === 2 && inp.length > 1) { for (let i = 0; i < L; i++) out[i] = (inp[0][i] + inp[1][i]) * 0.5; }
    else out.set(inp[Math.min(this.ch, inp.length - 1)]);
    let p = 0; for (let i = 0; i < L; i++) { const a = Math.abs(out[i]); if (a > p) p = a; }
    if (p > this.pk) this.pk = p;
    if (++this.n % 4 === 0) { this.port.postMessage({ peak: this.pk }); this.pk = 0; }
    if (this.on) this.port.postMessage({ chunk: out }, [out.buffer]);
    return true; } }
registerProcessor('hey-rec', Rec);`;

const M = { stream: null, src: null, node: null, loaded: false, deviceId: '', asked: null, channel: 0 };
const R = { on: false, chunks: [], len: 0, done: null };
let levelFn = () => {};

/** Called with the input peak (0..1) about 90 times a second while the mic is open. */
export function onLevel(fn) {
  levelFn = fn;
}

export async function inputs() {
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
}

export const isOpen = () => !!M.stream;
export const deviceId = () => M.deviceId;

/** Open (or reopen with new settings) the input. channel: 0 left/first, 1 right/second, 2 both mixed. */
export async function open({ deviceId = M.asked ?? '', channel = M.channel } = {}) {
  // already open on that device ('' = the system default; compare with what was asked for, not the device's own id)
  if (M.stream && M.stream.getAudioTracks()[0]?.readyState === 'live' && (deviceId === M.asked || deviceId === M.deviceId)) {
    setChannel(channel);
    return;
  }
  close();
  const c = audioCtx();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      channelCount: { ideal: 2 },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });
  if (!M.loaded) {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    await c.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    M.loaded = true;
  }
  const src = c.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(c, 'hey-rec', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
  node.port.onmessage = ({ data: d }) => {
    if (d.peak != null) levelFn(d.peak);
    if (d.chunk && R.on) { R.chunks.push(d.chunk); R.len += d.chunk.length; }
    if (d.done && R.done) { const r = R.done; R.done = null; r(); }
  };
  src.connect(node);
  M.stream = stream;
  M.src = src;
  M.node = node;
  M.deviceId = stream.getAudioTracks()[0]?.getSettings().deviceId ?? deviceId;
  M.asked = deviceId;
  setChannel(channel);
}

export function setChannel(ch) {
  M.channel = ch;
  M.node?.port.postMessage({ ch });
}

export function close() {
  M.stream?.getTracks().forEach((t) => t.stop());
  try { M.src?.disconnect(); } catch { /* gone */ }
  M.stream = M.src = M.node = null;
  M.asked = null;
  levelFn(0);
}

export const recording = () => R.on;
export const recordedSeconds = () => R.len / 48000;

export function start() {
  if (!M.node) throw new Error('Microphone is not open');
  R.chunks = [];
  R.len = 0;
  R.on = true;
  M.node.port.postMessage({ on: true });
}

/** Everything recorded so far (while recording, for the live waveform). */
export function samples() {
  const a = new Float32Array(R.len);
  let o = 0;
  for (const c of R.chunks) { a.set(c, o); o += c.length; }
  return a;
}

/** Stop and return the take (mono, 48 kHz). */
export async function stop() {
  if (!R.on) return new Float32Array(0);
  await new Promise((res) => {
    R.done = res;
    M.node?.port.postMessage({ on: false });
    setTimeout(res, 400);
  });
  R.on = false;
  const out = samples();
  R.chunks = [];
  R.len = 0;
  return out;
}

// Opus encoding for cutscene lines. In the desktop app: its own libopus (src-tauri/src/opus.rs), so it doesn't depend
// on the web view. In a browser: the browser's own encoder (WebCodecs, in Chrome and Edge). Settings match the game's
// files: CELT only (restricted low delay), full band, 20 ms frames, mono, VBR around 52 kbit/s. Every packet starts
// with TOC byte 0xF8 like the originals.
import { isApp, opusEncode } from './native-fs.js';

export const FRAME = 960;

export function opusAvailable() {
  return isApp || typeof globalThis.AudioEncoder === 'function';
}

/**
 * Encode one mono channel. `x` must be a whole number of 20 ms frames long.
 * @param {Float32Array} x  48 kHz samples
 * @returns {Promise<Uint8Array[]>} exactly x.length / 960 packets
 */
export async function encodeOpusMono(x, { bitrate = 52000 } = {}) {
  if (!opusAvailable()) throw new Error('This browser cannot encode Opus (needs Chrome, Edge or the Hey! Studio app).');
  if (x.length % FRAME) throw new Error('Opus input must be whole 20 ms frames');
  const want = x.length / FRAME;
  if (isApp) return checked(await opusEncode(x, bitrate), want);
  const config = {
    codec: 'opus',
    sampleRate: 48000,
    numberOfChannels: 1,
    bitrate,
    bitrateMode: 'variable',
    opus: { application: 'lowdelay', frameDuration: 20000, complexity: 10 },
  };
  const ok = await AudioEncoder.isConfigSupported(config);
  if (!ok.supported || ok.config?.opus?.application !== 'lowdelay') {
    throw new Error('This browser cannot make game-compatible Opus (low-delay mode missing). Update Chrome or Edge.');
  }
  const packets = [];
  let failure = null;
  const enc = new AudioEncoder({
    output(chunk) {
      const b = new Uint8Array(chunk.byteLength);
      chunk.copyTo(b);
      packets.push(b);
    },
    error(e) {
      failure = e;
    },
  });
  enc.configure(config);
  enc.encode(new AudioData({
    format: 'f32', sampleRate: 48000, numberOfFrames: x.length, numberOfChannels: 1, timestamp: 0, data: x,
  }));
  await enc.flush();
  enc.close();
  if (failure) throw failure;
  return checked(packets, want);
}

/** The first `want` packets, each one the kind the game uses. */
function checked(packets, want) {
  if (packets.length < want) throw new Error(`Opus encoder returned ${packets.length} packets, expected ${want}`);
  const out = packets.slice(0, want);
  if (out.some((p) => p[0] !== 0xf8)) throw new Error('Opus encoder produced packets the game does not use');
  return out;
}

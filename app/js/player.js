// Decoding and playing a line's original or your recording of it (Lines tab and others).
import { decodeBwav } from './bwav.js';
import { decodeWav } from './wav.js';
import * as library from './library.js';
import { nowPlaying, playSamples, stopSamples } from './audio.js';

const cache = new Map(); // "original:<id>" / "yours:<id>" -> decoded {sampleRate, channels}
const CACHE_MAX = 40;

function remember(key, audio) {
  cache.set(key, audio);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return audio;
}

/** Decoded audio of a line's original game file. */
export async function originalAudio(line) {
  const key = 'original:' + line.id;
  return cache.get(key) ?? remember(key, await decodeBwav(await library.original(line.path)));
}

/** The original as one mono channel (stereo lines averaged). */
export async function originalMono(line) {
  const a = await originalAudio(line);
  if (a.channels.length === 1) return a.channels[0];
  const m = new Float32Array(a.channels[0].length);
  for (const c of a.channels) for (let i = 0; i < m.length; i++) m[i] += c[i] / a.channels.length;
  return m;
}

/** Your recording of a line as stored (decoded WAV). */
export async function yoursAudio(line) {
  const key = 'yours:' + line.id;
  return cache.get(key) ?? remember(key, decodeWav(await library.readTake(line.id)));
}

/** Forget a cached recording (after it is replaced or removed). */
export const forget = (line) => cache.delete('yours:' + line.id);

/**
 * Play a line's original or your recording of it. Playing anything else stops it.
 * @param {'original'|'yours'} source
 */
export async function play(line, onEnd, source = 'original') {
  stopSamples();
  const audio = source === 'yours' ? await yoursAudio(line) : await originalAudio(line);
  playSamples(audio.channels, audio.sampleRate, { onEnd, tag: { id: line.id, source } });
}

export const stop = stopSamples;
export const playingId = () => nowPlaying()?.tag?.id ?? null;
/** 'original' | 'yours' | other source names, or null. */
export const playingSource = () => nowPlaying()?.tag?.source ?? null;

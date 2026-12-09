// The finished audio of a line: your recording through its mix (recorded here or imported as raw takes),
// or used as it is (imported finished WAVs).
import { decodeWav } from './wav.js';
import { fitTake, to48k } from './build.js';
import { originalMono } from './player.js';
import { renderMix } from './mixer.js';
import { mixFor } from './mixes.js';
import { mixForLine } from './game-reverb.js';
import * as library from './library.js';

export const isRaw = (info) => info?.source === 'recorded';

/** Your recording as one mono 48 kHz channel. */
export async function rawMono(line) {
  const chans = await to48k(decodeWav(await library.readTake(line.id)));
  if (chans.length === 1) return chans[0];
  const m = new Float32Array(chans[0].length);
  for (const c of chans) for (let i = 0; i < m.length; i++) m[i] += c[i] / chans.length;
  return m;
}

/** Mix a recorded take (mono 48 kHz) through the line's mix. opts.keepLength: a longer take is kept whole. */
export const mixSamples = async (line, raw, mix = mixFor(line).mix, opts = {}) =>
  renderMix(raw, await originalMono(line), mixForLine(mix, line), undefined, opts);

/** Mix a recorded line. */
export async function mixLine(line, mix) {
  return mixSamples(line, await rawMono(line), mix);
}

/**
 * For Build mod: {channels (the line's length and channel count), over, longer, resampledFrom, mix (its name)}.
 * keepLength: a recording longer than the original is kept whole (longer = the seconds past the original).
 */
export async function finishedAudio(line, info, { keepLength = false } = {}) {
  if (!isRaw(info)) return fitTake(await library.readTake(line.id), line, { keepLength });
  const raw = await rawMono(line), mix = mixFor(line).mix;
  const r = await mixSamples(line, raw, mix, { keepLength });
  return {
    channels: Array.from({ length: line.channels ?? 1 }, () => r.y),
    over: keepLength ? 0 : Math.max(0, raw.length / 48000 - line.samples / 48000),
    longer: (r.y.length - line.samples) / 48000,
    resampledFrom: null,
    mix: mix.name,
  };
}

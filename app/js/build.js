// Build mod: turn your recordings into game files and a Longshot mod folder.
//
// For each replaced line the original .bwav is rebuilt with the new audio at exactly the original's length
// (cutscenes are timed to it; a recording you let run long on the Record tab keeps its whole length instead):
// Opus for most cutscene lines, DSP-ADPCM for call-outs and a few cutscene lines.
// The archive that holds a copy of the line's header (scene .bars.zs for cutscenes, the character's prefetch
// archive for call-outs) is patched to match and recompressed the way it came.

import { buildDspBwav, buildOpusBwav, CODEC, parseBwav } from './bwav.js';
import { barsEntries, entrySamples, patchEntry, replaceEntry } from './bars.js';
import { designCoefs, encodeDsp } from './dsp.js';
import { encodeOpusMono, FRAME } from './opus.js';
import { decodeWav } from './wav.js';
import { readSarc, unzstd, zstdCompress } from './formats.js';
import { zipWriter } from './zip.js';

const RATE = 48000;
const FADE = 480; // 10 ms fade where a recording is cut to the original's length

/** Resample to 48 kHz with the browser's audio engine. */
export async function to48k({ sampleRate, channels }) {
  if (sampleRate === RATE) return channels;
  if (typeof OfflineAudioContext !== 'function') throw new Error(`Recording is ${sampleRate} Hz; 48000 Hz needed`);
  const n = channels[0].length;
  const ctx = new OfflineAudioContext(channels.length, Math.ceil((n * RATE) / sampleRate), RATE);
  const buf = ctx.createBuffer(channels.length, n, sampleRate);
  channels.forEach((c, i) => buf.copyToChannel(c, i));
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  return channels.map((_, i) => out.getChannelData(i));
}

/**
 * Fit a recording to a line: 48 kHz, the line's channel count, exactly its length (or, with keepLength, at least
 * its length: a longer recording is kept whole).
 * @returns {Promise<{channels: Float32Array[], over: number, longer: number, resampledFrom: number|null}>}
 *   over = seconds of recording that did not fit (cut off with a short fade); longer = seconds kept past the original
 */
export async function fitTake(wavBytes, line, { keepLength = false } = {}) {
  const wav = decodeWav(wavBytes);
  const src = await to48k(wav);
  const ns = keepLength ? Math.max(line.samples, src[0].length) : line.samples;
  const want = line.channels ?? 1;
  let chans;
  if (want === 1) {
    const m = new Float32Array(src[0].length);
    for (const c of src) for (let i = 0; i < m.length; i++) m[i] += c[i] / src.length;
    chans = [m];
  } else {
    chans = Array.from({ length: want }, (_, i) => src[Math.min(i, src.length - 1)]);
  }
  const n = chans[0].length;
  const out = chans.map((c) => {
    const y = new Float32Array(ns);
    y.set(c.subarray(0, ns));
    if (n > ns) for (let i = 0; i < Math.min(FADE, ns); i++) y[ns - 1 - i] *= i / FADE;
    return y;
  });
  return {
    channels: out,
    over: Math.max(0, (n - ns) / RATE),
    longer: (ns - line.samples) / RATE,
    resampledFrom: wav.sampleRate === RATE ? null : wav.sampleRate,
  };
}

/** New .bwav for a line from fitted audio, in the original's format (and the audio's length). */
export async function encodeLine(orig, channels) {
  const info = parseBwav(orig);
  const samples = channels[0].length;
  if (samples < info.samples) throw new Error('Audio is shorter than the original line');
  if (info.codec === CODEC.OPUS) {
    const streams = [];
    for (const x of channels) {
      const nfr = Math.ceil(x.length / FRAME);
      const y = new Float32Array(nfr * FRAME);
      y.set(x);
      streams.push({ packets: await encodeOpusMono(y) });
    }
    return buildOpusBwav(orig, streams, samples);
  }
  if (info.codec === CODEC.DSP) {
    const out = channels.map((x, c) => {
      const s = new Float64Array(x.length);
      for (let i = 0; i < x.length; i++) s[i] = x[i] * 32767;
      const coefs = designCoefs(s, info.channels[c].coefs);
      return { coefs, data: encodeDsp(s, coefs) };
    });
    return buildDspBwav(orig, out, samples);
  }
  throw new Error('Unsupported audio format in the original file');
}

/**
 * Build every game file the mod needs.
 * @param {object} p
 *   lines      catalogue lines that have a recording
 *   audioFor   (line) => Promise<{channels, over, resampledFrom}>  the finished audio, fitted to the line
 *   lib        library (original(path))
 *   onProgress (done, total, what)
 *   signal
 * @returns {Promise<{files: Map<string, Uint8Array>, report: object[], archives: string[]}>}
 */
export async function buildFiles({ lines, audioFor, lib, onProgress = () => {}, signal }) {
  const files = new Map();
  const report = [];
  const byArchive = new Map();
  const total = lines.length + new Set(lines.map((l) => l.archive).filter(Boolean)).size;
  let done = 0;

  for (const line of lines) {
    signal?.throwIfAborted();
    const orig = await lib.original(line.path);
    const fit = await audioFor(line);
    const file = await encodeLine(orig, fit.channels);
    if (!line.inArchive) files.set(line.path, file); // a sound kept inside its archive goes back in there, below
    report.push({ id: line.id, who: line.who, kind: line.kind, over: fit.over, longer: fit.longer ?? 0, resampledFrom: fit.resampledFrom });
    if (line.archive) {
      if (!byArchive.has(line.archive)) byArchive.set(line.archive, []);
      byArchive.get(line.archive).push({ line, file, origSamples: parseBwav(orig).samples });
    }
    onProgress(++done, total, line.id);
  }

  let dict = null;
  for (const [path, changed] of byArchive) {
    signal?.throwIfAborted();
    const z = await lib.original(path);
    let d, useDict = false;
    try {
      d = await unzstd(z);
    } catch {
      dict ??= readSarc(await unzstd(await lib.original('Pack/ZsDic.pack.zs'))).get('zs.zsdic');
      d = await unzstd(z, dict);
      useDict = true;
    }
    d = d.slice();
    const entries = new Map(barsEntries(d).map((e) => [e.name, e]));
    for (const { line, file, origSamples } of changed) {
      const name = line.path.split('/').pop().replace(/\.bwav$/, '');
      const e = entries.get(name);
      if (line.inArchive) {
        if (!e) throw new Error(`${line.id}: no entry in ${path.split('/').pop()}`);
        replaceEntry(d, e, file);
        continue;
      }
      // A few voice sounds have no header copy there, or (from an older extraction) a different sound of its own:
      // leave the archive's entry alone.
      if (line.kind === 'sound' && (!e || entrySamples(d, e) !== origSamples)) continue;
      if (!e) throw new Error(`${line.id}: no entry in ${path.split('/').pop()}`);
      patchEntry(d, e, file);
    }
    files.set(path, await zstdCompress(d, useDict ? dict : null));
    onProgress(++done, total, path.split('/').pop());
  }
  return { files, report, archives: [...byArchive.keys()] };
}

// ---------- the mod folder ----------

const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mod';
// deno-lint-ignore no-control-regex
export const folderName = (s) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim() || 'Voice mod';

/** mod.json contents. */
export function modJson({ name, author, version }) {
  const id = (author ? slug(author) + '/' : '') + slug(name);
  return { id, name, version: version || '1.0.0' };
}

/**
 * Write the mod into `parent` as <name>/mod.json + <name>/romfs/... A folder of the same name that is already a
 * mod (has mod.json) is rebuilt: its old romfs is replaced. Any other existing folder is left alone.
 * @returns {Promise<{folder: string, replaced: boolean}>}
 */
export async function writeMod(parent, meta, files, onProgress = () => {}) {
  let name = folderName(meta.name), replaced = false;
  for (let i = 2; ; i++) {
    let existing = null;
    try {
      existing = await parent.getDirectoryHandle(name);
    } catch { /* free */ }
    if (!existing) break;
    let isMod = false;
    try {
      await existing.getFileHandle('mod.json');
      isMod = true;
    } catch { /* not a mod */ }
    if (isMod) {
      // the old build's files go first, so none of them survive into the new one; if some can't be removed (the game
      // or Longshot has them open), stop here and say so, rather than leave a mix of old and new files
      try {
        await existing.removeEntry('romfs', { recursive: true });
      } catch (e) {
        if (e?.name !== 'NotFoundError') {
          throw new Error(`Couldn't replace the earlier build of "${name}": ${e?.message || e}. Close the game and Longshot, then build again.`);
        }
      }
      replaced = true;
      break;
    }
    name = `${folderName(meta.name)} (${i})`;
  }
  const root = await parent.getDirectoryHandle(name, { create: true });
  await writeAt(root, ['mod.json'], new TextEncoder().encode(JSON.stringify(modJson(meta), null, 2) + '\n'));
  let n = 0;
  for (const [path, bytes] of files) {
    await writeAt(root, ['romfs', ...path.split('/')], bytes);
    onProgress(++n, files.size);
  }
  return { folder: name, replaced };
}

/**
 * The mod as one .zip to share, next to its folder: "<folder> <version>.zip", holding <folder>/mod.json and
 * <folder>/romfs/…, so it unzips straight into Longshot's mods folder. Replaces a zip of the same name.
 * @returns {Promise<{name: string, bytes: number}>}
 */
export async function writeModZip(parent, folder, meta, files, onProgress = () => {}) {
  const name = `${folder} ${folderName(meta.version || '1.0.0')}.zip`;
  const w = await (await parent.getFileHandle(name, { create: true })).createWritable();
  try {
    const zip = zipWriter((b) => w.write(b));
    await zip.add(`${folder}/mod.json`, new TextEncoder().encode(JSON.stringify(modJson(meta), null, 2) + '\n'));
    let n = 0;
    for (const [path, bytes] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
      await zip.add(`${folder}/romfs/${path}`, bytes);
      onProgress(++n, files.size);
    }
    await zip.close();
    await w.close();
    return { name, bytes: zip.size };
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
}

async function writeAt(root, parts, bytes) {
  let d = root;
  for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
  const w = await (await d.getFileHandle(parts.at(-1), { create: true })).createWritable();
  await w.write(bytes);
  await w.close();
}

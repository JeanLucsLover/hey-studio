// Build mod checks against your own game files:
//  1. rebuilding every voice .bwav from its own audio data gives the original bytes back (layout, CRC), and
//     patching every archive entry with the original file leaves the archive unchanged;
//  2. call-outs encoded from the Navi project's finished WAVs match the Navi mod v1.0.3 made by the Python
//     pipeline (when those folders exist).
// Opus encoding needs the browser (WebCodecs), so cutscene encoding is checked in the app, not here.
//   deno test -A tests/build_test.js
import { openNup } from '../app/js/nup.js';
import { planLines } from '../app/js/catalogue.js';
import { buildDspBwav, buildOpusBwav, CODEC, crc32, decodeDspChannel, opusStream, parseBwav } from '../app/js/bwav.js';
import { encodeWav } from '../app/js/wav.js';
import { barsEntries, entrySamples, patchEntry, replaceEntry } from '../app/js/bars.js';
import { archiveSounds } from '../app/js/voice-sounds.js';
import { encodeLine, fitTake } from '../app/js/build.js';
import { readSarc, unzstd } from '../app/js/formats.js';
import { defaultNup, denoFileSource, localPath } from './util.js';

const NAVI = localPath('HEY_NAVI', 'navi');
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const nup = await openNup(await denoFileSource(defaultNup()));
const speakers = JSON.parse(await Deno.readTextFile(new URL('../app/data/speakers.json', import.meta.url)));
const { lines } = planLines(nup.romfs, speakers.lines);
const dict = readSarc(await unzstd(await nup.read('Pack/ZsDic.pack.zs'))).get('zs.zsdic');
const openArchive = async (path) => {
  const z = await nup.read(path);
  try {
    return await unzstd(z);
  } catch {
    return await unzstd(z, dict);
  }
};

Deno.test('rebuilding every voice file and archive entry from its own data is lossless', async () => {
  const count = { opus: 0, stereo: 0, dsp: 0, entries: 0 };
  const files = new Map();
  for (const l of lines) {
    const d = await nup.read(l.path);
    const info = parseBwav(d);
    let rebuilt;
    if (info.codec === CODEC.OPUS) {
      rebuilt = buildOpusBwav(d, info.channels.map((ch) => opusStream(d, ch)));
      count.opus++;
      if (info.channels.length > 1) count.stereo++;
    } else {
      rebuilt = buildDspBwav(d, info.channels.map((ch, c) => ({
        coefs: ch.coefs,
        data: d.subarray(ch.offset, c + 1 < info.channels.length ? info.channels[c + 1].offset : d.length),
      })));
      count.dsp++;
    }
    if (!same(rebuilt, d)) throw new Error('rebuild differs: ' + l.id);
    files.set(l.path, d);
  }
  const byArchive = Map.groupBy(lines.filter((l) => l.archive), (l) => l.archive);
  const missing = [];
  for (const [path, ls] of byArchive) {
    const d = await openArchive(path);
    const copy = d.slice();
    const entries = new Map(barsEntries(copy).map((e) => [e.name, e]));
    for (const l of ls) {
      const e = entries.get(l.path.split('/').pop().replace(/\.bwav$/, ''));
      if (!e) { missing.push(l.id); continue; }
      if (l.kind === 'sound' && entrySamples(copy, e) !== parseBwav(files.get(l.path)).samples) { count.ownCopy = (count.ownCopy ?? 0) + 1; continue; } // build leaves these alone
      patchEntry(copy, e, files.get(l.path));
      count.entries++;
    }
    if (!same(copy, d)) throw new Error('patching with the original changed ' + path);
  }
  console.log(count, 'lines without an archive entry:', missing.length, missing.slice(0, 5));
  if (missing.some((id) => !lines.find((l) => l.id === id && l.kind === 'sound'))) throw new Error('archive entries missing');
});

Deno.test('voice sounds kept inside their archive: found, rebuilt and written back losslessly', async () => {
  const all = planLines(nup.romfs, speakers.lines);
  const ls = all.lines.map((l) => ({ ...l }));
  const found = await archiveSounds(nup.romfs, ls, all.archives, openArchive);
  const inA = ls.filter((l) => l.inArchive);
  const added = inA.filter((l) => !all.lines.some((x) => x.id === l.id));
  console.log(inA.length, 'kept inside an archive:', added.length, 'with no stream file,', inA.length - added.length, 'playing an archive copy of their own');
  if (added.length < 140 || inA.length - added.length < 10) throw new Error('fewer in-archive sounds than expected');
  for (const [path, group] of Map.groupBy(inA, (l) => l.archive)) {
    const d = await openArchive(path), copy = d.slice();
    const entries = new Map(barsEntries(copy).map((e) => [e.name, e]));
    for (const l of group) {
      const orig = found.get(l.id), info = parseBwav(orig);
      if (info.prefetch || info.channels.length !== 1) throw new Error(l.id + ': not a whole mono sound');
      const ch = info.channels[0];
      const rebuilt = buildDspBwav(orig, [{ coefs: ch.coefs, data: orig.subarray(ch.offset) }]);
      if (!same(rebuilt, orig)) throw new Error('rebuild differs: ' + l.id);
      replaceEntry(copy, entries.get(l.id), rebuilt);
    }
    if (!same(copy, d)) throw new Error('writing the originals back changed ' + path);
  }
  // a new sound of the same length fits; a longer one is refused
  const l = inA[0], orig = found.get(l.id), info = parseBwav(orig);
  const d = await openArchive(l.archive), e = barsEntries(d).find((x) => x.name === l.id);
  const tone = Float32Array.from({ length: info.samples }, (_, i) => 0.3 * Math.sin(i / 7));
  replaceEntry(d, e, await encodeLine(orig, [tone]));
  const back = parseBwav(d.subarray(e.bwav));
  if (back.samples !== info.samples) throw new Error('length changed');
  let refused = false;
  try { replaceEntry(d, e, await encodeLine(orig, [new Float32Array(info.samples + 4800)])); } catch { refused = true; }
  if (!refused) throw new Error('a longer sound was written into the archive');
});

Deno.test('Navi call-outs encode like the Navi mod v1.0.3', async () => {
  let processed;
  try {
    processed = [...Deno.readDirSync(`${NAVI}/1 Lines to record/processed`)].map((e) => e.name);
  } catch {
    console.log('Navi project not found (HEY_NAVI), skipped');
    return;
  }
  const mod = `${NAVI}/3 Releases/v1.0.3 mod folder/romfs`;
  const callouts = lines.filter((l) => l.kind === 'callout' && processed.includes(l.id + '.wav'));
  let identical = 0, worst = Infinity, n = 0;
  const built = new Map();
  for (const l of callouts) {
    let ref;
    try {
      ref = await Deno.readFile(`${mod}/${l.path}`);
    } catch {
      continue;
    }
    const orig = await nup.read(l.path);
    const fit = await fitTake(await Deno.readFile(`${NAVI}/1 Lines to record/processed/${l.id}.wav`), { ...l, ...meta(orig) });
    const file = await encodeLine(orig, fit.channels);
    built.set(l.path, file);
    if (file.length !== orig.length) throw new Error('length changed: ' + l.id);
    if (same(file, ref)) identical++;
    // quality: decoded result against the input
    const dec = decodeDspChannel(file, parseBwav(file).channels[0]);
    let sig = 0, err = 0;
    for (let i = 0; i < dec.length; i++) {
      const x = Math.max(-32768, Math.min(32767, Math.round(fit.channels[0][i] * 32767)));
      sig += x * x;
      err += (x - dec[i]) ** 2;
    }
    worst = Math.min(worst, 10 * Math.log10(sig / (err + 1e-9) + 1e-12));
    n++;
  }
  console.log(`call-outs built: ${n}, byte-identical to v1.0.3: ${identical}, worst ADPCM SNR ${worst.toFixed(1)} dB`);
  if (!n) return;
  if (worst < 15) throw new Error('ADPCM quality too low');

  // the Navi prefetch archive, patched with our files, against v1.0.3's
  const path = 'Sound/Resource/NV_USen_Custom_Navi.bars.zs';
  const d = (await openArchive(path)).slice();
  const entries = new Map(barsEntries(d).map((e) => [e.name, e]));
  for (const [p, f] of built) patchEntry(d, entries.get(p.split('/').pop().replace(/\.bwav$/, '')), f);
  const ref = await unzstd(await Deno.readFile(`${mod}/${path}`));
  let diff = 0;
  for (let i = 0; i < d.length; i++) if (d[i] !== ref[i]) diff++;
  console.log(`prefetch archive: ${d.length === ref.length ? 'same size' : 'SIZE DIFFERS'}, ${diff} bytes differ from v1.0.3`);
  if (d.length !== ref.length) throw new Error('archive size differs');
});

function meta(orig) {
  const i = parseBwav(orig);
  return { samples: i.samples, channels: i.channels.length };
}

Deno.test('a line kept longer than the original (Keep long lines whole)', async () => {
  for (const kind of ['callout', 'cutscene']) {
    let l = null;
    for (const c of lines.filter((x) => x.kind === kind && x.archive)) {
      if (parseBwav(await nup.read(c.path)).codec === CODEC.DSP) { l = c; break; }
    }
    if (!l) throw new Error('no DSP ' + kind);
    const orig = await nup.read(l.path);
    const m = meta(orig), extra = 48000; // one second longer
    const n = m.samples + extra;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = 0.3 * Math.sin(i * 0.05) * Math.sin(i * 0.0003);
    const wav = encodeWav([x], 48000);

    const cut = await fitTake(wav, { ...l, ...m });
    if (cut.channels[0].length !== m.samples || Math.abs(cut.over - 1) > 1e-3) throw new Error('normally cut to the original');
    const fit = await fitTake(wav, { ...l, ...m }, { keepLength: true });
    if (fit.channels[0].length !== n || fit.over !== 0 || Math.abs(fit.longer - 1) > 1e-3) throw new Error('kept whole');

    const file = await encodeLine(orig, fit.channels);
    const info = parseBwav(file);
    const v = new DataView(file.buffer, file.byteOffset);
    if (info.samples !== n || v.getUint32(0x1c, true) !== n) throw new Error('header length');
    if (file.length !== info.channels[0].offset + Math.ceil(n / 14) * 8) throw new Error('file size');
    if (crc32(file.subarray(info.channels[0].offset)) !== info.crc) throw new Error('CRC');
    const dec = decodeDspChannel(file, info.channels[0]);
    if (dec.length !== n) throw new Error('decodes to ' + dec.length);
    let sig = 0, err = 0;
    for (let i = 0; i < n; i++) {
      const s = Math.round(fit.channels[0][i] * 32767);
      sig += s * s;
      err += (s - dec[i]) ** 2;
    }
    const snr = 10 * Math.log10(sig / err);
    if (snr < 15) throw new Error('ADPCM quality ' + snr.toFixed(1));

    const d = (await openArchive(l.archive)).slice();
    const e = barsEntries(d).find((e) => e.name === l.path.split('/').pop().replace(/\.bwav$/, ''));
    const before = d.slice();
    patchEntry(d, e, file);
    const av = new DataView(d.buffer, d.byteOffset);
    if (av.getUint32(e.bwav + 0x18, true) !== n) throw new Error('archive length');
    if (av.getUint32(e.bwav + 0x08, true) !== info.crc) throw new Error('archive CRC');
    let changed = 0;
    for (let i = 0; i < d.length; i++) if (d[i] !== before[i] && (i < e.bwav || i >= e.bwav + 0x80)) changed++;
    console.log(`${kind} ${l.id}: ${m.samples} -> ${n} samples, SNR ${snr.toFixed(1)} dB, bytes changed outside the header copy: ${changed}`);
  }
});

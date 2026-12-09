// Runs the full extraction against your own .nup into a temporary folder, then checks the result and
// compares decoded call-outs (DSP-ADPCM) with the Navi project's exported WAVs when they are available.
//   deno test -A tests/extract_test.js
import { extract, inspect } from '../app/js/extract.js';
import { decodeDspChannel, parseBwav } from '../app/js/bwav.js';
import { defaultNup, denoFileSource, localPath } from './util.js';

const GAME_WAVS = localPath('HEY_GAME_WAVS', 'gameWavs');

Deno.test('extract every voice line from the .nup', async () => {
  const out = await Deno.makeTempDir({ prefix: 'hey-extract-' });
  try {
    const lib = {
      async saveOriginal(path, bytes) {
        const p = `${out}/originals/${path}`;
        await Deno.mkdir(p.slice(0, p.lastIndexOf('/')), { recursive: true });
        await Deno.writeFile(p, bytes);
      },
      saveCatalogue: (c) => Deno.writeTextFile(`${out}/catalogue.json`, JSON.stringify(c, null, 1)),
    };
    const speakers = JSON.parse(await Deno.readTextFile(new URL('../app/data/speakers.json', import.meta.url)));
    const t0 = performance.now();
    const info = await inspect(await denoFileSource(defaultNup()));
    if (!info.supported) throw new Error('unsupported version ' + info.version);
    const cat = await extract(info.nup, { speakers, lib });
    const secs = ((performance.now() - t0) / 1000).toFixed(1);

    const by = (k) => cat.lines.filter((l) => l.kind === k).length;
    const noText = cat.lines.filter((l) => l.kind === 'cutscene' && !l.text).map((l) => l.id);
    const who = {};
    for (const l of cat.lines) who[l.who] = (who[l.who] ?? 0) + 1;
    console.log(`${secs}s`, { cutscene: by('cutscene'), callout: by('callout'), message: by('message') },
      'archives', cat.archives.length, 'errors', cat.errors.length, 'cutscenes without text', noText.length, noText.slice(0, 5));
    console.log(who);
    if (cat.errors.length) throw new Error(JSON.stringify(cat.errors.slice(0, 5)));
    if (by('cutscene') !== 895) throw new Error('expected 895 cutscene lines');
    if (cat.lines.some((l) => l.who === 'Unknown')) throw new Error('line without speaker');

    // DSP decode vs the WAVs exported by the Python pipeline (data chunk, 16-bit PCM)
    let compared = 0;
    for (const l of cat.lines.filter((l) => l.kind === 'callout' && l.who === 'Navi').slice(0, 10)) {
      let ref;
      try {
        ref = await Deno.readFile(`${GAME_WAVS}/character_callouts/Navi/${l.id}.wav`);
      } catch {
        continue;
      }
      const d = await Deno.readFile(`${out}/originals/${l.path}`);
      const pcm = decodeDspChannel(d, parseBwav(d).channels[0]);
      const data = wavData(ref);
      const got = new Uint8Array(pcm.buffer, 0, pcm.byteLength);
      if (got.length !== data.length || got.some((x, i) => x !== data[i])) throw new Error('PCM differs for ' + l.id);
      compared++;
    }
    console.log('DSP lines identical to the Python export:', compared);
  } finally {
    await Deno.remove(out, { recursive: true });
  }
});

function wavData(w) {
  const v = new DataView(w.buffer, w.byteOffset, w.byteLength);
  for (let p = 12; p + 8 <= w.length;) {
    const id = String.fromCharCode(...w.subarray(p, p + 4)), n = v.getUint32(p + 4, true);
    if (id === 'data') return w.subarray(p + 8, p + 8 + n);
    p += 8 + n + (n & 1);
  }
  throw new Error('no data chunk');
}

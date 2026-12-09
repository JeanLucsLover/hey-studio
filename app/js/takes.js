// Adding your recordings: WAV files are matched to lines by file name (or dropped onto a line: addTakeFor). Accepted names (any case):
//   the line id as exported (Dm_Kokiri_0030--Dm_Kokiri_0030_Text_005_b.wav, NV_USen_Custom_Navi_Angry00.wav),
//   the label alone (Dm_Kokiri_0030_Text_005_b.wav, as Navi Studio saved them), or the game file's own name.
import { decodeWav } from './wav.js';
import * as library from './library.js';

export function nameIndex(lines) {
  const m = new Map(), labels = new Map();
  for (const l of lines) labels.set(l.label.toLowerCase(), (labels.get(l.label.toLowerCase()) ?? 0) + 1);
  for (const l of lines) {
    m.set(l.id.toLowerCase(), l);
    m.set(l.path.split('/').pop().replace(/\.bwav$/i, '').toLowerCase(), l);
    if (labels.get(l.label.toLowerCase()) === 1 && !m.has(l.label.toLowerCase())) m.set(l.label.toLowerCase(), l);
  }
  return m;
}

/** Every File in a drop (folders included). */
export async function droppedFiles(dataTransfer) {
  const entries = [...dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dataTransfer.files];
  const out = [];
  const walk = async (e) => {
    if (e.isFile) out.push(await new Promise((res, rej) => e.file(res, rej)));
    else if (e.isDirectory) {
      const r = e.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => r.readEntries(res, rej));
        if (!batch.length) break;
        for (const c of batch) await walk(c);
      }
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

/**
 * Store the files that match a line. source: 'imported' = finished, used as is; 'recorded' = raw takes to mix here.
 * @param {File[]} files
 * @returns {Promise<{added: object[], replaced: number, unmatched: string[], unreadable: {name, error}[], ignored: number}>}
 *   added: [{line, seconds, over}] over = seconds longer than the original (will be cut)
 */
export async function addTakes(files, lines, onProgress = () => {}, source = 'imported') {
  const index = nameIndex(lines);
  const have = await library.yours();
  const res = { added: [], replaced: 0, unmatched: [], unreadable: [], ignored: 0 };
  let done = 0;
  for (const f of files) {
    onProgress(++done, files.length);
    if (!/\.wav$/i.test(f.name)) { res.ignored++; continue; }
    const line = index.get(f.name.replace(/\.wav$/i, '').toLowerCase());
    if (!line) { res.unmatched.push(f.name); continue; }
    const bytes = new Uint8Array(await f.arrayBuffer());
    let wav;
    try {
      wav = decodeWav(bytes);
    } catch (e) {
      res.unreadable.push({ name: f.name, error: e.message });
      continue;
    }
    const seconds = wav.channels[0].length / wav.sampleRate;
    const prev = have[line.id];
    if (prev) {
      res.replaced++;
      if (!prev.inTakes) { // keep the recording this replaces among the line's earlier takes, as addTakeFor does
        try {
          await library.saveRawTake(line.id, await library.readTake(line.id));
        } catch (e) {
          if (e?.name !== 'NotFoundError') throw e; // the old file is gone: nothing to keep
        }
      }
    }
    await library.saveTake(line.id, bytes, {
      source, file: f.name, seconds: Math.round(seconds * 100) / 100, sampleRate: wav.sampleRate, channels: wav.channels.length,
    });
    res.added.push({ line, seconds, over: seconds - line.samples / line.sampleRate });
  }
  return res;
}

/**
 * Store one WAV as a line's recording, whatever the file is called (it was dropped onto that line). It is kept under
 * the line's own name, and also among the line's earlier takes; the recording it replaces goes there too, so
 * nothing is lost. Throws if the file can't be read.
 * @returns {Promise<{line, seconds: number, over: number, replaced: boolean}>}
 */
export async function addTakeFor(line, file, source = 'imported') {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const wav = decodeWav(bytes);
  const seconds = wav.channels[0].length / wav.sampleRate;
  const prev = (await library.yours())[line.id], replaced = !!prev;
  if (replaced && !prev.inTakes) { // inTakes: it came in this way, so it is among the earlier takes already
    try {
      await library.saveRawTake(line.id, await library.readTake(line.id));
    } catch { /* the old file is gone: nothing to keep */ }
  }
  await library.saveTake(line.id, bytes, {
    source, file: file.name, seconds: Math.round(seconds * 100) / 100, sampleRate: wav.sampleRate, channels: wav.channels.length,
    inTakes: true,
  });
  await library.saveRawTake(line.id, bytes);
  return { line, seconds, over: seconds - line.samples / line.sampleRate, replaced };
}

/** The WAV files in a list of files. */
export const wavsIn = (files) => files.filter((f) => /\.wav$/i.test(f.name));

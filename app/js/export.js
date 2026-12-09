// Save lines as tagged WAVs (Artist = speaker, Title = line id, Genre = kind, Comment = words): the originals, your
// recordings, or your recordings mixed. Each export gets its own folder inside the one the user picks:
//   Hey! Studio export <date> <time>[ - what]/<character>/<kind>/<line id>.wav, plus voice_catalogue.csv
// Files are named by line id, so recordings exported here can be added back on the Lines tab as they are.
import { KIND } from './catalogue.js';
import { originalAudio } from './player.js';
import { encodeWav } from './wav.js';

// deno-lint-ignore no-control-regex
const safe = (s) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');

/**
 * @param {object[]} lines
 * @param {object} o
 *   audioOf  (line) => Promise<{channels, sampleRate}>  what to save for a line (default: the original)
 *   label    added to the folder's name, e.g. "your recordings"
 *   bits     16 or 24
 * @returns {Promise<{parent, folder, count, folders: Map, failed: {line, error}[]}>}
 */
export async function exportWavs(lines, { audioOf = originalAudio, label = '', bits = 16, onProgress = () => {}, signal } = {}) {
  const parent = await globalThis.showDirectoryPicker({ id: 'hey-export', mode: 'readwrite', startIn: 'music' });
  const name = await freeName(parent, exportName(new Date()) + (label ? ' - ' + label : ''));
  const root = await parent.getDirectoryHandle(name, { create: true });
  const rows = [['file', 'who', 'kind', 'seconds', 'text']];
  const folders = new Map(); // "Character\Kind" -> number of files
  const failed = [];
  let done = 0, count = 0;
  for (const line of lines) {
    signal?.throwIfAborted();
    const kind = KIND[line.kind];
    const rel = [safe(line.who), kind.folder, safe(line.id) + '.wav'];
    let audio;
    try {
      audio = await audioOf(line);
    } catch (e) {
      failed.push({ line, error: e.message || String(e) });
      onProgress(++done, lines.length);
      continue;
    }
    const wav = encodeWav(audio.channels, audio.sampleRate, {
      title: line.id, artist: line.who, genre: kind.label, comment: line.text,
    }, bits);
    await writeAt(root, rel, wav);
    const f = rel.slice(0, -1).join('\\');
    folders.set(f, (folders.get(f) ?? 0) + 1);
    const seconds = Math.round((audio.channels[0].length / audio.sampleRate) * 100) / 100;
    rows.push([rel.join('/'), line.who, kind.label, seconds, line.text ?? '']);
    count++;
    onProgress(++done, lines.length);
  }
  const csv = '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  await writeAt(root, ['voice_catalogue.csv'], new TextEncoder().encode(csv));
  return { parent: parent.name, folder: name, count, folders, failed };
}

const pad = (n) => String(n).padStart(2, '0');
export const exportName = (d) =>
  `Hey! Studio export ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;

// "name", or "name (2)", "name (3)"... if that folder already exists.
async function freeName(dir, name) {
  for (let i = 1; ; i++) {
    const n = i === 1 ? name : `${name} (${i})`;
    try {
      await dir.getDirectoryHandle(n);
    } catch {
      return n;
    }
  }
}

async function writeAt(root, parts, bytes) {
  let d = root;
  for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create: true });
  const w = await (await d.getFileHandle(parts.at(-1), { create: true })).createWritable();
  await w.write(bytes);
  await w.close();
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

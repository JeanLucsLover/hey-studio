// The app's private library of extracted game files, kept in the browser's origin-private file system (OPFS).
// Inside the Tauri app this lives in the app's own data folder; nothing is shared or uploaded.
//   hey-studio/originals/<romfs path>   untouched copies of the game files
//   hey-studio/catalogue.json           every voice line: who, kind, text, audio details
//   hey-studio/yours/<line id>.wav      your recordings (kept when you extract again)
//   hey-studio/yours.json               which lines have one: {id: {source, file, addedAt, seconds, sampleRate, channels, long?}}
//                                       source 'recorded' (made here, mixed when building) or 'imported' (used as is)
//   hey-studio/takes/<line id>/<time>.wav  every take recorded here, untouched, so none is ever lost
//   hey-studio/roundtrips/<id>.json     the round trips you exported
// Your recordings, takes and round trips belong to a mod (projects.js): the first mod's are where they always were,
// every other mod's are the same names under hey-studio/mods/<mod id>/. The originals and the catalogue are shared.

import { dir, dirOf } from './projects.js';

const ROOT = 'hey-studio';

async function root() {
  const opfs = await navigator.storage.getDirectory();
  return opfs.getDirectoryHandle(ROOT, { create: true });
}

async function dirFor(path, create) {
  let d = await root();
  const parts = path.split('/');
  for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create });
  return { dir: d, name: parts.at(-1) };
}

export async function writeFile(path, bytes) {
  const { dir, name } = await dirFor(path, true);
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
}

export async function readFile(path) {
  const { dir, name } = await dirFor(path, false);
  const f = await (await dir.getFileHandle(name)).getFile();
  return new Uint8Array(await f.arrayBuffer());
}

export const original = (romfsPath) => readFile('originals/' + romfsPath);
export const saveOriginal = (romfsPath, bytes) => writeFile('originals/' + romfsPath, bytes);

export async function loadCatalogue() {
  try {
    return JSON.parse(new TextDecoder().decode(await readFile('catalogue.json')));
  } catch {
    return null;
  }
}

export const saveCatalogue = (cat) => writeFile('catalogue.json', new TextEncoder().encode(JSON.stringify(cat)));

/** A file of the current mod (round trips). */
export const writeMine = (path, bytes) => writeFile(dir() + path, bytes);
export const readMine = (path) => readFile(dir() + path);

/** How many recordings a mod has. */
export async function recordingsOf(p) {
  try {
    return Object.keys(JSON.parse(new TextDecoder().decode(await readFile(dirOf(p) + 'yours.json')))).length;
  } catch {
    return 0;
  }
}

/** What belongs to a mod in its folder: which lines have a recording, the recordings, every take, the round trips. */
export const MOD_FILES = ['yours.json', 'yours', 'takes', 'roundtrips'];

/** Every file of a mod, as paths inside its folder (e.g. "takes/<line id>/<time>.wav"). */
export async function modFiles(p) {
  let d = await root();
  for (const part of dirOf(p).split('/').filter(Boolean)) {
    try {
      d = await d.getDirectoryHandle(part);
    } catch {
      return [];
    }
  }
  const out = [];
  const walk = async (h, path) => {
    for await (const [name, c] of h.entries()) {
      if (c.kind === 'file') out.push(path + name);
      else await walk(c, path + name + '/');
    }
  };
  for (const name of MOD_FILES) {
    const f = await d.getFileHandle(name).catch(() => null);
    if (f) { out.push(name); continue; }
    const sub = await d.getDirectoryHandle(name).catch(() => null);
    if (sub) await walk(sub, name + '/');
  }
  return out.sort();
}

/** Delete a mod's recordings, takes and round trips for good. */
export async function removeModFiles(p) {
  const r = await root();
  if (!p.first) {
    const mods = await r.getDirectoryHandle('mods').catch(() => null);
    await mods?.removeEntry(p.id, { recursive: true }).catch(() => {});
    return;
  }
  for (const name of ['yours', 'yours.json', 'takes', 'roundtrips']) await r.removeEntry(name, { recursive: true }).catch(() => {});
}

/** Remove everything extracted (used before a fresh extraction). Your recordings stay. */
export async function clear() {
  const r = await root();
  for (const name of ['originals', 'catalogue.json']) await r.removeEntry(name, { recursive: true }).catch(() => {});
}

// ---------- your recordings ----------

let yoursIndex = null;

export async function yours() {
  if (yoursIndex) return yoursIndex;
  try {
    yoursIndex = JSON.parse(new TextDecoder().decode(await readFile(dir() + 'yours.json')));
  } catch {
    yoursIndex = {};
  }
  return yoursIndex;
}

const saveYours = () => writeFile(dir() + 'yours.json', new TextEncoder().encode(JSON.stringify(yoursIndex)));
const takePath = (id) => `${dir()}yours/${id}.wav`;

export async function saveTake(id, bytes, meta) {
  await yours();
  await writeFile(takePath(id), bytes);
  const long = yoursIndex[id]?.long; // "let it run long" belongs to the line, so a new take keeps it
  yoursIndex[id] = { ...meta, ...(long ? { long } : {}), addedAt: new Date().toISOString() };
  await saveYours();
}

/** Let a line's recording run past the original's length in the mod (true), or cut it there (false, the default). */
export async function setRunLong(id, on) {
  await yours();
  if (!yoursIndex[id]) return;
  if (on) yoursIndex[id].long = true;
  else delete yoursIndex[id].long;
  await saveYours();
}

export const readTake = (id) => readFile(takePath(id));

/** Remove a line's recording. A copy goes into the line's earlier takes first (unless one is there already), so it
 *  can always be brought back from the Record tab. */
export async function removeTake(id) {
  await yours();
  if (yoursIndex[id] && !yoursIndex[id].inTakes) {
    try {
      await saveRawTake(id, await readTake(id));
    } catch { /* no file left to keep */ }
  }
  delete yoursIndex[id];
  await saveYours();
  const { dir, name } = await dirFor(takePath(id), true);
  await dir.removeEntry(name).catch(() => {});
}

// ---------- raw takes ----------

let lastMs = 0; // two takes saved in the same millisecond still get different names
const stamp = () => {
  const ms = lastMs = Math.max(Date.now(), lastMs + 1);
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15) + String(ms % 1000).padStart(3, '0');
};

export async function saveRawTake(id, bytes) {
  const name = stamp() + '.wav';
  await writeFile(`${dir()}takes/${id}/${name}`, bytes);
  return name;
}

/** Names of a line's raw takes, newest first. */
export async function rawTakes(id) {
  try {
    const { dir: d } = await dirFor(`${dir()}takes/${id}/x`, false);
    const out = [];
    for await (const [name, h] of d.entries()) if (h.kind === 'file') out.push(name);
    return out.sort().reverse();
  } catch {
    return [];
  }
}

export const readRawTake = (id, name) => readFile(`${dir()}takes/${id}/${name}`);

/** Ask the browser not to evict the library when disk space runs low. */
export async function persist() {
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

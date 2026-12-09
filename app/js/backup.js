// Back up a whole mod as one .zip, and restore one as a new mod.
//
// The zip holds hey-studio-backup.json (what it is, which game, the mod's settings: its mixes, which mix each line
// and character uses, Build mod details, where you were on the Mix and Record tabs) and mod/<path> for every file
// of the mod (yours.json with the run-long choices, the recordings, every take, the round trips). The game's own
// files are never in it. Restoring always makes a new mod, so nothing you have is replaced.
import * as library from './library.js';
import * as projects from './projects.js';
import { readZip, zipWriter } from './zip.js';

const META = 'hey-studio-backup.json';
const FORMAT = 1;
const te = new TextEncoder(), td = new TextDecoder();

/**
 * Write mod `p` as a zip through `write` (bytes => Promise).
 * @returns {Promise<{files: number, recordings: number, takes: number, bytes: number}>}
 */
export async function backupMod(p, write, { appVersion = '', game = null, onProgress = () => {}, signal } = {}) {
  const files = await library.modFiles(p);
  const settings = {};
  for (const k of projects.PER_MOD_KEYS) {
    const v = localStorage.getItem(projects.keyFor(p, k));
    if (v != null) settings[k] = v;
  }
  const yours = files.includes('yours.json') ? JSON.parse(td.decode(await library.readFile(projects.dirOf(p) + 'yours.json'))) : {};
  const recordings = Object.keys(yours).length, takes = files.filter((f) => f.startsWith('takes/')).length;
  const meta = {
    format: FORMAT,
    app: 'Hey! Studio',
    appVersion,
    savedAt: new Date().toISOString(),
    mod: { name: p.name, createdAt: p.createdAt },
    game,
    recordings,
    takes,
    files: files.length,
    settings,
  };
  const zip = zipWriter(write);
  await zip.add(META, te.encode(JSON.stringify(meta, null, 2) + '\n'));
  for (let i = 0; i < files.length; i++) {
    signal?.throwIfAborted();
    await zip.add('mod/' + files[i], await library.readFile(projects.dirOf(p) + files[i]));
    onProgress(i + 1, files.length);
  }
  await zip.close();
  return { files: files.length, recordings, takes, bytes: zip.size };
}

/** A name no other mod has: "Name", else "Name (restored)", "Name (restored 2)"… */
function freeName(name) {
  const taken = new Set(projects.list().map((x) => x.name));
  if (!taken.has(name)) return name;
  for (let i = 1; ; i++) {
    const n = `${name} (restored${i > 1 ? ' ' + i : ''})`;
    if (!taken.has(n)) return n;
  }
}

/** The mod settings stored as JSON (the others are plain text, like the chosen mix's id). */
const JSON_KEYS = new Set(['hey.mixes', 'hey.mix', 'hey.mod', 'hey.rec.view']);

/** Only files a mod can have, and nothing that climbs out of its folder. */
const safePath = (rel) =>
  library.MOD_FILES.some((r) => rel === r || rel.startsWith(r + '/')) && !rel.split('/').some((s) => s === '..' || s === '' || s === '.');

/**
 * Restore a backup (a zip File or Blob) as a new mod, not switched to.
 * @returns {Promise<{mod: object, files: number, recordings: number, takes: number, meta: object}>}
 */
export async function restoreMod(blob, { onProgress = () => {}, signal } = {}) {
  let entries;
  try {
    entries = await readZip(blob);
  } catch {
    throw new Error("This isn't a Hey! Studio backup (it isn't a zip file).");
  }
  const metaEntry = entries.find((e) => e.name === META);
  if (!metaEntry) throw new Error("This zip isn't a Hey! Studio backup (it has no hey-studio-backup.json).");
  let meta;
  try {
    meta = JSON.parse(td.decode(await metaEntry.bytes()));
  } catch {
    meta = null;
  }
  if (!meta || typeof meta !== 'object') throw new Error('This backup is damaged (its hey-studio-backup.json can’t be read).');
  if (meta.format !== FORMAT) throw new Error(`This backup was made by a newer Hey! Studio (format ${meta.format}). Update the app to restore it.`);
  const files = entries.filter((e) => e.name.startsWith('mod/') && safePath(e.name.slice(4)));
  const list = files.find((e) => e.name === 'mod/yours.json');
  if (list) { // the list of recordings must be readable, or the restored mod would show none of them
    let ok = false;
    try {
      const j = JSON.parse(td.decode(await list.bytes()));
      ok = !!j && typeof j === 'object' && !Array.isArray(j);
    } catch { /* damaged */ }
    if (!ok) throw new Error('This backup is damaged (its list of recordings can’t be read).');
  }
  const mod = projects.create(freeName(meta.mod?.name || 'Restored mod'));
  try {
    for (let i = 0; i < files.length; i++) {
      signal?.throwIfAborted();
      await library.writeFile(projects.dirOf(mod) + files[i].name.slice(4), await files[i].bytes());
      onProgress(i + 1, files.length);
    }
    for (const k of projects.PER_MOD_KEYS) {
      const v = meta.settings?.[k];
      if (typeof v !== 'string') continue;
      if (JSON_KEYS.has(k)) {
        try {
          JSON.parse(v); // damaged or hand-edited settings are left out, so the restored mod starts with the defaults
        } catch {
          continue;
        }
      }
      localStorage.setItem(projects.keyFor(mod, k), v);
    }
  } catch (e) {
    // leave nothing half restored
    await library.removeModFiles(mod);
    projects.forget(mod.id);
    throw e;
  }
  return { mod, files: files.length, recordings: meta.recordings ?? 0, takes: meta.takes ?? 0, meta };
}

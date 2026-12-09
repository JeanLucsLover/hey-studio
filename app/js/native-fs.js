// In the desktop app (Tauri), real folders and files on disk and the system's own Open and Save dialogs stand in for
// the browser's: your work is kept under the app's data folder (…\AppData\Local\Hey! Studio on Windows) instead of
// browser storage, and Build can install straight into Longshot's mods folder. The rest of the app doesn't change: it
// gets the same kind of folder and file handles the browser gives (getDirectoryHandle, getFileHandle, createWritable,
// entries, removeEntry), backed by the app's file commands (src-tauri/src/lib.rs). In a browser this does nothing.

const T = globalThis.__TAURI_INTERNALS__;
/** Running as the desktop app. */
export const isApp = !!T;

let paths = null; // {data, longshotMods, longshotFound}
let sep = '\\';
const call = (cmd, args, opts) => T.invoke(cmd, args, opts);
const dom = (message, name) => new DOMException(message, name);
const baseName = (p) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop();

function join(dir, name) {
  if (!name || /[\\/]/.test(name) || name === '.' || name === '..') throw new TypeError(`Not a usable name: ${name}`);
  return dir.replace(/[\\/]+$/, '') + sep + name;
}

async function stat(path) {
  return await call('fs_stat', { path });
}

// Folders known to exist, so walking down to a file costs no round trips (thousands of files at extraction).
const knownDirs = new Set();
const forget = (path) => { for (const d of knownDirs) if (d === path || d.startsWith(path + sep)) knownDirs.delete(d); };

class FileHandle {
  constructor(path, name = baseName(path)) {
    this.kind = 'file';
    this.path = path;
    this.name = name;
  }
  async getFile() {
    const buf = await call('fs_read', { path: this.path });
    return new File([buf], this.name);
  }
  /** A writer: small files (most of them) are kept until close and written in one go; past 32 MB it streams. */
  createWritable() {
    const path = this.path, CHUNK = 16 * 1048576, KEEP = 32 * 1048576;
    let parts = [], kept = 0, id = null;
    const send = async (b) => {
      for (let o = 0; o < b.length; o += CHUNK) {
        await T.invoke('fs_write', b.subarray(o, Math.min(b.length, o + CHUNK)), { headers: { 'x-id': String(id) } });
      }
    };
    return Promise.resolve({
      async write(data) {
        if (data instanceof Blob) data = await data.arrayBuffer();
        if (typeof data === 'string') data = new TextEncoder().encode(data);
        const b = data instanceof Uint8Array ? data.slice() : new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength).slice();
        if (id === null && kept + b.length <= KEEP) { parts.push(b); kept += b.length; return; }
        if (id === null) { // too big to keep: stream it from here
          id = await call('fs_open', { path });
          for (const p of parts) await send(p);
          parts = [];
        }
        await send(b);
      },
      async close() {
        if (id !== null) return call('fs_close', { id });
        const all = new Uint8Array(kept);
        let o = 0;
        for (const p of parts) { all.set(p, o); o += p.length; }
        await T.invoke('fs_write_file', all, { headers: { 'x-path': encodeURIComponent(path) } });
      },
      async abort() {
        parts = [];
        if (id !== null) await call('fs_abort', { id });
      },
    });
  }
}

class DirHandle {
  constructor(path, name = baseName(path)) {
    this.kind = 'directory';
    this.path = path;
    this.name = name;
  }
  async getDirectoryHandle(name, { create = false } = {}) {
    const p = join(this.path, name);
    if (knownDirs.has(p)) return new DirHandle(p, name);
    const s = await stat(p);
    if (s.kind === 'file') throw dom(`${name} is a file`, 'TypeMismatchError');
    if (s.kind === 'none') {
      if (!create) throw dom(`${name} not found`, 'NotFoundError');
      await call('fs_mkdir', { path: p });
    }
    knownDirs.add(p);
    return new DirHandle(p, name);
  }
  async getFileHandle(name, { create = false } = {}) {
    const p = join(this.path, name), s = await stat(p);
    if (s.kind === 'file') return new FileHandle(p, name);
    if (s.kind === 'directory') throw dom(`${name} is a folder`, 'TypeMismatchError');
    if (!create) throw dom(`${name} not found`, 'NotFoundError');
    return new FileHandle(p, name); // made when it is first written (every caller writes it straight away)
  }
  async removeEntry(name, { recursive = false } = {}) {
    const p = join(this.path, name);
    forget(p);
    if ((await stat(p)).kind === 'none') throw dom(`${name} not found`, 'NotFoundError');
    await call('fs_remove', { path: p, recursive });
  }
  async *entries() {
    for (const e of await call('fs_list', { path: this.path })) {
      const p = join(this.path, e.name);
      yield [e.name, e.kind === 'directory' ? new DirHandle(p, e.name) : new FileHandle(p, e.name)];
    }
  }
  async *values() {
    for await (const [, h] of this.entries()) yield h;
  }
  async *keys() {
    for await (const [n] of this.entries()) yield n;
  }
  [Symbol.asyncIterator]() {
    return this.entries();
  }
}

/** Set up the desktop app's stand-ins. Call once, before anything uses storage. */
export async function setupApp() {
  if (!isApp || paths) return; // once (boot.js and main.js both ask)
  paths = await call('app_paths');
  sep = paths.data.includes('\\') ? '\\' : '/';
  const data = new DirHandle(paths.data, 'Hey! Studio');
  navigator.storage.getDirectory = () => Promise.resolve(data); // your work: files on disk
  navigator.storage.persist = () => Promise.resolve(true);
  globalThis.showDirectoryPicker = async (opts = {}) => {
    const p = await call('pick_folder', { title: opts.title ?? null });
    if (!p) throw dom('No folder chosen', 'AbortError');
    return new DirHandle(p);
  };
  globalThis.showSaveFilePicker = async (opts = {}) => {
    const t = opts.types?.[0], ext = Object.values(t?.accept ?? {})[0]?.[0]?.replace(/^\./, '');
    const p = await call('pick_save', { suggested: opts.suggestedName ?? 'file', filter: t?.description ?? null, ext: ext ?? null });
    if (!p) throw dom('No file chosen', 'AbortError');
    return new FileHandle(p);
  };
  document.documentElement.classList.add('in-app');
  // web links open in your browser, not inside the app's window
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="http"]');
    if (!a) return;
    e.preventDefault();
    call('open_url', { url: a.href }).catch(() => {});
  });
}

/**
 * Opus packets from the app's own libopus (src-tauri/src/opus.rs): 48 kHz mono, whole 20 ms frames in, one packet
 * per frame out. Only in the app.
 * @param {Float32Array} x
 */
export async function opusEncode(x, bitrate) {
  const bytes = new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
  const reply = new Uint8Array(await T.invoke('opus_encode', bytes, { headers: { 'x-bitrate': String(bitrate) } }));
  const packets = [];
  for (let p = 0; p + 2 <= reply.length;) {
    const n = reply[p] | (reply[p + 1] << 8);
    packets.push(reply.slice(p + 2, p + 2 + n));
    p += 2 + n;
  }
  return packets;
}

/** Where the app keeps your work, and Longshot's mods folder (null outside the app). */
export const appPaths = () => paths;

/** Longshot's mods folder as a folder handle (created if Longshot is there but the folder isn't yet). */
export async function longshotModsFolder() {
  if (!paths?.longshotFound) return null;
  await call('fs_mkdir', { path: paths.longshotMods });
  return new DirHandle(paths.longshotMods, 'mods');
}

/** Show a folder in Explorer (Finder, the file manager). */
export const reveal = (path) => call('reveal', { path });

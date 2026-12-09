// Reader for .nup game packages (the format the Recomp launcher uses for Switch titles).
//
// Layout (all little-endian, nothing compressed or encrypted):
//   0x00  "NUP\x01"
//   0x08  u64 offset of the TOC (0x80)
//   0x10  u64 TOC size
//   0x18  32-byte package hash (Longshot copies this into longshot_romfs.idx)
//   0x38  u64 offset of the first file's data
//   0x40  u64 total file size
//   TOC:  "TOC\x01", u32 title count, u64 dir count, u64 file count, u64 string table offset (from TOC start),
//         u64 string table size, then:
//         titles   0x40 bytes each: u64 title id, u32 root dir, u32 exefs dir, u32 romfs dir, u32 version,
//                                   u32 kind (0 base, 1 update), u64 + u64 pointer to the title's metadata
//         dirs     0x18 bytes each: u32 name offset, u32 name length, u32 first child, u32 child count, u64 0
//         files    0x50 bytes each: u32 name offset, u32 name length, u64 size, u64 data offset, u64 stored size,
//                                   32-byte hash, 16 bytes 0
//         children u32 each: index < dir count is a dir, otherwise (index - dir count) is a file
//         strings  names, not null-terminated
// The update title holds a complete romfs (no patching needed): it is what the game runs.

const td = new TextDecoder();

/** A readable byte source: a File/Blob from a file picker, or a URL served with HTTP Range support (dev). */
export function fileSource(file) {
  return {
    name: file.name,
    size: file.size,
    async read(offset, length) {
      return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
    },
  };
}

export async function urlSource(url) {
  const probe = await fetch(url, { headers: { Range: 'bytes=0-0' } });
  if (probe.status !== 206) throw new Error(`Could not open ${url} (${probe.status})`);
  await probe.arrayBuffer();
  const size = Number(probe.headers.get('content-range').split('/')[1]);
  return {
    name: decodeURIComponent(url.split('/').pop()),
    size,
    async read(offset, length) {
      const r = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
      if (r.status !== 206) throw new Error(`Range request failed (${r.status})`);
      return new Uint8Array(await r.arrayBuffer());
    },
  };
}

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Parse the package. Returns { titles, romfs: Map(path -> {offset, size}), hash, read(path) }.
 * `romfs` is the romfs of the newest title (the update, when there is one).
 */
export async function openNup(src) {
  const head = await src.read(0, 0x80);
  const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (td.decode(head.subarray(0, 3)) !== 'NUP') throw new NupError('This is not a .nup file.');
  const tocOff = Number(hv.getBigUint64(0x08, true));
  const tocSize = Number(hv.getBigUint64(0x10, true));
  const totalSize = Number(hv.getBigUint64(0x40, true));
  if (totalSize !== src.size) throw new NupError(`The .nup looks incomplete (${src.size} bytes, expected ${totalSize}).`);

  const toc = await src.read(tocOff, tocSize);
  const v = new DataView(toc.buffer, toc.byteOffset, toc.byteLength);
  if (td.decode(toc.subarray(0, 4)) !== 'TOC\x01') throw new NupError('Unknown .nup table of contents.');
  const nTitles = v.getUint32(4, true);
  const nDirs = Number(v.getBigUint64(8, true));
  const nFiles = Number(v.getBigUint64(16, true));
  const strOff = Number(v.getBigUint64(24, true));
  const strSize = Number(v.getBigUint64(32, true));
  const T0 = 0x30, D0 = T0 + 0x40 * nTitles, F0 = D0 + 0x18 * nDirs, C0 = F0 + 0x50 * nFiles;
  const strings = toc.subarray(strOff, strOff + strSize);
  const name = (o, l) => td.decode(strings.subarray(o, o + l));

  const titles = [];
  for (let t = 0; t < nTitles; t++) {
    const p = T0 + 0x40 * t;
    titles.push({
      id: v.getBigUint64(p, true).toString(16).padStart(16, '0').toUpperCase(),
      rootDir: v.getUint32(p + 8, true),
      exefsDir: v.getUint32(p + 12, true),
      romfsDir: v.getUint32(p + 16, true),
      version: v.getUint32(p + 20, true),
      isUpdate: v.getUint32(p + 24, true) === 1,
    });
  }
  const game = titles.reduce((a, b) => (b.version >= a.version ? b : a));

  const romfs = new Map();
  const walk = (dir, prefix) => {
    const p = D0 + 0x18 * dir;
    const first = v.getUint32(p + 8, true), count = v.getUint32(p + 12, true);
    for (let i = 0; i < count; i++) {
      const c = v.getUint32(C0 + 4 * (first + i), true);
      if (c < nDirs) {
        const q = D0 + 0x18 * c;
        walk(c, prefix + name(v.getUint32(q, true), v.getUint32(q + 4, true)) + '/');
      } else {
        const q = F0 + 0x50 * (c - nDirs);
        romfs.set(prefix + name(v.getUint32(q, true), v.getUint32(q + 4, true)), {
          size: Number(v.getBigUint64(q + 8, true)),
          offset: Number(v.getBigUint64(q + 16, true)),
        });
      }
    }
  };
  walk(game.romfsDir, '');

  return {
    name: src.name,
    titles,
    game,
    romfs,
    hash: hex(head.subarray(0x18, 0x38)),
    read(path) {
      const f = romfs.get(path);
      if (!f) return Promise.reject(new NupError(`Missing from the .nup: ${path}`));
      return src.read(f.offset, f.size);
    },
  };
}

export class NupError extends Error {}

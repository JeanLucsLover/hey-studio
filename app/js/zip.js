// .zip files, read and written by the app itself (for mod backups). Writing stores files as they are (WAVs hardly
// compress) and streams them out one at a time, so a large mod never has to fit in memory. Reading accepts stored
// and deflated entries, so a backup that was unzipped and zipped again by Windows still restores.
import { crc32 } from './bwav.js';

const te = new TextEncoder(), td = new TextDecoder();
const MAX = 0xffffffff; // without ZIP64, offsets and sizes stay under 4 GB

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * A zip written piece by piece through `write` (bytes => Promise).
 * add(name, bytes) for each file, then close().
 */
export function zipWriter(write) {
  const entries = [];
  let offset = 0;
  const out = async (b) => {
    await write(b);
    offset += b.length;
  };
  return {
    get size() { return offset; },
    async add(name, bytes, when = new Date()) {
      const nb = te.encode(name), crc = crc32(bytes), { time, date } = dosTime(when);
      if (offset + 30 + nb.length + bytes.length > MAX || entries.length >= 0xffff) {
        throw new Error('This mod is too big for one backup file (over 4 GB or 65,535 files).');
      }
      const h = new Uint8Array(30 + nb.length), v = new DataView(h.buffer);
      v.setUint32(0, 0x04034b50, true);
      v.setUint16(4, 20, true); // version needed
      v.setUint16(6, 0x0800, true); // names are UTF-8
      v.setUint16(8, 0, true); // stored
      v.setUint16(10, time, true);
      v.setUint16(12, date, true);
      v.setUint32(14, crc, true);
      v.setUint32(18, bytes.length, true);
      v.setUint32(22, bytes.length, true);
      v.setUint16(26, nb.length, true);
      h.set(nb, 30);
      entries.push({ nb, crc, size: bytes.length, at: offset, time, date });
      await out(h);
      await out(bytes);
    },
    async close() {
      const start = offset;
      for (const e of entries) {
        const h = new Uint8Array(46 + e.nb.length), v = new DataView(h.buffer);
        v.setUint32(0, 0x02014b50, true);
        v.setUint16(4, 20, true);
        v.setUint16(6, 20, true);
        v.setUint16(8, 0x0800, true);
        v.setUint16(10, 0, true);
        v.setUint16(12, e.time, true);
        v.setUint16(14, e.date, true);
        v.setUint32(16, e.crc, true);
        v.setUint32(20, e.size, true);
        v.setUint32(24, e.size, true);
        v.setUint16(28, e.nb.length, true);
        v.setUint32(42, e.at, true);
        h.set(e.nb, 46);
        await out(h);
      }
      const end = new Uint8Array(22), v = new DataView(end.buffer);
      v.setUint32(0, 0x06054b50, true);
      v.setUint16(8, entries.length, true);
      v.setUint16(10, entries.length, true);
      v.setUint32(12, offset - start, true);
      v.setUint32(16, start, true);
      if (offset > MAX) throw new Error('This mod is too big for one backup file (over 4 GB).');
      await out(end);
    },
  };
}

/**
 * The files in a zip (a Blob or File), read only as needed.
 * @returns {Promise<{name: string, size: number, bytes: () => Promise<Uint8Array>}[]>}
 */
export async function readZip(blob) {
  const read = async (at, n) => new Uint8Array(await blob.slice(at, at + n).arrayBuffer());
  const tailLen = Math.min(blob.size, 22 + 0xffff);
  const tail = await read(blob.size - tailLen, tailLen), tv = new DataView(tail.buffer);
  let e = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('This is not a zip file.');
  const count = tv.getUint16(e + 10, true), cdSize = tv.getUint32(e + 12, true), cdAt = tv.getUint32(e + 16, true);
  const cd = await read(cdAt, cdSize), v = new DataView(cd.buffer);
  const out = [];
  for (let p = 0, i = 0; i < count; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('The zip file is damaged.');
    const method = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true);
    const csize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
    const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true);
    const at = v.getUint32(p + 42, true), name = td.decode(cd.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + xl + cl;
    if (name.endsWith('/')) continue; // a folder
    out.push({
      name,
      size,
      async bytes() {
        const lh = await read(at, 30), lv = new DataView(lh.buffer);
        if (lv.getUint32(0, true) !== 0x04034b50) throw new Error(`The zip file is damaged (${name}).`);
        const data = await read(at + 30 + lv.getUint16(26, true) + lv.getUint16(28, true), csize);
        let b;
        if (method === 0) b = data;
        else if (method === 8) b = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
        else throw new Error(`${name} is packed in a way Hey! Studio can't read (method ${method}).`);
        if (b.length !== size || crc32(b) !== crc) throw new Error(`${name} is damaged in the zip file.`);
        return b;
      },
    });
  }
  return out;
}

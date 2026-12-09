// Small Nintendo container/text formats: zstd (.zs), SARC archives, MSBT message files.
import * as zstd from '../vendor/zstd-wasm/index.web.js';

let ready;
export function zstdReady() {
  ready ??= zstd.init(new URL('../vendor/zstd-wasm/zstd.wasm', import.meta.url).href);
  return ready;
}

let dctx;
/** Decompress a zstd frame, optionally with a dictionary (the game's zs.zsdic). */
export async function unzstd(buf, dict) {
  await zstdReady();
  const opts = { defaultHeapSize: 64 * 1024 * 1024 };
  if (!dict) return zstd.decompress(buf, opts);
  dctx ??= zstd.createDCtx();
  return zstd.decompressUsingDict(dctx, buf, dict, opts);
}

let cctx;
/** Compress to a zstd frame, with the dictionary if given (archives that came with one must keep it). */
export async function zstdCompress(buf, dict, level = 19) {
  await zstdReady();
  if (!dict) return zstd.compress(buf, level);
  cctx ??= zstd.createCCtx();
  return zstd.compressUsingDict(cctx, buf, dict, level);
}

const td = new TextDecoder();

/** SARC archive -> Map(name -> Uint8Array view). */
export function readSarc(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (td.decode(d.subarray(0, 4)) !== 'SARC') throw new Error('Not a SARC archive');
  const le = v.getUint16(6, false) === 0xfffe; // BOM bytes FF FE -> little-endian
  const dataOff = v.getUint32(12, le);
  const count = v.getUint16(0x1a, le);
  const names = 0x20 + 16 * count + 8;
  const out = new Map();
  for (let i = 0; i < count; i++) {
    const p = 0x20 + 16 * i;
    const attr = v.getUint32(p + 4, le), start = v.getUint32(p + 8, le), end = v.getUint32(p + 12, le);
    const no = names + (attr & 0xffff) * 4;
    out.set(td.decode(d.subarray(no, d.indexOf(0, no))), d.subarray(dataOff + start, dataOff + end));
  }
  return out;
}

/** MSBT -> Map(label -> plain text with control tags removed). */
export function readMsbt(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (td.decode(d.subarray(0, 8)) !== 'MsgStdBn') throw new Error('Not an MSBT file');
  const le = d[8] === 0xff;
  const nsec = v.getUint16(0x0e, le);
  const sections = {};
  let p = 0x20;
  for (let i = 0; i < nsec; i++) {
    const tag = td.decode(d.subarray(p, p + 4)), size = v.getUint32(p + 4, le);
    sections[tag] = p + 16;
    p = (p + 16 + size + 15) & ~15;
  }
  const labels = new Map(); // index -> label
  const lbl = sections.LBL1;
  if (lbl !== undefined) {
    const groups = v.getUint32(lbl, le);
    for (let g = 0; g < groups; g++) {
      const cnt = v.getUint32(lbl + 4 + 8 * g, le);
      let q = lbl + v.getUint32(lbl + 8 + 8 * g, le);
      for (let k = 0; k < cnt; k++) {
        const len = d[q];
        const name = td.decode(d.subarray(q + 1, q + 1 + len));
        q += 1 + len;
        labels.set(v.getUint32(q, le), name);
        q += 4;
      }
    }
  }
  const t = sections.TXT2, n = v.getUint32(t, le);
  const unit = [1, 2, 4][d[0x0c]] ?? 2; // 0 UTF-8, 1 UTF-16, 2 UTF-32
  const out = new Map();
  for (let i = 0; i < n; i++) {
    const start = t + v.getUint32(t + 4 + 4 * i, le);
    out.set(labels.get(i) ?? String(i), msbtText(d, v, start, le, unit));
  }
  return out;
}

// Text up to the terminator, skipping control tags: 0x0E group type size params / 0x0F group type.
function msbtText(d, v, p, le, unit) {
  const get = unit === 1 ? (q) => d[q] : unit === 2 ? (q) => v.getUint16(q, le) : (q) => v.getUint32(q, le);
  const units = [];
  for (;;) {
    const c = get(p);
    p += unit;
    if (c === 0) break;
    if (c === 0x0e) p += 6 + v.getUint16(p + 4, le);
    else if (c === 0x0f) p += 4;
    else units.push(c);
  }
  const s = unit === 1 ? td.decode(new Uint8Array(units)) : String.fromCodePoint(...units);
  return s.replace(/\s+/g, ' ').trim();
}

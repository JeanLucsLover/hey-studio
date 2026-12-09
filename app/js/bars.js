// BARS sound archives (Sound/Resource/*.bars, Voice/Resource/*.bars), decompressed.
//
// Header: "BARS", u32 size, u16 BOM, u16 version, u32 entry count, u32 name hash per entry, then per entry
// u32 AMTA offset + u32 BWAV offset. AMTA +0x24 holds the offset (from +0x24) of the entry's name.
// The BWAV part is a copy of the stream file's header; for prefetch entries (u16 at +0x0C = 1) it is followed
// by the first stretch of DSP-ADPCM data, so the game can start playing before the stream file is read.
// When a stream file changes, its copy here must match: CRC (+0x08), coefficients and the prefetch data.

import { CODEC, parseBwav } from './bwav.js';

const td = new TextDecoder();

/** Entries of a decompressed archive: [{name, amta, bwav}] (offsets into d). */
export function barsEntries(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (td.decode(d.subarray(0, 4)) !== 'BARS') throw new Error('Not a BARS archive');
  const n = v.getUint32(12, true);
  const out = [];
  for (let i = 0; i < n; i++) {
    const amta = v.getUint32(16 + 4 * n + 8 * i, true);
    const bwav = v.getUint32(16 + 4 * n + 8 * i + 4, true);
    const at = amta + 0x24 + v.getUint32(amta + 0x24, true);
    out.push({ name: td.decode(d.subarray(at, d.indexOf(0, at))), amta, bwav });
  }
  return out;
}

/**
 * Update the entry for a changed stream file in place.
 * @param {Uint8Array} d     decompressed archive (modified)
 * @param {{bwav:number}} entry
 * @param {Uint8Array} file  the new stream .bwav
 */
/**
 * Replace a sound kept whole inside the archive (inArchive voice sounds) with a new one of exactly the same size,
 * which it is when it has the same length: the archive keeps its layout.
 */
export function replaceEntry(d, entry, file) {
  const b = entry.bwav;
  if (td.decode(d.subarray(b, b + 4)) !== 'BWAV') throw new Error('Archive entry is not a BWAV');
  const old = parseBwav(d.subarray(b)), nf = parseBwav(file);
  const size = (p) => p.channels[0].offset + Math.ceil(p.samples / 14) * 8;
  if (old.prefetch || old.channels.length !== 1 || nf.channels.length !== 1) throw new Error('Not a whole mono sound in the archive');
  if (size(nf) !== size(old) || file.length !== size(old)) throw new Error('The new sound must be exactly the length of the one in the archive');
  d.set(file, b);
}

/** Samples in an archive entry's own header. */
export function entrySamples(d, entry) {
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(entry.bwav + 0x10 + 0x08, true);
}

export function patchEntry(d, entry, file) {
  const b = entry.bwav;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (td.decode(d.subarray(b, b + 4)) !== 'BWAV') throw new Error('Archive entry is not a BWAV');
  const nf = parseBwav(file);
  const nch = v.getUint16(b + 0x0e, true);
  if (nch !== nf.channels.length) throw new Error('Archive entry has a different channel count');
  const prefetch = v.getUint16(b + 0x0c, true) === 1;
  d.set(file.subarray(0x08, 0x0c), b + 0x08); // CRC
  for (let c = 0; c < nch; c++) {
    const h = b + 0x10 + 0x4c * c;
    if (v.getUint16(h, true) !== nf.channels[c].codec) throw new Error('Archive entry has a different codec');
    v.setUint32(h + 0x08, nf.channels[c].samples, true); // the length (a line kept longer than the original)
    d.set(file.subarray(0x10 + 0x4c * c + 0x10, 0x10 + 0x4c * c + 0x30), h + 0x10); // DSP coefficients
    if (!prefetch) continue;
    if (nf.channels[c].codec !== CODEC.DSP) throw new Error('Prefetch data is only supported for DSP-ADPCM');
    const pre = v.getUint32(h + 0x0c, true); // samples held in the archive
    const at = b + v.getUint32(h + 0x34, true); // where this channel's start is kept in the archive (+0x30: in the stream file)
    const len = Math.ceil(pre / 14) * 8;
    d.set(file.subarray(nf.channels[c].offset, nf.channels[c].offset + len), at);
  }
}

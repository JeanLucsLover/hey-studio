// BWAV (Nintendo streamed wave) reading and decoding.
//
// Header: "BWAV", u16 BOM, u16 version, u32 CRC32, u16 prefetch flag, u16 channel count, then 0x4C bytes per channel:
//   +0x00 u16 codec (0 PCM16, 1 DSP-ADPCM, 2 Opus), u16 pan, u32 sample rate, u32 samples, u32 samples,
//   +0x10 16 x s16 DSP coefficients, +0x30 u32 absolute offset of the channel's data, ...
// Opus channel data is a chunk list (u32 type, u32 size): 0x80000001 info, 0x80000004 packets, each packet being
// u32 BE length, u32 BE final range, payload. Every channel of a stereo Opus BWAV is its own mono stream.

export const CODEC = { PCM16: 0, DSP: 1, OPUS: 2 };

export function parseBwav(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  if (String.fromCharCode(d[0], d[1], d[2], d[3]) !== 'BWAV') throw new Error('Not a BWAV file');
  const channels = [];
  const n = v.getUint16(0x0e, true);
  for (let c = 0; c < n; c++) {
    const b = 0x10 + 0x4c * c;
    const coefs = new Int16Array(16);
    for (let i = 0; i < 16; i++) coefs[i] = v.getInt16(b + 0x10 + 2 * i, true);
    channels.push({
      codec: v.getUint16(b, true),
      sampleRate: v.getUint32(b + 4, true),
      samples: v.getUint32(b + 8, true),
      coefs,
      offset: v.getUint32(b + 0x30, true),
    });
  }
  return {
    crc: v.getUint32(0x08, true),
    prefetch: v.getUint16(0x0c, true) === 1,
    codec: channels[0]?.codec,
    sampleRate: channels[0]?.sampleRate,
    samples: channels[0]?.samples,
    channels,
  };
}

/** DSP-ADPCM channel -> Int16Array. */
export function decodeDspChannel(d, ch) {
  const ns = Math.min(ch.samples, Math.floor((d.length - ch.offset) / 8) * 14);
  const out = new Int16Array(ns);
  let h1 = 0, h2 = 0, pos = ch.offset, n = 0;
  while (n < ns) {
    const hd = d[pos], scale = 1 << (hd & 15), ci = (hd >> 4) * 2;
    const c1 = ch.coefs[ci], c2 = ch.coefs[ci + 1];
    for (let i = 0; i < 14 && n < ns; i++) {
      const byte = d[pos + 1 + (i >> 1)];
      let nib = i & 1 ? byte & 15 : byte >> 4;
      if (nib >= 8) nib -= 16;
      let s = ((nib * scale) << 11) + 1024 + c1 * h1 + c2 * h2 >> 11;
      s = s < -32768 ? -32768 : s > 32767 ? 32767 : s;
      out[n++] = s;
      h2 = h1;
      h1 = s;
    }
    pos += 8;
  }
  return out;
}

/** Opus packets of one channel. */
export function opusPackets(d, ch) {
  return opusStream(d, ch).packets;
}

/** One Opus channel's chunks: the info chunk (kept as is when rebuilding), packets and their final ranges. */
export function opusStream(d, ch) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let p = ch.offset, info = null;
  while (p + 8 <= d.length) {
    const type = v.getUint32(p, true), size = v.getUint32(p + 4, true);
    if (type === 0x80000001) info = d.subarray(p, p + 8 + size);
    if (type === 0x80000004) {
      const packets = [], ranges = [];
      let q = p + 8;
      const end = p + 8 + size;
      while (q + 8 <= end) {
        const len = v.getUint32(q, false);
        if (len === 0 || q + 8 + len > end) break;
        ranges.push(v.getUint32(q + 4, false));
        packets.push(d.subarray(q + 8, q + 8 + len));
        q += 8 + len;
      }
      return { info, packets, ranges };
    }
    p += 8 + size;
  }
  throw new Error('No Opus data in BWAV');
}

// ---------- Ogg Opus wrapping (so the browser's own decoder can play it) ----------

const OGG_CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

function oggPage(serial, seq, flags, granule, packets) {
  const segs = [];
  for (const p of packets) {
    let n = p.length;
    while (n >= 255) { segs.push(255); n -= 255; }
    segs.push(n);
  }
  const bodyLen = packets.reduce((a, p) => a + p.length, 0);
  const pg = new Uint8Array(27 + segs.length + bodyLen);
  const v = new DataView(pg.buffer);
  pg.set([0x4f, 0x67, 0x67, 0x53, 0, flags]);
  v.setBigInt64(6, BigInt(granule), true);
  v.setUint32(14, serial, true);
  v.setUint32(18, seq, true);
  pg[26] = segs.length;
  pg.set(segs, 27);
  let o = 27 + segs.length;
  for (const p of packets) { pg.set(p, o); o += p.length; }
  let crc = 0;
  for (let i = 0; i < pg.length; i++) crc = ((crc << 8) ^ OGG_CRC[((crc >>> 24) & 0xff) ^ pg[i]]) >>> 0;
  v.setUint32(22, crc, true);
  return pg;
}

function opusFrameSamples(pk) {
  const toc = pk[0], cfg = toc >> 3, c = toc & 3;
  const size = cfg < 12 ? [480, 960, 1920, 2880][cfg & 3] : cfg < 16 ? (cfg & 1 ? 960 : 480) : [120, 240, 480, 960][cfg & 3];
  return size * (c === 0 ? 1 : c < 3 ? 2 : pk[1] & 0x3f);
}

/** Mono Ogg Opus file from raw packets (pre-skip 0, like the game's decoder). */
export function opusToOgg(packets, samples) {
  const enc = new TextEncoder();
  const head = new Uint8Array(19);
  head.set(enc.encode('OpusHead'));
  const hv = new DataView(head.buffer);
  head[8] = 1; head[9] = 1; hv.setUint16(10, 0, true); hv.setUint32(12, 48000, true);
  const tags = new Uint8Array(16);
  tags.set(enc.encode('OpusTags'));
  const pages = [oggPage(0x4859, 0, 2, 0, [head]), oggPage(0x4859, 1, 0, 0, [tags])];
  let gran = 0, seq = 2;
  for (let i = 0; i < packets.length; i += 30) {
    const grp = packets.slice(i, i + 30);
    gran += grp.reduce((a, p) => a + opusFrameSamples(p), 0);
    const last = i + 30 >= packets.length;
    pages.push(oggPage(0x4859, seq++, last ? 4 : 0, last ? Math.min(gran, samples) : gran, grp));
  }
  const out = new Uint8Array(pages.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of pages) { out.set(p, o); o += p.length; }
  return out;
}

// ---------- full decode (browser only for Opus: uses the Web Audio decoder) ----------

/**
 * Decode a BWAV to { sampleRate, channels: Float32Array[] }, exactly `samples` long per channel.
 */
export async function decodeBwav(d) {
  const info = parseBwav(d);
  const chans = [];
  for (const ch of info.channels) {
    let f32;
    if (ch.codec === CODEC.OPUS) {
      const ogg = opusToOgg(opusPackets(d, ch), ch.samples);
      const ctx = new OfflineAudioContext(1, 1, 48000);
      const buf = await ctx.decodeAudioData(ogg.buffer);
      f32 = new Float32Array(ch.samples);
      f32.set(buf.getChannelData(0).subarray(0, ch.samples));
    } else if (ch.codec === CODEC.DSP) {
      const s16 = decodeDspChannel(d, ch);
      f32 = new Float32Array(ch.samples);
      for (let i = 0; i < s16.length; i++) f32[i] = s16[i] / 32768;
    } else if (ch.codec === CODEC.PCM16) {
      const v = new DataView(d.buffer, d.byteOffset + ch.offset, ch.samples * 2);
      f32 = new Float32Array(ch.samples);
      for (let i = 0; i < ch.samples; i++) f32[i] = v.getInt16(2 * i, true) / 32768;
    } else throw new Error('Unknown BWAV codec ' + ch.codec);
    chans.push(f32);
  }
  return { sampleRate: info.sampleRate, channels: chans };
}

// ---------- writing (Build mod) ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

/** zlib CRC-32. */
export function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const align = (n, a) => Math.ceil(n / a) * a;

/** Set every channel's length (both sample counts) in a BWAV header. */
function setSamples(out, nch, samples) {
  const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let c = 0; c < nch; c++) {
    v.setUint32(0x10 + 0x4c * c + 0x08, samples, true);
    v.setUint32(0x10 + 0x4c * c + 0x0c, samples, true);
  }
}

/**
 * A new Opus BWAV shaped like `orig` (same header, info chunks and channel count) with new packets.
 * @param {Uint8Array} orig
 * @param {{packets: Uint8Array[], ranges?: number[]}[]} streams  one per channel
 * @param {number} [samples]  the new length, if it is not the original's
 */
export function buildOpusBwav(orig, streams, samples) {
  const info = parseBwav(orig);
  if (info.codec !== CODEC.OPUS) throw new Error('Not an Opus BWAV');
  if (streams.length !== info.channels.length) throw new Error('Wrong number of channels');
  const headerSize = info.channels[0].offset;
  const parts = [], offsets = [];
  let pos = headerSize;
  info.channels.forEach((ch, c) => {
    pos = align(pos, 0x40);
    offsets.push(pos);
    const { info: infoChunk } = opusStream(orig, ch);
    const { packets, ranges = [] } = streams[c];
    const dataLen = packets.reduce((a, p) => a + 8 + p.length, 0);
    const chunk = new Uint8Array(infoChunk.length + 8 + dataLen);
    const v = new DataView(chunk.buffer);
    chunk.set(infoChunk);
    let q = infoChunk.length;
    v.setUint32(q, 0x80000004, true);
    v.setUint32(q + 4, dataLen, true);
    q += 8;
    packets.forEach((p, i) => {
      v.setUint32(q, p.length, false);
      v.setUint32(q + 4, ranges[i] ?? 0, false);
      chunk.set(p, q + 8);
      q += 8 + p.length;
    });
    parts.push(chunk);
    pos += chunk.length;
  });
  const out = new Uint8Array(pos);
  out.set(orig.subarray(0, headerSize));
  const v = new DataView(out.buffer);
  info.channels.forEach((_, c) => {
    out.set(parts[c], offsets[c]);
    v.setUint32(0x10 + 0x4c * c + 0x30, offsets[c], true);
    v.setUint32(0x10 + 0x4c * c + 0x34, offsets[c], true);
  });
  if (samples != null && samples !== info.samples) setSamples(out, info.channels.length, samples);
  v.setUint32(0x08, crc32(concat(parts)), true); // CRC covers the channels' data without the padding between them
  return out;
}

/**
 * A new DSP-ADPCM BWAV shaped like `orig` with new coefficients and data.
 * @param {Uint8Array} orig
 * @param {{coefs: Int16Array, data: Uint8Array}[]} channels
 * @param {number} [samples]  a longer length than the original's (mono only); the file grows to hold it
 */
export function buildDspBwav(orig, channels, samples) {
  const info = parseBwav(orig);
  if (info.codec !== CODEC.DSP) throw new Error('Not a DSP-ADPCM BWAV');
  if (channels.length !== info.channels.length) throw new Error('Wrong number of channels');
  let out;
  if (samples != null && samples !== info.samples) {
    if (info.channels.length !== 1) throw new Error('Only mono DSP-ADPCM lines can change length');
    const at = info.channels[0].offset;
    out = new Uint8Array(at + Math.ceil(samples / 14) * 8);
    out.set(orig.subarray(0, at));
    setSamples(out, 1, samples);
    info.channels[0].samples = samples;
  } else out = orig.slice();
  const v = new DataView(out.buffer);
  info.channels.forEach((ch, c) => {
    const { coefs, data } = channels[c];
    for (let i = 0; i < 16; i++) v.setInt16(0x10 + 0x4c * c + 0x10 + 2 * i, coefs[i], true);
    const room = (c + 1 < info.channels.length ? info.channels[c + 1].offset : out.length) - ch.offset;
    if (data.length > room) throw new Error('DSP data too long');
    out.set(data, ch.offset);
  });
  const data = info.channels.length === 1 ? [out.subarray(info.channels[0].offset)]
    : info.channels.map((ch) => out.subarray(ch.offset, ch.offset + Math.ceil(ch.samples / 14) * 8));
  v.setUint32(0x08, crc32(concat(data)), true);
  return out;
}

function concat(parts) {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

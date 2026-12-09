// WAV writing with RIFF INFO tags (INAM title, IART artist/speaker, IGNR genre/kind, ICMT comment/transcript).

const enc = new TextEncoder();

/**
 * @param {Float32Array[]} channels
 * @param {number} sampleRate
 * @param {{title?:string, artist?:string, genre?:string, comment?:string}} tags
 * @param {16|24} bits
 * @param {{cues?: {pos:number, len?:number, label:string}[], chunks?: [string, Uint8Array][]}} extra
 *   cues: markers (cue + labl), and regions where len is given (ltxt), which audio editors show by name;
 *   chunks: extra chunks of our own, written after the rest
 */
export function encodeWav(channels, sampleRate, tags = {}, bits = 16, extra = {}) {
  const n = Math.max(...channels.map((c) => c.length));
  const { head, tail } = wavFrame(channels.length, sampleRate, n, tags, bits, extra);
  return concat([head, pcm(channels, bits), tail]);
}

/**
 * A WAV file's bytes around its audio, for writing a long one in pieces: head (RIFF header, fmt, and the data
 * chunk's header), then the audio (pcm() of each piece, n frames in all), then tail (the pad byte if the audio is an
 * odd length, then the markers, the tags and any chunks of our own). Same arguments as encodeWav, but the length.
 */
export function wavFrame(nch, sampleRate, n, tags = {}, bits = 16, extra = {}) {
  const bps = bits / 8, dataLen = n * nch * bps;
  const fmt = new Uint8Array(16), fv = new DataView(fmt.buffer);
  fv.setUint16(0, 1, true); fv.setUint16(2, nch, true); fv.setUint32(4, sampleRate, true);
  fv.setUint32(8, sampleRate * nch * bps, true); fv.setUint16(12, nch * bps, true); fv.setUint16(14, bits, true);
  const after = [];
  const cues = extra.cues ?? [];
  if (cues.length) {
    const cue = new Uint8Array(4 + 24 * cues.length), cv = new DataView(cue.buffer);
    cv.setUint32(0, cues.length, true);
    const adtl = [enc.encode('adtl')];
    cues.forEach((q, i) => {
      const o = 4 + 24 * i;
      cv.setUint32(o, i + 1, true); cv.setUint32(o + 4, q.pos, true); cue.set(enc.encode('data'), o + 8);
      cv.setUint32(o + 20, q.pos, true);
      const t = enc.encode(q.label + '\0'), labl = new Uint8Array(4 + t.length);
      new DataView(labl.buffer).setUint32(0, i + 1, true);
      labl.set(t, 4);
      adtl.push(chunk('labl', labl));
      if (q.len) {
        const lt = new Uint8Array(20), lv = new DataView(lt.buffer);
        lv.setUint32(0, i + 1, true); lv.setUint32(4, q.len, true); lt.set(enc.encode('rgn '), 8);
        adtl.push(chunk('ltxt', lt));
      }
    });
    after.push(chunk('cue ', cue), chunk('LIST', concat(adtl)));
  }
  const info = [];
  for (const [id, val] of [['INAM', tags.title], ['IART', tags.artist], ['IGNR', tags.genre], ['ICMT', tags.comment]]) {
    if (val) info.push(chunk(id, enc.encode(val + '\0')));
  }
  if (info.length) after.push(chunk('LIST', concat([enc.encode('INFO'), ...info])));
  for (const [id, body] of extra.chunks ?? []) after.push(chunk(id, body));
  const tail = concat([new Uint8Array(dataLen & 1), ...after]); // a chunk's body is padded to an even length
  const head = new Uint8Array(12 + 8 + 16 + 8), hv = new DataView(head.buffer);
  head.set(enc.encode('RIFF'));
  hv.setUint32(4, 4 + 8 + 16 + 8 + dataLen + tail.length, true);
  head.set(enc.encode('WAVEfmt '), 8);
  hv.setUint32(16, 16, true);
  head.set(fmt, 20);
  head.set(enc.encode('data'), 36);
  hv.setUint32(40, dataLen, true);
  return { head, tail };
}

/** Audio as WAV PCM bytes (16- or 24-bit, channels interleaved). */
export function pcm(channels, bits = 16) {
  const nch = channels.length, n = Math.max(...channels.map((c) => c.length)), bps = bits / 8;
  const data = new Uint8Array(n * nch * bps), v = new DataView(data.buffer);
  const max = bits === 24 ? 8388607 : 32767;
  let p = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nch; c++) {
      const x = channels[c][i] ?? 0;
      let q = Math.round(x * (max + 1));
      q = q > max ? max : q < -max - 1 ? -max - 1 : q;
      if (bits === 24) { data[p] = q & 255; data[p + 1] = (q >> 8) & 255; data[p + 2] = (q >> 16) & 255; p += 3; }
      else { v.setInt16(p, q, true); p += 2; }
    }
  }
  return data;
}

function concat(arrs) {
  const out = new Uint8Array(arrs.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const a of arrs) { out.set(a, p); p += a.length; }
  return out;
}

/** The top-level chunks of a WAV file: [{id, body}]. */
export function wavChunks(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = [];
  const id = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  for (let p = 12; p + 8 <= bytes.length;) {
    const size = v.getUint32(p + 4, true);
    out.push({ id: id(p), body: bytes.subarray(p + 8, Math.min(bytes.length, p + 8 + size)) });
    p += 8 + size + (size & 1);
  }
  return out;
}

function chunk(id, body) {
  const out = new Uint8Array(8 + body.length + (body.length & 1));
  out.set(enc.encode(id));
  new DataView(out.buffer).setUint32(4, body.length, true);
  out.set(body, 8);
  return out;
}

/**
 * Read a WAV file: PCM 8/16/24/32-bit or 32/64-bit float, any channel count.
 * @returns {{sampleRate:number, channels: Float32Array[]}}
 */
export function decodeWav(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const id = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (bytes.length < 12 || id(0) !== 'RIFF' || id(8) !== 'WAVE') throw new Error('Not a WAV file');
  let fmt = null, data = null;
  for (let p = 12; p + 8 <= bytes.length;) {
    const cid = id(p), size = v.getUint32(p + 4, true);
    if (cid === 'fmt ') {
      let tag = v.getUint16(p + 8, true);
      if (tag === 0xfffe && size >= 26) tag = v.getUint16(p + 32, true); // WAVE_FORMAT_EXTENSIBLE
      fmt = { tag, nch: v.getUint16(p + 10, true), sr: v.getUint32(p + 12, true), bits: v.getUint16(p + 22, true) };
    } else if (cid === 'data') {
      data = { off: p + 8, len: Math.min(size, bytes.length - p - 8) };
    }
    p += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('WAV file has no audio');
  const { tag, nch, sr, bits } = fmt;
  const bps = bits / 8, n = Math.floor(data.len / (bps * nch));
  if (!((tag === 1 && [8, 16, 24, 32].includes(bits)) || (tag === 3 && [32, 64].includes(bits)))) {
    throw new Error(`Unsupported WAV format (${tag === 3 ? 'float' : 'PCM'} ${bits}-bit)`);
  }
  const channels = Array.from({ length: nch }, () => new Float32Array(n));
  let p = data.off;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nch; c++) {
      let x;
      if (tag === 3) x = bits === 32 ? v.getFloat32(p, true) : v.getFloat64(p, true);
      else if (bits === 16) x = v.getInt16(p, true) / 32768;
      else if (bits === 24) x = ((bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16)) << 8 >> 8) / 8388608;
      else if (bits === 32) x = v.getInt32(p, true) / 2147483648;
      else x = (bytes[p] - 128) / 128;
      channels[c][i] = x;
      p += bps;
    }
  }
  return { sampleRate: sr, channels };
}

/**
 * A WAV file's layout, without reading its audio (for long files, read a piece at a time with readMonoAt): the
 * format, how many frames, where the audio starts, and the other chunks, read whole.
 * @param {Blob} blob
 */
export async function wavLayout(blob) {
  const read = async (pos, len) => new Uint8Array(await blob.slice(pos, pos + len).arrayBuffer());
  const h = await read(0, 12), name = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (h.length < 12 || name(h, 0) !== 'RIFF' || name(h, 8) !== 'WAVE') throw new Error('Not a WAV file');
  let fmt = null, data = null;
  const chunks = [];
  for (let p = 12; p + 8 <= blob.size;) {
    const hd = await read(p, 8), cid = name(hd, 0), size = new DataView(hd.buffer).getUint32(4, true);
    if (cid === 'data') data = { off: p + 8, len: Math.min(size, blob.size - p - 8) };
    else if (size <= 64 * 1024 * 1024) {
      const body = await read(p + 8, size);
      chunks.push({ id: cid, body });
      if (cid === 'fmt ' && body.length >= 16) {
        const v = new DataView(body.buffer);
        let tag = v.getUint16(0, true);
        if (tag === 0xfffe && size >= 26) tag = v.getUint16(24, true); // WAVE_FORMAT_EXTENSIBLE
        fmt = { tag, nch: v.getUint16(2, true), sr: v.getUint32(4, true), bits: v.getUint16(14, true) };
      }
    }
    p += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('WAV file has no audio');
  const { tag, nch, sr, bits } = fmt;
  if (!((tag === 1 && [8, 16, 24, 32].includes(bits)) || (tag === 3 && [32, 64].includes(bits)))) {
    throw new Error(`Unsupported WAV format (${tag === 3 ? 'float' : 'PCM'} ${bits}-bit)`);
  }
  return { tag, nch, bits, sampleRate: sr, frames: Math.floor(data.len / ((bits / 8) * nch)), dataOff: data.off, chunks };
}

/** Frames from..to of a WAV (laid out by wavLayout), with its channels mixed to one. */
export async function readMonoAt(blob, lay, from, to) {
  const { tag, nch, bits } = lay, bps = bits / 8, n = Math.max(0, Math.min(to, lay.frames) - from);
  const bytes = new Uint8Array(await blob.slice(lay.dataOff + from * nch * bps, lay.dataOff + (from + n) * nch * bps).arrayBuffer());
  const v = new DataView(bytes.buffer), out = new Float32Array(n);
  let p = 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let c = 0; c < nch; c++) {
      let x;
      if (tag === 3) x = bits === 32 ? v.getFloat32(p, true) : v.getFloat64(p, true);
      else if (bits === 16) x = v.getInt16(p, true) / 32768;
      else if (bits === 24) x = ((bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16)) << 8 >> 8) / 8388608;
      else if (bits === 32) x = v.getInt32(p, true) / 2147483648;
      else x = (bytes[p] - 128) / 128;
      sum += x;
      p += bps;
    }
    out[i] = nch === 1 ? sum : sum / nch;
  }
  return out;
}

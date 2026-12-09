// The round trip: a character's recordings as one long WAV for your own editor (iZotope RX, Audition, Reaper…),
// and the edited file cut back into the lines. The map records the exact first and last sample of every line, so
// the cut is exact, as long as the edit kept the file's length (noise reduction, EQ, compression are fine;
// deleting, inserting or moving audio is not).
//
// The file: 0.5 s of silence, then each recording followed by 0.75 s of silence, 48 kHz mono 24-bit, with a
// marker and a named region for each line. The map goes in the file (a chunk of our own, which editors may drop),
// in a .json next to it, and in the app.
import { encodeWav, wavChunks, wavFrame } from './wav.js';

export const SR = 48000;
export const LEAD = Math.round(0.5 * SR);
export const GAP = Math.round(0.75 * SR);
const CHUNK = 'hyrt'; // our chunk: the map as JSON

const enc = new TextEncoder(), dec = new TextDecoder();

/** A short fingerprint of a recording, to tell later whether it changed since it was exported. */
export function fingerprint(x) {
  let h = 0x811c9dc5;
  for (let i = 0; i < x.length; i++) {
    h ^= Math.round(x[i] * 8388607) & 0xffffff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0') + ':' + x.length;
}

/**
 * Lay recordings end to end.
 * @param {{id:string, label:string, text?:string, samples:Float32Array}[]} items
 * @param {{who:string, id?:string}} about
 * @returns {{x: Float32Array, map: object}}
 */
export function pack(items, about) {
  const map = plan(items.map((it) => ({ ...it, n: it.samples.length, print: fingerprint(it.samples) })), about);
  const x = new Float32Array(map.total);
  items.forEach((it, i) => x.set(it.samples, map.lines[i].start));
  return { x, map };
}

/**
 * Where each recording goes, from its length alone (so a long file can be written a piece at a time): the map.
 * @param {{id:string, label:string, text?:string, who?:string, n:number, print:string}[]} items
 * @param {{who:string, id?:string}} about
 */
export function plan(items, about) {
  const lines = [];
  let pos = LEAD;
  for (const it of items) {
    const l = { id: it.id, label: it.label, text: it.text ?? '', start: pos, end: pos + it.n, print: it.print };
    if (it.who) l.who = it.who; // when the file has more than one character
    lines.push(l);
    pos += it.n + GAP;
  }
  return {
    app: 'Hey! Studio', kind: 'round trip', v: 1, id: about.id ?? Math.random().toString(36).slice(2, 8),
    who: about.who, made: new Date().toISOString(), sampleRate: SR, total: pos, lines,
  };
}

/** The tags, markers and regions (named after the lines) and our map chunk, for a round trip's WAV. */
function extras(map) {
  const cues = map.lines.map((l) => ({
    pos: l.start, len: l.end - l.start,
    label: (l.who ? l.who + ' · ' : '') + l.label + (l.text ? ' · ' + l.text.slice(0, 80) : ''),
  }));
  const tags = {
    title: `${map.who}: round trip ${map.id}`, artist: map.who, genre: 'Hey! Studio round trip',
    comment: `Hey! Studio round trip ${map.id}. Keep the length exactly the same: process the sound (noise reduction, EQ, ` +
      'compression) but do not delete, insert or move audio, or the lines will be cut in the wrong places.',
  };
  return [tags, { cues, chunks: [[CHUNK, enc.encode(JSON.stringify(map))]] }];
}

/** The WAV for a packed round trip: markers and regions named after the lines, and the map inside. */
export function packWav(x, map) {
  const [tags, extra] = extras(map);
  return encodeWav([x], SR, tags, 24, extra);
}

/** The same WAV's head and tail, to write its audio in between a piece at a time (wavFrame). */
export const packFrame = (map) => {
  const [tags, extra] = extras(map);
  return wavFrame(1, SR, map.total, tags, 24, extra);
};

/** What a WAV says about the round trip it came from: {map} if our chunk survived, else {id} from its comment. */
export const mapInWav = (bytes) => mapInChunks(wavChunks(bytes));

/** The same, from a WAV's chunks (wavLayout's, for a long file). */
export function mapInChunks(chunks) {
  let id = null;
  for (const c of chunks) {
    if (c.id === CHUNK) {
      try { return { map: JSON.parse(dec.decode(c.body)) }; } catch { /* damaged: look further */ }
    }
    if (c.id === 'LIST' && dec.decode(c.body.subarray(0, 4)) === 'INFO') {
      const m = /round trip ([a-z0-9]{6})/.exec(dec.decode(c.body));
      if (m) id = m[1];
    }
  }
  return { id };
}

/** The round trip id in a file name, as exported ("Navi - round trip 3f9a2c.wav", or "... (edited).wav"). */
export const idInName = (name) => /round trip ([a-z0-9]{6})/i.exec(name)?.[1]?.toLowerCase() ?? null;

export const isMap = (j) => j?.app === 'Hey! Studio' && j?.kind === 'round trip' && Array.isArray(j.lines) && j.total > 0;

/**
 * Cut an edited file back into its lines.
 * @param {Float32Array} x the edited file, mono 48 kHz
 * @returns {{lines: {id:string, samples:Float32Array}[], diff:number, missing:string[]}} diff = samples longer (+)
 *   or shorter (-) than exported; missing = lines past the end of a shortened file
 */
export function unpack(x, map) {
  const out = [], missing = [];
  for (const l of map.lines) {
    if (l.end > x.length) { missing.push(l.id); continue; }
    out.push({ id: l.id, samples: x.slice(l.start, l.end) });
  }
  return { lines: out, diff: x.length - map.total, missing };
}

/** "Navi - round trip 3f9a2c" (no extension), safe as a Windows file name. */
export function fileBase(map) {
  // deno-lint-ignore no-control-regex
  const who = map.who.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  return `${who} - round trip ${map.id}`;
}

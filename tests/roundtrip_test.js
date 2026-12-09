// The round trip: pack recordings into one WAV, read it back, cut it into the same recordings, sample for sample.
//   deno test -A tests/roundtrip_test.js
import { fingerprint, GAP, idInName, LEAD, mapInWav, pack, packWav, unpack } from '../app/js/roundtrip.js';
import { decodeWav, encodeWav, wavChunks } from '../app/js/wav.js';

const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
const q24 = (v) => Math.round(v * 8388608) / 8388608; // what 24-bit keeps

function takes() {
  return [1.2, 0.31, 2.05].map((s, k) => {
    const n = Math.round(s * 48000), x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = q24(0.6 * Math.sin(i * (0.01 + k * 0.003)) * Math.sin((Math.PI * i) / n));
    return { id: `Line_${k}`, label: `Text_00${k}`, text: k === 1 ? '' : `Hey! Listen ${k}`, samples: x };
  });
}

Deno.test('pack, write, read and cut give every take back exactly', () => {
  const t = takes(), { x, map } = pack(t, { who: 'Navi' });
  assert(map.lines[0].start === LEAD, 'lead-in');
  assert(map.lines[1].start === map.lines[0].end + GAP, 'gap');
  assert(map.total === x.length, 'total');
  const bytes = packWav(x, map);
  const back = decodeWav(bytes);
  assert(back.sampleRate === 48000 && back.channels.length === 1 && back.channels[0].length === map.total, 'format');
  const r = unpack(back.channels[0], map);
  assert(r.diff === 0 && !r.missing.length, 'length kept');
  r.lines.forEach((l, k) => {
    assert(l.id === t[k].id, 'order');
    assert(fingerprint(l.samples) === fingerprint(t[k].samples), `${l.id} differs after the round trip`);
  });
});

Deno.test('the map travels in the file, and its id in the comment and the name', () => {
  const { x, map } = pack(takes(), { who: 'Navi', id: 'abc123' });
  const bytes = packWav(x, map);
  assert(mapInWav(bytes).map?.id === 'abc123', 'map chunk');
  // an editor that keeps INFO but drops our chunk: only the id is left
  const info = wavChunks(bytes).find((c) => c.id === 'LIST' && new TextDecoder().decode(c.body.subarray(0, 4)) === 'INFO');
  const stripped = encodeWav([x], 48000, { comment: new TextDecoder().decode(info.body).match(/Hey! Studio round trip [^\0]*/)[0] }, 24);
  assert(mapInWav(stripped).id === 'abc123' && !mapInWav(stripped).map, 'id from the comment');
  assert(idInName('Navi - round trip abc123 (edited).wav') === 'abc123', 'id from the name');
});

Deno.test('markers: one cue and one region per line, named after it', () => {
  const { x, map } = pack(takes(), { who: 'Navi' });
  const ch = wavChunks(packWav(x, map));
  const cue = ch.find((c) => c.id === 'cue ');
  const dv = new DataView(cue.body.buffer, cue.body.byteOffset, cue.body.byteLength);
  assert(dv.getUint32(0, true) === 3, 'three cues');
  assert(dv.getUint32(4 + 24 + 20, true) === map.lines[1].start, 'second cue at the second line');
  const adtl = ch.find((c) => c.id === 'LIST' && new TextDecoder().decode(c.body.subarray(0, 4)) === 'adtl');
  const s = new TextDecoder().decode(adtl.body);
  assert(s.includes('Text_000 · Hey! Listen 0') && s.includes('ltxt') && s.includes('rgn '), 'labels and regions');
});

Deno.test('a changed length is reported, and lines past a shortened end are missing', () => {
  const { x, map } = pack(takes(), { who: 'Navi' });
  const longer = new Float32Array(x.length + 480);
  longer.set(x);
  assert(unpack(longer, map).diff === 480, 'longer');
  const short = x.slice(0, map.lines[2].start + 10);
  const r = unpack(short, map);
  assert(r.diff < 0 && r.missing.length === 1 && r.missing[0] === 'Line_2' && r.lines.length === 2, 'shorter');
});

Deno.test('a long round trip written a line at a time is the same file, and reads back a line at a time', async () => {
  const { plan, packFrame } = await import('../app/js/roundtrip.js');
  const { pcm, wavLayout, readMonoAt } = await import('../app/js/wav.js');
  const tone = (n, f) => Float32Array.from({ length: n }, (_, i) => 0.4 * Math.sin((2 * Math.PI * f * i) / 48000));
  const items = [
    { id: 'a', label: 'A_1', text: 'Hey!', samples: tone(12345, 220) },
    { id: 'b', label: 'B_2', text: '', samples: tone(7001, 330) }, // odd length: the pad byte
    { id: 'c', label: 'C_3', text: 'Listen!', samples: tone(30000, 440) },
  ];
  const whole = pack(items, { who: 'Navi', id: 'abc123' });
  const one = packWav(whole.x, whole.map);
  const map = plan(items.map((it) => ({ ...it, n: it.samples.length, print: fingerprint(it.samples) })), { who: 'Navi', id: 'abc123' });
  map.made = whole.map.made;
  const { head, tail } = packFrame(map);
  const parts = [head, pcm([new Float32Array(LEAD)], 24)];
  for (const it of items) {
    const piece = new Float32Array(it.samples.length + GAP);
    piece.set(it.samples);
    parts.push(pcm([piece], 24));
  }
  parts.push(tail);
  const pieces = new Uint8Array(parts.reduce((t, p) => t + p.length, 0));
  let o = 0;
  for (const p of parts) { pieces.set(p, o); o += p.length; }
  assert(pieces.length === one.length && pieces.every((v, i) => v === one[i]), 'not the same file');
  const blob = new Blob([pieces]), lay = await wavLayout(blob);
  assert(lay.frames === map.total && lay.sampleRate === 48000, 'layout');
  const l = map.lines[2], back = await readMonoAt(blob, lay, l.start, l.end), dec = decodeWav(one).channels[0].subarray(l.start, l.end);
  assert(back.length === dec.length && back.every((v, i) => v === dec[i]), 'a line read back differs');
  assert(mapInWav(pieces).map?.id === 'abc123', 'map chunk');
});

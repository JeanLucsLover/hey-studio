// The zip files mod backups are made of: what is written comes back byte for byte, a zip re-made by another tool
// (deflated) still reads, and damage is caught.
//   deno test -A tests/zip_test.js
import { readZip, zipWriter } from '../app/js/zip.js';
import { crc32 } from '../app/js/bwav.js';

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

async function make(files) {
  const parts = [];
  const z = zipWriter((b) => { parts.push(b.slice()); return Promise.resolve(); });
  for (const [n, b] of files) await z.add(n, b);
  await z.close();
  return new Blob(parts);
}

Deno.test('a zip written here reads back byte for byte', async () => {
  const files = [
    ['hey-studio-backup.json', new TextEncoder().encode('{"format":1}')],
    ['mod/yours/Dm_Kokiri_0030--Dm_Kokiri_0030_Text_005_b.wav', Uint8Array.from({ length: 200000 }, (_, i) => (i * 7) & 255)],
    ['mod/takes/Vo_PlChild_Jump_S_01/20261208-160000000.wav', new Uint8Array(0)],
    ['mod/roundtrips/Zelda (adult) – é.json', new TextEncoder().encode('ünïcode')],
  ];
  const blob = await make(files);
  const back = await readZip(blob);
  if (back.length !== files.length) throw new Error('entries: ' + back.length);
  for (const [n, b] of files) {
    const e = back.find((x) => x.name === n);
    if (!e) throw new Error('missing ' + n);
    if (!same(await e.bytes(), b)) throw new Error('differs: ' + n);
  }
});

Deno.test('a deflated entry (as Windows zips them) reads too', async () => {
  const data = new TextEncoder().encode('Hey! Listen! '.repeat(500));
  const comp = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  const name = new TextEncoder().encode('mod/yours.json');
  const lh = new Uint8Array(30 + name.length), lv = new DataView(lh.buffer);
  lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(14, crc32(data), true);
  lv.setUint32(18, comp.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, name.length, true); lh.set(name, 30);
  const ch = new Uint8Array(46 + name.length), cv = new DataView(ch.buffer);
  cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(16, crc32(data), true);
  cv.setUint32(20, comp.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, name.length, true); ch.set(name, 46);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 1, true); ev.setUint16(10, 1, true);
  ev.setUint32(12, ch.length, true); ev.setUint32(16, lh.length + comp.length, true);
  const [e] = await readZip(new Blob([lh, comp, ch, end]));
  if (!same(await e.bytes(), data)) throw new Error('deflated entry differs');
});

Deno.test('damage and non-zips are caught', async () => {
  const blob = await make([['a.wav', Uint8Array.from({ length: 1000 }, (_, i) => i & 255)]]);
  const b = new Uint8Array(await blob.arrayBuffer());
  b[40 + 500] ^= 0xff; // a byte inside the file's data
  const [e] = await readZip(new Blob([b]));
  let caught = false;
  try { await e.bytes(); } catch { caught = true; }
  if (!caught) throw new Error('damage not caught');
  caught = false;
  try { await readZip(new Blob([new TextEncoder().encode('not a zip at all')])); } catch { caught = true; }
  if (!caught) throw new Error('a non-zip was read');
});

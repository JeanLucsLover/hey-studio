// Checks the .nup reader against Longshot's own romfs index (longshot_romfs.idx).
// Needs your own game files, so it is not part of CI:
//   deno test -A tests/nup_test.js
// Paths come from HEY_NUP (or dev/paths.local.json) and HEY_IDX (or Longshot's own folder).
import { openNup } from '../app/js/nup.js';
import { denoFileSource, defaultNup, defaultIdx } from './util.js';

function loadIdx(d) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const n = v.getUint32(8, true), plen = v.getUint32(0x38, true), nblob = v.getUint32(0x3c, true);
  const p = (0x40 + plen + 7) & ~7, names = d.subarray(p + 32 * n, p + 32 * n + nblob);
  const out = new Map(), td = new TextDecoder();
  let q = 0;
  for (let i = 0; i < n; i++) {
    const r = p + 32 * i, nl = v.getUint32(r + 28, true);
    out.set(td.decode(names.subarray(q, q + nl)), { offset: Number(v.getBigUint64(r, true)), size: Number(v.getBigUint64(r + 8, true)) });
    q += nl;
  }
  return { out, hash: Array.from(d.subarray(0x18, 0x38), (x) => x.toString(16).padStart(2, '0')).join('') };
}

Deno.test('nup romfs matches longshot_romfs.idx', async () => {
  const nup = await openNup(await denoFileSource(defaultNup()));
  const idx = loadIdx(await Deno.readFile(defaultIdx()));
  if (nup.hash !== idx.hash) throw new Error('hash differs');
  if (nup.game.version !== 131072) throw new Error('version ' + nup.game.version);
  if (nup.romfs.size !== idx.out.size) throw new Error(`count ${nup.romfs.size} vs ${idx.out.size}`);
  let bad = 0;
  for (const [k, e] of idx.out) {
    const f = nup.romfs.get(k);
    if (!f || f.offset !== e.offset || f.size !== e.size) bad++;
  }
  if (bad) throw new Error(bad + ' entries differ');
  const b = await nup.read('Voice/Resource/Stream/USen_EventFlowMsg-_Dm_Awake_Fire--Dm_Awake_Fire_Text_000_b.bwav');
  if (new TextDecoder().decode(b.subarray(0, 4)) !== 'BWAV') throw new Error('not a BWAV');
});

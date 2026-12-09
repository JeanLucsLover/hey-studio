// Who uses each voice sound's voice, read from the characters' own settings in your game files.
//   deno test -A tests/voice_users_test.js
import { openNup } from '../app/js/nup.js';
import * as F from '../app/js/formats.js';
import { voiceUsers } from '../app/js/voice-sounds.js';
import { defaultNup, denoFileSource } from './util.js';

Deno.test('every shared voice is matched to the characters who use it', async () => {
  const nup = await openNup(await denoFileSource(defaultNup()));
  const dicts = F.readSarc(await F.unzstd(await nup.read('Pack/ZsDic.pack.zs')));
  const mals = F.readSarc(await F.unzstd(await nup.read('Mals/USen.Product.110.sarc.zs'), dicts.get('zs.zsdic')));
  const vu = await voiceUsers(nup.romfs, async (p) => F.unzstd(await nup.read(p), dicts.get('pack.zsdic')), mals, F);

  // every NPC voice type in the game (bar the main characters' own) has its characters
  const types = [...nup.romfs.keys()].map((k) => k.match(/^Voice\/VoiceTypeInfo\/([^./]+)\./)?.[1]).filter((t) => t && !t.startsWith('Custom_'));
  const missing = types.filter((t) => !vu[t]?.length);
  if (missing.length > 2) throw new Error('voices with nobody: ' + missing.join(', ')); // a couple may be unused by any character
  const names = (t) => vu[t].map((u) => u.name ?? u.line);
  const has = (t, ...want) => { for (const w of want) if (!names(t).includes(w)) throw new Error(`${t}: no ${w} in ${names(t).join(', ')}`); };
  has('Hylia_Man_4', 'Potion Shopkeeper', 'Running Man');
  has('Hylia_Androgynous_Youth_1', 'Ichiro', 'Saburo');
  has('Hylia_Androgynous_Youth_2', 'Jiro', 'Shiro');
  has('Kokiri_Girl_Spry', 'Fado');
  has('Cow', 'Cow');
  // nobody shows by an internal name
  const raw = Object.values(vu).flat().filter((u) => /^(Npc|NPC|Obj|Enemy|Animal|Dm)_/.test(u.name ?? ''));
  if (raw.length) throw new Error('internal names shown: ' + raw.map((u) => u.name).join(', '));
});

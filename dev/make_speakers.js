// Builds app/data/speakers.json (bundled with the app) from the Navi project's speakers.json,
// keeping only lines that have a voice file in the game. Contains line ids and character names only.
//   deno run -A dev/make_speakers.js path/to/speakers.json
import { openNup } from '../app/js/nup.js';
import { defaultNup, denoFileSource } from '../tests/util.js';

const src = Deno.args[0];
if (!src) throw new Error('Usage: deno run -A dev/make_speakers.js path/to/speakers.json');
const all = JSON.parse(await Deno.readTextFile(src)).lines;
const nup = await openNup(await denoFileSource(defaultNup()));
const pre = 'Voice/Resource/Stream/USen_EventFlowMsg-_';
const voiced = [...nup.romfs.keys()].filter((k) => k.startsWith(pre)).map((k) => k.slice(pre.length, -5)).sort();
const lines = {};
let missing = 0;
for (const id of voiced) {
  const c = all[id]?.character ?? null;
  if (!c) missing++;
  lines[id] = c;
}
const out = {
  about: 'Who speaks each voiced cutscene line (USen), from the speaker field of the game event scripts ' +
    '(Event/EventFlow/*.bfevfl) plus by-ear corrections. Key: <event>--<message label>.',
  game: { titleVersion: 131072 },
  lines,
};
await Deno.writeTextFile(new URL('../app/data/speakers.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
console.log('voiced', voiced.length, 'without speaker', missing);

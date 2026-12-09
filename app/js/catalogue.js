// Which romfs files are voice lines, what kind they are and who says them.

import { planSounds, VOICE_SOUNDS } from './voice-sounds.js';

export const LANG = 'USen';
export const SUPPORTED_VERSION = 131072; // game 1.1.1

export const KIND = {
  cutscene: { label: 'Cutscene', folder: 'Cutscenes' },
  callout: { label: 'Call-out', folder: 'Call-outs' },
  message: { label: 'In-game message', folder: 'In-game messages' },
  sound: { label: 'Voice sound', folder: 'Voice sounds' }, // everyone else's wordless voices (voice-sounds.js)
};

// Call-out archive names (Sound/Resource/NV_USen_Custom_<key>.bars.zs) -> character, matching the speaker names.
const CALLOUT_WHO = {
  DekuTree: 'Great Deku Tree',
  DekuTree_Child: 'Deku Tree Sprout',
  Kaepora: 'Kaepora Gaebora',
  Ruto_Adult: 'Ruto (adult)',
  Ruto_Child: 'Ruto (young)',
  Zelda_Adult: 'Zelda (adult)',
  Zelda_Child: 'Zelda (young)',
};

// The voice in the in-game (telepathy) messages, as tagged in the Navi project.
const MESSAGE_WHO = 'Zelda (adult)';

/**
 * Work out every voice line in the romfs.
 * @param {Map<string, {offset:number,size:number}>} romfs
 * @param {Record<string,string|null>} speakers  "<event>--<label>" -> character
 * @returns {{lines: object[], files: string[]}}  lines without audio details yet; files = everything to copy
 */
export function planLines(romfs, speakers) {
  const cut = `Voice/Resource/Stream/${LANG}_EventFlowMsg-_`;
  const msg = `Voice/Resource/Stream/${LANG}_LayoutMsg-_`;
  const call = `Sound/Resource/Stream/NV_${LANG}_Custom_`;
  const calloutKeys = [];
  for (const k of romfs.keys()) {
    const m = k.match(new RegExp(`^Sound/Resource/NV_${LANG}_Custom_(.+)\\.bars\\.zs$`));
    if (m) calloutKeys.push(m[1]);
  }
  calloutKeys.sort((a, b) => b.length - a.length); // longest prefix wins (DekuTree_Child before DekuTree)

  const lines = [];
  const archives = new Set();
  for (const path of romfs.keys()) {
    const file = path.split('/').pop();
    if (!file.endsWith('.bwav')) continue;
    const base = file.slice(0, -5);
    if (path.startsWith(cut) || path.startsWith(msg)) {
      const isCut = path.startsWith(cut);
      const [scene, label] = base.slice((isCut ? cut : msg).length - 'Voice/Resource/Stream/'.length).split('--');
      const id = `${scene}--${label}`;
      const archive = `Voice/Resource/${LANG}_${isCut ? 'EventFlowMsg' : 'LayoutMsg'}-_${scene}.bars.zs`;
      if (romfs.has(archive)) archives.add(archive);
      lines.push({
        id,
        kind: isCut ? 'cutscene' : 'message',
        who: isCut ? speakers[id] || 'Unknown' : MESSAGE_WHO,
        scene,
        label,
        path,
        archive: romfs.has(archive) ? archive : null,
        textSource: `${isCut ? 'EventFlowMsg' : 'LayoutMsg'}/${scene}.msbt`,
      });
    } else if (path.startsWith(call)) {
      const rest = base.slice(`NV_${LANG}_Custom_`.length);
      const key = calloutKeys.find((k) => rest.startsWith(k + '_')) ?? rest.split('_')[0];
      const archive = `Sound/Resource/NV_${LANG}_Custom_${key}.bars.zs`;
      if (romfs.has(archive)) archives.add(archive);
      lines.push({
        id: base,
        kind: 'callout',
        who: CALLOUT_WHO[key] ?? key,
        scene: key,
        label: rest.slice(key.length + 1),
        path,
        archive: romfs.has(archive) ? archive : null,
        textSource: null,
      });
    }
  }
  if (VOICE_SOUNDS) {
    const s = planSounds(romfs);
    lines.push(...s.lines);
    for (const a of s.archives) archives.add(a);
  }
  const order = Object.keys(KIND);
  lines.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.id.localeCompare(b.id));
  return { lines, archives: [...archives].sort() };
}

/** Characters with their line counts, most lines first. */
export function characters(lines) {
  const m = new Map();
  for (const l of lines) {
    const c = m.get(l.who) ?? { who: l.who, total: 0, cutscene: 0, callout: 0, message: 0, sound: 0 };
    c.total++;
    c[l.kind]++;
    m.set(l.who, c);
  }
  return [...m.values()].sort((a, b) => b.total - a.total || a.who.localeCompare(b.who));
}

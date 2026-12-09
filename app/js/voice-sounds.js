// Voice sounds: the wordless voices of everyone else in the game (townsfolk, Kokiri, Gorons, Zoras, Gerudo guards,
// Malon, Talon, Dampé, the Poes…) and of Link himself: greetings, laughs, shouts, sighs, grunts. They are stored like
// the call-outs (DSP-ADPCM, with a copy of each header in the character's own sound archive), so Build mod treats
// them the same way. In the app they sit in their own section, under the characters.
//
// Most are stream files with a copy of their start in the archive. Some live only inside the archive, whole and short
// (some of Link's jumps, sword swings and climbs, a few NPC shouts): archiveSounds finds those at extraction, and
// Build writes them back into the archive in place, so they can't be longer than the original.
//
// To take them out again, set VOICE_SOUNDS to false. They then disappear from every list and from Build mod, with no
// need to extract again; recordings made for them stay where they are, unused, and come back if it is turned on.

export const VOICE_SOUNDS = true;
export const SOUND = 'sound'; // their kind
export const SECTION = 'Voice sounds';
export const SECTION_TIP = 'The wordless voices of everyone else in the game, and of Link: greetings, laughs, shouts, grunts';

import { barsEntries } from './bars.js';
import { parseBwav } from './bwav.js';

const STREAM = 'Sound/Resource/Stream/';
export const IN_ARCHIVE = 'InArchive/'; // where extraction keeps the sounds that live inside an archive (not a game path)
const LANGS = /^(JPja|EU[a-z]{2}|US[a-z]{2}|KRko|CN[a-z]{2}|TW[a-z]{2})_/; // the main characters' call-outs, per language
const LINK = { Vo_PlAdult: ['Link (adult)', 'Player_Adult'], Vo_PlChild: ['Link (young)', 'Player_Child'] };

/** The game's voice types (Voice/VoiceTypeInfo), longest first: Poe_Big before Poe. */
function voiceTypes(romfs) {
  const types = [];
  for (const k of romfs.keys()) {
    const m = k.match(/^Voice\/VoiceTypeInfo\/([^./]+)\./);
    if (m && !m[1].startsWith('Custom_')) types.push(m[1]);
  }
  return types.sort((a, b) => b.length - a.length);
}

/** A catalogue line for a voice sound by its name (as a stream file), or null if the name isn't one. */
function soundLine(base, types, romfs) {
  let who, scene, rest, archive, from0;
  if (base.startsWith('NV_') && !LANGS.test(base.slice(3))) {
    const r = base.slice(3);
    scene = types.find((t) => r.startsWith(t + '_'));
    if (!scene) return null;
    who = typeName(scene);
    rest = r.slice(scene.length + 1);
    archive = `Sound/Resource/NV_${scene}.bars.zs`;
    from0 = true;
  } else {
    const key = Object.keys(LINK).find((k) => base.startsWith(k + '_'));
    if (!key) return null;
    [who, scene] = LINK[key];
    rest = base.slice(key.length + 1);
    archive = `Sound/Resource/${scene}.bars.zs`;
    from0 = false;
  }
  const path = STREAM + base + '.bwav';
  return { id: base, kind: SOUND, who, scene, label: rest, path, archive: romfs.has(archive) ? archive : null, textSource: null, text: describe(rest, from0) };
}

/** Voice sounds in the romfs (their stream files), as catalogue lines without audio details yet. */
export function planSounds(romfs) {
  const types = voiceTypes(romfs);
  const lines = [], archives = new Set();
  for (const path of romfs.keys()) {
    if (!path.startsWith(STREAM) || !path.endsWith('.bwav')) continue;
    const l = soundLine(path.slice(STREAM.length, -'.bwav'.length), types, romfs);
    if (!l) continue;
    if (l.archive) archives.add(l.archive);
    lines.push(l);
  }
  return { lines, archives: [...archives] };
}

/**
 * The voice sounds kept whole inside the sound archives. Most have no stream file at all; for a few (13) the archive
 * holds a different, shorter sound of its own under a stream file's name, and that is the one the game plays (a test
 * mod that changed only the stream files left them as they were). The first are added to `lines`; the second are
 * pointed at their archive copy. Their lines get inArchive: true and a path under IN_ARCHIVE.
 * @param {Function} readArchive  (romfs path) => Promise<Uint8Array>, decompressed
 * @returns {Promise<Map<string, Uint8Array>>} each of these sounds as a .bwav of its own, by line id
 */
export async function archiveSounds(romfs, lines, archives, readArchive) {
  const types = voiceTypes(romfs);
  const byId = new Map(lines.filter((l) => l.kind === SOUND).map((l) => [l.id, l]));
  const found = new Map();
  for (const archive of archives) {
    if (!/^Sound\/Resource\/(NV_|Player_)/.test(archive)) continue;
    const d = await readArchive(archive);
    for (const e of barsEntries(d)) {
      const stream = byId.get(e.name), line = stream ?? soundLine(e.name, types, romfs);
      if (!line) continue;
      let p;
      try {
        p = parseBwav(d.subarray(e.bwav));
      } catch {
        continue;
      }
      if (p.prefetch || p.channels.length !== 1) continue; // just the start of the stream file, which is what plays
      const size = p.channels[0].offset + Math.ceil(p.samples / 14) * 8;
      if (e.bwav + size > d.length) continue;
      Object.assign(line, { inArchive: true, archive, path: `${IN_ARCHIVE}${archive.split('/').pop().replace(/\.bars\.zs$/, '')}/${e.name}.bwav` });
      if (!stream) lines.push(line);
      found.set(line.id, d.slice(e.bwav, e.bwav + size));
    }
  }
  return found;
}

/** "Angry00" -> "(angry 1)", "AngryL01" -> "(angry, long 2)", "AntlionDamage_01" -> "(antlion damage 1)". */
export function describe(rest, from0 = true) {
  const m = rest.match(/^(.*?)_?(\d+)$/);
  let name = m ? m[1] : rest;
  const n = m ? +m[2] + (from0 ? 1 : 0) : null;
  let len = '';
  const ls = name.match(/^(.*[a-z])([LS])$/);
  if (ls) { name = ls[1]; len = ls[2] === 'L' ? ', long' : ', short'; }
  const words = name.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase().trim();
  return `(${words}${len}${n != null ? ' ' + n : ''})`;
}

const NAMES = {
  Happy_Mask_Shop: 'Happy Mask Salesman', Scrub_Business: 'Business Scrub', Scrub_Deku: 'Deku Scrub',
  Scrub_ForestStage_Elder: 'Deku Scrub elder (Forest Stage)', KingZora: 'King Zora', DaruniaJr: 'Darunia Jr.',
  GreatFairy: 'Great Fairy', PoeBuyer: 'Poe Collector', Poe_Big: 'Big Poe', Poe_Flat: 'Flat (composer brother)',
  Poe_Sharp: 'Sharp (composer brother)', Poe_Guide: 'Poe guide', Dampe: 'Dampé', Dampe_Ghost: 'Dampé (ghost)',
  FrogTenor: 'Frog (tenor)', Bonooru: 'Bonooru (scarecrow)', Pierre: 'Pierre (scarecrow)', Malon_Adult: 'Malon (adult)',
  Malon_Child: 'Malon (young)', SkullKid: 'Skull Kid', Zora_Instructor: 'Zora instructor', Gerudo_Rookie_Soldier: 'Gerudo guard (rookie)',
};
const RACE = { Hylia: 'Hylian' };
const WORD = { MA: 'middle-aged', Elderly: 'elderly', Androgynous: 'androgynous', Soldier: 'guard', Man: 'man', Woman: 'woman', Boy: 'boy', Girl: 'girl', Youth: 'youth' };
const TRAIT = { Spry: 'lively', Quiet: 'quiet' };

/** A voice type as a name: "Hylia_MA_Man_Spry_1" -> "Hylian middle-aged man, lively 1". */
export function typeName(type) {
  if (NAMES[type]) return NAMES[type];
  const t = type.split('_');
  const num = /^\d+$/.test(t.at(-1)) ? t.pop() : '';
  const race = t.shift();
  const words = [RACE[race] ?? race], traits = [];
  for (const x of t) {
    if (TRAIT[x]) traits.push(TRAIT[x]);
    else if (x === 'Normal' || (race === 'Goron' && x === 'Boy')) continue;
    else words.push(WORD[x] ?? x.toLowerCase());
  }
  return words.join(' ') + (traits.length ? ', ' + traits.join(', ') : '') + (num ? ' ' + num : '');
}

/** Order inside the section: Link first, then everyone else by name. */
export const soundOrder = (a, b) => (b.startsWith('Link') - a.startsWith('Link')) || a.localeCompare(b);

// ---------- who uses each voice ----------
// Every character's settings (Pack/Actor/<actor>.pack.zs) hold a VoiceParam that names its voice type, so the list is
// exact. Characters are named from the game's own text: their name (ActorMsg/Npc), else their first line of dialogue
// (EventFlowMsg/<actor>), else a plain description of their internal name. Read at extraction from your own game.

const ACTOR_PACKS = /^Pack\/Actor\/(Npc_|NPC_|Dm_Npc_|Enemy_Scrub|Obj_Spirit_Poe|Animal_Cow|Animal_Frog|Land_Kokiri_DekuTree)/;
const HELPERS = /^(Npc_Invisible_|BalloonAttentionActor|NPC_Poe_|Npc_Kakashi)|_Default(Actor)?$|_Blocker$/;
// variants of one character: the adult and child versions, in the Fire Temple, after a quest…
const baseOf = (a) => a.replace(/_(Adult|Child|adult|child)(_.*)?$/, '')
  .replace(/_(Escaped|FireTemple|ShortStock|Kakariko|SecondTime|NoThroughGround|SageOf\w+|StoneOfFire\w*|Event|Seed|CallOcarina|02|03)$/, '');
const DESCRIBE = [
  [/^Animal_Cow/, 'Cow'], [/^Animal_Frog/, 'Frog'], [/ImperialSoldier/, 'Imperial soldier'], [/SecurityGuard/, 'Security guard'], [/FortressGuard/, 'Fortress guard'],
  [/Soldier/, 'Soldier'], [/Scrub_Mad/, 'Mad Scrub'], [/Scrub_Deku_Brothers/, 'Deku Scrub brothers'],
  [/Scrub_ForestStage_Elder/, 'Deku Scrub elder'], [/Spirit_Poe_Big/, 'Big Poe'], [/Spirit_Poe/, 'Poe'],
  [/Gerudo/, 'Gerudo'], [/Kokiri/, 'Kokiri'], [/Zora/, 'Zora'], [/Goron/, 'Goron'], [/Hylia/, 'Hylian'],
];

/**
 * @param {Map<string, object>} romfs
 * @param {Function} readPack  (romfs path) => Promise<Uint8Array>, an actor pack decompressed
 * @param {Map<string, Uint8Array>} mals  the game's English text archive (readSarc of Mals/USen…)
 * @param {Function} readSarc, readMsbt  from formats.js
 * @returns {Promise<Record<string, {name?: string, line?: string}[]>>} voice type -> the characters using it
 */
export async function voiceUsers(romfs, readPack, mals, { readSarc, readMsbt }) {
  const actors = new Map(); // voice type -> actor names
  const latin1 = new TextDecoder('latin1');
  const packs = [...romfs.keys()].filter((k) => ACTOR_PACKS.test(k)).sort();
  const read = new Map();
  let next = 0; // a few reads in flight at a time
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < packs.length) {
      const p = packs[next++];
      try {
        read.set(p, readSarc(await readPack(p)));
      } catch { /* not a pack we can read: skip it */ }
    }
  }));
  for (const p of packs) {
    const files = read.get(p);
    if (!files) continue;
    const actor = p.slice('Pack/Actor/'.length, -'.pack.zs'.length);
    for (const [n, b] of files) {
      if (!n.startsWith('Component/VoiceParam/')) continue;
      const t = latin1.decode(b).match(/Voice\/VoiceTypeInfo\/([^./]+)\.game__sound__VoiceTypeInfo/)?.[1];
      if (!t || t.startsWith('Custom_') || HELPERS.test(actor)) continue;
      if (!actors.has(t)) actors.set(t, new Set());
      actors.get(t).add(actor);
    }
  }
  const msbt = (path) => { const f = mals?.get(path); try { return f ? readMsbt(f) : null; } catch { return null; } };
  const names = new Map([...(msbt('ActorMsg/Npc.msbt') ?? [])].filter(([k]) => k.endsWith('_Name')).map(([k, v]) => [k.slice(0, -5), v.trim()]));
  const nameOf = (a) => names.get(a) ?? [...names].find(([k]) => baseOf(k) === baseOf(a))?.[1];
  const lineOf = (a) => {
    if (a.startsWith('Animal_')) return undefined; // animals: just what they are
    for (const x of [a, baseOf(a), baseOf(a) + '_Child', baseOf(a) + '_Adult']) {
      const t = [...(msbt(`EventFlowMsg/${x}.msbt`)?.values() ?? [])].map((s) => s.replace(/\s+/g, ' ').trim()).find((s) => s.length > 6);
      if (t) return t.length > 80 ? t.slice(0, 78).replace(/\s+\S*$/, '') + '…' : t;
    }
    return undefined;
  };
  const out = {};
  for (const [t, set] of [...actors].sort()) {
    const seen = new Map();
    for (const a of [...set].sort()) {
      const b = baseOf(a);
      if (seen.has(b)) continue;
      const name = nameOf(a), line = lineOf(a);
      seen.set(b, { ...(name ? { name } : {}), ...(line ? { line } : {}), ...(!name && !line ? { name: DESCRIBE.find(([re]) => re.test(a))?.[1] ?? a } : {}) });
    }
    // the same person under two internal names (a quest's before and after) shows once
    const list = [], keys = new Set();
    for (const u of seen.values()) {
      const k = (u.name ?? '') + '|' + (u.line ?? '');
      if (!keys.has(k)) { keys.add(k); list.push(u); }
    }
    out[t] = list.sort((x, y) => (!x.name - !y.name) || (x.name ?? '').localeCompare(y.name ?? ''));
  }
  return out;
}

/** The users of a voice worth showing: none when its only user is the character it is named after ("Malon (young)": Malon). */
export function sharedUsers(who, users) {
  if (!users?.length) return null;
  if (users.length === 1 && users[0].name && who.toLowerCase().startsWith(users[0].name.toLowerCase())) return null;
  return users;
}

/** One character, as text: a name, or their first line in quotes. */
export const userLabel = (u) => u.name ?? `“${u.line}”`;

/** "Potion Shopkeeper, Running Man, “Trail's closed right now!” and 1 more" */
export function usersShort(users, max = 3) {
  if (!users?.length) return '';
  const l = users.slice(0, max).map(userLabel);
  return l.join(', ') + (users.length > max ? ` and ${users.length - max} more` : '');
}

/** Every character, one per line, with what they say. */
export const usersLong = (users) => (users ?? []).map((u) => '• ' + (u.name ? u.name + (u.line ? ` – “${u.line}”` : '') : `“${u.line}”`)).join('\n');

// Scenes: the cutscenes (and the in-game messages), with readable names. The game names them by place and number
// (Dm_Kokiri_0030, Dm_FinalBattle_BossIn); here they become "Kokiri Forest 3", "Final battle: boss appears".
// Used to browse by scene on the Lines and Record tabs, and by the scene player.

const PLACES = {
  Awake: 'Sage awakening', DeathMtTrail: 'Death Mountain Trail', DesertColossus: 'Desert Colossus', Ending: 'Ending',
  FinalBattle: 'Final battle', FireTemple: 'Fire Temple', ForestTemple: 'Forest Temple', Goron: 'Goron City',
  HrlCastle: 'Hyrule Castle', HrlField: 'Hyrule Field', InsideGanonCastle: "Inside Ganon's Castle",
  InsideJabu: "Inside Jabu-Jabu's Belly", Kakariko: 'Kakariko Village', Kokiri: 'Kokiri Forest', LakeHrl: 'Lake Hylia',
  LostWood: 'Lost Woods', MelodyGet: 'Learning a song', SageRoom: 'Chamber of Sages', SpiritTemple: 'Spirit Temple',
  TimeTemple: 'Temple of Time', WaterTemple: 'Water Temple', ZoraFountain: "Zora's Fountain", MessageInGame: 'In-game messages',
};
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// The scenes in the order the story plays them, in three chapters (worked out from who is in each and what they say).
const STORY = [
  ['Childhood', [
    'Dm_Kokiri_0000', 'Dm_Kokiri_0030', 'Dm_Kokiri_0050', 'Dm_Kokiri_0070', 'Dm_Kokiri_0090', 'Dm_Kokiri_0100',
    'Dm_Kokiri_0110', 'Dm_Kokiri_0120', 'Dm_Kokiri_0140', 'Dm_Kokiri_0150', 'Dm_HrlField_0005', 'Dm_HrlCastle_0030',
    'Dm_HrlCastle_0040', 'Dm_HrlCastle_0060', 'Dm_Goron_0020', 'Dm_Goron_0025', 'Dm_DeathMtTrail_0020',
    'Dm_ZoraFountain_0010', 'Dm_InsideJabu_Jabu_0010', 'Dm_InsideJabu_Jabu_BossIn', 'Dm_InsideJabu_Jabu_BossOut',
    'Dm_ZoraFountain_0020', 'Dm_HrlField_0060', 'Dm_MelodyGet_Time', 'Dm_TimeTemple_0020', 'Dm_TimeTemple_0040',
  ]],
  ['Seven years later', [
    'Dm_SageRoom_0000', 'Dm_SageRoom_0005', 'Dm_TimeTemple_0050',
    'Dm_LostWood_0020', 'Dm_ForestTemple_BossIn', 'Dm_ForestTemple_BossOut', 'Dm_Awake_Forest', 'Dm_Awake_Forest_Get',
    'Dm_Kokiri_0158', 'Dm_Kokiri_0160',
    'Dm_FireTemple_0000', 'Dm_Awake_Fire', 'Dm_Awake_Fire_Get',
    'Dm_WaterTemple_0010', 'Dm_WaterTemple_BossIn', 'Dm_Awake_Water', 'Dm_Awake_Water_Get', 'Dm_LakeHrl_0020',
    'Dm_Kakariko_0030', 'Dm_Kakariko_0040', 'Dm_Awake_Shadow', 'Dm_Awake_Shadow_Get',
    'Dm_DesertColossus_0020', 'Dm_DesertColossus_0030', 'Dm_SpiritTemple_0010', 'Dm_SpiritTemple_0020',
    'Dm_SpiritTemple_0030', 'Dm_SpiritTemple_BossIn', 'Dm_SpiritTemple_BossOut', 'Dm_Awake_Spirit', 'Dm_Awake_Spirit_Get',
    'Dm_TimeTemple_0087', 'Dm_TimeTemple_0090', 'Dm_TimeTemple_0100', 'Dm_TimeTemple_0110', 'Dm_TimeTemple_0120',
    'Dm_TimeTemple_0125', 'Dm_TimeTemple_0135', 'Dm_SageRoom_0010',
  ]],
  ["Ganon's Castle and the ending", [
    'Dm_InsideGanonCastle_0000', 'Dm_InsideGanonCastle_0003', 'Dm_InsideGanonCastle_0015', 'Dm_InsideGanonCastle_0025',
    'Dm_InsideGanonCastle_0032', 'Dm_InsideGanonCastle_0055', 'Dm_InsideGanonCastle_0075', 'Dm_InsideGanonCastle_0085',
    'Dm_InsideGanonCastle_0090', 'Dm_InsideGanonCastle_0110', 'Dm_InsideGanonCastle_BossIn', 'Dm_InsideGanonCastle_BossOut',
    'Dm_InsideGanonCastle_0150', 'MessageInGame_00', 'Dm_InsideGanonCastle_0160', 'Dm_InsideGanonCastle_0170',
    'Dm_InsideGanonCastle_0180', 'Dm_InsideGanonCastle_0190', 'Dm_FinalBattle_0000', 'Dm_FinalBattle_BossIn',
    'Dm_FinalBattle_0010', 'Dm_FinalBattle_0030', 'Dm_FinalBattle_BossOut', 'Dm_SageRoom_0020', 'Dm_Ending_0000',
  ]],
];
const STORY_AT = new Map(STORY.flatMap(([chapter, scenes], c) => scenes.map((s, i) => [s, { chapter, at: c * 1000 + i }])));

/** A scene's place in the story (for sorting); scenes it doesn't know come last. */
export const storyAt = (scene) => STORY_AT.get(scene)?.at ?? 1e6;

/** Lines that belong to a scene: cutscenes and the in-game messages. */
export const inScene = (l) => l.kind === 'cutscene' || l.kind === 'message';

/** The place a scene's code names ("Kokiri"), and the rest of it ("0030", "BossIn", "Fire_Get"). */
function split(scene) {
  const s = scene.replace(/^Dm_/, '');
  const place = Object.keys(PLACES).sort((a, b) => b.length - a.length).find((p) => s === p || s.startsWith(p + '_')) ?? s.split('_')[0];
  return { place, rest: s.slice(place.length).replace(/^_/, '') };
}

/** One scene's own part of the name: "boss appears", "Fire", "Song of Time", or its number in its place. */
function part(rest, n) {
  if (/(^|_)BossIn$/.test(rest)) return 'boss appears';
  if (/(^|_)BossOut$/.test(rest)) return 'after the boss';
  const awake = rest.match(/^(Fire|Forest|Shadow|Spirit|Water|Light)(_Get)?$/);
  if (awake) return awake[1] + (awake[2] ? ' (medallion)' : '');
  if (rest === 'Time') return 'Song of Time';
  return String(n);
}

/**
 * Every scene with lines, in story order (STORY; any scene it doesn't know goes last, under "Other scenes"). Titles
 * number each place's scenes in the game's own order ("Kokiri Forest 3").
 * @returns {{scene: string, place: string, chapter: string, title: string, lines: object[], who: string[], first: string}[]}
 */
export function sceneList(lines) {
  const by = new Map();
  for (const l of lines) {
    if (!inScene(l) || l.error) continue;
    if (!by.has(l.scene)) by.set(l.scene, []);
    by.get(l.scene).push(l);
  }
  const out = [];
  const places = new Map();
  for (const scene of [...by.keys()].sort(natural.compare)) {
    const { place, rest } = split(scene);
    if (!places.has(place)) places.set(place, []);
    places.get(place).push({ scene, rest });
  }
  for (const [place, scenes] of [...places].sort((a, b) => (PLACES[a[0]] ?? a[0]).localeCompare(PLACES[b[0]] ?? b[0]))) {
    let n = 0;
    for (const { scene, rest } of scenes) {
      const ls = by.get(scene).sort((a, b) => natural.compare(a.label, b.label));
      const p = part(rest, /Boss(In|Out)$|^(Fire|Forest|Shadow|Spirit|Water|Light)|^Time$/.test(rest) ? 0 : ++n);
      const name = PLACES[place] ?? place;
      out.push({
        scene, place: name, chapter: STORY_AT.get(scene)?.chapter ?? 'Other scenes',
        title: scenes.length === 1 && /^\d+$/.test(p) ? name : `${name}${/^\d+$/.test(p) ? ' ' : ': '}${p}`,
        lines: ls,
        who: [...new Set(ls.map((l) => l.who))],
        first: ls.find((l) => l.text)?.text ?? '',
      });
    }
  }
  return out.sort((a, b) => storyAt(a.scene) - storyAt(b.scene) || natural.compare(a.scene, b.scene));
}

const STORY_CACHE = new WeakMap();
function story(lines) {
  let s = STORY_CACHE.get(lines);
  if (s) return s;
  const rank = new Map(), title = new Map();
  let n = 0;
  for (const sc of sceneList(lines)) {
    title.set(sc.scene, sc.title);
    for (const l of sc.lines) rank.set(l.id, n++);
  }
  // then what isn't in a scene: call-outs and the like, and last the voice sounds (both in the game's own order)
  const rest = lines.filter((l) => !rank.has(l.id));
  for (const l of rest) if (l.kind !== 'sound') rank.set(l.id, n++);
  for (const l of rest) if (l.kind === 'sound') rank.set(l.id, n++);
  s = { rank, title };
  STORY_CACHE.set(lines, s);
  return s;
}

/**
 * A comparer that puts lines in story order: the scenes as they come in the game, each scene's lines in order, then
 * the lines that aren't in a scene (call-outs), then the voice sounds. `lines` is the whole catalogue's list.
 */
export function byStory(lines) {
  const { rank } = story(lines);
  return (a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9);
}

/** The readable name of the scene a line is in ("Kokiri Forest 3"), or '' when it isn't in one. */
export function sceneOf(lines, l) {
  return inScene(l) ? story(lines).title.get(l.scene) ?? '' : '';
}

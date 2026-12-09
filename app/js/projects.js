// Your mods: each one keeps its own recordings, takes, mixes and mod details. The game's voice lines (extracted
// once) are shared by all of them. Switching mods reloads the app, so every tab starts fresh on the new one.
//
// The first mod is the work you had before mods existed: its files and settings stay exactly where they were
// (no suffix, no folder). Every newer mod keeps its files under mods/<id>/ and its settings under "<key>@<id>".

const KEY = 'hey.projects';
/** Settings that belong to a mod (the rest, like microphone and trim options, are yours everywhere). */
export const PER_MOD_KEYS = ['hey.mixes', 'hey.mix', 'hey.mod', 'hey.mix.cur', 'hey.mix.line', 'hey.rec.view', 'hey.rt.who'];

function load() {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (Array.isArray(j?.list) && j.list.length && j.list.some((p) => p.id === j.cur)) return j;
  } catch { /* start again */ }
  let name = '';
  try { name = JSON.parse(localStorage.getItem('hey.mod') ?? '{}').name ?? ''; } catch { /* none */ }
  const first = { id: 'first', name: name.trim() || 'My mod', first: true, createdAt: new Date().toISOString() };
  const j = { cur: first.id, list: [first] };
  localStorage.setItem(KEY, JSON.stringify(j));
  return j;
}

const S = load();
const save = () => localStorage.setItem(KEY, JSON.stringify(S));

export const list = () => S.list.slice();
// The mod this page opened with. Switching or deleting a mod saves the choice and reloads, so until the reload,
// anything still saving keeps going to this mod's files and settings, never to the newly chosen one's.
const PAGE = S.list.find((p) => p.id === S.cur);
export const current = () => PAGE;

/** A mod's localStorage key for one of PER_MOD_KEYS. */
export const keyFor = (p, k) => (p.first ? k : `${k}@${p.id}`);
/** The current mod's key. */
export const key = (k) => keyFor(current(), k);
/** Where a mod's files are, inside the app's library ('' or 'mods/<id>/'). */
export const dirOf = (p) => (p.first ? '' : `mods/${p.id}/`);
export const dir = () => dirOf(current());

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** A new, empty mod (not switched to). Its Build mod name starts as its own name, the author as the current mod's. */
export function create(name) {
  const p = { id: uid(), name: name.trim() || 'New mod', createdAt: new Date().toISOString() };
  let author = '';
  try { author = JSON.parse(localStorage.getItem(key('hey.mod')) ?? '{}').author ?? ''; } catch { /* none */ }
  S.list.push(p);
  save();
  localStorage.setItem(keyFor(p, 'hey.mod'), JSON.stringify({ name: p.name, author }));
  return p;
}

export function rename(id, name) {
  const p = S.list.find((x) => x.id === id);
  if (!p || !name.trim()) return;
  p.name = name.trim();
  save();
}

/** Make another mod the current one. The caller reloads the app. */
export function choose(id) {
  if (!S.list.some((p) => p.id === id)) return;
  S.cur = id;
  save();
}

/** Add a mod whose folder (mods/<id>/) exists but which isn't in the list (its settings were lost). */
export function adopt(id, name) {
  if (S.list.some((p) => p.id === id) || id === 'first') return null;
  const p = { id, name, createdAt: new Date().toISOString() };
  S.list.push(p);
  save();
  return p;
}

/** Forget a mod and its settings (its files are removed by the caller first). Not the last one. */
export function forget(id) {
  const p = S.list.find((x) => x.id === id);
  if (!p || S.list.length < 2) return;
  for (const k of PER_MOD_KEYS) localStorage.removeItem(keyFor(p, k));
  S.list = S.list.filter((x) => x !== p);
  if (S.cur === id) S.cur = S.list[0].id;
  save();
}

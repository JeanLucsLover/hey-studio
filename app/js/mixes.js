// Your mixes: named settings for the fixed chain (EQ, Compressor, De-ess, Reverb, then Game fit), and which mix each
// line uses (a line's own choice, else its character's, else the default mix). Kept in the browser's storage.
import { cleanParams, defaultsFor, defaultsOf, FIT, paramsFor } from './plugins.js';
import { legacyMix, settingsFromJson } from './mixer.js';
import { key } from './projects.js';

const KEY = key('hey.mixes'); // this mod's (projects.js)
const OLD_KEY = key('hey.mix'); // the single set of settings before Mix 2.0
const uid = () => Math.random().toString(36).slice(2, 10);

/** The stages every mix has, always in this order. Each can be switched off; none can be added, removed or moved. */
export const SLOTS = ['eq', 'comp', 'deess', 'reverb'];
const OFF_UNLESS_SET = new Set(['deess', 'reverb']); // stages a mix starts with switched off when it doesn't mention them

/**
 * A chain in the fixed shape: one of each stage, in order. Settings come from the first module of each type in the
 * chain given; anything else (from older versions: gain, gate, chorus…) is dropped, except that a gain in front of
 * the compressor is folded into it (lower threshold, more makeup), which sounds the same.
 */
export function slotChain(chain = [], keepIds = true) {
  chain = Array.isArray(chain) ? chain.filter((m) => m && typeof m === 'object') : [];
  const out = SLOTS.map((type) => {
    const m = chain.find((x) => x.type === type);
    return { id: (keepIds && m?.id) || uid(), type, on: m ? m.on !== false : !OFF_UNLESS_SET.has(type), p: m ? paramsFor(type, m.p) : defaultsFor(type) };
  });
  const ci = chain.findIndex((x) => x.type === 'comp');
  const g = chain.slice(0, ci < 0 ? 0 : ci).filter((x) => x.type === 'gain' && x.on !== false)
    .reduce((t, x) => t + (Number(x.p?.gain) || 0), 0);
  if (g && ci >= 0) {
    const c = out[1].p;
    out[1].p = paramsFor('comp', { ...c, cTh: c.cTh - g, cMk: c.cMk + g });
  }
  return out;
}

// ---------- presets ----------

const fx = (type, p = {}, on = true) => ({ type, on, p });
const fit = (p = {}) => ({ ...defaultsOf(FIT.params), ...p });

/** Ready-made mixes to start from. Clean dialogue (every new mod's first mix) is Navi Studio's chain with its reverb
 * switched off: it starts dry, and switching the reverb on gives Navi Studio's room. */
export const PRESETS = [
  { name: 'Clean dialogue', desc: 'EQ and gentle compression, no reverb.', ...legacyMix({ rvOn: 0 }) },
  { name: 'Close and dry', desc: 'Right in your ear, no room at all.', chain: [fx('eq', { b3G: 2, hsG: 1 }), fx('comp', { cRa: 3 })], fit: fit() },
  {
    name: 'Narrator', desc: 'Warm, close and steady, with a small room.',
    chain: [fx('eq', { lsF: 150, lsG: 2, b1G: -1.5, b3G: 1.5, hsG: 1 }), fx('comp', { cTh: -22, cRa: 3 }),
      fx('reverb', { rvRT: 0.5, rvWet: -22 })],
    fit: fit(),
  },
];

export function newMix(preset = PRESETS[0], name = preset.name) {
  return { id: uid(), name, chain: slotChain(preset.chain, false), fit: cleanParams(FIT.params, preset.fit) };
}

// ---------- state ----------

let S = null;
const listeners = new Set();

function load() {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (j?.v === 2 && Array.isArray(j.mixes) && j.mixes.length) return sanitise(j);
  } catch { /* start again */ }
  const first = newMix();
  const old = localStorage.getItem(OLD_KEY);
  if (old) { // your settings from before Mix 2.0 become your default mix
    try {
      const m = legacyMix(settingsFromJson(JSON.parse(old)), 'My mix');
      return { v: 2, mixes: [newMix(m), first], def: null, who: {}, line: {} };
    } catch { /* ignore */ }
  }
  return { v: 2, mixes: [first], def: first.id, who: {}, line: {} };
}

function sanitise(j) {
  const mixes = j.mixes.map((m) => ({
    id: m.id || uid(), name: String(m.name || 'Mix'),
    chain: slotChain(m.chain),
    fit: cleanParams(FIT.params, m.fit),
  }));
  const ids = new Set(mixes.map((m) => m.id));
  const keep = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => ids.has(v)));
  return {
    v: 2, mixes, def: ids.has(j.def) ? j.def : mixes[0].id, who: keep(j.who), line: keep(j.line),
  };
}

export function state() {
  if (!S) {
    S = load();
    S.def ??= S.mixes[0].id;
    save();
  }
  return S;
}

function save() {
  localStorage.setItem(KEY, JSON.stringify(S));
  for (const f of listeners) f();
}

/** Called after every change (from any tab). */
export function onChange(fn) {
  listeners.add(fn);
}

// ---------- undo ----------

const undoStack = [], redoStack = [];
let lastTweak = { key: '', t: 0 };
/** Change the state; the change can be undone. what = a few words for the message ("Removed Reverb"). */
export function change(what, fn) {
  lastTweak = { key: '', t: 0 };
  undoStack.push({ what, snap: JSON.stringify(state()) });
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  fn(S);
  save();
}
/**
 * A setting being moved (slider, drag). Repeated tweaks of the same thing in quick succession are one undo step.
 * Listeners are not told (the Mix tab updates itself); call settled() when the gesture ends.
 */
export function tweak(key, what, fn) {
  const now = performance.now();
  if (key !== lastTweak.key || now - lastTweak.t > 1500) {
    undoStack.push({ what, snap: JSON.stringify(state()) });
    if (undoStack.length > 100) undoStack.shift();
    redoStack.length = 0;
  }
  lastTweak = { key, t: now };
  fn(S);
  localStorage.setItem(KEY, JSON.stringify(S));
}
export const settled = () => save();
export const canUndo = () => undoStack.length > 0;

export function undo() {
  const u = undoStack.pop();
  if (!u) return null;
  redoStack.push({ what: u.what, snap: JSON.stringify(S) });
  S = sanitise(JSON.parse(u.snap));
  save();
  return u.what;
}
export function redo() {
  const r = redoStack.pop();
  if (!r) return null;
  undoStack.push({ what: r.what, snap: JSON.stringify(S) });
  S = sanitise(JSON.parse(r.snap));
  save();
  return r.what;
}

// ---------- which mix a line uses ----------

export const mixById = (id) => state().mixes.find((m) => m.id === id) ?? null;
export const defaultMix = () => mixById(state().def) ?? state().mixes[0];

/** The mix a line goes through, and why: 'line' (chosen for it), 'who' (its character's) or 'default'. */
export function mixFor(line) {
  const st = state();
  if (st.line[line.id] && mixById(st.line[line.id])) return { mix: mixById(st.line[line.id]), why: 'line' };
  if (st.who[line.who] && mixById(st.who[line.who])) return { mix: mixById(st.who[line.who]), why: 'who' };
  return { mix: defaultMix(), why: 'default' };
}

/** Choose a mix for lines (null = back to their character's). */
export function setLineMix(ids, mixId) {
  change(mixId ? `Mix set for ${ids.length} line${ids.length === 1 ? '' : 's'}` : 'Mix choice cleared', (st) => {
    for (const id of ids) if (mixId) st.line[id] = mixId; else delete st.line[id];
  });
}

/** A mix from a file: an exported Hey! Studio mix, or Navi Studio's mix_settings.json. */
export function mixFromJson(j, fileName = '') {
  if (j?.mix?.chain) return { ...sanitise({ v: 2, mixes: [j.mix] }).mixes[0], id: uid() };
  return newMix(legacyMix(settingsFromJson(j), fileName.replace(/\.json$/i, '') || 'Imported mix'));
}

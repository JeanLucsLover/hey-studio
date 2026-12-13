// Record tab (from Navi Studio's Recorder): pick a line, record it against the original, trim and tidy the take.
// Every new take is kept untouched in the take history; the edited take is your recording of the line, mixed with
// its mix (see the Mix tab) when the mod is built.
import * as library from './library.js';
import { key } from './projects.js';
import * as mic from './mic.js';
import * as edit from './edit.js';
import { forget, originalAudio, originalMono } from './player.js';
import { audioCtx, beep, nowPlaying, outputChoosable, outputId, playSamples, setOutput, stopSamples } from './audio.js';
import { decodeWav, encodeWav } from './wav.js';
import { to48k } from './build.js';
import { characters, KIND } from './catalogue.js';
import * as mixes from './mixes.js';
import { mixSamples } from './mixdown.js';
import { addTakeFor, droppedFiles, wavsIn } from './takes.js';
import { initScenePlayer, openScene } from './scene-player.js';
import { byStory, inScene, sceneList, sceneOf } from './scenes.js';
import { SECTION, sharedUsers, soundOrder, usersLong, usersShort, VOICE_SOUNDS } from './voice-sounds.js';
import { isApp } from './native-fs.js';

const SR = 48000;
const KEEP_TAKES = 30; // lines whose take (and undo history) stays in memory
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const fmtT = (s) => s.toFixed(2) + ' s';

const OPT_KEY = 'hey.rec';
const SIL_FADE = 5; // ms: Silence highlighted fades your voice out into the silence and back in after it
const opts = { onSelect: 'original', cue: false, playback: true, trim: true, zc: true, deviceId: '', channel: 0, count: 0, trimSet: {}, silFade: SIL_FADE };
try { Object.assign(opts, JSON.parse(localStorage.getItem(OPT_KEY) ?? '{}')); } catch { /* defaults */ }
delete opts.adv; // Auto-advance is gone
opts.trimSet = { ...edit.TRIM_DEFAULTS, ...opts.trimSet };
// what plays when you move to a line: 'original', 'yours' or 'none' (was a tick box, "auto")
if (!['original', 'yours', 'mixed', 'none'].includes(opts.onSelect)) opts.onSelect = opts.auto === false ? 'none' : 'original';
delete opts.auto;
const saveOpts = () => localStorage.setItem(OPT_KEY, JSON.stringify(opts));

let app = null; // {catalogue(), changed(), status(text)}
let idx = {}; // library.yours(): id -> info about your recording
const S = { by: 'who', who: '', scene: '', kind: '', filter: 'all', q: '', view: [], sel: -1 }; // by: by character ('who') or by scene
// where you left off: character, kind, filter and line
const VIEW_KEY = key('hey.rec.view'); // which line you were on, in this mod
let lastId = null;
try { ({ by: S.by = 'who', who: S.who = '', scene: S.scene = '', kind: S.kind = '', filter: S.filter = 'all', line: lastId = null } = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}')); } catch { /* fresh */ }
const saveView = () => localStorage.setItem(VIEW_KEY, JSON.stringify({ by: S.by, who: S.who, scene: S.scene, kind: S.kind, filter: S.filter, line: cur()?.id ?? null }));
const takes = new Map(); // id -> {samples, peak, source, hist}
let SEL = { a: null, b: null }; // highlighted part of your take, seconds
let recLine = null;
let counting = null; // the count-in before recording: {line, t0, n, oscs, timer, done}
let active = false;
const busy = () => mic.recording() || !!counting;

const cur = () => S.view[S.sel] ?? null;
const take = (line) => (line ? takes.get(line.id) ?? null : null);
const usable = () => app.catalogue().lines.filter((l) => !l.error && l.samples);

// ---------- set up ----------

export async function initRecord(a) {
  app = a;
  idx = await library.yours();
  $('#rec-onsel').value = opts.onSelect;
  $('#rec-onsel').onchange = () => { opts.onSelect = $('#rec-onsel').value; saveOpts(); $('#rec-onsel').blur(); };
  for (const [id, key] of [['#rec-cue', 'cue'], ['#rec-playback', 'playback'], ['#rec-trim', 'trim'], ['#rec-zc', 'zc']]) {
    $(id).checked = opts[key];
    $(id).onchange = () => { opts[key] = $(id).checked; saveOpts(); };
  }
  $('#rec-count').value = String(opts.count);
  $('#rec-count').onchange = () => {
    opts.count = +$('#rec-count').value;
    saveOpts();
    $('#rec-count').blur(); // so R records straight away
    msg(opts.count ? `Count-in: ${opts.count} beep${opts.count > 1 ? 's' : ''}, one a second, then recording starts.` : 'Count-in off.');
  };
  initTrimSettings();
  initSilenceSettings();
  if (!VOICE_SOUNDS) $('#rec-kind option[value=sound]')?.remove();
  $('#rec-kind').value = S.kind;
  $('#rec-filter').value = S.filter;
  $('#rec-who').onchange = () => { S.who = $('#rec-who').value; applyView(); };
  $('#rec-by').value = S.by;
  $('#rec-by').onchange = () => { S.by = $('#rec-by').value; $('#rec-by').blur(); renderWho(); applyView(); };
  $('#rec-scene').onchange = () => { S.scene = $('#rec-scene').value; $('#rec-scene').blur(); applyView(); };
  $('#rec-kind').onchange = () => { S.kind = $('#rec-kind').value; renderWho(); applyView(); };
  $('#rec-filter').onchange = () => { S.filter = $('#rec-filter').value; applyView(); };
  let t;
  $('#rec-search').oninput = () => { clearTimeout(t); t = setTimeout(() => { S.q = $('#rec-search').value; applyView(); }, 120); };
  $('#mic-on').onclick = () => ensureMic();
  $('#mic-dev').onchange = async () => {
    opts.deviceId = $('#mic-dev').value;
    saveOpts();
    $('#mic-dev').blur();
    if (mic.isOpen()) await ensureMic(true); // otherwise it's used when the microphone is turned on
    else msg(`Microphone: ${$('#mic-dev').selectedOptions[0]?.textContent.replace(/^Mic: /, '')}. It's used when you turn the microphone on or record.`);
  };
  $('#out-dev').onchange = async () => {
    const id = $('#out-dev').value;
    $('#out-dev').blur();
    try {
      await setOutput(id);
      msg(`Playing through ${$('#out-dev').selectedOptions[0]?.textContent.replace(/^Output: /, '')}.`);
    } catch (e) {
      msg('Could not switch the output: ' + (e.message || e));
      renderDevices();
    }
  };
  navigator.mediaDevices?.addEventListener?.('devicechange', () => renderDevices()); // plugged in or out
  renderDevices();
  $('#mic-ch').value = String(opts.channel);
  $('#mic-ch').onchange = () => { opts.channel = +$('#mic-ch').value; saveOpts(); mic.setChannel(opts.channel); };
  mic.onLevel(meterIn);
  $('#b-rec').onclick = toggleRecord;
  $('#b-orig').onclick = () => togglePlay('original');
  $('#b-mine').onclick = () => togglePlay('yours');
  $('#b-mixed').onclick = () => togglePlay('mixed');
  $('#b-scene').onclick = () => { const l = cur(); if (l?.kind === 'cutscene' && !busy()) openScene(l, app.catalogue().lines); };
  initScenePlayer();
  $('#b-auto').onclick = doAutoTrim;
  $('#b-del').onclick = deleteSel;
  $('#b-sil').onclick = silenceSel;
  $('#b-keep').onclick = keepSel;
  $('#b-undo').onclick = undo;
  $('#b-next').onclick = nextUnrecorded;
  $('#b-remove').onclick = removeTake;
  $('#rec-long-cut').onclick = () => setRunLong(false);
  $('#rec-long-run').onclick = () => setRunLong(true);
  $('#rec-takes').onchange = useEarlierTake;
  $('#rec-mix').onchange = () => {
    const l = cur();
    $('#rec-mix').blur();
    if (!l) return;
    mixes.setLineMix([l.id], $('#rec-mix').value || null);
    msg(`${l.label} goes through "${mixes.mixFor(l).mix.name}".`);
  };
  mixes.onChange(() => { if (active) renderDetail(); });
  $('#rec-list').onclick = (e) => {
    const row = e.target.closest('[data-i]');
    if (!row || busy()) return;
    const l = S.view[+row.dataset.i];
    // the line already selected (say, the one the tab opened on): play it again, as "Play … on select" says
    if (l && l === cur()) { if (opts.onSelect !== 'none') playOnSelect(l); return; }
    selectIndex(+row.dataset.i);
  };
  initWave();
  initSplit();
  initDrop();
  // clicking a button should not leave it focused, or Space would press it again instead of playing the original
  $('#tab-record').addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  document.addEventListener('keydown', onKey);
  globalThis.addEventListener('beforeunload', (e) => { if (pending || mic.recording()) e.preventDefault(); });
}

/** Auto-trim's own settings: a panel under the buttons, opened by the ⚙ next to Auto-trim. */
function initTrimSettings() {
  const btn = $('#rec-trim-set'), panel = $('#trim-panel');
  const nums = ['pre', 'post', 'gap', 'tailDb', 'fade'];
  const show = () => {
    $('#ts-ends').value = opts.trimSet.ends;
    for (const k of nums) $('#ts-' + k).value = String(opts.trimSet[k]);
  };
  const open = (on) => {
    panel.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    draw(); // the waveform's height changes
  };
  btn.onclick = () => open(panel.hidden);
  show();
  $('#ts-ends').onchange = () => { opts.trimSet.ends = $('#ts-ends').value; saveOpts(); $('#ts-ends').blur(); };
  for (const k of nums) {
    const inp = $('#ts-' + k);
    inp.onchange = () => {
      const v = Number(inp.value), lo = Number(inp.min), hi = Number(inp.max);
      opts.trimSet[k] = Number.isFinite(v) && inp.value !== '' ? Math.min(hi, Math.max(lo, v)) : edit.TRIM_DEFAULTS[k];
      inp.value = String(opts.trimSet[k]);
      saveOpts();
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') show(); inp.blur(); } };
  }
  $('#ts-reset').onclick = () => {
    opts.trimSet = { ...edit.TRIM_DEFAULTS };
    saveOpts();
    show();
    msg('Auto-trim settings are back to their defaults.');
  };
}

/** Silence highlighted's own setting: how long your voice fades into and out of the silence (the ⚙ next to it). */
function initSilenceSettings() {
  const btn = $('#rec-sil-set'), panel = $('#sil-panel'), inp = $('#ss-fade');
  const show = () => { inp.value = String(opts.silFade); };
  btn.onclick = () => {
    panel.hidden = !panel.hidden;
    btn.setAttribute('aria-expanded', String(!panel.hidden));
    draw(); // the waveform's height changes
  };
  show();
  inp.onchange = () => {
    const v = Number(inp.value);
    opts.silFade = Number.isFinite(v) && inp.value !== '' ? Math.min(200, Math.max(0, Math.round(v))) : SIL_FADE;
    show();
    saveOpts();
  };
  inp.onkeydown = (e) => { if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') show(); inp.blur(); } };
  $('#ss-reset').onclick = () => { opts.silFade = SIL_FADE; show(); saveOpts(); msg(`Silence fades are back to ${SIL_FADE} ms.`); };
}

/** The tab became visible. */
export async function showRecord(lineId) {
  active = true;
  idx = await library.yours();
  renderWho();
  applyView(lineId ?? cur()?.id ?? lastId);
  if (mic.isOpen()) $('#mic-on').hidden = true;
  else if (isApp) autoMic();
  loop();
}

/** The tab was hidden: stop recording (the take is kept) and the microphone. */
export async function hideRecord() {
  active = false;
  if (counting) cancelCount();
  if (mic.recording()) await stopRecording();
  stopSamples();
  mic.close();
  $('#mic-on').hidden = false;
  meterReset();
}

// ---------- the input level meter ----------
// The microphone reports its peak about 90 times a second. The bar is drawn once per screen frame from the loudest
// report since the last one: it jumps up at once, falls back smoothly, and stays red for a moment after a clip.
const METER = { peak: 0, shown: -60, last: 0, clipUntil: 0, raf: 0 };
const FLOOR = -60, FALL = 30; // dB shown at the left end; how fast the bar falls, in dB a second

function meterIn(p) {
  if (p > METER.peak) METER.peak = p;
  if (p >= 0.99) METER.clipUntil = performance.now() + 1500;
  if (!METER.raf) METER.raf = requestAnimationFrame(meterPaint);
}

function meterPaint(now) {
  METER.raf = 0;
  const db = 20 * Math.log10(Math.max(METER.peak, 1e-6));
  METER.peak = 0;
  const dt = METER.last ? Math.min(0.1, (now - METER.last) / 1000) : 0;
  METER.last = now;
  METER.shown = db >= METER.shown ? db : Math.max(db, METER.shown - FALL * dt);
  const pct = Math.min(100, Math.max(0, (METER.shown - FLOOR) / -FLOOR * 100));
  const bar = $('#mic-meter > div');
  bar.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
  bar.classList.toggle('hot', now < METER.clipUntil);
  if (METER.shown > FLOOR || now < METER.clipUntil) METER.raf = requestAnimationFrame(meterPaint); // keep falling
  else METER.last = 0;
}

function meterReset() {
  cancelAnimationFrame(METER.raf);
  Object.assign(METER, { peak: 0, shown: FLOOR, last: 0, clipUntil: 0, raf: 0 });
  const bar = $('#mic-meter > div');
  bar.style.clipPath = 'inset(0 100% 0 0)';
  bar.classList.remove('hot');
}

/** Forget what is held in memory for a line (its recording was replaced or removed elsewhere). */
export function forgetTake(id) {
  takes.delete(id);
}

// ---------- the list ----------

let sceneCache = { cat: null, map: null };
/** Every scene by its code, named (worked out once per catalogue). */
function scenesOf() {
  const cat = app.catalogue();
  if (sceneCache.cat !== cat) sceneCache = { cat, map: new Map(sceneList(cat.lines).map((s) => [s.scene, s])) };
  return sceneCache.map;
}

/** By scene: the scene menu, in story order under its chapters, and which scene is chosen. */
function renderScenes() {
  const scenes = sceneList(usable());
  if (!scenes.some((s) => s.scene === S.scene)) S.scene = scenes.find((s) => s.lines.some((l) => idx[l.id]))?.scene ?? scenes[0]?.scene ?? '';
  const groups = new Map();
  for (const s of scenes) {
    if (!groups.has(s.chapter)) groups.set(s.chapter, []);
    const n = s.lines.filter((l) => idx[l.id]).length;
    groups.get(s.chapter).push(el('option', { value: s.scene, selected: s.scene === S.scene, textContent: `${s.title} (${n ? n + ' / ' : ''}${s.lines.length}) · ${s.who.join(', ')}` }));
  }
  $('#rec-scene').replaceChildren(...[...groups].map(([place, opts]) => el('optgroup', { label: place }, ...opts)));
}

function renderWho() {
  const byScene = S.by === 'scene';
  $('#rec-who').hidden = $('#rec-kind').hidden = byScene;
  $('#rec-scene').hidden = !byScene;
  if (byScene) return renderScenes();
  const lines = usable().filter((l) => !S.kind || l.kind === S.kind);
  const all = characters(lines);
  const chars = all.filter((c) => !c.sound), sChars = all.filter((c) => c.sound).sort((a, b) => soundOrder(a.who, b.who));
  const sel = $('#rec-who');
  if (!S.who || !all.some((c) => c.who === S.who)) {
    // start with the character you have most recordings for, else the first
    const mine = {};
    for (const l of lines) if (idx[l.id]) mine[l.who] = (mine[l.who] ?? 0) + 1;
    S.who = Object.entries(mine).sort((a, b) => b[1] - a[1])[0]?.[0] ?? chars[0]?.who ?? sChars[0]?.who ?? '';
  }
  const opt = (c) => {
    const n = lines.filter((l) => l.who === c.who && idx[l.id]).length;
    return el('option', { value: c.who, textContent: `${c.who} (${n ? n + ' / ' : ''}${c.total})`, selected: c.who === S.who });
  };
  // the voice sounds in a group of their own, under the characters (voice-sounds.js)
  sel.replaceChildren(...chars.map(opt), ...(sChars.length ? [el('optgroup', { label: SECTION }, ...sChars.map(opt))] : []));
}

function applyView(keepId = cur()?.id) {
  const q = S.q.trim().toLowerCase();
  S.view = usable().filter((l) =>
    (S.by === 'scene' ? inScene(l) && l.scene === S.scene : l.who === S.who && (!S.kind || l.kind === S.kind)) &&
    (S.filter === 'all' || (S.filter === 'todo') === !has(l)) &&
    (!q || l.label.toLowerCase().includes(q) || (l.text ?? '').toLowerCase().includes(q))
  ).sort(byStory(app.catalogue().lines)); // story order: the scenes as they come, then call-outs, then sounds
  const list = $('#rec-list');
  S.sel = -1; // before the rows are drawn, or the row at the old place in the old list would be drawn selected
  list.replaceChildren(...S.view.map((l, i) => {
    const r = el('div', { className: 'rrow' });
    r.dataset.i = i;
    paintRow(r, l);
    return r;
  }));
  $('#rec-empty').hidden = S.view.length > 0;
  const i = S.view.findIndex((l) => l.id === keepId);
  selectIndex(i >= 0 ? i : 0, { play: false });
  updateProgress();
}

const has = (l) => takes.has(l.id) || !!idx[l.id];
/** Seconds your take runs past the original (0 if it doesn't, or there is none). */
function overBy(l) {
  if (!l || !has(l)) return 0;
  const t = takes.get(l.id), dur = t ? t.samples.length / SR : idx[l.id]?.seconds ?? 0;
  return Math.max(0, dur - l.seconds);
}
/** Set to run long in the mod (instead of being cut at the original's length). */
const runsLong = (l) => !!l && !cantRunLong(l) && (pendingLong.get(l.id) ?? !!idx[l.id]?.long);
/** Can't be built longer: stereo DSP-ADPCM (8 of Link's sounds), and the voice sounds kept inside an archive. */
const cantRunLong = (l) => !!l.inArchive || (l.codec === 'dsp' && l.channels > 1);
const pendingLong = new Map(); // choices waiting for the take to be saved
const LONG_MIN = 0.05; // shorter overruns go unnoticed

function status(l) {
  if (!has(l)) return { cls: 'b-none', t: 'not recorded' };
  const t = takes.get(l.id), y = idx[l.id] ?? {};
  const dur = t ? t.samples.length / SR : y.seconds, peak = t ? t.peak : y.peak;
  if (peak != null && peak >= 0.995) return { cls: 'b-clip', t: 'clipped', tip: 'Your take hits full scale: record it a little quieter' };
  // Longer is flagged from LONG_MIN: the build cuts at the original's exact length, so there is no leeway.
  // Shorter only from the tolerance: the rest is silence, which is harmless.
  const d = dur - l.seconds, tol = Math.max(0.15, l.seconds * 0.1);
  if (d > LONG_MIN) {
    return runsLong(l)
      ? { cls: 'b-runlong', t: `+${d.toFixed(2)} s · runs long`, tip: 'Longer than the original, and set to run long: the next line can start on top of it' }
      : { cls: 'b-long', t: `+${d.toFixed(2)} s long`, tip: 'Longer than the original: the end is cut when the mod is built (or let it run long, under the waveform)' };
  }
  if (-d <= tol) return { cls: 'b-ok', t: 'length ok' };
  return { cls: 'b-short', t: `${d.toFixed(2)} s short`, tip: 'Shorter than the original: the rest is silence' };
}

function paintRow(r, l) {
  const st = status(l);
  r.classList.toggle('on', l === cur());
  r.classList.toggle('recording', mic.recording() && recLine === l);
  const badge = el('span', { className: 'badge ' + st.cls, textContent: st.t });
  if (st.tip) badge.title = st.tip;
  r.replaceChildren(
    el('span', { className: 'lbl', textContent: rowLabel(l), title: `${l.who} · ${KIND[l.kind].label} · ${l.id}` }),
    el('span', { className: 'words', textContent: l.text || '(no words)', title: l.text ?? '' }),
    el('span', { className: 'num dim', textContent: fmtT(l.seconds) }),
    badge,
  );
  if (!l.text) r.querySelector('.words').classList.add('none');
}

/** A row's top line: in a scene, who says it (by scene) or which scene it is (by character), then its own part. */
function rowLabel(l) {
  const own = l.label.replace(l.scene + '_', '').replace(/^Dm_/, ''); // "Text_007_b", or "Kokiri_0020_Text_007_b" from another script
  if (S.by === 'scene') return `${l.who} · ${own}`;
  const s = sceneOf(app.catalogue().lines, l);
  return s ? `${s} · ${own}` : l.label;
}

function repaint(l) {
  const i = S.view.indexOf(l);
  const r = $('#rec-list').children[i];
  if (r) paintRow(r, l);
  if (l === cur()) { renderDetail(); draw(); }
  updateProgress();
}

function updateProgress() {
  const n = S.view.filter(has).length;
  $('#rec-progress').textContent = S.view.length ? `${n} / ${S.view.length} recorded` : '';
}

async function selectIndex(i, { play = true } = {}) {
  if (!S.view.length) { S.sel = -1; renderDetail(); draw(); return; }
  i = Math.max(0, Math.min(S.view.length - 1, i));
  const prev = cur();
  S.sel = i;
  SEL = { a: null, b: null };
  const rows = $('#rec-list').children;
  if (prev) rows[S.view.indexOf(prev)]?.classList.remove('on');
  rows[i]?.classList.add('on');
  rows[i]?.scrollIntoView({ block: 'nearest' });
  const l = cur();
  if (prev !== l) { stopSamples(); zoom = 1; viewStart = 0; } // each line starts whole
  saveView();
  renderDetail();
  draw();
  try {
    await Promise.all([loadTake(l), originalMono(l)]);
  } catch (e) {
    msg('Could not load ' + l.id + ': ' + (e.message || e));
  }
  if (cur() !== l) return;
  renderDetail();
  draw();
  listEarlierTakes(l);
  if (play && opts.onSelect !== 'none' && prev !== l) playOnSelect(l);
}

// "Play … on select": a line with no recording plays nothing, and a finished recording (not mixed) plays as it is.
function playOnSelect(l) {
  const t = take(l), w = opts.onSelect;
  if (w === 'original') return playWhich('original');
  if (!t) return;
  playWhich(w === 'mixed' && t.source === 'recorded' ? 'mixed' : 'yours');
}

/** One channel from a WAV's channels: a stereo take's channels are mixed together, not just the left one kept. */
function toMono(chans) {
  if (chans.length === 1) return chans[0];
  const s = new Float32Array(chans[0].length);
  for (const c of chans) for (let i = 0; i < s.length; i++) s[i] += c[i] / chans.length;
  return s;
}

async function loadTake(l) {
  if (takes.has(l.id) || !idx[l.id]) return;
  const s = toMono(await to48k(decodeWav(await library.readTake(l.id))));
  if (!takes.has(l.id)) setTake(l, s, idx[l.id].source ?? 'imported', []);
}

function setTake(l, samples, source, hist) {
  takes.delete(l.id);
  takes.set(l.id, { samples, peak: edit.peak(samples), source, hist: hist.slice(-20) });
  // keep memory in check: drop the oldest lines' takes (they are saved; only their undo history goes)
  for (const id of takes.keys()) {
    if (takes.size <= KEEP_TAKES) break;
    if (id !== cur()?.id && !queued.has(id)) takes.delete(id);
  }
}

// ---------- detail ----------

function renderDetail() {
  const l = cur();
  const t = take(l);
  $('#rec-label').textContent = l ? `${l.label} · ${l.who} · ${KIND[l.kind].label}` : 'No line selected';
  $('#rec-words').textContent = l ? l.text || '(no words: a sound, not speech)' : '';
  $('#rec-words').classList.toggle('none', !!l && !l.text);
  // a shared voice: who else this changes (voice-sounds.js)
  const users = l?.kind === 'sound' ? sharedUsers(l.who, app.catalogue()?.voiceUsers?.[l.scene]) : null;
  const shared = !!users;
  $('#rec-users').hidden = !shared;
  if (shared) {
    $('#rec-users').textContent = `The voice of ${usersShort(users, 3)}${users.length > 1 ? ': this sound changes for all of them' : ''}`;
    $('#rec-users').title = `${l.who} is the voice of:
${usersLong(users)}`;
  }
  // the line's scene, with Play scene (cutscenes)
  const sc = l?.kind === 'cutscene' ? scenesOf().get(l.scene) : null;
  $('#rec-scene-info').hidden = !sc;
  if (sc) $('#rec-scene-name').textContent = `Scene: ${sc.title} · ${sc.lines.length} line${sc.lines.length === 1 ? '' : 's'} · ${sc.who.join(', ')}`;
  let stats = '';
  if (l) {
    stats = `Original ${fmtT(l.seconds)}`;
    if (t) {
      stats += ` · Yours ${fmtT(t.samples.length / SR)} · peak ${(20 * Math.log10(Math.max(t.peak, 1e-6))).toFixed(1)} dBFS`;
      stats += t.source === 'recorded' ? ' · mixed when you build' : ' · added as finished: used as it is';
    }
  }
  $('#rec-stats').textContent = stats;
  paintRunLong(l);
  paintMixMenu(l, t);
  paintBtns();
}

/** The Cut / Let it run long switch: always there for a line, greyed out until your take runs past the original. */
function paintRunLong(l) {
  const box = $('#rec-long');
  box.hidden = !l;
  if (!l) return;
  const live = mic.recording() && recLine === l, over = live ? 0 : overBy(l), needed = over > LONG_MIN;
  const on = runsLong(l);
  box.classList.toggle('idle', !needed);
  box.classList.toggle('on', needed && on);
  const fixed = cantRunLong(l);
  $('#rec-long-cut').disabled = !needed;
  $('#rec-long-run').disabled = !needed || fixed;
  $('#rec-long-run').title = !fixed ? ''
    : l.inArchive ? "This sound lives inside the game's sound archive, which has room only for its own length: it is cut there"
    : "This sound can't run long in the mod (it is stereo DSP-ADPCM): it is cut at the original's length";
  $('#rec-long-cut').setAttribute('aria-pressed', String(!on));
  $('#rec-long-run').setAttribute('aria-pressed', String(on));
  $('#rec-long-text').textContent = needed ? `Yours runs ${over.toFixed(2)} s past the original.`
    : live ? 'Recording…'
    : has(l) ? 'Yours fits within the original.'
    : fixed ? `This one can be at most ${fmtT(l.seconds)} long, the original's length.`
    : 'For when your take runs past the original.';
  // the sounds with a fixed length say why, without hovering
  const why = !fixed ? '' : l.inArchive ? "This sound lives inside the game's sound archive, which only has room for its own length, so it can't run long."
    : "This sound is stereo DSP-ADPCM, which can't be built longer, so it can't run long.";
  $('#rec-long-hint').textContent = !needed ? why || String.fromCharCode(160) // keeps its line, so nothing below moves
    : on ? 'The whole take plays; the next line does not wait for it, so they can overlap.'
    : 'The last ' + over.toFixed(2) + ' s (greyed out) is cut, with a short fade.' + (why ? ' ' + why : '');
}

function setRunLong(on) {
  const l = cur();
  if (!l || !has(l) || runsLong(l) === on) return;
  pendingLong.set(l.id, on);
  repaint(l);
  saving = saving.then(async () => {
    try {
      await library.setRunLong(l.id, on);
    } catch (e) {
      msg(`Could not save that choice for ${l.label}: ${e.message || e}`);
    } finally {
      if (pendingLong.get(l.id) === on) pendingLong.delete(l.id);
      app.changed();
      repaint(l);
    }
  });
}

function paintMixMenu(l, t) {
  const sel = $('#rec-mix');
  sel.hidden = !l || (!!t && t.source !== 'recorded');
  if (sel.hidden) return;
  const st = mixes.state(), own = st.line[l.id] ?? '';
  const whose = mixes.mixById(st.who[l.who]);
  const base = whose ?? mixes.defaultMix();
  sel.replaceChildren(
    el('option', { value: '', textContent: `Mix: ${base.name} (${whose ? l.who + "'s" : 'default'})` }),
    el('optgroup', { label: 'Just for this line' }, ...st.mixes.map((m) => el('option', { value: m.id, textContent: 'Mix: ' + m.name }))),
  );
  sel.value = own;
  sel.classList.toggle('own', !!own);
}

function paintBtns() {
  const l = cur(), t = take(l), rec = busy();
  paintRunLong(l); // greys out while recording
  const p = nowPlaying(), playing = (w) => p?.tag?.id === l?.id && p?.tag?.source === w;
  $('#b-rec').firstChild.textContent = counting ? '■ Cancel ' : rec ? '■ Stop ' : '● Record ';
  $('#b-rec').classList.toggle('on', rec);
  $('#b-rec').disabled = !l;
  $('#b-orig').firstChild.textContent = playing('original') ? '■ Original ' : '▶ Original ';
  $('#b-mine').firstChild.textContent = playing('yours') ? '■ Mine ' : '▶ Mine ';
  $('#b-mixed').firstChild.textContent = playing('mixed') ? '■ Mixed ' : '▶ Mixed ';
  $('#b-scene').disabled = rec;
  $('#b-orig').disabled = !l || rec;
  for (const b of ['#b-mine', '#b-auto', '#b-undo', '#b-remove']) $(b).disabled = !t || rec;
  $('#b-mixed').disabled = !t || rec || t.source !== 'recorded';
  $('#b-mixed').title = t && t.source !== 'recorded'
    ? 'This recording was added as finished, so it is not mixed'
    : 'Your take through its mix (the Mix menu), as it will sound in the game';
  $('#b-undo').disabled = !t?.hist.length || rec;
  const hasSel = !!t && SEL.a != null && SEL.b - SEL.a > 0.005;
  $('#b-del').disabled = $('#b-sil').disabled = $('#b-keep').disabled = !hasSel || rec;
  $('#b-next').disabled = rec;
  $('#rec-takes').disabled = rec;
  $('#rec-mix').disabled = rec;
}

const msg = (t) => ($('#rec-msg').textContent = t);
let pending = 0;
/** Why the app shouldn't close right now (for "Update now"), or null. */
export const busyReason = () =>
  (mic.recording() ? 'Stop recording first.' : pending ? 'Wait a moment: your take is still saving.' : null);
const queued = new Set();
let saving = Promise.resolve();
const failed = new Map(); // line id -> why its latest take couldn't be saved (until a save of it works)
function paintSave() {
  const s = $('#rec-save');
  if (pending) { s.textContent = 'Saving…'; s.className = 'warn'; s.title = ''; return; }
  if (failed.size) {
    s.textContent = `⚠ ${failed.size} take${failed.size === 1 ? '' : 's'} not saved`;
    s.className = 'bad';
    s.title = [...failed.values(), 'Record the line again, or restart Hey! Studio if this keeps happening.'].join('\n');
    return;
  }
  s.textContent = 'All saved';
  s.className = 'ok';
  s.title = '';
}

// ---------- playing ----------

const mixCache = { id: null, samples: null, key: '', y: null };
async function mixedOf(l) {
  const t = take(l), mix = mixes.mixFor(l).mix, long = runsLong(l), key = JSON.stringify([mix.chain, mix.fit, long]);
  if (mixCache.id === l.id && mixCache.samples === t.samples && mixCache.key === key) return mixCache.y;
  msg('Mixing…');
  const r = await mixSamples(l, t.samples, mix, { keepLength: long });
  Object.assign(mixCache, { id: l.id, samples: t.samples, key, y: r.y });
  msg(`Mixed through "${mix.name}": ${r.lufs.toFixed(1)} LUFS (target ${r.target.toFixed(1)}), peak ${r.peak.toFixed(1)} dBFS`);
  return r.y;
}

async function playWhich(which, from = 0) {
  const l = cur();
  if (!l) return;
  audioCtx();
  let ch, sr = SR;
  try {
    if (which === 'original') {
      const a = await originalAudio(l);
      ch = a.channels;
      sr = a.sampleRate;
    } else if (which === 'yours') {
      if (!take(l)) return;
      ch = [take(l).samples];
    } else ch = [await mixedOf(l)];
  } catch (e) {
    msg('Could not play: ' + (e.message || e));
    return;
  }
  if (cur() !== l) return;
  playSamples(ch, sr, { from, tag: { id: l.id, source: which }, onEnd: paintBtns });
  paintBtns();
}

function togglePlay(which) {
  const p = nowPlaying(), l = cur();
  if (l && p?.tag?.id === l.id && p.tag.source === which) { stopSamples(); paintBtns(); return; }
  playWhich(which);
}

// ---------- microphone and recording ----------

/** The microphone and output lists. Until the microphone has been allowed once, devices have no names. */
async function renderDevices() {
  let all = [];
  try {
    all = await navigator.mediaDevices.enumerateDevices();
  } catch { /* no device access at all */ }
  const named = all.some((d) => d.label);
  const list = (kind) => all.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  const ins = list('audioinput'), outs = list('audiooutput');
  const micNow = mic.isOpen() ? mic.deviceId() : opts.deviceId;
  $('#mic-dev').replaceChildren(
    el('option', { value: '', textContent: 'Mic: default', selected: !micNow }),
    ...(named ? ins.map((d, i) => el('option', { value: d.deviceId, textContent: 'Mic: ' + (d.label || `microphone ${i + 1}`), selected: d.deviceId === micNow })) : []));
  if (!named) $('#mic-dev').title = 'The microphone you record with. Turn the microphone on once to see your devices by name';
  if (!named && micNow) $('#mic-dev').append(el('option', { value: micNow, textContent: 'Mic: the one you chose', selected: true }));
  $('#out-dev').hidden = !outputChoosable();
  $('#out-dev').replaceChildren(
    el('option', { value: '', textContent: 'Output: default', selected: !outputId() }),
    ...(named ? outs.map((d, i) => el('option', { value: d.deviceId, textContent: 'Output: ' + (d.label || `output ${i + 1}`), selected: d.deviceId === outputId() })) : []));
  if (!named && outputId()) $('#out-dev').append(el('option', { value: outputId(), textContent: 'Output: the one you chose', selected: true }));
}

/** The desktop app needs no permission, so the microphone (and its level meter) comes on with the Record tab. */
async function autoMic() {
  $('#mic-on').hidden = true;
  const ok = await ensureMic();
  if (!active) { mic.close(); return; } // the tab was left while it opened
  if (!ok) $('#mic-on').hidden = false; // the message says why; the button tries again
}

let micOpening = null; // one open at a time, or two streams would be opened and one left running

async function ensureMic(reopen = false) {
  if (micOpening) {
    const ok = await micOpening;
    if (!reopen) return ok;
  }
  micOpening = openMic(reopen);
  try { return await micOpening; } finally { micOpening = null; }
}

async function openMic(reopen) {
  try {
    if (reopen) mic.close();
    await mic.open({ deviceId: opts.deviceId, channel: opts.channel });
    $('#mic-on').hidden = true;
    await renderDevices(); // now they have names
    return true;
  } catch (e) {
    msg(e.name === 'NotAllowedError'
      ? 'Hey! Studio is not allowed to use the microphone. Allow it (in the browser: the icon at the right of the address bar; ' +
        'in Windows: Settings > Privacy & security > Microphone), then try again.'
      : e.name === 'NotFoundError' ? 'No microphone found. Plug one in, then try again.'
      : 'Microphone error: ' + (e.message || e));
    return false;
  }
}

async function toggleRecord() {
  if (counting) cancelCount();
  else if (mic.recording()) await stopRecording();
  else await startRecording();
}

/** Beep opts.count times, a second apart; resolves true when it's time to record, false if cancelled. */
function countIn(l) {
  const c = audioCtx(), n = opts.count, t0 = c.currentTime + 0.05;
  return new Promise((done) => {
    counting = { line: l, t0, n, done, oscs: Array.from({ length: n }, (_, i) => beep(t0 + i)) };
    counting.timer = setTimeout(() => { counting = null; done(true); }, n * 1000 + 50);
    msg(`Recording in ${n}… (R or Esc cancels)`);
    paintBtns();
  });
}

function cancelCount() {
  if (!counting) return;
  const k = counting;
  counting = null;
  clearTimeout(k.timer);
  for (const o of k.oscs) try { o.stop(); } catch { /* already stopped */ }
  k.done(false);
  msg('Count-in cancelled.');
  paintBtns();
  drawOver();
}

async function startRecording() {
  const l = cur();
  if (!l || busy()) return;
  stopSamples();
  if (!(await ensureMic())) return;
  if (cur() !== l || busy()) return;
  if (opts.count > 0 && !(await countIn(l))) return;
  if (cur() !== l || !active) return;
  recLine = l;
  SEL = { a: null, b: null };
  mic.start();
  msg('Recording… press R or Stop to finish.');
  if (opts.cue) playWhich('original');
  paintBtns();
  repaint(l);
}

async function stopRecording() {
  if (!mic.recording()) return;
  const l = recLine;
  const raw = await mic.stop();
  recLine = null;
  stopSamples();
  paintBtns();
  if (raw.length < SR * 0.05) {
    msg('Nothing recorded.');
    repaint(l);
    return;
  }
  const prev = takes.get(l.id);
  const trimmed = opts.trim ? edit.autoTrim(raw, SR, opts.trimSet) : raw;
  const hist = prev ? [...prev.hist, prev.samples] : [];
  if (trimmed !== raw) hist.push(raw); // Undo brings back the untrimmed take
  setTake(l, trimmed, 'recorded', hist);
  queueRaw(l, raw);
  queueSave(l);
  const pk = edit.peak(raw);
  msg(pk < 0.001 ? 'That take is silent: check the microphone and the input (Input 1 / Input 2) at the top.'
    : `Recorded ${fmtT(raw.length / SR)}` + (trimmed !== raw ? `, trimmed to ${fmtT(trimmed.length / SR)}` : '') + '.' +
      (pk >= 0.995 ? ' It clipped: turn the input down a little and record it again.' : ''));
  repaint(l);
  if (opts.playback && cur() === l) playWhich('yours');
}

// ---------- editing ----------

function change(l, samples, note) {
  const t = take(l);
  stopSamples();
  setTake(l, samples, t.source, [...t.hist, t.samples]);
  queueSave(l);
  if (note) msg(note);
  repaint(l);
}

function doAutoTrim() {
  const l = cur(), t = take(l);
  if (!t || mic.recording()) return;
  const s = edit.autoTrim(t.samples, SR, opts.trimSet);
  if (s === t.samples) { msg('Auto-trim found nothing to cut. Drag on your take to highlight a part, then press Delete.'); return; }
  SEL = { a: null, b: null };
  change(l, s, `Trimmed to ${fmtT(s.length / SR)}.`);
}

/**
 * The highlighted part in samples, its edges moved to the nearest zero crossings when that option is on (the end to
 * one going the same way as the start, so a cut joins smoothly). snapped: both edges found one (no fades needed).
 */
function selSamples(t) {
  let a = Math.max(0, Math.round(SEL.a * SR)), b = Math.min(t.samples.length, Math.round(SEL.b * SR)), snapped = false;
  if (opts.zc && b - a >= 8) {
    const x = t.samples, za = a > 0 ? edit.zeroCross(x, a, SR) : 0, a2 = za < 0 ? a : za;
    const zb = b < x.length ? edit.zeroCross(x, b, SR, za > 0 ? edit.crossDir(x, za) : 0) : x.length, b2 = zb < 0 ? b : zb;
    if (b2 - a2 >= 8) { [a, b] = [a2, b2]; snapped = za >= 0 && zb >= 0; }
  }
  return b - a >= 8 ? [a, b, snapped] : null;
}

function deleteSel() {
  const l = cur(), t = take(l);
  if (!t || SEL.a == null || mic.recording()) return;
  const r = selSamples(t);
  if (!r) return;
  SEL = { a: null, b: null };
  change(l, edit.cut(t.samples, r[0], r[1], SR, r[2] ? 0 : 4), `Deleted ${fmtT((r[1] - r[0]) / SR)}.`);
}

function silenceSel() {
  const l = cur(), t = take(l);
  if (!t || SEL.a == null || mic.recording()) return;
  const r = selSamples(t);
  if (!r) return;
  SEL = { a: r[0] / SR, b: r[1] / SR }; // the length stays, so the highlight still marks what went quiet
  change(l, edit.silence(t.samples, r[0], r[1], SR, opts.silFade), `Silenced ${fmtT((r[1] - r[0]) / SR)}; the take is still ${fmtT(t.samples.length / SR)}.`);
}

function keepSel() {
  const l = cur(), t = take(l);
  if (!t || SEL.a == null || mic.recording()) return;
  const r = selSamples(t);
  if (!r || r[1] - r[0] < 480) return;
  SEL = { a: null, b: null };
  change(l, edit.keep(t.samples, r[0], r[1], SR, r[2] ? 0 : 3), `Kept ${fmtT((r[1] - r[0]) / SR)}.`);
}

function moveSel(delta) {
  const l = cur(), t = take(l);
  if (!t || SEL.a == null) return;
  let a = Math.round(SEL.a * SR);
  const b = Math.round(SEL.b * SR);
  const z = opts.zc && a > 0 ? edit.zeroCross(t.samples, a, SR) : -1;
  if (z >= 0) a = z; // the gap opens (or the cut is made) where the wave crosses the middle
  let d = Math.round(delta * SR);
  if (d < 0) d = -Math.min(-d, a);
  if (Math.abs(d) < 8) return;
  const out = edit.shift(t.samples, a, d, SR);
  SEL = { a: (a + d) / SR, b: (b + d) / SR };
  change(l, out, (d >= 0 ? 'Added ' : 'Removed ') + fmtT(Math.abs(d) / SR) + ' before the highlighted part.');
}

function undo() {
  const l = cur(), t = take(l);
  if (!t?.hist.length || mic.recording()) return;
  stopSamples();
  const hist = t.hist.slice();
  const s = hist.pop();
  setTake(l, s, t.source, hist);
  SEL = { a: null, b: null };
  queueSave(l);
  msg('Undone.');
  repaint(l);
}

function nextUnrecorded() {
  const n = S.view.length;
  for (let k = 1; k <= n; k++) {
    const i = (S.sel + k) % n;
    if (!has(S.view[i])) { selectIndex(i); return; }
  }
  msg(n ? 'Every line in this list has a recording.' : '');
}

async function removeTake() {
  const l = cur();
  if (!l || !has(l) || mic.recording()) return;
  if (!confirm(`Remove your recording of ${l.label}?

A copy is kept in this line's earlier takes, so you can bring it back from there.`)) return;
  stopSamples();
  await saving;
  takes.delete(l.id);
  await library.removeTake(l.id);
  forget(l);
  app.changed();
  msg('Removed your recording of ' + l.label + '. It is in Earlier takes if you want it back.');
  repaint(l);
  listEarlierTakes(l);
}

// ---------- saving ----------

const tagsFor = (l) => ({ title: l.label, artist: l.who, genre: KIND[l.kind].label, comment: l.text ?? '' });

function queueSave(l) {
  if (queued.has(l.id)) return;
  queued.add(l.id);
  pending++;
  paintSave();
  saving = saving.then(async () => {
    queued.delete(l.id);
    const t = takes.get(l.id);
    try {
      if (!t) return;
      // editing works in mono: a stereo recording (one you added) is kept among the earlier takes before it's replaced
      const was = (await library.yours())[l.id];
      if (was?.channels > 1 && !was.inTakes) {
        try {
          await library.saveRawTake(l.id, await library.readTake(l.id));
        } catch (e) {
          if (e?.name !== 'NotFoundError') throw e; // nothing left to keep
        }
      }
      await library.saveTake(l.id, encodeWav([t.samples], SR, tagsFor(l), 24), {
        source: t.source, file: 'recorded in Hey! Studio', seconds: Math.round((t.samples.length / SR) * 100) / 100,
        sampleRate: SR, channels: 1, peak: Math.round(t.peak * 1000) / 1000,
      });
      forget(l);
      failed.delete(l.id);
    } catch (e) {
      failed.set(l.id, `${l.label}: ${e.message || e}`);
      msg(`Could not save ${l.label}: ${e.message || e}`);
    } finally {
      pending--;
      paintSave();
      app.changed();
    }
  });
}

function queueRaw(l, raw) {
  pending++;
  paintSave();
  saving = saving.then(async () => {
    try {
      await library.saveRawTake(l.id, encodeWav([raw], SR, tagsFor(l), 24));
      failed.delete(l.id + ' raw');
    } catch (e) {
      failed.set(l.id + ' raw', `${l.label} (the untouched take): ${e.message || e}`);
      msg(`Could not keep the take: ${e.message || e}`);
    } finally {
      pending--;
      paintSave();
      if (cur() === l) listEarlierTakes(l);
    }
  });
}

// ---------- a file dropped onto a line ----------
// One WAV dropped on the waveform (the open line) or on a line in the list becomes that line's recording, whatever
// the file is called: Hey! Studio keeps it under the line's own name. The recording it replaces stays in Earlier takes.

function initDrop() {
  const tab = $('#tab-record'), wave = $('#rec-wave');
  const hint = el('div', { className: 'drophint', hidden: true });
  wave.append(hint);
  let depth = 0, over = null;
  const files = (e) => e.dataTransfer?.types.includes('Files');
  const lineAt = (e) => {
    const row = e.target.closest?.('#rec-list .rrow');
    if (row) return { el: row, line: S.view[+row.dataset.i] };
    if (e.target.closest?.('#rec-wave') && cur()) return { el: wave, line: cur() };
    return null;
  };
  const mark = (t) => {
    const n = t?.el ?? null;
    if (n === over) return;
    over?.classList.remove('droptarget');
    over = n;
    over?.classList.add('droptarget');
    if (t?.line && t.line !== cur()) hint.textContent = `Drop to use it for ${t.line.label}`;
    else if (t?.line) hint.textContent = `Drop to use it for ${t.line.label}. Its file name doesn't matter`;
  };
  const end = () => { depth = 0; mark(null); hint.hidden = true; };
  tab.addEventListener('dragenter', (e) => {
    if (!files(e)) return;
    depth++;
    hint.hidden = !cur();
    hint.textContent = e.dataTransfer.items.length > 1
      ? 'One file at a time here. To add several, drop them on the Lines tab, where they are matched to lines by name'
      : busy() ? 'Stop recording first'
      : `Drop a WAV here to use it for ${cur()?.label}, or onto a line in the list. Its file name doesn't matter`;
  });
  tab.addEventListener('dragleave', () => { if (--depth <= 0) end(); });
  tab.addEventListener('dragover', (e) => {
    if (!files(e)) return;
    e.preventDefault(); // never let the browser open the file instead
    const t = e.dataTransfer.items.length === 1 && !busy() ? lineAt(e) : null;
    e.dataTransfer.dropEffect = t ? 'copy' : 'none';
    mark(t);
  });
  tab.addEventListener('drop', async (e) => {
    if (!files(e)) return;
    e.preventDefault();
    const t = e.dataTransfer.items.length === 1 && !busy() ? lineAt(e) : null;
    end();
    if (!t?.line) return;
    const all = await droppedFiles(e.dataTransfer), wavs = wavsIn(all);
    if (all.length !== 1 || wavs.length !== 1) {
      msg(wavs.length ? 'Drop one WAV file at a time onto a line.' : 'Only WAV files can be added as recordings.');
      return;
    }
    await dropOnto(t.line, wavs[0]);
  });
}

async function dropOnto(l, file) {
  const source = await app.askKind(1, { file: file.name, label: l.label });
  if (!source || busy()) return;
  stopSamples();
  await saving;
  let r;
  try {
    r = await addTakeFor(l, file, source);
  } catch (e) {
    msg(`Could not read ${file.name}: ${e.message || e}`);
    return;
  }
  takes.delete(l.id);
  forget(l);
  idx = await library.yours();
  await app.changed();
  renderWho();
  const i = S.view.indexOf(l);
  if (l !== cur() && i >= 0) await selectIndex(i, { play: false });
  else {
    SEL = { a: null, b: null };
    try {
      await loadTake(l);
    } catch (e) {
      msg(`Could not load ${l.label}: ${e.message || e}`);
    }
    repaint(l);
    listEarlierTakes(l);
  }
  if (i < 0) repaint(l);
  msg(`Added "${file.name}" as ${l.label} (${fmtT(r.seconds)}, ${source === 'recorded' ? 'a raw take, mixed with its mix' : 'finished, used as it is'}).` +
    (r.replaced ? ' The recording it replaces is in Earlier takes.' : '') +
    (r.over > LONG_MIN ? ` It runs ${r.over.toFixed(2)} s past the original: choose below whether the mod cuts it or lets it run long.` : ''));
}

// ---------- earlier takes ----------

function takeTime(name) {
  const m = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(name);
  return m ? new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])).toLocaleString() : name;
}

async function listEarlierTakes(l) {
  const names = await library.rawTakes(l.id);
  if (cur() !== l) return;
  const sel = $('#rec-takes');
  sel.replaceChildren(
    el('option', { value: '', textContent: names.length ? `Earlier takes (${names.length})…` : 'No earlier takes' }),
    ...names.map((n, i) => el('option', { value: n, textContent: `${i === 0 ? 'Latest' : 'Take'} · ${takeTime(n)}` })),
  );
  sel.disabled = !names.length || mic.recording();
}

async function useEarlierTake() {
  const l = cur(), name = $('#rec-takes').value;
  $('#rec-takes').value = '';
  if (!l || !name) return;
  try {
    const chans = await to48k(decodeWav(await library.readRawTake(l.id, name)));
    const t = take(l);
    stopSamples();
    setTake(l, toMono(chans), 'recorded', t ? [...t.hist, t.samples] : []);
    SEL = { a: null, b: null };
    queueSave(l);
    msg(`Using the take from ${takeTime(name)} (untrimmed). Ctrl+Z goes back.`);
    repaint(l);
  } catch (e) {
    msg('Could not open that take: ' + (e.message || e));
  }
}

// ---------- waveform ----------

let cBig, cOver, drag = null, moveD = 0;

function axisDur() {
  const l = cur();
  if (!l) return 1;
  const t = take(l), live = mic.recording() && recLine === l ? mic.recordedSeconds() : 0;
  return Math.max(l.seconds, t ? t.samples.length / SR : 0, live, 0.3) * 1.04;
}

// zoom: the timeline shows `D` seconds from `s` (all of it, T, at 1x)
const ZOOM_MAX = 40;
let zoom = 1, viewStart = 0;
function view() {
  const T = axisDur(), D = T / zoom;
  viewStart = Math.max(0, Math.min(T - D, viewStart));
  return { T, D, s: viewStart };
}
/** Zoom to z, keeping time `at` (default: the middle of the view) where it is on screen. */
function setZoom(z, at) {
  const { T, D, s } = view();
  z = Math.min(ZOOM_MAX, Math.max(1, z));
  const pin = at ?? s + D / 2, frac = (pin - s) / D;
  zoom = z;
  viewStart = pin - frac * (T / z);
  draw();
}
function scrollTo(t) {
  viewStart = t;
  draw();
}
/** Keep time t in view (a playhead or the recording's end), paging along when it leaves. */
function follow(t) {
  if (zoom <= 1) return false;
  const { D, s } = view();
  if (t >= s && t <= s + D * 0.98) return false;
  viewStart = t - D * 0.05;
  return true;
}
function paintZoom() {
  const { T, D, s } = view();
  const zr = $('#rec-zoom'), sc = $('#rec-scroll');
  if (!zr) return;
  if (document.activeElement !== zr) zr.value = String(Math.round((Math.log(zoom) / Math.log(ZOOM_MAX)) * 100));
  $('#rec-zoom-val').textContent = (zoom < 9.95 ? zoom.toFixed(1) : Math.round(zoom)) + '×';
  sc.classList.toggle('off', zoom <= 1.001);
  const th = sc.firstElementChild;
  th.style.left = (s / T) * 100 + '%';
  th.style.width = (D / T) * 100 + '%';
  sc.setAttribute('aria-valuenow', String(T - D > 1e-6 ? Math.round((s / (T - D)) * 100) : 0));
}

function sizeC(c) {
  const dpr = globalThis.devicePixelRatio || 1, r = c.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  return dpr;
}

function drawLane(g, f32, sr, y0, W, h, s, D, color) {
  if (!f32?.length) return;
  const mid = y0 + h / 2, amp = h * 0.46, spx = (D * sr) / W, o = s * sr;
  g.fillStyle = color;
  for (let x = 0; x < W; x++) {
    const a = Math.floor(o + x * spx), b = Math.min(f32.length, Math.floor(o + (x + 1) * spx));
    if (a >= f32.length) break;
    let mn = 1, mx = -1;
    for (let j = a; j < Math.max(b, a + 1); j++) { const v = f32[j]; if (v < mn) mn = v; if (v > mx) mx = v; }
    g.fillRect(x, mid - mx * amp, 1, Math.max(1, (mx - mn) * amp));
  }
}

let origCache = { id: null, x: null };
function draw() {
  if (!cBig) return;
  const dpr = sizeC(cBig), g = cBig.getContext('2d'), W = cBig.width, H = cBig.height;
  g.clearRect(0, 0, W, H);
  sizeC(cOver);
  const l = cur();
  if (!l) { drawOver(); return; }
  const { D, s } = view(), RUL = Math.round(18 * dpr), laneH = (H - RUL) / 2;
  const X = (t) => Math.round(((t - s) / D) * (W - 1)) + 0.5;
  paintZoom();
  g.font = Math.round(10 * dpr) + 'px Segoe UI, sans-serif';
  g.textBaseline = 'top';
  g.fillStyle = '#8b93a1';
  g.strokeStyle = '#2b3039';
  const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20].find((x) => D / x <= 12) ?? 30;
  for (let k = Math.ceil(s / step - 1e-9); k * step <= s + D; k++) {
    const t = k * step, x = X(t);
    g.beginPath(); g.moveTo(x, RUL - 4 * dpr); g.lineTo(x, H); g.stroke();
    g.fillText(t.toFixed(step < 0.1 ? 2 : step < 1 ? (step === 0.25 ? 2 : 1) : 0) + 's', x + 3 * dpr, 3 * dpr);
  }
  g.fillStyle = 'rgba(255,255,255,0.035)';
  g.fillRect(0, RUL + laneH, W, laneH);
  if (origCache.id !== l.id) {
    origCache = { id: l.id, x: null };
    originalMono(l).then((x) => { if (origCache.id === l.id) { origCache.x = x; draw(); } }).catch(() => {});
  }
  drawLane(g, origCache.x, SR, RUL, W, laneH, s, D, '#4cc2ff');
  const t = take(l);
  if (mic.recording() && recLine === l) drawLane(g, mic.samples(), SR, RUL + laneH, W, laneH, s, D, '#ff6b6b');
  else if (t) drawLane(g, t.samples, SR, RUL + laneH, W, laneH, s, D, '#ffb454');
  const xo = X(l.seconds);
  if (t && !(mic.recording() && recLine === l) && overBy(l) > LONG_MIN && !runsLong(l) && xo < W) {
    const x0 = Math.max(0, xo);
    g.fillStyle = 'rgba(15,17,20,0.62)'; // the part that is cut when the mod is built
    g.fillRect(x0, RUL + laneH, W - x0, laneH);
    g.fillStyle = '#8b93a1';
    g.fillText('cut in the mod', x0 + 6 * dpr, RUL + laneH + 4 * dpr);
  }
  g.setLineDash([6 * dpr, 4 * dpr]);
  g.strokeStyle = 'rgba(76,194,255,0.7)';
  g.beginPath(); g.moveTo(xo, RUL); g.lineTo(xo, H); g.stroke();
  g.setLineDash([]);
  g.font = Math.round(11 * dpr) + 'px Segoe UI, sans-serif';
  g.fillStyle = '#4cc2ff';
  g.fillText('ORIGINAL ' + fmtT(l.seconds), 6 * dpr, RUL + 4 * dpr);
  g.fillStyle = mic.recording() && recLine === l ? '#ff6b6b' : '#ffb454';
  g.fillText(mic.recording() && recLine === l ? 'RECORDING ' + fmtT(mic.recordedSeconds())
    : 'YOURS' + (t ? ' ' + fmtT(t.samples.length / SR) : ' (not recorded: press R)'), 6 * dpr, RUL + laneH + 4 * dpr);
  drawOver();
}

function drawOver() {
  const dpr = sizeC(cOver), g = cOver.getContext('2d'), W = cOver.width, H = cOver.height;
  g.clearRect(0, 0, W, H);
  const l = cur();
  if (!l) return;
  const { D, s } = view(), RUL = Math.round(18 * dpr), laneH = (H - RUL) / 2;
  const X = (t) => ((t - s) / D) * W;
  g.font = Math.round(11 * dpr) + 'px Segoe UI, sans-serif';
  g.textBaseline = 'top';
  if (SEL.a != null && take(l)) {
    const x1 = X(SEL.a), x2 = X(SEL.b);
    g.fillStyle = 'rgba(255,180,84,0.22)';
    g.fillRect(x1, RUL + laneH, x2 - x1, laneH);
    g.strokeStyle = '#ffb454';
    g.lineWidth = Math.max(1, dpr);
    g.beginPath(); g.moveTo(x1 + 0.5, RUL + laneH); g.lineTo(x1 + 0.5, H); g.moveTo(x2 + 0.5, RUL + laneH); g.lineTo(x2 + 0.5, H); g.stroke();
    g.fillStyle = '#ffb454';
    g.fillText(fmtT(SEL.b - SEL.a), x1 + 4 * dpr, RUL + laneH + 18 * dpr);
  }
  if (moveD && SEL.a != null) {
    const d = Math.max(moveD, -SEL.a), x1 = X(SEL.a + d), x2 = X(SEL.b + d);
    g.fillStyle = 'rgba(255,255,255,0.18)';
    g.fillRect(x1, RUL + laneH, x2 - x1, laneH);
    g.fillStyle = '#fff';
    g.fillText((d >= 0 ? '+' : '') + d.toFixed(2) + ' s', x1 + 4 * dpr, RUL + laneH + 4 * dpr);
  }
  if (counting?.line === l) { // the count-in: a big number in your lane
    const left = Math.min(counting.n, Math.max(1, Math.ceil(counting.t0 + counting.n - audioCtx().currentTime)));
    g.fillStyle = 'rgba(163,38,44,0.25)';
    g.fillRect(0, RUL + laneH, W, laneH);
    g.fillStyle = '#ff6b6b';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `bold ${Math.round(Math.min(laneH * 0.6, 72 * dpr))}px Segoe UI, sans-serif`;
    g.fillText(String(left), W / 2, RUL + laneH * 1.45);
    g.font = Math.round(12 * dpr) + 'px Segoe UI, sans-serif';
    g.fillText('RECORDING IN', W / 2, RUL + laneH + 16 * dpr);
    g.textAlign = 'left';
    g.textBaseline = 'top';
  }
  const p = nowPlaying();
  if (p?.tag?.id === l.id) {
    const x = Math.round(((p.position() - s) / D) * (W - 1)) + 0.5, y0 = p.tag.source === 'original' ? RUL : RUL + laneH;
    g.strokeStyle = '#fff';
    g.lineWidth = Math.max(1, dpr);
    g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y0 + laneH); g.stroke();
  }
}

function loop() {
  if (!active) return;
  const l = cur(), p = nowPlaying();
  if (mic.recording()) {
    if (recLine === l) follow(mic.recordedSeconds());
    draw();
  } else if (l && p?.tag?.id === l.id && !drag && follow(p.position())) draw();
  else drawOver();
  requestAnimationFrame(loop);
}

function initWave() {
  cBig = $('#rec-big');
  cOver = $('#rec-over');
  new ResizeObserver(() => draw()).observe($('#rec-wave'));
  const evT = (ev) => {
    const r = cOver.getBoundingClientRect(), { D, s } = view();
    return s + Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * D;
  };
  // zoom and scroll: the slider under the timeline, Ctrl+wheel over it (zooms at the mouse), wheel (scrolls when zoomed)
  const zr = $('#rec-zoom'), sc = $('#rec-scroll');
  zr.oninput = () => setZoom(Math.pow(ZOOM_MAX, zr.value / 100));
  $('#rec-zoom-out').onclick = () => setZoom(zoom / 1.5);
  $('#rec-zoom-in').onclick = () => setZoom(zoom * 1.5);
  $('#rec-zoom-val').ondblclick = () => setZoom(1);
  sc.addEventListener('pointerdown', (ev) => { // drag the thumb, or click the track to page towards the click
    if (zoom <= 1.001 || ev.button !== 0) return;
    ev.preventDefault();
    const r = sc.getBoundingClientRect(), { T, D, s } = view();
    if (ev.target !== sc.firstElementChild) {
      const t = ((ev.clientX - r.left) / r.width) * T;
      scrollTo(t < s ? s - D : s + D);
      return;
    }
    sc.setPointerCapture(ev.pointerId);
    sc.classList.add('drag');
    const x0 = ev.clientX, s0 = s;
    sc.onpointermove = (e) => scrollTo(s0 + ((e.clientX - x0) / r.width) * T);
    sc.onpointerup = sc.onpointercancel = () => { sc.onpointermove = sc.onpointerup = sc.onpointercancel = null; sc.classList.remove('drag'); };
  });
  sc.addEventListener('keydown', (ev) => {
    if (zoom <= 1.001) return;
    const { T, D, s } = view();
    const to = { ArrowLeft: s - D * 0.1, ArrowRight: s + D * 0.1, PageUp: s - D, PageDown: s + D, Home: 0, End: T }[ev.key];
    if (to == null) return;
    ev.preventDefault();
    ev.stopPropagation();
    scrollTo(to);
  });
  cOver.addEventListener('wheel', (ev) => {
    if (!cur()) return;
    if (ev.ctrlKey || ev.metaKey) {
      ev.preventDefault();
      setZoom(zoom * Math.pow(1.0015, -ev.deltaY), evT(ev));
    } else if (zoom > 1) {
      ev.preventDefault();
      const { D, s } = view(), d = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
      scrollTo(s + (d / 500) * D);
    }
  }, { passive: false });
  cOver.addEventListener('mousedown', (ev) => {
    const l = cur();
    if (!l || mic.recording() || ev.button !== 0) return;
    const r = cOver.getBoundingClientRect();
    const t = evT(ev), lane = (ev.clientY - r.top) / r.height < 0.5 ? 'orig' : 'yours';
    if (lane === 'orig') { playWhich('original', Math.min(t, l.seconds - 0.01)); return; }
    if (!take(l)) return;
    if (SEL.a != null && t >= SEL.a && t <= SEL.b) { drag = { mode: 'move', t0: t, moved: false }; return; }
    drag = { mode: 'select', t0: t, moved: false };
    SEL = { a: null, b: null };
    paintBtns();
  });
  globalThis.addEventListener('mousemove', (ev) => {
    if (!drag) return;
    const t = evT(ev);
    if (Math.abs(t - drag.t0) > 0.01) drag.moved = true;
    if (!drag.moved) return;
    if (drag.mode === 'move') moveD = t - drag.t0;
    else SEL = { a: Math.min(drag.t0, t), b: Math.max(drag.t0, t) };
    drawOver();
  });
  globalThis.addEventListener('mouseup', () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.mode === 'move') {
      const delta = moveD;
      moveD = 0;
      if (d.moved) moveSel(delta);
      else playWhich('yours', SEL.a);
      drawOver();
      return;
    }
    const t = take(cur());
    if (!d.moved && t) playWhich('yours', Math.min(d.t0, t.samples.length / SR - 0.01));
    paintBtns();
    drawOver();
  });
}

// ---------- keyboard ----------

function onKey(ev) {
  if (!active || document.querySelector('dialog[open]')) return; // a dialog (the scene player…) has the keys
  const tag = ev.target.tagName;
  if (ev.target === $('#rec-search')) {
    if (ev.key === 'Escape') { ev.target.value = ''; S.q = ''; ev.target.blur(); applyView(); }
    else if (ev.key === 'Enter' || ev.key === 'ArrowDown') { ev.preventDefault(); ev.target.blur(); }
    return;
  }
  if ((tag === 'INPUT' && /^(text|search|number)$/.test(ev.target.type)) || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (tag === 'INPUT' && ev.target.type === 'range' && /^(Arrow|Page|Home|End)/.test(ev.key)) return; // a slider's own keys
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); undo(); return; }
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (busy() && !['r', 'R', 'Escape', ' '].includes(ev.key)) return;
  const k = ev.key, n = S.view.length;
  const act = {
    ArrowDown: () => n && selectIndex(S.sel + 1),
    ArrowUp: () => n && selectIndex(S.sel - 1),
    PageDown: () => n && selectIndex(S.sel + 8),
    PageUp: () => n && selectIndex(S.sel - 8),
    Home: () => n && selectIndex(0),
    End: () => n && selectIndex(n - 1),
    // Space stops whatever is playing (original, yours or mixed); when nothing is, it plays the original
    ' ': () => (counting ? cancelCount() : mic.recording() ? stopRecording()
      : nowPlaying() ? (stopSamples(), paintBtns()) : togglePlay('original')),
    r: toggleRecord,
    p: () => togglePlay('yours'),
    m: () => !$('#b-mixed').disabled && togglePlay('mixed'),
    a: doAutoTrim,
    Backspace: deleteSel,
    Delete: silenceSel,
    s: silenceSel,
    t: keepSel,
    u: nextUnrecorded,
    '/': () => { $('#rec-search').focus(); $('#rec-search').select(); },
    Escape: () => { if (counting) cancelCount(); else if (mic.recording()) stopRecording(); else { SEL = { a: null, b: null }; paintBtns(); drawOver(); } },
  }[k.length === 1 ? k.toLowerCase() : k];
  if (!act) return;
  ev.preventDefault();
  act();
}

// ---------- resizing the list ----------

function initSplit() {
  // the width goes in --list-w, which the list and the options above it both use, so the options stay over their side
  const list = $('#rec-list'), bar = $('#rec-split'), rec = $('#tab-record .rec');
  const setW = (w) => (w ? rec.style.setProperty('--list-w', w) : rec.style.removeProperty('--list-w'));
  setW(localStorage.getItem('hey.rec.listWidth'));
  bar.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = list.getBoundingClientRect().width;
    bar.classList.add('drag');
    const move = (ev) => { setW(Math.max(240, w0 + ev.clientX - x0) + 'px'); draw(); };
    const up = () => {
      bar.classList.remove('drag');
      globalThis.removeEventListener('mousemove', move);
      globalThis.removeEventListener('mouseup', up);
      localStorage.setItem('hey.rec.listWidth', rec.style.getPropertyValue('--list-w'));
    };
    globalThis.addEventListener('mousemove', move);
    globalThis.addEventListener('mouseup', up);
  });
  bar.ondblclick = () => { setW(null); localStorage.removeItem('hey.rec.listWidth'); draw(); };
}

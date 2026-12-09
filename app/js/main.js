import { fileSource, urlSource } from './nup.js';
import { extract, inspect } from './extract.js';
import { characters, KIND, SUPPORTED_VERSION } from './catalogue.js';
import * as library from './library.js';
import * as projects from './projects.js';
import * as player from './player.js';
import { exportWavs } from './export.js';
import { addTakeFor, addTakes, droppedFiles, wavsIn } from './takes.js';
import { buildFiles, folderName, modJson, writeMod, writeModZip } from './build.js';
import { backupMod, restoreMod } from './backup.js';
import { opusAvailable } from './opus.js';
import { finishedAudio } from './mixdown.js';
import { decodeWav } from './wav.js';
import * as mixes from './mixes.js';
import { busyReason, forgetTake, hideRecord, initRecord, showRecord } from './record-ui.js';
import { byStory, inScene, sceneList, sceneOf } from './scenes.js';
import { openScene } from './scene-player.js';
import { SECTION, SECTION_TIP, sharedUsers, SOUND, soundOrder, userLabel, usersLong, usersShort, VOICE_SOUNDS } from './voice-sounds.js';
import { hideMix, initMix, showMix } from './mix-ui.js';
import { appPaths, isApp, longshotModsFolder, reveal, setupApp } from './native-fs.js';
import { initRoundTrip, renderRoundTrip } from './roundtrip-ui.js';
import { initTips } from './tips.js';
import { checkForUpdate } from './updates.js';
import { begin, busyWith, during, onBusyChange } from './busy.js';

initTips();
await setupApp(); // the desktop app: files on disk and native dialogs (native-fs.js); nothing in a browser
/** Why the app can't close or change mod right now (recording, saving, building…), or null. */
const busyNow = () => busyReason() ?? (busyWith() ? `Wait for ${busyWith()} to finish.` : null);
checkForUpdate({ busy: busyNow }); // the installed app: a bar at the top with "Update now" when there's a newer version

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const fmtBytes = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : (n / 1e6).toFixed(0) + ' MB');
const versionName = (v) => (v === SUPPORTED_VERSION ? '1.1.1' : `v${v}`);

let catalogue = null;
const view = { who: '', kind: '', q: '', mine: false, by: 'who', scene: '' }; // by: browse by character ('who') or by scene
const VIEW_KEY = 'hey.lines.view'; // the Lines tab reopens where you left it
try { Object.assign(view, JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}')); } catch { /* defaults */ }
let yoursIdx = {}; // line id -> info about your recording
const ticked = new Set(); // ids of lines ticked for export; kept while filters change
let shown = []; // lines currently in the table
let exportAbort = null; // the export in progress: the Export button cancels it
let lastPick = -1; // row index of the last tick, for shift-click ranges

// ---------- tabs ----------
let tab = 'setup';
function showTab(name, arg) {
  if (tab === 'record' && name !== 'record') hideRecord();
  if (tab === 'mix' && name !== 'mix') hideMix();
  tab = name;
  localStorage.setItem('hey.tab', name);
  for (const b of document.querySelectorAll('#tabs [data-tab]')) b.classList.toggle('on', b.dataset.tab === name);
  for (const p of document.querySelectorAll('.pane')) p.classList.toggle('on', p.id === 'tab-' + name);
  if (name === 'lines') renderLines();
  if (name === 'build') renderBuild();
  if (name === 'record') showRecord(arg);
  if (name === 'mix') { showMix(); renderRoundTrip(); }
}
for (const b of document.querySelectorAll('#tabs [data-tab]')) b.onclick = () => showTab(b.dataset.tab);

const status = (t) => ($('#status').textContent = t);

// ---------- setup ----------
let picked = null; // {nup, ...inspect result}
let abort = null;

/** Voice sounds switched off (voice-sounds.js): leave them out of everything, whatever was extracted. */
function useCatalogue(c) {
  if (c && !VOICE_SOUNDS) c.lines = c.lines.filter((l) => l.kind !== SOUND);
  return c;
}

function showLibrary() {
  const c = catalogue;
  const main = c.lines.filter((l) => l.kind !== SOUND), snd = c.lines.length - main.length;
  const chars = characters(main).length;
  $('#library-summary').textContent =
    `${main.length.toLocaleString()} voice lines from ${chars} characters` +
    (snd ? ` and ${snd.toLocaleString()} voice sounds from ${characters(c.lines.filter((l) => l.kind === SOUND)).length} more` : '') +
    `, extracted ${new Date(c.extractedAt).toLocaleString()} from game ${versionName(c.game.version)}.` +
    (c.errors?.length ? ` ${c.errors.length} lines could not be read.` : '') +
    (VOICE_SOUNDS && !snd ? ` New: the voice sounds of everyone else in the game and of Link (about 4,400). Choose "Extract again…" to add them; your recordings stay.`
      : VOICE_SOUNDS && (c.sounds ?? 0) < 2 ? ` New: about 150 more voice sounds that live inside the game's sound archives (many of Link's jumps, sword swings and climbs among them), and which characters use each voice. Choose "Extract again…" to add them; your recordings stay.`
      : VOICE_SOUNDS && (c.sounds ?? 0) < 3 ? ` New: see which characters use each shared voice (for example "Hylian man 4": the Potion Shopkeeper, the Running Man…). Choose "Extract again…" to add it; your recordings stay.` : '');
  $('#library-card').hidden = false;
  $('#pick-card').hidden = true;
  $('#tabs [data-tab=lines]').disabled = false;
  for (const t of ['lines', 'record', 'mix', 'build']) $(`#tabs [data-tab=${t}]`).disabled = false;
  status(`${main.length.toLocaleString()} lines · ${chars} characters` + (snd ? ` · ${snd.toLocaleString()} voice sounds` : ''));
}

function info(html, kind) {
  const box = $('#nup-info');
  box.className = 'info ' + kind;
  box.innerHTML = html;
  box.hidden = false;
}

async function choose(srcPromise) {
  $('#extract').hidden = true;
  info('Reading the .nup…', '');
  try {
    const src = await srcPromise;
    picked = await inspect(src);
    const sizeTxt = fmtBytes(src.size);
    if (picked.supported) {
      info(`<b>${escapeHtml(src.name)}</b><br>Ocarina of Time ${versionName(picked.version)} · ${sizeTxt} · ` +
        `${picked.nup.romfs.size.toLocaleString()} game files. Ready to extract.`, 'ok');
      $('#extract').hidden = false;
      $('#extract').focus();
    } else {
      info(`<b>${escapeHtml(src.name)}</b><br>This is game version ${versionName(picked.version)}. ` +
        `The Hey! Studio beta supports version 1.1.1 (v${SUPPORTED_VERSION}) only, the version Longshot runs.`, 'bad');
    }
  } catch (e) {
    picked = null;
    info(escapeHtml(e.message || String(e)), 'bad');
  }
}

$('#nup-input').onchange = (e) => {
  const f = e.target.files[0];
  if (f) choose(Promise.resolve(fileSource(f)));
  e.target.value = '';
};

if (new URLSearchParams(location.search).has('dev')) {
  $('#dev-nup').hidden = false;
  $('#dev-nup').onclick = () => choose(urlSource('/dev/nup'));
}

$('#extract').onclick = () => {
  if (picked && !busyWith()) during('the extraction', extractNow);
};
async function extractNow() {
  const speakers = await (await fetch(new URL('../data/speakers.json', import.meta.url))).json();
  abort = new AbortController();
  $('#extract').disabled = true;
  $('#cancel').hidden = false;
  $('#progress').hidden = false;
  const t0 = performance.now();
  try {
    player.stop();
    await library.clear();
    await library.persist();
    catalogue = useCatalogue(await extract(picked.nup, {
      speakers,
      lib: library,
      signal: abort.signal,
      onProgress(done, total, what) {
        $('#progress-bar').value = done / total;
        $('#progress-text').textContent = `${done.toLocaleString()} / ${total.toLocaleString()} · ${what}`;
      },
    }));
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    $('#progress-text').textContent = `Done in ${secs} s.`;
    showLibrary();
    view.who = view.kind = view.q = '';
    ticked.clear();
    showTab('lines');
  } catch (e) {
    $('#progress-text').textContent = e.name === 'AbortError' ? 'Cancelled.' : 'Extraction failed: ' + (e.message || e);
    catalogue = null;
    await library.clear();
  } finally {
    $('#extract').disabled = false;
    $('#cancel').hidden = true;
    abort = null;
  }
}
$('#cancel').onclick = () => abort?.abort();

$('#go-lines').onclick = () => showTab('lines');
$('#re-extract').onclick = () => {
  $('#pick-card').hidden = false;
  $('#pick-title').textContent = 'Extract again from a .nup';
  $('#progress').hidden = true;
  $('#nup-info').hidden = true;
  $('#extract').hidden = true;
};

// ---------- lines ----------
// The character list: "All characters" and the characters with spoken lines, then the voice sounds in a section of
// their own (voice-sounds.js) that opens and closes. "All characters" means the spoken lines only.
const ALL_SOUNDS = '\u0001sounds'; // view.who for "All voice sounds"
const SOUNDS_OPEN = 'hey.lines.sounds';

function filtered() {
  const q = view.q.trim().toLowerCase();
  return catalogue.lines.filter((l) =>
    (view.by === 'scene' ? inScene(l) && (!view.scene || l.scene === view.scene)
      : view.who === ALL_SOUNDS ? l.kind === SOUND : view.who ? l.who === view.who : l.kind !== SOUND) && (!view.kind || l.kind === view.kind) && (!view.mine || yoursIdx[l.id]) &&
    (!q || l.id.toLowerCase().includes(q) || (l.text ?? '').toLowerCase().includes(q))
  );
}

/** The switch at the top of the list: browse by character or by scene. */
function byToggle() {
  const b = (by, label, tip) => {
    const x = el('button', { type: 'button', className: view.by === by ? 'on' : '', textContent: label, title: tip });
    x.setAttribute('aria-pressed', String(view.by === by));
    x.onclick = () => { if (view.by !== by) { view.by = by; renderLines(); } };
    return x;
  };
  return el('div', { className: 'by-toggle', role: 'group', ariaLabel: 'Browse by' },
    b('who', 'Characters', 'Pick a character to see their lines'),
    b('scene', 'Scenes', 'Pick a cutscene to see its lines in order, and who says each one'));
}

/** The list by scene: every cutscene (and the in-game messages), in story order, under its chapter. */
function renderScenes() {
  const list = $('#who-list'), scenes = sceneList(catalogue.lines);
  const mineIn = (s) => s.lines.filter((l) => yoursIdx[l.id]).length;
  const btn = (scene, label, n, mine, sub, tip) => {
    const b = el('button', { type: 'button', className: (view.scene === scene ? 'on' : '') + (sub ? ' has-users' : '') },
      el('span', { textContent: label }), el('span', { className: 'n', textContent: n }),
      mine ? el('span', { className: 'mine', textContent: `${mine}✓`, title: `${mine} with your recording` }) : '',
      sub ? el('span', { className: 'users', textContent: sub }) : '');
    if (tip) b.title = tip;
    b.onclick = () => { view.scene = scene; renderLines(); };
    return b;
  };
  const kids = [byToggle(), btn('', 'All scenes', scenes.reduce((a, s) => a + s.lines.length, 0), scenes.reduce((a, s) => a + mineIn(s), 0))];
  let chapter = '';
  for (const s of scenes) {
    if (s.chapter !== chapter) { chapter = s.chapter; kids.push(el('div', { className: 'place', textContent: chapter })); }
    kids.push(btn(s.scene, s.title, s.lines.length, mineIn(s), s.who.join(', '), `${s.title}
${s.who.join(', ')}` + (s.first ? `
“${s.first}”` : '')));
  }
  list.replaceChildren(...kids);
  if (list.dataset.mode !== 'scene') list.querySelector('button.on:not(.by-toggle button)')?.scrollIntoView({ block: 'center' }); // just switched: show the chosen scene
  list.dataset.mode = 'scene';
}

function renderWho() {
  if (view.by === 'scene') return renderScenes();
  const list = $('#who-list');
  const inKind = view.kind ? catalogue.lines.filter((l) => l.kind === view.kind) : catalogue.lines;
  const main = inKind.filter((l) => l.kind !== SOUND), snd = inKind.filter((l) => l.kind === SOUND);
  const chars = characters(main), sChars = characters(snd).sort((a, b) => soundOrder(a.who, b.who));
  const inSection = view.who === ALL_SOUNDS || sChars.some((c) => c.who === view.who);
  if (view.who && !inSection && !chars.some((c) => c.who === view.who)) chars.push({ who: view.who, total: 0 }); // keep the selection visible
  const mineBy = {};
  for (const l of inKind) if (yoursIdx[l.id]) mineBy[l.who] = (mineBy[l.who] ?? 0) + 1;
  const sum = (cs) => cs.reduce((a, c) => a + (mineBy[c.who] ?? 0), 0);
  const btn = (who, label, n) => {
    const mine = who === ALL_SOUNDS ? sum(sChars) : who ? mineBy[who] : sum(chars);
    const users = voiceUsersOf(who); // a shared voice: the characters who use it, in small type underneath
    const b = el('button', { className: (view.who === who ? 'on' : '') + (users ? ' has-users' : ''), type: 'button' },
      el('span', { textContent: label }),
      el('span', { className: 'n', textContent: n }),
      mine ? el('span', { className: 'mine', textContent: `${mine}✓`, title: `${mine} with your recording` }) : '',
      users ? el('span', { className: 'users', textContent: usersShort(users, 2) }) : '');
    if (users) b.title = `The voice of:
${usersLong(users)}`;
    b.onclick = () => { view.who = who; renderLines(); };
    return b;
  };
  const kids = [btn('', 'All characters', main.length), ...chars.map((c) => btn(c.who, c.who, c.total))];
  if (VOICE_SOUNDS && (!view.kind || view.kind === SOUND)) {
    const open = inSection || localStorage.getItem(SOUNDS_OPEN) === 'open', mine = sum(sChars);
    const head = el('button', { type: 'button', className: 'sect', title: SECTION_TIP + (open ? '. Click to close' : '. Click to open') },
      el('span', { className: 'tw', textContent: open ? '▾' : '▸' }),
      el('span', { textContent: SECTION }),
      el('span', { className: 'n', textContent: snd.length ? snd.length : '' }),
      mine ? el('span', { className: 'mine', textContent: `${mine}✓`, title: `${mine} with your recording` }) : '');
    head.setAttribute('aria-expanded', String(open));
    head.onclick = () => {
      localStorage.setItem(SOUNDS_OPEN, open ? 'closed' : 'open');
      if (open && inSection) view.who = ''; // closing it: back to the spoken lines
      renderLines();
    };
    kids.push(head);
    if (open && snd.length) {
      kids.push(el('div', { className: 'sect-body' }, btn(ALL_SOUNDS, 'All voice sounds', snd.length), ...sChars.map((c) => btn(c.who, c.who, c.total))));
    } else if (open) {
      const go = el('button', { type: 'button', className: 'link', textContent: 'Extract again…' });
      go.onclick = () => { showTab('setup'); $('#re-extract').click(); };
      kids.push(el('div', { className: 'sect-body sect-note dim' },
        'Not in your extracted lines yet. Your recordings stay when you extract again: ', go));
    }
  }
  list.replaceChildren(byToggle(), ...kids);
  list.dataset.mode = 'who';
}

// The lines table: click a header to sort (again: the other way; a third time: story order), drag a header's
// edge to resize its column (double-click: fit). Both are remembered.
const SORT_KEY = 'hey.lines.sort', COLS_KEY = 'hey.lines.cols';
// a sort of its own for browsing by character and by scene (a scene starts in its own order)
let sorts = { who: { by: '', dir: 1 }, scene: { by: '', dir: 1 } };
try {
  const j = JSON.parse(localStorage.getItem(SORT_KEY) ?? '{}');
  if (j.who || j.scene) sorts = { ...sorts, ...j };
  else if (j.by !== undefined) sorts.who = { by: j.by, dir: j.dir ?? 1 }; // saved before scenes existed
} catch { /* story order */ }
const sortNow = () => sorts[view.by === 'scene' ? 'scene' : 'who'];
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const SORTS = {
  who: (a, b) => natural.compare(a.who, b.who),
  line: (a, b) => natural.compare(a.label, b.label),
  words: (a, b) => (!a.text - !b.text) || natural.compare(a.text ?? '', b.text ?? ''),
  length: (a, b) => (a.seconds ?? 0) - (b.seconds ?? 0),
  yours: (a, b) => (!yoursIdx[a.id] - !yoursIdx[b.id]) || (yoursIdx[a.id]?.seconds ?? 0) - (yoursIdx[b.id]?.seconds ?? 0),
  story: (a, b) => byStory(catalogue.lines)(a, b),
};
function sorted(rows) {
  const sort = sortNow(), f = SORTS[sort.by];
  if (!f) return rows.slice().sort(byStory(catalogue.lines)); // unsorted: in story order, call-outs and sounds last
  const story = byStory(catalogue.lines);
  return rows.slice().sort((a, b) => f(a, b) * sort.dir || story(a, b));
}

function initTableHead() {
  let cols = {};
  try { cols = JSON.parse(localStorage.getItem(COLS_KEY) ?? '{}'); } catch { /* default widths */ }
  for (const [c, w] of Object.entries(cols)) {
    const col = $(`#table col[data-col="${c}"]`);
    if (col && w > 0) col.style.width = w + 'px';
  }
  const save = () => {
    const o = {};
    for (const col of document.querySelectorAll('#table col[data-col]')) if (col.style.width) o[col.dataset.col] = parseInt(col.style.width);
    localStorage.setItem(COLS_KEY, JSON.stringify(o));
  };
  // a column can only take width the Words column can spare: it keeps at least 140 px
  const room = () => Math.max(0, $('#table th[data-sort=words]').getBoundingClientRect().width - 140);
  for (const th of document.querySelectorAll('#table th[data-sort]')) {
    const k = th.dataset.sort;
    th.title = "Click to sort by this column (again: the other way; a third time: back to story order)";
    th.append(el('span', { className: 'arrow' }));
    th.onclick = () => {
      const sort = sortNow();
      sorts[view.by === 'scene' ? 'scene' : 'who'] = sort.by !== k ? { by: k, dir: 1 } : sort.dir === 1 ? { by: k, dir: -1 } : { by: '', dir: 1 };
      localStorage.setItem(SORT_KEY, JSON.stringify(sorts));
      renderLines();
    };
    const col = $(`#table col[data-col="${k}"]`);
    if (!col) continue;
    const grip = el('span', { className: 'grip', title: 'Drag to make this column wider or narrower · double-click to fit its contents' });
    grip.onclick = (e) => e.stopPropagation(); // resizing never sorts
    grip.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      grip.setPointerCapture(e.pointerId);
      grip.classList.add('drag');
      const x0 = e.clientX, w0 = th.getBoundingClientRect().width, max = w0 + room();
      grip.onpointermove = (m) => { col.style.width = Math.round(Math.max(50, Math.min(max, w0 + m.clientX - x0))) + 'px'; };
      grip.onpointerup = grip.onpointercancel = () => {
        grip.onpointermove = grip.onpointerup = grip.onpointercancel = null;
        grip.classList.remove('drag');
        save();
      };
    };
    grip.ondblclick = (e) => { // fit: as wide as the widest entry shown
      e.stopPropagation();
      const cls = { who: 'who', line: 'id' }[k];
      let w = th.scrollWidth;
      for (const td of [...document.querySelectorAll(`#table tbody td.${cls}`)].slice(0, 1500)) w = Math.max(w, td.scrollWidth);
      col.style.width = Math.round(Math.max(50, Math.min(th.getBoundingClientRect().width + room(), w + 4))) + 'px';
      save();
    };
    th.append(grip);
  }
}
initTableHead();

/** In a window narrower than the widths you set, give the Words column its 140 px back from Line, then Who (for now:
 *  your widths stay saved and come back when there is room). */
function keepWordsReadable() {
  let cols = {};
  try { cols = JSON.parse(localStorage.getItem(COLS_KEY) ?? '{}'); } catch { /* none set */ }
  for (const [c, w] of Object.entries(cols)) { const col = $(`#table col[data-col="${c}"]`); if (col && w > 0) col.style.width = w + 'px'; }
  const words = $('#table th[data-sort=words]').getBoundingClientRect().width;
  if (!words) return; // the tab isn't showing: nothing to measure
  let need = 140 - words;
  for (const c of ['line', 'who']) {
    const col = $(`#table col[data-col="${c}"]`);
    if (need <= 0 || !col.style.width) continue;
    const w = parseInt(col.style.width), take = Math.min(need, w - 60);
    if (take > 0) { col.style.width = w - take + 'px'; need -= take; }
  }
}
globalThis.addEventListener('resize', () => { if ($('#tab-lines').classList.contains('on')) keepWordsReadable(); });

/** The characters who use a voice sound's voice (when it is shared, not one named person's), or null. */
function voiceUsersOf(who) {
  if (!who || who === ALL_SOUNDS || !catalogue?.voiceUsers) return null;
  const l = catalogue.lines.find((x) => x.who === who && x.kind === SOUND);
  return l ? sharedUsers(who, catalogue.voiceUsers[l.scene]) : null;
}

/** Above the table, for a shared voice: everyone it changes, with what they say. */
function paintWhoUses() {
  const box = $('#who-uses');
  if (view.by === 'scene') { // a scene picked: its name, who is in it, and Play scene
    const s = view.scene && sceneList(catalogue.lines).find((x) => x.scene === view.scene);
    box.hidden = !s;
    if (!s) return;
    const play = el('button', { type: 'button', className: 'primary', textContent: '▶ Play scene', title: "Hear the scene's lines in order, yours where you have them" });
    play.onclick = () => openScene(s.lines[0], catalogue.lines);
    box.replaceChildren(el('b', { textContent: s.title }), ` · ${s.lines.length} line${s.lines.length === 1 ? '' : 's'} · ${s.who.join(', ')} `, play);
    return;
  }
  const users = voiceUsersOf(view.who);
  box.hidden = !users;
  if (!users) return;
  box.replaceChildren(
    el('b', { textContent: view.who }), ` is the voice of ${users.length === 1 ? 'this character' : `these ${users.length} characters`}: `,
    ...users.flatMap((u, i) => [i ? ' · ' : '', el('span', { className: 'who-user', textContent: userLabel(u), title: u.name && u.line ? `“${u.line}”` : '' })]),
    el('span', { className: 'dim', textContent: users.length > 1 ? '. Replacing one of its sounds changes it for all of them.' : '.' }),
  );
}

/** The Scene column: the scene the line is in ("Kokiri Forest 3"); otherwise what kind of line it is, dimmed. */
function sceneCell(l) {
  const s = sceneOf(catalogue.lines, l);
  return s
    ? el('td', { className: 'scene', textContent: s, title: s })
    : el('td', { className: 'scene dim', textContent: KIND[l.kind].label, title: 'Not in a scene: these come after the scenes' });
}

function renderLines() {
  if (!catalogue) return;
  renderWho();
  paintWhoUses();
  localStorage.setItem(VIEW_KEY, JSON.stringify(view));
  if ($('#search').value !== view.q && document.activeElement !== $('#search')) $('#search').value = view.q;
  for (const b of document.querySelectorAll('.chips button')) b.classList.toggle('on', b.dataset.kind === view.kind);
  $('#only-mine').setAttribute('aria-pressed', String(view.mine));
  const sort = sortNow();
  for (const th of document.querySelectorAll('#table th[data-sort]')) {
    const on = sort.by === th.dataset.sort;
    th.querySelector('.arrow').textContent = on ? (sort.dir > 0 ? '▲' : '▼') : '';
    th.setAttribute('aria-sort', on ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none');
  }
  keepWordsReadable();
  const rows = shown = sorted(filtered());
  lastPick = -1;
  $('#count').textContent = `${rows.length.toLocaleString()} line${rows.length === 1 ? '' : 's'}`;
  $('#empty').hidden = rows.length > 0;
  const playing = player.playingId(), playingSrc = player.playingSource();
  const body = $('#table tbody');
  body.replaceChildren(...rows.map((l, i) => {
    const box = el('input', { type: 'checkbox', checked: ticked.has(l.id) });
    box.setAttribute('aria-label', 'Select ' + l.id);
    box.onclick = (e) => tickRow(i, box.checked, e.shiftKey);
    const isPlaying = (src) => l.id === playing && playingSrc === src;
    const playBtn = el('button', { type: 'button', textContent: isPlaying('original') ? '■' : '▶', title: 'Play the original' });
    playBtn.setAttribute('aria-label', 'Play the original of ' + l.id);
    playBtn.onclick = () => togglePlay(l, tr, playBtn, 'original');
    const y = yoursIdx[l.id];
    let yoursCell;
    if (y) {
      const yb = el('button', { type: 'button', textContent: isPlaying('yours') ? '■' : '▶',
        title: `Play your recording (${y.file})` + (y.source === 'recorded' ? `\nGoes through the mix "${mixes.mixFor(l).mix.name}" when you build` : '') });
      yb.setAttribute('aria-label', 'Play your recording of ' + l.id);
      yb.onclick = () => togglePlay(l, tr, yb, 'yours');
      const rm = el('button', { type: 'button', className: 'rm', textContent: '✕', title: 'Remove your recording from this line' });
      rm.setAttribute('aria-label', 'Remove your recording of ' + l.id);
      rm.onclick = () => removeTake(l);
      const over = y.seconds - l.seconds, long = over > 0.05;
      let mark = '';
      if (long) { // just the sign: what it means pops up under the mouse
        mark = el('span', { className: 'len-mark ' + (y.long ? 'runlong-mark' : 'warn'), textContent: '⚠' });
        mark.dataset.tip = y.long
          ? `Your recording is ${over.toFixed(2)} s longer than the original and set to run long: the next line can start on top of it.`
          : `Your recording is ${over.toFixed(2)} s longer than the original, so the end will be cut. To let it run long, open it on the Record tab.`;
        mark.setAttribute('aria-label', mark.dataset.tip);
      }
      yoursCell = el('td', { className: 'yours' }, yb, rm, mark);
    } else yoursCell = el('td', { className: 'yours dim', textContent: '–' });
    const words = l.text
      ? el('td', { className: 'words', textContent: l.text })
      : el('td', { className: 'words' }, el('span', { className: 'none', textContent: '(no words)' }));
    const tr = el('tr', { className: (l.id === playing ? 'playing ' : '') + (ticked.has(l.id) ? 'picked ' : '') + (y ? 'mine' : '') },
      el('td', { className: 'pick' }, box),
      el('td', { className: 'play' }, playBtn),
      el('td', { className: 'who', textContent: l.who, title: l.who }),
      el('td', { className: 'id', textContent: l.label, title: `${KIND[l.kind].label} · ${l.id}` }),
      sceneCell(l),
      words,
      el('td', { className: 'num', textContent: l.seconds != null ? l.seconds.toFixed(2) + ' s' : '–' }),
      yoursCell);
    if (l.error) tr.title = 'Could not read: ' + l.error;
    tr.dataset.id = l.id;
    tr.dataset.label = l.label;
    return tr;
  }));
  updateTicks();
}

// Tick or untick row i; with shift, the whole range from the last ticked row.
function tickRow(i, on, range) {
  const [a, b] = range && lastPick >= 0 ? [Math.min(lastPick, i), Math.max(lastPick, i)] : [i, i];
  const trs = $('#table tbody').children;
  for (let k = a; k <= b; k++) {
    if (on) ticked.add(shown[k].id); else ticked.delete(shown[k].id);
    trs[k].classList.toggle('picked', on);
    trs[k].querySelector('.pick input').checked = on;
  }
  lastPick = i;
  updateTicks();
}

// Header tick box, "N selected" and the Export button follow the selection.
function updateTicks() {
  const inView = shown.filter((l) => ticked.has(l.id)).length;
  const all = $('#pick-all');
  all.checked = shown.length > 0 && inView === shown.length;
  all.indeterminate = inView > 0 && inView < shown.length;
  all.disabled = !shown.length;
  const n = ticked.size;
  $('#sel-info').hidden = !n;
  $('#sel-count').textContent = `${n.toLocaleString()} selected` +
    (n > inView ? ` (${(n - inView).toLocaleString()} not shown)` : '');
  if (n) paintSelMix();
  const exp = $('#export');
  if (exportAbort) return; // exporting: the button is "Cancel export" until it ends
  exp.textContent = n ? `Export ${n.toLocaleString()} selected…` : `Export all ${shown.length.toLocaleString()} shown…`;
  exp.title = (n
    ? 'Save the selected lines as tagged WAV files in a folder you choose: the originals, your recordings, or your recordings mixed.'
    : 'Save every line in the list as tagged WAV files in a folder you choose: the originals, your recordings, or your recordings mixed. Tick lines to export only those.') +
    '\nThey go in a new "Hey! Studio export <date>" folder there, sorted by character and kind (e.g. Navi\\Cutscenes).';
  exp.disabled = (!n && !shown.length) || !globalThis.showDirectoryPicker;
  if (!globalThis.showDirectoryPicker) exp.title = 'Exporting needs Chrome or Edge (or the Hey! Studio app).';
}

$('#pick-all').onclick = () => {
  const on = $('#pick-all').checked;
  for (const l of shown) if (on) ticked.add(l.id); else ticked.delete(l.id);
  for (const tr of $('#table tbody').children) {
    tr.classList.toggle('picked', on);
    tr.querySelector('.pick input').checked = on;
  }
  lastPick = -1;
  updateTicks();
};
function paintSelMix() {
  $('#sel-mix').replaceChildren(
    el('option', { value: '', textContent: 'Use mix…' }),
    ...mixes.state().mixes.map((m) => el('option', { value: m.id, textContent: m.name })),
    el('option', { value: '-', textContent: 'Their character\'s mix (clear the choice)' }),
  );
}
$('#sel-mix').onchange = () => {
  const v = $('#sel-mix').value, ids = [...ticked];
  $('#sel-mix').value = '';
  $('#sel-mix').blur();
  if (!v || !ids.length) return;
  mixes.setLineMix(ids, v === '-' ? null : v);
  const n = ids.filter((id) => yoursIdx[id]?.source === 'recorded').length;
  const what = v === '-' ? 'their character\'s mix (or the default)' : `<b>${escapeHtml(mixes.mixById(v).name)}</b>`;
  notice(`${ids.length.toLocaleString()} line${ids.length === 1 ? '' : 's'} now use ${what}.` +
    (n < ids.length ? ` It only matters for lines you record here: ${n.toLocaleString()} of them so far.` : ''));
};

$('#sel-clear').onclick = () => {
  ticked.clear();
  for (const tr of $('#table tbody').children) {
    tr.classList.remove('picked');
    tr.querySelector('.pick input').checked = false;
  }
  updateTicks();
};

let playingRow = null;
async function togglePlay(line, tr, btn, source) {
  if (player.playingId() === line.id && player.playingSource() === source) { player.stop(); return; }
  if (playingRow) { playingRow.tr.classList.remove('playing'); playingRow.btn.textContent = '▶'; }
  playingRow = { tr, btn };
  tr.classList.add('playing');
  btn.textContent = '■';
  try {
    await player.play(line, () => {
      tr.classList.remove('playing');
      btn.textContent = '▶';
    }, source);
  } catch (e) {
    tr.classList.remove('playing');
    btn.textContent = '▶';
    status('Could not play ' + line.id + ': ' + (e.message || e));
  }
}

for (const b of document.querySelectorAll('.chips button')) b.onclick = () => { view.kind = b.dataset.kind; renderLines(); };
$('#only-mine').onclick = () => { view.mine = !view.mine; renderLines(); };

// ---------- your recordings ----------
// Ask whether added WAVs are finished (used as they are) or raw takes (mixed on the Mix tab).
// one: {file, label} when a single file was dropped onto a line
function askKind(n, one = null) {
  const d = $('#import-kind');
  $('#import-n').textContent = one ? `"${one.file}" as ${one.label}` : `${n.toLocaleString()} WAV file${n === 1 ? '' : 's'}`;
  $('#import-q').textContent = one || n === 1 ? 'Is it finished, or a raw take for Hey! Studio to mix?'
    : 'Are these finished, or raw takes for Hey! Studio to mix?';
  d.returnValue = '';
  d.showModal();
  return new Promise((res) => d.addEventListener('close', () => res(d.returnValue), { once: true }));
}

async function importTakes(files) {
  if (!files.length) return;
  const wavs = files.filter((f) => /\.wav$/i.test(f.name)).length;
  const source = wavs ? await askKind(wavs) : 'imported';
  if (!source) return;
  if (busyWith()) { notice(escapeHtml(busyNow()), 'bad'); return; }
  let r;
  try {
    r = await during('adding recordings', () =>
      addTakes(files, catalogue.lines, (d, t) => status(`Adding recordings ${d} / ${t}…`), source));
  } catch (e) {
    yoursIdx = { ...(await library.yours()) };
    renderLines();
    notice(`<b>Adding recordings stopped:</b> ${escapeHtml(e.message || String(e))}<br>` +
      'The files before that one were added; the rest were not.', 'bad');
    status('Adding recordings stopped.');
    return;
  }
  yoursIdx = { ...(await library.yours()) };
  for (const a of r.added) { player.forget(a.line); forgetTake(a.line.id); }
  const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
  const by = {};
  for (const a of r.added) by[a.line.who] = (by[a.line.who] ?? 0) + 1;
  const long = r.added.filter((a) => a.over > 0.05);
  const list = (items, max = 6) => '<ul>' + items.slice(0, max).map((x) => `<li>${x}</li>`).join('') +
    (items.length > max ? `<li>and ${items.length - max} more</li>` : '') + '</ul>';
  let html = r.added.length
    ? `<b>Added ${plural(r.added.length, 'recording')}</b>` + (r.replaced ? ` (${r.replaced} replaced an earlier one)` : '') + ': ' +
      Object.entries(by).map(([w, n]) => `${escapeHtml(w)} ${n}`).join(', ') + '.' +
      (source === 'recorded' ? ' They go through their mix (see the <b>Mix</b> tab) when you build.' : '')
    : '<b>No recordings added.</b>';
  if (long.length) {
    html += `<br>${plural(long.length, 'recording')} ${long.length === 1 ? 'is' : 'are'} longer than the original and will be cut ` +
      'at the original length when you build the mod, unless you let them run long (Record tab, under the waveform):' +
      list(long.map((a) => `<code>${escapeHtml(a.line.id)}</code> +${a.over.toFixed(2)} s`));
  }
  if (r.unmatched.length) {
    html += `<br>${plural(r.unmatched.length, 'file')} did not match any line. Name files after the line, ` +
      'e.g. <code>Dm_Kokiri_0030_Text_005_b.wav</code> or <code>NV_USen_Custom_Navi_Angry00.wav</code>:' +
      list(r.unmatched.map((n) => `<code>${escapeHtml(n)}</code>`));
  }
  if (r.unreadable.length) html += '<br>Could not read:' + list(r.unreadable.map((u) => `<code>${escapeHtml(u.name)}</code> ${escapeHtml(u.error)}`));
  if (r.ignored) html += `<br><span class="dim">Skipped ${plural(r.ignored, 'file')} that ${r.ignored === 1 ? 'is not a' : 'are not'} WAV.</span>`;
  notice(html, r.added.length ? '' : 'bad');
  status(`${plural(Object.keys(yoursIdx).length, 'line')} with your recording`);
  renderLines();
}

/** One WAV dropped onto a line on the Lines tab: it becomes that line's recording, whatever it is called. */
async function importForLine(line, file) {
  const source = await askKind(1, { file: file.name, label: line.label });
  if (!source) return;
  if (busyWith()) { notice(escapeHtml(busyNow()), 'bad'); return; }
  let r;
  try {
    r = await during('adding a recording', () => addTakeFor(line, file, source));
  } catch (e) {
    notice(`<b>Could not add <code>${escapeHtml(file.name)}</code>:</b> ${escapeHtml(e.message || String(e))}`, 'bad');
    return;
  }
  yoursIdx = { ...(await library.yours()) };
  player.forget(line);
  forgetTake(line.id);
  let html = `<b>Added <code>${escapeHtml(file.name)}</code> as ${escapeHtml(line.label)}</b> (${escapeHtml(line.who)}, ${r.seconds.toFixed(2)} s` +
    (source === 'recorded' ? ', a raw take: it goes through its mix when you build' : '') + ').';
  if (r.replaced) html += ' The recording it replaces is kept among its earlier takes (Record tab).';
  if (r.over > 0.05) {
    html += `<br>It is ${r.over.toFixed(2)} s longer than the original, so it will be cut at the original length when you build ` +
      'the mod, unless you let it run long (Record tab, under the waveform).';
  }
  notice(html);
  status(`${Object.keys(yoursIdx).length.toLocaleString()} lines with your recording`);
  renderLines();
}

async function removeTake(line) {
  if (!confirm(`Remove your recording of ${line.label}?

A copy is kept in this line's earlier takes, so you can bring it back on the Record tab.`)) return;
  if (player.playingId() === line.id) player.stop();
  try {
    await during('removing a recording', () => library.removeTake(line.id));
  } catch (e) {
    notice(`<b>Could not remove your recording of ${escapeHtml(line.label)}:</b> ${escapeHtml(e.message || String(e))}`, 'bad');
    return;
  }
  player.forget(line);
  forgetTake(line.id);
  yoursIdx = { ...(await library.yours()) };
  status(`Removed your recording of ${line.label}. It is kept in the line's earlier takes (Record tab).`);
  renderLines();
}

$('#takes-input').onchange = async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  await importTakes(files);
};
{
  // Drop one file onto a line to use it for that line (any name); anywhere else, files are matched to lines by name.
  const zone = $('#tab-lines');
  let depth = 0, over = null;
  const target = (e) => (e.dataTransfer?.items.length === 1 ? e.target.closest?.('#table tbody tr[data-id]') : null) ?? null;
  const mark = (tr) => {
    if (tr === over) return;
    over?.classList.remove('droptarget');
    over = tr;
    over?.classList.add('droptarget');
    $('#drop-hint').textContent = tr
      ? `Drop to use this file for ${tr.dataset.label}`
      : 'Drop on a line to use the file for that line, whatever it is called. Anywhere else: files and folders are matched to lines by name';
  };
  const end = () => { depth = 0; mark(null); $('#drop-hint').hidden = true; zone.classList.remove('dropping'); };
  zone.addEventListener('dragenter', (e) => {
    if (!catalogue || !e.dataTransfer?.types.includes('Files')) return;
    depth++;
    $('#drop-hint').hidden = false;
    zone.classList.add('dropping');
  });
  zone.addEventListener('dragleave', () => { if (--depth <= 0) end(); });
  zone.addEventListener('dragover', (e) => {
    if (!catalogue) return;
    e.preventDefault();
    mark(target(e));
  });
  zone.addEventListener('drop', async (e) => {
    e.preventDefault();
    const tr = target(e);
    end();
    if (!catalogue) return;
    const files = await droppedFiles(e.dataTransfer), wavs = wavsIn(files);
    const line = tr && files.length === 1 && wavs.length === 1 && catalogue.lines.find((l) => l.id === tr.dataset.id);
    if (line) await importForLine(line, wavs[0]);
    else await importTakes(files);
  });
}
let searchTimer;
$('#search').oninput = (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { view.q = e.target.value; renderLines(); }, 120);
};

// What to export: the originals, your recordings as they are, or mixed (as they go into the mod).
function askExport(rows) {
  const d = $('#export-kind'), mine = rows.filter((l) => yoursIdx[l.id]).length, n = rows.length;
  const lines = (k) => `${k.toLocaleString()} line${k === 1 ? '' : 's'}`;
  $('#export-n').textContent = ticked.size ? `${lines(n)} (selected)` : `${lines(n)} (shown)`;
  $('#export-yours').disabled = $('#export-mixed').disabled = !mine;
  $('#export-note').textContent = !mine
    ? 'None of these lines has your recording yet, so only the originals can be exported.'
    : (mine < n ? `${mine.toLocaleString()} of them have your recording: only those are exported as recordings or mixed. ` : '') +
      "Mixed: each recording through its line's mix and fitted to the original's length, or kept whole where you let it " +
      'run long (finished recordings are fitted, not mixed). Exported recordings are named after their lines, so they can be added back as they are.';
  d.returnValue = '';
  d.showModal();
  return new Promise((res) => d.addEventListener('close', () => res(d.returnValue), { once: true }));
}

const EXPORTS = {
  original: { what: 'WAV', of: '' },
  yours: {
    what: 'recording', of: ' (as they are, not mixed)', label: 'your recordings', bits: 24,
    audioOf: async (l) => decodeWav(await library.readTake(l.id)),
  },
  mixed: {
    what: 'recording', of: ' (mixed, as they go into the mod)', label: 'mixed', bits: 24,
    async audioOf(l) {
      const y = yoursIdx[l.id];
      const f = await finishedAudio(l, y, { keepLength: !!y.long });
      return { channels: f.channels, sampleRate: 48000 };
    },
  },
};

$('#export').onclick = async () => {
  if (exportAbort) { exportAbort.abort(); return; }
  const all = ticked.size ? catalogue.lines.filter((l) => ticked.has(l.id)) : shown;
  const kind = await askExport(all);
  if (!kind) return;
  const X = EXPORTS[kind], rows = kind === 'original' ? all : all.filter((l) => yoursIdx[l.id]);
  const btn = $('#export');
  exportAbort = new AbortController();
  btn.textContent = 'Cancel export';
  btn.title = 'Stop exporting (the files saved so far stay in the folder)';
  try {
    const r = await during('the export', () => exportWavs(rows, {
      ...X, signal: exportAbort.signal, onProgress: (d, t) => status(`Exporting ${d} / ${t}… (Cancel export stops it)`),
    }));
    const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
    status(`Saved ${plural(r.count, X.what)}.`);
    const list = [...r.folders].sort((a, b) => a[0].localeCompare(b[0]));
    const MAX = 8, skipped = all.length - rows.length;
    const fails = r.failed.length
      ? `<br><b>${plural(r.failed.length, 'line')} could not be exported:</b><ul>` +
        r.failed.slice(0, 6).map((f) => `<li><code>${escapeHtml(f.line.label)}</code> ${escapeHtml(f.error)}</li>`).join('') +
        (r.failed.length > 6 ? `<li>and ${r.failed.length - 6} more</li>` : '') + '</ul>'
      : '';
    notice(
      `<b>Saved ${plural(r.count, X.what)}${X.of}</b> in a new folder, <b>“${escapeHtml(r.folder)}”</b>, ` +
        `inside the folder you chose (“${escapeHtml(r.parent)}”). Inside it there is a folder for each character, ` +
        `then one for each kind of line:` +
        '<ul>' + list.slice(0, MAX).map(([f, n]) => `<li><code>${escapeHtml(r.parent)}\\${escapeHtml(r.folder)}\\${escapeHtml(f)}</code> · ${plural(n, 'file')}</li>`).join('') +
        (list.length > MAX ? `<li>and ${plural(list.length - MAX, 'more folder')}</li>` : '') + '</ul>' +
        `<span class="dim">Also in it: <code>voice_catalogue.csv</code>, a list of every file with who says it and the words.` +
        (skipped ? ` ${plural(skipped, 'line')} without your recording ${skipped === 1 ? 'was' : 'were'} left out.` : '') + '</span>' + fails,
      r.failed.length && !r.count ? 'bad' : '',
    );
  } catch (e) {
    if (e.name === 'AbortError') {
      status('Export cancelled.');
      notice('Export cancelled. The files saved before you cancelled are still in the folder you chose.');
    } else notice('<b>Export failed.</b> ' + escapeHtml(e.message || e), 'bad');
  } finally {
    exportAbort = null;
    updateTicks();
  }
};

function notice(html, kind = '') {
  $('#notice').className = 'notice ' + kind;
  $('#notice-text').innerHTML = html;
  $('#notice').hidden = false;
}
$('#notice-close').onclick = () => ($('#notice').hidden = true);

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// ---------- build mod ----------
const MOD_KEY = projects.key('hey.mod'); // this mod's details
const modMeta = () => ({
  name: $('#mod-name').value.trim() || 'My voice mod',
  author: $('#mod-author').value.trim(),
  version: $('#mod-version').value.trim() || '1.0.0',
});
{
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(MOD_KEY) ?? '{}') ?? {}; } catch { /* damaged: start blank */ }
  const text = (v) => (typeof v === 'string' ? v : '');
  $('#mod-name').value = text(saved.name);
  $('#mod-author').value = text(saved.author);
  $('#mod-version').value = text(saved.version);
  $('#mod-zip').checked = !!saved.zip;
  const save = () => localStorage.setItem(MOD_KEY, JSON.stringify({
    name: $('#mod-name').value, author: $('#mod-author').value, version: $('#mod-version').value, zip: $('#mod-zip').checked,
  }));
  $('#mod-zip').onchange = save;
  for (const id of ['#mod-name', '#mod-author', '#mod-version']) {
    $(id).oninput = () => {
      save();
      $('#mod-id').textContent = modJson(modMeta()).id;
    };
  }
}

const mineLines = () => catalogue.lines.filter((l) => yoursIdx[l.id]);

function renderBuild() {
  if (!catalogue) return;
  renderRoundTrip();
  $('#mod-id').textContent = modJson(modMeta()).id;
  const lines = mineLines();
  const box = $('#build-summary');
  if (!lines.length) {
    box.innerHTML = '<p class="dim">No recordings yet. Record your lines on the <b>Record</b> tab. Recorded them ' +
      'somewhere else? On the <b>Lines</b> tab, use <b>Add your recordings…</b> (or drop WAV files there) for files named ' +
      'after their lines, or drop a WAV onto any one line to use it for that line.</p>';
  } else {
    const by = new Map();
    for (const l of lines) {
      const c = by.get(l.who) ?? { cutscene: 0, callout: 0, message: 0, sound: 0 };
      c[l.kind]++;
      by.set(l.who, c);
    }
    const longs = lines.filter((l) => yoursIdx[l.id].seconds - l.seconds > 0.05);
    const running = longs.filter((l) => yoursIdx[l.id].long && !l.inArchive && !(l.codec === 'dsp' && l.channels > 1)), cutting = longs.length - running.length;
    const mixedLines = lines.filter((l) => yoursIdx[l.id].source === 'recorded'), mixed = mixedLines.length;
    const perMix = new Map();
    for (const l of mixedLines) { const m = mixes.mixFor(l).mix.name; perMix.set(m, (perMix.get(m) ?? 0) + 1); }
    const through = [...perMix].map(([m, n]) => `${m}: ${n}`).join(', ');
    const cell = (n) => el('td', { className: 'num', textContent: n || '–' });
    const snd = lines.some((l) => l.kind === SOUND);
    const table = el('table', { className: 'summary' },
      el('thead', {}, el('tr', {}, ...['Character', 'Cutscenes', 'Call-outs', 'In-game messages', ...(snd ? ['Voice sounds'] : [])].map((t) => el('th', { textContent: t })))),
      el('tbody', {}, ...[...by].map(([who, c]) => el('tr', {}, el('td', { textContent: who }), cell(c.cutscene), cell(c.callout), cell(c.message), ...(snd ? [cell(c.sound)] : [])))));
    box.replaceChildren(
      el('p', { textContent: `${lines.length.toLocaleString()} line${lines.length === 1 ? '' : 's'} will be replaced:` }),
      table,
      el('p', { className: 'dim small', textContent: mixed === lines.length ? `All of them go through their mix (${through}).`
        : mixed ? `${mixed} recorded here (or added as raw takes) go through their mix (${through}); ${lines.length - mixed} added as finished are used as they are.`
        : 'They were added as finished recordings and are used as they are.' }),
      cutting ? el('p', { className: 'warn', textContent: `⚠ ${cutting} recording${cutting === 1 ? ' is' : 's are'} longer than the original and will be cut at its length ` +
        '(to let one run long instead, open it on the Record tab).' }) : '',
      running.length ? el('p', { className: 'runlong-note' },
        `${running.length} set to run long (the next line can start on top): `,
        ...running.slice(0, 8).flatMap((l, i) => [i ? ', ' : '', el('code', { textContent: l.label ?? l.id }), ` +${(yoursIdx[l.id].seconds - l.seconds).toFixed(1)} s`]),
        running.length > 8 ? '…' : '') : '',
    );
  }
  const needsOpus = lines.some((l) => l.codec === 'opus');
  const btn = $('#build');
  btn.disabled = !lines.length || !globalThis.showDirectoryPicker || (needsOpus && !opusAvailable());
  btn.title = !globalThis.showDirectoryPicker || (needsOpus && !opusAvailable()) ? 'Building needs Chrome or Edge (or the Hey! Studio app).' : '';
  // the desktop app: straight into Longshot's mods folder
  const inst = $('#build-install'), lsFound = !!appPaths()?.longshotFound;
  inst.hidden = !isApp;
  inst.disabled = btn.disabled || !lsFound;
  inst.title = !lsFound ? "Longshot's data folder wasn't found on this PC: use Build into a folder… instead" : `Builds the mod into ${appPaths()?.longshotMods ?? ''}`;
  if (isApp) { btn.textContent = 'Build into a folder…'; btn.classList.remove('primary'); }
}

let buildAbort = null;
$('#build').onclick = () => runBuild(false);
$('#build-install').onclick = () => runBuild(true);

/** Build the mod into a folder you choose, or (install, in the desktop app) straight into Longshot's mods folder. */
async function runBuild(install) {
  const lines = mineLines();
  const meta = modMeta();
  let parent;
  try {
    parent = install ? await longshotModsFolder()
      : await globalThis.showDirectoryPicker({ id: 'hey-build', mode: 'readwrite', startIn: 'desktop' });
    if (!parent) throw new Error("Longshot's mods folder wasn't found.");
  } catch (e) {
    if (e.name !== 'AbortError') showBuildResult('<b>Could not open that folder.</b> ' + escapeHtml(e.message || e), 'bad');
    return;
  }
  if (busyWith()) { showBuildResult(escapeHtml(busyNow()), 'bad'); return; }
  await during(install ? 'installing the mod' : 'the build', () => buildInto(install, parent, lines, meta));
}

async function buildInto(install, parent, lines, meta) {
  player.stop();
  buildAbort = new AbortController();
  $('#build').disabled = $('#build-install').disabled = true;
  $('#build-cancel').hidden = false;
  $('#build-progress').hidden = false;
  $('#build-result').hidden = true;
  const bar = $('#build-bar'), text = $('#build-text');
  const t0 = performance.now();
  let writing = false;
  try {
    const { files, report, archives } = await buildFiles({
      lines,
      audioFor: (l) => finishedAudio(l, yoursIdx[l.id], { keepLength: !!yoursIdx[l.id].long && !l.inArchive && !(l.codec === 'dsp' && l.channels > 1) }),
      lib: library,
      signal: buildAbort.signal,
      onProgress(d, t, what) {
        bar.value = (d / t) * 0.9;
        text.textContent = `Converting ${d.toLocaleString()} / ${t.toLocaleString()} · ${what}`;
      },
    });
    buildAbort.signal.throwIfAborted();
    writing = true;
    const out = await writeMod(parent, meta, files, (d, t) => {
      bar.value = 0.9 + (d / t) * 0.1;
      text.textContent = `Writing files ${d} / ${t}`;
    });
    let zipped = null; // and a .zip to share, if ticked
    if ($('#mod-zip').checked) {
      // installed: the zip doesn't belong in Longshot's mods folder, so it goes in the app's own "Mod zips" folder
      const zipParent = install ? await (await navigator.storage.getDirectory()).getDirectoryHandle('Mod zips', { create: true }) : parent;
      zipped = await writeModZip(zipParent, out.folder, meta, files, (d, t) => { text.textContent = `Making the .zip to share ${d} / ${t}`; });
      zipped.where = `${zipParent.path ?? zipParent.name}\\${zipped.name}`;
    }
    bar.value = 1;
    text.textContent = `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s.`;
    const kinds = {};
    for (const r of report) kinds[r.kind] = (kinds[r.kind] ?? 0) + 1;
    const cut = report.filter((r) => r.over > 0.05), kept = report.filter((r) => r.longer > 0.05);
    const path = escapeHtml(parent.path ? `${parent.path}\\${out.folder}` : `${parent.name}\\${out.folder}`);
    showBuildResult(
      `<b>${install ? (out.replaced ? 'Reinstalled' : 'Installed') : out.replaced ? 'Rebuilt' : 'Built'} “${escapeHtml(meta.name)}”</b> ` +
        `${install ? "into Longshot's mods folder," : ''} <code>${path}</code>: ` +
        Object.entries(kinds).map(([k, n]) => `${n} ${KIND[k].label.toLowerCase()}${n === 1 ? '' : 's'}`).join(', ') +
        `, and ${archives.length} archive${archives.length === 1 ? '' : 's'} updated to match.` +
        (install
          ? '<p><b>To play it:</b> start Longshot. The first time, switch the mod on in its mod list. ' +
            'Mod audio needs Longshot nightly-920 or newer.</p>'
          : '<p><b>To play it:</b> copy the <code>' + escapeHtml(out.folder) + '</code> folder into Longshot\'s mods folder, ' +
            '<code>%LOCALAPPDATA%\\Longshot\\data\\profiles\\default\\mods</code>, then start the game. ' +
            'Mod audio needs Longshot nightly-920 or newer.</p>') +
        (zipped ? `<p><b>To share it:</b> <code>${escapeHtml(zipped.where)}</code> (${(zipped.bytes / 1048576).toFixed(1)} MB) holds the mod's folder, ` +
          "ready to upload or send. Whoever gets it unzips it into their Longshot mods folder; they don't need Hey! Studio or your recordings.</p>" : '') +
        (cut.length ? `<p class="warn">⚠ ${cut.length} recording${cut.length === 1 ? ' was' : 's were'} cut at the original length: ` +
          cut.slice(0, 8).map((r) => `<code>${escapeHtml(r.id)}</code>`).join(', ') + (cut.length > 8 ? '…' : '') + '</p>' : '') +
        (kept.length ? `<p>${kept.length} line${kept.length === 1 ? ' runs' : 's run'} long, as you chose: ` +
          kept.slice(0, 8).map((r) => `<code>${escapeHtml(r.id)}</code> +${r.longer.toFixed(2)} s`).join(', ') + (kept.length > 8 ? '…' : '') + '</p>' : ''),
    );
  } catch (e) {
    text.textContent = '';
    const after = writing ? ' The mod folder may be incomplete: build again before using it.' : ' Nothing was written.';
    if (e.name === 'AbortError') showBuildResult('Build cancelled.' + after, 'bad');
    else showBuildResult('<b>Build failed.</b> ' + escapeHtml(e.message || e) + after, 'bad');
    $('#build-progress').hidden = true;
  } finally {
    buildAbort = null;
    $('#build-cancel').hidden = true;
    renderBuild();
  }
}
$('#build-cancel').onclick = () => buildAbort?.abort();

function showBuildResult(html, kind = '') {
  const box = $('#build-result');
  box.className = 'notice card ' + kind;
  box.innerHTML = html;
  box.hidden = false;
}

// ---------- start ----------
const appApi = {
  catalogue: () => catalogue,
  status,
  askKind,
  async changed() {
    yoursIdx = { ...(await library.yours()) };
  },
};
await initRecord(appApi);
initMix(appApi);
initRoundTrip({
  ...appApi,
  yours: () => yoursIdx,
  forget(line) { player.forget(line); forgetTake(line.id); },
  async changed() { await appApi.changed(); renderBuild(); },
});
// ---------- your mods ----------
// Each mod has its own recordings, takes, mixes and Build mod details (projects.js). Switching reloads the app.
const recs = (n) => `${n.toLocaleString()} recording${n === 1 ? '' : 's'}`;
let naming = null; // 'new' | 'rename' while the name row is open

async function renderMods() {
  const cur = projects.current(), ps = projects.list();
  $('#cur-mod').textContent = cur.name;
  const counts = await Promise.all(ps.map((x) => library.recordingsOf(x)));
  $('#mod-pick').replaceChildren(...ps.map((x, i) =>
    el('option', { value: x.id, textContent: `${x.name} · ${recs(counts[i])}`, selected: x.id === cur.id })));
  const only = ps.length < 2;
  $('#mod-delete').disabled = only || !!busyWith();
  $('#mod-delete').title = only ? 'Your only mod: make another one before deleting this one'
    : "Delete this mod's recordings, takes and mixes for good";
}

function openName(mode) {
  naming = mode;
  const inp = $('#mod-name-input');
  inp.value = mode === 'rename' ? projects.current().name : '';
  $('#mod-name-ok').textContent = mode === 'rename' ? 'Rename' : 'Create';
  $('#mod-name-row').hidden = false;
  inp.focus();
  inp.select();
}
function closeName() {
  naming = null;
  $('#mod-name-row').hidden = true;
}
/** Say why the mod can't change right now (and put the picker back), or return false. */
function modsBusy() {
  const why = busyNow();
  if (!why) return false;
  status(why);
  $('#mod-pick').value = projects.current().id;
  return true;
}
function switchTo(id, why) {
  if (modsBusy()) return;
  projects.choose(id);
  status(why);
  location.reload();
}
$('#mod-new').onclick = () => openName('new');
$('#mod-rename').onclick = () => openName('rename');
$('#mod-name-cancel').onclick = closeName;
$('#mod-name-ok').onclick = () => {
  const name = $('#mod-name-input').value.trim();
  if (!name) { $('#mod-name-input').focus(); return; }
  if (naming === 'rename') {
    projects.rename(projects.current().id, name);
    closeName();
    renderMods();
    status(`Renamed to "${name}".`);
    return;
  }
  const made = projects.create(name);
  switchTo(made.id, `Opening the new mod "${name}"…`);
};
$('#mod-name-input').onkeydown = (e) => {
  if (e.key === 'Enter') $('#mod-name-ok').click();
  if (e.key === 'Escape') closeName();
};
$('#mod-pick').onchange = () => {
  const to = projects.list().find((x) => x.id === $('#mod-pick').value);
  if (to && to.id !== projects.current().id) switchTo(to.id, `Opening "${to.name}"…`);
};
$('#mod-delete').onclick = async () => {
  const cur = projects.current(), n = await library.recordingsOf(cur);
  if (projects.list().length < 2 || modsBusy()) return;
  if (!confirm(`Delete the mod "${cur.name}"?

Its ${recs(n)}, every take, its mixes and its round trips are removed for good. ` +
    "This cannot be undone. Your other mods and the game's voice lines stay.")) return;
  if (modsBusy()) return; // something started while the question was open
  await library.removeModFiles(cur);
  projects.forget(cur.id);
  status(`Deleted "${cur.name}".`);
  location.reload();
};
$('#cur-mod').onclick = () => { showTab('setup'); $('#mod-pick').focus(); };

// The desktop app: where your work is kept, with a button to open the folder.
if (isApp) {
  const show = el('button', { type: 'button', className: 'link', textContent: 'Show folder' });
  show.onclick = () => reveal(appPaths().data).catch((e) => status('Could not open the folder: ' + (e.message || e)));
  $('#app-data').replaceChildren('Your recordings, takes and mixes are saved in ', el('code', { textContent: appPaths().data }), ' ', show);
  $('#app-data').hidden = false;
}

// Back up the current mod as one .zip, or restore one as a new mod (backup.js).
function modMsg(html, kind = '') {
  $('#mod-msg').className = 'info ' + kind;
  $('#mod-msg').innerHTML = html;
  $('#mod-msg').hidden = false;
}
const mb = (n) => (n / 1048576 >= 10 ? Math.round(n / 1048576) : (n / 1048576).toFixed(1)) + ' MB';
const stamp = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ` +
  `${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`;
let modAbort = null; // the backup or restore in progress, which Cancel stops
/** While anything is running (a backup, a build, an import…), the mod controls wait. */
function lockMods() {
  const on = !!busyWith();
  for (const s of ['#mod-backup', '#mod-pick', '#mod-new', '#mod-rename', '#mod-restore-input']) $(s).disabled = on;
  $('#mod-delete').disabled = on || projects.list().length < 2;
  $('label[for=mod-restore-input]').classList.toggle('disabled', on);
}
onBusyChange(lockMods);
let endModJob = null;
function busyMods(on, what) {
  if (on) endModJob = begin(what);
  else endModJob?.();
  modAbort = on ? new AbortController() : null;
  $('#mod-cancel').hidden = !on;
  if (!on) renderMods();
}
$('#mod-cancel').onclick = () => modAbort?.abort();

$('#mod-backup').onclick = async () => {
  const p = projects.current(), name = `${folderName(p.name)} - Hey! Studio backup ${stamp(new Date())}.zip`;
  let write, finish;
  if (globalThis.showSaveFilePicker) {
    let h;
    try {
      h = await globalThis.showSaveFilePicker({
        id: 'hey-backup', suggestedName: name, startIn: 'documents',
        types: [{ description: 'Hey! Studio backup', accept: { 'application/zip': ['.zip'] } }],
      });
    } catch (e) {
      if (e.name !== 'AbortError') modMsg('<b>Could not save the backup.</b> ' + escapeHtml(e.message || e), 'bad');
      return;
    }
    const w = await h.createWritable();
    write = (b) => w.write(b);
    finish = { done: () => w.close(), fail: () => w.abort(), where: h.name };
  } else { // other browsers: build it in memory and download it
    const parts = [];
    write = (b) => { parts.push(b); return Promise.resolve(); };
    finish = {
      done() {
        const a = el('a', { href: URL.createObjectURL(new Blob(parts, { type: 'application/zip' })), download: name });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      },
      fail() {},
      where: name + ' (in your downloads)',
    };
  }
  busyMods(true, 'the backup');
  modMsg(`Backing up "${escapeHtml(p.name)}"…`);
  try {
    const r = await backupMod(p, write, {
      appVersion: $('#app-version').textContent.trim(),
      game: catalogue ? { titleId: catalogue.game.titleId, version: catalogue.game.version } : null,
      onProgress: (d, t) => modMsg(`Backing up "${escapeHtml(p.name)}": ${d.toLocaleString()} / ${t.toLocaleString()} files…`),
      signal: modAbort.signal,
    });
    await finish.done();
    modMsg(`<b>Backed up "${escapeHtml(p.name)}"</b> to <code>${escapeHtml(finish.where)}</code>: ${recs(r.recordings)}, ` +
      `${r.takes.toLocaleString()} take${r.takes === 1 ? '' : 's'}, its mixes and Build mod details (${mb(r.bytes)}). ` +
      'To get it back, or move it to another PC, use <b>Restore a backup…</b>.', 'ok');
    status(`Backed up "${p.name}".`);
  } catch (e) {
    await finish.fail();
    if (e.name === 'AbortError') modMsg('Backup cancelled. Nothing was saved.', 'warn');
    else modMsg('<b>The backup failed</b>, so nothing was saved: ' + escapeHtml(e.message || e), 'bad');
  } finally {
    busyMods(false);
  }
};

$('#mod-restore-input').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  busyMods(true, 'the restore');
  modMsg(`Restoring ${escapeHtml(f.name)}…`);
  try {
    const r = await restoreMod(f, {
      onProgress: (d, t) => modMsg(`Restoring ${escapeHtml(f.name)}: ${d.toLocaleString()} / ${t.toLocaleString()} files…`),
      signal: modAbort.signal,
    });
    const g = r.meta.game, other = g && catalogue && g.version !== catalogue.game.version;
    const open = el('button', { type: 'button', className: 'primary', textContent: `Open "${r.mod.name}"` });
    open.onclick = () => switchTo(r.mod.id, `Opening "${r.mod.name}"…`);
    modMsg(`<b>Restored "${escapeHtml(r.mod.name)}"</b> as a new mod: ${recs(r.recordings)}, ${r.takes.toLocaleString()} take${r.takes === 1 ? '' : 's'}, ` +
      `its mixes and Build mod details${r.meta.savedAt ? ` (backed up ${escapeHtml(new Date(r.meta.savedAt).toLocaleString())})` : ''}. ` +
      'Your other mods are as they were. ' +
      (other ? `<br>⚠ It was backed up with game version ${escapeHtml(versionName(g.version))}; this app has ${escapeHtml(versionName(catalogue.game.version))} extracted.` : '') +
      '<br>', 'ok');
    $('#mod-msg').append(open);
    status(`Restored "${r.mod.name}".`);
  } catch (err) {
    if (err.name === 'AbortError') modMsg('Restore cancelled. Nothing was added.', 'warn');
    else modMsg('<b>Could not restore it.</b> ' + escapeHtml(err.message || err) + ' Nothing was added.', 'bad');
  } finally {
    busyMods(false);
  }
};
// a mod folder the list doesn't know (its settings were lost) comes back as a mod, so its recordings can be found
{
  const known = new Set(projects.list().map((p) => p.id));
  const found = [];
  for (const id of await library.modFolderIds()) {
    if (known.has(id)) continue;
    const p = projects.adopt(id, found.length ? `Recovered mod ${found.length + 1}` : 'Recovered mod');
    if (p) found.push(p);
  }
  if (found.length) {
    notice(`<b>Found ${found.length === 1 ? 'a mod' : `${found.length} mods`} that ${found.length === 1 ? 'was' : 'were'} missing from your list</b> ` +
      '(its settings had been cleared) and added ' + (found.length === 1 ? 'it' : 'them') + ' back: ' +
      found.map((p) => `<b>${escapeHtml(p.name)}</b>`).join(', ') +
      `. Pick ${found.length === 1 ? 'it' : 'one'} under <b>Which mod are you working on?</b> on the Setup tab: ` +
      `${found.length === 1 ? 'its' : 'their'} recordings and takes are all there, and you can rename ${found.length === 1 ? 'it' : 'them'}.`);
  }
}
if (globalThis.heySettingsRestored) {
  status('Your settings were brought back from their copy next to your recordings.');
}
await renderMods();

catalogue = useCatalogue(await library.loadCatalogue());
yoursIdx = { ...(await library.yours()) };
if (library.problem()) notice('<b>Your recordings can’t be saved right now.</b> ' + escapeHtml(library.problem()), 'bad');
if (catalogue) {
  showLibrary();
  const last = localStorage.getItem('hey.tab'); // reopen where you left off
  if (last && last !== 'setup' && $(`#tabs [data-tab=${last}]`)) showTab(last);
}

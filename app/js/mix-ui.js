// Mix tab: your mixes. Every mix is the same short chain (EQ, Compressor, De-ess, Reverb, then Game fit); a mix is
// its settings and which stages are on. Pick a line to hear it through the mix you are editing, A/B against the
// original and your raw take. Anything fancier happens in your own editor (the round trip, at the bottom of this tab's mix list).
import * as library from './library.js';
import { key } from './projects.js';
import * as M from './mixes.js';
import { CATS, defaultsFor, FIT, presetIndex, presetValues, TYPES } from './plugins.js';
import { lufsOf, peakDb, renderChain, renderMix, renderRemoved } from './mixer.js';
import { mountView } from './plugin-views.js';
import { mountEQ } from './eq-view.js';
import { averageSpectrum, liveSpectrum } from './spectrum.js';
import { originalAudio, originalMono } from './player.js';
import { rawMono } from './mixdown.js';
import { analyser, audioCtx, nowPlaying, playSamples, setSolo, stopSamples } from './audio.js';
import { characters } from './catalogue.js';
import { gameRule, mixForLine, RULES } from './game-reverb.js';
import { SECTION, soundOrder } from './voice-sounds.js';

const SR = 48000;
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

let app = null; // {catalogue(), status(text)}
let lines = []; // lines recorded here (raw takes)
let longIds = new Set(); // lines set to run long on the Record tab (their mix keeps the whole take)
let line = null;
let cur = null; // id of the mix being edited
let sel = { where: 'chain', id: null }; // selected stage: where = 'chain' | 'fit'
const A = { orig: null, raw: null, mixed: null, origL: null, rawL: null, key: '' };
let traces = new Map(); // stage id -> what de-ess did on the last render
let active = false;
let renderTimer = null, renderSeq = 0;
const opt = { match: false, loop: false };
let redrawView = null;
let keepPanel = false; // a setting was moved in the panel: don't rebuild the panel under the person's hands
const eqPre = { key: '', pre: null, busy: false }; // the spectrum going into the EQ being edited
const solo = { on: false, started: false }; // an EQ band is soloed (started: the solo started the playback)
// De-ess Listen: "Mixed" plays only what the de-esser takes out (id: its stage; started: Listen started the playback)
const listen = { id: null, started: false };

const mix = () => M.mixById(cur) ?? M.defaultMix();

export function initMix(a) {
  app = a;
  cur = localStorage.getItem(key('hey.mix.cur'));
  $('#mix-line').onchange = () => pickLine($('#mix-line').value);
  $('#mix-prev').onclick = () => step(-1);
  $('#mix-next').onclick = () => step(1);
  $('#mix-orig').onclick = () => toggle('orig');
  $('#mix-raw').onclick = () => toggle('raw');
  $('#mix-mixed').onclick = () => toggle('mixed');
  $('#mix-match').onchange = () => { opt.match = $('#mix-match').checked; restart(); };
  $('#mix-loop').onchange = () => { opt.loop = $('#mix-loop').checked; };
  $('#mix-new').onchange = () => {
    const v = $('#mix-new').value;
    $('#mix-new').value = '';
    if (v === '') return;
    const preset = M.PRESETS[+v];
    const m = M.newMix(preset, uniqueName(preset.name));
    M.change(`Added mix "${m.name}"`, (st) => st.mixes.push(m));
    selectMix(m.id);
    note(`Added "${m.name}". Choose who uses it under "Used for".`);
  };
  $('#mix-dup').onclick = () => {
    const src = mix(), m = M.newMix(src, uniqueName(src.name + ' copy'));
    M.change(`Duplicated "${src.name}"`, (st) => st.mixes.push(m));
    selectMix(m.id);
    note(`Made "${m.name}". Change it without touching "${src.name}".`);
  };
  $('#mix-del').onclick = deleteMix;
  $('#mix-name').onchange = () => {
    const name = $('#mix-name').value.trim();
    if (!name || name === mix().name) { $('#mix-name').value = mix().name; return; }
    M.change('Renamed the mix', () => { mix().name = uniqueName(name, cur); });
  };
  $('#mix-name').onkeydown = (e) => {
    if (e.key === 'Enter') e.target.blur();
    if (e.key === 'Escape') { e.target.value = mix().name; e.target.blur(); }
  };
  $('#mix-make-default').onclick = () => M.change(`"${mix().name}" is now the default`, (st) => { st.def = cur; });
  $('#mix-add-who').onchange = () => {
    const who = $('#mix-add-who').value;
    $('#mix-add-who').value = '';
    if (who) M.change(`${who} uses "${mix().name}"`, (st) => { st.who[who] = cur; });
  };
  $('#mix-clear-lines').onclick = () => {
    const ids = Object.entries(M.state().line).filter(([, v]) => v === cur).map(([k]) => k);
    M.setLineMix(ids, null);
    note(`${plural(ids.length, 'line')} went back to their character's mix. Ctrl+Z undoes.`);
  };
  $('#mix-use-here').onclick = () => {
    if (!line) return;
    M.setLineMix([line.id], cur);
    note(`${line.label} now uses "${mix().name}". Ctrl+Z undoes.`);
  };
  $('#mix-import-input').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const m = M.mixFromJson(JSON.parse(await f.text()), f.name);
      m.name = uniqueName(m.name);
      M.change(`Loaded "${m.name}"`, (st) => st.mixes.push(m));
      selectMix(m.id);
      note(`Loaded "${m.name}" from ${f.name}. Choose who uses it under "Used for".`);
    } catch (err) {
      note(`${f.name} has no mix in it (${err.message || err}).`, true);
    }
  };
  $('#mix-export').onclick = () => {
    const m = mix();
    const blob = new Blob([JSON.stringify({ app: 'Hey! Studio', mix: { name: m.name, chain: m.chain, fit: m.fit } }, null, 2) + '\n'], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: m.name.replace(/[<>:"/\\|?*]/g, '_') + '.mix.json' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    note(`Saved "${a.download}" to your Downloads folder.`);
  };
  initStrip($('#strip-chain'));
  new ResizeObserver(() => { drawLanes(); redrawView?.(); }).observe($('#mix-wave'));
  M.onChange(() => {
    if (!active) return;
    if (!keepPanel) note('Changes are saved as you go.');
    renderAll(!keepPanel);
    keepPanel = false;
    scheduleRender();
  });
  document.addEventListener('keydown', onKey);
}

export async function showMix() {
  active = true;
  const idx = await library.yours();
  lines = app.catalogue().lines.filter((l) => idx[l.id]?.source === 'recorded');
  longIds = new Set(lines.filter((l) => idx[l.id]?.long).map((l) => l.id));
  if (!M.mixById(cur)) cur = M.defaultMix().id;
  if (!selected()) sel = { where: 'chain', id: mix().chain[0]?.id ?? null };
  renderAll();
  const keep = lines.find((l) => l.id === (line?.id ?? localStorage.getItem(key('hey.mix.line')))) ??
    lines.find((l) => M.mixFor(l).mix.id === cur) ?? lines[0] ?? null;
  line = null;
  if (keep) await pickLine(keep.id);
  else { clearAudio(); stats(); drawLanes(); }
  loop();
}

export function hideMix() {
  active = false;
  redrawView?.destroy?.();
  setSolo(null);
  listen.id = null;
  listen.started = false;
  A.removed = null;
  stopSamples();
}

function uniqueName(name, except = null) {
  const names = new Set(M.state().mixes.filter((m) => m.id !== except).map((m) => m.name));
  if (!names.has(name)) return name;
  for (let i = 2; ; i++) if (!names.has(`${name} ${i}`)) return `${name} ${i}`;
}

function note(text, bad = false) {
  $('#mix-msg').textContent = text;
  $('#mix-msg').className = bad ? 'warn' : 'dim';
}

// ---------- the mixes list and "used for" ----------

function usage(m) {
  const st = M.state();
  const who = Object.entries(st.who).filter(([, v]) => v === m.id).map(([k]) => k);
  const n = lines.filter((l) => M.mixFor(l).mix.id === m.id).length;
  const own = Object.values(st.line).filter((v) => v === m.id).length;
  return { isDef: st.def === m.id, who, n, own };
}

function selectMix(id) {
  cur = id;
  localStorage.setItem(key('hey.mix.cur'), id);
  sel = { where: 'chain', id: mix().chain[0]?.id ?? null };
  renderAll();
  // listen to a line that uses this mix, if the current one doesn't
  if (line && M.mixFor(line).mix.id !== id) {
    const l = lines.find((x) => M.mixFor(x).mix.id === id);
    if (l) { pickLine(l.id); return; }
  }
  scheduleRender(true);
}

function deleteMix() {
  const st = M.state(), m = mix();
  if (st.mixes.length < 2) { note('This is your only mix, so it stays. Change it, or add another first.', true); return; }
  const u = usage(m);
  const who = u.who.length ? ` ${u.who.join(', ')} will use the default mix.` : '';
  if (!confirm(`Delete the mix "${m.name}"?${who}\n\nCtrl+Z brings it back.`)) return;
  M.change(`Deleted "${m.name}"`, (s) => {
    s.mixes = s.mixes.filter((x) => x.id !== m.id);
    if (s.def === m.id) s.def = s.mixes[0].id;
    for (const k of Object.keys(s.who)) if (s.who[k] === m.id) delete s.who[k];
    for (const k of Object.keys(s.line)) if (s.line[k] === m.id) delete s.line[k];
  });
  selectMix(M.defaultMix().id);
  note(`Deleted "${m.name}". Ctrl+Z brings it back.`);
}

function renderAll(panel = true) {
  if (!M.mixById(cur)) cur = M.defaultMix().id;
  const st = M.state(), m = mix();
  $('#mixes').replaceChildren(...st.mixes.map((x) => {
    const u = usage(x);
    const bits = [u.isDef ? 'Default' : '', ...u.who, u.own ? plural(u.own, 'line') + ' chosen' : ''].filter(Boolean);
    const row = el('button', { type: 'button', className: 'mixrow' + (x.id === cur ? ' on' : '') },
      el('span', { className: 'nm', textContent: x.name }),
      el('span', { className: 'dim small', textContent: (bits.length ? bits.join(', ') : 'Not used yet') + (u.n ? ` · ${plural(u.n, 'take')}` : '') }));
    row.title = bits.length ? 'Used for: ' + bits.join(', ') : 'Nobody uses this mix yet';
    row.onclick = () => selectMix(x.id);
    return row;
  }));
  if (!$('#mix-new').options.length) {
    $('#mix-new').replaceChildren(el('option', { value: '', textContent: '+ New mix from…' }),
      ...M.PRESETS.map((p, i) => el('option', { value: i, textContent: `${p.name}: ${p.desc}` })));
  }
  if (document.activeElement !== $('#mix-name')) $('#mix-name').value = m.name;
  const u = usage(m);
  $('#mix-make-default').hidden = u.isDef;
  $('#mix-is-default').hidden = !u.isDef;
  $('#mix-who').replaceChildren(...u.who.map((w) => {
    const x = el('button', { type: 'button', className: 'link', textContent: '✕', title: `${w} goes back to the default mix` });
    x.setAttribute('aria-label', `Stop using this mix for ${w}`);
    x.onclick = () => M.change(`${w} back to the default`, (s) => { delete s.who[w]; });
    return el('span', { className: 'chip on' }, w + ' ', x);
  }));
  const chars = app.catalogue() ? characters(app.catalogue().lines).filter((c) => st.who[c.who] !== cur) : [];
  const opt = (c) => el('option', { value: c.who, textContent: c.who + (st.who[c.who] ? `  (now: ${M.mixById(st.who[c.who])?.name})` : '') });
  const sChars = chars.filter((c) => c.sound).sort((a, b) => soundOrder(a.who, b.who));
  $('#mix-add-who').replaceChildren(el('option', { value: '', textContent: '+ Character…' }),
    ...chars.filter((c) => !c.sound).map(opt), ...(sChars.length ? [el('optgroup', { label: SECTION }, ...sChars.map(opt))] : []));
  $('#mix-lines').hidden = !u.own;
  $('#mix-lines-n').textContent = `+ ${plural(u.own, 'line')} chosen one by one`;
  renderLinePicker();
  renderStrips();
  if (panel) renderPanel();
}

// ---------- strips ----------

const listOf = () => mix().chain;

function tileFor(where, mod, i) {
  const T = TYPES[mod.type];
  const t = el('div', { className: `tile cat-${T.cat}` + (mod.on ? '' : ' off') + (sel.where === where && sel.id === mod.id ? ' sel' : ''), tabIndex: 0 });
  t.dataset.id = mod.id;
  t.dataset.i = i;
  t.setAttribute('role', 'button');
  t.setAttribute('aria-label', `${T.label}${mod.on ? '' : ' (off)'}. Enter opens it, B switches it on or off`);
  t.title = `${T.label}: ${T.desc}\nClick to change it · double-click or its power button switches it on or off`;
  const pw = el('button', { type: 'button', className: 'pw', title: mod.on ? 'Switch off (hear the mix without it)' : 'Switch on' });
  pw.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v6"/><path d="M4.6 4.4a5 5 0 1 0 6.8 0"/></svg>';
  pw.setAttribute('aria-label', (mod.on ? 'Switch off ' : 'Switch on ') + T.label);
  pw.tabIndex = -1;
  pw.onclick = (e) => { e.stopPropagation(); toggleOn(where, mod.id); };
  t.append(el('span', { className: 'nm', textContent: T.label }), pw,
    el('span', { className: 'sm', textContent: mod.on ? T.summary(mod.p) : 'off' }));
  t.onclick = () => { sel = { where, id: mod.id }; renderStrips(); renderPanel(); };
  t.ondblclick = (e) => { if (!e.target.closest('.pw')) toggleOn(where, mod.id); };
  return t;
}

function renderStrips() {
  const m = mix();
  const hadFocus = !!document.activeElement?.closest?.('.tile[data-id]');
  const arrow = () => el('span', { className: 'arr', textContent: '→', ariaHidden: 'true' });
  const fixed = (text, cls, title, click) => {
    const f = el(click ? 'button' : 'span', { className: 'tile fixed ' + cls, textContent: text, title });
    if (click) { f.type = 'button'; f.onclick = click; f.setAttribute('aria-label', text); }
    return f;
  };
  $('#strip-chain').replaceChildren(
    fixed('Your take', 'start', 'Your raw take'), arrow(),
    ...m.chain.flatMap((mod, i) => [tileFor('chain', mod, i), arrow()]),
    fixed('Game fit', 'end' + (sel.where === 'fit' ? ' sel' : ''), FIT.desc, () => { sel = { where: 'fit', id: null }; renderStrips(); renderPanel(); }));
  // the tiles were rebuilt: keep the keyboard on the selected one
  if (hadFocus && sel.id) $(`#strip-${sel.where} .tile[data-id="${sel.id}"]`)?.focus();
}

function toggleOn(where, id) {
  const mod = listOf(where).find((x) => x.id === id);
  if (!mod) return;
  const what = TYPES[mod.type].label;
  M.change(`Switched ${what} ${mod.on ? 'off' : 'on'}`, () => { mod.on = !mod.on; });
  note(mod.on ? `${what} is back on.` : `${what} is off: you're hearing the mix without it.`);
}

// The strip from the keyboard: ←/→ move between the stages, Enter opens one, B switches it on or off.
function initStrip(box) {
  box.addEventListener('keydown', (e) => {
    const t = e.target.closest?.('.tile[data-id]');
    if (!t || e.altKey || e.ctrlKey || e.metaKey) return;
    const i = +t.dataset.i;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const tiles = [...box.querySelectorAll('.tile[data-id]')];
      tiles[Math.max(0, Math.min(tiles.length - 1, i + (e.key === 'ArrowLeft' ? -1 : 1)))]?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      t.click();
    } else if (e.key.toLowerCase() === 'b') {
      e.preventDefault();
      toggleOn('chain', t.dataset.id);
    }
  });
}

// ---------- the stage panel ----------

function selected() {
  if (sel.where === 'fit') return { T: FIT, p: mix().fit, mod: null };
  const mod = listOf(sel.where).find((x) => x.id === sel.id);
  return mod ? { T: TYPES[mod.type], p: mod.p, mod } : null;
}

const toPos = (s, v) => (s.log ? Math.round((Math.log(v / s.min) / Math.log(s.max / s.min)) * 1000) : v);
const fromPos = (s, x) => (s.log ? s.min * Math.pow(s.max / s.min, x / 1000) : x);
const decimals = (s) => Math.max(0, -Math.floor(Math.log10(s.step) + 1e-9));
function snap(s, v) {
  const k = Math.round(Math.min(s.max, Math.max(s.min, v)) / s.step) * s.step;
  return +Math.min(s.max, Math.max(s.min, k)).toFixed(decimals(s));
}

function settle() {
  keepPanel = true;
  M.settled();
}

function renderPanel() {
  const box = $('#plugin-panel');
  const it = selected();
  const hadFocus = box.contains(document.activeElement) && document.activeElement.tagName === 'CANVAS';
  const keepFocus = box.contains(document.activeElement) ? document.activeElement.dataset.keep : null; // the switch or the presets
  redrawView?.destroy?.();
  redrawView = null;
  if (!it) {
    box.replaceChildren(el('p', { className: 'dim', textContent: 'Click a stage above to change it.' }));
    return;
  }
  const { T, p, mod } = it;
  const where = sel.where;
  if (listen.id && !(mod?.id === listen.id && mod.on)) setListen(false); // another stage, or the de-esser went off
  box.className = (mod ? 'cat-' + T.cat : 'fit') + (mod && !mod.on ? ' bypassed' : '') + (listen.id ? ' listening' : '');
  const tools = el('span', { className: 'tools' }, presetMenu(T, p, mod)); // preset, switch, reset: they wrap together
  const head = el('div', { className: 'ph' },
    el('h3', { textContent: T.label }),
    el('span', { className: 'dim small', textContent: mod ? `${CATS[T.cat].label} · ${T.desc}` : T.desc }),
    tools);
  if (keepFocus) requestAnimationFrame(() => box.querySelector(`[data-keep="${keepFocus}"]`)?.focus({ preventScroll: true }));
  if (mod) {
    const on = el('button', {
      type: 'button', className: 'pwr' + (mod.on ? '' : ' primary'), textContent: mod.on ? 'Switch off' : 'Switch on',
      title: mod.on ? 'Hear the mix without this stage (B, or double-clicking the tile, does the same)' : 'This stage is off: the mix skips it. Click to put it back',
    });
    on.dataset.keep = 'pwr';
    on.onclick = () => toggleOn(where, mod.id);
    const reset = el('button', { type: 'button', textContent: 'Reset', title: 'Put this stage\'s settings back to their defaults' });
    reset.onclick = () => M.change(`Reset ${T.label}`, () => { mod.p = defaultsFor(mod.type); });
    reset.title = mod.type === 'eq' ? 'Take every band out: back to flat' : reset.title;
    tools.append(on, reset);
  }
  if (mod?.type === 'eq') {
    const wrap = el('div', { className: 'eqwrap' });
    box.replaceChildren(head, el('div', { className: 'pbody eqbody' }, wrap));
    redrawView = mountEQ(wrap, mod, {
      edit: (key, what, fn) => { M.tweak(`${mod.id}:${key}`, what, () => fn(mod.p)); afterTweak(); },
      done: settle,
      note,
      spectrum: () => eqSpectrum(mod.id),
      live: () => (active && nowPlaying()?.tag?.mix ? liveSpectrum(analyser()) : null),
      solo: soloBand,
    });
    if (hadFocus) wrap.querySelector('canvas')?.focus({ preventScroll: true });
    requestAnimationFrame(() => redrawView?.());
    return;
  }
  const ctrls = el('div', { className: 'ctrls' });
  const inputs = {};
  const setVal = (s, v, from) => {
    v = snap(s, v);
    M.tweak(`${mod?.id ?? 'fit:' + cur}:${s.k}`, `Changed ${T.label} ${s.l.toLowerCase()}`, () => { p[s.k] = v; });
    const i = inputs[s.k];
    if (i && from !== 'range') i.range.value = toPos(s, v);
    if (i && from !== 'num') i.num.value = v;
    afterTweak();
  };
  for (const s of T.params) {
    if (s.own) continue; // drawn by its stage below
    const lab = el('label', { textContent: s.l, htmlFor: 'pp-' + s.k });
    if (s.choices) {
      const c = el('select', { id: 'pp-' + s.k, className: 'span2' }, ...s.choices.map(([v, t]) => el('option', { value: v, textContent: t, selected: p[s.k] === v })));
      c.onchange = () => M.change(`Changed ${T.label} ${s.l.toLowerCase()}`, () => { p[s.k] = +c.value; });
      ctrls.append(lab, c);
      continue;
    }
    const range = el('input', { id: 'pp-' + s.k, type: 'range', min: s.log ? 0 : s.min, max: s.log ? 1000 : s.max, step: s.log ? 1 : s.step });
    range.value = toPos(s, p[s.k]);
    range.oninput = () => setVal(s, fromPos(s, +range.value), 'range');
    range.onchange = settle;
    range.ondblclick = () => { setVal(s, s.d); settle(); };
    range.title = `Double-click for the default (${s.d}${s.u ? ' ' + s.u : ''})`;
    const num = el('input', { type: 'number', min: s.min, max: s.max, step: s.step, value: p[s.k], className: 'num' });
    num.setAttribute('aria-label', `${s.l}${s.u ? ' (' + s.u + ')' : ''}`);
    num.onchange = () => {
      if (num.value !== '' && isFinite(+num.value)) { setVal(s, +num.value, 'num'); settle(); } else num.value = p[s.k];
    };
    num.onkeydown = (e) => { if (e.key === 'Enter') num.blur(); if (e.key === 'Escape') { num.value = p[s.k]; num.blur(); } };
    inputs[s.k] = { range, num };
    ctrls.append(lab, range, el('span', { className: 'val' }, num, el('span', { className: 'u', textContent: s.u ?? '' })));
  }
  if (!mod) { // Game fit: only the loudness setting that is in use
    const fixed = Math.round(p.ldMode) === 2;
    for (const [k, off] of [['ldOff', fixed], ['ldFix', !fixed]]) {
      inputs[k].range.disabled = off;
      inputs[k].num.disabled = off;
    }
    box.replaceChildren(head, el('div', { className: 'pbody' }, ctrls));
    return;
  }
  if (mod.type === 'deess') {
    const lb = el('button', { type: 'button', id: 'ds-listen', className: 'listen', disabled: !mod.on,
      title: mod.on ? 'Hear only what the de-esser takes out, to set it by ear. Goes off when you open another stage' : 'Switch the de-esser on to listen to it' });
    lb.dataset.keep = 'listen';
    lb.onclick = () => setListen(!listen.id);
    ctrls.append(el('span'), el('span', { className: 'span2 listenrow' }, lb));
  }
  let extra = null;
  if (mod.type === 'reverb') extra = matchControls(mod, ctrls, inputs);
  const cv = el('canvas', { className: 'view' });
  const vb = el('div', { className: 'viewbox' + (mod.p.rvMatch ? ' unused' : '') }, cv); // matching: these settings aren't used
  box.replaceChildren(head, el('div', { className: 'pbody' }, vb, ctrls), ...(extra ? [extra] : []));
  if (mod.type === 'deess') paint();
  redrawView = mountView(cv, mod, {
    set: (k, v, done) => {
      if (k) setVal(T.params.find((x) => x.k === k), v);
      if (done) settle();
    },
    traceOf: (id) => traces.get(id),
  });
  requestAnimationFrame(() => redrawView?.());
}

// A stage's presets: picking one replaces its settings (and switches it on). Shows which one the settings are now.
function presetMenu(T, p, mod) {
  const k = presetIndex(T, p);
  const opt = (pr, i) => el('option', { value: String(i), textContent: (k === i ? 'Preset: ' : '') + pr.name, title: pr.desc });
  // presets with a group (e.g. the game's own reverbs) go under their own heading, after the rest
  const groups = new Map();
  T.presets.forEach((pr, i) => { if (pr.group) groups.set(pr.group, [...(groups.get(pr.group) ?? []), opt(pr, i)]); });
  const pick = el('select', { className: 'presets', title: k >= 0 ? T.presets[k].desc : 'Ready-made settings for this stage: pick one to start from' },
    el('option', { value: '', textContent: 'Preset: custom', disabled: true, hidden: k >= 0 }),
    ...T.presets.flatMap((pr, i) => (pr.group ? [] : [opt(pr, i)])),
    ...[...groups].map(([label, opts]) => el('optgroup', { label }, ...opts)));
  pick.value = k >= 0 ? String(k) : '';
  pick.setAttribute('aria-label', `${T.label} preset`);
  pick.dataset.keep = 'presets';
  pick.onchange = () => {
    const pr = T.presets[+pick.value];
    if (!pr) return;
    const wasOff = mod && !mod.on;
    M.change(`${T.label} preset: ${pr.name}`, () => {
      if (mod) { mod.p = presetValues(T, pr); mod.on = true; } else mix().fit = presetValues(T, pr);
    });
    note(`${T.label} preset: ${pr.name}${wasOff ? ' (switched on)' : ''}.`);
  };
  return pick;
}

// The average spectrum of the line as it reaches the EQ (everything before it in the mix: nothing, today).
function eqSpectrum(id) {
  if (!line || !A.raw) return null;
  const all = mix().chain, k = all.findIndex((m) => m.id === id);
  const up = k < 0 ? [] : all.slice(0, k), key = line.id + JSON.stringify(up);
  if (key !== eqPre.key && !eqPre.busy) {
    eqPre.busy = true;
    renderChain(Float32Array.from(A.raw), up)
      .then((x) => { eqPre.pre = averageSpectrum(x); })
      .catch(() => { eqPre.pre = null; })
      .finally(() => { eqPre.key = key; eqPre.busy = false; redrawView?.(); });
  }
  return eqPre.pre;
}

// De-ess Listen on or off. On: "Mixed" plays only what the de-esser takes out, looping (starts it if nothing plays).
// It goes off when another stage is opened, the de-esser is switched off, or you leave the Mix tab.
function setListen(on) {
  const it = selected();
  const id = on && it?.mod?.type === 'deess' && it.mod.on ? it.mod.id : null;
  if (id === listen.id) return;
  listen.id = id;
  A.removed = null;
  if (id) {
    listen.started = !nowPlaying()?.tag?.mix;
    note(line ? 'Listen on: only what the de-esser takes out.' : 'Pick a line above to listen.');
  } else {
    if (listen.started && nowPlaying()?.tag?.mix) stopSamples();
    else restart(); // back to the mix, where it was
    listen.started = false;
  }
  paint();
  scheduleRender(true);
}

// Solo an EQ band: hear only the part of the sound it works on (plays the mixed take if nothing is playing).
function soloBand(spec) {
  solo.on = !!spec;
  setSolo(spec);
  if (spec && !nowPlaying()?.tag?.mix) {
    if (A.mixed) { solo.started = true; play('mixed'); } else note(line ? 'Still mixing: try Solo again in a moment.' : 'Pick a line above to hear the solo.');
  }
  if (!spec && solo.started) {
    solo.started = false;
    if (nowPlaying()?.tag?.mix) { stopSamples(); paint(); }
  }
}

// A setting moved: update the tile and the display now, re-mix shortly.
function afterTweak() {
  if (/^(Undone|Redone|Nothing to)/.test($('#mix-msg').textContent)) note('Changes are saved as you go.');
  const it = selected();
  if (it) $('#plugin-panel select.presets')?.replaceWith(presetMenu(it.T, it.p, it.mod)); // a preset, or custom now
  if (it?.mod?.on) {
    const sm = document.querySelector(`.tile[data-id="${it.mod.id}"] .sm`);
    if (sm) sm.textContent = it.T.summary(it.mod.p);
  }
  redrawView?.();
  scheduleRender();
}

// ---------- the line you listen to ----------

function renderLinePicker() {
  const pick = $('#mix-line');
  const byWho = new Map();
  for (const l of lines) {
    if (!byWho.has(l.who)) byWho.set(l.who, []);
    byWho.get(l.who).push(l);
  }
  pick.replaceChildren(...[...byWho].map(([who, ls]) => el('optgroup', { label: who }, ...ls.map((l) => {
    const m = M.mixFor(l).mix;
    return el('option', { value: l.id, textContent: `${l.label}${l.text ? ' · ' + l.text.slice(0, 48) : ''}  [${m.name}]` });
  }))));
  if (line) pick.value = line.id;
  $('#mix-none').hidden = lines.length > 0;
  $('#mix-listen').hidden = !lines.length;
  const uses = line ? M.mixFor(line) : null;
  const other = uses && uses.mix.id !== cur;
  $('#mix-other').hidden = !other;
  if (other) {
    const why = uses.why === 'line' ? 'was given' : uses.why === 'who' ? `uses ${line.who}'s mix,` : 'uses the default,';
    $('#mix-other-text').textContent = `${line.label} ${why} "${uses.mix.name}". You are hearing it through "${mix().name}".`;
  }
}

async function pickLine(id) {
  const l = lines.find((x) => x.id === id);
  if (!l) return;
  const was = nowPlaying()?.tag?.mix;
  if (l !== line) stopSamples();
  line = l;
  localStorage.setItem(key('hey.mix.line'), id);
  renderLinePicker();
  paintMatchInfo();
  clearAudio();
  stats();
  drawLanes();
  try {
    const [orig, raw] = await Promise.all([originalMono(l), rawMono(l)]);
    if (line !== l) return;
    Object.assign(A, { orig, raw, origL: lufsOf(orig), rawL: lufsOf(raw) });
    stats();
    drawLanes();
    await render();
    if (was && line === l) play(was, 0);
  } catch (e) {
    note(`Could not load ${l.label}: ${e.message || e}`, true);
  }
}

function clearAudio() {
  Object.assign(A, { orig: null, raw: null, mixed: null, origL: null, rawL: null, key: '' });
  Object.assign(eqPre, { key: '', pre: null });
  traces = new Map();
  redrawView?.();
}

// Reverb: "Match the original line" (each line gets the reverb its original has), and what that means.
function matchControls(mod, ctrls, inputs) {
  const on = !!mod.p.rvMatch;
  for (const k of Object.keys(inputs)) { inputs[k].range.disabled = on; inputs[k].num.disabled = on; }
  const mb = el('button', {
    type: 'button', id: 'rv-match', className: 'listen' + (on ? ' on match' : ''),
    textContent: on ? '✓ Matching the original line' : 'Match the original line',
    title: on ? 'Each line gets the reverb its original has in the game. Click to use the settings above for every line again'
      : 'Give each line the reverb its original has in the game (Navi\'s, Zelda in the crystal, Phantom Ganon…), dry where the original is dry',
  });
  mb.setAttribute('aria-pressed', String(on));
  mb.dataset.keep = 'match';
  mb.onclick = () => {
    M.change(on ? 'Reverb: its own settings again' : 'Reverb: match the original line', () => {
      mod.p.rvMatch = on ? 0 : 1;
      if (!on) mod.on = true;
    });
    note(on ? 'Reverb: the settings above, for every line.' : 'Reverb: each line now gets the reverb its original has.');
  };
  const open = localStorage.getItem('hey.mix.matchinfo') === '1';
  const more = el('button', { type: 'button', id: 'rv-match-more', className: 'link', textContent: open ? 'Hide the details' : 'What does this do?' });
  more.setAttribute('aria-expanded', String(open));
  more.setAttribute('aria-controls', 'rv-match-info');
  const info = el('div', { id: 'rv-match-info', className: 'matchinfo', hidden: !open });
  more.onclick = () => {
    const now = info.hidden;
    info.hidden = !now;
    more.setAttribute('aria-expanded', String(now));
    more.textContent = now ? 'Hide the details' : 'What does this do?';
    localStorage.setItem('hey.mix.matchinfo', now ? '1' : '0');
    if (now) paintMatchInfo();
  };
  ctrls.append(el('span'), el('span', { className: 'span2 listenrow' }, mb, ' ', more));
  if (open) requestAnimationFrame(paintMatchInfo);
  return info;
}

/** The details under "Match the original line": what it does, and which of your recordings it changes. */
function paintMatchInfo() {
  const box = $('#rv-match-info');
  if (!box || box.hidden) return;
  const m = mix(), on = m.chain.some((x) => x.type === 'reverb' && x.p.rvMatch);
  const mine = lines.filter((l) => M.mixFor(l).mix.id === m.id); // your recordings that go through this mix
  const count = new Map();
  for (const l of mine) { const r = gameRule(l); count.set(r, [...(count.get(r) ?? []), l]); }
  const cell = (ls) => {
    const td = el('td', { className: 'num', textContent: ls?.length ? String(ls.length) : '–' });
    if (ls?.length) td.title = ls.map((l) => l.label).join('\n');
    return td;
  };
  const rule = line ? gameRule(line) : null;
  box.replaceChildren(
    el('p', { textContent: 'When this is on, each line gets the reverb its original has in the game, so your take sits in the same space as the line it replaces. ' +
      'The reverbs were measured on the game\'s own lines (how fast each syllable dies away), not on your recordings. ' +
      'Lines that are dry in the game get no reverb. The settings above are not used meanwhile; the EQ, compressor and de-ess are the same for every line.' }),
    el('table', { className: 'summary' },
      el('tr', {}, el('th', { textContent: 'Reverb' }), el('th', { textContent: 'Which lines in the game' }),
        el('th', { className: 'num', textContent: 'Your recordings on this mix', title: 'Lines you recorded that go through this mix. Rest the mouse on a number to see them' })),
      ...RULES.map((r) => el('tr', {}, el('td', { textContent: r.preset }), el('td', { className: 'dim', textContent: r.about }), cell(count.get(r)))),
      el('tr', {}, el('td', { textContent: 'None' }), el('td', { className: 'dim', textContent: 'Every other line: dry in the game' }), cell(count.get(null)))),
    el('p', { className: 'dim', textContent: line
      ? `The line you are hearing, ${line.label}, gets: ${rule ? rule.preset : 'no reverb (it is dry in the game)'}${on ? '' : ', once this is on'}.` : '' }),
  );
}

function step(d) {
  const i = lines.indexOf(line);
  const n = lines[Math.max(0, Math.min(lines.length - 1, i + d))];
  if (n && n !== line) pickLine(n.id);
}

function scheduleRender(now = false) {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, now ? 0 : 120);
}

async function render() {
  if (!line || !A.raw || !active) return;
  const m = mixForLine(mix(), line); // a Reverb set to match the original: this line's game reverb
  const long = { keepLength: longIds.has(line.id) };
  const key = JSON.stringify([m.chain, m.fit, listen.id, long.keepLength]);
  if (key === A.key && A.mixed) return;
  const seq = ++renderSeq, l = line;
  $('#mix-busy').hidden = false;
  try {
    const t = new Map();
    const r = await renderMix(A.raw, A.orig, m, (id, tr) => t.set(id, tr), long);
    const removed = listen.id ? await renderRemoved(A.raw, A.orig, m, listen.id, r.gain, long) : null;
    if (seq !== renderSeq || l !== line) return;
    A.mixed = r;
    A.removed = removed && { line: l.id, x: removed };
    if (removed && listen.started && !nowPlaying()) play('mixed');
    A.key = key;
    traces = t;
    stats();
    drawLanes();
    redrawView?.();
    const p = nowPlaying();
    if (p?.tag?.mix === 'mixed' && p.tag.id === l.id) play('mixed', p.position());
  } catch (e) {
    note('Mixing failed: ' + (e.message || e), true);
  } finally {
    if (seq === renderSeq) $('#mix-busy').hidden = true;
  }
}

function stats() {
  const row = (name, x, lufs) => el('tr', {},
    el('td', { textContent: name }),
    el('td', { className: 'num', textContent: x ? lufs.toFixed(1) + ' LUFS' : '…' }),
    el('td', { className: 'num', textContent: x ? peakDb(x).toFixed(1) + ' dBFS' : '…' }),
    el('td', { className: 'num', textContent: x ? (x.length / SR).toFixed(2) + ' s' : '…' }));
  $('#mix-stats tbody').replaceChildren(row('Original', A.orig, A.origL), row('Your raw take', A.raw, A.rawL), row('Mixed', A.mixed?.y, A.mixed?.lufs));
  let t = '';
  if (A.mixed) {
    t = `Loudness target ${A.mixed.target.toFixed(1)} LUFS · gain ${A.mixed.gain >= 0 ? '+' : ''}${A.mixed.gain.toFixed(1)} dB`;
    const d = ((A.raw.length - A.orig.length) / SR).toFixed(2);
    if (A.raw.length - A.orig.length > SR * 0.05) {
      t += longIds.has(line?.id) ? ` · your take is ${d} s longer than the original and runs long, as you chose on the Record tab`
        : ` · your take is ${d} s longer than the original, so the end is cut (or let it run long on the Record tab)`;
    }
  }
  $('#mix-target').textContent = t;
}

// ---------- playing ----------

const removedNow = () => (listen.id && A.removed?.line === line?.id ? A.removed.x : null);
const audioOf = (which) => (which === 'orig' ? A.orig : which === 'raw' ? A.raw : removedNow() ?? A.mixed?.y);

function gainOf(which, x) {
  if (!opt.match || which === 'orig' || A.origL == null) return 1;
  const l = which === 'raw' ? A.rawL : A.mixed?.lufs;
  if (l == null || l < -100 || A.origL < -100) return 1;
  let p = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; }
  return Math.min(Math.pow(10, (A.origL - l) / 20), p > 0 ? 1 / p : 1);
}

async function play(which, from = 0) {
  audioCtx();
  if (!line) return;
  const l = line;
  let sr = SR, channels = audioOf(which) ? [audioOf(which)] : null;
  if (which === 'orig') {
    const a = await originalAudio(l);
    channels = a.channels;
    sr = a.sampleRate;
  }
  if (!channels || line !== l) return;
  const h = playSamples(channels, sr, {
    from: from % (channels[0].length / sr),
    gain: gainOf(which, channels[0]),
    tag: { id: l.id, mix: which },
    onEnd: () => {
      if ((opt.loop || solo.on || listen.id) && active && !nowPlaying() && line === l && h.position() >= h.dur - 0.05) play(which, 0);
      paint();
    },
  });
  paint();
}

function toggle(which) {
  const p = nowPlaying();
  if (p?.tag?.mix === which) { stopSamples(); paint(); return; }
  play(which, p?.tag?.mix ? p.position() : 0); // switching while playing keeps the position, for quick A/B
}

function restart() {
  const p = nowPlaying();
  if (p?.tag?.mix) play(p.tag.mix, p.position());
}

function paint() {
  const w = nowPlaying()?.tag?.mix;
  for (const [b, k, name] of [['#mix-orig', 'orig', 'Original'], ['#mix-raw', 'raw', 'Raw take'], ['#mix-mixed', 'mixed', listen.id ? 'Removed' : 'Mixed']]) {
    $(b).firstChild.textContent = (w === k ? '■ ' : '▶ ') + name + ' ';
    $(b).classList.toggle('on', w === k);
  }
  $('#mix-mixed').classList.toggle('listening', !!listen.id);
  $('#mix-mixed').title = listen.id ? 'De-ess Listen is on: this plays only what the de-esser takes out' : '';
  const lb = $('#ds-listen');
  if (lb) {
    lb.classList.toggle('on', !!listen.id);
    lb.setAttribute('aria-pressed', String(!!listen.id));
    lb.textContent = listen.id ? '■ Listening: only what it takes out' : '🎧 Listen to what it takes out';
    $('#plugin-panel').classList.toggle('listening', !!listen.id);
  }
}

function onKey(ev) {
  if (!active || ev.defaultPrevented || document.querySelector('dialog[open]')) return;
  const t = ev.target, tag = t.tagName;
  const typing = (tag === 'INPUT' && !['checkbox', 'range', 'button'].includes(t.type)) || tag === 'SELECT' || tag === 'TEXTAREA' || t.isContentEditable;
  if (ev.ctrlKey || ev.metaKey) {
    const k = ev.key.toLowerCase();
    if ((k === 'z' || k === 'y') && !typing) {
      ev.preventDefault();
      const redo = k === 'y' || ev.shiftKey;
      const what = redo ? M.redo() : M.undo();
      note(what ? `${redo ? 'Redone' : 'Undone'}: ${what}.` : redo ? 'Nothing to redo.' : 'Nothing to undo.');
      if (!selected()) sel = { where: 'chain', id: mix().chain[0]?.id ?? null };
      renderAll();
    }
    return;
  }
  if (typing || ev.altKey) return;
  if (t.closest?.('.tile') && ['Enter', 'ArrowLeft', 'ArrowRight', 'b', 'B'].includes(ev.key)) return; // the strip has these
  if (tag === 'INPUT' && t.type === 'range' && ev.key.startsWith('Arrow')) return; // nudging a slider
  const act = {
    1: () => toggle('orig'), 2: () => toggle('raw'), 3: () => toggle('mixed'),
    ' ': () => { if (nowPlaying()?.tag?.mix) { stopSamples(); paint(); } else toggle('mixed'); },
    ',': () => step(-1), '.': () => step(1),
  }[ev.key];
  if (!act) return;
  if (ev.key === ' ' && (tag === 'BUTTON' || t.closest?.('.tile'))) return; // Space presses the focused button
  ev.preventDefault();
  act();
}

// ---------- lanes ----------

function drawLanes() {
  const c = $('#mix-canvas');
  const dpr = globalThis.devicePixelRatio || 1, r = c.getBoundingClientRect();
  const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const g = c.getContext('2d');
  g.clearRect(0, 0, W, H);
  if (!line) return;
  const lanes = [['ORIGINAL', A.orig, '#4cc2ff'], ['RAW TAKE', A.raw, '#8b93a1'], ['MIXED', A.mixed?.y, '#ffb454']];
  const T = (Math.max(A.orig?.length ?? 0, A.raw?.length ?? 0, 1) / SR) * 1.02, h = H / 3;
  g.font = Math.round(11 * dpr) + 'px Segoe UI, sans-serif';
  g.textBaseline = 'top';
  lanes.forEach(([name, x, color], k) => {
    const y0 = k * h, mid = y0 + h / 2, amp = h * 0.45;
    if (k % 2) { g.fillStyle = 'rgba(255,255,255,0.035)'; g.fillRect(0, y0, W, h); }
    if (x) {
      g.fillStyle = color;
      const spx = (T * SR) / W;
      for (let px = 0; px < W; px++) {
        const a = Math.floor(px * spx), b = Math.min(x.length, Math.floor((px + 1) * spx));
        if (a >= x.length) break;
        let mn = 1, mx = -1;
        for (let j = a; j < Math.max(b, a + 1); j++) { const v = x[j]; if (v < mn) mn = v; if (v > mx) mx = v; }
        g.fillRect(px, mid - mx * amp, 1, Math.max(1, (mx - mn) * amp));
      }
    }
    g.fillStyle = color;
    g.fillText(name, 6 * dpr, y0 + 4 * dpr);
  });
  if (A.orig) {
    const xo = Math.round((A.orig.length / SR / T) * (W - 1)) + 0.5;
    g.setLineDash([6 * dpr, 4 * dpr]);
    g.strokeStyle = 'rgba(76,194,255,0.7)';
    g.beginPath(); g.moveTo(xo, 0); g.lineTo(xo, H); g.stroke();
    g.setLineDash([]);
  }
  drawLanes.T = T;
}

let looping = false, wasLive = false;
function loop() {
  if (looping) return;
  looping = true;
  const frame = () => {
    if (!active) { looping = false; return; }
    const o = $('#mix-over');
    const dpr = globalThis.devicePixelRatio || 1, r = o.getBoundingClientRect();
    const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
    if (o.width !== W || o.height !== H) { o.width = W; o.height = H; }
    const g = o.getContext('2d');
    g.clearRect(0, 0, W, H);
    const p = nowPlaying();
    if (redrawView?.live && (p?.tag?.mix || wasLive)) { redrawView(); wasLive = !!p?.tag?.mix; } // the EQ's live spectrum
    if (p?.tag?.mix && p.tag.id === line?.id && drawLanes.T) {
      const k = { orig: 0, raw: 1, mixed: 2 }[p.tag.mix], x = Math.round((p.position() / drawLanes.T) * (W - 1)) + 0.5;
      g.strokeStyle = '#fff';
      g.lineWidth = Math.max(1, dpr);
      g.beginPath(); g.moveTo(x, (k * H) / 3); g.lineTo(x, ((k + 1) * H) / 3); g.stroke();
    }
    requestAnimationFrame(frame);
  };
  frame();
}

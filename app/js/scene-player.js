// Hear a scene in order: every voiced line of a cutscene, one after another, with a short pause between them, so you
// can judge the flow of your lines among everyone else's. Each line plays your version where there is one (raw, or
// mixed as it goes into the mod) and the original where there isn't. The gap is fixed: it isn't the game's own timing.
import * as library from './library.js';
import { originalAudio, yoursAudio } from './player.js';
import { finishedAudio } from './mixdown.js';
import { audioCtx, nowPlaying, playSamples, stopSamples } from './audio.js';
import { sceneList } from './scenes.js';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const OPT_KEY = 'hey.scene';
const opts = { src: 'mixed', gap: 0.4 };
try { Object.assign(opts, JSON.parse(localStorage.getItem(OPT_KEY) ?? '{}')); } catch { /* defaults */ }
const saveOpts = () => localStorage.setItem(OPT_KEY, JSON.stringify(opts));
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** A scene's voiced lines, in the order they are numbered (Text_000, Text_001…). */
export const sceneLines = (lines, scene) =>
  lines.filter((l) => l.kind === 'cutscene' && l.scene === scene && !l.error && l.samples)
    .sort((a, b) => natural.compare(a.label, b.label));

let S = null; // the open scene: {lines, yours, i, run, paused, cache}

/**
 * Open the player on `line`'s scene, starting at that line.
 * @param {object} line  a cutscene line
 * @param {object[]} all  every catalogue line
 */
export async function openScene(line, all) {
  const d = $('#scene-player');
  const lines = sceneLines(all, line.scene);
  if (!lines.length) return;
  stopSamples();
  S = { lines, yours: await library.yours(), i: Math.max(0, lines.indexOf(line)), run: 0, paused: null, cache: new Map() };
  $('#sp-title').textContent = sceneList(all).find((s) => s.scene === line.scene)?.title ?? line.scene;
  $('#sp-title').title = line.scene;
  const who = [...new Set(lines.map((l) => l.who))];
  $('#sp-sub').textContent = `${lines.length} line${lines.length === 1 ? '' : 's'} · ${who.join(', ')}`;
  $('#sp-src').value = opts.src;
  $('#sp-gap').value = Math.round(opts.gap * 10);
  paintGap();
  $('#sp-list').replaceChildren(...lines.map((l, i) => {
    const r = el('div', { className: 'sp-row', tabIndex: -1 },
      el('span', { className: 'sp-mark' }),
      el('span', { className: 'sp-who', textContent: l.who }),
      el('span', { className: 'sp-words' + (l.text ? '' : ' none'), textContent: l.text || '(no words)' }),
      el('span', { className: 'sp-src dim' }),
      el('span', { className: 'num dim', textContent: l.seconds.toFixed(2) + ' s' }));
    r.title = `${l.label}: click to play the scene from here`;
    r.onclick = () => playFrom(i);
    return r;
  }));
  paintRows();
  if (!d.open) d.showModal();
  $('#sp-play').focus();
}

function paintGap() {
  $('#sp-gap-val').textContent = opts.gap.toFixed(1) + ' s';
}

/** Which version a line plays, given the choice at the top. */
function sourceOf(l) {
  const y = S.yours[l.id];
  if (opts.src === 'original' || !y) return 'original';
  return opts.src === 'mine' ? 'mine' : 'mixed';
}
const SRC_LABEL = { original: 'original', mine: 'yours, raw', mixed: 'yours, mixed' };

function paintRows() {
  if (!S) return;
  const rows = $('#sp-list').children, playing = S.run > 0 || S.paused != null;
  [...rows].forEach((r, i) => {
    const l = S.lines[i], src = sourceOf(l);
    r.classList.toggle('on', i === S.i && playing);
    r.classList.toggle('next', i === S.i && !playing);
    r.classList.toggle('mine', src !== 'original');
    r.querySelector('.sp-mark').textContent = i === S.i ? (S.run > 0 ? '▶' : S.paused != null ? '❚❚' : '›') : '';
    r.querySelector('.sp-src').textContent = SRC_LABEL[src];
  });
  rows[S.i]?.scrollIntoView({ block: 'nearest' });
  $('#sp-play').textContent = S.run > 0 ? '❚❚ Pause' : S.paused != null ? '▶ Resume' : '▶ Play';
  $('#sp-msg').textContent = S.run > 0 || S.paused != null ? `Line ${S.i + 1} of ${S.lines.length}` : '';
}

/** The audio for line i, as it will play (prepared once, then kept). */
function audioFor(i) {
  const l = S.lines[i], src = sourceOf(l), key = `${l.id}|${src}`;
  if (!S.cache.has(key)) {
    const job = (async () => {
      if (src === 'original') return originalAudio(l);
      if (src === 'mine') return yoursAudio(l);
      const y = S.yours[l.id];
      const f = await finishedAudio(l, y, { keepLength: !!y.long });
      return { channels: f.channels, sampleRate: 48000 };
    })();
    job.catch(() => S?.cache.delete(key));
    S.cache.set(key, job);
  }
  return S.cache.get(key);
}

const wait = (s) => new Promise((r) => setTimeout(r, s * 1000));

/** Play from line i (from `at` seconds into it) to the end of the scene. */
async function playFrom(i, at = 0) {
  if (!S) return;
  audioCtx();
  const run = ++S.run; // a newer run (or Stop) ends this one
  S.paused = null;
  S.gap = false;
  S.i = i;
  paintRows();
  for (; S && S.run === run && S.i < S.lines.length; S.i++, at = 0) {
    paintRows();
    let a;
    try {
      a = await audioFor(S.i);
    } catch (e) {
      $('#sp-msg').textContent = `Could not play ${S.lines[S.i].label}: ${e.message || e}`;
      continue;
    }
    if (!S || S.run !== run) return;
    if (S.i + 1 < S.lines.length) audioFor(S.i + 1).catch(() => {}); // get the next one ready meanwhile
    await new Promise((res) => playSamples(a.channels, a.sampleRate, { from: at, onEnd: res, tag: { scene: true } }));
    if (!S || S.run !== run) return;
    if (S.i + 1 < S.lines.length && opts.gap > 0) {
      S.gap = true; // between lines: a pause now resumes with the next one
      await wait(opts.gap);
      if (!S || S.run !== run) return;
      S.gap = false;
    }
  }
  if (S && S.run === run) { // reached the end
    S.run = 0;
    S.i = 0;
    paintRows();
    $('#sp-msg').textContent = 'End of the scene.';
  }
}

function togglePlay() {
  if (!S) return;
  if (S.run > 0) { // pause where it is
    const p = nowPlaying();
    if (!p?.tag?.scene && S.gap && S.i + 1 < S.lines.length) S.i++; // paused between lines: the next one is due
    S.paused = p?.tag?.scene ? p.position() : 0;
    S.gap = false;
    S.run = 0;
    stopSamples();
    paintRows();
  } else playFrom(S.i, S.paused ?? 0);
}

function stop() {
  if (!S) return;
  S.run = 0;
  S.paused = null;
  stopSamples();
  paintRows();
}

function close() {
  stop();
  S = null;
  $('#scene-player').close();
}

/** Wire the player's controls (once). */
export function initScenePlayer() {
  const d = $('#scene-player');
  $('#sp-play').onclick = togglePlay;
  $('#sp-stop').onclick = () => { stop(); if (S) { S.i = 0; paintRows(); } };
  $('#sp-close').onclick = close;
  d.addEventListener('cancel', (e) => { e.preventDefault(); close(); }); // Esc
  $('#sp-src').onchange = () => {
    opts.src = $('#sp-src').value;
    saveOpts();
    $('#sp-src').blur();
    if (!S) return;
    const was = S.run > 0;
    stop();
    paintRows();
    if (was) playFrom(S.i);
  };
  $('#sp-gap').oninput = () => {
    opts.gap = +$('#sp-gap').value / 10;
    saveOpts();
    paintGap();
  };
  d.addEventListener('keydown', (e) => {
    if (!S || e.target === $('#sp-src') || e.target === $('#sp-gap')) return;
    if (e.key === ' ' || e.key === 'Enter') {
      if (e.target.tagName === 'BUTTON' && e.key === 'Enter') return; // the button's own click
      e.preventDefault();
      togglePlay();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = Math.max(0, Math.min(S.lines.length - 1, S.i + (e.key === 'ArrowDown' ? 1 : -1)));
      if (S.run > 0) playFrom(i);
      else { S.i = i; S.paused = null; paintRows(); }
    }
  });
}

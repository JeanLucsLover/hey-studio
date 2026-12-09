// Mix tab, "Clean up in your own editor": export recordings (a character's, or every character's in one file or one
// file each) as one long WAV with a marker per line, and bring the edited file back, cut into the lines again.
// See roundtrip.js. Long files are written and read a piece at a time, so a whole cast doesn't fill the memory.
import * as library from './library.js';
import { key } from './projects.js';
import { begin, busyWith } from './busy.js';
import { to48k } from './build.js';
import { decodeWav, encodeWav, pcm, readMonoAt, wavLayout } from './wav.js';
import { KIND } from './catalogue.js';
import { SOUND } from './voice-sounds.js';
import { byStory } from './scenes.js';
import { fileBase, fingerprint, GAP, idInName, isMap, LEAD, mapInChunks, packFrame, plan, SR } from './roundtrip.js';

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k !== null && k !== false && k !== undefined && k !== ''));
  return e;
};
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
const fmtLen = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${s.toFixed(1)} s`);

const RULES = [
  'Do first: trim each take on the Record tab (Auto-trim, or Delete highlighted) and make any cuts there, before you export.',
  'Keep the length exactly the same. The lines are cut back out at the exact samples they went in at.',
  'Fine: noise reduction, de-click, de-hum, mouth de-click, EQ, compression, de-ess, volume changes.',
  'Not fine: deleting, inserting, trimming, stretching or moving audio. To get rid of a noise, replace it with ' +
    'silence or use a repair that keeps the length (Spectral Repair, Heal, Silence).',
  'Save it as a WAV, at 48 kHz. Keeping "round trip" and its code in the file name helps Hey! Studio find its map.',
];

let app = null; // {catalogue(), yours(), changed(), forget(line)}
let busy = false;
let stop = null; // an AbortController while exporting or bringing back

// the list's two choices for every character at once (voice sounds aren't in them: pick those one by one)
const ALL_ONE = '*all-one', ALL_EACH = '*all-each', ALL = 'All characters';

export function initRoundTrip(a) {
  app = a;
  $('#rt-export').onclick = exportDialog;
  $('#rt-import-input').onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    if (busyWith()) { msg(`Wait for ${busyWith()} to finish.`, 'warn'); return; }
    await bringBack(files);
  };
  $('#rt-who').onchange = () => localStorage.setItem(key('hey.rt.who'), $('#rt-who').value);
  $('#rt-cancel').onclick = () => stop?.abort();
}

/** A character's recorded lines, in story order. */
const linesOf = (who) => app.catalogue().lines.filter((l) => l.who === who && app.yours()[l.id]).sort(byStory(app.catalogue().lines));

/** The characters with recordings (not the voice sounds), most recordings first: [[who, n]]. */
function castOf() {
  const by = new Map();
  for (const l of app.catalogue().lines) if (app.yours()[l.id] && l.kind !== SOUND) by.set(l.who, (by.get(l.who) ?? 0) + 1);
  return [...by].sort((a, b) => b[1] - a[1]);
}

/** Fill the list (called whenever the Mix tab is shown). */
export function renderRoundTrip() {
  if (!app?.catalogue()) return;
  const by = new Map();
  for (const l of app.catalogue().lines) if (app.yours()[l.id]) by.set(l.who, (by.get(l.who) ?? 0) + 1);
  const cast = castOf(), castN = cast.reduce((t, [, n]) => t + n, 0);
  const sel = $('#rt-who'), keep = sel.value || localStorage.getItem(key('hey.rt.who'));
  const opts = [...by].sort((a, b) => b[1] - a[1]).map(([who, n]) => el('option', { value: who, textContent: `${who} (${plural(n, 'recording')})` }));
  if (cast.length > 1) {
    opts.unshift(
      el('option', { value: ALL_ONE, textContent: 'All characters (one file)', title: `${plural(castN, 'recording')} from ${plural(cast.length, 'character')} in one WAV` }),
      el('option', { value: ALL_EACH, textContent: 'All characters (separate files)', title: `${plural(cast.length, 'WAV file')}, one for each character` }),
      el('option', { disabled: true, textContent: '──────────' }),
    );
  }
  sel.replaceChildren(...opts);
  if (by.has(keep) || ((keep === ALL_ONE || keep === ALL_EACH) && cast.length > 1)) sel.value = keep;
  sel.disabled = !by.size || busy;
  $('#rt-export').disabled = !by.size || busy;
  $('#rt-export').title = by.size ? 'Save these recordings as one WAV with a marker for each line' : 'Record or add some lines first';
}

/** Lock the buttons while working; Cancel shows. Returns the AbortSignal. */
let endJob = null;
function working(on, what = 'the round trip') {
  if (on) endJob = begin(what);
  else { endJob?.(); endJob = null; }
  busy = on;
  stop = on ? new AbortController() : null;
  $('#rt-cancel').hidden = !on;
  $('label[for=rt-import-input]').classList.toggle('disabled', on);
  $('#rt-import-input').disabled = on;
  renderRoundTrip();
  return stop?.signal;
}
const cancelled = () => Object.assign(new Error('Cancelled'), { name: 'AbortError' });

function msg(text, kind = 'dim') {
  $('#rt-msg').className = kind + ' small';
  $('#rt-msg').textContent = text;
}

/** A modal with a title, some content and buttons; resolves to the value of the button pressed (null: closed). */
function ask(title, content, buttons, opened = () => {}) {
  return new Promise((resolve) => {
    const d = el('dialog', { className: 'rt-dialog' });
    const row = el('div', { className: 'row end' }, ...buttons.map(([text, value, cls]) => {
      const b = el('button', { type: 'button', textContent: text, className: cls ?? '' });
      b.onclick = () => { d.returnValue = String(value); d.close(); };
      return b;
    }));
    d.append(el('h2', { textContent: title }), ...content, row);
    d.onclose = () => { d.remove(); resolve(d.returnValue === '' || d.returnValue === 'null' ? null : d.returnValue); };
    document.body.append(d);
    d.returnValue = '';
    d.showModal();
    row.querySelector('.primary')?.focus();
    opened(d);
  });
}

const rulesList = () => el('ul', { className: 'rt-rules' }, ...RULES.map((r, i) => el('li', { className: i === 1 ? 'warn' : '', textContent: r })));

// ---------- export ----------

async function readMono(id) {
  const w = decodeWav(await library.readTake(id));
  const chans = await to48k(w);
  if (chans.length === 1) return { x: chans[0], stereo: false };
  const m = new Float32Array(chans[0].length);
  for (const c of chans) for (let i = 0; i < m.length; i++) m[i] += c[i] / chans.length;
  return { x: m, stereo: true };
}

async function exportDialog() {
  if (busyWith()) { msg(`Wait for ${busyWith()} to finish.`, 'warn'); return; }
  const pick = $('#rt-who').value;
  const all = pick === ALL_ONE || pick === ALL_EACH;
  const groups = all ? castOf().map(([who]) => [who, linesOf(who)]) : [[pick, linesOf(pick)]];
  const lines = groups.flatMap(([, ls]) => ls);
  if (!lines.length) return;
  const secs = lines.reduce((t, l) => t + (app.yours()[l.id].seconds ?? l.seconds) + 0.75, 0.5);
  const raw = lines.filter((l) => app.yours()[l.id].source === 'recorded').length;
  const what = pick === ALL_ONE
    ? `${plural(lines.length, 'recording')} from ${plural(groups.length, 'character')} in one WAV, about ${fmtLen(secs)} ` +
      `(about ${Math.round(secs * SR * 3 / 1e6)} MB), with a marker and a region for each line, named "character · line". ` +
      'The characters come one after another, each in story order, with 0.75 s of silence between lines.'
    : pick === ALL_EACH
    ? `${plural(groups.length, 'WAV file')}, one for each character (${plural(lines.length, 'recording')}, about ${fmtLen(secs)} in all), ` +
      'each with a marker and a region named after each line, in story order, with 0.75 s of silence between them.'
    : `${plural(lines.length, 'recording')} in one WAV, about ${fmtLen(secs)}, with a marker and a region named after each line ` +
      '(in story order, with 0.75 s of silence between them).';
  const go = await ask(all ? 'Export every character for editing' : `Export ${pick} for editing`, [
    el('p', { textContent: what }),
    all ? el('p', { className: 'dim small', textContent: 'Voice sounds are not included: choose those one by one in the list.' }) : null,
    el('p', { className: 'dim small', textContent: raw === lines.length ? 'They go in as recorded: the mix (EQ, compressor…) is applied after you bring them back.'
      : raw ? `${raw} go in as recorded (their mix is applied after you bring them back); ${lines.length - raw} added as finished go in as they are.`
      : 'They were added as finished recordings and go in as they are.' }),
    el('h3', { textContent: 'Before you edit it' }),
    rulesList(),
  ].filter(Boolean), [['Cancel', null], ['Export…', 'go', 'primary']]);
  if (go !== 'go') return;
  if (!globalThis.showDirectoryPicker) { msg('Exporting needs Chrome or Edge (or the Hey! Studio app).', 'warn'); return; }
  let dir;
  try {
    dir = await globalThis.showDirectoryPicker({ id: 'hey-roundtrip', mode: 'readwrite', startIn: 'music' });
  } catch (e) {
    if (e.name !== 'AbortError') msg('Could not open that folder: ' + (e.message || e), 'warn');
    return;
  }
  const signal = working(true);
  const files = [];
  let stereo = 0, done = 0;
  try {
    const parts = pick === ALL_EACH ? groups : [[pick === ALL_ONE ? ALL : pick, lines]];
    for (const [who, ls] of parts) {
      const r = await exportFile(dir, who, ls, pick === ALL_ONE, signal, (i) => {
        msg(`${parts.length > 1 ? `${who}: ` : ''}reading ${done + i} / ${lines.length}…`);
      });
      files.push(r.base + '.wav');
      stereo += r.stereo;
      done += ls.length;
    }
    msg((files.length === 1 ? `Saved "${files[0]}" (and its .json map)` : `Saved ${plural(files.length, 'WAV file')} (each with its .json map)`) +
      ` in ${dir.name}. Edit ${files.length === 1 ? 'it' : 'them'}, keep the length the same, then bring ${files.length === 1 ? 'it' : 'each one'} back.` +
      (stereo ? ` ${plural(stereo, 'stereo recording')} went in as mono.` : ''), 'ok');
  } catch (e) {
    const sofar = files.length ? ` ${plural(files.length, 'file')} saved before that: ${files.join(', ')}.` : '';
    msg(e.name === 'AbortError' ? `Export cancelled.${sofar}` : `Export failed: ${e.message || e}.${sofar}`, 'warn');
  } finally {
    working(false);
  }
}

/**
 * Write one round trip file (and its .json map, and the app's copy of the map). The recordings are read twice: once
 * for their lengths (so the map, the markers and the file's size are known first), then again to write the audio a
 * line at a time, so a whole cast never sits in memory at once.
 */
async function exportFile(dir, who, lines, named, signal, progress) {
  const items = [];
  let stereo = 0;
  for (const l of lines) {
    if (signal.aborted) throw cancelled();
    progress(items.length + 1);
    const r = await readMono(l.id);
    if (r.stereo) stereo++;
    items.push({ id: l.id, label: l.label, text: l.text, who: named ? l.who : undefined, n: r.x.length, print: fingerprint(r.x) });
  }
  const map = plan(items, { who });
  for (const [i, l] of lines.entries()) map.lines[i].source = app.yours()[l.id].source ?? 'imported';
  const base = fileBase(map), { head, tail } = packFrame(map);
  const out = await (await dir.getFileHandle(base + '.wav', { create: true })).createWritable();
  try {
    await out.write(head);
    await out.write(pcm([new Float32Array(LEAD)], 24));
    for (const [i, l] of lines.entries()) {
      if (signal.aborted) throw cancelled();
      msg(`Writing ${base}.wav: ${i + 1} / ${lines.length}…`);
      const { x } = await readMono(l.id);
      if (x.length !== items[i].n) throw new Error(`${l.label} changed while exporting`);
      const piece = new Float32Array(x.length + GAP);
      piece.set(x);
      await out.write(pcm([piece], 24));
    }
    await out.write(tail);
    await out.close();
  } catch (e) {
    await out.abort?.().catch(() => {});
    throw e;
  }
  await write(dir, base + '.json', new TextEncoder().encode(JSON.stringify({ ...map, rules: RULES }, null, 1)));
  await library.writeMine(`roundtrips/${map.id}.json`, new TextEncoder().encode(JSON.stringify(map)));
  return { base, stereo };
}

async function write(dir, name, bytes) {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(bytes);
  await w.close();
}

// ---------- bringing it back ----------

/** Is a line's recording already its newest earlier take (so keeping it again would only add a copy)? */
async function isLatestTake(id) {
  const names = await library.rawTakes(id);
  if (!names.length) return false;
  const [a, b] = await Promise.all([library.readTake(id), library.readRawTake(id, names[0])]);
  const x = decodeWav(a).channels[0], y = decodeWav(b).channels[0];
  return x.length === y.length && fingerprint(x) === fingerprint(y);
}

async function storedMap(id) {
  try {
    return JSON.parse(new TextDecoder().decode(await library.readMine(`roundtrips/${id}.json`)));
  } catch {
    return null;
  }
}

/** Every map the app has kept, newest first. */
async function storedMaps() {
  const out = [];
  try {
    for (const name of await library.namesInMine('roundtrips')) { // this mod's round trips
      const m = await storedMap(name.replace(/\.json$/, ''));
      if (isMap(m)) out.push(m);
    }
  } catch { /* none yet */ }
  return out.sort((a, b) => (a.made < b.made ? 1 : -1));
}

async function findMap(wav, chunks, jsons, samples) {
  const inFile = mapInChunks(chunks);
  if (isMap(inFile.map)) return inFile.map;
  for (const j of jsons) if (isMap(j)) return j;
  for (const id of [inFile.id, idInName(wav.name)]) {
    const m = id && await storedMap(id);
    if (isMap(m)) return m;
  }
  const same = (await storedMaps()).filter((m) => m.total === samples);
  return same.length === 1 ? same[0] : null;
}

async function bringBack(files) {
  const wav = files.find((f) => /\.wav$/i.test(f.name));
  if (!wav) { msg('Choose the edited WAV (and, if you like, the .json saved next to it).', 'warn'); return; }
  const jsons = [];
  for (const f of files.filter((f) => /\.json$/i.test(f.name))) {
    try { jsons.push(JSON.parse(await f.text())); } catch { /* not ours */ }
  }
  // A 48 kHz file is read a line at a time (a whole cast's file can be hundreds of MB); any other rate is read whole
  // and converted to 48 kHz first.
  let lay, total, rate, seg;
  try {
    msg(`Reading ${wav.name}…`);
    lay = await wavLayout(wav);
    rate = lay.sampleRate;
    if (rate === SR) {
      total = lay.frames;
      seg = (ml) => readMonoAt(wav, lay, ml.start, ml.end);
    } else {
      const chans = await to48k(decodeWav(new Uint8Array(await wav.arrayBuffer())));
      let x = chans[0];
      if (chans.length > 1) {
        x = new Float32Array(chans[0].length);
        for (const c of chans) for (let i = 0; i < x.length; i++) x[i] += c[i] / chans.length;
      }
      total = x.length;
      seg = (ml) => Promise.resolve(x.slice(ml.start, ml.end));
    }
  } catch (e) {
    msg(`Could not read ${wav.name}: ${e.message || e}`, 'warn');
    return;
  }
  const map = await findMap(wav, lay.chunks, jsons, total);
  if (!map) {
    msg(`Hey! Studio can't tell which export ${wav.name} came from. Choose it again together with the .json that was saved next to it ` +
      '(select both files).', 'warn');
    return;
  }
  const kept = await storedMap(map.id); // what the app remembers: which lines were already brought back, and as what
  if (isMap(kept)) for (const l of map.lines) l.back = kept.lines.find((k) => k.id === l.id)?.back;
  const r = { diff: total - map.total, missing: map.lines.filter((ml) => ml.end > total).map((ml) => ml.id) };
  const byId = new Map(app.catalogue().lines.map((l) => [l.id, l]));
  const yours = app.yours();
  const found = map.lines.filter((ml) => ml.end <= total && byId.has(ml.id)).map((ml) => ({ id: ml.id, ml }));
  // each line: the same as what you have now (nothing to do), changed in the app since the export (replacing it
  // would lose that work, so ask), or ready to replace
  const same = [], changed = [], ready = [];
  let signal = working(true);
  try {
    for (const [i, sg] of found.entries()) {
      if (signal.aborted) throw cancelled();
      if (found.length > 20) msg(`Checking ${i + 1} / ${found.length}…`);
      let now = null;
      try { now = yours[sg.id] ? fingerprint((await readMono(sg.id)).x) : null; } catch { /* unreadable: treat as changed */ }
      if (now === fingerprint(await seg(sg.ml))) same.push(sg);
      else if (now === sg.ml.print || (now && now === sg.ml.back)) ready.push(sg);
      else changed.push(sg);
    }
  } catch (e) {
    msg(e.name === 'AbortError' ? 'Cancelled. Nothing was changed.' : `Could not read ${wav.name}: ${e.message || e}`, 'warn');
    return;
  } finally {
    working(false);
  }
  const content = [
    el('p', { textContent: `${wav.name} is the round trip of ${plural(map.lines.length, 'line')} for ${map.who === ALL ? 'every character' : map.who}, ` +
      `exported ${new Date(map.made).toLocaleString()}.` }),
  ];
  if (r.diff === 0) content.push(el('p', { className: 'ok', textContent: '✓ Same length as when it was exported: every line is cut at the right place.' }));
  else {
    content.push(el('p', { className: 'warn', textContent: `⚠ The file is ${fmtLen(Math.abs(r.diff) / SR)} ${r.diff > 0 ? 'longer' : 'shorter'} ` +
      `(${Math.abs(r.diff).toLocaleString()} samples) than when it was exported. Audio was inserted, deleted or stretched, so lines after that ` +
      'point will be cut in the wrong places. Best: cancel, undo that edit in your editor, and save again.' }));
    if (r.missing.length) content.push(el('p', { className: 'warn', textContent: `${plural(r.missing.length, 'line')} at the end are past the end of the file and stay as they are.` }));
  }
  if (rate !== SR) content.push(el('p', { className: 'dim small', textContent: `It was saved at ${rate} Hz; Hey! Studio converted it back to 48 kHz.` }));
  if (same.length) content.push(el('p', { className: 'dim small', textContent: `${plural(same.length, 'line')} ${same.length === 1 ? 'is' : 'are'} already the same as in the file.` }));
  let replaceChanged = null;
  if (changed.length) {
    replaceChanged = el('input', { type: 'checkbox', id: 'rt-replace-changed' });
    content.push(el('p', { className: 'warn', textContent: `${plural(changed.length, 'line')} changed here since the export (recorded again, edited or removed): ` +
      changed.slice(0, 6).map((c) => byId.get(c.id).label).join(', ') + (changed.length > 6 ? '…' : '.') }),
    el('label', { className: 'small' }, replaceChanged, ' Replace those with the edited file too (otherwise they keep what you did here)'));
  }
  const todo = () => (replaceChanged?.checked ? [...ready, ...changed] : ready);
  if (!ready.length && !changed.length) {
    await ask('Nothing to bring back', content, [['OK', null, 'primary']]);
    msg(`Nothing to bring back from ${wav.name}: every line is already the same.`);
    return;
  }
  const count = el('b');
  let goBtn = null;
  const paintCount = () => {
    count.textContent = `${plural(todo().length, 'line')} will be replaced with the edited audio.`;
    if (goBtn) goBtn.disabled = !todo().length;
  };
  paintCount();
  if (replaceChanged) replaceChanged.onchange = paintCount;
  content.push(el('p', {}, count));
  content.push(el('p', { className: 'dim small', textContent: 'Your recordings as they are now are kept in each line\'s earlier takes (Record tab), so you can go back.' }));
  const go = await ask(map.who === ALL ? "Bring back every character's lines" : `Bring back ${map.who}'s lines`, content, [['Cancel', null], [r.diff ? 'Bring back anyway' : 'Bring them back', 'go', 'primary']],
    (d) => { goBtn = d.querySelector('.primary'); paintCount(); });
  if (go !== 'go') { msg('Nothing was changed.'); return; }
  const list = todo();
  let done = 0;
  signal = working(true);
  try {
    for (const s of list) {
      if (signal.aborted) throw cancelled();
      const l = byId.get(s.id), was = yours[s.id], ml = s.ml;
      const source = was?.source ?? ml.source ?? 'recorded';
      msg(`Saving ${done + 1} / ${list.length}…`);
      const samples = await seg(ml);
      const tags = { title: l.label, artist: l.who, genre: KIND[l.kind].label, comment: l.text ?? '' };
      const bytesOut = encodeWav([samples], SR, tags, 24);
      if (source === 'recorded') {
        if (was && !(await isLatestTake(s.id))) await library.saveRawTake(s.id, await library.readTake(s.id)); // what you had, as an earlier take
        await library.saveRawTake(s.id, bytesOut);
      }
      let pk = 0;
      for (const v of samples) pk = Math.max(pk, Math.abs(v));
      await library.saveTake(s.id, bytesOut, {
        source, file: `edited: ${wav.name}`, seconds: Math.round((samples.length / SR) * 100) / 100,
        sampleRate: SR, channels: 1, peak: Math.round(pk * 1000) / 1000,
      });
      app.forget(l);
      ml.back = fingerprint(samples);
      done++;
    }
    await app.changed();
    await library.writeMine(`roundtrips/${map.id}.json`, new TextEncoder().encode(JSON.stringify(map)));
    msg(`Brought back ${plural(done, 'line')} from ${wav.name}` + (r.diff ? ' (the length had changed: listen to them on the Record tab).' : '.') +
      ' Recorded lines still go through their mix and Game fit when you build.', r.diff ? 'warn' : 'ok');
  } catch (e) {
    await app.changed();
    await library.writeMine(`roundtrips/${map.id}.json`, new TextEncoder().encode(JSON.stringify(map))).catch(() => {});
    msg(e.name === 'AbortError' ? `Cancelled after ${plural(done, 'line')}; the rest keep what they had.`
      : `Stopped after ${plural(done, 'line')}: ${e.message || e}`, 'warn');
  } finally {
    working(false);
  }
}

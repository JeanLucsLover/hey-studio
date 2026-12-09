// Setup step: read the user's own .nup and copy every English voice line (plus what mod building needs) into
// the library, with speaker and transcript for each line.
import { NupError, openNup } from './nup.js';
import { LANG, planLines, SUPPORTED_VERSION } from './catalogue.js';
import { archiveSounds, voiceUsers, VOICE_SOUNDS } from './voice-sounds.js';
import { parseBwav } from './bwav.js';
import { readMsbt, readSarc, unzstd } from './formats.js';

const TEXT_ARCHIVE = `Mals/${LANG}.Product.110.sarc.zs`;
const DICT_PACK = 'Pack/ZsDic.pack.zs';

/** Open and check a .nup without extracting anything. */
export async function inspect(src) {
  const nup = await openNup(src);
  const g = nup.game;
  return {
    nup,
    titleId: g.id,
    version: g.version,
    supported: g.version === SUPPORTED_VERSION && nup.romfs.has(TEXT_ARCHIVE),
  };
}

/**
 * @param {object} nup       from openNup / inspect
 * @param {object} opts
 *   speakers  {lines: {"<event>--<label>": character}}
 *   lib       {saveOriginal(path, bytes), saveCatalogue(obj)}
 *   onProgress(done, total, what)
 *   signal    AbortSignal
 */
export async function extract(nup, { speakers, lib, onProgress = () => {}, signal }) {
  const { lines, archives } = planLines(nup.romfs, speakers.lines);
  if (!lines.length) throw new NupError('No English voice lines found in this .nup.');
  // voice sounds kept whole inside their sound archives (voice-sounds.js)
  let inArchive = new Map(), dict = null;
  if (VOICE_SOUNDS) {
    const read = async (p) => {
      const z = await nup.read(p);
      try {
        return await unzstd(z);
      } catch {
        dict ??= readSarc(await unzstd(await nup.read(DICT_PACK))).get('zs.zsdic');
        return await unzstd(z, dict);
      }
    };
    inArchive = await archiveSounds(nup.romfs, lines, archives, read);
    const order = ['cutscene', 'callout', 'message', 'sound'];
    lines.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.id.localeCompare(b.id));
  }
  const extras = [DICT_PACK, TEXT_ARCHIVE].filter((p) => nup.romfs.has(p));
  const total = lines.length + archives.length + extras.length + 1;
  let done = 0;
  const tick = (what) => onProgress(++done, total, what);

  // Transcripts
  const texts = new Map();
  let mals = null, dicts = null;
  try {
    dicts = readSarc(await unzstd(await nup.read(DICT_PACK)));
    mals = readSarc(await unzstd(await nup.read(TEXT_ARCHIVE), dicts.get('zs.zsdic')));
    for (const src of new Set(lines.map((l) => l.textSource).filter(Boolean))) {
      if (mals.has(src)) texts.set(src, readMsbt(mals.get(src)));
    }
  } catch (e) {
    console.warn('Transcripts unavailable:', e);
  }
  tick('Reading transcripts');

  // Who uses each voice sound's voice (voice-sounds.js): from the characters' own settings, named from the game's text
  let users = {};
  if (VOICE_SOUNDS && dicts?.get('pack.zsdic')) {
    try {
      users = await voiceUsers(nup.romfs, async (p) => unzstd(await nup.read(p), dicts.get('pack.zsdic')), mals, { readSarc, readMsbt });
    } catch (e) {
      console.warn('Who uses each voice is unavailable:', e);
    }
  }

  for (const path of [...extras, ...archives]) {
    signal?.throwIfAborted();
    await lib.saveOriginal(path, await nup.read(path));
    tick(path.split('/').pop());
  }

  // Voice files, a few reads in flight at a time
  const errors = [];
  let next = 0;
  const worker = async () => {
    while (next < lines.length) {
      signal?.throwIfAborted();
      const line = lines[next++];
      try {
        const bytes = inArchive.get(line.id) ?? await nup.read(line.path);
        const info = parseBwav(bytes);
        line.codec = ['pcm', 'dsp', 'opus'][info.codec] ?? String(info.codec);
        line.channels = info.channels.length;
        line.sampleRate = info.sampleRate;
        line.samples = info.samples;
        line.seconds = Math.round((info.samples / info.sampleRate) * 100) / 100;
        line.text = line.textSource ? texts.get(line.textSource)?.get(line.label) ?? '' : line.text ?? ''; // voice sounds: what kind of sound
        await lib.saveOriginal(line.path, bytes);
      } catch (e) {
        errors.push({ id: line.id, error: String(e.message ?? e) });
        line.error = String(e.message ?? e);
      }
      tick(line.id);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));

  const catalogue = {
    format: 1,
    sounds: VOICE_SOUNDS ? 3 : 0, // 2: with the voice sounds kept inside archives; 3: and who uses each voice
    voiceUsers: users, // voice type (a sound line's scene) -> [{name?, line?}]
    game: { titleId: nup.game.id, version: nup.game.version, language: LANG, nupHash: nup.hash, nupName: nup.name },
    extractedAt: new Date().toISOString(),
    archives,
    extras,
    lines: lines.map(({ textSource: _, ...l }) => l),
    errors,
  };
  await lib.saveCatalogue(catalogue);
  return catalogue;
}

// Test helpers for running the app's modules under Deno against your own game files.
// Where your files are: an environment variable, or dev/paths.local.json (never uploaded), for example
//   { "nup": "D:/Games/Ocarina.nup", "navi": "D:/Navi mod project", "gameWavs": "D:/Navi mod project/2 Game voice lines" }
const LOCAL = (() => {
  try {
    return JSON.parse(Deno.readTextFileSync(new URL('../dev/paths.local.json', import.meta.url)));
  } catch {
    return {};
  }
})();
/** A path from the environment variable `env`, else `key` in dev/paths.local.json, else undefined. */
export const localPath = (env, key) => Deno.env.get(env) ?? LOCAL[key];

export const defaultNup = () => {
  const p = localPath('HEY_NUP', 'nup');
  if (!p) throw new Error('Set HEY_NUP to your .nup, or "nup" in dev/paths.local.json');
  return p;
};

export function defaultIdx() {
  if (Deno.env.get('HEY_IDX')) return Deno.env.get('HEY_IDX');
  const base = Deno.env.get('LOCALAPPDATA') + '/Longshot/data/versions';
  for (const v of Deno.readDirSync(base)) {
    const p = `${base}/${v.name}/builds/default/data/longshot_romfs.idx`;
    try {
      Deno.statSync(p);
      return p;
    } catch { /* next */ }
  }
  throw new Error('No longshot_romfs.idx found; set HEY_IDX');
}

export async function denoFileSource(path) {
  const f = await Deno.open(path, { read: true });
  const size = (await f.stat()).size;
  let queue = Promise.resolve();
  return {
    name: path.split(/[\\/]/).pop(),
    size,
    read(offset, length) { // seek + read must not interleave
      const job = queue.then(() => readAt(offset, length));
      queue = job.catch(() => {});
      return job;
    },
  };
  async function readAt(offset, length) {
    const buf = new Uint8Array(length);
    await f.seek(offset, Deno.SeekMode.Start);
    let got = 0;
    while (got < length) {
      const n = await f.read(buf.subarray(got));
      if (n === null) throw new Error('unexpected end of file');
      got += n;
    }
    return buf;
  }
}

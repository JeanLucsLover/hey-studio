// Your settings (the list of mods, every mix, each mod's Build mod details…) live in the web view's own storage, which
// can be wiped without your recordings: the uninstaller's "Delete application data" box does exactly that. So a copy
// is kept next to your recordings, as hey-studio/settings.json, and if the web view's storage is ever empty while that
// file exists, the settings come back from it before the app starts.

const FILE = 'settings.json';
const ours = (k) => k.startsWith('hey.');

async function folder(create) {
  return (await navigator.storage.getDirectory()).getDirectoryHandle('hey-studio', { create });
}

/** Every hey.* setting, as {key: value}. */
function snapshot() {
  const items = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && ours(k)) items[k] = localStorage.getItem(k);
  }
  return items;
}

/** Bring the settings back from the file if the web view has none (it was wiped). Returns how many came back. */
export async function restoreSettings() {
  if (Object.keys(snapshot()).length) return 0; // the web view still has them: they're the latest
  let j;
  try {
    const f = await (await (await folder(false)).getFileHandle(FILE)).getFile();
    j = JSON.parse(await f.text());
  } catch {
    return 0; // no copy (a first run), or it can't be read
  }
  let n = 0;
  for (const [k, v] of Object.entries(j?.items ?? {})) {
    if (ours(k) && typeof v === 'string') { localStorage.setItem(k, v); n++; }
  }
  return n;
}

let timer = null, writing = Promise.resolve();

function write() {
  timer = null;
  const items = snapshot();
  if (!items['hey.projects']) return; // settings this empty are never a copy worth keeping over the last good one
  const text = JSON.stringify({ savedAt: new Date().toISOString(), items });
  writing = writing.then(async () => {
    const fh = await (await folder(true)).getFileHandle(FILE, { create: true });
    const w = await fh.createWritable();
    await w.write(new TextEncoder().encode(text));
    await w.close();
  }).catch((e) => console.warn('Could not keep a copy of your settings:', e));
}

/** From now on, keep the file up to date: every change to a setting is copied there a moment later. */
export function mirrorSettings() {
  const later = () => { clearTimeout(timer); timer = setTimeout(write, 800); };
  const proto = Object.getPrototypeOf(localStorage);
  const set = proto.setItem, remove = proto.removeItem;
  proto.setItem = function (k, v) {
    set.call(this, k, v);
    if (this === localStorage && ours(String(k))) later();
  };
  proto.removeItem = function (k) {
    remove.call(this, k);
    if (this === localStorage && ours(String(k))) later();
  };
  addEventListener('pagehide', () => { if (timer) write(); });
  write(); // so the copy exists from the start
}

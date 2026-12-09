// Updates, in the installed desktop app: when it opens, ask for a newer version (src-tauri/src/update.rs reads the
// newest GitHub release's latest.json). If there is one, a bar at the top offers "Update now", which downloads the
// signed installer, installs it and reopens the app. The bar can be hidden for that version. Only the request for
// latest.json goes out: nothing about you or your mods. In a browser this does nothing.

const T = globalThis.__TAURI_INTERNALS__;
const RELEASES = 'https://github.com/JeanLucsLover/hey-studio/releases';
const HIDDEN = 'hey.updateHidden'; // the version whose bar you closed

/** Calls f with each event of this name the app sends. */
function listen(event, f) {
  return T.invoke('plugin:event|listen', { event, target: { kind: 'Any' }, handler: T.transformCallback((e) => f(e.payload)) });
}

const mb = (n) => (n / 1048576).toFixed(1) + ' MB';

/** @param {{busy?: () => string | null}} [o] busy: a reason not to close the app right now (recording…), or null. */
export async function checkForUpdate({ busy = () => null } = {}) {
  if (!T) return;
  let found;
  try {
    found = await T.invoke('update_check');
  } catch {
    return; // offline, or GitHub not answering: try again next time
  }
  if (!found || localStorage.getItem(HIDDEN) === found.version) return;
  const bar = document.getElementById('update-bar');
  const text = bar.querySelector('.ut'), go = bar.querySelector('.go'), link = bar.querySelector('a'), x = bar.querySelector('.x');
  text.textContent = `Hey! Studio ${found.version} is ready.`;
  link.href = `${RELEASES}/tag/v${found.version}`;
  link.title = found.notes ? found.notes.slice(0, 400) : `What's new in ${found.version}, on GitHub`;
  x.onclick = () => { localStorage.setItem(HIDDEN, found.version); bar.hidden = true; };
  go.onclick = async () => {
    const why = busy();
    if (why) { text.textContent = `${why} Then press Update now.`; return; }
    go.disabled = x.disabled = true;
    text.textContent = 'Downloading the update…';
    await listen('update-progress', ({ done, total }) => {
      text.textContent = total
        ? `Downloading the update… ${Math.min(100, Math.round((done / total) * 100))}% of ${mb(total)}`
        : `Downloading the update… ${mb(done)}`;
    }).catch(() => {});
    try {
      await T.invoke('update_install'); // the installer closes the app and opens the new version
      text.textContent = 'Installing… Hey! Studio will reopen by itself.';
    } catch (e) {
      text.textContent = `The update didn't work: ${e}. You can download it from GitHub instead.`;
      go.disabled = x.disabled = false;
    }
  };
  bar.hidden = false;
}

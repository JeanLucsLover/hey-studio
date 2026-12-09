// What the app is in the middle of (a build, a backup, an import…). "Update now" and switching or deleting a mod wait
// until it's done, so the app never closes or changes mod halfway through writing files.

const jobs = new Map();
const watchers = new Set();
let next = 0;
const tell = () => { for (const f of watchers) f(); };

/** Mark the app busy with `what` (e.g. 'the build'); call the returned function when it's done. */
export function begin(what) {
  const id = ++next;
  jobs.set(id, what);
  tell();
  return () => {
    if (jobs.delete(id)) tell();
  };
}

/** Run fn() as `what`, marked busy until it finishes, however it ends. */
export async function during(what, fn) {
  const end = begin(what);
  try {
    return await fn();
  } finally {
    end();
  }
}

/** The first thing still running, e.g. 'the build', or null. */
export const busyWith = () => (jobs.size ? jobs.values().next().value : null);

/** Call f whenever something starts or finishes. */
export const onBusyChange = (f) => watchers.add(f);

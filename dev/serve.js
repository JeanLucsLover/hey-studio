// Development server: serves app/ at http://localhost:8137 . Until the Tauri app exists (day 3), this is how to
// run Hey! Studio: `deno run -A dev/serve.js`, then open the address in Chrome or Edge.
// With HEY_NUP set (or "nup" in dev/paths.local.json), /dev/nup serves that file with Range support, and
// http://localhost:8137/?dev shows a button to use it, so the full flow can be tested without a file picker.
// For automated testing only (off unless set): HEY_TAKES=<folder of WAVs> lists them at /dev/takes and serves them
// at /dev/takes/<name>; HEY_OUT=<folder> accepts POST /dev/out/<path> and writes the body there.
import { localPath } from '../tests/util.js';

const PORT = Number(Deno.env.get('PORT') ?? 8137);
const APP = new URL('../app/', import.meta.url);
const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', wasm: 'application/wasm', svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon',
};
const nupPath = localPath('HEY_NUP', 'nup');

Deno.serve({ port: PORT, hostname: '127.0.0.1' }, async (req) => {
  const url = new URL(req.url);
  if (url.pathname === '/dev/nup') return nupPath ? serveRange(req, nupPath) : new Response('Set HEY_NUP', { status: 404 });
  const takes = Deno.env.get('HEY_TAKES'), out = Deno.env.get('HEY_OUT');
  if (takes && url.pathname === '/dev/takes') {
    return Response.json([...Deno.readDirSync(takes)].filter((e) => e.isFile).map((e) => e.name));
  }
  if (takes && url.pathname.startsWith('/dev/takes/')) {
    const name = decodeURIComponent(url.pathname.slice('/dev/takes/'.length));
    if (/[\\/]|\.\./.test(name)) return new Response('Forbidden', { status: 403 });
    return new Response(await Deno.readFile(`${takes}/${name}`));
  }
  if (out && req.method === 'POST' && url.pathname.startsWith('/dev/out/')) {
    const rel = decodeURIComponent(url.pathname.slice('/dev/out/'.length));
    if (rel.split('/').some((p) => p === '..' || p === '')) return new Response('Forbidden', { status: 403 });
    const dest = `${out}/${rel}`;
    await Deno.mkdir(dest.slice(0, dest.lastIndexOf('/')), { recursive: true });
    await Deno.writeFile(dest, new Uint8Array(await req.arrayBuffer()));
    return new Response('ok');
  }
  let path = decodeURIComponent(url.pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = new URL('.' + path, APP);
  if (!file.href.startsWith(APP.href)) return new Response('Forbidden', { status: 403 });
  try {
    const body = await Deno.readFile(file);
    return new Response(body, {
      headers: { 'content-type': TYPES[path.split('.').pop()] ?? 'application/octet-stream', 'cache-control': 'no-store' },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
});

async function serveRange(req, path) {
  let f;
  try {
    f = await Deno.open(path, { read: true });
  } catch {
    return new Response('No .nup at ' + path, { status: 404 });
  }
  const size = (await f.stat()).size;
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range') ?? '');
  if (req.method === 'HEAD' || !m) {
    f.close();
    return new Response(null, { headers: { 'content-length': String(size), 'accept-ranges': 'bytes' } });
  }
  const start = Number(m[1]), end = m[2] ? Number(m[2]) : size - 1;
  const buf = new Uint8Array(end - start + 1);
  await f.seek(start, Deno.SeekMode.Start);
  let got = 0;
  while (got < buf.length) {
    const n = await f.read(buf.subarray(got));
    if (n === null) break;
    got += n;
  }
  f.close();
  return new Response(buf.subarray(0, got), {
    status: 206,
    headers: { 'content-range': `bytes ${start}-${start + got - 1}/${size}`, 'content-length': String(got) },
  });
}

console.log(`Hey! Studio dev server: http://localhost:${PORT}/`);

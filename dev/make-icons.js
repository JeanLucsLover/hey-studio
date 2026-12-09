// Render src-tauri/icons/icon.svg to the app's icons: icon.png (512 px) and icon.ico (16-256 px, PNG inside).
// Each size is drawn from the SVG by Microsoft Edge (headless), so small sizes stay sharp.
//   deno run -A dev/make-icons.js
const root = new URL('../src-tauri/icons/', import.meta.url);
const svg = Deno.readTextFileSync(new URL('icon.svg', root));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9555;
const profile = await Deno.makeTempDir({ prefix: 'hey-icons-' });
const edge = new Deno.Command(EDGE, {
  args: ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank'],
  stdout: 'null', stderr: 'null',
}).spawn();

try {
  let list = null;
  for (let i = 0; i < 50 && !list; i++) {
    try { list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  const page = list.find((p) => p.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.onopen = r);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable');
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });

  const render = async (size) => {
    await send('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false });
    const html = `<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`;
    await send('Page.navigate', { url: 'data:text/html;base64,' + btoa(unescape(encodeURIComponent(html))) });
    await new Promise((r) => setTimeout(r, 300));
    const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: size, height: size, scale: 1 } });
    return Uint8Array.from(atob(shot.result.data), (c) => c.charCodeAt(0));
  };

  Deno.writeFileSync(new URL('icon.png', root), await render(512));
  const sizes = [16, 24, 32, 48, 64, 128, 256], pngs = [];
  for (const s of sizes) pngs.push(await render(s));
  // .ico: a 6-byte header, a 16-byte entry per size, then each PNG
  const head = new Uint8Array(6 + 16 * sizes.length), v = new DataView(head.buffer);
  v.setUint16(2, 1, true); v.setUint16(4, sizes.length, true);
  let off = head.length;
  sizes.forEach((s, i) => {
    const o = 6 + 16 * i;
    head[o] = s === 256 ? 0 : s; head[o + 1] = s === 256 ? 0 : s;
    v.setUint16(o + 4, 1, true); v.setUint16(o + 6, 32, true);
    v.setUint32(o + 8, pngs[i].length, true); v.setUint32(o + 12, off, true);
    off += pngs[i].length;
  });
  const ico = new Uint8Array(off);
  ico.set(head);
  let p = head.length;
  for (const png of pngs) { ico.set(png, p); p += png.length; }
  Deno.writeFileSync(new URL('icon.ico', root), ico);
  console.log(`icon.png (512 px) and icon.ico (${sizes.join(', ')} px)`);
  await send('Browser.close'); // Edge's launcher hands over to another process, so close it from inside
  ws.close();
} finally {
  try { edge.kill(); } catch { /* already gone */ }
  await new Promise((r) => setTimeout(r, 1000));
  await Deno.remove(profile, { recursive: true }).catch(() => {});
}

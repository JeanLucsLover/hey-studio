// The display at the top of each plugin's panel. Most just draw what the settings do; on the compressor you drag the
// threshold. (The EQ has its own, in eq-view.js.) De-ess shows what it did to the line you
// are listening to.
import { makeIR, SR, TYPES } from './plugins.js';

const C = { bg: '#101216', grid: '#232831', text: '#8b93a1', line: '#4cc2ff', fill: 'rgba(76,194,255,0.12)', warm: '#ffb454', bad: '#ff6b6b', knob: '#ffffff' };

function setup(cv) {
  const dpr = globalThis.devicePixelRatio || 1, r = cv.getBoundingClientRect();
  const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const g = cv.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = C.bg;
  g.fillRect(0, 0, W, H);
  g.font = Math.round(10 * dpr) + 'px Segoe UI, sans-serif';
  g.textBaseline = 'top';
  return { g, W, H, dpr };
}


function caption(g, W, dpr, text) {
  g.fillStyle = C.text;
  g.textAlign = 'right';
  g.fillText(text, W - 6 * dpr, 5 * dpr);
  g.textAlign = 'left';
}

// ---------- filters (radio) ----------

// ---------- compressor ----------

function compOut(x, p) {
  const T = p.cTh, R = p.cRa, K = p.cKn;
  let y;
  if (2 * (x - T) < -K) y = x;
  else if (K > 0 && 2 * Math.abs(x - T) <= K) y = x + ((1 / R - 1) * (x - T + K / 2) ** 2) / (2 * K);
  else y = T + (x - T) / R;
  return y + p.cMk;
}

function drawComp(cv, p) {
  const { g, W, H, dpr } = setup(cv);
  const lo = -60, X = (d) => ((d - lo) / -lo) * W, Y = (d) => H - ((d - lo) / -lo) * H;
  g.strokeStyle = C.grid;
  g.fillStyle = C.text;
  for (let d = lo; d <= 0; d += 10) {
    g.beginPath(); g.moveTo(X(d) + 0.5, 0); g.lineTo(X(d) + 0.5, H); g.stroke();
    g.beginPath(); g.moveTo(0, Y(d) + 0.5); g.lineTo(W, Y(d) + 0.5); g.stroke();
    g.fillText(String(d), X(d) + 3 * dpr, H - 13 * dpr);
  }
  g.setLineDash([4 * dpr, 4 * dpr]);
  g.strokeStyle = '#3a4150';
  g.beginPath(); g.moveTo(X(lo), Y(lo)); g.lineTo(X(0), Y(0)); g.stroke();
  g.setLineDash([]);
  g.strokeStyle = C.line;
  g.lineWidth = 2;
  g.beginPath();
  for (let i = 0; i <= W; i++) { const d = lo + (i / W) * -lo, y = Y(compOut(d, p)); if (i) g.lineTo(i, y); else g.moveTo(i, y); }
  g.stroke();
  g.lineWidth = 1;
  const tx = X(p.cTh);
  g.strokeStyle = C.warm;
  g.beginPath(); g.moveTo(tx + 0.5, 0); g.lineTo(tx + 0.5, H); g.stroke();
  g.beginPath(); g.arc(tx, Y(compOut(p.cTh, p)), 5 * dpr, 0, Math.PI * 2); g.fillStyle = C.warm; g.fill();
  caption(g, W, dpr, `in → out (dB) · drag the threshold`);
  return { tx, X, lo, W };
}

// ---------- the others ----------

function drawTrace(cv, trace, maxDb, what) {
  const { g, W, H, dpr } = setup(cv);
  g.fillStyle = C.text;
  if (!trace?.length) {
    g.textAlign = 'center';
    g.fillText(`Listen to a line to see where it ${what}`, W / 2, H / 2 - 6 * dpr);
    g.textAlign = 'left';
    return;
  }
  const top = Math.max(3, maxDb);
  let most = 0;
  g.fillStyle = C.warm;
  for (let x = 0; x < W; x++) {
    const a = Math.floor((x / W) * trace.length), b = Math.max(a + 1, Math.floor(((x + 1) / W) * trace.length));
    let v = 0;
    for (let i = a; i < b && i < trace.length; i++) if (trace[i] > v) v = trace[i];
    most = Math.max(most, v);
    if (v > 0.05) g.fillRect(x, 0, 1, (Math.min(v, top) / top) * (H - 16 * dpr));
  }
  g.fillStyle = C.text;
  g.fillText(`${what}: up to ${most.toFixed(1)} dB over the line`, 6 * dpr, H - 14 * dpr);
}

function drawIR(cv, p) {
  const { g, W, H, dpr } = setup(cv);
  const ir = makeIR(p.rvRT, p.rvPre, p.rvDamp), T = 4.2, wet = Math.pow(10, p.rvWet / 20);
  g.strokeStyle = C.grid;
  g.fillStyle = C.text;
  for (let t = 0; t <= 4; t++) {
    const x = Math.round((t / T) * W) + 0.5;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
    g.fillText(t + ' s', x + 3 * dpr, H - 13 * dpr);
  }
  let pk = 0;
  for (let i = 0; i < ir.length; i++) pk = Math.max(pk, Math.abs(ir[i]));
  g.fillStyle = C.line;
  const spx = (T * SR) / W, base = H - 18 * dpr;
  for (let x = 0; x < W; x++) {
    const a = Math.floor(x * spx), b = Math.min(ir.length, Math.floor((x + 1) * spx));
    if (a >= ir.length) break;
    let v = 0;
    for (let i = a; i < b; i++) v = Math.max(v, Math.abs(ir[i]));
    const h = (v / pk) * base * (0.35 + 0.65 * Math.min(1, wet * 3));
    g.fillRect(x, base - h, 1, h);
  }
  g.fillStyle = C.warm;
  g.fillRect(0, 0, 2 * dpr, base);
  caption(g, W, dpr, `dry voice, then the room for ${p.rvRT.toFixed(2)} s`);
}

/**
 * Draw a plugin's display into a canvas, and make it draggable where that makes sense.
 * @param {(k: string, v: number, done?: boolean) => void} set  change a setting (done = drag finished)
 * @returns {() => void} redraw (after the settings changed)
 */
export function mountView(cv, mod, { set, traceOf }) {
  let hit = null; // what the last draw made draggable
  const draw = () => {
    const p = mod.p;
    if (mod.type === 'comp') hit = { comp: drawComp(cv, p) };
    else if (mod.type === 'deess') drawTrace(cv, traceOf(mod.id), p.range, 'softened the "s" sounds');
    else if (mod.type === 'reverb') drawIR(cv, p);
  };
  const pos = (e) => {
    const r = cv.getBoundingClientRect(), dpr = globalThis.devicePixelRatio || 1;
    return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr };
  };
  const range = (k) => TYPES[mod.type].params.find((s) => s.k === k);
  const clamp = (k, v) => { const s = range(k); return Math.min(s.max, Math.max(s.min, Math.round(v / s.step) * s.step)); };
  let drag = null;
  cv.onpointerdown = (e) => {
    if (hit?.comp) {
      drag = { comp: true };
      const { x } = pos(e);
      set('cTh', clamp('cTh', hit.comp.lo + (x / hit.comp.W) * -hit.comp.lo));
    } else return;
    cv.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  cv.onpointermove = (e) => {
    if (!drag) {
      cv.style.cursor = hit?.comp ? 'grab' : 'default';
      return;
    }
    const { x } = pos(e);
    set('cTh', clamp('cTh', hit.comp.lo + (x / hit.comp.W) * -hit.comp.lo));
  };
  cv.onpointerup = () => {
    if (drag) set(null, null, true);
    drag = null;
  };
  draw();
  return draw;
}

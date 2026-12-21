// Turns the laid-out word spans into pen strokes in page coordinates
// (CSS px, y down, origin at the document's top-left). The same strokes feed
// the canvas (with stroke-by-stroke animation) and the SVG plotter export.

import { mulberry32, hashString } from '../ink/placeholder.js';
import { INS_SCALE, inkSlot } from '../editor/editor.js';


export function composePage({ doc, getInk, unitPx, asc, correction = null }) {
  const origin = doc.getBoundingClientRect();
  const words = [];
  for (const span of doc.querySelectorAll('.w')) {
    const rect = span.getClientRects()[0];
    if (!rect) continue;
    const slot = inkSlot(span);
    const ink = getInk(span.textContent, +span.dataset.seed, slot);
    words.push({
      span, ink,
      uid: slot,
      state: span.dataset.state || 'eq',
      run: span.dataset.run,
      x: rect.left - origin.left,
      base: rect.top - origin.top + asc,
    });
  }

  const place = (ink, x, base, scale) =>
    smoothInk(ink).map((s) => s.map(([u, v]) => [x + u * unitPx * scale, base - v * unitPx * scale]));
  const raise = unitPx * 0.95;
  const runEndX = (run) => { const l = run[run.length - 1]; return l.x + (l.ink ? l.ink.advance * unitPx : 20); };

  // Layers, bottom to top (and so in writing order): traces of deleted words
  // and whatever covers them, which are part of the paper now; then the
  // writing, with crossed-out words struck through and corrections above.
  const traces = [], covers = [], writing = [], marks = [];

  for (const w of words) {
    if (!w.ink || w.state !== 'del') continue;
    traces.push({ id: w.uid, sig: `${w.ink.key}|del`, kind: correction === 'erase' ? 'trace' : 'word', deleted: true, strokes: place(w.ink, w.x, w.base, 1) });
  }
  if (correction === 'whiteout') {
    const placed = new Map(traces.map((t) => [t.id, t.strokes]));
    for (const run of groupRuns(words, (w) => w.state === 'del', unitPx)) {
      const first = run[0];
      // cover every bit of ink the deleted words put down, tails and all
      let x0 = first.x, x1 = runEndX(run), top = first.base - 0.8 * unitPx, bottom = first.base + 0.15 * unitPx;
      for (const w of run) for (const st of placed.get(w.uid) || []) for (const [x, y] of st) {
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      const pad = unitPx * 0.16;
      covers.push({ id: `patch:${first.uid}`, sig: `patch|${run.length}`, kind: 'patch', deleted: true, strokes: [],
        fill: blob(x0 - pad, top - pad, x1 + pad, bottom + pad, first.uid, unitPx) });
    }
  }

  for (const w of words) {
    if (!w.ink || w.state === 'del') continue;
    const ins = w.state === 'ins';
    writing.push({ id: w.uid, sig: `${w.ink.key}|${w.state}`, kind: ins ? 'note' : 'word',
      strokes: place(w.ink, w.x, ins ? w.base - raise : w.base, ins ? INS_SCALE : 1) });
  }
  // one strike-through per run of crossed-out words on a line
  for (const run of groupRuns(words, (w) => w.state === 'struck', unitPx)) {
    const first = run[0];
    const x0 = first.x - unitPx * 0.08, x1 = runEndX(run) + unitPx * 0.08;
    const y = first.base - unitPx * 0.27;
    marks.push({ id: `strike:${first.uid}`, sig: `strike|${run.length}`, kind: 'mark', strokes: [wobblyLine(x0, y + 1.5, x1, y - 1.5, first.uid, unitPx)] });
  }
  // a caret under the start of each correction
  const marked = new Set();
  for (const run of groupRuns(words, (w) => w.state === 'ins', unitPx)) {
    const first = run[0];
    if (marked.has(first.run)) continue; // only where a correction starts, not where it wraps
    marked.add(first.run);
    marks.push({ id: `caret:${first.uid}`, sig: 'caret', kind: 'mark', strokes: [caretMark(first.x - unitPx * 0.15, first.base, unitPx)] });
  }
  return [...traces, ...covers, ...writing, ...marks];
}

/** Runs of words matching `pred` that sit next to each other on one line. */
/**
 * PenGPT gives a point every few hundredths of a unit; joined with straight
 * lines, curves show corners once the writing is large. Pass a centripetal
 * Catmull-Rom spline through the points instead (it goes through every point
 * and doesn't overshoot into loops), sampled finely enough for any size.
 * Cached on the ink, since a word's ink never changes.
 */
const STEP = 0.025; // units between samples: about 1px at extra large
export function smoothInk(ink) {
  if (ink.smooth) return ink.smooth;
  ink.smooth = ink.strokes.map((s) => {
    if (s.length < 3) return s;
    const out = [s[0]];
    for (let i = 0; i < s.length - 1; i++) {
      const p0 = s[Math.max(0, i - 1)], p1 = s[i], p2 = s[i + 1], p3 = s[Math.min(s.length - 1, i + 2)];
      const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      const n = Math.min(16, Math.ceil(len / STEP));
      for (let k = 1; k < n; k++) out.push(catmullRom(p0, p1, p2, p3, k / n));
      out.push(p2);
    }
    return out;
  });
  return ink.smooth;
}

function catmullRom(p0, p1, p2, p3, t) {
  const d = (a, b) => Math.max(1e-6, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
  const t1 = d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
  const u = t1 + (t2 - t1) * t;
  const lerp = (a, b, ta, tb) => {
    const w = (u - ta) / (tb - ta || 1e-6);
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
  };
  const A1 = lerp(p0, p1, 0, t1), A2 = lerp(p1, p2, t1, t2), A3 = lerp(p2, p3, t2, t3);
  const B1 = lerp(A1, A2, 0, t2), B2 = lerp(A2, A3, t1, t3);
  return lerp(B1, B2, t1, t2);
}

function groupRuns(words, pred, unitPx = 26) {
  const runs = [];
  let cur = null;
  const next = (p, w) => {
    const end = p.x + (p.ink ? p.ink.advance * unitPx * (p.state === 'ins' ? INS_SCALE : 1) : 20);
    return Math.abs(p.base - w.base) < 2 && w.x > p.x && w.x - end < unitPx * 0.9;
  };
  for (const w of words) {
    if (pred(w) && cur && next(cur[cur.length - 1], w)) cur.push(w);
    else if (pred(w)) { cur = [w]; runs.push(cur); }
    else cur = null;
  }
  return runs;
}

function wobblyLine(x0, y0, x1, y1, seedStr, unitPx) {
  const rng = mulberry32(hashString(seedStr));
  const n = Math.max(2, Math.round((x1 - x0) / 7));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t + (rng() - 0.5) * unitPx * 0.05]);
  }
  return pts;
}

/** A white-out patch: a rounded blob with a slightly uneven edge. */
function blob(x0, y0, x1, y1, seedStr, unitPx) {
  const rng = mulberry32(hashString('blob' + seedStr));
  // a little larger than the box, since the rounded corners cut into it
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = ((x1 - x0) / 2) * 1.08 + 2, ry = ((y1 - y0) / 2) * 1.14;
  const pts = [];
  const n = 48;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    // a squarish superellipse, so long words get a brush-stroke shape
    const c = Math.cos(a), s = Math.sin(a);
    const ex = Math.sign(c) * Math.abs(c) ** 0.35, ey = Math.sign(s) * Math.abs(s) ** 0.5;
    const wob = 1 + rng() * 0.05;
    pts.push([cx + ex * rx * wob + (rng() - 0.5) * unitPx * 0.03, cy + ey * ry * wob]);
  }
  return pts;
}

function caretMark(x, base, unitPx) {
  const h = unitPx * 0.32, w = unitPx * 0.16;
  return [[x - w, base + h * 0.55], [x, base - h * 0.45], [x + w, base + h * 0.55]];
}

// ---------- drawing ----------

export function strokeLength(s) {
  let L = 0;
  for (let i = 1; i < s.length; i++) L += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
  return L;
}

/** Draw an item's strokes, revealing only the first `t` (0..1) of its path. */
export function drawItem(ctx, item, t) {
  if (t <= 0) return;
  const lens = item.lens || (item.lens = item.strokes.map(strokeLength));
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  let budget = t >= 1 ? Infinity : t * total;
  ctx.beginPath();
  for (let k = 0; k < item.strokes.length && budget > 0; k++) {
    const s = item.strokes[k];
    if (s.length === 0) continue;
    ctx.moveTo(s[0][0], s[0][1]);
    if (s.length === 1) ctx.lineTo(s[0][0] + 0.01, s[0][1]);
    for (let i = 1; i < s.length; i++) {
      const seg = Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
      if (seg > budget) {
        const f = budget / seg;
        ctx.lineTo(s[i - 1][0] + (s[i][0] - s[i - 1][0]) * f, s[i - 1][1] + (s[i][1] - s[i - 1][1]) * f);
        budget = 0;
        break;
      }
      budget -= seg;
      ctx.lineTo(s[i][0], s[i][1]);
    }
    if (lens[k] < 0.5) budget -= 0.5; // dots
  }
  ctx.stroke();
}

/**
 * Tracks when each item started being written, so words animate once when
 * they appear or change, and new words queue one after another.
 */
export class Animator {
  constructor({ speed = 0.9, overlap = 0.55 } = {}) {
    this.speed = speed; // px of pen travel per ms
    this.overlap = overlap;
    this.state = new Map(); // id -> {sig, born, dur}
    this.queueEnd = 0;
    this.enabled = true;
  }

  progress(item, now) {
    let st = this.state.get(item.id);
    if (!st || st.sig !== item.sig) {
      const lens = item.lens || (item.lens = item.strokes.map(strokeLength));
      const total = lens.reduce((a, b) => a + b, 0);
      const dur = this.enabled ? Math.min(900, 60 + total / this.speed) : 0;
      const born = Math.max(now, this.queueEnd);
      this.queueEnd = born + dur * (1 - this.overlap);
      st = { sig: item.sig, born, dur };
      this.state.set(item.id, st);
    }
    return st.dur ? Math.min(1, Math.max(0, (now - st.born) / st.dur)) : 1;
  }

  finishAll() { for (const st of this.state.values()) st.born = -1e9; this.queueEnd = 0; }
}

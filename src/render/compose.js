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
    ink.strokes.map((s) => s.map(([u, v]) => [x + u * unitPx * scale, base - v * unitPx * scale]));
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
    for (const run of groupRuns(words, (w) => w.state === 'del', unitPx)) {
      const first = run[0];
      const x0 = first.x - unitPx * 0.14, x1 = runEndX(run) + unitPx * 0.14;
      // cover every ascender and descender of the deleted words
      let top = 0.8, bottom = 0.15;
      for (const w of run) if (w.ink) { top = Math.max(top, w.ink.bbox.y1); bottom = Math.max(bottom, -w.ink.bbox.y0); }
      covers.push({ id: `patch:${first.uid}`, sig: `patch|${run.length}`, kind: 'patch', deleted: true, strokes: [],
        fill: blob(x0, first.base - (top + 0.12) * unitPx, x1, first.base + (bottom + 0.12) * unitPx, first.uid, unitPx) });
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
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  const pts = [];
  const n = 48;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    // a squarish superellipse, so long words get a brush-stroke shape
    const c = Math.cos(a), s = Math.sin(a);
    const ex = Math.sign(c) * Math.abs(c) ** 0.35, ey = Math.sign(s) * Math.abs(s) ** 0.5;
    const wob = 1 + (rng() - 0.5) * 0.06;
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

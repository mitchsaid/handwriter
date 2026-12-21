// Turns the laid-out word spans into pen strokes in page coordinates
// (CSS px, y down, origin at the document's top-left). The same strokes feed
// the canvas (with stroke-by-stroke animation) and the SVG plotter export.

import { mulberry32, hashString } from '../ink/placeholder.js';
import { INS_SCALE } from '../editor/editor.js';

const NOTE_SCALE = 0.6;
const MARK_SCALE = 0.5;

export function composePage({ doc, getInk, unitPx, asc, marginLeft, marginRight }) {
  const origin = doc.getBoundingClientRect();
  const items = [];
  const words = [];
  for (const span of doc.querySelectorAll('.w')) {
    const rect = span.getClientRects()[0];
    if (!rect) continue;
    const ink = getInk(span.textContent, +span.dataset.seed);
    words.push({
      span, ink,
      uid: span.dataset.uid,
      state: span.dataset.state || 'eq',
      run: span.dataset.run,
      x: rect.left - origin.left,
      base: rect.top - origin.top + asc,
    });
  }

  const place = (ink, x, base, scale) =>
    ink.strokes.map((s) => s.map(([u, v]) => [x + u * unitPx * scale, base - v * unitPx * scale]));

  const raise = unitPx * 0.95;

  // words
  for (const w of words) {
    if (!w.ink || w.state === 'margin') continue;
    const scale = w.state === 'ins' ? INS_SCALE : 1;
    const base = w.state === 'ins' ? w.base - raise : w.base;
    items.push({ id: w.uid, sig: `${w.span.textContent}|${w.span.dataset.seed}|${w.state}`, kind: 'word', strokes: place(w.ink, w.x, base, scale) });
  }

  // strike-throughs: one stroke per run of deleted words on the same line
  for (const run of groupRuns(words, (w) => w.state === 'del')) {
    const first = run[0], last = run[run.length - 1];
    const x0 = first.x - unitPx * 0.08;
    const x1 = last.x + (last.ink ? last.ink.advance * unitPx : 20) + unitPx * 0.08;
    const y = first.base - unitPx * 0.27;
    items.push({ id: `strike:${first.uid}`, sig: `strike|${run.length}`, kind: 'mark', strokes: [wobblyLine(x0, y + 1.5, x1, y - 1.5, first.uid, unitPx)] });
  }

  // caret marks under inline insertions
  const marked = new Set();
  for (const run of groupRuns(words, (w) => w.state === 'ins')) {
    const first = run[0];
    if (marked.has(first.run)) continue; // only at the start of a run that wraps lines
    marked.add(first.run);
    const prevDel = words[words.indexOf(first) - 1];
    const x = prevDel && prevDel.state === 'del' && Math.abs(prevDel.base - first.base) < 2 ? first.x - unitPx * 0.15 : first.x - unitPx * 0.12;
    items.push({ id: `caret:${first.uid}`, sig: 'caret', kind: 'mark', strokes: [caretMark(x, first.base, unitPx)] });
  }

  // margin notes for long insertions
  let n = 0;
  let noteY = -Infinity;
  const noteWidth = marginRight - marginLeft;
  const lineGap = unitPx * 1.2 * NOTE_SCALE + 6;
  const byRun = new Map();
  for (const w of words) if (w.state === 'margin') {
    if (!byRun.has(w.run)) byRun.set(w.run, []);
    byRun.get(w.run).push(w);
  }
  for (const run of byRun.values()) {
    n++;
    const first = run[0];
    const label = String(n);
    const labelInk = getInk(label + ')', 0);
    // inline marker: a caret with the note number above it
    items.push({ id: `mcaret:${first.uid}`, sig: 'caret', kind: 'mark', strokes: [caretMark(first.x - unitPx * 0.05, first.base, unitPx)] });
    const markInk = getInk(label, 0);
    if (markInk) items.push({ id: `mlabel:${first.uid}`, sig: label, kind: 'mark', strokes: place(markInk, first.x - unitPx * 0.12, first.base - raise * 0.75, MARK_SCALE) });
    // the note itself, wrapped inside the margin column
    let y = Math.max(first.base, noteY + lineGap);
    let x = marginLeft;
    if (labelInk) {
      items.push({ id: `mnum:${first.uid}`, sig: label, kind: 'note', strokes: place(labelInk, x, y, NOTE_SCALE) });
      x += labelInk.advance * unitPx * NOTE_SCALE + 6;
    }
    const indent = x;
    for (const w of run) {
      if (!w.ink) continue;
      const wpx = w.ink.advance * unitPx * NOTE_SCALE;
      if (x > indent && x + wpx > marginLeft + noteWidth) { x = indent; y += lineGap; }
      items.push({ id: `note:${w.uid}`, sig: `${w.span.textContent}|${w.span.dataset.seed}`, kind: 'note', strokes: place(w.ink, x, y, NOTE_SCALE) });
      x += wpx + unitPx * 0.3 * NOTE_SCALE;
    }
    noteY = y;
  }
  return items;
}

function groupRuns(words, pred) {
  const runs = [];
  let cur = null;
  for (const w of words) {
    if (pred(w) && cur && Math.abs(cur[cur.length - 1].base - w.base) < 2) cur.push(w);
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

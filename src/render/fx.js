// Pen effects drawn per stroke with Canvas 2D, used by both renderers:
//   - width that varies along the stroke: thinner on fast straight runs,
//     thicker where the pen slows into a curve, tapered at the ends
//   - ink pooling where the pen lands and lifts
//   - blots where the pen pauses at a sharp turn, and now and then where it
//     rests before a stroke
// How much of each a pen shows comes from its entry in materials.js.
// Everything is seeded from the item, so a word looks the same every frame.

import { mulberry32, hashString } from '../ink/placeholder.js';
import { strokeLength } from './compose.js';

const BUCKETS = 7;

const DEFAULT_PEN = { widthVar: 1, taper: 0.45, pool: 1, blots: 1 };

function prepare(item, weight, pen) {
  if (item.fx && item.fx.weight === weight && item.fx.pen === pen) return item.fx;
  const rng = mulberry32(hashString(item.id + '|' + (item.sig || '')));
  const strokes = item.strokes.map((s) => {
    const n = s.length;
    const widths = new Float32Array(n);
    const blots = [];
    // slow, low-frequency pressure wander for this stroke
    const phase = rng() * 6.28, freq = 0.02 + rng() * 0.03, amp = 0.08 + rng() * 0.08;
    let along = 0;
    for (let i = 0; i < n; i++) {
      if (i) along += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
      // turning angle at this point: the pen slows down to turn
      let turn = 0;
      if (i > 0 && i < n - 1) {
        const ax = s[i][0] - s[i - 1][0], ay = s[i][1] - s[i - 1][1];
        const bx = s[i + 1][0] - s[i][0], by = s[i + 1][1] - s[i][1];
        const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
        if (la > 1e-6 && lb > 1e-6) turn = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
        if (turn > 1.9 && rng() < 0.5 * pen.blots) blots.push({ i, r: 0.62 + rng() * 0.25 });
      }
      const slow = Math.min(1, turn / 1.2);
      widths[i] = 1 + pen.widthVar * (0.32 * slow + amp * Math.sin(phase + along * freq));
    }
    // smooth, then taper the first and last few pixels
    const sm = Float32Array.from(widths, (w, i) => (widths[Math.max(0, i - 1)] + w * 2 + widths[Math.min(n - 1, i + 1)]) / 4);
    const L = strokeLength(s);
    let d = 0;
    for (let i = 0; i < n; i++) {
      if (i) d += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
      const ends = Math.min(d, L - d);
      sm[i] *= 1 - pen.taper + pen.taper * Math.min(1, ends / 3.5);
    }
    const restBlot = L > 6 && rng() < 0.045 * pen.blots ? 1.25 + rng() * 0.5 : 0;
    const pool = (a) => (pen.pool ? 0.5 + pen.pool * (a - 0.5) : 0);
    return { widths: sm, blots, restBlot, startPool: pool(0.55 + rng() * 0.2), endPool: pool(0.45 + rng() * 0.2) };
  });
  item.fx = { weight, pen, strokes };
  return item.fx;
}

/** Like drawItem, with pen effects. `t` reveals the first fraction of the path. */
export function drawItemFx(ctx, item, t, weight, pen = DEFAULT_PEN) {
  if (t <= 0) return;
  const fx = prepare(item, weight, pen);
  const lens = item.lens || (item.lens = item.strokes.map(strokeLength));
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  let budget = t >= 1 ? Infinity : t * total;
  const paths = Array.from({ length: BUCKETS }, () => new Path2D());
  const dots = new Path2D();
  const bucketOf = (w) => Math.max(0, Math.min(BUCKETS - 1, Math.round(((w - 0.5) / 1.0) * (BUCKETS - 1))));
  const dot = (x, y, r) => { dots.moveTo(x + r, y); dots.arc(x, y, r, 0, Math.PI * 2); };

  for (let k = 0; k < item.strokes.length && budget > 0; k++) {
    const s = item.strokes[k], f = fx.strokes[k];
    if (!s.length) continue;
    if (s.length === 1 || lens[k] < 0.5) { dot(s[0][0], s[0][1], weight * 0.7); budget -= 0.5; continue; }
    if (f.restBlot) dot(s[0][0], s[0][1], weight * f.restBlot);
    if (f.startPool) dot(s[0][0], s[0][1], weight * f.startPool);
    let i = 1;
    for (; i < s.length; i++) {
      const seg = Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
      let x = s[i][0], y = s[i][1];
      const cut = seg > budget;
      if (cut) { const r = budget / seg; x = s[i - 1][0] + (x - s[i - 1][0]) * r; y = s[i - 1][1] + (y - s[i - 1][1]) * r; }
      const p = paths[bucketOf((f.widths[i - 1] + f.widths[i]) / 2)];
      p.moveTo(s[i - 1][0], s[i - 1][1]);
      p.lineTo(x, y);
      budget -= seg;
      if (cut) break;
    }
    if (i >= s.length && f.endPool) dot(s[s.length - 1][0], s[s.length - 1][1], weight * f.endPool);
    for (const b of f.blots) if (b.i < i) dot(s[b.i][0], s[b.i][1], weight * b.r);
  }
  for (let b = 0; b < BUCKETS; b++) {
    ctx.lineWidth = weight * (0.5 + (b / (BUCKETS - 1)) * 1.0);
    ctx.stroke(paths[b]);
  }
  ctx.fill(dots);
}

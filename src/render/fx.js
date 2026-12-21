// Pen effects drawn per stroke with Canvas 2D, used by both renderers.
//
// Each stroke is filled as one outline whose width varies along it:
//   - with the nib's angle (fountain and chisel markers make thick and thin
//     strokes depending on direction), with pressure wander, and thicker
//     where the pen slows into a turn
//   - a small pool where the pen lands, and an exit that thins out instead of
//     ending in a dot
//   - strokes are a little translucent, so where they cross the ink doubles up
//     and reads darker, as real ink does
//   - now and then a dry streak, where the nib ran short of ink
//   - the odd blot at a sharp turn on wet pens
// How much of each comes from the pen's settings (see materials.js:
// effectivePen). Everything is seeded from the item, so a word looks the same
// every frame.

import { mulberry32, hashString } from '../ink/placeholder.js';
import { strokeLength } from './compose.js';

const DEFAULT_PEN = { widthVar: 1, taper: 0.45, pool: 1, blots: 1, nib: 0, angle: 40, alpha: 0.9, streaks: 0, pooling: 0 };

function prepare(item, weight, pen) {
  if (item.fx && item.fx.weight === weight && item.fx.pen === pen) return item.fx;
  const rng = mulberry32(hashString(item.id + '|' + (item.sig || '')));
  const phi = (pen.angle * Math.PI) / 180;
  // keep the average width the same whatever the nib contrast
  const nibNorm = 1 / (1 - pen.nib + pen.nib * 0.73);
  const strokes = item.strokes.map((s) => {
    const n = s.length;
    const w = new Float32Array(n);
    const nx = new Float32Array(n), ny = new Float32Array(n);
    const blots = [], pools = [];
    const phase = rng() * 6.28, freq = 0.02 + rng() * 0.03, amp = 0.08 + rng() * 0.08;
    let along = 0;
    for (let i = 0; i < n; i++) {
      if (i) along += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
      const a = s[Math.max(0, i - 1)], b = s[Math.min(n - 1, i + 1)];
      let tx = b[0] - a[0], ty = b[1] - a[1];
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl; ty /= tl;
      nx[i] = -ty; ny[i] = tx;
      // turning angle: the pen slows down to turn
      let turn = 0;
      if (i > 0 && i < n - 1) {
        const ax = s[i][0] - s[i - 1][0], ay = s[i][1] - s[i - 1][1];
        const bx = s[i + 1][0] - s[i][0], by = s[i + 1][1] - s[i][1];
        const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
        if (la > 1e-6 && lb > 1e-6) turn = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
        if (turn > 1.9 && rng() < 0.35 * pen.blots) blots.push({ i, r: 0.5 + rng() * 0.2 });
        if (turn > 1.3 && (!pools.length || i - pools[pools.length - 1] > 2)) pools.push(i);
      }
      const slow = Math.min(1, turn / 1.2);
      // nib: broad across its edge, thin along it (screen y is down, so flip)
      const dir = Math.atan2(-ty, tx);
      const nib = (1 - pen.nib + pen.nib * (0.25 + 0.75 * Math.abs(Math.sin(dir - phi)))) * nibNorm;
      w[i] = nib * (1 + pen.widthVar * (0.28 * slow + amp * Math.sin(phase + along * freq)));
    }
    // smooth, then shape the ends: a short entry taper and a longer, thinner exit
    const sm = Float32Array.from(w, (v, i) => (w[Math.max(0, i - 1)] + v * 2 + w[Math.min(n - 1, i + 1)]) / 4);
    const L = strokeLength(s);
    let d = 0;
    for (let i = 0; i < n; i++) {
      if (i) d += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
      const enter = Math.min(1, d / 2.5), exit = Math.min(1, (L - d) / 6);
      sm[i] *= Math.min(1 - pen.taper + pen.taper * enter, Math.max(0.18, 1 - pen.taper * 1.35 + pen.taper * 1.35 * exit));
    }
    const lens = new Float32Array(n);
    for (let i = 1; i < n; i++) lens[i] = lens[i - 1] + Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
    // a dry streak along part of a longer stroke
    let streak = null;
    if (L > 14 && rng() < pen.streaks) {
      const t0 = rng() * 0.5;
      const lines = 2 + Math.floor(rng() * 3);
      streak = { from: t0 * L, to: (t0 + 0.25 + rng() * 0.4) * L, k: Array.from({ length: lines }, () => (rng() - 0.5) * 1.1) };
    }
    const restBlot = L > 6 && rng() < 0.03 * pen.blots ? 0.85 + rng() * 0.3 : 0;
    return { w: sm, nx, ny, lens, L, blots, pools, restBlot, streak, pool: pen.pool ? 1 + 0.35 * pen.pool * (0.7 + rng() * 0.6) : 0 };
  });
  item.fx = { weight, pen, strokes };
  return item.fx;
}

/** Like drawItem, with pen effects. `t` reveals the first fraction of the path. */
export function drawItemFx(ctx, item, t, weight, pen = DEFAULT_PEN) {
  if (t <= 0) return;
  const fx = prepare(item, weight, pen);
  const total = fx.strokes.reduce((a, f) => a + f.L, 0) || 1;
  let budget = t >= 1 ? Infinity : t * total;
  const base = ctx.globalAlpha;
  const half = weight / 2;
  for (let k = 0; k < item.strokes.length && budget > 0; k++) {
    const s = item.strokes[k], f = fx.strokes[k];
    if (!s.length) continue;
    ctx.globalAlpha = base * pen.alpha;
    if (s.length === 1 || f.L < 0.5) {
      const p = new Path2D();
      p.arc(s[0][0], s[0][1], half * 1.1, 0, Math.PI * 2);
      ctx.fill(p);
      budget -= 0.5;
      continue;
    }
    // how far along this stroke the reveal has got
    const upto = Math.min(f.L, budget);
    budget -= f.L;
    let m = 1;
    while (m < s.length - 1 && f.lens[m] < upto) m++;
    const seg = f.lens[m] - f.lens[m - 1] || 1;
    const r = Math.max(0, Math.min(1, (upto - f.lens[m - 1]) / seg));
    const at = (i, side) => [s[i][0] + side * f.nx[i] * f.w[i] * half, s[i][1] + side * f.ny[i] * f.w[i] * half];
    const lerp = (p, q) => [p[0] + (q[0] - p[0]) * r, p[1] + (q[1] - p[1]) * r];
    // The stroke is a union of quads (one per segment) and discs (at each
    // point, which round the joins). Every piece winds the same way, so the
    // nonzero fill unites them: no holes where a loop folds back on itself,
    // and the stroke's own overlaps don't darken, only other strokes' do.
    const path = new Path2D();
    const disc = (x, y, rad) => { if (rad > 0.05) { path.moveTo(x + rad, y); path.arc(x, y, rad, 0, Math.PI * 2, false); } };
    const quad = (a, b, c, d) => {
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]) + (c[0] - a[0]) * (d[1] - a[1]) - (d[0] - a[0]) * (c[1] - a[1]);
      const pts = area >= 0 ? [a, b, c, d] : [d, c, b, a];
      path.moveTo(...pts[0]); path.lineTo(...pts[1]); path.lineTo(...pts[2]); path.lineTo(...pts[3]); path.closePath();
    };
    let pl = at(0, 1), pr = at(0, -1);
    for (let i = 1; i <= m; i++) {
      const last = i === m;
      const l = last ? lerp(at(m - 1, 1), at(m, 1)) : at(i, 1);
      const rr = last ? lerp(at(m - 1, -1), at(m, -1)) : at(i, -1);
      quad(pl, l, rr, pr);
      const cx = (l[0] + rr[0]) / 2, cy = (l[1] + rr[1]) / 2;
      disc(cx, cy, Math.hypot(l[0] - rr[0], l[1] - rr[1]) / 2);
      pl = l; pr = rr;
    }
    // where the pen lands: round, with a little pool on wet pens
    disc(s[0][0], s[0][1], f.w[0] * half * (f.pool || 1));
    if (f.restBlot) disc(s[0][0], s[0][1], weight * f.restBlot);
    for (const b of f.blots) if (b.i < m) disc(s[b.i][0], s[b.i][1], weight * b.r * f.w[b.i]);
    ctx.fill(path);
    // ink gathers where the pen slows into a turn and where it lands
    if (pen.pooling) {
      const dark = new Path2D();
      const spot = (i) => { const R = f.w[i] * half * 0.75; dark.moveTo(s[i][0] + R, s[i][1]); dark.arc(s[i][0], s[i][1], R, 0, Math.PI * 2, false); };
      spot(0);
      for (const i of f.pools) if (i < m) spot(i);
      ctx.globalAlpha = base * pen.pooling;
      ctx.fill(dark);
    }
    // dry streak: thin lines of paper showing through, along the stroke
    if (f.streak && upto > f.streak.from && half > 0.9) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = base * 0.28;
      ctx.lineWidth = Math.max(0.35, half * 0.16);
      ctx.lineCap = 'round';
      const p = new Path2D();
      for (const kk of f.streak.k) {
        let started = false;
        for (let i = 0; i <= m && i < s.length; i++) {
          if (f.lens[i] < f.streak.from || f.lens[i] > Math.min(upto, f.streak.to)) continue;
          const q = [s[i][0] + f.nx[i] * f.w[i] * half * kk, s[i][1] + f.ny[i] * f.w[i] * half * kk];
          started ? p.lineTo(...q) : p.moveTo(...q);
          started = true;
        }
      }
      ctx.stroke(p);
      ctx.restore();
    }
  }
  ctx.globalAlpha = base;
}

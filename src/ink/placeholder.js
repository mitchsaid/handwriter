// Placeholder ink backend.
//
// Produces pen paths for a word from a small single-stroke font, then adds
// per-letter size, rotation, baseline drift and smooth jitter so each
// (word, hand, seed) gives a distinct but repeatable result. It exists so the
// editor, the views and the export can be built and tested before PenGPT runs
// in the browser.
//
// Ink format, shared with the future PenGPT backend:
//   { strokes: [[[x, y], ...], ...], advance, bbox: {x0, y0, x1, y1} }
// in "units": baseline at y = 0, y up, caps ~0.8.

import { glyphFor } from './glyphs.js';

export function hashString(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const gauss = (rng) => {
  // cheap approximately-normal value in [-1.5, 1.5]
  return (rng() + rng() + rng() - 1.5);
};

// Centripetal-ish Catmull-Rom resampling for smooth pen paths.
function smooth(points, spacing = 0.03) {
  if (points.length < 3) return points;
  const out = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(points.length - 1, i + 2)];
    const seg = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const n = Math.max(1, Math.ceil(seg / spacing));
    for (let k = 1; k <= n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
}

export function generateWordInk(word, hand, seed) {
  const rng = mulberry32(hashString(`${word}\u0000${hand.id}\u0000${seed}`));
  const strokes = [];
  let cursor = 0;
  let drift = gauss(rng) * hand.drift;
  const ys = hand.yScale || 1;
  for (const ch of word) {
    if (ch === ' ') { cursor += 0.3; continue; }
    const g = glyphFor(ch);
    const sx = (1 + gauss(rng) * hand.sizeVar) * hand.xScale;
    const sy = (1 + gauss(rng) * hand.sizeVar) * ys;
    const rot = gauss(rng) * hand.rotVar;
    const cr = Math.cos(rot), sr = Math.sin(rot);
    drift += gauss(rng) * hand.drift * 0.5;
    drift *= 0.85;
    for (const stroke of g.strokes) {
      // jitter control points with a smooth random offset, then resample
      const ox = gauss(rng) * hand.jitter, oy = gauss(rng) * hand.jitter;
      const ctrl = stroke.map(([x, y], i) => {
        const w = Math.sin((i / Math.max(1, stroke.length - 1)) * Math.PI);
        let px = x * sx + ox + gauss(rng) * hand.jitter * w;
        let py = y * sy + oy + gauss(rng) * hand.jitter * w;
        // rotate about the glyph's baseline centre
        const cx = (g.adv * sx) / 2;
        const rx = (px - cx) * cr - py * sr + cx;
        const ry = (px - cx) * sr + py * cr;
        py = ry + drift;
        px = rx + py * hand.slant;
        return [px + cursor, py];
      });
      strokes.push(smooth(ctrl).map(([x, y]) => [round(x), round(y)]));
    }
    cursor += g.adv * sx + hand.tracking * (1 + gauss(rng) * 0.3);
  }
  const advance = Math.max(0.1, cursor - hand.tracking * 0.5);
  return { strokes, advance, bbox: bboxOf(strokes, advance) };
}

const round = (v) => Math.round(v * 10000) / 10000;

export function bboxOf(strokes, advance = 0) {
  let x0 = 0, y0 = 0, x1 = advance, y1 = 0.5;
  for (const s of strokes) for (const [x, y] of s) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

// Backend interface: async so the PenGPT (ONNX / transformers.js) backend can
// slot in without changing callers.
export const placeholderBackend = {
  id: 'placeholder',
  label: 'Placeholder strokes',
  async generate(word, hand, seed) {
    return generateWordInk(word, hand, seed);
  },
};

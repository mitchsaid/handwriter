// Pens and papers. Each pen sets how its line behaves (width, ends, pooling,
// blots) and how its ink meets the paper (bleed, how it skips over grain,
// darker drying edges). Each paper sets its colour and ruling, and how rough
// and fibrous it is, which scales the pen's bleed and skipping. The WebGL pass
// uses all of it; the fallback renderer uses colour, weight, grain and a
// simpler bleed.
//
// `trace` is how a deletion looks in Traces mode: ink is covered with
// white-out, graphite is rubbed out and leaves a smudge.

// Each pen is a preset. The Adjust panel changes four of its settings:
//   flow   0 dry .. 1 wet: wetter ink is darker, pools and blots more; drier
//          ink is lighter, skips over the grain and streaks
//   bleed  how far ink spreads into the paper (scaled again by the paper)
//   weight nib width
//   angle  nib angle in degrees, for pens with a shaped nib (nib > 0 is how
//          much thicker a stroke across the nib is than one along it)
export const PENS = [
  { id: 'fountain', name: 'Fountain pen', color: '#1d2b53', weight: 1.0, flow: 0.7, bleed: 1.0, nib: 0.65, angle: 40, widthVar: 0.8, taper: 0.5, pool: 0.8, blots: 0.8, streaks: 0.12, tooth: 0.22, edge: 0.45, pooling: 0.18, mottle: 0.3, trace: 'whiteout' },
  { id: 'ballpoint', name: 'Ballpoint', color: '#22348c', weight: 0.72, flow: 0.45, bleed: 0.06, nib: 0, angle: 0, widthVar: 0.25, taper: 0.3, pool: 0.3, blots: 0.2, streaks: 0.16, tooth: 0.5, edge: 0.0, pooling: 0.12, mottle: 0.15, trace: 'whiteout' },
  { id: 'fineliner', name: 'Fineliner', color: '#17171c', weight: 0.8, flow: 0.65, bleed: 0.22, nib: 0, angle: 0, widthVar: 0.04, taper: 0.08, pool: 0, blots: 0, streaks: 0.02, tooth: 0.08, edge: 0.05, pooling: 0.04, mottle: 0.04, trace: 'whiteout' },
  { id: 'marker', name: 'Marker', color: '#1b1b22', weight: 2.1, flow: 0.75, bleed: 1.2, nib: 0.6, angle: 35, widthVar: 0.1, taper: 0.06, pool: 0.18, blots: 0, streaks: 0.22, tooth: 0.05, edge: 0.15, pooling: 0.1, mottle: 0.2, alphaMin: 0.72, alphaSpan: 0.2, trace: 'whiteout' },
  { id: 'pencil', name: 'Pencil', color: '#3e3f45', weight: 0.85, flow: 0.5, bleed: 0, nib: 0, angle: 0, widthVar: 0.5, taper: 0.45, pool: 0, blots: 0, streaks: 0, tooth: 0.6, edge: 0, pooling: 0, mottle: 0.12, pencil: true, trace: 'erase' },
];

/** The settings the Adjust panel offers for a pen, with their ranges. */
export function adjustable(pen) {
  return [
    { key: 'flow', label: pen.pencil ? 'Pressure' : 'Flow', min: 0, max: 1, step: 0.05, ends: pen.pencil ? ['light', 'heavy'] : ['dry', 'wet'] },
    ...(pen.pencil ? [] : [{ key: 'bleed', label: 'Bleed', min: 0, max: 2.5, step: 0.05, ends: ['none', 'lots'] }]),
    { key: 'weight', label: 'Nib width', min: 0.4, max: 3, step: 0.05, ends: ['fine', 'broad'] },
    ...(pen.nib ? [{ key: 'angle', label: 'Nib angle', min: 0, max: 90, step: 1, ends: ['0°', '90°'] }] : []),
  ];
}

const effCache = new Map();
/** A pen preset with the user's adjustments, turned into drawing parameters. */
export function effectivePen(pen, adj = {}) {
  const key = pen.id + JSON.stringify(adj);
  let e = effCache.get(key);
  if (e) return e;
  const flow = adj.flow ?? pen.flow;
  const dry = 1 - flow;
  e = {
    ...pen,
    flow,
    bleed: (adj.bleed ?? pen.bleed) * (0.6 + 0.6 * flow),
    weight: adj.weight ?? pen.weight,
    angle: adj.angle ?? pen.angle,
    alpha: pen.pencil ? 0.7 + 0.3 * flow : (pen.alphaMin ?? 0.74) + (pen.alphaSpan ?? 0.24) * flow,
    pooling: pen.pooling * (0.4 + flow),
    pool: pen.pool * (0.3 + flow),
    blots: pen.blots * (0.15 + flow),
    streaks: Math.min(0.9, pen.streaks * (0.3 + 2 * dry)),
    tooth: pen.tooth * (0.55 + dry),
  };
  effCache.set(key, e);
  return e;
}

export const PAPERS = [
  { id: 'notebook', name: 'Notebook', color: '#fbf8f1', lines: 'rgba(70, 110, 170, 0.16)', margin: 'rgba(200, 80, 80, 0.28)', grain: 1.0, fibre: 1.0, scale: 1.0, bleed: 1.0, tooth: 1.0 },
  { id: 'smooth', name: 'Smooth (coated)', color: '#fdfdfb', lines: 'rgba(120, 130, 150, 0.12)', margin: null, grain: 0.3, fibre: 0.2, scale: 1.2, bleed: 0.3, tooth: 0.35 },
  { id: 'cotton', name: 'Cotton letter paper', color: '#f6f0e1', lines: 'rgba(150, 130, 100, 0.07)', margin: null, grain: 1.6, fibre: 1.8, scale: 0.65, bleed: 1.45, tooth: 1.35 },
  { id: 'recycled', name: 'Recycled', color: '#ebe5d4', lines: 'rgba(90, 100, 120, 0.13)', margin: 'rgba(170, 90, 80, 0.2)', grain: 1.5, fibre: 2.4, scale: 0.9, bleed: 2.3, tooth: 1.1, flecks: true },
  { id: 'rough', name: 'Rough watercolour', color: '#faf7ef', lines: null, margin: null, grain: 2.6, fibre: 0.8, scale: 0.45, bleed: 0.8, tooth: 2.2 },
];

export const penById = (id) => PENS.find((p) => p.id === id) || PENS[0];
export const paperById = (id) => PAPERS.find((p) => p.id === id) || PAPERS[0];

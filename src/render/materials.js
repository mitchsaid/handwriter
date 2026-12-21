// Pens and papers. Each pen sets how its line behaves (width, ends, pooling,
// blots) and how its ink meets the paper (bleed, how it skips over grain,
// darker drying edges). Each paper sets its colour and ruling, and how rough
// and fibrous it is, which scales the pen's bleed and skipping. The WebGL pass
// uses all of it; the fallback renderer uses colour, weight, grain and a
// simpler bleed.
//
// `trace` is how a deletion looks in Traces mode: ink is covered with
// white-out, graphite is rubbed out and leaves a smudge.

export const PENS = [
  { id: 'fountain', name: 'Fountain pen', color: '#1d2b53', weight: 1.0, widthVar: 1.0, taper: 0.45, pool: 1.0, blots: 1.0, bleed: 1.0, tooth: 0.22, edge: 0.3, trace: 'whiteout' },
  { id: 'ballpoint', name: 'Ballpoint', color: '#22348c', weight: 0.72, widthVar: 0.25, taper: 0.3, pool: 0.3, blots: 0.2, bleed: 0.06, tooth: 0.5, edge: 0.0, trace: 'whiteout' },
  { id: 'fineliner', name: 'Fineliner', color: '#17171c', weight: 0.8, widthVar: 0.04, taper: 0.08, pool: 0, blots: 0, bleed: 0.22, tooth: 0.08, edge: 0.05, trace: 'whiteout' },
  { id: 'marker', name: 'Marker', color: '#1b1b22', weight: 2.1, widthVar: 0.1, taper: 0.06, pool: 0.18, blots: 0, bleed: 1.2, tooth: 0.05, edge: 0.12, trace: 'whiteout' },
  { id: 'pencil', name: 'Pencil', color: '#3e3f45', weight: 0.85, widthVar: 0.5, taper: 0.45, pool: 0, blots: 0, bleed: 0, tooth: 0.6, edge: 0, pencil: true, trace: 'erase' },
];

export const PAPERS = [
  { id: 'notebook', name: 'Notebook', color: '#fbf8f1', lines: 'rgba(70, 110, 170, 0.16)', margin: 'rgba(200, 80, 80, 0.28)', grain: 1.0, fibre: 1.0, scale: 1.0, bleed: 1.0, tooth: 1.0 },
  { id: 'smooth', name: 'Smooth (coated)', color: '#fdfdfb', lines: 'rgba(120, 130, 150, 0.12)', margin: null, grain: 0.3, fibre: 0.2, scale: 1.2, bleed: 0.3, tooth: 0.35 },
  { id: 'cotton', name: 'Cotton letter paper', color: '#f6f0e1', lines: 'rgba(150, 130, 100, 0.07)', margin: null, grain: 1.6, fibre: 1.8, scale: 0.65, bleed: 1.45, tooth: 1.35 },
  { id: 'recycled', name: 'Recycled', color: '#ebe5d4', lines: 'rgba(90, 100, 120, 0.13)', margin: 'rgba(170, 90, 80, 0.2)', grain: 1.5, fibre: 2.4, scale: 0.9, bleed: 2.3, tooth: 1.1, flecks: true },
  { id: 'rough', name: 'Rough watercolour', color: '#faf7ef', lines: null, margin: null, grain: 2.6, fibre: 0.8, scale: 0.45, bleed: 0.8, tooth: 2.2 },
];

export const penById = (id) => PENS.find((p) => p.id === id) || PENS[0];
export const paperById = (id) => PAPERS.find((p) => p.id === id) || PAPERS[0];

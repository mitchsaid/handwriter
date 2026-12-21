// Hand presets.
//
// `writer` is one of the 1,192 hands PenGPT learned (its writer embedding).
// `anchors[0]` is a fixed style word every word in the hand is conditioned
// on: the model writes "<anchor> <word>" with the anchor's strokes given, and
// only the word's strokes are kept. Conditioning on a fixed anchor, never on
// the neighbouring words, keeps an edit from changing the words around it.
// `temperature` is how loose the writing is (0 is the model's neatest).
//
// The remaining fields drive the placeholder backend, which draws while the
// model downloads or if it can't run.
//
// Custom hands must come from samples the user writes themselves. There is
// deliberately no way to import a hand from a photo, and no signature mode.

const PLACEHOLDER = {
  slant: 0.12, jitter: 0.012, sizeVar: 0.04, rotVar: 0.02, drift: 0.012,
  tracking: 0.07, xScale: 1.0, weight: 1.6, color: '#1d2b53',
};

const hand = (id, name, extra = {}) => ({
  ...PLACEHOLDER, id, name, writer: id, anchors: ['the'], temperature: 0.25, ...extra,
});

export const HANDS = [
  hand('sam', 'Cursive', { slant: 0.25, color: '#1d2b53', weight: 1.5 }),
  hand('dbsuf', 'Neat print', { slant: 0.02, color: '#1b2d4f' }),
  hand('o7z6p', 'Casual print', { slant: 0.05, color: '#23283d' }),
  hand('vy68o', 'Rounded', { slant: 0.1, color: '#2a1f4a' }),
];

/** Any of PenGPT's hands, by writer id. */
export const writerHand = (writer) => hand(`pg:${writer}`, `Hand ${writer}`, { writer });

export const handById = (id) =>
  HANDS.find((h) => h.id === id) || (typeof id === 'string' && id.startsWith('pg:') ? writerHand(id.slice(3)) : HANDS[0]);

// Hand presets.
//
// `anchors` are the fixed style words every word in this hand is conditioned
// on once the PenGPT backend is connected. Conditioning on fixed anchors
// (never on the neighbouring words) is what keeps an edit from changing the
// shape of the words around it.
//
// The remaining fields only drive the placeholder backend.
//
// Custom hands must come from samples the user writes themselves. There is
// deliberately no way to import a hand from a photo, and no signature mode.

export const HANDS = [
  {
    id: 'neat',
    name: 'Neat print',
    anchors: ['the', 'quiet', 'garden'],
    slant: 0.12, jitter: 0.012, sizeVar: 0.04, rotVar: 0.02, drift: 0.012,
    tracking: 0.07, xScale: 1.0, weight: 1.6, color: '#1d2b53',
  },
  {
    id: 'scrawl',
    name: 'Quick scrawl',
    anchors: ['running', 'late', 'again'],
    slant: 0.28, jitter: 0.028, sizeVar: 0.09, rotVar: 0.05, drift: 0.03,
    tracking: 0.03, xScale: 0.9, weight: 1.4, color: '#13213f',
  },
  {
    id: 'upright',
    name: 'Tall upright',
    anchors: ['simple', 'honest', 'words'],
    slant: -0.02, jitter: 0.016, sizeVar: 0.05, rotVar: 0.025, drift: 0.015,
    tracking: 0.09, xScale: 0.82, yScale: 1.15, weight: 1.9, color: '#2a1f4a',
  },
];

export const handById = (id) => HANDS.find((h) => h.id === id) || HANDS[0];

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateWordInk } from '../src/ink/placeholder.js';
import { InkCache, inkKey } from '../src/ink/cache.js';
import { HANDS } from '../src/hands.js';
import { toSVG } from '../src/export/svg.js';

const hand = HANDS[0];

test('same word, hand and seed give identical ink', () => {
  assert.deepEqual(generateWordInk('garden', hand, 7), generateWordInk('garden', hand, 7));
});

test('a different seed or hand changes the ink', () => {
  const a = generateWordInk('garden', hand, 7);
  assert.notDeepEqual(a.strokes, generateWordInk('garden', hand, 8).strokes);
  assert.notDeepEqual(a.strokes, generateWordInk('garden', HANDS[1], 7).strokes);
});

test('every printable ASCII character produces strokes', () => {
  for (let c = 33; c < 127; c++) {
    const ink = generateWordInk(String.fromCharCode(c), hand, 1);
    assert.ok(ink.strokes.length > 0, `no strokes for ${String.fromCharCode(c)}`);
    for (const s of ink.strokes) for (const [x, y] of s) assert.ok(Number.isFinite(x) && Number.isFinite(y));
  }
});

test('cache generates once per key and reports readiness', async () => {
  let calls = 0, ready = 0;
  const backend = { generate: async (w, h, s) => { calls++; return generateWordInk(w, h, s); } };
  const cache = new InkCache(backend, { onReady: () => ready++ });
  assert.equal(cache.get('hi', hand, 1), null);
  assert.equal(cache.get('hi', hand, 1), null);
  await cache.settle();
  assert.ok(cache.get('hi', hand, 1));
  assert.equal(calls, 1);
  assert.equal(ready, 1);
  assert.notEqual(inkKey('a', 'h', 1), inkKey('a', 'h', 2));
});

test('SVG export: one unfilled path per stroke, sized in mm', () => {
  const items = [{ kind: 'word', strokes: [[[0, 0], [10, 5]], [[3, 3]]] }];
  const svg = toSVG(items, { width: 96, height: 48 });
  assert.match(svg, /width="25.4mm" height="12.7mm"/);
  assert.equal((svg.match(/<path /g) || []).length, 2);
  assert.match(svg, /fill="none"/);
  assert.match(svg, /inkscape:groupmode="layer"/);
});

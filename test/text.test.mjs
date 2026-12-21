import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, diff, carryIdentity, rebaseWords, commitTrail, planTraces } from '../src/editor/text.js';

const words = (t) => tokenize(t).filter((x) => x.t === 'w').map((x) => x.s);

const edit = (prev, text) => carryIdentity(prev, words(text));
const texts = (l) => l.map((e) => (e.ghost ? `[${e.text}]` : e.text));

test('tokenize keeps every character', () => {
  const t = '  Dear Ada,\n\nThank  you. ';
  assert.equal(tokenize(t).map((x) => x.s).join(''), t);
  assert.deepEqual(words(t), ['Dear', 'Ada,', 'Thank', 'you.']);
});

test('diff orders deletions before insertions in a hunk', () => {
  const ops = diff(['a', 'b', 'c'], ['a', 'x', 'c']);
  assert.deepEqual(ops.map((o) => o.op), ['eq', 'del', 'ins', 'eq']);
});

test('carryIdentity keeps seeds of unchanged words', () => {
  const a = carryIdentity([], words('the quick brown fox'));
  const b = carryIdentity(a, words('the slow brown fox jumps'));
  assert.equal(b[0].seed, a[0].seed);
  assert.equal(b[2].uid, a[2].uid);
  assert.equal(b[3].seed, a[3].seed);
  assert.equal(b[1].uid, a[1].uid); // edited in place keeps its identity
  assert.equal(b[1].text, 'slow');
  assert.equal(b[4].text, 'jumps');
  assert.ok(!a.some((w) => w.uid === b[4].uid)); // an insertion is a new word
});

test('traces: a finished word that is deleted leaves a ghost; the next word is written over it', () => {
  const a = edit([], 'the cat sat');
  let trail = a.map((w) => ({ ...w }));
  const b = edit(a, 'the sat');
  trail = rebaseWords(trail, a, b, { keepDeleted: true, freeze: true, markOver: true });
  assert.deepEqual(texts(trail), ['the', '[cat]', 'sat']);
  let plan = planTraces(trail, b);
  assert.deepEqual(plan.ghostsBefore[1].map((g) => g.text), ['cat']);
  assert.equal(plan.state[1], 'eq'); // "sat" was there before: it isn't written over the patch
  const c = edit(b, 'the dog sat');
  trail = rebaseWords(trail, b, c, { keepDeleted: true, freeze: true, markOver: true });
  assert.deepEqual(texts(trail), ['the', '[cat]', null, 'sat']);
  plan = planTraces(trail, c);
  assert.equal(plan.state[1], 'over');
});

test('traces: fixing the word being written leaves nothing; changing a finished word does', () => {
  const a = edit([], 'the');
  let trail = a.map((w) => ({ ...w }));
  const b = edit(a, 'the teh');
  trail = rebaseWords(trail, a, b, { keepDeleted: true, freeze: true, markOver: true });
  const c = edit(b, 'the te');
  trail = rebaseWords(trail, b, c, { keepDeleted: true, freeze: true, markOver: true });
  const d = edit(c, 'the');
  trail = rebaseWords(trail, c, d, { keepDeleted: true, freeze: true, markOver: true });
  assert.deepEqual(texts(trail), ['the']); // never finished, so no trace
  trail = commitTrail(trail, d, new Set());
  const e = edit(d, 'tho');
  trail = rebaseWords(trail, d, e, { keepDeleted: true, freeze: true, markOver: true });
  let plan = planTraces(trail, e);
  assert.deepEqual(plan.ghostsBefore[0].map((g) => g.text), ['the']);
  assert.equal(plan.state[0], 'over');
  trail = commitTrail(trail, e, new Set());
  assert.deepEqual(texts(trail), ['[the]', 'tho']);
  plan = planTraces(trail, e);
  assert.equal(plan.state[0], 'over');
});


test('in-place edits never inherit a cross-out', () => {
  const a = edit([], 'a lovely day');
  a[1].struck = true;
  const b = edit(a, 'a nice day');
  assert.equal(b[1].struck, undefined);
  const c = edit(a, 'a lovely day indeed');
  assert.equal(c[1].struck, true);
});

test('traces keep the position the word was written at', () => {
  const a = edit([], 'the cat sat');
  let trail = a.map((w) => ({ ...w, pos: { x: 10, y: 20 } }));
  const b = edit(a, 'the sat');
  trail = rebaseWords(trail, a, b, { keepDeleted: true, freeze: true });
  assert.deepEqual(trail[1].pos, { x: 10, y: 20 });
  const c = edit(b, 'the sit');
  trail = rebaseWords(trail, b, c, { keepDeleted: true, freeze: true });
  trail = commitTrail(trail, c, new Set());
  assert.deepEqual(trail.find((e) => e.ghost && e.text === 'sat').pos, { x: 10, y: 20 });
});

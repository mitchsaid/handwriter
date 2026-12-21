import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, diff, carryIdentity, planDraft, MARGIN_RUN } from '../src/editor/text.js';

const words = (t) => tokenize(t).filter((x) => x.t === 'w').map((x) => x.s);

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

test('planDraft: replacement, inline insertion, deletion', () => {
  const base = carryIdentity([], words('thank you for the lovely letter and the pears'));
  const cur = carryIdentity(base, words('thank you for the wonderful letter and pears too'));
  const plan = planDraft(base, cur);
  const struck = plan.ghostsBefore.flat().map((w) => w.text);
  assert.deepEqual(struck, ['lovely', 'the']);
  assert.equal(plan.ghostsBefore[4][0].text, 'lovely'); // drawn before "wonderful"
  assert.equal(plan.state[4], 'ins');
  assert.equal(plan.runs.length, 2);
});

test('planDraft: long mid-paragraph insertions go to the margin', () => {
  const base = carryIdentity([], words('the pears look promising'));
  const extra = Array.from({ length: MARGIN_RUN }, (_, i) => `w${i}`).join(' ');
  const cur = carryIdentity(base, words(`the pears ${extra} look promising`));
  const plan = planDraft(base, cur);
  assert.equal(plan.runs.length, 1);
  assert.equal(plan.runs[0].margin, true);
});

test('planDraft: new writing at a paragraph edge is plain ink, not a correction', () => {
  const base = carryIdentity([], words('one two'));
  const cur = carryIdentity(base, words('one two three four five six seven'));
  const n = cur.length;
  const paraStart = cur.map((_, i) => i === 0);
  const paraEnd = cur.map((_, i) => i === n - 1);
  const plan = planDraft(base, cur, { paraStart, paraEnd });
  assert.equal(plan.runs.length, 0);
  assert.ok(plan.state.every((s) => s === 'eq'));
});

import { rebaseWords, commitTrail, planTraces } from '../src/editor/text.js';

const edit = (prev, text) => carryIdentity(prev, words(text));
const texts = (l) => l.map((e) => (e.ghost ? `[${e.text}]` : e.text));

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

test('edits outside a mode are carried into its record without marks', () => {
  const a = edit([], 'one two three');
  const b = edit(a, 'one three four');
  const base = rebaseWords(a.map((w) => ({ ...w })), a, b);
  assert.deepEqual(texts(base), ['one', 'three', 'four']);
  assert.equal(planDraft(base, b).runs.length, 0);
});

test('a correction made in Corrections survives edits made elsewhere', () => {
  const base = edit([], 'a lovely day');
  const cur = edit(base, 'a wonderful day');
  const next = edit(cur, 'a wonderful day indeed');
  const rebased = rebaseWords(base, cur, next);
  assert.deepEqual(texts(rebased), ['a', 'lovely', 'day', 'indeed']);
});

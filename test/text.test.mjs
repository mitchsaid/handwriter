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

// DOM-free text model helpers: tokenising, word diffs, identity tracking and
// the draft (hand-correction) plan. Unit-tested in test/text.test.mjs.

/** Split text into alternating word / whitespace tokens. */
export function tokenize(text) {
  const out = [];
  const re = /(\s+)|(\S+)/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1] ? { t: 's', s: m[1] } : { t: 'w', s: m[2] });
  return out;
}

/**
 * LCS diff of two sequences. Returns ops in document order:
 * {op:'eq', a, b} | {op:'del', a} | {op:'ins', b}
 * Within a changed hunk deletions come before insertions, so a replaced
 * word reads "old (struck) then new".
 */
export function diff(A, B, eq = (x, y) => x === y) {
  let pre = 0;
  while (pre < A.length && pre < B.length && eq(A[pre], B[pre])) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && eq(A[A.length - 1 - suf], B[B.length - 1 - suf])) suf++;
  const a = A.slice(pre, A.length - suf), b = B.slice(pre, B.length - suf);
  const n = a.length, m = b.length;
  const L = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      L[i * (m + 1) + j] = eq(a[i], b[j]) ? L[(i + 1) * (m + 1) + j + 1] + 1
        : Math.max(L[(i + 1) * (m + 1) + j], L[i * (m + 1) + j + 1]);
  const ops = [];
  for (let k = 0; k < pre; k++) ops.push({ op: 'eq', a: k, b: k });
  let i = 0, j = 0;
  let dels = [], inss = [];
  const flush = () => { ops.push(...dels, ...inss); dels = []; inss = []; };
  while (i < n || j < m) {
    if (i < n && j < m && eq(a[i], b[j])) {
      flush();
      ops.push({ op: 'eq', a: pre + i, b: pre + j }); i++; j++;
    } else if (j < m && (i >= n || L[i * (m + 1) + j + 1] >= L[(i + 1) * (m + 1) + j])) {
      inss.push({ op: 'ins', b: pre + j }); j++;
    } else {
      dels.push({ op: 'del', a: pre + i }); i++;
    }
  }
  flush();
  for (let k = 0; k < suf; k++) ops.push({ op: 'eq', a: A.length - suf + k, b: B.length - suf + k });
  return ops;
}

let uidCounter = 0;
export const newUid = () => `w${Date.now().toString(36)}${(uidCounter++).toString(36)}`;
export const newSeed = () => (Math.random() * 0x7fffffff) | 0;

/**
 * Carry word identity (uid + seed) from the previous word list to the new
 * word texts. Unchanged words keep their seed, so their ink never changes.
 */
export function carryIdentity(prevWords, texts) {
  const ops = diff(prevWords.map((w) => w.text), texts);
  const out = new Array(texts.length);
  // A word edited in place (one word out, one word in) keeps its identity,
  // so its old ink can stay on screen until the new ink is ready.
  for (let k = 0; k < ops.length; k++) {
    const o = ops[k];
    if (o.op === 'eq') out[o.b] = { ...prevWords[o.a], text: texts[o.b] };
    else if (o.op === 'ins') {
      const prev = ops[k - 1], next = ops[k + 1], prev2 = ops[k - 2];
      const inPlace = prev && prev.op === 'del' && (!prev2 || prev2.op === 'eq') && (!next || next.op === 'eq');
      out[o.b] = inPlace ? { ...prevWords[prev.a], text: texts[o.b] } : { uid: newUid(), seed: newSeed(), text: texts[o.b] };
    }
  }
  return out;
}

export const MARGIN_RUN = 5;

/**
 * Plan the Draft view: which baseline words are struck out and where, which
 * current words are insertions, and which insertion runs are long enough to
 * move to the margin.
 *   ghostsBefore[i]: baseline words to draw (struck) before current word i
 *   ghostsBefore[words.length]: struck words after the last current word
 *   state[i]: 'eq' | 'ins'
 *   runs: [{start, end, margin}] insertion runs over current word indices
 *
 * An insertion run that begins or ends a paragraph (and replaces nothing) is
 * just new writing, not a correction, so it is drawn as ordinary ink.
 * paraStart[i] / paraEnd[i] say whether word i starts / ends a paragraph.
 */
export function planDraft(baseline, words, { paraStart = [], paraEnd = [] } = {}) {
  const ops = diff(baseline.map((w) => w.text), words.map((w) => w.text));
  const ghostsBefore = Array.from({ length: words.length + 1 }, () => []);
  const state = new Array(words.length).fill('eq');
  let pendingDel = [];
  for (const o of ops) {
    if (o.op === 'del') pendingDel.push(baseline[o.a]);
    else {
      if (o.op === 'ins') state[o.b] = 'ins';
      if (pendingDel.length) { ghostsBefore[o.b].push(...pendingDel); pendingDel = []; }
    }
  }
  ghostsBefore[words.length].push(...pendingDel);
  const runs = [];
  for (let i = 0; i < words.length; i++) {
    if (state[i] !== 'ins') continue;
    let j = i;
    while (j + 1 < words.length && state[j + 1] === 'ins' && ghostsBefore[j + 1].length === 0) j++;
    const replaces = ghostsBefore[i].length > 0 || ghostsBefore[j + 1].length > 0;
    if (!replaces && (paraStart[i] || paraEnd[j])) {
      for (let k = i; k <= j; k++) state[k] = 'eq';
    } else {
      runs.push({ start: i, end: j, margin: j - i + 1 >= MARGIN_RUN });
    }
    i = j;
  }
  return { ghostsBefore, state, runs };
}

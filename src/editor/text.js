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
 * Plan Corrections mode: which baseline words are struck out and where, which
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

// ---------- keeping the baseline and the trail in step with edits ----------

/**
 * Carry an edit (prevWords -> newWords, matched by uid) into another list of
 * words: the Corrections baseline or the Traces trail.
 *   - a word edited in place takes its new text, unless `freeze` (the trail
 *     keeps a word's text as it was written; commitTrail turns the old
 *     version into a trace)
 *   - a deleted word is dropped, unless `keepDeleted` and it had been
 *     written (text != null), in which case it stays as a ghost
 *   - a new word goes in just before the next word that is already there,
 *     so after any ghosts at that spot; `markOver` flags it as written on top
 *     of them
 * Entries the edit didn't touch (struck words, ghosts) stay where they are.
 */
export function rebaseWords(list, prevWords, newWords, { keepDeleted = false, freeze = false, markOver = false } = {}) {
  const before = new Map(prevWords.map((w) => [w.uid, w]));
  const prev = { has: (uid) => before.has(uid) };
  const now = new Map(newWords.map((w) => [w.uid, w]));
  const out = [];
  for (const e of list) {
    const w = now.get(e.uid);
    // only words this edit changed; a word already changed in another mode keeps that mode's version
    if (w) out.push(freeze || before.get(e.uid)?.text === w.text ? { ...e } : { ...e, text: w.text });
    else if (prev.has(e.uid)) { if (keepDeleted && e.text != null) out.push({ ...e, ghost: true }); }
    else out.push({ ...e });
  }
  const at = new Map(out.map((e, i) => [e.uid, i]));
  for (let j = newWords.length - 1; j >= 0; j--) {
    const w = newWords[j];
    if (prev.has(w.uid) || at.has(w.uid)) continue;
    let pos = out.length;
    for (let k = j + 1; k < newWords.length; k++) if (at.has(newWords[k].uid)) { pos = at.get(newWords[k].uid); break; }
    const entry = { uid: w.uid, seed: w.seed, text: keepDeleted ? null : w.text };
    if (markOver && pos > 0 && out[pos - 1].ghost) entry.over = true;
    out.splice(pos, 0, entry);
    at.clear();
    out.forEach((e, i) => at.set(e.uid, i));
  }
  return out;
}

/**
 * Words you've moved on from become part of the trail: their text is fixed,
 * and if a fixed word was later changed, its old version becomes a ghost that
 * the new version is written over. `busy` is the set of uids under the caret.
 */
export function commitTrail(trail, words, busy) {
  const live = new Map(words.map((w) => [w.uid, w]));
  const out = [];
  for (const e of trail) {
    const w = live.get(e.uid);
    if (!w || busy.has(e.uid)) { out.push(e); continue; }
    if (e.text == null) out.push({ ...e, text: w.text });
    else if (e.text !== w.text) {
      const gen = e.gen || 0;
      out.push({ uid: `${e.uid}~${gen}`, seed: e.seed, text: e.text, ghost: true });
      out.push({ ...e, text: w.text, seed: w.seed, gen: gen + 1, over: true });
    } else out.push(e);
  }
  return out;
}

/**
 * Plan the Traces view from the trail, in the same shape as planDraft:
 * ghostsBefore[i] are erased words drawn before current word i, and a word
 * written on top of them has state 'over'.
 */
export function planTraces(trail, words) {
  const idx = new Map(words.map((w, i) => [w.uid, i]));
  const ghostsBefore = Array.from({ length: words.length + 1 }, () => []);
  const state = new Array(words.length).fill('eq');
  let pending = [];
  for (const e of trail) {
    const i = idx.get(e.uid);
    if (i === undefined) { if (e.ghost) pending.push(e); continue; }
    const edited = e.text != null && e.text !== words[i].text;
    if (edited) pending.push({ uid: `${e.uid}~${e.gen || 0}`, seed: e.seed, text: e.text });
    if (pending.length && (e.over || edited)) state[i] = 'over';
    ghostsBefore[i] = pending;
    pending = [];
  }
  ghostsBefore[words.length] = pending;
  return { ghostsBefore, state, runs: [] };
}

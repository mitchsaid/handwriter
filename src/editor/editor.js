// The editable text layer.
//
// The text is the source of truth. It lives in a contenteditable element with
// one <span class="w"> per word; the font text is transparent and the ink is
// drawn underneath (overlay renderer) or around it (HTML-in-Canvas renderer).
// After every edit the plain text is re-read, re-tokenised and the spans are
// rebuilt, carrying each word's uid and seed across so unchanged words keep
// exactly the same ink.
//
// Three editing modes decide what deleting does:
//   clean        the writing goes, as in any word processor
//   traces       the writing goes but leaves a trace: white-out for pen, a
//                faint smudge for pencil. Anything written there goes on top.
//                A word leaves a trace once you've moved on from it, so fixing
//                a typo in the word you're writing leaves nothing.
//   corrections  nothing goes: deleted words are struck through, new words are
//                written above with a caret (long ones in the margin) until you
//                Accept or Discard them.
// Deleted words stay in the DOM as non-editable "ghost" spans. Each mode keeps
// its own record (the trail for traces, the baseline for corrections), and
// edits made in the other modes are carried into it quietly, so marks only
// ever come from edits made in that mode.

import { tokenize, carryIdentity, planDraft, planTraces, rebaseWords, commitTrail } from './text.js';

export const MODES = ['clean', 'traces', 'corrections'];

const INS_SCALE = 0.72;
export { INS_SCALE };

/** Which on-screen slot a span's ink belongs to (struck words have their own). */
export const inkSlot = (span) => ('ghost' in span.dataset ? 'g:' : '') + span.dataset.uid;

export class Editor {
  constructor(el, { getInk, onChange = () => {}, onLayout = () => {} }) {
    this.el = el;
    this.getInk = getInk;
    this.onChange = onChange;
    this.onLayout = onLayout;
    this.text = '';
    this.words = [];
    this.baseline = [];
    this.trail = [];
    this.mode = 'corrections';
    // How a trace looks: 'whiteout' (pen) or 'erase' (pencil).
    this.traceStyle = 'whiteout';
    this.runs = [];
    this.wordRanges = [];
    this.composing = false;
    this.history = [];
    this.hIndex = -1;
    this.lastPush = { time: 0, type: '' };
    this.measureCtx = document.createElement('canvas').getContext('2d');
    this.widthCache = new Map();

    el.setAttribute('contenteditable', 'plaintext-only');
    if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
    el.setAttribute('spellcheck', 'false');
    el.setAttribute('role', 'textbox');
    el.setAttribute('aria-multiline', 'true');

    el.addEventListener('beforeinput', (e) => this.onBeforeInput(e));
    el.addEventListener('input', (e) => { if (!this.composing) this.sync(e.inputType); });
    el.addEventListener('compositionstart', () => { this.composing = true; });
    el.addEventListener('compositionend', () => { this.composing = false; this.sync('insertCompositionText'); });
    el.addEventListener('keydown', (e) => this.onKeyDown(e));
    el.addEventListener('paste', (e) => this.onPaste(e));
    el.addEventListener('copy', (e) => this.onCopy(e, false));
    el.addEventListener('cut', (e) => this.onCopy(e, true));
    el.addEventListener('blur', () => this.updateRunStates());
    document.addEventListener('selectionchange', () => {
      if (document.activeElement === el && !this.composing) this.updateRunStates();
    });
  }

  // ---------- public API ----------

  load({ text, words, baseline, trail, mode, view }) {
    this.text = text;
    const texts = tokenize(text).filter((t) => t.t === 'w').map((t) => t.s);
    this.words = words && words.length === texts.length ? words.map((w, i) => ({ ...w, text: texts[i] })) : carryIdentity([], texts);
    this.baseline = baseline ? baseline.map((w) => ({ ...w })) : this.words.map((w) => ({ ...w }));
    this.trail = trail ? trail.map((w) => ({ ...w })) : this.words.map((w) => ({ ...w }));
    if (MODES.includes(mode)) this.mode = mode;
    else if (view) this.mode = view === 'clean' ? 'clean' : 'corrections'; // older saves
    this.render(null);
    this.history = [];
    this.hIndex = -1;
    this.pushHistory('load', null, true);
  }

  snapshot() {
    const copy = (l) => l.map((w) => ({ ...w }));
    return { text: this.text, words: copy(this.words), baseline: copy(this.baseline), trail: copy(this.trail), mode: this.mode };
  }

  setMode(mode) {
    if (mode === this.mode || !MODES.includes(mode)) return;
    const sel = this.getSelectionOffsets();
    this.commit(sel);
    this.mode = mode;
    this.render(sel);
    this.onChange('mode');
  }

  setTraceStyle(style) {
    if (style === this.traceStyle) return;
    this.traceStyle = style;
    if (this.mode === 'traces') this.render(this.getSelectionOffsets());
  }

  /** How deleted words are drawn right now. */
  get deletion() {
    return this.mode === 'traces' ? this.traceStyle : 'strike';
  }

  /** Corrections waiting to be accepted or discarded. */
  get pending() {
    return this.baseline.length !== this.words.length || this.baseline.some((w, i) => w.text !== this.words[i]?.text);
  }

  /** In Traces, words the caret has left become part of the page for good. */
  commit(sel) {
    if (this.mode !== 'traces') return false;
    const busy = new Set();
    if (sel && document.activeElement === this.el) {
      for (let i = 0; i < this.wordRanges.length; i++) {
        const [s, e] = this.wordRanges[i];
        if (sel[1] >= s && sel[1] <= e) busy.add(this.words[i].uid);
      }
    }
    const next = commitTrail(this.trail, this.words, busy);
    const changed = next.length !== this.trail.length || next.some((e, i) => e.text !== this.trail[i].text);
    this.trail = next;
    return changed;
  }

  /** Accept every correction: the current text becomes the new baseline. */
  accept() {
    this.baseline = this.words.map((w) => ({ ...w }));
    this.render(this.getSelectionOffsets());
    this.pushHistory('accept', null, true);
    this.onChange('accept');
  }

  /** Throw away every correction since the baseline. */
  discard() {
    const prev = this.words;
    this.text = rebuildText(this.text, this.baseline);
    this.words = this.baseline.map((w) => ({ ...w }));
    this.trail = rebaseWords(this.trail, prev, this.words);
    this.render(null);
    this.pushHistory('discard', null, true);
    this.onChange('discard');
  }

  /** Redraw one word (current or struck) with a new seed. */
  reroll(uid) {
    const seed = (Math.random() * 0x7fffffff) | 0;
    let hit = false;
    for (const list of [this.words, this.baseline, this.trail]) {
      for (const w of list) if (w.uid === uid) { w.seed = seed; hit = true; }
    }
    if (!hit) return;
    this.render(this.getSelectionOffsets());
    this.pushHistory('reroll', null, true);
    this.onChange('reroll');
  }

  wordUidAtCaret() {
    const sel = this.getSelectionOffsets();
    if (!sel) return null;
    const at = sel[1];
    for (let i = 0; i < this.wordRanges.length; i++) {
      const [s, e] = this.wordRanges[i];
      if (at >= s && at <= e) return this.words[i].uid;
    }
    return null;
  }

  spanForUid(uid) {
    return this.el.querySelector(`.w[data-uid="${CSS.escape(uid)}"]`);
  }

  /** Resize every word span so its box matches its ink. */
  sizeSpans() {
    const unit = this.unitPx();
    for (const span of this.el.querySelectorAll('.w')) {
      const ink = this.getInk(span.textContent, +span.dataset.seed, inkSlot(span));
      const text = span.textContent;
      const natural = this.measure(text);
      const n = [...text].length;
      let target = natural;
      const st = span.dataset.state;
      if (st === 'margin') target = 0;
      else if (ink) target = ink.advance * unit * (st === 'ins' ? INS_SCALE : 1);
      if (st === 'over' && ink) {
        // the first replacing word is written over the deleted run before it,
        // so it only needs whatever room the old words didn't leave
        let covered = 0;
        for (let g = span.previousElementSibling; g && 'ghost' in g.dataset; g = g.previousElementSibling) {
          const gi = this.getInk(g.textContent, +g.dataset.seed, inkSlot(g));
          covered += (gi ? gi.advance * unit : this.measure(g.textContent)) + (parseFloat(getComputedStyle(g).marginRight) || 0);
        }
        if (covered) target = Math.max(0, target - covered);
      }
      span.style.letterSpacing = n ? `${((target - natural) / n).toFixed(2)}px` : '';
    }
    for (const gap of this.el.querySelectorAll('.gap')) {
      const collapsed = gap.dataset.state === 'margin';
      const n = gap.textContent.length;
      gap.style.letterSpacing = collapsed ? `${(-this.measure(gap.textContent) / n).toFixed(2)}px` : '';
      gap.style.wordSpacing = collapsed ? '0' : '';
    }
    this.onLayout();
  }

  unitPx() {
    return parseFloat(getComputedStyle(this.el).getPropertyValue('--unit')) || 26;
  }

  fontString() {
    const cs = getComputedStyle(this.el);
    return `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  }

  measure(text) {
    const font = this.fontString();
    const key = font + '\u0001' + text;
    let w = this.widthCache.get(key);
    if (w === undefined) {
      this.measureCtx.font = font;
      w = this.measureCtx.measureText(text).width;
      const ws = parseFloat(getComputedStyle(this.el).wordSpacing) || 0;
      w += (text.match(/ /g) || []).length * ws;
      this.widthCache.set(key, w);
    }
    return w;
  }

  // ---------- events ----------

  onBeforeInput(e) {
    const t = e.inputType;
    if (t === 'historyUndo' || t === 'historyRedo') {
      e.preventDefault();
      t === 'historyUndo' ? this.undo() : this.redo();
    } else if (t === 'insertParagraph' || t === 'insertLineBreak') {
      e.preventDefault();
      this.replaceSelection('\n', t);
    } else if (this.el.contentEditable === 'true' && (t === 'formatBold' || t === 'formatItalic' || t === 'formatUnderline')) {
      e.preventDefault();
    }
  }

  onKeyDown(e) {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      e.shiftKey ? this.redo() : this.undo();
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      this.redo();
    } else if (e.altKey && e.code === 'KeyR') {
      e.preventDefault();
      const uid = this.wordUidAtCaret();
      if (uid) this.reroll(uid);
    }
  }

  onPaste(e) {
    e.preventDefault();
    const text = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
    this.replaceSelection(text, 'insertFromPaste');
  }

  onCopy(e, cut) {
    const sel = this.getSelectionOffsets();
    if (!sel || sel[0] === sel[1]) return;
    e.preventDefault();
    const [a, b] = [Math.min(...sel), Math.max(...sel)];
    e.clipboardData.setData('text/plain', this.text.slice(a, b));
    if (cut) this.replaceSelection('', 'deleteByCut');
  }

  replaceSelection(str, type) {
    const sel = this.getSelectionOffsets() || [this.text.length, this.text.length];
    const [a, b] = [Math.min(...sel), Math.max(...sel)];
    this.applyText(this.text.slice(0, a) + str + this.text.slice(b), [a + str.length, a + str.length], type);
  }

  // ---------- sync / render ----------

  sync(type = '') {
    const text = this.readText();
    const sel = this.getSelectionOffsets();
    if (text === this.text) {
      // Formatting or structural noise: just normalise the DOM back.
      this.render(sel);
      return;
    }
    this.applyText(text, sel, type);
  }

  applyText(text, sel, type) {
    const texts = tokenize(text).filter((t) => t.t === 'w').map((t) => t.s);
    const prev = this.words;
    this.words = carryIdentity(prev, texts);
    this.text = text;
    // carry the edit into each mode's record (see the top of the file)
    const traces = this.mode === 'traces';
    this.trail = rebaseWords(this.trail, prev, this.words, { keepDeleted: traces, freeze: traces, markOver: traces });
    if (this.mode !== 'corrections') this.baseline = rebaseWords(this.baseline, prev, this.words);
    this.render(sel);
    this.commit(sel);
    this.pushHistory(type, sel);
    this.onChange('text');
  }

  render(sel) {
    const doc = this.el;
    const frag = document.createDocumentFragment();
    const toks = tokenize(this.text);
    const plan = this.mode === 'corrections' ? planDraft(this.baseline, this.words, paragraphEdges(toks))
      : this.mode === 'traces' ? planTraces(this.trail, this.words) : null;
    const runOf = new Array(this.words.length).fill(-1);
    if (plan) plan.runs.forEach((r, ri) => { for (let i = r.start; i <= r.end; i++) runOf[i] = ri; });
    this.runs = plan ? plan.runs.map((r) => ({ ...r })) : [];
    this.wordRanges = [];
    let wi = 0, off = 0;
    for (const tok of toks) {
      if (tok.t === 'w') {
        if (plan) for (const g of plan.ghostsBefore[wi]) frag.append(this.ghost(g));
        const w = this.words[wi];
        const span = document.createElement('span');
        span.className = 'w';
        span.dataset.uid = w.uid;
        span.dataset.seed = w.seed;
        span.dataset.state = plan ? plan.state[wi] : 'eq';
        if (runOf[wi] >= 0) span.dataset.run = runOf[wi];
        span.textContent = tok.s;
        frag.append(span);
        this.wordRanges[wi] = [off, off + tok.s.length];
        wi++;
      } else {
        const prevRun = wi > 0 ? runOf[wi - 1] : -1;
        const nextRun = wi < this.words.length ? runOf[wi] : -2;
        if (plan && prevRun >= 0 && prevRun === nextRun) {
          const gap = document.createElement('span');
          gap.className = 'gap';
          gap.dataset.run = prevRun;
          gap.textContent = tok.s;
          frag.append(gap);
        } else {
          frag.append(document.createTextNode(tok.s));
        }
      }
      off += tok.s.length;
    }
    if (plan) for (const g of plan.ghostsBefore[this.words.length]) frag.append(this.ghost(g));
    for (const r of this.runs) { r.from = this.wordRanges[r.start][0]; r.to = this.wordRanges[r.end][1]; }
    if (this.text.endsWith('\n') || this.text === '') {
      const br = document.createElement('br');
      br.dataset.trail = '';
      frag.append(br);
    }
    doc.replaceChildren(frag);
    if (sel && document.activeElement === doc) this.setSelectionOffsets(sel);
    this.applyRunStates(sel);
    this.sizeSpans();
  }

  ghost(w) {
    const span = document.createElement('span');
    span.className = 'w ghost';
    span.dataset.ghost = '';
    span.dataset.uid = w.uid;
    span.dataset.seed = w.seed;
    span.dataset.state = 'del';
    span.contentEditable = 'false';
    span.textContent = w.text;
    return span;
  }

  /** Margin runs collapse unless the caret is inside them. */
  applyRunStates(sel) {
    const focused = document.activeElement === this.el;
    const at = sel ? sel[1] : -1;
    // Narrow layouts have no margin column, so long insertions stay inline.
    const hasMargin = parseFloat(getComputedStyle(this.el).paddingRight) >= 150;
    let changed = false;
    this.runs.forEach((r, ri) => {
      const inside = focused && at >= r.from && at <= r.to;
      const state = r.margin && hasMargin && !inside ? 'margin' : 'ins';
      if (r.state === state) return;
      r.state = state;
      changed = true;
      for (const el of this.el.querySelectorAll(`[data-run="${ri}"]`)) el.dataset.state = state;
    });
    return changed;
  }

  updateRunStates() {
    this.commit(this.getSelectionOffsets());
    if (!this.runs.some((r) => r.margin)) return;
    if (this.applyRunStates(this.getSelectionOffsets())) this.sizeSpans();
  }

  // ---------- history ----------

  pushHistory(type, sel, force = false) {
    const now = performance.now();
    const snap = { ...this.snapshot(), sel };
    const typing = /^(insertText|deleteContentBackward|deleteContentForward|insertCompositionText)$/;
    const wordBreak = type === 'insertText' && /\s$/.test(this.text.slice(0, sel ? sel[1] : undefined));
    const coalesce = !force && typing.test(type) && type === this.lastPush.type && now - this.lastPush.time < 1000 && !wordBreak;
    this.history.length = this.hIndex + 1;
    if (coalesce && this.hIndex >= 0) this.history[this.hIndex] = snap;
    else { this.history.push(snap); this.hIndex++; }
    if (this.history.length > 500) { this.history.shift(); this.hIndex--; }
    this.lastPush = { time: now, type };
  }

  restore(snap) {
    this.text = snap.text;
    this.words = snap.words.map((w) => ({ ...w }));
    this.baseline = snap.baseline.map((w) => ({ ...w }));
    this.trail = snap.trail.map((w) => ({ ...w }));
    this.render(snap.sel);
    this.lastPush = { time: 0, type: '' };
    this.onChange('history');
  }

  undo() { if (this.hIndex > 0) { this.hIndex--; this.restore(this.history[this.hIndex]); } }
  redo() { if (this.hIndex < this.history.length - 1) { this.hIndex++; this.restore(this.history[this.hIndex]); } }

  // ---------- text & selection mapping (ghosts excluded) ----------

  readText() {
    let out = '';
    const walk = (n, depth) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) out += c.data;
        else if (c.nodeType === 1) {
          if ('ghost' in c.dataset || 'trail' in c.dataset) continue;
          if (c.tagName === 'BR') { out += '\n'; continue; }
          const block = c.tagName === 'DIV' || c.tagName === 'P';
          if (block && out && !out.endsWith('\n')) out += '\n';
          walk(c, depth + 1);
        }
      }
    };
    walk(this.el, 0);
    return out.replace(/\u00a0/g, ' ');
  }

  offsetOf(node, offset) {
    let count = 0, found = null;
    const visit = (n) => {
      if (found !== null) return;
      if (n.nodeType === 3) {
        if (n === node) found = count + offset;
        else count += n.data.length;
        return;
      }
      if (n.nodeType !== 1) return;
      if (n !== this.el && ('ghost' in n.dataset || 'trail' in n.dataset)) { if (n === node) found = count; return; }
      if (n.tagName === 'BR') { if (n === node) found = count; count += 1; return; }
      const kids = n.childNodes;
      for (let i = 0; i < kids.length; i++) {
        if (n === node && i === offset) { found = count; return; }
        visit(kids[i]);
        if (found !== null) return;
      }
      if (n === node) found = count;
    };
    visit(this.el);
    return found ?? count;
  }

  pointAt(target) {
    let count = 0, result = null;
    const visit = (n) => {
      for (let i = 0; i < n.childNodes.length && !result; i++) {
        const c = n.childNodes[i];
        if (c.nodeType === 3) {
          if (count + c.data.length >= target) { result = { node: c, offset: target - count }; return; }
          count += c.data.length;
        } else if (c.nodeType === 1) {
          if ('ghost' in c.dataset || 'trail' in c.dataset) continue;
          if (c.tagName === 'BR') {
            count += 1;
            if (count === target) { result = { node: n, offset: i + 1 }; return; }
            continue;
          }
          visit(c);
        }
      }
    };
    visit(this.el);
    return result || { node: this.el, offset: this.el.childNodes.length - (this.el.lastChild?.dataset?.trail !== undefined ? 1 : 0) };
  }

  getSelectionOffsets() {
    const s = document.getSelection();
    if (!s || !s.rangeCount || !this.el.contains(s.anchorNode)) return null;
    return [this.offsetOf(s.anchorNode, s.anchorOffset), this.offsetOf(s.focusNode, s.focusOffset)];
  }

  setSelectionOffsets([a, b]) {
    const s = document.getSelection();
    const pa = this.pointAt(Math.min(a, this.text.length));
    const pb = this.pointAt(Math.min(b, this.text.length));
    s.setBaseAndExtent(pa.node, pa.offset, pb.node, pb.offset);
  }
}

/** For each word token: does it start / end a paragraph (line)? */
function paragraphEdges(toks) {
  const paraStart = [], paraEnd = [];
  let atStart = true;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === 's') { if (t.s.includes('\n')) atStart = true; continue; }
    paraStart.push(atStart);
    atStart = false;
    const next = toks[i + 1];
    paraEnd.push(!next || (next.t === 's' && (next.s.includes('\n') || i + 2 >= toks.length)));
  }
  return { paraStart, paraEnd };
}

/** Replace the words of `text` with `words`, keeping the original spacing where possible. */
function rebuildText(text, words) {
  const spaces = tokenize(text).filter((t) => t.t === 's').map((t) => t.s);
  const lead = /^\s/.test(text) ? spaces.shift() : '';
  return lead + words.map((w, i) => w.text + (i < words.length - 1 ? (spaces[i] ?? ' ') : '')).join('');
}

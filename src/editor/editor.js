// The editable text layer.
//
// The text is the source of truth. It lives in a contenteditable element with
// one <span class="w"> per word; the font text is transparent and the ink is
// drawn underneath (overlay renderer) or around it (HTML-in-Canvas renderer).
// After every edit the plain text is re-read, re-tokenised and the spans are
// rebuilt, carrying each word's uid and seed across so unchanged words keep
// exactly the same ink.
//
// Two modes decide what deleting does:
//   clean   the writing goes, as in any word processor
//   traces  the writing goes but its trace stays on the page where it was,
//           as part of the paper: white-out for pen, a faint smudge for
//           pencil. The text flows back over it, so new writing goes on top.
//           A word leaves a trace once you've moved on from it, so fixing a
//           typo in the word you're writing leaves nothing.
// The trail (traces mode's record of what was written) quietly follows edits
// made in Clean, so traces only ever come from deletions made in Traces.
//
// Crossing out is not a mode but something you do to words: select them and
// Cross out. They stay in the text, struck through and no longer editable,
// with an optional correction written small above. Accept swaps the struck
// words for the correction; Remove un-strikes them.

import { tokenize, carryIdentity, planTraces, rebaseWords, commitTrail } from './text.js';

export const MODES = ['clean', 'traces'];

const INS_SCALE = 0.72;
export { INS_SCALE };

/** Which on-screen slot a span's ink belongs to (traces have their own). */
export const inkSlot = (span) => ('ghost' in span.dataset ? 'g:' : '') + span.dataset.uid;

/** Elements in the editable that aren't part of the text. */
const outOfText = (el) => 'ghost' in el.dataset || 'trail' in el.dataset || 'fix' in el.dataset;

/** Seeds for the words of a correction, stable per struck word. */
const fixSeed = (seed, i) => ((seed * 31 + i * 7919 + 17) >>> 0) % 0x7fffffff;

export class Editor {
  constructor(el, { getInk, onChange = () => {}, onLayout = () => {} }) {
    this.el = el;
    this.getInk = getInk;
    this.onChange = onChange;
    this.onLayout = onLayout;
    this.text = '';
    this.words = [];
    this.trail = [];
    this.mode = 'clean';
    // How a trace looks: 'whiteout' (pen) or 'erase' (pencil).
    this.traceStyle = 'whiteout';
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
    el.addEventListener('blur', () => this.commit(null));
    document.addEventListener('selectionchange', () => {
      if (document.activeElement === el && !this.composing) this.commit(this.getSelectionOffsets());
    });
  }

  // ---------- public API ----------

  load({ text, words, trail, mode }) {
    this.text = text;
    const texts = tokenize(text).filter((t) => t.t === 'w').map((t) => t.s);
    this.words = words && words.length === texts.length ? words.map((w, i) => ({ ...w, text: texts[i] })) : carryIdentity([], texts);
    this.trail = trail ? trail.map((w) => ({ ...w })) : this.words.map((w) => ({ uid: w.uid, seed: w.seed, text: w.text }));
    this.mode = MODES.includes(mode) ? mode : 'clean';
    this.render(null);
    this.history = [];
    this.hIndex = -1;
    this.pushHistory('load', null, true);
  }

  snapshot() {
    const copy = (l) => l.map((w) => ({ ...w }));
    return { text: this.text, words: copy(this.words), trail: copy(this.trail), mode: this.mode };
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

  /** How traces are drawn right now (null in Clean). */
  get deletion() {
    return this.mode === 'traces' ? this.traceStyle : null;
  }

  /** Are there crossed-out words? */
  get hasCrossOuts() {
    return this.words.some((w) => w.struck);
  }

  /** In Traces, words the caret has left become part of the page for good. */
  commit(sel) {
    if (this.mode !== 'traces') return;
    const busy = new Set();
    if (sel && sel[0] === sel[1] && document.activeElement === this.el) { // a selection isn't writing
      for (let i = 0; i < this.wordRanges.length; i++) {
        const [s, e] = this.wordRanges[i];
        if (sel[1] >= s && sel[1] <= e) busy.add(this.words[i].uid);
      }
    }
    this.trail = commitTrail(this.trail, this.words, busy);
  }

  // ---------- crossing out ----------

  /** Indices of the words the selection touches (or the word at the caret). */
  selectedWords() {
    const sel = this.getSelectionOffsets();
    if (!sel) return [];
    const [a, b] = [Math.min(...sel), Math.max(...sel)];
    const out = [];
    this.wordRanges.forEach(([s, e], i) => {
      if (a === b ? a >= s && a <= e : s < b && e > a) out.push(i);
    });
    return a === b ? out.slice(0, 1) : out;
  }

  /** The run of adjacent struck words around word i, as [first, last]. */
  struckRun(i) {
    if (!this.words[i]?.struck) return null;
    let s = i, e = i;
    while (s > 0 && this.words[s - 1].struck) s--;
    while (e + 1 < this.words.length && this.words[e + 1].struck) e++;
    return [s, e];
  }

  indexOf(uid) { return this.words.findIndex((w) => w.uid === uid); }

  /** Cross out the selected words. Returns the uid that holds the run's correction. */
  crossOut() {
    const idx = this.selectedWords();
    if (!idx.length) return null;
    for (const i of idx) this.words[i].struck = true;
    // one correction per run, kept on its last word
    const [s, e] = this.struckRun(idx[0]);
    const fixes = [];
    for (let i = s; i <= e; i++) { if (this.words[i].fix) fixes.push(this.words[i].fix); delete this.words[i].fix; }
    if (fixes.length) this.words[e].fix = fixes.join(' ');
    this.changed('crossOut');
    return this.words[e].uid;
  }

  /** The correction written above a run of struck words ('' for none). */
  setFix(uid, fix) {
    const run = this.struckRun(this.indexOf(uid));
    if (!run) return;
    for (let i = run[0]; i <= run[1]; i++) delete this.words[i].fix;
    fix = fix.trim().replace(/\s+/g, ' ');
    if (fix) this.words[run[1]].fix = fix;
    this.changed('fix');
  }

  fixOf(uid) {
    const run = this.struckRun(this.indexOf(uid));
    return run ? this.words[run[1]].fix || '' : '';
  }

  /** Un-strike a run: the words go back to ordinary writing. */
  removeCrossOut(uid) {
    const run = this.struckRun(this.indexOf(uid));
    if (!run) return;
    for (let i = run[0]; i <= run[1]; i++) { delete this.words[i].struck; delete this.words[i].fix; }
    this.changed('uncross');
  }

  /** Accept a run (or every run): the struck words give way to their correction. */
  acceptCrossOut(uid = null) {
    const runs = [];
    if (uid) { const r = this.struckRun(this.indexOf(uid)); if (r) runs.push(r); }
    else for (let i = 0; i < this.words.length; i++) { const r = this.struckRun(i); if (r) { runs.push(r); i = r[1]; } }
    if (!runs.length) return;
    const toks = tokenize(this.text);
    const wordTok = [];
    toks.forEach((t, k) => { if (t.t === 'w') wordTok.push(k); });
    for (const [s, e] of runs.reverse()) {
      const fix = this.words[e].fix || '';
      const a = wordTok[s], b = wordTok[e];
      if (fix) {
        toks.splice(a, b - a + 1, { t: 'w', s: fix });
      } else {
        // drop the words and one space next to them, never a line break
        let from = a, to = b;
        if (toks[to + 1]?.t === 's' && !toks[to + 1].s.includes('\n') && (from === 0 || toks[from - 1].s.includes('\n'))) to++;
        else if (from > 0 && toks[from - 1].t === 's' && !toks[from - 1].s.includes('\n')) from--;
        toks.splice(from, to - from + 1);
      }
    }
    const text = toks.map((t) => t.s).join('');
    this.applyText(text, null, 'accept', { noTrace: true });
  }

  /** The writing got bigger or smaller: move the traces to match. */
  rescaleTraces(ratio) {
    const cs = getComputedStyle(this.el);
    const ox = parseFloat(cs.paddingLeft) || 0, oy = parseFloat(cs.paddingTop) || 0;
    for (const e of this.trail) if (e.pos) e.pos = { x: ox + (e.pos.x - ox) * ratio, y: oy + (e.pos.y - oy) * ratio };
  }

  /** Accept every correction and drop every trace: a clean copy of the text. */
  cleanCopy() {
    this.acceptCrossOut();
    for (const w of this.words) { delete w.struck; delete w.fix; }
    this.trail = this.words.map((w) => ({ uid: w.uid, seed: w.seed, text: w.text }));
    this.changed('cleanCopy');
  }

  /** A blank page, with no traces. Undo brings the old page back. */
  clear() {
    this.applyText('', [0, 0], 'clear', { noTrace: true });
    this.trail = [];
    this.render([0, 0]);
    this.history[this.hIndex] = { ...this.snapshot(), sel: [0, 0] };
  }

  changed(type) {
    this.render(this.getSelectionOffsets());
    this.pushHistory(type, this.getSelectionOffsets(), true);
    this.onChange(type);
  }

  /** Redraw one word (current or a trace) with a new seed. */
  reroll(uid) {
    const seed = (Math.random() * 0x7fffffff) | 0;
    let hit = false;
    for (const list of [this.words, this.trail]) {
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
      if (ink) target = ink.advance * unit * (span.dataset.state === 'ins' ? INS_SCALE : 1);
      span.style.letterSpacing = n ? `${((target - natural) / n).toFixed(2)}px` : '';
    }
    // note where every word now sits, before the browser gets to delete any
    // of them (by the time an input event arrives, the spans are gone)
    this.pinTrail();
    this.onLayout();
  }

  unitPx() {
    return (parseFloat(getComputedStyle(this.el).fontSize) || 22) * (27 / 22);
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
    // settle what's been written against the selection as it is now: a quick
    // Select all then Delete can arrive before the selectionchange event does
    if (t.startsWith('delete')) this.commit(this.getSelectionOffsets());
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

  applyText(text, sel, type, { noTrace = false } = {}) {
    const texts = tokenize(text).filter((t) => t.t === 'w').map((t) => t.s);
    const prev = this.words;
    this.words = carryIdentity(prev, texts);
    this.text = text;
    // carry the edit into the trail (see the top of the file)
    const traces = this.mode === 'traces' && !noTrace;
    this.trail = rebaseWords(this.trail, prev, this.words, { keepDeleted: traces, freeze: traces });
    this.render(sel);
    this.commit(sel);
    this.pushHistory(type, sel);
    this.onChange('text');
  }

  /**
   * Note where each written word sits on the page, so that if it is deleted
   * in Traces its trace stays exactly there.
   */
  pinTrail() {
    if (this.mode !== 'traces') return;
    const origin = this.el.getBoundingClientRect();
    const live = new Map(this.words.map((w) => [w.uid, w]));
    for (const e of this.trail) {
      const w = live.get(e.uid);
      // a word still being written counts too: Select all then Delete commits it and removes it at once
      if (!w || (e.text != null && e.text !== w.text)) continue;
      const r = this.spanForUid(e.uid)?.getClientRects()[0];
      if (r) e.pos = { x: r.left - origin.left, y: r.top - origin.top };
    }
  }

  render(sel) {
    const doc = this.el;
    const frag = document.createDocumentFragment();
    const toks = tokenize(this.text);
    const plan = this.mode === 'traces' ? planTraces(this.trail, this.words) : null;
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
        span.dataset.state = w.struck ? 'struck' : 'eq';
        if (w.struck) { span.dataset.struck = ''; span.contentEditable = 'false'; }
        span.textContent = tok.s;
        frag.append(span);
        if (w.struck && w.fix) frag.append(this.fixSpans(w));
        this.wordRanges[wi] = [off, off + tok.s.length];
        wi++;
      } else {
        frag.append(document.createTextNode(tok.s));
      }
      off += tok.s.length;
    }
    if (plan) for (const g of plan.ghostsBefore[this.words.length]) frag.append(this.ghost(g));
    if (this.text.endsWith('\n') || this.text === '') {
      const br = document.createElement('br');
      br.dataset.trail = '';
      frag.append(br);
    }
    doc.replaceChildren(frag);
    if (sel && document.activeElement === doc) this.setSelectionOffsets(sel);
    this.sizeSpans();
    this.placeGhosts();
  }

  /** Traces stay where the word was written, whatever the text does now. */
  placeGhosts() {
    const origin = this.el.getBoundingClientRect();
    for (const g of this.el.querySelectorAll('.ghost[data-x]')) {
      const r = g.getClientRects()[0];
      if (!r) continue;
      const dx = +g.dataset.x - (r.left - origin.left), dy = +g.dataset.y - (r.top - origin.top);
      if (Math.abs(dx) > 0.5) g.style.left = `${parseFloat(g.style.left) + dx}px`;
      if (Math.abs(dy) > 0.5) g.style.top = `${parseFloat(g.style.top) + dy}px`;
    }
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
    if (w.pos) {
      span.classList.add('pinned');
      span.dataset.x = w.pos.x;
      span.dataset.y = w.pos.y;
      span.style.left = `${w.pos.x}px`;
      span.style.top = `${w.pos.y}px`;
    }
    return span;
  }

  /** The correction above a struck run: small words, out of the text. */
  fixSpans(w) {
    const box = document.createElement('span');
    box.className = 'fix';
    box.dataset.fix = '';
    box.contentEditable = 'false';
    w.fix.split(' ').forEach((t, i) => {
      if (i) box.append(' ');
      const s = document.createElement('span');
      s.className = 'w';
      s.dataset.uid = `f:${w.uid}:${i}`;
      s.dataset.seed = fixSeed(w.seed, i);
      s.dataset.state = 'ins';
      s.dataset.run = w.uid;
      s.dataset.owner = w.uid;
      s.textContent = t;
      box.append(s);
    });
    return box;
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
          if (outOfText(c)) continue;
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
      if (n !== this.el && outOfText(n)) { if (n === node) found = count; return; }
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
          if (outOfText(c)) continue;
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

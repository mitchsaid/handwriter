import { HANDS, handById, writerHand } from './hands.js';
import { InkCache } from './ink/cache.js';
import { placeholderBackend, mulberry32, hashString } from './ink/placeholder.js';
import { createPenGPT } from './ink/pengpt.js';
import { Editor } from './editor/editor.js';
import { tokenize, carryIdentity } from './editor/text.js';
import { createHost, supportsHtmlInCanvas } from './render/hosts.js';
import { composePage, drawItem, Animator } from './render/compose.js';
import { toSVG } from './export/svg.js';
import { createHandPicker } from './ui/hand-picker.js';
import { drawItemFx } from './render/fx.js';
import { PENS, PAPERS, penById, paperById, effectivePen, adjustable } from './render/materials.js';

const STORE = 'handwriter:v2';

const SAMPLE =
  'Dear Ada,\n\nThank you for the lovely letter. I read it twice on the train and laughed out loud both times. ' +
  'The garden is finally waking up and the pears \u2014 if the frost holds off \u2014 look promising.\n\nWrite soon,\nJ.';
// crossed out in the sample, with their corrections
const SAMPLE_CROSS_OUTS = { lovely: 'wonderful', finally: '' };

const params = new URLSearchParams(location.search);
const wantRenderer = params.get('renderer');
const canvasOK = supportsHtmlInCanvas();
const rendererKind = wantRenderer === 'overlay' || !canvasOK ? 'overlay' : 'canvas';

const saved = loadSaved();
let hand = handById(saved?.hand);

const stage = document.getElementById('stage');
const doc = document.createElement('div');
doc.id = 'doc';
doc.setAttribute('aria-label', 'Handwritten document');

let layoutQueued = false;
const relayout = () => {
  if (layoutQueued) return;
  layoutQueued = true;
  requestAnimationFrame(() => { layoutQueued = false; editor.sizeSpans(); picker?.update(); });
};

// Ink comes from PenGPT once its weights are loaded; placeholder strokes stand
// in until then, or for good if the model can't run (?ink=placeholder forces it).
const usePenGPT = params.get('ink') !== 'placeholder' && typeof Worker !== 'undefined';
const pengpt = usePenGPT ? createPenGPT({ url: new URL('../weights/hand.npz', import.meta.url), onStatus: modelStatus }) : null;
const modelCache = pengpt && new InkCache(pengpt, { onReady: relayout });
const placeholderCache = new InkCache(placeholderBackend, { onReady: relayout });
const modelReady = () => pengpt && pengpt.state === 'ready';

// The ink last shown in each word slot. While a word's new ink is being
// written, its old ink stays on screen instead of the word blinking out.
const shown = new Map();
function getInk(text, seed, slot) {
  if (modelReady() && hand.writer) {
    const ink = modelCache.get(text, hand, seed);
    if (ink) { if (slot) shown.set(slot, ink); return ink; }
    return (slot && shown.get(slot)) || null;
  }
  const ink = placeholderCache.get(text, hand, seed);
  if (ink && slot && (!pengpt || pengpt.state === 'loading')) shown.set(slot, ink);
  if (shown.size > 20000) shown.clear();
  return ink;
}

const anim = new Animator();
if (matchMedia('(prefers-reduced-motion: reduce)').matches) anim.enabled = false;

let host = null;
const editor = new Editor(doc, {
  getInk,
  onLayout: () => host && host.requestPaint(),
  onChange: () => { save(); syncToolbar(); },
});
host = createHost(rendererKind, stage, doc, paint, { gpu: params.get('gpu') !== 'off' });

// ---------- painting ----------

let metricsCache = { key: '', m: null };
function metrics() {
  const cs = getComputedStyle(doc);
  const font = editor.fontString();
  const key = `${font}|${cs.lineHeight}|${cs.paddingTop}|${cs.paddingLeft}|${doc.offsetWidth}`;
  if (metricsCache.key === key) return metricsCache.m;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = font;
  const tm = ctx.measureText('Hg');
  const asc = tm.fontBoundingBoxAscent, desc = tm.fontBoundingBoxDescent;
  const lineH = parseFloat(cs.lineHeight);
  const padTop = parseFloat(cs.paddingTop), padLeft = parseFloat(cs.paddingLeft);
  const w = doc.offsetWidth;
  const m = {
    asc, desc, lineH,
    firstBase: padTop + (lineH - asc - desc) / 2 + asc,
    unitPx: editor.unitPx(),
    marginRule: padLeft - 22,
  };
  metricsCache = { key, m };
  return m;
}

function compose() {
  const m = metrics();
  return composePage({ doc, getInk, unitPx: m.unitPx, asc: m.asc, correction: editor.deletion });
}

let effects = saved?.effects ?? true;
// What the page is written with and on. The pen also sets how a trace looks.
let pen = penById(saved?.pen ?? (saved?.tool === 'pencil' ? 'pencil' : 'fountain'));
let surface = paperById(saved?.paper);
// the user's adjustments to each pen, by pen id
const penAdjust = saved?.penAdjust && typeof saved.penAdjust === 'object' ? saved.penAdjust : {};
const penNow = () => effectivePen(pen, penAdjust[pen.id]);
const inkColor = () => pen.color;
const penWeight = () => hand.weight * penNow().weight;
let graphite = null;

/** Grainy graphite: a noise tile used as the stroke style for pencil. */
function graphitePattern(ctx) {
  if (graphite) return graphite;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const img = g.createImageData(128, 128);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 52 + rnd() * 30;
    img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v + 6; img.data[i + 3] = 120 + rnd() * 135;
  }
  g.putImageData(img, 0, 0);
  graphite = ctx.createPattern(c, 'repeat');
  // one grain per device pixel, so graphite stays fine-grained on sharp screens
  graphite.setTransform(new DOMMatrix().scale(1 / (window.devicePixelRatio || 1)));
  return graphite;
}

function drawPatch(ctx, item, t) {
  if (t <= 0) return;
  const p = new Path2D();
  item.fill.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
  p.closePath();
  ctx.save();
  ctx.globalAlpha = Math.min(1, t * 1.5);
  ctx.fillStyle = '#fffefb';
  ctx.shadowColor = 'rgba(60, 50, 30, 0.18)';
  ctx.shadowBlur = 1.5;
  ctx.shadowOffsetY = 0.5;
  ctx.fill(p);
  ctx.restore();
}
/**
 * A rubbed-out pencil word. An eraser never gets everything: it scrubs back
 * and forth, so some bits of graphite survive in patches, the rest is smeared
 * into a grey haze over the scrubbed area, and the pressure of the pencil
 * leaves faint grooves in the paper where the strokes were. Built once per
 * word in a small offscreen canvas.
 */
function drawErased(ctx, item, t, weight, pen) {
  if (t <= 0) return;
  const scale = ctx.getTransform().a || 1;
  const key = `${weight}|${scale}|${pen.id}|${pen.flow}`;
  if (!item.erased || item.erased.key !== key) item.erased = { key, ...buildErased(item, weight, pen, scale) };
  const e = item.erased;
  if (!e.canvas) return;
  ctx.save();
  ctx.globalAlpha *= Math.min(1, t * 1.5);
  ctx.drawImage(e.canvas, e.x, e.y, e.w, e.h);
  ctx.restore();
}

function buildErased(item, weight, pen, scale) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of item.strokes) for (const [x, y] of s) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  if (!isFinite(x0)) return {};
  const pad = 8;
  x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  const W = Math.ceil((x1 - x0) * scale), H = Math.ceil((y1 - y0) * scale);
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; };
  const local = (c) => { const g = c.getContext('2d'); g.setTransform(scale, 0, 0, scale, -x0 * scale, -y0 * scale); return g; };
  const rng = mulberry32(hashString(item.id));
  // the word as it was written
  const word = mk(W, H);
  const wg = local(word);
  wg.fillStyle = wg.strokeStyle = graphitePattern(wg);
  wg.lineCap = wg.lineJoin = 'round';
  drawItemFx(wg, { ...item, fx: null }, 1, weight, pen);
  // the eraser: overlapping back-and-forth scrubs, each taking most of what it covers
  const left = mk(W, H);
  const lg = left.getContext('2d');
  lg.drawImage(word, 0, 0);
  const sg = local(left);
  sg.globalCompositeOperation = 'destination-out';
  sg.lineCap = sg.lineJoin = 'round';
  const midY = (y0 + y1) / 2, h = y1 - y0;
  for (let pass = 0; pass < 3; pass++) {
    sg.globalAlpha = [0.9, 0.75, 0.6][pass];
    sg.lineWidth = h * (0.35 + rng() * 0.2);
    sg.beginPath();
    const tilt = (rng() - 0.5) * 0.5;
    let x = x0 + rng() * 6, up = rng() < 0.5;
    sg.moveTo(x, midY);
    while (x < x1) {
      x += 3 + rng() * 6;
      const y = midY + (up ? -1 : 1) * h * (0.15 + rng() * 0.25) + (x - x0) * tilt * 0.1;
      sg.lineTo(x, y);
      up = !up;
    }
    sg.stroke();
  }
  // smeared graphite: a cheap blur of the original word, by shrinking and enlarging it
  const out = mk(W, H);
  const og = out.getContext('2d');
  const tiny = mk(Math.ceil(W / 7), Math.ceil(H / 7));
  const tg = tiny.getContext('2d');
  tg.imageSmoothingQuality = 'high';
  tg.drawImage(word, 0, 0, tiny.width, tiny.height);
  og.imageSmoothingQuality = 'high';
  og.globalAlpha = 0.2;
  og.drawImage(tiny, -W * 0.02, 0, W * 1.04, H);
  // what the eraser missed
  og.globalAlpha = 0.55;
  og.drawImage(left, 0, 0);
  // and the grooves the pencil pressed into the paper
  og.globalAlpha = 0.07;
  og.drawImage(word, 0, 0);
  return { canvas: out, x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

let grain = null, grainFor = null;
let bleedCanvas = null;

/** A tile of paper grain for renderers without the WebGL pass. */
function grainPattern(ctx) {
  if (grain && grainFor === surface) return grain;
  grainFor = surface;
  const amt = Math.min(2, surface.grain);
  const c = document.createElement('canvas');
  c.width = c.height = 192;
  const g = c.getContext('2d');
  const img = g.createImageData(192, 192);
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 120 + rnd() * 70;
    img.data[i] = v; img.data[i + 1] = v * 0.97; img.data[i + 2] = v * 0.9; img.data[i + 3] = (10 + rnd() * 14) * amt;
  }
  g.putImageData(img, 0, 0);
  // a few fibres
  g.strokeStyle = `rgba(120, 100, 70, ${0.05 * Math.min(2, surface.fibre)})`;
  for (let k = 0; k < 40; k++) {
    const x = rnd() * 192, y = rnd() * 192, a = (rnd() - 0.5) * 0.6;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * 30, y + Math.sin(a) * 30); g.stroke();
  }
  grain = ctx.createPattern(c, 'repeat');
  return grain;
}

function paint({ paper, ink, w, h, gpu }) {
  const m = metrics();
  host.effects = effects;
  // paper
  host.surface = surface;
  paper.fillStyle = surface.color;
  paper.fillRect(0, 0, w, h);
  if (!gpu) { paper.fillStyle = grainPattern(paper); paper.fillRect(0, 0, w, h); } // the paper doesn't change with ink effects
  paper.lineWidth = 1;
  if (surface.lines) {
    paper.strokeStyle = surface.lines;
    paper.beginPath();
    for (let y = m.firstBase + m.desc * 0.35; y < h - 8; y += m.lineH) { paper.moveTo(0, Math.round(y) + 0.5); paper.lineTo(w, Math.round(y) + 0.5); }
    paper.stroke();
  }
  if (surface.margin) {
    paper.strokeStyle = surface.margin;
    paper.beginPath();
    paper.moveTo(Math.round(m.marginRule) + 0.5, 0); paper.lineTo(Math.round(m.marginRule) + 0.5, h);
    paper.stroke();
  }
  // ink
  const pencil = !!pen.pencil;
  const fxPen = penNow();
  host.pen = fxPen;
  host.inkColor = inkColor();
  ink.strokeStyle = pencil && effects ? graphitePattern(ink) : inkColor();
  ink.fillStyle = ink.strokeStyle;
  ink.lineCap = 'round';
  ink.lineJoin = 'round';
  const now = performance.now();
  let animating = false;
  const items = compose();
  const progress = items.map((item) => {
    const t = anim.progress(item, now);
    if (t < 1) animating = true;
    return t;
  });
  const weightOf = (item) => (item.kind === 'note' ? penWeight() * 0.8 : penWeight());
  let target = ink;
  const bleed = Math.min(1.6, fxPen.bleed * surface.bleed);
  if (effects && !gpu && bleed > 0.02) {
    // Simple bleed for renderers without the WebGL pass: draw the ink once
    // offscreen, then lay a faint blurred copy under the sharp one.
    const W = ink.canvas.width, H = ink.canvas.height;
    if (!bleedCanvas) bleedCanvas = document.createElement('canvas');
    if (bleedCanvas.width !== W || bleedCanvas.height !== H) { bleedCanvas.width = W; bleedCanvas.height = H; }
    target = bleedCanvas.getContext('2d');
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.clearRect(0, 0, W, H);
    target.setTransform(ink.getTransform());
    Object.assign(target, { strokeStyle: ink.strokeStyle, fillStyle: ink.fillStyle, lineCap: 'round', lineJoin: 'round' });
  }
  items.forEach((item, i) => {
    if (item.fill) return drawPatch(target, item, progress[i]);
    if (item.kind === 'trace') return drawErased(target, item, progress[i], weightOf(item), fxPen);
    const wgt = weightOf(item);
    if (effects) drawItemFx(target, item, progress[i], wgt, fxPen);
    else { target.lineWidth = wgt; drawItem(target, item, progress[i]); }
  });
  if (target !== ink) {
    ink.save();
    ink.setTransform(1, 0, 0, 1, 0, 0);
    ink.globalAlpha = 0.45 * Math.min(1.3, bleed);
    ink.filter = `blur(${(window.devicePixelRatio || 1) * (0.5 + 0.5 * bleed)}px)`;
    ink.drawImage(bleedCanvas, 0, 0);
    ink.filter = 'none';
    ink.globalAlpha = 1;
    ink.drawImage(bleedCanvas, 0, 0);
    ink.restore();
  }
  return animating;
}

// ---------- toolbar ----------

const $ = (id) => document.getElementById(id);
let picker = null;
function setHand(h) {
  hand = h;
  editor.sizeSpans();
  picker.update();
  save();
}
picker = createHandPicker({
  root: $('hand-picker'),
  featured: HANDS,
  getWriters: () => (modelReady() ? pengpt.writers : []),
  handFor: writerHand,
  previewInk: (text, h, seed) => (modelReady() ? modelCache.get(text, h, seed, { priority: 0 }) : null),
  onPick: setHand,
  getHand: () => hand,
});
picker.update();

function modelStatus(st) {
  const el = $('model-status');
  document.body.dataset.model = st.state;
  if (st.state === 'loading') {
    el.textContent = st.total ? `Loading PenGPT handwriting model… ${Math.round((100 * st.got) / st.total)}%` : 'Loading PenGPT handwriting model…';
  } else if (st.state === 'ready') {
    el.textContent = `Ink by PenGPT, running on this device${st.simd ? '' : ' (slow mode, no WebAssembly SIMD)'}.`;
    relayout();
  } else {
    el.textContent = `PenGPT couldn't start (${st.error}), so the ink is placeholder strokes.`;
    relayout();
  }
}
if (!pengpt) modelStatus({ state: 'failed', error: 'turned off' });
else modelStatus({ state: 'loading' });

for (const btn of document.querySelectorAll('button[data-mode]')) {
  btn.addEventListener('mousedown', (e) => e.preventDefault()); // keep the caret where it is
  btn.addEventListener('click', () => editor.setMode(btn.dataset.mode));
}

// ---------- crossing out ----------

const menu = $('struck-menu');
const fixForm = $('fix-editor');
const fixInput = $('fix-input');
let menuUid = null;

/** Put a popover just above a word. */
function placeAbove(el, span) {
  const r = span.getBoundingClientRect(), s = stage.getBoundingClientRect();
  el.hidden = false;
  el.style.left = `${Math.max(4, Math.min(r.left - s.left - 6, s.width - el.offsetWidth - 4))}px`;
  el.style.top = `${r.top - s.top - el.offsetHeight - metrics().unitPx * 1.1}px`;
}
function closePopovers() { menu.hidden = true; fixForm.hidden = true; menuUid = null; }

function openFixEditor(uid) {
  menu.hidden = true;
  menuUid = uid;
  fixInput.value = editor.fixOf(uid);
  placeAbove(fixForm, editor.spanForUid(uid));
  fixInput.focus();
  fixInput.select();
}
function crossOut() {
  const uid = editor.crossOut();
  if (uid) openFixEditor(uid);
}
$('cross-out').addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
$('cross-out').addEventListener('click', crossOut);
doc.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyX') { e.preventDefault(); crossOut(); }
});
fixForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const uid = menuUid;
  closePopovers();
  if (uid) editor.setFix(uid, fixInput.value);
  doc.focus();
});
fixInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePopovers(); doc.focus(); } });
// a click on a crossed-out word or its correction offers what to do with it
doc.addEventListener('click', (e) => {
  const span = e.target.closest?.('[data-struck], [data-owner]');
  if (!span) return;
  const uid = span.dataset.owner || span.dataset.uid;
  menuUid = uid;
  menu.querySelector('[data-act=accept]').textContent = editor.fixOf(uid) ? 'Accept correction' : 'Delete words';
  menu.querySelector('[data-act=fix]').textContent = editor.fixOf(uid) ? 'Edit correction' : 'Add correction';
  placeAbove(menu, span);
});
menu.addEventListener('mousedown', (e) => e.preventDefault());
menu.addEventListener('click', (e) => {
  const act = e.target.dataset.act, uid = menuUid;
  if (!act || !uid) return;
  if (act === 'fix') return openFixEditor(uid);
  closePopovers();
  if (act === 'accept') editor.acceptCrossOut(uid);
  else editor.removeCrossOut(uid);
});
document.addEventListener('pointerdown', (e) => {
  if (!menu.contains(e.target) && !fixForm.contains(e.target) && !e.target.closest?.('[data-struck], [data-owner], #cross-out')) closePopovers();
});
$('accept-all').addEventListener('click', () => { closePopovers(); editor.acceptCrossOut(); });

$('reroll').addEventListener('mousedown', (e) => e.preventDefault());
$('reroll').addEventListener('click', () => {
  const uid = editor.wordUidAtCaret();
  if (uid) editor.reroll(uid);
});
/** Write the whole page again, stroke by stroke. */
function rewrite() {
  anim.state.clear();
  anim.queueEnd = 0;
  host.requestPaint();
}
$('replay').addEventListener('click', rewrite);
$('export').addEventListener('click', exportSVG);
const penSel = $('pen');
const paperSel = $('paper');
penSel.append(...PENS.map((p) => new Option(p.name, p.id)));
paperSel.append(...PAPERS.map((p) => new Option(p.name, p.id)));
penSel.value = pen.id;
paperSel.value = surface.id;
editor.setTraceStyle(pen.trace);
penSel.addEventListener('change', () => {
  pen = penById(penSel.value);
  editor.setTraceStyle(pen.trace);
  if (!adjustPanel.hidden) buildAdjust();
  syncToolbar();
  rewrite(); // a new pen writes the page again, so you see it go down in that pen
  save();
});

// ---------- pen settings ----------

const adjustBtn = $('adjust');
const adjustPanel = $('adjust-panel');
function buildAdjust() {
  const rows = adjustPanel.querySelector('.adjust-rows');
  rows.replaceChildren();
  for (const a of adjustable(pen)) {
    const id = `adj-${a.key}`;
    const label = Object.assign(document.createElement('label'), { htmlFor: id, textContent: a.label });
    const input = Object.assign(document.createElement('input'), { type: 'range', id, min: a.min, max: a.max, step: a.step });
    input.value = penAdjust[pen.id]?.[a.key] ?? pen[a.key];
    input.addEventListener('input', () => {
      penAdjust[pen.id] = { ...penAdjust[pen.id], [a.key]: +input.value };
      host.requestPaint();
      if (a.key === 'weight') editor.sizeSpans();
      save();
    });
    const ends = document.createElement('div');
    ends.className = 'ends';
    ends.append(...a.ends.map((t) => Object.assign(document.createElement('span'), { textContent: t })));
    rows.append(label, input, ends);
  }
  adjustPanel.querySelector('.adjust-note').textContent = `${pen.name} settings`;
}
function toggleAdjust(open = adjustPanel.hidden) {
  adjustPanel.hidden = !open;
  adjustBtn.setAttribute('aria-expanded', String(open));
  if (!open) return;
  buildAdjust();
  const b = adjustBtn.getBoundingClientRect(), bar = adjustPanel.offsetParent?.getBoundingClientRect() || { left: 0, top: 0 };
  adjustPanel.style.left = `${Math.max(8, Math.min(b.left - bar.left, innerWidth - adjustPanel.offsetWidth - 8))}px`;
  adjustPanel.style.top = `${b.bottom - bar.top + 6}px`;
}
adjustBtn.addEventListener('click', () => toggleAdjust());
$('adjust-reset').addEventListener('click', () => {
  delete penAdjust[pen.id];
  buildAdjust();
  editor.sizeSpans();
  host.requestPaint();
  save();
});
document.addEventListener('pointerdown', (e) => {
  if (!adjustPanel.hidden && !adjustPanel.contains(e.target) && e.target !== adjustBtn) toggleAdjust(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !adjustPanel.hidden) toggleAdjust(false); });

// writing size: scales the font (and so the line spacing and the ink)
const sizeSel = $('size');
let size = [0.8, 1, 1.25, 1.5].includes(saved?.size) ? saved.size : 1;
sizeSel.value = String(size);
doc.style.setProperty('--size', size);
sizeSel.addEventListener('change', () => {
  const ratio = +sizeSel.value / size;
  size = +sizeSel.value;
  doc.style.setProperty('--size', size);
  editor.rescaleTraces(ratio);
  editor.widthCache.clear();
  editor.render(editor.getSelectionOffsets());
  rewrite(); // the page is written again at the new size
  save();
});

paperSel.addEventListener('change', () => {
  surface = paperById(paperSel.value);
  host.requestPaint();
  save();
});
const fxBtn = $('effects');
const syncFx = () => fxBtn.setAttribute('aria-pressed', String(effects));
syncFx();
fxBtn.addEventListener('click', () => {
  effects = !effects;
  syncFx();
  host.requestPaint();
  save();
});
function resetSample() {
  localStorage.removeItem(STORE);
  editor.load(sampleState());
  anim.state.clear(); anim.queueEnd = 0;
  host.requestPaint();
}
$('reset').addEventListener('click', resetSample);

// Start over: a clean copy of the text, a blank page, or the sample
const startBtn = $('start-over');
const startMenu = $('start-over-menu');
function toggleStart(open = startMenu.hidden) {
  startMenu.hidden = !open;
  startBtn.setAttribute('aria-expanded', String(open));
  if (!open) return;
  const b = startBtn.getBoundingClientRect(), bar = startMenu.offsetParent?.getBoundingClientRect() || { left: 0, top: 0 };
  startMenu.style.left = `${Math.max(8, Math.min(b.left - bar.left, innerWidth - startMenu.offsetWidth - 8))}px`;
  startMenu.style.top = `${b.bottom - bar.top + 6}px`;
}
startBtn.addEventListener('click', () => toggleStart());
startMenu.addEventListener('click', (e) => {
  const act = e.target.closest('[data-start]')?.dataset.start;
  if (!act) return;
  toggleStart(false);
  closePopovers();
  if (act === 'clean') editor.cleanCopy();
  else if (act === 'blank') { editor.clear(); doc.focus(); }
  else resetSample();
});
document.addEventListener('pointerdown', (e) => {
  if (!startMenu.hidden && !startMenu.contains(e.target) && e.target !== startBtn) toggleStart(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !startMenu.hidden) toggleStart(false); });

const badge = $('renderer');
badge.textContent = host.label;
badge.title = canvasOK
  ? 'This browser supports HTML-in-Canvas. Add ?renderer=overlay to the URL to try the fallback.'
  : 'HTML-in-Canvas is not available in this browser (Chrome/Edge 157+). Using the overlay fallback.';
const switchLink = $('switch-renderer');
if (canvasOK) {
  switchLink.href = rendererKind === 'canvas' ? '?renderer=overlay' : '?';
  switchLink.textContent = rendererKind === 'canvas' ? 'Try fallback' : 'Use HTML-in-Canvas';
} else switchLink.remove();

// What deleting does in each mode, said in one line under the toolbar.
const MODE_HINTS = {
  clean: () => 'Clean: deleting removes the writing completely. Select words and Cross out to strike them through, with an optional correction above.',
  traces: () => (pen.pencil
    ? 'Traces: deleted words are rubbed out but a faint smudge stays on the page, and the text flows over it.'
    : 'Traces: deleted words are covered with white-out that stays on the page, and the text flows over it.') +
    ' A word leaves a trace once you move on from it.',
};

function syncToolbar() {
  for (const btn of document.querySelectorAll('button[data-mode]')) btn.setAttribute('aria-pressed', String(btn.dataset.mode === editor.mode));
  document.body.dataset.mode = editor.mode;
  $('mode-hint').textContent = MODE_HINTS[editor.mode]();
  $('accept-all').hidden = !editor.hasCrossOuts;
}

// ---------- re-roll on hover ----------

const hoverBtn = $('hover-reroll');
let hoverUid = null;
stage.addEventListener('pointermove', (e) => {
  const span = e.target.closest?.('.w');
  if (!span || span.dataset.state === 'ins') return; // corrections keep their ink
  hoverUid = span.dataset.uid;
  const r = span.getBoundingClientRect(), s = stage.getBoundingClientRect();
  hoverBtn.style.left = `${r.right - s.left + 2}px`;
  hoverBtn.style.top = `${r.top - s.top - 14}px`;
  hoverBtn.hidden = false;
});
stage.addEventListener('pointerleave', () => { hoverBtn.hidden = true; });
hoverBtn.addEventListener('mousedown', (e) => e.preventDefault());
hoverBtn.addEventListener('click', () => { if (hoverUid) editor.reroll(hoverUid); });

// ---------- export ----------

async function settleInk() {
  for (let i = 0; i < 50; i++) {
    await placeholderCache.settle();
    if (modelCache) await modelCache.settle();
    editor.sizeSpans();
    await new Promise((r) => requestAnimationFrame(r));
    if (!placeholderCache.pending.size && !(modelCache && modelCache.pending.size)) return;
  }
}

let lastExport = null;
async function exportSVG() {
  await settleInk();
  editor.sizeSpans();
  await new Promise((r) => requestAnimationFrame(r));
  const items = compose();
  // A plotter can't paint white-out or erase: export only what stays on the page.
  const kept = items.filter((it) => !it.deleted);
  const svg = toSVG(kept, { width: doc.offsetWidth, height: doc.offsetHeight, strokeWidth: penWeight(), color: inkColor() });
  window.__lastSVG = svg; // for tests
  if (lastExport) URL.revokeObjectURL(lastExport.url);
  lastExport = { svg, url: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })) };
  $('export-preview').src = lastExport.url;
  const strokes = kept.reduce((n, it) => n + it.strokes.length, 0);
  $('export-stats').textContent = `${strokes} strokes · ${editor.mode === 'traces' ? 'painted-over and erased words left out' : 'as shown'} · ${(svg.length / 1024).toFixed(0)} KB`;
  const dlg = $('export-dialog');
  if (!dlg.open) dlg.showModal();
}

$('export-download').addEventListener('click', () => {
  if (!lastExport) return;
  const a = document.createElement('a');
  a.href = lastExport.url;
  a.download = `handwriter-${editor.mode}.svg`;
  document.body.append(a);
  a.click();
  a.remove();
});
$('export-copy').addEventListener('click', async (e) => {
  if (!lastExport) return;
  try {
    await navigator.clipboard.writeText(lastExport.svg);
    e.target.textContent = 'Copied';
  } catch {
    e.target.textContent = 'Copy blocked';
  }
  setTimeout(() => { e.target.textContent = 'Copy SVG'; }, 1500);
});

// ---------- persistence ----------

function sampleState() {
  const texts = (t) => tokenize(t).filter((x) => x.t === 'w').map((x) => x.s);
  const words = carryIdentity([], texts(SAMPLE));
  for (const w of words) if (w.text in SAMPLE_CROSS_OUTS) {
    w.struck = true;
    if (SAMPLE_CROSS_OUTS[w.text]) w.fix = SAMPLE_CROSS_OUTS[w.text];
  }
  return { text: SAMPLE, words, mode: 'clean' };
}

function loadSaved() {
  try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { return null; }
}

let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORE, JSON.stringify({ ...editor.snapshot(), hand: hand.id, effects, pen: pen.id, penAdjust, paper: surface.id, size })); } catch {}
  }, 300);
}

// ---------- boot ----------

if (saved && typeof saved.text === 'string') editor.load(saved);
else editor.load(sampleState());
syncToolbar();
window.handwriter = { editor, pengpt, modelCache, placeholderCache, anim, host, compose, exportSVG, settleInk, get hand() { return hand; } };

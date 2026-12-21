import { HANDS, handById, writerHand } from './hands.js';
import { InkCache } from './ink/cache.js';
import { placeholderBackend } from './ink/placeholder.js';
import { createPenGPT } from './ink/pengpt.js';
import { Editor } from './editor/editor.js';
import { tokenize, carryIdentity } from './editor/text.js';
import { createHost, supportsHtmlInCanvas } from './render/hosts.js';
import { composePage, drawItem, Animator } from './render/compose.js';
import { toSVG } from './export/svg.js';

const STORE = 'handwriter:v1';

const SAMPLE_BASELINE =
  'Dear Ada,\n\nThank you for the lovely letter. I read it twice on the train and laughed both times. ' +
  'The garden is finally waking up and the pears look promising.\n\nWrite soon,\nJ.';
const SAMPLE_CURRENT =
  'Dear Ada,\n\nThank you for the wonderful letter. I read it twice on the train and laughed out loud both times. ' +
  'The garden is waking up and the pears \u2014 if the frost holds off and the birds behave \u2014 look promising.\n\nWrite soon,\nJ.';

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
  requestAnimationFrame(() => { layoutQueued = false; editor.sizeSpans(); });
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
host = createHost(rendererKind, stage, doc, paint);

// ---------- painting ----------

let metricsCache = { key: '', m: null };
function metrics() {
  const cs = getComputedStyle(doc);
  const font = editor.fontString();
  const key = `${font}|${cs.lineHeight}|${cs.paddingTop}|${cs.paddingRight}|${doc.offsetWidth}`;
  if (metricsCache.key === key) return metricsCache.m;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = font;
  const tm = ctx.measureText('Hg');
  const asc = tm.fontBoundingBoxAscent, desc = tm.fontBoundingBoxDescent;
  const lineH = parseFloat(cs.lineHeight);
  const padTop = parseFloat(cs.paddingTop), padRight = parseFloat(cs.paddingRight);
  const w = doc.offsetWidth;
  const m = {
    asc, desc, lineH,
    firstBase: padTop + (lineH - asc - desc) / 2 + asc,
    unitPx: editor.unitPx(),
    hasMargin: padRight >= 150,
    marginRule: w - padRight + 12,
    marginLeft: w - padRight + 28,
    marginRight: w - 24,
  };
  metricsCache = { key, m };
  return m;
}

function compose() {
  const m = metrics();
  return composePage({ doc, getInk, unitPx: m.unitPx, asc: m.asc, marginLeft: m.marginLeft, marginRight: m.marginRight });
}

function paint(ctx, w, h) {
  const m = metrics();
  // paper
  ctx.fillStyle = '#fbf8f1';
  ctx.fillRect(0, 0, w, h);
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(70, 110, 170, 0.16)';
  ctx.beginPath();
  for (let y = m.firstBase + m.desc * 0.35; y < h - 8; y += m.lineH) { ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(w, Math.round(y) + 0.5); }
  ctx.stroke();
  if (m.hasMargin) {
    ctx.strokeStyle = 'rgba(200, 80, 80, 0.28)';
    ctx.beginPath();
    ctx.moveTo(Math.round(m.marginRule) + 0.5, 0); ctx.lineTo(Math.round(m.marginRule) + 0.5, h);
    ctx.stroke();
  }
  // ink
  ctx.strokeStyle = hand.color;
  ctx.lineWidth = hand.weight;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const now = performance.now();
  let animating = false;
  for (const item of compose()) {
    const t = anim.progress(item, now);
    if (t < 1) animating = true;
    ctx.lineWidth = item.kind === 'note' ? hand.weight * 0.8 : hand.weight;
    drawItem(ctx, item, t);
  }
  return animating;
}

// ---------- toolbar ----------

const $ = (id) => document.getElementById(id);
const handSel = $('hand');
function fillHands() {
  handSel.replaceChildren(...HANDS.map((h) => new Option(h.name, h.id)));
  if (!HANDS.some((h) => h.id === hand.id)) handSel.append(new Option(hand.name, hand.id));
  handSel.value = hand.id;
}
function setHand(h) {
  hand = h;
  fillHands();
  editor.sizeSpans();
  save();
}
fillHands();
handSel.addEventListener('change', () => setHand(handById(handSel.value)));
$('another').addEventListener('click', () => {
  if (!modelReady()) return;
  const ws = pengpt.writers;
  setHand(writerHand(ws[Math.floor(Math.random() * ws.length)]));
});

function modelStatus(st) {
  const el = $('model-status');
  document.body.dataset.model = st.state;
  $('another').disabled = st.state !== 'ready';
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

for (const btn of document.querySelectorAll('[data-view]')) {
  btn.addEventListener('click', () => editor.setView(btn.dataset.view));
}
$('accept').addEventListener('click', () => editor.accept());
$('discard').addEventListener('click', () => editor.discard());
$('reroll').addEventListener('mousedown', (e) => e.preventDefault());
$('reroll').addEventListener('click', () => {
  const uid = editor.wordUidAtCaret();
  if (uid) editor.reroll(uid);
});
$('replay').addEventListener('click', () => {
  anim.state.clear();
  anim.queueEnd = 0;
  host.requestPaint();
});
$('export').addEventListener('click', exportSVG);
$('reset').addEventListener('click', () => {
  localStorage.removeItem(STORE);
  editor.load({ ...sampleState(), view: 'draft' });
  anim.state.clear(); anim.queueEnd = 0;
  host.requestPaint();
});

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

function syncToolbar() {
  for (const btn of document.querySelectorAll('[data-view]')) btn.setAttribute('aria-pressed', String(btn.dataset.view === editor.view));
  document.body.dataset.view = editor.view;
  const changes = editor.baseline.length !== editor.words.length || editor.baseline.some((w, i) => w.text !== editor.words[i]?.text);
  $('accept').disabled = !changes;
  $('discard').disabled = !changes;
}

// ---------- re-roll on hover ----------

const hoverBtn = $('hover-reroll');
let hoverUid = null;
stage.addEventListener('pointermove', (e) => {
  const span = e.target.closest?.('.w');
  if (!span || span.dataset.state === 'margin') return;
  hoverUid = span.dataset.uid;
  const r = span.getBoundingClientRect(), s = stage.getBoundingClientRect();
  const m = metrics();
  const raised = span.dataset.state === 'ins' ? m.unitPx * 0.95 : 0;
  hoverBtn.style.left = `${r.right - s.left + 2}px`;
  hoverBtn.style.top = `${r.top - s.top - raised - 14}px`;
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
  const svg = toSVG(items, { width: doc.offsetWidth, height: doc.offsetHeight, strokeWidth: hand.weight, color: hand.color });
  window.__lastSVG = svg; // for tests
  if (lastExport) URL.revokeObjectURL(lastExport.url);
  lastExport = { svg, url: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })) };
  $('export-preview').src = lastExport.url;
  const strokes = items.reduce((n, it) => n + it.strokes.length, 0);
  $('export-stats').textContent = `${strokes} strokes · ${editor.view === 'draft' ? 'Draft view, with corrections' : 'Clean copy'} · ${(svg.length / 1024).toFixed(0)} KB`;
  const dlg = $('export-dialog');
  if (!dlg.open) dlg.showModal();
}

$('export-download').addEventListener('click', () => {
  if (!lastExport) return;
  const a = document.createElement('a');
  a.href = lastExport.url;
  a.download = `handwriter-${editor.view}.svg`;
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
  const baseline = carryIdentity([], texts(SAMPLE_BASELINE));
  const words = carryIdentity(baseline, texts(SAMPLE_CURRENT));
  return { text: SAMPLE_CURRENT, words, baseline };
}

function loadSaved() {
  try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { return null; }
}

let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORE, JSON.stringify({ ...editor.snapshot(), hand: hand.id })); } catch {}
  }, 300);
}

// ---------- boot ----------

if (saved && typeof saved.text === 'string') editor.load(saved);
else editor.load({ ...sampleState(), view: 'draft' });
syncToolbar();
window.handwriter = { editor, pengpt, modelCache, placeholderCache, anim, host, compose, exportSVG, settleInk, get hand() { return hand; } };

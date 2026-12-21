// Runs the PenGPT handwriting model off the main thread.
//
// Messages in:
//   {type: 'load', url}
//   {type: 'write', id, word, writer, anchor, seed, temperature}
// Messages out:
//   {type: 'progress', got, total}
//   {type: 'ready', writers, simd}
//   {type: 'ink', id, ink}            ink in Handwriter units (see placeholder.js)
//   {type: 'error', id?, error}

import { npz, Pen, accelerate, mulberry, spans } from '../../vendor/pengpt/pen.js';

// PenGPT writes in units where a line is 0.55 tall and capitals are about
// 0.2; Handwriter's ink units put capitals at about 0.8.
const SCALE = 4;

let pen = null;
const anchorTokens = new Map();
const bytes = (s) => new TextEncoder().encode(s).length;

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      const buf = await download(m.url);
      pen = new Pen(await npz(buf));
      let simd = true;
      await accelerate(pen).catch(() => { simd = false; });
      postMessage({ type: 'ready', writers: pen.writers.slice(1), simd });
    } else if (m.type === 'write') {
      postMessage({ type: 'ink', id: m.id, ink: write(m) });
    }
  } catch (e) {
    postMessage({ type: 'error', id: m.id, error: String(e && e.message || e) });
  }
};

async function download(url) {
  const r = await fetch(url).catch(() => null);
  if (!r || !r.ok) {
    // Some hosts can't serve .npz files. scripts/weights-module.mjs makes
    // <weights>.js, the same bytes as a base64 module, for those hosts.
    try {
      const { default: b64 } = await import(String(url).replace(/(\?|$)/, '.js$1'));
      const bin = atob(b64), out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out.buffer;
    } catch {
      throw new Error(`weights not found (${r ? r.status : 'network error'})`);
    }
  }
  const total = +r.headers.get('content-length') || 0;
  if (!r.body) return r.arrayBuffer();
  const chunks = [];
  let got = 0, last = 0;
  for (const reader = r.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (got - last > 262144) { last = got; postMessage({ type: 'progress', got, total }); }
  }
  return new Blob(chunks).arrayBuffer();
}

/** Tokens for one word, conditioned on the hand and one fixed anchor word. */
function wordPoints(word, writer, anchor, seed, temperature) {
  let prefix = [], text = word;
  if (anchor && bytes(`${anchor} ${word}`) <= pen.max_text_length) {
    const key = `${writer}\u0001${anchor}`;
    if (!anchorTokens.has(key)) anchorTokens.set(key, pen.tokens(anchor, writer, [], 0, null, mulberry(0))[0] || []);
    const at = anchorTokens.get(key);
    if (at.length) { prefix = [at]; text = `${anchor} ${word}`; }
  }
  const toks = pen.tokens(text, writer, prefix, temperature, null, mulberry(seed));
  return pen.decode(toks.flat());
}

// Characters the model never saw in training, mapped to ones it did.
const PLAIN = { '\u2014': '-', '\u2013': '-', '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"', '\u2026': '...', '\u00a0': ' ' };

function write({ word: typed, writer, anchor, seed, temperature }) {
  const word = typed.replace(/[\u2013\u2014\u2018\u2019\u201c\u201d\u2026\u00a0]/g, (c) => PLAIN[c]);
  // The model reads at most max_text_length bytes; very long "words" are
  // written in pieces and joined.
  const pieces = [];
  let cur = '';
  for (const ch of word) {
    if (bytes(cur + ch) > pen.max_text_length - 12) { pieces.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur) pieces.push(cur);

  const strokes = [];
  let x = 0;
  for (const piece of pieces) {
    const p = wordPoints(piece, writer, anchor, seed, temperature);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < p.length; i += 3) { lo = Math.min(lo, p[i]); hi = Math.max(hi, p[i]); }
    if (!Number.isFinite(lo)) continue;
    for (const [a, b] of spans(p)) {
      const s = [];
      for (let i = a; i < b; i++) s.push([round((p[3 * i] - lo) * SCALE + x), round(-p[3 * i + 1] * SCALE)]);
      strokes.push(s);
    }
    x += (hi - lo) * SCALE + 0.05;
  }
  const advance = Math.max(0.2, x - 0.05);
  let y0 = 0, y1 = 0.5;
  for (const s of strokes) for (const [, y] of s) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { strokes, advance, bbox: { x0: 0, y0, x1: advance, y1 } };
}

const round = (v) => Math.round(v * 10000) / 10000;

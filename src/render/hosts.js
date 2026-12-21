// Two ways to put the ink and the editable text on screen.
//
// CanvasHost (HTML-in-Canvas, Chrome/Edge 157+): the contenteditable lives
// inside <canvas content="drawable">. The browser lays it out, keeps it in the
// accessibility tree and hit-tests it. On each `paint` event we draw the paper
// and the ink into two offscreen layers, and a WebGL pass (gl.js) combines
// them with the element itself (transparent text, so only the caret and the
// selection) uploaded by texElementSubImage2D. That one pass is where the
// paper-and-ink effects live. Without WebGL it falls back to Canvas 2D and
// drawElementImage.
//
// OverlayHost (everywhere else): a plain canvas sits underneath a transparent
// contenteditable. Same editor, same ink, same export, simpler effects.
//
// paint({paper, ink, w, h, gpu}) draws the paper into `paper` and the ink
// into `ink` (both 2D contexts in CSS pixels; they may be the same context)
// and returns true while something is still animating.

import { createCompositor } from './gl.js';

export function supportsHtmlInCanvas() {
  try {
    const c = document.createElement('canvas');
    c.setAttribute('content', 'drawable');
    const ctx = c.getContext('2d');
    return c.content === 'drawable' && typeof ctx.drawElementImage === 'function' && typeof c.requestPaint === 'function';
  } catch {
    return false;
  }
}

export function createHost(kind, stage, doc, paint, opts) {
  return kind === 'canvas' ? new CanvasHost(stage, doc, paint, opts) : new OverlayHost(stage, doc, paint);
}

class OverlayHost {
  constructor(stage, doc, paint) {
    this.kind = 'overlay';
    this.label = 'Overlay fallback';
    this.gpu = false;
    this.doc = doc;
    this.paint = paint;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'ink-canvas overlay';
    this.canvas.setAttribute('aria-hidden', 'true');
    stage.classList.add('overlay-host');
    stage.append(this.canvas, doc);
    this.ctx = this.canvas.getContext('2d');
    this.raf = 0;
    new ResizeObserver(() => this.requestPaint()).observe(doc);
  }

  requestPaint() {
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.frame(); });
  }

  frame() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.doc.offsetWidth, h = this.doc.offsetHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (this.paint({ paper: ctx, ink: ctx, w, h, gpu: false })) this.requestPaint();
  }
}

class CanvasHost {
  constructor(stage, doc, paint, { gpu = true } = {}) {
    this.kind = 'canvas';
    this.doc = doc;
    this.paint = paint;
    const canvas = (this.canvas = document.createElement('canvas'));
    canvas.className = 'ink-canvas drawable';
    canvas.setAttribute('content', 'drawable');
    doc.setAttribute('drawable', '');
    canvas.append(doc);
    stage.classList.add('canvas-host');
    stage.append(canvas);
    this.gl = null;
    if (gpu) {
      try { this.gl = createCompositor(canvas); } catch (e) { console.warn('WebGL compositor unavailable:', e); }
    }
    this.gpu = !!this.gl;
    this.label = this.gpu ? 'HTML-in-Canvas + WebGL' : 'HTML-in-Canvas';
    if (this.gpu) {
      this.layers = ['paper', 'ink'].map(() => document.createElement('canvas'));
      this.layerCtx = this.layers.map((c) => c.getContext('2d'));
    } else {
      this.ctx = canvas.getContext('2d');
    }
    canvas.addEventListener('paint', () => this.frame());
    new ResizeObserver(() => this.fit()).observe(doc);
    new ResizeObserver(() => this.fit()).observe(stage);
    this.fit();
  }

  fit() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth, h = this.doc.offsetHeight;
    if (this.canvas.style.height !== `${h}px`) this.canvas.style.height = `${h}px`;
    const W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    if (this.layers) for (const c of this.layers) if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    this.requestPaint();
  }

  requestPaint() {
    this.canvas.requestPaint();
  }

  frame() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.width / dpr, h = this.canvas.height / dpr;
    let animating;
    if (this.gpu) {
      const [paper, ink] = this.layerCtx;
      for (const ctx of this.layerCtx) { ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h); }
      animating = this.paint({ paper, ink, w, h, gpu: true });
      this.gl.render({ paper: this.layers[0], ink: this.layers[1], element: this.doc, fx: this.effects, pen: this.pen, surface: this.surface, inkColor: this.inkColor, dpr });
      // In WebGL the browser can't infer where the element ended up; it is
      // drawn untransformed, so its hit-testing geometry is the identity.
      this.canvas.updateElementGeometry(this.doc, { canvasTransform: new DOMMatrix() });
    } else {
      const ctx = this.ctx;
      ctx.reset();
      ctx.scale(dpr, dpr);
      animating = this.paint({ paper: ctx, ink: ctx, w, h, gpu: false });
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawElementImage(this.doc, 0, 0);
    }
    if (animating) requestAnimationFrame(() => this.requestPaint());
  }
}

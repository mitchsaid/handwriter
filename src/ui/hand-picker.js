// A hand picker that works like a font menu: every entry is previewed in its
// own handwriting. Featured hands are written as their names; the full list
// of PenGPT's hands is written as "Handwriting" with the hand's id beside it.
// Previews are generated lazily, only for rows on screen, and only after the
// document's own words.

const PREVIEW_SEED = 7;
const ALL_SAMPLE = 'Handwriting';

export function createHandPicker({ root, featured, getWriters, handFor, previewInk: wordInk, onPick, getHand }) {
  // Words are inked one at a time, so a two-word name is written as two words.
  const previewInk = (text, hand, seed) => {
    const parts = text.split(' ').map((w) => wordInk(w, hand, seed));
    if (parts.some((p) => !p)) return null;
    if (parts.length === 1) return parts[0];
    const strokes = [];
    let x = 0;
    for (const p of parts) {
      for (const s of p.strokes) strokes.push(s.map(([u, v]) => [u + x, v]));
      x += p.advance + 0.35;
    }
    const advance = x - 0.35;
    return { strokes, advance, bbox: { x0: 0, y0: -0.3, x1: advance, y1: 0.9 }, key: parts.map((p) => p.key).join('+') };
  };
  root.classList.add('hand-picker');
  root.innerHTML = `
    <button type="button" class="hp-trigger" aria-haspopup="listbox" aria-expanded="false" title="Hand">
      <span class="hp-current"></span><span class="hp-caret" aria-hidden="true">▾</span>
    </button>
    <div class="hp-panel" hidden>
      <div class="hp-top">
        <input class="hp-search" type="search" placeholder="Search hands" aria-label="Search hands" autocomplete="off">
        <button type="button" class="hp-random" title="Pick a hand at random">Surprise me</button>
      </div>
      <div class="hp-list" role="listbox" aria-label="Hands" tabindex="-1"></div>
    </div>`;
  const trigger = root.querySelector('.hp-trigger');
  const current = root.querySelector('.hp-current');
  const panel = root.querySelector('.hp-panel');
  const search = root.querySelector('.hp-search');
  const list = root.querySelector('.hp-list');
  const random = root.querySelector('.hp-random');

  let rows = [];      // {hand, el, sample, visible}
  let active = -1;    // keyboard highlight
  let builtFor = -1;  // writers count the list was built for
  let refresh = 0;

  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const row = e.target.__row;
      if (row) row.visible = e.isIntersecting;
    }
    paintPreviews();
  }, { root: list, rootMargin: '120px 0px' });

  function build() {
    const writers = getWriters();
    builtFor = writers.length;
    seen.disconnect();
    list.replaceChildren();
    rows = [];
    const section = (label) => {
      const h = document.createElement('div');
      h.className = 'hp-section';
      h.textContent = label;
      list.append(h);
    };
    const add = (hand, sample, sub) => {
      const el = document.createElement('div');
      el.className = 'hp-row';
      el.setAttribute('role', 'option');
      el.id = `hp-${hand.id.replace(/[^\w-]/g, '_')}-${rows.length}`;
      el.dataset.name = `${hand.name} ${hand.writer}`.toLowerCase();
      el.innerHTML = `<span class="hp-ink" aria-hidden="true"></span><span class="hp-label"></span><span class="hp-sub"></span>`;
      el.querySelector('.hp-label').textContent = hand.name;
      el.querySelector('.hp-sub').textContent = sub || '';
      const row = { hand, el, sample, visible: false, drawn: '' };
      el.__row = row;
      el.addEventListener('click', () => choose(row));
      el.addEventListener('mousemove', () => highlight(rows.indexOf(row), false));
      rows.push(row);
      list.append(el);
      seen.observe(el);
    };
    section('Featured');
    for (const h of featured) add(h, h.name, '');
    if (writers.length) {
      section(`All hands (${writers.length.toLocaleString()})`);
      for (const w of writers) {
        const h = handFor(w);
        add(h, ALL_SAMPLE, w);
      }
    }
    filter();
  }

  function inkSVG(ink, height) {
    if (!ink || !ink.strokes.length) return '';
    const { x0, x1 } = ink.bbox;
    const top = 0.95, bottom = 0.35; // fixed band so rows line up like a font menu
    const vb = `${(x0 - 0.05).toFixed(2)} ${(-top).toFixed(2)} ${(x1 - x0 + 0.1).toFixed(2)} ${(top + bottom).toFixed(2)}`;
    const d = ink.strokes.map((s) => 'M' + s.map(([x, y]) => `${x.toFixed(3)} ${(-y).toFixed(3)}`).join('L') + (s.length === 1 ? 'l.01 0' : '')).join('');
    const w = ((x1 - x0 + 0.1) / (top + bottom)) * height;
    return `<svg viewBox="${vb}" width="${w.toFixed(0)}" height="${height}"><path d="${d}"/></svg>`;
  }

  function paintRow(row) {
    const ink = previewInk(row.sample, row.hand, PREVIEW_SEED);
    const key = ink ? ink.key : '';
    if (key === row.drawn) return;
    row.drawn = key;
    row.el.querySelector('.hp-ink').innerHTML = inkSVG(ink, 30);
    row.el.classList.toggle('inked', !!ink);
  }

  function paintPreviews() {
    if (panel.hidden) return;
    for (const row of rows) if (row.visible && !row.el.hidden) paintRow(row);
  }

  function filter() {
    const q = search.value.trim().toLowerCase();
    for (const row of rows) row.el.hidden = !!q && !row.el.dataset.name.includes(q);
    for (const s of list.querySelectorAll('.hp-section')) {
      let n = s.nextElementSibling, any = false;
      while (n && !n.classList.contains('hp-section')) { if (!n.hidden) any = true; n = n.nextElementSibling; }
      s.hidden = !any;
    }
    active = -1;
    markSelected();
    paintPreviews();
  }

  function markSelected() {
    const id = getHand().id;
    for (const row of rows) row.el.setAttribute('aria-selected', String(row.hand.id === id));
  }

  function highlight(i, scroll = true) {
    rows[active]?.el.classList.remove('active');
    active = i;
    const row = rows[active];
    if (!row) return;
    row.el.classList.add('active');
    list.setAttribute('aria-activedescendant', row.el.id);
    if (scroll) row.el.scrollIntoView({ block: 'nearest' });
  }

  function move(step) {
    let i = active;
    for (let k = 0; k < rows.length; k++) {
      i = (i + step + rows.length) % rows.length;
      if (!rows[i].el.hidden) return highlight(i);
    }
  }

  function choose(row) {
    onPick(row.hand);
    close();
    trigger.focus();
  }

  function open() {
    if (getWriters().length !== builtFor) build();
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    markSelected();
    search.value = '';
    filter();
    const sel = rows.findIndex((r) => r.hand.id === getHand().id);
    if (sel >= 0) highlight(sel);
    search.focus();
    clearInterval(refresh);
    refresh = setInterval(paintPreviews, 400); // keeps visible previews asked for, and draws them as they arrive
  }

  function close() {
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    clearInterval(refresh);
  }

  trigger.addEventListener('click', () => (panel.hidden ? open() : close()));
  search.addEventListener('input', filter);
  random.addEventListener('click', () => {
    const writers = getWriters();
    if (!writers.length) return;
    onPick(handFor(writers[Math.floor(Math.random() * writers.length)]));
    close();
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter' && rows[active]) { e.preventDefault(); choose(rows[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); trigger.focus(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!panel.hidden && !root.contains(e.target)) close(); });

  return {
    /** Redraw the trigger (current hand, in its own ink) and any open previews. */
    update() {
      const h = getHand();
      const ink = previewInk(h.name.startsWith('Hand ') ? ALL_SAMPLE : h.name, h, PREVIEW_SEED);
      current.innerHTML = ink ? inkSVG(ink, 26) : '';
      if (!ink) current.textContent = h.name;
      trigger.title = `Hand: ${h.name}${h.name.startsWith('Hand ') ? '' : ` (${h.writer})`}`;
      trigger.setAttribute('aria-label', `Hand: ${h.name}`);
      random.disabled = !getWriters().length;
      paintPreviews();
    },
    open, close,
  };
}

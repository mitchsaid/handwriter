# Handwriter

A handwritten word processor prototype. You type and edit ordinary text; every
word is drawn as pen strokes. Editing works the way a word processor does,
and two modes decide what deleting does (a line under the toolbar says which
one is on):

- **Clean:** deleting removes the writing completely, as in any word
  processor. Changed words quietly re-ink.
- **Traces:** deleting removes the word, but its trace stays on the page
  exactly where it was, as part of the paper: white-out for a pen, a faint
  rubbed-out smudge for pencil. The text flows back over it, so new writing
  goes on top. A word leaves a trace once you've moved on from it, so fixing a
  typo in the word you're writing leaves nothing.

**Crossing out** is something you do to words, not a mode. Select words and
press **Cross out** (Ctrl+Shift+X). They stay in the text, struck through,
and you can write an optional correction that goes small above them with a
caret. Click a crossed-out word to accept the correction, edit it, or remove
the cross-out; **Accept all** does every one at once.

**Size** scales the writing (and the ruled lines with it), writes the page again at the new size, and moves any traces to match.

**Start over** offers a *Clean copy* (keep the text, accept every correction,
drop every cross-out and trace), a *Blank page*, or the sample letter. Undo
brings the old page back.

An erased pencil word isn't just faded: the eraser scrubs back and forth, so
patches of graphite survive, the rest smears into a grey haze, and faint
grooves stay where the pencil pressed.

The paper is ruled with the margin on the left, like a notebook.

The finished page exports as SVG pen paths for AxiDraw-style plotters.

![Traces mode with a cross-out: "twice" struck with "three times" above, and "the train" deleted, its white-out left on the page with the text flowing over it](docs/traces-mode.png)

The handwriting comes from [PenGPT](https://github.com/greydanus/pengpt) by
Sam Greydanus, a 6M-parameter transformer that runs on the user's device in a
Web Worker. It uses PenGPT's own browser port and WebAssembly kernel, and
no server is involved.

## Run it

No build step and no dependencies.

```sh
npm start            # http://localhost:8080
npm test             # unit tests (Node 22+)
npm run e2e          # browser test of both renderers (needs Playwright + Chromium)
```

Add `?renderer=overlay` to the URL to force the fallback renderer, and
`?ink=placeholder` to skip the model and use placeholder strokes.

## How it works

| Piece | File |
| --- | --- |
| Editable text, word spans, undo, modes and their markup | `src/editor/editor.js` |
| Tokenising, word diff, identity tracking, Traces plan | `src/editor/text.js` |
| Ink cache keyed by word, hand and seed | `src/ink/cache.js` |
| PenGPT ink backend (worker + request queue) | `src/ink/pengpt-worker.js`, `src/ink/pengpt.js` |
| PenGPT model code, vendored unchanged (Apache-2.0) | `vendor/pengpt/` |
| PenGPT handwriting weights (5.8 MB) | `weights/hand.npz` |
| Placeholder ink backend | `src/ink/placeholder.js`, `src/ink/glyphs.js` |
| Hands (style anchors and placeholder parameters) | `src/hands.js` |
| Strokes in page coordinates, animation | `src/render/compose.js` |
| HTML-in-Canvas host and overlay fallback | `src/render/hosts.js` |
| SVG plotter export | `src/export/svg.js` |
| Pen effects (width, pooling, blots) | `src/render/fx.js` |
| WebGL paper-and-ink pass | `src/render/gl.js` |
| Hand picker (font-menu style) | `src/ui/hand-picker.js` |

**The text is the source of truth.** It lives in a `contenteditable` with one
`<span>` per word. The font glyphs are transparent, so the browser still
provides the caret, selection, IME, copy and paste, and accessibility. After
each edit the text is re-read and the spans rebuilt. A word diff carries each
unchanged word's id and seed across, so only edited words get new ink.

**Ink is cached per word** under `(word, hand, seed)`. A hand is one of
PenGPT's 1,192 learned writers. Each word is written as "the <word>", with
the strokes of the fixed anchor word "the" given and then thrown away. The
anchor is never a neighbouring word, so an edit can't change the words around
it. Each word gets its own seed (temperature 0.25), so repeated words aren't
identical, and re-roll draws a new seed. Words go to the model one at a time,
newest first, so the word being typed is inked first. Until a word's new ink
arrives, its old ink stays on screen. Placeholder strokes stand in while the
weights download, and stay in use if the model can't start. Each
span's `letter-spacing` is set so its box matches its ink width. The DOM then
handles line wrapping, and the caret lands where the ink is.

**Rendering.** In Chrome and Edge 157+ the editor sits inside
`<canvas content="drawable">` (HTML-in-Canvas). On each `paint` event the page
draws the paper and the ink, then `drawElementImage` draws the editor itself,
which shows only the caret and the selection. In other browsers a plain canvas
sits under the transparent editor. Both paths share the same editor, ink and
export.

**Picking a hand** works like picking a font. The menu writes each hand's
name in that hand: 16 featured hands with names of our own, then all 1,192
of PenGPT's hands, written as "Handwriting" next to their ids. Previews are
generated only for rows on screen, and only after the document's own words.
The menu has search, keyboard navigation and a Surprise me button.

**Ink effects** (the *Ink effects* button turns them on and off; the paper
looks the same either way) are worked out from the strokes
(`src/render/fx.js`). Each stroke is filled as one outline whose width
follows the nib angle (thick across the nib, thin along it), pressure wander
and slowing into turns. The pen lands with a small pool and lifts with a
thinning exit rather than a dot. Strokes are slightly translucent, so where
they cross the ink reads darker, and ink gathers a little where the pen slows. Ink never lies quite evenly: soft patches of more and less, and a slight drift in colour. Drier pens get the odd streak where the nib
ran short, and wet ones the odd blot. With HTML-in-Canvas, a WebGL2 pass
(`src/render/gl.js`) combines the paper, the ink and the editable element
(uploaded with `texElementSubImage2D`) in one shader. It bleeds the ink along
the paper fibres, darkens its drying edges, lets dry ink skip over the grain,
and puts the caret and selection through the same paper. The overlay fallback
uses a grain tile and a blurred under-pass instead.

![The five pens, close up](docs/pens.png)

**Pen** (`src/render/materials.js`) is a preset: *Fountain pen*, *Ballpoint*
(thin and even, skips over grain), *Fineliner* (uniform and crisp),
*Marker* (broad chisel, soaks in) and *Pencil* (graphite that catches the
paper's tooth). **Adjust** changes the current pen's flow (dry to wet;
pressure for pencil), bleed, nib width and, for shaped nibs, nib angle. The
settings are kept per pen, and Reset goes back to the preset. Choosing a pen writes the page again with it, stroke by stroke. Pens make
white-out traces; the pencil makes eraser smudges.

**Paper** sets colour, ruling, grain and fibre, which scale the pen's bleed
and skipping: *Notebook*, *Smooth (coated)* (barely bleeds), *Cotton letter
paper*, *Recycled* (feathers a lot, with flecks) and *Rough watercolour*
(heavy tooth).

Plotter export leaves out white-out and erased words, which a pen can't draw.

**Re-roll.** Hover a word and press ↻, or press Alt+R, to redraw an illegible
word with a new seed. The new seed sticks to that word.

**How it's kept.** Crossed-out words carry a flag and their correction in
the word list. Traces mode keeps a trail of everything written, with where
each word sat on the page; a deleted word becomes a non-editable span pinned
at that spot, outside the text flow.

**Export.** **Export SVG** opens a preview with Download and Copy buttons (Copy is there because some embedded viewers block downloads). The file has one unfilled `<path>` per stroke, in writing order, inside a
single Inkscape layer, with the page sized in millimetres. The export includes
cross-outs and their corrections, but not the paper
rules.

## Ground rules

- Custom hands may only come from samples the user writes themselves. There is
  no way to import a hand from a photo, and no signature mode.
- PenGPT's code and weights are Apache-2.0. The license and attribution live
  in `vendor/pengpt/`.

## Next steps

1. **Real pen timing.** PenGPT's points are evenly spaced, so the effects
   use curvature in place of pen speed. The model's own token timing could
   drive them instead.
2. **Own-hand capture.** Let the user write a few words on a pad, then fit a
   writer embedding to them. PenGPT does this offline in PyTorch today.
3. **Legibility check.** Run optional OCR on each new word and re-roll it
   automatically when it doesn't read back.
4. **Plotter extras.** Optimise pen travel between strokes, and add G-code
   output.

## Deploying the demo

`.github/workflows/pages.yml` runs the tests and publishes the static site to
GitHub Pages on every push to `main`. To turn it on, go to the repository's
Settings → Pages and set Source to "GitHub Actions".

# Handwriter

A handwritten word processor prototype. You type and edit ordinary text; every
word is drawn as pen strokes. Editing works the way a word processor does, and
the page can be shown two ways:

- **Clean copy:** edits quietly re-ink the changed words, as if the page had
  been written perfectly the first time.
- **Draft:** edits look like hand corrections. Deleted words are struck
  through, short insertions are written above a caret mark, and long
  insertions move to the margin as numbered notes once the caret leaves them.

The finished page exports as SVG pen paths for AxiDraw-style plotters.

![Draft view](docs/draft-view.png)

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
| Editable text, word spans, undo, Draft markup | `src/editor/editor.js` |
| Tokenising, word diff, identity tracking, Draft plan | `src/editor/text.js` |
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

**Ink effects** (the *Ink effects* button turns them on and off) are worked
out from the strokes. The line gets thicker where the pen slows into a turn
and tapers at its ends. Ink pools where the pen lands and lifts, and blots at
sharp turns and now and then where the pen rests. With HTML-in-Canvas, a
WebGL2 pass (`src/render/gl.js`) combines the paper, the ink and the editable
element (uploaded with `texElementSubImage2D`) in one shader. That pass adds
paper grain and fibres, bleeds the ink along the fibres and darkens its
edges, and puts the caret and selection through the same paper. The overlay
fallback uses a grain tile and a blurred under-pass instead.

**Writing with** picks one of three tools:
- *Pen · strike-throughs*: the default.
- *Pen · white-out*: Draft paints over deletions with correction fluid, and
  writes the replacement on top of the dried patch.
- *Pencil · eraser*: graphite strokes that catch the paper's tooth. Erased
  words leave a faint smudge, and the replacement is written over it.

Plotter export leaves out white-out and erased words, which a pen can't draw.

**Re-roll.** Hover a word and press ↻, or press Alt+R, to redraw an illegible
word with a new seed. The new seed sticks to that word.

**Draft markup.** The Draft view diffs the current words against a baseline
(**Accept corrections** makes the current text the new baseline, and
**Discard** goes back to it). Words that have been deleted stay in the DOM as
non-editable spans so they keep their place in the line. New writing at the
start or end of a paragraph is ordinary ink, not a correction.

**Export.** **Export SVG** opens a preview with Download and Copy buttons (Copy is there because some embedded viewers block downloads). The file has one unfilled `<path>` per stroke, in writing order, inside a
single Inkscape layer, with the page sized in millimetres. The export includes
whichever view is showing (Draft exports the corrections), but not the paper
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

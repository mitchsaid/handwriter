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

> **Status:** the ink comes from a placeholder stroke generator. PenGPT
> (Sam Greydanus) will replace it once the model runs in the browser; see
> [Next steps](#next-steps).

## Run it

No build step and no dependencies.

```sh
npm start            # http://localhost:8080
npm test             # unit tests (Node 22+)
npm run e2e          # browser test of both renderers (needs Playwright + Chromium)
```

Add `?renderer=overlay` to the URL to force the fallback renderer.

## How it works

| Piece | File |
| --- | --- |
| Editable text, word spans, undo, Draft markup | `src/editor/editor.js` |
| Tokenising, word diff, identity tracking, Draft plan | `src/editor/text.js` |
| Ink cache keyed by word, hand and seed | `src/ink/cache.js` |
| Placeholder ink backend | `src/ink/placeholder.js`, `src/ink/glyphs.js` |
| Hands (style anchors and placeholder parameters) | `src/hands.js` |
| Strokes in page coordinates, animation | `src/render/compose.js` |
| HTML-in-Canvas host and overlay fallback | `src/render/hosts.js` |
| SVG plotter export | `src/export/svg.js` |

**The text is the source of truth.** It lives in a `contenteditable` with one
`<span>` per word. The font glyphs are transparent, so the browser still
provides the caret, selection, IME, copy and paste, and accessibility. After
each edit the text is re-read and the spans rebuilt. A word diff carries each
unchanged word's id and seed across, so only edited words get new ink.

**Ink is cached per word** under `(word, hand, seed)`. Every word is
conditioned on the hand's fixed style words (`anchors` in `src/hands.js`),
never on its neighbours, so an edit can't change the words around it. Each
span's `letter-spacing` is set so its box matches its ink width. The DOM then
handles line wrapping, and the caret lands where the ink is.

**Rendering.** In Chrome and Edge 157+ the editor sits inside
`<canvas content="drawable">` (HTML-in-Canvas). On each `paint` event the page
draws the paper and the ink, then `drawElementImage` draws the editor itself,
which shows only the caret and the selection. In other browsers a plain canvas
sits under the transparent editor. Both paths share the same editor, ink and
export.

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
- PenGPT's license must be checked before anything built on it goes public.

## Next steps

1. **PenGPT in the browser.** Export the handwriting model to ONNX Runtime Web
   or transformers.js, and add a backend with the same `generate(word, hand,
   seed)` shape as `placeholderBackend`. Condition each word on `hand.anchors`
   and decode greedily, or with the per-word seed, so a word looks the same
   every time it is drawn.
2. **Own-hand capture.** Let the user write the anchor words on a pad to
   create a custom hand.
3. **Legibility check.** Run optional OCR on each new word and re-roll it
   automatically when it doesn't read back.
4. **Plotter extras.** Optimise pen travel between strokes, and add G-code
   output.

## Deploying the demo

`.github/workflows/pages.yml` runs the tests and publishes the static site to
GitHub Pages on every push to `main`. To turn it on, go to the repository's
Settings → Pages and set Source to "GitHub Actions".

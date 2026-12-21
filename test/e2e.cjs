// Browser smoke test for both renderers. Needs Playwright with Chromium:
//   node test/e2e.cjs
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
  const { serve } = await import('../scripts/serve.mjs');
  const port = 8790 + Math.floor(Math.random() * 100);
  const server = await serve(port);
  const browser = await chromium.launch();
  let failed = false;
  // HTML-in-Canvas with PenGPT ink; overlay fallback with placeholder ink.
  for (const renderer of ['canvas', 'overlay']) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.goto(`http://localhost:${port}/${renderer === 'overlay' ? '?renderer=overlay&ink=placeholder' : ''}`);
      await page.waitForFunction(() => window.handwriter);
      if (renderer === 'canvas') {
        await page.waitForFunction(() => handwriter.pengpt.state !== 'loading', null, { timeout: 60000 });
        assert.equal(await page.evaluate(() => handwriter.pengpt.state), 'ready');
        await page.evaluate(() => handwriter.settleInk());
        assert.ok(await page.evaluate(() => handwriter.modelCache.map.size) > 40, 'PenGPT inked the page');
      }
      await page.evaluate(() => { localStorage.clear(); handwriter.anim.enabled = false; handwriter.anim.finishAll(); });
      assert.equal(await page.evaluate(() => handwriter.host.kind), renderer);

      const spans = () => page.evaluate(() => [...document.querySelectorAll('#doc .w')].map((s) => `${s.textContent}#${s.dataset.seed}#${s.dataset.state}`));
      const text = () => page.evaluate(() => handwriter.editor.text);

      // sample: two crossed-out words, one with a correction above
      const start = await spans();
      assert.equal(start.filter((s) => s.endsWith('#struck')).length, 2);
      assert.ok(start.some((s) => s.startsWith('wonderful#') && s.endsWith('#ins')));
      assert.doesNotMatch(await text(), /wonderful/); // corrections aren't part of the text

      // typing keeps every other word's ink
      const at = (word) => page.evaluate((w) => {
        const r = [...document.querySelectorAll('#doc .w')].find((s) => s.textContent === w).getBoundingClientRect();
        return { x: r.right - 1, y: r.top + r.height / 2 };
      }, word);
      let p = await at('promising.');
      await page.mouse.click(p.x, p.y);
      await page.keyboard.press('End');
      await page.keyboard.type(' See you soon.', { delay: 10 });
      const after = await spans();
      for (const s of start) assert.ok(after.includes(s), `ink changed for ${s}`);
      assert.match(await text(), /promising\. See you soon\.\n/);

      // backspaces coalesce into one undo step
      for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace');
      await page.keyboard.press('Control+z');
      assert.match(await text(), /See you soon\.\n/);

      // re-roll changes exactly one word
      p = await at('Dear');
      await page.mouse.click(p.x - 10, p.y);
      const before = await spans();
      await page.keyboard.press('Alt+KeyR');
      const rolled = await spans();
      assert.equal(before.filter((s, i) => s !== rolled[i]).length, 1);

      // Enter inserts a newline into the text
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Hi', { delay: 10 });
      assert.match(await text(), /Dear Ada,\nHi\n/);

      // Clean: deleting leaves nothing
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      assert.equal((await spans()).filter((s) => s.endsWith('#del')).length, 0);
      assert.match(await text(), /Dear Ada,\n\n/);

      // Traces: a finished word that's deleted stays where it was, and the text flows over it
      await page.click('button[data-mode=traces]');
      p = await at('train');
      await page.mouse.click(p.x, p.y);
      const trainBox = await page.evaluate(() => { const r = [...document.querySelectorAll('#doc .w')].find((s) => s.textContent === 'train').getBoundingClientRect(); return [r.left, r.top]; });
      for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
      let st = await spans();
      assert.ok(st.some((s) => s.startsWith('train#') && s.endsWith('#del')), 'train left a trace');
      const ghostBox = await page.evaluate(() => { const r = document.querySelector('#doc .ghost').getBoundingClientRect(); return [r.left, r.top]; });
      assert.ok(Math.abs(ghostBox[0] - trainBox[0]) < 1 && Math.abs(ghostBox[1] - trainBox[1]) < 1, `trace stays put ${ghostBox} vs ${trainBox}`);
      await page.keyboard.type(' bsu', { delay: 10 });
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      await page.keyboard.type('us', { delay: 10 });
      st = await spans();
      assert.equal(st.filter((s) => s.endsWith('#del')).length, 1, 'fixing the word being written leaves nothing');
      const busX = await page.evaluate(() => [...document.querySelectorAll('#doc .w')].find((s) => s.textContent === 'bus').getBoundingClientRect().left);
      assert.ok(busX < trainBox[0] + 30, 'new writing flows over the trace');
      assert.ok(await page.evaluate(() => handwriter.compose().some((i) => i.kind === 'patch')), 'white-out patch');
      await page.selectOption('#pen', 'pencil');
      assert.ok(await page.evaluate(() => handwriter.compose().some((i) => i.kind === 'trace')), 'erased pencil trace');
      assert.match(await page.textContent('#mode-hint'), /smudge/);
      await page.selectOption('#pen', 'fountain');
      await page.click('button[data-mode=clean]');
      assert.equal((await spans()).filter((s) => s.endsWith('#del')).length, 0);

      // Cross out a selected word, with a correction
      p = await at('twice');
      await page.mouse.dblclick(p.x - 8, p.y);
      await page.click('#cross-out');
      assert.ok(await page.isVisible('#fix-editor'));
      await page.fill('#fix-input', 'three times');
      await page.keyboard.press('Enter');
      st = await spans();
      assert.ok(st.some((s) => s.startsWith('twice#') && s.endsWith('#struck')));
      assert.ok(st.some((s) => s.startsWith('three#') && s.endsWith('#ins')));
      // its menu: accept it
      p = await at('twice');
      await page.mouse.click(p.x - 8, p.y);
      assert.ok(await page.isVisible('#struck-menu'));
      await page.click('#struck-menu [data-act=accept]');
      assert.match(await text(), /I read it three times on the bus/);
      // remove a cross-out
      p = await at('finally');
      await page.mouse.click(p.x - 8, p.y);
      await page.click('#struck-menu [data-act=remove]');
      assert.ok((await spans()).some((s) => s.startsWith('finally#') && s.endsWith('#eq')));
      assert.equal(await page.isVisible('#accept-all'), true);
      await page.keyboard.press('Control+z');
      assert.ok((await spans()).some((s) => s.startsWith('finally#') && s.endsWith('#struck')));

      // pens and papers
      for (const p of ['ballpoint', 'fineliner', 'marker', 'fountain']) await page.selectOption('#pen', p);
      await page.selectOption('#paper', 'recycled');
      await page.waitForTimeout(50);
      assert.equal(await page.evaluate(() => handwriter.host.surface.id), 'recycled');
      await page.selectOption('#paper', 'notebook');

      // hand switch re-inks without errors
      // hand picker: open, search, pick with the keyboard
      await page.click('.hp-trigger');
      await page.fill('.hp-search', 'neat');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => handwriter.hand.id), 'dbsuf');
      if (renderer === 'canvas') {
        await page.click('.hp-trigger');
        assert.ok(await page.locator('.hp-row').count() > 1000, 'all PenGPT hands listed');
        await page.waitForFunction(() => document.querySelectorAll('.hp-row.inked').length >= 3, null, { timeout: 30000 });
        await page.click('.hp-random');
        assert.ok(await page.evaluate(() => handwriter.hand.writer.length > 0));
        assert.ok(await page.locator('.hp-panel').isHidden());
      }
      await page.waitForTimeout(100);

      // export
      await page.click('#export');
      await page.waitForFunction(() => window.__lastSVG && document.getElementById('export-dialog').open);
      const svg = await page.evaluate(() => window.__lastSVG);
      const paths = (svg.match(/<path /g) || []).length;
      assert.ok(paths > 100, `${paths} paths`);
      assert.match(svg, /data-kind="mark"/);
      assert.match(svg, /data-kind="note"/); // corrections above crossed-out words

      await page.click('#export-dialog button[value=close]');

      // pen settings: fountain has flow, bleed, nib width and angle; pencil has no bleed or angle
      await page.click('#adjust');
      assert.equal(await page.locator('#adjust-panel input[type=range]').count(), 4);
      await page.fill('#adj-flow', '0.1');
      await page.dispatchEvent('#adj-flow', 'input');
      await page.waitForFunction(() => handwriter.host.pen.flow < 0.2, null, { timeout: 5000 }); // applied at the next paint
      await page.click('#adjust-reset');
      await page.selectOption('#pen', 'pencil');
      assert.equal(await page.locator('#adjust-panel input[type=range]').count(), 2);
      await page.keyboard.press('Escape');
      await page.selectOption('#pen', 'fountain');

      // writing size scales the ink
      const unit0 = await page.evaluate(() => handwriter.editor.unitPx());
      await page.selectOption('#size', '1.25');
      assert.ok(Math.abs(await page.evaluate(() => handwriter.editor.unitPx()) - unit0 * 1.25) < 0.5);
      await page.selectOption('#size', '1');

      // effects toggle
      assert.match(await page.evaluate(() => handwriter.host.label), renderer === 'canvas' ? /WebGL/ : /Overlay/);
      await page.click('#effects');
      assert.equal(await page.getAttribute('#effects', 'aria-pressed'), 'false');
      await page.click('#effects');
      await page.waitForTimeout(100);

      // accept all: no crossed-out words left
      await page.click('#accept-all');
      assert.ok((await spans()).every((s) => s.endsWith('#eq')));
      assert.match(await text(), /the wonderful letter/);
      assert.equal(await page.isVisible('#accept-all'), false);

      // start over: clean copy drops traces and cross-outs, blank clears, undo brings it back
      await page.click('button[data-mode=traces]');
      await page.click('#start-over');
      await page.click('[data-start=clean]');
      assert.ok((await spans()).every((s) => s.endsWith('#eq')));
      assert.equal(await page.evaluate(() => handwriter.editor.trail.some((e) => e.ghost)), false);
      await page.click('#start-over');
      await page.click('[data-start=blank]');
      assert.equal(await text(), '');
      await page.keyboard.press('Control+z');
      assert.match(await text(), /Dear Ada/);
      await page.click('button[data-mode=clean]');

      // traces: select everything and delete it, and new writing starts back at the top, over the traces
      await page.click('button[data-mode=traces]');
      p = await at('Dear');
      await page.mouse.click(p.x - 5, p.y);
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Backspace');
      // words written and wiped straight away leave traces too, pinned where they were
      for (let round = 0; round < 2; round++) {
        await page.keyboard.type('this is what', { delay: 10 });
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Backspace');
      }
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('#doc .ghost')].filter((g) => g.textContent === 'what').length), 2);
      await page.keyboard.type('Hi', { delay: 10 });
      const pos = await page.evaluate(() => {
        const d = document.getElementById('doc').getBoundingClientRect(), r = [...document.querySelectorAll('#doc .w')].find((s) => s.textContent === 'Hi').getBoundingClientRect();
        return { dx: r.left - d.left, dy: r.top - d.top, pinned: document.querySelectorAll('#doc .ghost.pinned').length, ghosts: document.querySelectorAll('#doc .ghost').length };
      });
      assert.ok(pos.dx < 130 && pos.dy < 120, `writing starts at the top: ${JSON.stringify(pos)}`);
      assert.equal(pos.pinned, pos.ghosts);

      assert.deepEqual(errors, []);
      console.log(`ok - ${renderer}`);
    } catch (e) {
      failed = true;
      console.error(`not ok - ${renderer}\n`, e, errors);
    }
    await page.close();
  }
  await browser.close();
  server.close();
  process.exit(failed ? 1 : 0);
})();

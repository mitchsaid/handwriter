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

      // sample draft: two struck words, a margin note, inline insertions
      const start = await spans();
      assert.equal(start.filter((s) => s.endsWith('#del')).length, 2);
      assert.ok(start.some((s) => s.endsWith('#margin')));
      assert.ok(start.some((s) => s.endsWith('#ins')));

      // typing keeps every other word's ink
      const box = await page.evaluate(() => {
        const r = [...document.querySelectorAll('#doc .w')].find((s) => s.textContent === 'promising.').getBoundingClientRect();
        return { x: r.right - 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(box.x, box.y);
      await page.keyboard.press('End');
      await page.keyboard.type(' See you soon.', { delay: 10 });
      const after = await spans();
      for (const s of start.filter((s) => !s.endsWith('#margin'))) assert.ok(after.includes(s), `ink changed for ${s}`);
      assert.match(await text(), /promising\. See you soon\.\n/);

      // backspaces coalesce into one undo step
      for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace');
      await page.keyboard.press('Control+z');
      assert.match(await text(), /See you soon\.\n/);

      // margin note expands while the caret is inside it, collapses when it leaves
      const marginWord = await page.evaluate(() => {
        const r = [...document.querySelectorAll('#doc .w')].find((s) => s.textContent === 'Dear').getBoundingClientRect();
        return { x: r.left + 5, y: r.top + r.height / 2 };
      });
      await page.mouse.click(marginWord.x, marginWord.y);
      assert.ok((await spans()).some((s) => s.endsWith('#margin')));

      // re-roll changes exactly one word
      const before = await spans();
      await page.keyboard.press('Alt+KeyR');
      const rolled = await spans();
      assert.equal(before.filter((s, i) => s !== rolled[i]).length, 1);

      // Enter inserts a newline into the text
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Hi', { delay: 10 });
      assert.match(await text(), /Dear Ada,\nHi\n/);

      // Clean: no ghosts, no correction states, and deleting leaves nothing
      await page.click('[data-mode=clean]');
      assert.ok((await spans()).every((s) => s.endsWith('#eq')));
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      assert.ok((await spans()).every((s) => s.endsWith('#eq')));
      assert.match(await text(), /Dear Ada,\n\n/);
      assert.equal(await page.isHidden('#accept'), true);

      // Traces: a finished word that's deleted leaves white-out, new writing goes on top
      await page.click('[data-mode=traces]');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('End');
      await page.keyboard.type(' Bob ', { delay: 10 });
      for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
      let st = await spans();
      assert.ok(st.some((s) => s.startsWith('Bob#') && s.endsWith('#del')), 'Bob left a trace');
      await page.keyboard.type(' Al', { delay: 10 });
      await page.keyboard.press('Backspace');
      await page.keyboard.type('l', { delay: 10 });
      st = await spans();
      assert.equal(st.filter((s) => s.endsWith('#del')).length, 1, 'fixing the word being written leaves nothing');
      assert.ok(st.some((s) => s.startsWith('Al#') && s.endsWith('#over')), 'written over the white-out');
      assert.ok(await page.evaluate(() => handwriter.compose().some((i) => i.kind === 'patch')), 'white-out patch');
      await page.selectOption('#pen', 'pencil');
      assert.ok(await page.evaluate(() => handwriter.compose().some((i) => i.kind === 'trace')), 'erased pencil trace');
      assert.match(await page.textContent('#mode-hint'), /smudge/);
      await page.selectOption('#pen', 'fountain');

      // Corrections: the earlier sample corrections are still there; edits made in other modes aren't marked
      await page.click('[data-mode=corrections]');
      st = await spans();
      assert.equal(st.filter((s) => s.endsWith('#del')).length, 2);
      assert.ok(st.some((s) => s.startsWith('Al#') && s.endsWith('#eq')));
      assert.equal(await page.isVisible('#accept'), true);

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
      assert.ok((svg.match(/<path /g) || []).length > 200);
      assert.match(svg, /data-kind="mark"/);
      assert.match(svg, /data-kind="note"/);

      await page.click('#export-dialog button[value=close]');

      // effects toggle
      assert.match(await page.evaluate(() => handwriter.host.label), renderer === 'canvas' ? /WebGL/ : /Overlay/);
      await page.click('#effects');
      assert.equal(await page.getAttribute('#effects', 'aria-pressed'), 'false');
      await page.click('#effects');
      await page.waitForTimeout(100);

      // accept corrections: baseline matches, draft shows nothing struck
      await page.click('#accept');
      assert.ok((await spans()).every((s) => s.endsWith('#eq')));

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

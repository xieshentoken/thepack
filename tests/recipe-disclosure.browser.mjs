// Run with Node and Playwright Core installed. Optional browser/package paths support portable checkouts.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

const { chromium } = createRequire(import.meta.url)(process.env.THEPACK_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.THEPACK_CHROMIUM_PATH });
const url = new URL('../index.html', import.meta.url).href;
const scheme = fileURLToPath(new URL('../test_dataset/示例堆积实验方案.json', import.meta.url));
try {
  for (const compact of [false, true]) {
    const page = await browser.newPage({ viewport: { width: compact ? 390 : 1440, height: 844 },
      hasTouch: compact, isMobile: compact, reducedMotion: compact ? 'reduce' : 'no-preference' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.locator('#preview-budget').evaluate(input => { input.value = '250'; });
    await page.locator('#session-file').setInputFiles(scheme);
    await page.waitForFunction(() => document.querySelector('#rmse').textContent === '4.04');
    assert.equal(await page.locator('#recipe-details table:visible').count(), 0);
    // The recipe leads the metrics; the saved plan is current and the workflow badges are filled in.
    assert.equal(await page.locator('#recipe-summary li').count(), 3);
    assert.ok(await page.locator('#result-stale').isHidden());
    assert.match(await page.locator('#step-cpm').textContent(), /^K \d/);
    assert.equal(await page.evaluate(() => !!globalThis.THREE), false);
    const powderSwitch = page.locator('#powder-legend label').first();
    await powderSwitch.click();
    assert.equal(await powderSwitch.locator('input').isChecked(), false);
    await powderSwitch.locator('input').press('Space');
    assert.equal(await powderSwitch.locator('input').isChecked(), true);
    // Maximum-packing suggestion: uses the calibrated CPM of the demo and beats the D–F recipe.
    await page.waitForFunction(() => /假设补充粉体/.test(document.querySelector('#packing-addition-status').textContent), null, { timeout: 30000 });
    assert.equal(await page.locator('#packing-state').inputValue(), 'calibrated');
    const [best, fit] = (await page.locator('#packing-summary').textContent()).match(/\d+\.\d+%/g).map(parseFloat);
    assert.ok(best >= fit, best + ' vs ' + fit);
    assert.ok(await page.locator('#packing-metric').isVisible());
    assert.ok((await page.locator('#packing-addition li').count()) >= 1);
    const strip = await page.locator('#recipe-strip').elementHandle();
    const toggle = page.locator('#toggle-recipe');
    await toggle.press('Enter');
    assert.equal(await strip.evaluate(el => el.parentElement.id), 'recipe-destination');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    const values = await strip.evaluate(el => [...el.children].map(segment => Number(segment.style.flexGrow)));
    const cells = await page.locator('#recipe tr td:nth-of-type(1)').allTextContents();
    assert.deepEqual(values.map(value => (value * 100).toFixed(2) + '%'), cells);
    if (compact) assert.equal(await strip.evaluate(el => el.getAnimations().length), 0);
    await toggle.press('Space');
    assert.equal(await strip.evaluate(el => el.parentElement.id), 'recipe-origin');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.evaluate(button => { button.click(); button.click(); button.click(); });
    assert.equal(await strip.evaluate(el => el.parentElement.id), 'recipe-destination');
    await toggle.press('Enter');
    if (compact) {
      await page.locator('#result-exports > summary').tap();
      assert.ok(await page.locator('#export-report').isVisible());
      await page.locator('#result-exports > summary').press('Escape');
      assert.ok(await page.locator('#export-report').isHidden());
      await page.locator('#chart').tap({ position: { x: 120, y: 100 } });
      assert.match(await page.locator('#readout-curve').textContent(), /μm.*目标/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.locator('.source-choice label').filter({ hasText: 'Registry' }).tap();
      assert.ok(await page.locator('#registry-source').isVisible());
      assert.match(await page.locator('#registry-status').textContent(), /launch.command/);
      await page.locator('.source-choice label').filter({ hasText: '导入文件' }).tap();
      assert.ok(await page.locator('#file-source').isVisible());
    } else {
      assert.ok(await page.locator('#export-report').isVisible());
      const [curveTop, scanTop] = await page.locator('.result-charts .chart-frame')
        .evaluateAll(frames => frames.map(frame => frame.getBoundingClientRect().top));
      assert.ok(Math.abs(curveTop - scanTop) <= 1);
      await page.setViewportSize({ width: 768, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.locator('.steps a[data-step=cpm]').click();
    await page.waitForFunction(() => document.querySelector('.screen-title').textContent === 'CPM 标定与预测');
    assert.equal(await page.locator('.steps a[aria-current=location]').getAttribute('data-step'), 'cpm');
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Desktop and touch recipe disclosure passed.');

  const draft = JSON.parse(await readFile(scheme, 'utf8'));
  draft.current.experimentView.batch = '111';
  const savedA = { json: JSON.stringify(draft), time: 1000 };
  async function draftPage() {
    const page = await browser.newPage({ viewport: { width: 1440, height: 844 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.evaluate(saved => globalThis.ThepackWorkspace.store.write(saved), savedA);
    await page.reload();
    await page.locator('#restore-banner').waitFor({ state: 'visible' });
    return { page, errors };
  }
  {
    const { page, errors } = await draftPage();
    await page.locator('#modulus').fill('0.422');
    await page.waitForFunction(() => document.querySelector('#save-state').textContent.includes('已自动保存'));
    const savedB = await page.evaluate(() => globalThis.ThepackWorkspace.store.read());
    assert.equal(JSON.parse(savedB.json).current.parameters[0], '0.422');
    await page.locator('#discard-autosave').click();
    await page.locator('#restore-banner').waitFor({ state: 'hidden' });
    const kept = await page.evaluate(() => globalThis.ThepackWorkspace.store.read());
    assert.ok(kept, 'Discarding displayed draft A must retain the newer autosaved B.');
    assert.equal(JSON.parse(kept.json).current.parameters[0], '0.422');
    await page.reload();
    await page.locator('#restore-banner').waitFor({ state: 'visible' });
    assert.doesNotMatch(await page.locator('#restore-text').textContent(), /尚未导出/);
    await page.locator('#restore-autosave').click();
    await page.waitForFunction(() => document.querySelector('#modulus').value === '0.422');
    assert.deepEqual(errors, []);
    await page.close();
  }
  {
    const { page, errors } = await draftPage();
    // Abort a real IndexedDB write transaction once: the displayed draft must remain retryable.
    await page.evaluate(() => {
      const original = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        const tx = original.apply(this, args);
        if (args[1] === 'readwrite') {
          IDBDatabase.prototype.transaction = original;
          queueMicrotask(() => tx.abort());
        }
        return tx;
      };
    });
    await page.locator('#discard-autosave').click();
    await page.waitForFunction(() => document.querySelector('#session-status').textContent.includes('丢弃草稿失败'));
    assert.ok(await page.locator('#restore-banner').isVisible());
    assert.deepEqual(await page.evaluate(() => globalThis.ThepackWorkspace.store.read()), savedA);
    await page.locator('#discard-autosave').click();
    await page.locator('#restore-banner').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => globalThis.ThepackWorkspace.store.read()), undefined);
    assert.deepEqual(errors, []);
    await page.close();
  }
  {
    const { page, errors } = await draftPage();
    await page.addInitScript(() => {
      const original = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        const tx = original.apply(this, args);
        if (args[1] === 'readonly') {
          IDBDatabase.prototype.transaction = original;
          queueMicrotask(() => tx.abort());
        }
        return tx;
      };
    });
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#restore-autosave').textContent === '重试读取');
    assert.ok(await page.locator('#discard-autosave').isDisabled());
    await page.locator('#restore-autosave').click();
    await page.waitForFunction(() => document.querySelector('#restore-autosave').textContent === '恢复');
    assert.equal(await page.locator('#session-status').textContent(), '已读取本机草稿。');
    assert.deepEqual(await page.evaluate(() => globalThis.ThepackWorkspace.store.read()), savedA);
    await page.locator('#modulus').fill('0.333');
    let confirmation = '';
    page.once('dialog', async dialog => { confirmation = dialog.message(); await dialog.dismiss(); });
    await page.locator('#restore-autosave').click();
    assert.match(confirmation, /替换页面内容/);
    assert.doesNotMatch(confirmation, /已在本机自动保存/);
    assert.ok(await page.locator('#restore-banner').isVisible());
    assert.equal(await page.locator('#modulus').inputValue(), '0.333');
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#restore-autosave').click();
    await page.waitForFunction(() => document.querySelector('#modulus').value === '0.375');
    await page.locator('#restore-banner').waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Autosave replacement, direct discard, transaction-failure retries and restore confirmation passed.');
  {
    const page = await browser.newPage();
    await page.goto(url);
    await page.locator('#example').click();
    await page.waitForFunction(() => !document.querySelector('#packing-use').disabled);
    // Inspect synchronously during the paste debounce, before validation can finish.
    const pending = await page.locator('#csv').evaluate(field => {
      field.value = 'size_um,粉体\n1,0\n4,100';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return [!document.querySelector('#result-stale').hidden, document.querySelector('#packing-use').disabled];
    });
    assert.deepEqual(pending, [true, true]);
    await page.locator('#calculate').click();
    await page.waitForFunction(() => document.querySelector('#result-stale').hidden && !document.querySelector('#packing-use').disabled);
    await page.close();
  }
  console.log('Changed samples block stale packing advice until recalculated.');
} finally {
  await browser.close();
}

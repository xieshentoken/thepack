// Regression of the real composite controls, exported plans and browser drafts.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const { chromium } = createRequire(import.meta.url)(process.env.THEPACK_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ executablePath: process.env.THEPACK_CHROMIUM_PATH });
const url = new URL('../index.html', import.meta.url).href;
const fixture = JSON.parse(await readFile(new URL('../test_dataset/示例堆积实验方案.json', import.meta.url), 'utf8'));
const bufferFile = value => ({ name: 'regression.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });
const percent = x => (100 * x).toFixed(2) + '%';
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(url);
  async function captureModels() { await page.evaluate(() => {
    ThepackWorkspace.on('cpm', value => { globalThis.testCPM = value; });
    ThepackWorkspace.on('packing', value => { globalThis.testPacking = value; });
  }); }
  await captureModels();
  async function open(plan) {
    await page.locator('#session-file').setInputFiles(bufferFile(plan));
    await page.waitForFunction(() => document.querySelector('#rmse').textContent === '4.04');
    await page.waitForFunction(() => document.querySelector('#session-status').textContent.includes('已打开'));
  }
  async function expected() {
    return page.evaluate(snapshot => {
      const fit = DFModel.analyze(snapshot.distributions, snapshot);
      const weights = document.querySelector('#composite-source').value === 'packing'
        ? testPacking.weights : fit.recipe.map(p => p.volume);
      return { phi: ThepackCPM.predict(snapshot.distributions.map(d => ({ key: d.sampleKey || d.name })), weights, testCPM.model), weights,
        advicePhi: testPacking?.phi };
    }, fixture.computed);
  }
  async function checkPrediction() {
    const value = await expected();
    assert.equal(await page.locator('#phim-value').inputValue(), value.phi.toFixed(4));
    assert.ok(await page.locator('#phim-value').getAttribute('readonly') !== null);
    assert.match(await page.locator('#conductivity-result').textContent(), new RegExp('φm ' + percent(value.phi).replace('.', '\\.')));
    // The same full-precision fractions drive both the displayed weighing table and φm.
    const shares = await page.locator('#composite-table tbody tr td:nth-of-type(4)').allTextContents();
    assert.deepEqual(shares.slice(0, 3), value.weights.map(percent));
    const loading = Number(await page.locator('#loading-value').inputValue()) / 100;
    const rho = value.weights.reduce((sum, w, i) => sum + loading * w * fixture.computed.distributions[i].density, 0) + (1 - loading) * 0.97;
    const masses = value.weights.map((w, i) => 100 * loading * w * fixture.computed.distributions[i].density / rho);
    const grams = x => x.toFixed(x < 10 ? 3 : 2);
    const measured = await page.locator('#composite-table tbody tr td:nth-of-type(7)').allTextContents();
    assert.deepEqual(measured.slice(0, 3), masses.map(grams));
    return value;
  }
  async function savePlan() {
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#save-session').click();
    const download = await downloadPromise;
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString());
  }

  await open(fixture);
  await page.locator('#conductivity-details > summary').click();
  await page.locator('#phim-source').selectOption('cpm');
  const initial = await checkPrediction();
  assert.equal(percent(initial.phi), '63.97%');
  await savePlan(); // Start the programmatic source change from a clean exported plan.
  await page.locator('#packing-use').click();
  assert.equal(await page.locator('#composite-source').inputValue(), 'packing');
  const packed = await checkPrediction();
  assert.equal(percent(packed.phi), '64.67%');
  assert.ok(packed.phi > initial.phi);
  assert.match(await page.locator('#save-state').textContent(), /未导出/);
  await page.waitForFunction(() => document.querySelector('#save-state').textContent.includes('已自动保存'));
  const draft = await page.evaluate(() => ThepackWorkspace.store.read());
  assert.equal(JSON.parse(draft.json).current.composite['composite-source'], 'packing');
  assert.equal(JSON.parse(draft.json).current.composite['phim-source'], 'cpm');

  await page.reload();
  await captureModels();
  await page.locator('#restore-autosave').click();
  await page.waitForFunction(() => document.querySelector('#rmse').textContent === '4.04');
  await page.locator('#conductivity-details > summary').click();
  assert.equal(await page.locator('#composite-source').inputValue(), 'packing');
  assert.equal(await page.locator('#phim-source').inputValue(), 'cpm');
  await checkPrediction();

  for (let i = 0; i < 2; i++) {
    await page.locator('#composite-source').selectOption('fit');
    assert.equal((await checkPrediction()).phi, initial.phi);
    await page.locator('#composite-source').selectOption('packing');
    assert.equal((await checkPrediction()).phi, packed.phi);
  }
  await page.locator('#phim-source').selectOption('manual');
  assert.equal(await page.locator('#phim-value').inputValue(), '0.68');
  assert.equal(await page.locator('#phim-value').getAttribute('readonly'), null);
  await page.locator('#phim-value').fill('0.715');
  await page.locator('#phim-source').selectOption('cpm');
  await checkPrediction();
  await page.locator('#composite-source').selectOption('fit');
  await checkPrediction();
  await page.locator('#phim-source').selectOption('manual');
  assert.equal(await page.locator('#phim-value').inputValue(), '0.715');
  await page.locator('#phim-source').selectOption('cpm');
  await page.locator('#composite-source').selectOption('packing');

  // A different uncalibrated K changes the suggested weights, but φm still uses the lab model.
  await page.locator('#packing-state').selectOption('compressed');
  const prior = await checkPrediction();
  assert.ok(Math.abs(prior.phi - prior.advicePhi) > 0.001);
  assert.match(await page.locator('#packing-summary').textContent(), /未标定估计/);
  const saved = await savePlan();
  assert.equal(saved.current.composite['phim-manual'], '0.715');
  assert.equal(saved.current.packing.state, 'compressed');
  await open(saved);
  assert.equal(await page.locator('#composite-source').inputValue(), 'packing');
  assert.equal(await page.locator('#phim-source').inputValue(), 'cpm');
  await checkPrediction();
  await page.locator('#phim-source').selectOption('manual');
  assert.equal(await page.locator('#phim-value').inputValue(), '0.715');

  // Updating the actual comparison state invalidates CPM until the user recalibrates it.
  await page.locator('#phim-source').selectOption('cpm');
  await page.locator('#compare-mode').selectOption('tapped');
  assert.equal(await page.locator('#phim-source').inputValue(), 'cpm');
  assert.equal(await page.locator('#phim-value').inputValue(), '');
  assert.match(await page.locator('#conductivity-result').textContent(), /模型暂不可用/);
  await page.locator('#run-cpm').click();
  await page.waitForFunction(() => document.querySelector('#cpm-status').textContent.includes('K ='));
  const tapped = await checkPrediction();
  assert.ok(Math.abs(tapped.phi - prior.phi) > 0.01);
  await page.locator('#compare-mode').selectOption('loose');
  await page.locator('#run-cpm').click();
  await page.waitForFunction(() => document.querySelector('#cpm-status').textContent.includes('K ='));
  assert.equal((await checkPrediction()).phi, prior.phi);

  // Test missing coverage at the model publication boundary without altering the source data.
  await page.evaluate(() => {
    globalThis.fullCPM = testCPM;
    const powders = new Map(testCPM.model.powders);
    powders.delete([...powders.keys()][0]);
    ThepackWorkspace.emit('cpm', { ...testCPM, model: { ...testCPM.model, powders } });
  });
  assert.equal(await page.locator('#phim-source').inputValue(), 'cpm');
  assert.equal(await page.locator('#phim-value').inputValue(), '');
  assert.match(await page.locator('#conductivity-result').textContent(), /未覆盖当前填料配比/);
  await page.locator('#loading-value').fill('40');
  await page.evaluate(() => ThepackWorkspace.emit('packing', { ...testPacking, weights: [0, 0.5, 0.5] }));
  await checkPrediction(); // Missing powders at zero share do not block a covered recipe.
  await page.evaluate(() => ThepackWorkspace.emit('cpm', fullCPM));
  await checkPrediction();

  // An invalid packing setting cannot silently formulate the D–F recipe or reuse an old φm.
  await page.locator('#packing-state').selectOption('loose');
  await page.locator('#packing-params > summary').click();
  await page.locator('#packing-powders input[aria-label$="单粉堆积率 φ"]').first().fill('0.99');
  await page.waitForFunction(() => document.querySelector('#packing-summary').textContent.includes('无法达到'));
  assert.equal(await page.locator('#composite-source').inputValue(), 'packing');
  assert.equal(await page.locator('#composite-table tbody tr').count(), 0);
  assert.ok(await page.locator('#export-composite').isDisabled());
  assert.equal(await page.locator('#phim-value').inputValue(), '');
  await page.locator('#composite-source').selectOption('fit');
  assert.equal((await checkPrediction()).phi, initial.phi);

  const oldCPM = structuredClone(fixture);
  oldCPM.current.composite['phim-source'] = 'cpm';
  oldCPM.current.experimentView.calculated = false;
  await open(oldCPM);
  assert.equal(await page.locator('#composite-source').inputValue(), 'fit');
  assert.equal(await page.locator('#phim-source').inputValue(), 'cpm');
  assert.equal(await page.locator('#phim-value').inputValue(), '');
  assert.match(await page.locator('#conductivity-result').textContent(), /模型暂不可用/);
  await page.locator('#phim-source').selectOption('manual');
  assert.equal(await page.locator('#phim-value').inputValue(), '0.68');
  const manualPlan = await savePlan();
  await open(manualPlan);
  assert.equal(await page.locator('#phim-source').inputValue(), 'manual');
  assert.equal(await page.locator('#phim-value').inputValue(), '0.68');

  assert.deepEqual(errors, []);
  await page.close();
  console.log('Composite CPM φm: 63.97% ↔ 64.67%, manual draft, uncalibrated K, save/reopen, model updates and missing coverage passed.');
} finally {
  await browser.close();
}

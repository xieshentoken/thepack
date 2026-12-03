const assert = require('node:assert/strict');
const test = require('node:test');
const model = globalThis.DFModel = require('../model.js');
globalThis.DFCsv = require('../csv.js');
require('../presentation/results-data.js');
require('../presentation/pack-core.js');
const { adapt, at } = globalThis.ThepackResultsData;
const { generateSync } = globalThis.ThepackPack;
const { decode, encode, fingerprint } = require('../session.js');
const { prepare } = require('../science/sensitivity.js');
const { plotData } = require('../presentation/sensitivity-chart.js');
require('../presentation/palette.js');
require('../presentation/report.js');

const distribution = model.makeDistribution('试样', [{ size: 2, value: 1 }], 'particles');
const settings = { q: 0.375, dmin: 2, dmax: 4 };

test('step curves and band contributions use the original distribution and weights', () => {
  const coarse = model.makeDistribution('粗样', [{ size: 8, value: 1 }], 'particles');
  const distributions = [distribution, coarse];
  const analysis = model.analyze(distributions, settings);
  const { bands, curve } = adapt(analysis, distributions);
  assert.equal(at(curve.diameters, curve.components[0], 2, true), 0);
  assert.equal(at(curve.diameters, curve.components[0], 2), 1);
  assert.equal(bands[0].components[0], 0);
  assert.equal(bands[1].components[0], analysis.recipe[0].volume);
  assert.equal(bands.at(-1).components[1], analysis.recipe[1].volume);
  for (const band of bands) {
    assert.ok(Math.abs(band.components.reduce((sum, value) => sum + value, 0) - band.blendVol) < 1e-12);
  }
  assert.ok(analysis.recipe.every(powder => powder.mass === null));
});

test('a point mass at the target lower bound appears in 3D at its source diameter', () => {
  const view = adapt(model.analyze([distribution], settings), [distribution]);
  const result = generateSync({ dMin: view.dMin, dMax: view.dMax,
    bands: view.bands.slice(1, -1), diameters: view.curve.diameters, cumulative: view.curve.blend,
    seed: 17, cutoff: 2, budget: 25, boxFactor: 4, boundary: 'rigid', maxAttempts: 20 });
  assert.ok(result.count > 0);
  const spheres = new Float32Array(result.buffer);
  for (let i = 0; i < result.count; i++) assert.equal(spheres[i * 6 + 3], 1);
  assert.equal(result.meta.undrawnFineFraction, 0);
});

test('a saved scheme retains the calculation snapshot when current density has changed', async () => {
  const computed = { ...settings, range: 'robust', distributions: [distribution], hasImages: true, hasLaser: false };
  const current = { source: 'paste', mode: 'auto', text: 'current input', files: [],
    parameters: ['0.375', '2', '4'], densities: [['试样', '2.8']], rangeMode: 'robust',
    constraints: [['试样', '10', '']] };
  const restored = decode(await encode(current, computed));
  assert.deepEqual(restored.current, current);
  assert.deepEqual(restored.computed, computed);
  // Plans from v0.0.1 had no range setting and used the full D0–D100 range.
  const { rangeMode, constraints, ...old } = current;
  const { range, ...oldComputed } = computed;
  const previous = decode(await encode(old, oldComputed));
  assert.equal(previous.current.rangeMode, 'full');
  assert.deepEqual(previous.computed, { ...oldComputed, range: 'full' });
  assert.notEqual(fingerprint(restored.computed),
    fingerprint({ ...computed, distributions: [{ ...distribution, density: 2.8 }] }));
  assert.deepEqual(model.analyze(restored.computed.distributions, restored.computed),
    model.analyze(computed.distributions, computed));
});

test('legacy preview schemes restore inputs for recalculation', async () => {
  const data = { format: 'geof-session', version: 1, inputs: {
    settings: { q: 0.375, dMin: 500, dMax: 10000, sizeUnit: 'nm' },
    powders: [{ name: '样品', density: 2.7, psdText: 'size,cdf\n500,0\n1000,0.4\n10000,1' }],
  }, result: { rmse: 0.12 } };
  const restored = decode(JSON.stringify(data));
  assert.ok(restored.legacy);
  assert.equal(restored.computed, null);
  assert.deepEqual(restored.current.parameters, ['0.375', '0.5', '10']);
  const imported = await require('../input.js').inspectInputs({ ...restored.current, mode: 'auto' });
  assert.ok(imported.valid);
  assert.equal(imported.distributions[0].min, 0.5);
  assert.equal(imported.distributions[0].max, 10);
  assert.deepEqual(restored.current.densities, [['样品', '2.7']]);
});

test('q curves use ordered solved points for one boundary, with volume percent for blends and RMSE for single powders', () => {
  const fine = model.makeDistribution('细粉', [{ size: 1, value: 0 }, { size: 5, value: 100 }], 'cumulative');
  const coarse = model.makeDistribution('粗粉', [{ size: 3, value: 0 }, { size: 12, value: 100 }], 'cumulative');
  const powders = [fine, coarse], settings = { q: 0.375, dmin: 1, dmax: 12 };
  const scan = prepare(powders, settings, [0.5, 0.25, 0.25], [2, 6]);
  for (const choice of [scan.choices[0], scan.choices.at(-1)]) {
    const rows = scan.rowsFor(choice);
    const plot = plotData(rows, powders.map(p => p.name));
    assert.deepEqual(plot.qs, [0.25, 0.375, 0.5]);
    assert.equal(plot.unit, '%');
    const expanded = scan.all().rows.filter(row => row.label === choice.label);
    assert.deepEqual(rows, expanded);
    for (const [i, q] of plot.qs.entries()) {
      const expected = model.analyze(powders, { ...choice, q }).recipe;
      assert.deepEqual(plot.series.map(s => s.values[i]), expected.map(p => p.volume * 100));
    }
  }
  const single = prepare([fine], settings, [settings.q]);
  const plot = plotData(single.rowsFor(single.choices[0]), [fine.name]);
  assert.deepEqual(plot.qs, [settings.q]);
  assert.equal(plot.axis, 'RMSE（百分点）');
  assert.deepEqual(plot.series[0].values, [model.analyze([fine], settings).rmse]);
});

test('standalone HTML opens with charts and keeps escaped recipe and scenario rows inside a closed disclosure', () => {
  const sample = { ...distribution, name: '粉<一>' };
  const result = adapt(model.analyze([sample], settings), [sample]);
  const html = globalThis.ThepackReport.build({ result, stale: true, notes: [], curve: 'cumulative.png',
    frequency: 'frequency.png', sensitivity: { trend: { title: '拟合误差随 q 的变化', names: [sample.name],
      boundary: '当前边界', image: 'trend.png' }, title: '配方敏感性', head: ['粉体', 'q'],
      rows: [[sample.name, 0.375]], note: '三组' } });
  const disclosure = html.match(/<details><summary>查看详细配方<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(disclosure);
  assert.match(disclosure[1], /当前配方/);
  assert.match(disclosure[1], /<td>粉&lt;一&gt;<\/td><td>0.375<\/td>/);
  assert.doesNotMatch(html, /粉<一>|<details\s+open/);
  assert.ok(html.indexOf('src="trend.png"') < disclosure.index);
  assert.ok(html.indexOf('src="cumulative.png"') < disclosure.index);
  assert.match(html, /结果已过期/);
});

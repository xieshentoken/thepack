const test = require('node:test'),
  assert = require('node:assert/strict');
const B = require('../experiments/book.js'),
  CPM = require('../experiments/cpm.js');
const model = require('../model.js'),
  session = require('../session.js');
const ds = [2, 12, 48].map((size, i) => ({
  ...model.makeDistribution('powder' + i, [{ size, value: 1 }], 'particles', 2 + i),
  sampleKey: 'batch' + i,
}));
const protocol = { vessel: '100 mL A', fill: '漏斗 H1', tap: '1000 次', condition: '干燥' };
function run(r, n, weights, loose, tapped = null) {
  return {
    id: crypto.randomUUID(),
    recipeId: r.id,
    preparation: 'prep-' + n,
    protocol: { ...protocol },
    loose,
    tapped,
    parts: r.components.map((c, i) => ({
      key: c.key,
      mass: weights[i] * 10 * c.density,
      density: c.density,
    })),
  };
}
test('bulk fraction uses actual masses and density, keeps states and protocols separate, supports correction', async () => {
  const book = B.empty(),
    r = B.addRecipe(book, B.recipe('mix', ds, [1, 2, 0]));
  const first = run(r, 1, [0.4, 0.6], 20, 16);
  const value = B.measure(r, first);
  assert.equal(value.solid, 10);
  assert.equal(value.loose, 0.5);
  assert.equal(value.tapped, 0.625);
  assert.deepEqual(value.weights, [0.4, 0.6]);
  B.saveRun(book, first);
  assert.throws(() => B.saveRun(book, { ...first, id: 'dup' }), /编号/);
  assert.throws(() => B.measure(r, { ...first, tapped: 4 }), /粉床体积/);
  B.saveRun(book, { ...first, loose: 25 });
  B.saveRun(book, run(r, 2, [0.4, 0.6], 20));
  B.saveRun(book, run(r, 3, [0.4, 0.6], 20));
  B.saveRun(book, { ...run(r, 4, [0.4, 0.6], 20), protocol: { ...protocol, vessel: 'B' } });
  const g = B.series(book, 'loose', B.protocolKey(protocol, 'loose'))[0];
  assert.equal(g.n, 3);
  assert.ok(Math.abs(g.mean - (0.4 + 0.5 + 0.5) / 3) < 1e-10);
  assert.ok(g.sd > 0);
  assert.equal(B.comparable([g]).length, 0);
  const other = { ...g, recipe: B.recipe('other proportions', ds, [2, 1, 0]), mean: g.mean - 0.01 };
  assert.equal(B.comparable([g, other]).length, 2);
  assert.equal(B.comparable([g, { ...other, mean: 0.15 }]).length, 1);
  assert.equal(B.series(book, 'tapped', B.protocolKey(protocol, 'tapped'))[0].n, 1);
  const current = {
    source: 'files',
    mode: 'auto',
    text: '',
    files: [],
    parameters: ['.375', '', ''],
    densities: [],
    experimentBook: book,
  };
  assert.deepEqual(session.decode(await session.encode(current, null)).current.experimentBook, book);
  const bad = structuredClone(current);
  bad.experimentBook.runs[0].parts[0].density = 0;
  assert.throws(
    () =>
      session.decode(JSON.stringify({ format: 'thepack-session', version: 1, current: bad, computed: null })),
    /真密度/
  );
});
test('CPM recovers the single-class limit, calibrates only on binary and pure trials and reports held-out error', () => {
  const book = B.empty();
  const original = {
    k: 5,
    powders: new Map(ds.map((p, i) => [p.sampleKey, { sizes: [p.min], beta: [0.6, 0.68, 0.65][i] }])),
  };
  for (const [i, w] of [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [0.3, 0.7, 0],
    [0.2, 0.3, 0.5],
  ].entries()) {
    const r = B.addRecipe(book, B.recipe('r' + i, ds, w)),
      x = r.components.map((c) => c.fraction);
    const phi = CPM.predict(r.components, x, original);
    if (i === 0) assert.ok(Math.abs(phi - 0.5) < 1e-11);
    B.saveRun(book, run(r, 1, x, 10 / (phi + (i === 4 ? 0.02 : 0))));
  }
  const groups = B.series(book, 'loose', B.protocolKey(protocol, 'loose'));
  const fit = CPM.evaluate(book, groups);
  assert.ok(Math.abs(fit.k - 5) < 1e-4);
  assert.equal(fit.validationN, 1);
  assert.ok(Math.abs(fit.mae - 0.02) < 1e-6);
  assert.equal(fit.binaries, 1);
  const removed = CPM.calibrate(groups.filter((g) => g.recipe.components.length < 3));
  assert.equal(removed.k, fit.k);
  assert.ok(CPM.calibrate(groups.slice(0, 0)).message);
});

test('shipped synthetic demo plan reopens with its source files, q recipes, runs and a recoverable CPM', async () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const root = join(__dirname, '../test_dataset');
  const { current, computed } = session.decode(readFileSync(join(root, '示例堆积实验方案.json'), 'utf8'));
  assert.equal(current.rangeMode, 'robust');
  assert.equal(current.experimentBook.recipes.length, 9);
  assert.equal(current.experimentBook.runs.length, 27);
  for (const file of current.files) {
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), readFileSync(join(root, '示例粉末', file.name)));
  }
  for (const [i, q] of [0.25, 0.375, 0.5].entries()) {
    const measured = current.experimentBook.recipes[i];
    assert.equal(measured.origin.q, q);
    const fit = model.analyze(computed.distributions, { ...computed, q });
    fit.recipe.forEach((part, j) => assert.ok(Math.abs(part.volume - measured.components[j].fraction) < 1e-9));
  }
  const book = current.experimentBook;
  const key = B.protocolKey(book.runs[0].protocol, 'loose');
  const fit = CPM.evaluate(book, B.series(book, 'loose', key));
  // Simulated with K = 4.1 (loose) and 9 (tapped); the bootstrap intervals must contain them.
  assert.ok(fit.kRange[0] <= 4.1 && fit.kRange[1] >= 4.1, fit.kRange.join('–'));
  assert.equal(fit.kRangeBasis, 'bootstrap');
  const tapped = CPM.evaluate(book, B.series(book, 'tapped', B.protocolKey(book.runs[0].protocol, 'tapped')));
  assert.ok(tapped.kRange[0] <= 9 && tapped.kRange[1] >= 9, tapped.kRange.join('–'));
  assert.ok(fit.warnings.some((w) => /10 μm/.test(w)));
});

test('pre-normalisation plans retain the selected comparison protocol and original runs', async () => {
  const book = B.empty(), r = B.addRecipe(book, B.recipe('saved mix', ds, [1, 2, 0]));
  const first = run(r, 1, [0.4, 0.6], 20, 16);
  B.saveRun(book, first);
  for (const mode of ['loose', 'tapped']) {
    const current = {
      source: 'files', mode: 'auto', text: '', files: [], parameters: ['.375', '', ''], densities: [],
      experimentBook: book,
      experimentView: { mode, recipe: r.id, calculated: true,
        protocol: JSON.stringify([protocol.vessel.trim(), protocol.fill.trim(), protocol.condition.trim(),
          mode === 'tapped' ? protocol.tap.trim() : '']) },
    };
    const restored = session.decode(await session.encode(current, null)).current;
    assert.equal(restored.rangeMode, 'full');
    assert.deepEqual(restored.experimentBook, book);
    assert.equal(restored.experimentView.protocol, B.protocolKey(protocol, mode));
    assert.equal(restored.experimentView.calculated, true);
    const groups = B.series(restored.experimentBook, mode, restored.experimentView.protocol);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].mean, mode === 'loose' ? 0.5 : 0.625);
    assert.equal(groups[0].trials[0].u, null);
    const reopened = session.decode(await session.encode(restored, null)).current;
    assert.deepEqual(reopened, restored);
  }
});

const localSiC = require('node:path').join(__dirname, '../test_dataset/SiC堆积实验方案.json');
test('local v0.0.1 SiC plan retains workbook bytes, full automatic range and original q recipes', {
  skip: !require('node:fs').existsSync(localSiC),
}, async () => {
  const { readFileSync } = require('node:fs');
  const { join, dirname } = require('node:path');
  const { current, computed } = session.decode(readFileSync(localSiC, 'utf8'));
  assert.equal(current.rangeMode, 'full');
  assert.equal(computed.range, 'full');
  assert.equal(current.experimentBook.recipes.length, 8);
  assert.equal(current.experimentBook.runs.length, 0);
  for (const file of current.files) {
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), readFileSync(join(dirname(localSiC), 'SiC粉末', file.name)));
  }
  const automatic = model.resolveSettings(computed.distributions, { range: current.rangeMode });
  assert.equal(automatic.dmin, computed.dmin);
  assert.equal(automatic.dmax, computed.dmax);
  for (const [i, [q, coarse]] of [[0.25, 59.49], [0.375, 73.88], [0.5, 86.97]].entries()) {
    const saved = current.experimentBook.recipes[i];
    assert.equal(saved.origin.q, q);
    const fit = model.analyze(computed.distributions, { ...computed, q, range: current.rangeMode });
    assert.ok(Math.abs(fit.recipe[0].volume * 100 - coarse) < 0.01);
    fit.recipe.forEach((part, j) => assert.ok(Math.abs(part.volume - saved.components[j].fraction) < 1e-9));
  }
  assert.ok(computed.distributions.every(d => d.observations[0].reported.medium === '水' && d.density === null));
});

test('protocol labels match across spacing, width and case; wet and φm modes; reading uncertainty', () => {
  const book = B.empty(),
    r = B.addRecipe(book, B.recipe('mix', ds, [1, 1, 0]));
  const a = { ...run(r, 1, [0.5, 0.5], 20), protocol: { ...protocol, vessel: '100 mL A' } };
  const b = { ...run(r, 2, [0.5, 0.5], 20), protocol: { ...protocol, vessel: '１００ml  a' } };
  B.saveRun(book, a);
  B.saveRun(book, b);
  assert.equal(B.series(book, 'loose', B.protocolKey(protocol, 'loose'))[0].n, 2);
  const oil = { ...run(r, 3, [0.5, 0.5], null), wet: { method: 'oil', liquidMass: 9.3, liquidDensity: 0.93 } };
  assert.ok(Math.abs(B.measure(r, oil).wet - 10 / 20) < 1e-12);
  const visc = { ...run(r, 4, [0.5, 0.5], null), wet: { method: 'viscosity', phi: 0.62 } };
  assert.equal(B.measure(r, visc).wet, 0.62);
  assert.throws(() => B.measure(r, { ...visc, wet: { method: 'viscosity', phi: 62 } }), /φm/);
  assert.throws(() => B.measure(r, { ...visc, wet: { method: 'viscosity', phi: '0.62' } }), /φm/);
  B.saveRun(book, oil);
  assert.equal(B.series(book, 'wet', B.protocolKey(protocol, 'wet', 'oil'))[0].n, 1);
  assert.equal(B.series(book, 'wet', B.protocolKey(protocol, 'wet', 'viscosity')).length, 0);
  // φ = S/V with u(V) = 1/(2√3) cm³ and no mass term: u(φ) = φ · u(V)/V.
  const m = B.measure(r, { ...a, resolution: { volume: 1 } });
  assert.ok(Math.abs(m.uncertainty.loose - 0.5 * (1 / (2 * Math.sqrt(3))) / 20) < 1e-12);
  assert.equal(B.measure(r, a).uncertainty.loose, null);
});

test('Welch comparison, confidence intervals and randomised run order', () => {
  const g = (label, values, w) => {
    const r = B.recipe(label, ds, w);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1));
    return { recipe: r, trials: values.map((phi) => ({ phi })), n: values.length, mean, sd };
  };
  const best = g('a', [0.6, 0.61, 0.62], [1, 1, 0]);
  const close = g('b', [0.6, 0.605, 0.61], [2, 1, 0]);
  const far = g('c', [0.5, 0.505, 0.51], [1, 2, 0]);
  const result = B.compare([best, close, far]);
  assert.ok(result[0].best);
  assert.ok(result[1].test.p > 0.05);
  assert.ok(result[2].test.p < 0.01);
  assert.deepEqual(B.comparable([best, close, far]), [best, close]);
  const stats = require('../science/stats.js');
  assert.ok(Math.abs(stats.studentQuantile(0.975, 2) - 4.302653) < 1e-6);
  const order = B.runOrder([best.recipe, far.recipe], 3, 7);
  assert.equal(order.length, 6);
  assert.equal(order.filter((s) => s.recipe === best.recipe).length, 3);
});

test('CPM optimiser finds the binary maximum and respects bounds', () => {
  const mdl = { k: 6, powders: new Map([['c', { beta: 0.6, sizes: [200] }], ['f', { beta: 0.6, sizes: [2] }]]) };
  const parts = [{ key: 'c' }, { key: 'f' }];
  let best = 0;
  for (let i = 0; i <= 2000; i++) best = Math.max(best, CPM.predict(parts, [i / 2000, 1 - i / 2000], mdl));
  const free = CPM.optimize(parts, mdl);
  assert.ok(Math.abs(free.phi - best) < 1e-6);
  const capped = CPM.optimize(parts, mdl, { upper: [0.55, 1] });
  assert.ok(Math.abs(capped.weights[0] - 0.55) < 1e-9);
});

test('binary CPM agrees with the positive root of the two-class compaction equation', () => {
  const coarse = { key: 'coarse', name: 'coarse' },
    fine = { key: 'fine', name: 'fine' };
  const coarseBeta = 0.72,
    fineBeta = 0.62,
    x = 0.68,
    k = 5.4,
    ratio = 12 / 48;
  const a = Math.sqrt(1 - (1 - ratio) ** 1.02),
    b = 1 - (1 - ratio) ** 1.5;
  const coarseInverse = (1 - (1 - (a * coarseBeta) / fineBeta) * (1 - x)) / coarseBeta;
  const fineInverse = (1 - (1 - fineBeta + b * fineBeta * (1 - 1 / coarseBeta)) * x) / fineBeta;
  const vc = x / coarseBeta,
    vf = (1 - x) / fineBeta;
  const linear = k * (coarseInverse + fineInverse) + vc + vf;
  const constant = k * coarseInverse * fineInverse + vc * fineInverse + vf * coarseInverse;
  const reference = (2 * k) / (linear + Math.sqrt(linear ** 2 - 4 * k * constant));
  const model = {
    k,
    powders: new Map([
      ['coarse', { sizes: [48], beta: coarseBeta }],
      ['fine', { sizes: [12], beta: fineBeta }],
    ]),
  };
  assert.ok(Math.abs(CPM.predict([fine, coarse], [1 - x, x], model) - reference) < 1e-12);
});

test('packing suggestions: prior β reproduces the single-powder φ, the optimum beats a grid and the D-F recipe', () => {
  const P = require('../science/packing.js');
  const lin = (lo, hi) => Array.from({ length: 31 }, (_, i) => ({ size: lo * (hi / lo) ** (i / 30), value: (100 * i) / 30 }));
  const ds = [model.makeDistribution('coarse', lin(40, 200), 'cumulative'), model.makeDistribution('fine', lin(2, 12), 'cumulative')];
  const parts = ds.map((d) => ({ key: P.keyOf(d) }));
  const advice = P.advise(ds, { k: 4.1, phis: [0.58, null], reference: [0.6, 0.4] });
  assert.ok(Math.abs(advice.singles[0] - 0.58) < 1e-9);
  assert.ok(Math.abs(advice.singles[1] - P.DEFAULT_PHI) < 1e-9);
  assert.deepEqual(advice.assumed, [false, true]);
  let best = 0;
  for (let i = 0; i <= 1000; i++) best = Math.max(best, CPM.predict(parts, [i / 1000, 1 - i / 1000], advice.model));
  assert.ok(Math.abs(advice.phi - best) < 1e-6, advice.phi + ' vs ' + best);
  assert.ok(advice.phi >= advice.reference);
  assert.ok(advice.spread[0][0] <= advice.weights[0] + 1e-9 && advice.spread[0][1] >= advice.weights[0] - 1e-9);
  // Bounds carry through.
  const capped = P.advise(ds, { k: 4.1, bounds: [{ max: 0.5 }, null] });
  assert.ok(capped.weights[0] <= 0.5 + 1e-12);
  // An impossible single φ for this K is reported, not silently clamped.
  assert.throws(() => P.advise(ds, { k: 4.1, phis: [0.99, null] }), /无法达到/);
  // A calibrated model replaces the prior.
  const calibrated = { k: 6, powders: advice.model.powders };
  assert.equal(P.advise(ds, { k: 4.1, calibrated }).k, 6);
});

test('compiled CPM predictor equals predict; extra-powder scan respects the size cap and finds the fine filler', () => {
  const P = require('../science/packing.js');
  const lin = (lo, hi) => Array.from({ length: 31 }, (_, i) => ({ size: lo * (hi / lo) ** (i / 30), value: (100 * i) / 30 }));
  const coarse = [model.makeDistribution('coarse', lin(40, 200), 'cumulative')];
  const advice = P.advise(coarse, { k: 9 });
  const parts = [{ key: 'coarse' }, { key: 'x' }];
  const mdl = { k: 9, powders: new Map([['coarse', advice.model.powders.get('coarse')], ['x', { beta: 0.6, sizes: P.strata(P.lognormal(5, 0.5)) }]]) };
  const fast = CPM.compile(parts, mdl);
  for (const y of [0, 0.1, 0.37, 0.8, 1]) assert.ok(Math.abs(fast([1 - y, y]) - CPM.predict(parts, [1 - y, y], mdl)) < 1e-12);
  const suggestion = P.suggestAddition(coarse, { ...advice, points: 13 });
  assert.ok(suggestion.finer && suggestion.finer.gain > 0.05, 'a fine filler should add > 5 pp');
  assert.ok(suggestion.finer.d50 < model.quantile(coarse[0], 0.5));
  assert.ok(suggestion.finer.share > 0 && suggestion.finer.share < 1);
  const cap = 150;
  const limited = P.suggestAddition(coarse, { ...advice, maxSize: cap, points: 13 });
  assert.ok(limited.rows.every((r) => r.d99 <= cap * 1.001));
  assert.equal(limited.coarser, null);
});

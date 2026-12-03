const test = require('node:test');
const assert = require('node:assert/strict');
const model = (globalThis.DFModel = require('../model.js'));
const obs = require('../science/observations.js');
const { scan } = require('../science/sensitivity.js');
require('../presentation/results-data.js');
require('../presentation/pack-core.js');
const { adapt } = globalThis.ThepackResultsData;
const { generateSync, workerSource } = globalThis.ThepackPack;
const vm = require('node:vm');
const point = (name, size) => model.makeDistribution(name, [{ size, value: 1 }], 'particles');
const entry = (curve, id) => ({ name: curve.name, distributions: [curve], sourceId: id });
const near = (x, y, eps = 1e-10) => assert.ok(Math.abs(x - y) < eps, `${x} vs ${y}`);

test('Registry replicates are one equal-weight batch and preserve CDF jumps on different grids', () => {
  const a = point('A 1', 1),
    b = point('A 2', 4),
    c = point('B', 6);
  const selections = [
    ['p', 'one', 'a'],
    ['p', 'one', 'b'],
    ['q', 'two', 'c'],
  ].map(([materialId, sampleId, measurementId]) => ({
    materialId,
    sampleId,
    measurementId,
    batchName: sampleId,
  }));
  const result = obs.groupEntries(
    [a, b, c].map((d) => entry(d)),
    'registry',
    selections,
    []
  );
  assert.equal(result.distributions.length, 2);
  const mix = result.distributions[0];
  assert.deepEqual(
    mix.knots.map((k) => [k.size, k.before, k.after]),
    [
      [1, 0, 0.5],
      [4, 0.5, 1],
    ]
  );
  assert.deepEqual(
    mix.observations.map((o) => o.d50),
    [1, 4]
  );
  assert.equal(mix.repeatSpread, 1);
  assert.equal(result.entries[1].distributions.length, 0);
  assert.notEqual(result.distributions[1].sampleKey, mix.sampleKey);
});
test('local repeats are explicit, original observations and annotations survive', () => {
  const a = entry(point('a', 1), 'sha-a'),
    b = entry(point('b', 4), 'sha-b');
  a.metadata = { medium: '水' };
  const single = obs.groupEntries([a, b], 'files', [], []);
  const notes = single.distributions.map((d) => [
    d.observations[0].id,
    { batch: 'lot', shape: '片状', thickness: '2' },
  ]);
  const merged = obs.groupEntries([a, b], 'files', [], notes);
  assert.equal(merged.distributions.length, 1);
  assert.equal(merged.distributions[0].observations[0].reported.medium, '水');
  assert.equal(merged.distributions[0].observations[0].notes.thickness, '2');
  assert.throws(() => obs.validateNotes([['x', { thickness: '-1' }]]), /正数/);
});
test('sensitivity reruns full curves for q, independent endpoints, both tails and custom bounds', () => {
  const ds = [
    [1, 4],
    [3, 12],
    [5, 80],
  ].map(([dmin, dmax], i) =>
    model.makeDistribution(
      'p' + i,
      [
        { size: dmin, value: 0 },
        { size: dmax, value: 100 },
      ],
      'cumulative'
    )
  );
  const settings = { q: 0.375, dmin: 1, dmax: 80 };
  const s = scan(ds, settings, [0.25, 0.375, 0.5], [2, 60]);
  assert.equal(s.rows.length, 15);
  assert.equal(s.ranges.length, 3);
  for (const r of s.rows) {
    const fit = model.analyze(ds, r);
    near(r.rmse, fit.rmse);
    fit.recipe.forEach((p, i) => near(r.weights[i], p.volume));
  }
  assert.ok(s.ranges.some((r) => r.high - r.low > 0.05));
  assert.throws(() => scan(ds, settings, [0]));
  assert.ok(scan([point('a', 2)], { q: 0.375, dmin: 2, dmax: 8 }, [0.25]).skipped.includes('D1 至 D99'));
});
test('equal solid volumes at 12 and 24 μm give 8:1 expected particle counts, with bin and identity audits', () => {
  const ds = [point('small', 12), point('large', 24)];
  const mix = model.makeDistribution(
    'mix',
    [
      { size: 12, value: 1 },
      { size: 24, value: 1 },
    ],
    'particles'
  );
  const options = { dmin: 0.05, dmax: 30 };
  const a = adapt(model.analyze([mix], options), [mix]);
  const components = ds.map((d) =>
    a.curve.diameters.map((size, i) =>
      model.cumulativeAt(d.knots, Math.log(size), a.curve.diameters[i + 1] === size)
    )
  );
  const job = {
    dMin: a.dMin,
    dMax: a.dMax,
    diameters: a.curve.diameters,
    cumulative: a.curve.blend,
    sourceSizes: a.sourceSizes,
    components,
    weights: [0.5, 0.5],
    bands: a.bands.slice(1, -1),
    cutoff: 12,
    boxFactor: 12,
    budget: 12000,
    seed: 17,
    maxAttempts: 32,
  };
  const result = generateSync(job),
    rows = result.meta.binAudit;
  assert.equal(rows.length, 2);
  near(rows[1].expected, 0.5);
  near(rows[1].planned, 0.5, 0.025);
  near(rows[1].placed, 0.5, 0.06);
  const spheres = new Float32Array(result.buffer);
  for (let i = 0; i < result.count; i++) assert.equal(spheres[6 * i + 5], spheres[6 * i + 3] === 6 ? 0 : 1);
  const context = { self: {} };
  vm.runInNewContext(workerSource, context);
  const other = context.self.ThepackPack.generateSync({ ...job, budget: 120 });
  assert.ok(other.count > 0);
  assert.ok(other.count <= 120);
});

test('automatic cutoff preserves an isolated size on a long empty coarse tail when the count budget binds', () => {
  const d = point('one size', 2);
  const view = adapt(model.analyze([d], { dmin: 2, dmax: 20 }), [d]);
  const packed = generateSync({dMin: 2, dMax: 20, diameters: view.curve.diameters, cumulative: view.curve.blend,
    sourceSizes: view.sourceSizes,bands: view.bands.slice(1,-1),budget:25,seed:12,boxFactor:4});
  assert.equal(packed.meta.cutoff,2);
  assert.equal(packed.count,25);
  assert.ok(packed.meta.droppedByBudgetFraction>0);
});

test('automatic range defaults to D1–D99; D0–D100 on request; a thin coarse tail no longer sets Dmax', () => {
  const lin = (lo, hi, n) => Array.from({ length: n + 1 }, (_, i) => ({ size: lo * (hi / lo) ** (i / n), value: (100 * i) / n }));
  const fine = model.makeDistribution('fine', lin(1, 10, 40), 'cumulative');
  const tail = [...lin(20, 200, 40).map((p) => ({ ...p, value: p.value * 0.997 })), { size: 800, value: 100 }];
  const coarse = model.makeDistribution('coarse', tail, 'cumulative');
  const robust = model.resolveSettings([fine, coarse]);
  const full = model.resolveSettings([fine, coarse], { range: 'full' });
  near(robust.dmin, model.quantile(fine, 0.01));
  near(robust.dmax, model.quantile(coarse, 0.99));
  assert.ok(robust.dmax < 200 && full.dmax === 800 && full.dmin === 1);
  assert.equal(model.resolveSettings([fine, coarse], { dmax: 300 }).dmax, 300);
  // A point mass has D1 = D99, so the robust range falls back to the support.
  const p = point('p', 2);
  assert.throws(() => model.resolveSettings([p]), /最小粒径/);
});

test('bounded fit respects min/max/locked shares and alternatives drop one powder at a time', () => {
  const lin = (lo, hi, n) => Array.from({ length: n + 1 }, (_, i) => ({ size: lo * (hi / lo) ** (i / n), value: (100 * i) / n }));
  const ds = [lin(0.5, 8, 30), lin(4, 60, 30), lin(30, 500, 30)].map((c, i) => model.makeDistribution('p' + i, c, 'cumulative'));
  const free = model.analyze(ds, { q: 0.3 });
  const capped = model.analyze(ds, { q: 0.3, bounds: [{ min: 0.3 }, null, { max: 0.5 }] });
  near(capped.recipe[0].volume, 0.3, 1e-9);
  near(capped.recipe[2].volume, 0.5, 1e-9);
  assert.equal(capped.recipe[0].bound, 'min');
  assert.equal(capped.recipe[2].bound, 'max');
  assert.ok(capped.rmse >= free.rmse && capped.constrained && !free.constrained);
  const locked = model.analyze(ds, { q: 0.3, bounds: [{ min: 0.2, max: 0.2 }, null, null] });
  assert.equal(locked.recipe[0].bound, 'fixed');
  near(locked.recipe.reduce((s, p) => s + p.volume, 0), 1, 1e-12);
  assert.throws(() => model.analyze(ds, { bounds: [{ min: 0.6 }, { min: 0.6 }, null] }), /最小占比之和/);
  assert.throws(() => model.analyze(ds, { bounds: [{ max: 0.2 }, { max: 0.2 }, { max: 0.2 }] }), /最大占比之和/);
  const alt = model.alternatives(ds, { q: 0.3 });
  assert.equal(alt.rows.length, free.recipe.filter((p) => p.volume > 0).length);
  for (const row of alt.rows) {
    assert.equal(row.weights[row.removed], 0);
    assert.ok(row.delta >= -1e-9);
    const check = model.analyze(ds, { q: 0.3, bounds: ds.map((_, i) => (i === row.removed ? { max: 0 } : null)) });
    near(check.rmse, row.rmse, 1e-9);
  }
});

test('composite formulation converts vol% ↔ wt% with the matrix and Lewis–Nielsen follows its closed form', () => {
  const C = require('../science/composite.js');
  const f = C.formulate({ powders: [{ name: 'Al2O3', volume: 1, density: 3.95 }], matrixDensity: 0.97,
    loading: { basis: 'volume', value: 0.7 }, batch: { basis: 'composite', mass: 100 } });
  near(f.fillerMass, (0.7 * 3.95) / (0.7 * 3.95 + 0.3 * 0.97), 1e-12);
  near(f.rows[0].mass + f.matrix.mass, 100, 1e-9);
  const back = C.formulate({ powders: [{ name: 'a', volume: 0.6, density: 3.95 }, { name: 'b', volume: 0.4, density: 2.2 }],
    matrixDensity: 1, loading: { basis: 'mass', value: 0.85 }, batch: { basis: 'filler', mass: 85 } });
  near(back.fillerMass, 0.85, 1e-12);
  near(back.total, 100, 1e-9);
  const ln = C.lewisNielsen({ km: 0.2, kf: 20, phi: 0.5, phiMax: 0.637 });
  const B = 99 / 101.5, psi = 1 + (0.5 * (1 - 0.637)) / 0.637 ** 2;
  near(ln.k, (0.2 * (1 + 1.5 * B * 0.5)) / (1 - B * psi * 0.5), 1e-12);
  assert.equal(C.lewisNielsen({ km: 0.2, kf: 20, phi: 0.65, phiMax: 0.637 }).valid, false);
  const report = C.conductorReport({ phi: 0.6, powders: [
    { name: 'Ag', role: 'conductive', volume: 0.2, d50: 1 }, { name: 'BN', role: 'thermal', volume: 0.8, d50: 30 }] });
  assert.equal(report.position, 'fine');
  near(report.compositeShare, 0.12, 1e-12);
});

test('q lists accept ranges and scenario boundaries are de-duplicated around the current choice', () => {
  const { parseModuli, prepare } = require('../science/sensitivity.js');
  assert.deepEqual(parseModuli('0.20:0.025:0.30'), [0.2, 0.225, 0.25, 0.275, 0.3]);
  assert.deepEqual(parseModuli('0.25，0.375 0.5'), [0.25, 0.375, 0.5]);
  assert.throws(() => parseModuli('0.1:0.001:0.5'), /最多/);
  const lin = (lo, hi) => [{ size: lo, value: 0 }, { size: hi, value: 100 }];
  const ds = [model.makeDistribution('a', lin(1, 10), 'cumulative'), model.makeDistribution('b', lin(5, 100), 'cumulative')];
  const robust = model.resolveSettings(ds);
  const plan = prepare(ds, { q: 0.375, dmin: robust.dmin, dmax: robust.dmax }, [0.3]);
  const labels = plan.choices.map((c) => c.label);
  assert.deepEqual(labels, ['当前边界', '全范围 D0–D100', '细端改为 D0', '粗端改为 D100']);
  assert.ok(plan.rowsFor(plan.choices[0]).some((r) => r.current));
});

(() => {
  'use strict';
  // Packing-density suggestions from the imported size distributions alone, before any lab calibration.
  // The compressible packing model (de Larrard) predicts φ from the size classes, an intrinsic packing
  // β per powder and a compaction index K for the placing method. β is back-calculated from the single
  // powder's packing fraction (bulk or tap density ÷ true density), or from an assumed value.
  const model = typeof module === 'object' ? require('../model.js') : globalThis.DFModel;
  const CPM = typeof module === 'object' ? require('../experiments/cpm.js') : globalThis.ThepackCPM;

  // Compaction index K for placing methods (de Larrard, Concrete Mixture Proportioning, 1999).
  const STATES = {
    loose: { k: 4.1, label: '松装倒入' },
    rodded: { k: 4.5, label: '插捣' },
    vibrated: { k: 4.75, label: '振动' },
    compressed: { k: 9, label: '振动加压（接近振实）' },
  };
  const DEFAULT_PHI = 0.6;
  const SCENARIOS = [0.5, 0.6, 0.68];
  const STRATA = 12;
  const EXTRA = '__extra__';

  const keyOf = (d) => d.sampleKey || d.name;
  // Same equal-volume strata as the experiment recipes, so calibrated models apply unchanged.
  const strata = (d) => Array.from({ length: STRATA }, (_, j) => model.quantile(d, (j + 0.5) / STRATA));

  function boundsArrays(count, bounds) {
    return {
      lower: Array.from({ length: count }, (_, i) => bounds?.[i]?.min ?? 0),
      upper: Array.from({ length: count }, (_, i) => bounds?.[i]?.max ?? 1),
    };
  }

  function priorModel(distributions, { k, phis = [], defaultPhi = DEFAULT_PHI }) {
    const powders = new Map();
    const assumed = distributions.map((d, i) => {
      const given = phis[i] ?? null;
      const phi = given ?? defaultPhi;
      if (!(phi > 0 && phi < 1)) throw new Error(d.name + ' 的单粉堆积率须在 0 与 1 之间。');
      const sizes = strata(d);
      const beta = CPM.pureBeta(sizes, phi, k);
      if (beta === null) {
        throw new Error(d.name + ' 的单粉堆积率 ' + phi + ' 在当前堆积状态（K = ' + k + '）下无法达到。' +
          '请核对数值，或选择更密实的堆积状态。');
      }
      powders.set(keyOf(d), { beta, sizes });
      return given === null;
    });
    return { k, powders, assumed };
  }

  function optimum(distributions, mdl, bounds, start) {
    const parts = distributions.map((d) => ({ key: keyOf(d) }));
    return CPM.optimize(parts, mdl, { ...boundsArrays(distributions.length, bounds), start });
  }

  /**
   * Recipe with the largest predicted packing fraction.
   * options: { k, phis (per powder or null), defaultPhi, bounds, reference (weights to compare), calibrated }
   * A calibrated CPM model (from the experiment page) replaces the prior when every powder is in it.
   */
  function advise(distributions, options) {
    const calibrated = options.calibrated ?? null;
    const mdl = calibrated ?? priorModel(distributions, options);
    const parts = distributions.map((d) => ({ key: keyOf(d) }));
    if (calibrated && !parts.every((p) => calibrated.powders.has(p.key))) {
      throw new Error('已标定的 CPM 没有覆盖全部当前粉体。');
    }
    const best = optimum(distributions, mdl, options.bounds, options.reference);
    const singles = parts.map((p) => CPM.predict([p], [1], mdl));
    const reference = options.reference ? CPM.predict(parts, options.reference, mdl) : null;
    // With assumed single-powder values, report how far the optimum moves across plausible assumptions.
    let spread = null;
    if (!calibrated && mdl.assumed.some(Boolean) && distributions.length > 1) {
      const runs = SCENARIOS.flatMap((defaultPhi) => {
        try {
          return [optimum(distributions, priorModel(distributions, { ...options, defaultPhi }), options.bounds).weights];
        } catch {
          return [];
        }
      });
      if (runs.length) spread = distributions.map((_, i) => [Math.min(...runs.map((w) => w[i])), Math.max(...runs.map((w) => w[i]))]);
    }
    return { model: mdl, k: mdl.k, weights: best.weights, phi: best.phi, reference, singles,
      assumed: calibrated ? distributions.map(() => false) : mdl.assumed, spread, calibrated: !!calibrated };
  }

  // ---------- a hypothetical extra powder ----------
  function erf(x) {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return x >= 0 ? y : -y;
  }
  // Log-normal volume distribution truncated at ±3σ.
  function lognormal(d50, sigma) {
    const F = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
    const a = F(-3), b = F(3);
    const points = Array.from({ length: 41 }, (_, i) => {
      const z = -3 + (6 * i) / 40;
      return { size: d50 * Math.exp(sigma * z), value: i === 40 ? 100 : (100 * (F(z) - a)) / (b - a) };
    });
    return model.makeDistribution('补充粉体', points, 'cumulative');
  }
  // ln σ from D16–D84 (half the log span of ±1σ).
  const widthOf = (d) => (Math.log(model.quantile(d, 0.84)) - Math.log(model.quantile(d, 0.16))) / 2;

  // Fast optimiser settings for the scan; the chosen suggestion is re-solved at full precision.
  const SCAN = { golden: 16, sweeps: 25, iterations: 28, tolerance: 2e-5 };
  const KNEE = 0.75;
  const FLOOR = 0.1; // μm; finer powders are hard to disperse without agglomerates

  /**
   * Plan a scan over D50 of one extra log-normal powder (width like the imported ones).
   * options: { model (from advise), weights (current optimum), phi, bounds, defaultPhi, maxSize (μm, D99 cap), points }
   * Returns { grid, step(i) → row, finish(rows) → summary } so the caller can spread the work over frames.
   */
  function planAddition(distributions, options) {
    const { k } = options.model;
    const defaultPhi = options.defaultPhi ?? DEFAULT_PHI;
    const widths = distributions.map(widthOf).filter((w) => w > 0).sort((a, b) => a - b);
    const sigma = Math.min(1, Math.max(0.2, widths.length ? widths[Math.floor(widths.length / 2)] : 0.5));
    const d50s = distributions.map((d) => model.quantile(d, 0.5));
    let lo = Math.max(FLOOR, Math.min(...d50s) / 30);
    let hi = Math.max(...d50s) * 5;
    const z99 = 2.326;
    if (options.maxSize > 0) hi = Math.min(hi, options.maxSize / Math.exp(z99 * sigma));
    const count = options.points ?? 21;
    const grid = hi > lo ? Array.from({ length: count }, (_, i) => lo * (hi / lo) ** (i / (count - 1))) : [];
    const parts = [...distributions.map((d) => ({ key: keyOf(d) })), { key: EXTRA }];
    const { lower, upper } = boundsArrays(distributions.length, options.bounds);
    lower.push(0);
    upper.push(1);
    function solve(d50, precision) {
      const extra = lognormal(d50, sigma);
      const sizes = strata(extra);
      const beta = CPM.pureBeta(sizes, defaultPhi, k);
      if (beta === null) return null;
      const mdl = { k, powders: new Map([...options.model.powders, [EXTRA, { beta, sizes }]]) };
      const start = [...options.weights.map((w) => w * 0.8), 0.2];
      const result = CPM.optimize(parts, mdl, { lower, upper, start, precision });
      return { d50, d10: model.quantile(extra, 0.1), d90: model.quantile(extra, 0.9), d99: model.quantile(extra, 0.99),
        phi: result.phi, gain: result.phi - options.phi, weights: result.weights, share: result.weights.at(-1) };
    }
    // Packing keeps creeping up as the extra powder gets ever finer (or coarser) because the size
    // interactions vanish; very fine powders agglomerate and very coarse ones may exceed the bond line.
    // Suggest the size closest to the existing powders that reaches 75 % of the best gain on that side.
    function knee(list, closestFirst) {
      const best = Math.max(...list.map((r) => r.gain));
      if (!(best > 0.005)) return null;
      const ordered = closestFirst ? [...list].sort((a, b) => b.d50 - a.d50) : [...list].sort((a, b) => a.d50 - b.d50);
      return ordered.find((r) => r.gain >= KNEE * best);
    }
    const minD50 = Math.min(...d50s), maxD50 = Math.max(...d50s);
    function finish(rows) {
      const refine = (row) => (row ? solve(row.d50) ?? row : null);
      rows = [...rows].sort((a, b) => a.d50 - b.d50);
      const fine = rows.filter((r) => r.d50 < minD50), coarse = rows.filter((r) => r.d50 > maxD50);
      const middle = rows.filter((r) => r.d50 >= minD50 && r.d50 <= maxD50);
      const between = distributions.length > 1 && middle.length ? middle.reduce((a, b) => (b.gain > a.gain ? b : a)) : null;
      return {
        sigma,
        base: options.phi,
        rows,
        finer: fine.length ? refine(knee(fine, true)) : null,
        coarser: coarse.length ? refine(knee(coarse, false)) : null,
        between: between && between.gain > 0.005 ? refine(between) : null,
        capped: options.maxSize > 0,
        bestFine: fine.length ? Math.max(...fine.map((r) => r.gain)) : null,
      };
    }
    return { grid, sigma, step: (i) => solve(grid[i], SCAN), finish, d50s, knee: KNEE };
  }

  // Synchronous convenience wrapper (tests, reports).
  function suggestAddition(distributions, options) {
    const plan = planAddition(distributions, options);
    return plan.finish(plan.grid.map((_, i) => plan.step(i)).filter(Boolean));
  }

  const api = { KNEE, FLOOR, STATES, DEFAULT_PHI, SCENARIOS, priorModel, advise, planAddition, suggestAddition, lognormal, widthOf,
    strata, keyOf };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackPacking = api;
})();

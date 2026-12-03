(() => {
  'use strict';

  // Each knot stores the values immediately before and at the stated diameter.
  function makeDistribution(name, points, kind, density = null) {
    if (density !== null && !(Number.isFinite(density) && density > 0)) {
      throw new Error(name + '的真密度必须为正数。');
    }
    const sorted = [...points].sort((a, b) => a.size - b.size);
    if (!sorted.length || sorted.some(({ size, value }) =>
      !Number.isFinite(size) || size <= 0 || !Number.isFinite(value) || value < 0)) {
      throw new Error(name + '需要正粒径和非负的有限分布值。');
    }
    const knots = [];
    if (kind === 'cumulative') {
      const end = sorted.at(-1).value;
      if (Math.abs(end - 100) > 0.010000001) {
        throw new Error(name + '的累计百分比末值须为 100%（容差 0.01 个百分点），请检查单位和粗端覆盖。');
      }
      for (const { size, value } of sorted) {
        const last = knots.at(-1);
        if (last && (size === last.size || value / end < last.after)) {
          throw new Error(name + '的累计分布要求粒径唯一、通过率随粒径非递减。');
        }
        knots.push({ size, before: last ? value / end : 0, after: value / end });
      }
    } else {
      const scale = sorted.reduce((max, point) => Math.max(max, point.value), 0);
      if (scale === 0) throw new Error(name + '的体积权重合计必须大于零。');
      const total = sorted.reduce((sum, point) => sum + point.value / scale, 0);
      let cumulative = 0;
      for (const { size, value } of sorted) {
        const last = knots.at(-1);
        cumulative = Math.min(1, cumulative + value / scale / total);
        if (last && size === last.size) {
          if (kind !== 'particles') throw new Error(name + '含重复筛孔粒径。');
          last.after = cumulative;
        } else {
          const before = kind === 'particles' || !last ? last?.after ?? 0 : cumulative;
          knots.push({ size, before, after: cumulative });
        }
      }
    }
    const first = knots.findIndex(knot => knot.after > 0);
    const last = sorted.findLast(point => point.value > 0);
    const endIndex = kind === 'cumulative'
      ? knots.findIndex(knot => knot.after === 1)
      : knots.findIndex(knot => knot.size === last.size);
    const end = knots[endIndex];
    end.after = 1;
    if (kind !== 'particles' && endIndex > 0) end.before = 1;
    const startIndex = kind === 'particles' ? first : Math.max(0, first - 1);
    return { name, density, min: knots[startIndex].size, max: end.size,
      unresolvedFine: kind !== 'particles' && first === 0,
      knots: knots.slice(startIndex, endIndex + 1).map(knot => ({ ...knot, x: Math.log(knot.size) })) };
  }

  function cumulativeAt(knots, x, left = false) {
    let low = 0;
    let high = knots.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (knots[mid].x < x) low = mid + 1;
      else high = mid;
    }
    const next = knots[low];
    if (next?.x === x) return left ? next.before : next.after;
    if (low === 0) return 0;
    if (!next) return 1;
    const prev = knots[low - 1];
    return prev.after + (next.before - prev.after) * (x - prev.x) / (next.x - prev.x);
  }

  function targetAt(x, lower, upper, q) {
    if (x <= lower) return 0;
    if (x >= upper) return 1;
    const span = q * (upper - lower);
    const part = q * (x - lower);
    // Relative powers avoid overflow across size units or very large moduli.
    if (span === 0) return (x - lower) / (upper - lower);
    if (span < 700) return Math.expm1(part) / Math.expm1(span);
    return Math.exp(q * (x - upper)) * (-Math.expm1(-part)) / (-Math.expm1(-span));
  }

  // Volume quantile of a knot distribution; jumps return their own diameter.
  function quantile(d, probability) {
    const i = d.knots.findIndex((k) => k.after >= probability);
    if (i < 0) return d.max;
    const k = d.knots[i];
    if (!i || probability >= k.before) return k.size;
    const p = d.knots[i - 1];
    return Math.exp(p.x + ((k.x - p.x) * (probability - p.after)) / (k.before - p.after));
  }

  // Minimise wᵀGw on {Σw = 1, lower ≤ w ≤ upper} by pairwise exchange. With the default
  // bounds this is the plain simplex. The duality gap uses the exact linear minimiser of
  // the bounded simplex, which fills the directions with the smallest gradient first.
  function minimizeOnSimplex(gram, lower = gram.map(() => 0), upper = gram.map(() => 1)) {
    const count = gram.length;
    const room = upper.map((u, i) => u - lower[i]);
    const free = 1 - lower.reduce((sum, value) => sum + value, 0);
    const capacity = room.reduce((sum, value) => sum + value, 0);
    const weights = lower.map((l, i) => capacity > 0 ? l + free * room[i] / capacity : l);
    const order = [...Array(count).keys()];
    for (let iteration = 0; iteration < 20000; iteration++) {
      const gradient = gram.map(row => row.reduce((sum, value, i) => sum + value * weights[i], 0));
      let add = -1;
      let remove = -1;
      for (let i = 0; i < count; i++) {
        if (weights[i] < upper[i] && (add < 0 || gradient[i] < gradient[add])) add = i;
        if (weights[i] > lower[i] && (remove < 0 || gradient[i] > gradient[remove])) remove = i;
      }
      const vertex = [...lower];
      let left = free;
      for (const i of order.sort((a, b) => gradient[a] - gradient[b])) {
        const take = Math.min(room[i], left);
        vertex[i] += take;
        left -= take;
      }
      // Convexity bounds the objective error by the gap to the best feasible vertex.
      const gap = 2 * gradient.reduce((sum, value, i) => sum + value * (weights[i] - vertex[i]), 0);
      if (add < 0 || remove < 0 || gradient[remove] <= gradient[add] || gap <= 1e-12) {
        return { weights, gap: Math.max(0, gap) };
      }
      const curvature = gram[add][add] + gram[remove][remove] - 2 * gram[add][remove];
      const limit = Math.min(weights[remove] - lower[remove], upper[add] - weights[add]);
      const transfer = curvature > 0
        ? Math.min(limit, (gradient[remove] - gradient[add]) / curvature)
        : limit;
      const toLower = transfer === weights[remove] - lower[remove];
      const toUpper = transfer === upper[add] - weights[add];
      weights[remove] = toLower ? lower[remove] : weights[remove] - transfer;
      weights[add] = toUpper ? upper[add] : weights[add] + transfer;
    }
    throw new Error('配比优化未收敛。请检查输入曲线是否过于接近或减少近重复组分。');
  }

  // Auto range: D1 of the finest to D99 of the coarsest powder unless the full support is requested.
  const ROBUST_TAIL = 0.01;

  function resolveSettings(distributions, options = {}) {
    if (!distributions.length) throw new Error('请至少输入一种粉体。');
    const q = options.q ?? 0.375;
    const range = options.range === 'full' ? 'full' : 'robust';
    let autoMin = Math.min(...distributions.map(item => item.min));
    let autoMax = Math.max(...distributions.map(item => item.max));
    if (range === 'robust') {
      const fine = Math.min(...distributions.map(item => quantile(item, ROBUST_TAIL)));
      const coarse = Math.max(...distributions.map(item => quantile(item, 1 - ROBUST_TAIL)));
      if (fine < coarse) {
        autoMin = fine;
        autoMax = coarse;
      }
    }
    const dmin = options.dmin ?? autoMin;
    const dmax = options.dmax ?? autoMax;
    const lower = Math.log(dmin);
    const upper = Math.log(dmax);
    if (!(Number.isFinite(q) && q > 0)) throw new Error('分布模量 q 必须是大于零的有限数。');
    if (!(Number.isFinite(lower) && Number.isFinite(upper) && lower < upper)) {
      throw new Error('最小和最大粒径必须大于零，且最小粒径必须小于最大粒径。若样品只有一个粒径，请手动设定目标范围。');
    }
    return { q, dmin, dmax, lower, upper, range };
  }

  // Bounds are solid-volume fractions of the filler (0–1). null entries leave a powder free.
  function resolveBounds(count, bounds) {
    const lower = Array(count).fill(0);
    const upper = Array(count).fill(1);
    if (bounds != null) {
      if (!Array.isArray(bounds) || bounds.length !== count) throw new Error('配比约束与粉体数量不一致。');
      bounds.forEach((bound, i) => {
        if (bound == null) return;
        const min = bound.min ?? 0;
        const max = bound.max ?? 1;
        if (!(Number.isFinite(min) && Number.isFinite(max) && min >= 0 && max <= 1 && min <= max)) {
          throw new Error('配比约束须满足 0 ≤ 最小 ≤ 最大 ≤ 100%。');
        }
        lower[i] = min;
        upper[i] = max;
      });
    }
    if (lower.reduce((a, b) => a + b, 0) > 1 + 1e-9) throw new Error('各粉体最小占比之和超过 100%，请放宽约束。');
    if (upper.reduce((a, b) => a + b, 0) < 1 - 1e-9) throw new Error('各粉体最大占比之和不足 100%，请放宽约束。');
    return { lower, upper };
  }

  function objective(gram, weights) {
    return gram.reduce((sum, row, i) => sum +
      weights[i] * row.reduce((subtotal, cell, j) => subtotal + cell * weights[j], 0), 0);
  }

  function analyze(distributions, options = {}) {
    const settings = resolveSettings(distributions, options);
    const bounds = resolveBounds(distributions.length, options.bounds);
    const problem = buildProblem(distributions, settings);
    const { weights, gap } = minimizeOnSimplex(problem.gram, bounds.lower, bounds.upper);
    return summarize(distributions, settings, problem, weights, gap, bounds);
  }

  // Best recipes with one powder left out: a quick check of near-equivalent alternatives.
  function alternatives(distributions, options = {}) {
    const settings = resolveSettings(distributions, options);
    const bounds = resolveBounds(distributions.length, options.bounds);
    const problem = buildProblem(distributions, settings);
    const base = minimizeOnSimplex(problem.gram, bounds.lower, bounds.upper).weights;
    const baseRmse = 100 * Math.sqrt(Math.max(0, objective(problem.gram, base)));
    const rows = [];
    if (distributions.length < 2) return { rmse: baseRmse, rows };
    base.forEach((weight, removed) => {
      if (!(weight > 0)) return;
      const name = distributions[removed].name;
      if (bounds.lower[removed] > 0) {
        rows.push({ removed, name, skipped: '该粉体设有最小占比' });
        return;
      }
      const upper = bounds.upper.map((u, i) => i === removed ? 0 : u);
      if (upper.reduce((a, b) => a + b, 0) < 1 - 1e-9) {
        rows.push({ removed, name, skipped: '其余粉体的最大占比之和不足 100%' });
        return;
      }
      const { weights } = minimizeOnSimplex(problem.gram, bounds.lower, upper);
      const rmse = 100 * Math.sqrt(Math.max(0, objective(problem.gram, weights)));
      rows.push({ removed, name, weights, rmse, delta: rmse - baseRmse });
    });
    return { rmse: baseRmse, rows };
  }

  function buildProblem(distributions, { q, lower, upper }) {
    const minX = Math.min(lower, ...distributions.map(item => item.knots[0].x));
    const maxX = Math.max(upper, ...distributions.map(item => item.knots.at(-1).x));
    const span = maxX - minX;
    const target = x => targetAt(x, lower, upper, q);
    const cuts = Array.from({ length: 7 }, (_, i) => lower + (upper - lower) * (i / 6));
    cuts[6] = upper;
    const boundaries = new Set(cuts);
    for (let i = 1; i < 256; i++) {
      boundaries.add(lower + (upper - lower) * (i / 256));
      // Resolve the transition near Dmax for steep power laws.
      if (q * (upper - lower) > 16) boundaries.add(upper - (16 / q) * (i / 256));
    }
    for (const { knots } of distributions) {
      for (const { x } of knots) boundaries.add(x);
    }
    const xs = [...boundaries].sort((a, b) => a - b);
    const count = distributions.length;
    const gram = Array.from({ length: count }, () => Array(count).fill(0));
    const sample = (x, left) => distributions.map(({ knots }) => cumulativeAt(knots, x, left));
    const quadrature = [[-Math.sqrt(3 / 5), 5 / 18], [0, 4 / 9], [Math.sqrt(3 / 5), 5 / 18]];
    let start = sample(xs[0], false);
    for (let i = 1; i < xs.length; i++) {
      const end = sample(xs[i], true);
      const width = xs[i] - xs[i - 1];
      // The sample CDFs are linear within each interval. Evaluate the nonlinear target
      // at Gauss–Legendre nodes, never across the jumps of an empirical CDF.
      for (const [node, weight] of quadrature) {
        const t = (node + 1) / 2;
        const goal = target(xs[i - 1] + width * t);
        const residual = start.map((value, index) => value + (end[index] - value) * t - goal);
        const scale = weight * width / span;
        for (let a = 0; a < count; a++) {
          for (let b = 0; b <= a; b++) gram[a][b] += scale * residual[a] * residual[b];
        }
      }
      start = sample(xs[i], false);
    }
    for (let a = 0; a < count; a++) {
      for (let b = 0; b < a; b++) gram[b][a] = gram[a][b];
    }
    return { gram, xs, cuts, target };
  }

  function summarize(distributions, settings, problem, weights, gap, bounds) {
    const { q, dmin, dmax, lower, upper, range } = settings;
    const { gram, xs, cuts, target } = problem;
    const blend = (x, left = false) => Math.min(1, distributions.reduce((sum, { knots }, i) =>
      sum + weights[i] * cumulativeAt(knots, x, left), 0));
    const completeDensities = distributions.every(item => item.density !== null);
    const densityScale = completeDensities
      ? Math.max(...distributions.map((item, i) => weights[i] > 0 ? item.density : 0)) : 1;
    const masses = distributions.map((item, i) => weights[i] > 0
      ? weights[i] * (item.density / densityScale) : 0);
    const totalMass = masses.reduce((sum, mass) => sum + mass, 0);
    const active = (i) => bounds.lower[i] === bounds.upper[i] ? 'fixed'
      : bounds.lower[i] > 0 && weights[i] - bounds.lower[i] < 1e-9 ? 'min'
      : bounds.upper[i] < 1 && bounds.upper[i] - weights[i] < 1e-9 ? 'max' : null;
    const recipe = distributions.map((item, i) => ({ name: item.name, volume: weights[i],
      density: item.density, mass: completeDensities && totalMass > 0 ? masses[i] / totalMass : null,
      bound: active(i) }));
    const sizes = cuts.map((x, i) => i === 0 ? dmin : i === 6 ? dmax : Math.exp(x));
    const bands = cuts.map((x, i) => ({
      lower: i ? sizes[i - 1] : null, upper: sizes[i],
      actual: blend(x, i === 0) - (i ? blend(cuts[i - 1], i === 1) : 0),
      target: target(x) - (i ? target(cuts[i - 1]) : 0),
    }));
    bands.push({ lower: dmax, upper: null, actual: 1 - blend(upper), target: 0 });
    const curve = [];
    for (const x of xs) {
      const size = x === lower ? dmin : x === upper ? dmax : Math.exp(x);
      const goal = target(x);
      const before = blend(x, true);
      const after = blend(x);
      if (before !== after) curve.push({ size, target: goal, blend: before, side: 'left' });
      curve.push({ size, target: goal, blend: after, side: 'at' });
    }
    const squaredError = objective(gram, weights);
    const constrained = bounds.lower.some(l => l > 0) || bounds.upper.some(u => u < 1);
    return { q, dmin, dmax, range, recipe, bands, curve, gap, constrained,
      rmse: 100 * Math.sqrt(Math.max(0, squaredError)),
      unresolvedFine: distributions.filter((item, i) => item.unresolvedFine && weights[i] > 0)
        .map(item => item.name) };
  }

  const api = { makeDistribution, cumulativeAt, quantile, resolveSettings, resolveBounds, analyze, alternatives,
    minimizeOnSimplex, ROBUST_TAIL };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.DFModel = api;
})();

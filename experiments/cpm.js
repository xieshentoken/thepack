(() => {
  'use strict';
  // De Larrard CPM. Diameters are descending, y denotes solid volume fractions.
  // For coincident sizes, combine intrinsic compactness by weighted specific volume.
  function sizeClasses(parts, weights, powders) {
    const sizes = new Map();
    parts.forEach((part, i) => {
      if (!(weights[i] > 0)) return;
      const powder = powders.get(part.key);
      if (!powder) throw new Error('缺少同工况单粉测量 · ' + part.name);
      const share = weights[i] / powder.sizes.length;
      for (const d of powder.sizes) {
        const bin = sizes.get(d) || { d, y: 0, specific: 0 };
        bin.y += share;
        bin.specific += share / powder.beta;
        sizes.set(d, bin);
      }
    });
    return [...sizes.values()].sort((a, b) => b.d - a.d).map((c) => ({ ...c, beta: c.y / c.specific }));
  }
  function virtual(classes) {
    return classes.map(({ d, beta }, i) => {
      let denominator = 1;
      classes.forEach((c, j) => {
        if (j < i) {
          const wall = 1 - (1 - d / c.d) ** 1.5;
          denominator -= (1 - beta + wall * beta * (1 - 1 / c.beta)) * c.y;
        } else if (j > i) {
          const loose = Math.sqrt(1 - (1 - c.d / d) ** 1.02);
          denominator -= (1 - (loose * beta) / c.beta) * c.y;
        }
      });
      return denominator / beta;
    });
  }
  function effort(classes, inverseGamma, phi) {
    let sum = 0;
    for (let i = 0; i < classes.length; i++) {
      const delta = 1 / phi - inverseGamma[i];
      if (delta <= 0) return Infinity;
      sum += classes[i].specific / delta;
    }
    return sum;
  }
  function predict(parts, weights, model, iterations = 45) {
    const classes = sizeClasses(parts, weights, model.powders),
      inv = virtual(classes);
    let lo = 0,
      hi = Math.min(1, 1 / Math.max(...inv));
    for (let i = 0; i < iterations; i++) {
      const mid = (lo + hi) / 2;
      if (effort(classes, inv, mid) > model.k) hi = mid;
      else lo = mid;
    }
    return (lo + hi) / 2;
  }
  // Fast predictor for repeated calls with the same parts and model (optimisation, scans).
  // 1/γ_i = (1 − Σ_j C_ij y_j)/β_i with C depending only on sizes and β, so C is built once.
  // Classes of one powder with equal sizes need no merging (C = 0 between them); equal sizes from
  // powders with different β would be merged by sizeClasses, so those cases use predict instead.
  function compile(parts, model, iterations = 45) {
    const classes = [];
    parts.forEach((part, index) => {
      const powder = model.powders.get(part.key);
      if (!powder) return;
      for (const d of powder.sizes) classes.push({ d, beta: powder.beta, index, share: 1 / powder.sizes.length });
    });
    classes.sort((a, b) => b.d - a.d);
    for (let i = 1; i < classes.length; i++)
      if (classes[i].d === classes[i - 1].d && classes[i].beta !== classes[i - 1].beta) return null;
    const m = classes.length;
    const C = new Float64Array(m * m);
    for (let i = 0; i < m; i++) {
      const { d, beta } = classes[i];
      for (let j = 0; j < m; j++) {
        if (j === i) continue;
        const c = classes[j];
        C[i * m + j] = j < i
          ? 1 - beta + (1 - (1 - d / c.d) ** 1.5) * beta * (1 - 1 / c.beta)
          : 1 - (Math.sqrt(1 - (1 - c.d / d) ** 1.02) * beta) / c.beta;
      }
    }
    const y = new Float64Array(m), inv = new Float64Array(m), specific = new Float64Array(m);
    return (weights) => {
      for (let i = 0; i < m; i++) {
        const w = weights[classes[i].index];
        y[i] = w > 0 ? w * classes[i].share : 0;
        specific[i] = y[i] / classes[i].beta;
      }
      let worst = -Infinity;
      for (let i = 0; i < m; i++) {
        if (!(y[i] > 0)) continue;
        let sum = 0;
        const row = i * m;
        for (let j = 0; j < m; j++) if (y[j] > 0) sum += C[row + j] * y[j];
        inv[i] = (1 - sum) / classes[i].beta;
        if (inv[i] > worst) worst = inv[i];
      }
      let lo = 0, hi = Math.min(1, 1 / worst);
      for (let n = 0; n < iterations; n++) {
        const mid = (lo + hi) / 2;
        let effortSum = 0;
        for (let i = 0; i < m; i++) {
          if (!(y[i] > 0)) continue;
          const delta = 1 / mid - inv[i];
          if (delta <= 0) { effortSum = Infinity; break; }
          effortSum += specific[i] / delta;
        }
        if (effortSum > model.k) hi = mid;
        else lo = mid;
      }
      return (lo + hi) / 2;
    };
  }
  function pureBeta(sizes, phi, k, iterations = 35) {
    const part = { key: 'pure' },
      p = { sizes, beta: 1 };
    const powders = new Map([[part.key, p]]);
    const reference = sizeClasses([part], [1], powders);
    function required(beta) {
      const classes = reference.map((c) => ({ ...c, beta, specific: c.y / beta }));
      return effort(classes, virtual(classes), phi);
    }
    if (required(1) > k) return null;
    let lo = 0,
      hi = 1;
    for (let i = 0; i < iterations; i++) {
      const mid = (lo + hi) / 2;
      if (required(mid) > k) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }
  function calibrate(groups) {
    const pure = new Map(),
      binary = [];
    for (const group of groups) {
      const parts = group.recipe.components;
      if (parts.length === 1) {
        const p = parts[0],
          entry = pure.get(p.key) || { sizes: p.sizes, sum: 0, n: 0 };
        if (JSON.stringify(p.sizes) !== JSON.stringify(entry.sizes))
          return { message: '同一批次的单粉标定使用了不同粒度快照，请统一复测曲线后标定。' };
        for (const trial of group.trials) {
          entry.sum += trial.phi;
          entry.n++;
        }
        pure.set(p.key, entry);
      } else if (parts.length === 2) binary.push(group);
    }
    const eligible = binary.filter((g) => g.recipe.components.every((p) => pure.has(p.key)));
    if (!eligible.length)
      return { message: '待标定。同一工况需要两个组分各自的单粉装样和相应的二元混粉装样。' };
    const used = new Set(eligible.flatMap((g) => g.recipe.components.map((p) => p.key)));
    const pureMeans = new Map([...pure].map(([key, p]) => [key, p.sum / p.n]));
    const candidate = (k) => fitAt(k, used, pure, pureMeans, eligible);
    const grid = Array.from({ length: 41 }, (_, i) => candidate(Math.exp((i * Math.log(100)) / 40)));
    const valid = grid.filter(Boolean);
    if (valid.length < 3) return { message: '单粉数据超出当前 CPM 的可标定范围，请核对真密度和装样体积。' };
    let best = valid.reduce((a, b) => (a.loss < b.loss ? a : b));
    if (Math.max(...valid.map((r) => r.loss)) - best.loss < 1e-12)
      return { message: '二元数据不能区分压实指数 K，请补测不同粒径或配比。' };
    const index = grid.indexOf(best);
    let a = Math.exp((Math.max(0, index - 1) * Math.log(100)) / 40),
      b = Math.exp((Math.min(40, index + 1) * Math.log(100)) / 40);
    for (let i = 0; i < 24; i++) {
      const left = candidate(a + (b - a) / 3),
        right = candidate(b - (b - a) / 3);
      for (const r of [left, right]) if (r && r.loss < best.loss) best = r;
      if ((left?.loss ?? Infinity) < (right?.loss ?? Infinity)) b -= (b - a) / 3;
      else a += (b - a) / 3;
    }
    const interval = bootstrapK(groups, pure, eligible, used);
    const kRange = interval.range;
    const unidentifiable = interval.unidentifiable;
    // Single powders outside the binary fit can participate in held-out predictions.
    for (const [key, p] of pure)
      if (!best.powders.has(key)) {
        const beta = pureBeta(p.sizes, p.sum / p.n, best.k);
        if (beta !== null) best.powders.set(key, { beta, sizes: p.sizes });
      }
    const boundary = best.k < 1.001 || best.k > 99.9;
    return { ...best, boundary, binaries: eligible.length, kRange, unidentifiable,
      kRangeBasis: interval.basis, replicateSd: interval.replicateSd, readingSd: interval.readingSd,
      bootstrap: interval.samples };
  }
  // Loss of the binary predictions at compaction index k, with β back-calculated from single-powder φ.
  function fitAt(k, used, pure, pureMeans, eligible, precision = 35) {
    const powders = new Map();
    for (const key of used) {
      const beta = pureBeta(pure.get(key).sizes, pureMeans.get(key), k, precision);
      if (beta === null) return null;
      powders.set(key, { beta, sizes: pure.get(key).sizes });
    }
    const model = { k, powders };
    let loss = 0;
    for (const g of eligible) {
      let s = 0;
      for (const t of g.trials) s += (predict(g.recipe.components, t.weights, model, precision + 10) - t.phi) ** 2;
      loss += s / g.trials.length;
    }
    return { ...model, loss: loss / eligible.length };
  }
  // Parametric bootstrap of K. Each recipe mean is perturbed by replicate scatter (shrinking with 1/n)
  // plus reading uncertainty (systematic: shared by the replicates, so it does not shrink), then K is
  // re-selected on a coarse log grid with a parabolic refinement. Returns the 2.5–97.5 % range.
  function bootstrapK(groups, pure, eligible, used, samples = 100) {
    const replicate = pooledVariance(groups);
    const readings = groups.flatMap((g) => g.trials.map((t) => t.u).filter((u) => u > 0));
    const reading = readings.length ? readings.reduce((s, u) => s + u * u, 0) / readings.length : null;
    const assumed = replicate === null && reading === null;
    const rep = assumed ? 0.005 ** 2 : replicate ?? 0;
    const read = reading ?? 0;
    const sigma = (n) => Math.sqrt(rep / n + read);
    let seed = 0x9e3779b9;
    const uniform = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const normal = () => Math.sqrt(-2 * Math.log(uniform() || 1e-12)) * Math.cos(2 * Math.PI * uniform());
    const binaries = eligible.map((g) => {
      const mean = g.trials.reduce((s, t) => s + t.phi, 0) / g.trials.length;
      const weights = g.trials[0].weights.map((_, i) => g.trials.reduce((s, t) => s + t.weights[i], 0) / g.trials.length);
      return { recipe: g.recipe, mean, weights, n: g.trials.length };
    });
    const grid = Array.from({ length: 21 }, (_, i) => Math.exp((i * Math.log(100)) / 20));
    const ks = [];
    let failed = 0;
    for (let b = 0; b < samples; b++) {
      const means = new Map([...pure].map(([key, p]) => [key, p.sum / p.n + sigma(p.n) * normal()]));
      const trials = binaries.map((g) => ({ recipe: g.recipe, trials: [{ phi: g.mean + sigma(g.n) * normal(), weights: g.weights }] }));
      const losses = grid.map((k) => fitAt(k, used, pure, means, trials, 22)?.loss ?? Infinity);
      const i = losses.indexOf(Math.min(...losses));
      if (!Number.isFinite(losses[i])) { failed++; continue; }
      let k = grid[i];
      if (i > 0 && i < grid.length - 1 && Number.isFinite(losses[i - 1]) && Number.isFinite(losses[i + 1])) {
        const [l0, l1, l2] = [losses[i - 1], losses[i], losses[i + 1]];
        const step = Math.log(grid[1]);
        const curvature = l0 - 2 * l1 + l2;
        if (curvature > 0) k = Math.exp(Math.log(grid[i]) + (step * (l0 - l2)) / (2 * curvature));
      }
      ks.push(Math.min(100, Math.max(1, k)));
    }
    ks.sort((a, b) => a - b);
    const at = (p) => ks[Math.min(ks.length - 1, Math.max(0, Math.round(p * (ks.length - 1))))];
    const range = ks.length ? [at(0.025), at(0.975)] : [1, 100];
    return {
      range,
      unidentifiable: failed > samples / 2 || (range[0] <= 1.05 && range[1] >= 95),
      basis: assumed ? 'assumed' : 'bootstrap',
      replicateSd: Math.sqrt(rep),
      readingSd: Math.sqrt(read),
      samples: ks.length,
    };
  }
  // Pooled within-recipe variance of φ from all recipes with repeated runs.
  function pooledVariance(groups) {
    let ss = 0, df = 0;
    for (const g of groups) {
      if (g.trials.length < 2) continue;
      const mean = g.trials.reduce((s, t) => s + t.phi, 0) / g.trials.length;
      ss += g.trials.reduce((s, t) => s + (t.phi - mean) ** 2, 0);
      df += g.trials.length - 1;
    }
    return df ? ss / df : null;
  }
  // Maximise CPM packing over the (bounded) simplex by pairwise line searches.
  // precision: { golden, sweeps, iterations } trades accuracy for speed in large scans.
  function optimize(parts, model, { lower, upper, start, precision = {} } = {}) {
    const golden = precision.golden ?? 40, maxSweeps = precision.sweeps ?? 80, iterations = precision.iterations ?? 45;
    const tolerance = precision.tolerance ?? 1e-8;
    const n = parts.length;
    const lo = lower ?? Array(n).fill(0), hi = upper ?? Array(n).fill(1);
    if (lo.reduce((a, b) => a + b, 0) > 1 + 1e-9 || hi.reduce((a, b) => a + b, 0) < 1 - 1e-9)
      throw new Error('配比约束不可行。');
    let w = start && start.every((x, i) => x >= lo[i] - 1e-12 && x <= hi[i] + 1e-12) ? [...start] : null;
    if (!w) {
      const room = hi.map((u, i) => u - lo[i]), free = 1 - lo.reduce((a, b) => a + b, 0);
      const cap = room.reduce((a, b) => a + b, 0);
      w = lo.map((l, i) => (cap > 0 ? l + (free * room[i]) / cap : l));
    }
    const fast = compile(parts, model, iterations);
    const f = fast ?? ((x) => predict(parts, x, model, iterations));
    let phi = f(w);
    const shifted = (i, j, t) => w.map((x, k) => (k === i ? x + t : k === j ? x - t : x));
    for (let sweep = 0; sweep < maxSweeps; sweep++) {
      let gain = 0;
      for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
          const a0 = -Math.min(w[i] - lo[i], hi[j] - w[j]), b0 = Math.min(w[j] - lo[j], hi[i] - w[i]);
          if (b0 - a0 < 1e-9) continue;
          // Coarse scan to bracket, then golden-section refinement.
          let bestT = 0, bestV = phi;
          for (let k = 0; k <= 8; k++) {
            const t = a0 + ((b0 - a0) * k) / 8, v = f(shifted(i, j, t));
            if (v > bestV) { bestV = v; bestT = t; }
          }
          let a = Math.max(a0, bestT - (b0 - a0) / 8), b = Math.min(b0, bestT + (b0 - a0) / 8);
          const r = (Math.sqrt(5) - 1) / 2;
          let c = b - r * (b - a), d = a + r * (b - a), fc = f(shifted(i, j, c)), fd = f(shifted(i, j, d));
          for (let k = 0; k < golden; k++) {
            if (fc > fd) { b = d; d = c; fd = fc; c = b - r * (b - a); fc = f(shifted(i, j, c)); }
            else { a = c; c = d; fc = fd; d = a + r * (b - a); fd = f(shifted(i, j, d)); }
          }
          const mid = (a + b) / 2, fm = f(shifted(i, j, mid));
          if (fm > bestV) { bestV = fm; bestT = mid; }
          if (bestV > phi + 1e-12) {
            w = shifted(i, j, bestT).map((x, k) => Math.min(hi[k], Math.max(lo[k], x)));
            gain += bestV - phi;
            phi = f(w);
          }
        }
      if (gain < tolerance) break;
    }
    return { weights: w, phi };
  }
  function evaluate(book, groups) {
    const model = calibrate(groups);
    if (!model.powders) return model;
    const predictions = [],
      errors = [];
    for (const r of book.recipes) {
      if (!r.components.every((c) => model.powders.has(c.key))) continue;
      const group = groups.find((g) => g.recipe.id === r.id);
      const nominal = predict(
        r.components,
        r.components.map((c) => c.fraction),
        model
      );
      const actualWeightsPrediction = group
        ? group.trials.reduce((s, t) => s + predict(r.components, t.weights, model), 0) / group.n
        : null;
      const error = group && r.components.length >= 3 ? actualWeightsPrediction - group.mean : null;
      if (error !== null) errors.push(error);
      predictions.push({
        label: r.label,
        nominal,
        actualWeightsPrediction,
        measured: group?.mean ?? null,
        error,
        role: !group
          ? '待实测候选'
          : r.components.length === 1
            ? '单粉标定'
            : r.components.length === 2
              ? '二元标定'
              : '三元及以上留出',
      });
    }
    // Applicability notes: cohesive fines and recipes measured on another size snapshot.
    const warnings = [];
    const cohesive = [...model.powders].filter(([, p]) => Math.sqrt(p.sizes[5] * p.sizes[6]) < 10).map(([key]) =>
      book.recipes.flatMap((r) => r.components).find((c) => c.key === key)?.name || key);
    if (cohesive.length)
      warnings.push([...new Set(cohesive)].join('、') + ' 的 D50 小于 10 μm。细粉的范德华力使干法堆积偏松，CPM 的颗粒间作用仍按非黏性颗粒计算，预测偏差可能较大。');
    const drifted = book.recipes.flatMap((r) => r.components).filter((c) => {
      const p = model.powders.get(c.key);
      return p && JSON.stringify(p.sizes) !== JSON.stringify(c.sizes);
    }).map((c) => c.name);
    if (drifted.length)
      warnings.push([...new Set(drifted)].join('、') + ' 在部分配方中使用了与单粉标定不同的粒度快照，预测沿用单粉标定的粒度。');
    if (model.unidentifiable) warnings.push('在复测波动范围内，K 在整个搜索区间都能拟合二元数据，K 不可辨识。请补测粒径比更大或配比更分散的二元混粉。');
    return {
      ...model,
      warnings,
      predictions,
      validationN: errors.length,
      mae: errors.length ? errors.reduce((s, x) => s + Math.abs(x), 0) / errors.length : null,
    };
  }
  const api = { predict, compile, calibrate, evaluate, optimize, pooledVariance, pureBeta };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackCPM = api;
})();

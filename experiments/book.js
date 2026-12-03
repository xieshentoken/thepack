(() => {
  'use strict';
  const { quantile } = typeof module === 'object' ? require('../model.js') : globalThis.DFModel;
  const stats = typeof module === 'object' ? require('../science/stats.js') : globalThis.ThepackStats;
  const MODES = ['loose', 'tapped', 'wet'];
  const WET_METHODS = { oil: '吸油值终点', wet: '湿堆积体积', viscosity: '粘度拟合 φm' };
  const positive = (n) => Number.isFinite(n) && n > 0;
  const text = (s) => typeof s === 'string' && !!s.trim();
  const empty = () => ({ recipes: [], runs: [] });

  // Equal-volume strata preserve the whole distribution in the CPM approximation.
  function recipe(label, distributions, shares, origin = null) {
    if (
      !text(label) ||
      !distributions.length ||
      shares.length !== distributions.length ||
      !shares.every((n) => Number.isFinite(n) && n >= 0)
    )
      throw new Error('请填写配方名称和非负体积份数。');
    const sum = shares.reduce((a, b) => a + b, 0);
    if (!positive(sum)) throw new Error('至少一个组分需要正的体积份数。');
    const components = distributions.flatMap((d, i) =>
      shares[i] > 0
        ? [
            {
              key: d.sampleKey || d.name,
              name: d.name,
              fraction: shares[i] / sum,
              density: d.density,
              sizes: Array.from({ length: 12 }, (_, j) => quantile(d, (j + 0.5) / 12)),
              observations: d.observations?.map((o) => o.id) || [],
            },
          ]
        : []
    );
    const result = { id: crypto.randomUUID(), label: label.trim(), components, origin };
    checkRecipe(result);
    return result;
  }
  function checkRecipe(r) {
    if (
      !r ||
      !text(r.id) ||
      !text(r.label) ||
      !Array.isArray(r.components) ||
      !r.components.length ||
      r.components.some(
        (c) =>
          !c ||
          !text(c.name) ||
          !text(c.key) ||
          !positive(c.fraction) ||
          (c.density !== null && !positive(c.density)) ||
          !Array.isArray(c.sizes) ||
          !c.sizes.length ||
          c.sizes.some((d, i) => !positive(d) || (i && d < c.sizes[i - 1]))
      ) ||
      new Set(r.components.map((c) => c.key)).size !== r.components.length ||
      Math.abs(r.components.reduce((sum, c) => sum + c.fraction, 0) - 1) > 1e-8
    )
      throw new Error('实验配方或粒度特征无效。');
    if (
      r.origin &&
      (!positive(r.origin.q) ||
        !positive(r.origin.dmin) ||
        !(r.origin.dmax > r.origin.dmin && Number.isFinite(r.origin.dmax)))
    )
      throw new Error('实验配方的级配参数无效。');
    return r;
  }
  function addRecipe(book, r) {
    checkRecipe(r);
    const signature = (x) =>
      JSON.stringify([
        x.label,
        x.origin,
        x.components.map((c) => [c.key, c.fraction, c.sizes, c.density, c.observations]),
      ]);
    const found = book.recipes.find((x) => signature(x) === signature(r));
    if (found) return found;
    book.recipes.push(r);
    return r;
  }
  // Standard uncertainty of a reading from its resolution (uniform distribution over ± res/2).
  const fromResolution = (res) => (positive(res) ? res / (2 * Math.sqrt(3)) : 0);

  function measure(r, run) {
    if (
      !run ||
      !text(run.id) ||
      !text(run.preparation) ||
      !run.protocol ||
      !text(run.protocol.vessel) ||
      !text(run.protocol.fill) ||
      typeof run.protocol.condition !== 'string' ||
      typeof run.protocol.tap !== 'string' ||
      (run.tapped != null && !text(run.protocol.tap))
    )
      throw new Error('请填写独立装样编号、容器和装料方法。振实测量还须填写振实规程。');
    if (run.recipeId !== r.id || !Array.isArray(run.parts) || run.parts.length !== r.components.length)
      throw new Error('实验与配方组分不匹配。');
    const volumes = run.parts.map((p, i) => {
      if (!p || p.key !== r.components[i].key || !positive(p.mass) || !positive(p.density))
        throw new Error('各组分的实际称量和真密度须为正。');
      return p.mass / p.density;
    });
    const solid = volumes.reduce((a, b) => a + b, 0);
    const loose = run.loose ?? null,
      tapped = run.tapped ?? null,
      wet = run.wet ?? null;
    if (!positive(solid) || [loose, tapped, wet].every((v) => v === null))
      throw new Error('请录入松装、振实或湿态 / 最大填充的测量值。');
    for (const v of [loose, tapped])
      if (v !== null && (!positive(v) || v < solid))
        throw new Error('粉床体积须为正，且至少等于固体体积。请检查质量、真密度与单位。');
    const res = run.resolution ?? {};
    if ((res.volume != null && !positive(res.volume)) || (res.mass != null && !positive(res.mass)))
      throw new Error('读数分辨率须为正数，或留空。');
    const uMass = fromResolution(res.mass),
      uVolume = fromResolution(res.volume);
    const uSolid = Math.sqrt(run.parts.reduce((s, p) => s + (uMass / p.density) ** 2, 0));
    const bulk = (v) => {
      if (v === null) return { phi: null, u: null };
      const phi = solid / v;
      const u = uMass || uVolume ? phi * Math.hypot(uSolid / solid, uVolume / v) : null;
      return { phi, u };
    };
    let wetValue = { phi: null, u: null };
    if (wet !== null) {
      if (!wet || !Object.hasOwn(WET_METHODS, wet.method)) throw new Error('请选择湿态或最大填充的测量方法。');
      if (wet.method === 'oil') {
        if (!positive(wet.liquidMass) || !positive(wet.liquidDensity))
          throw new Error('吸油值需要终点时加入的液体质量（g）和液体密度（g/cm³）。');
        const liquid = wet.liquidMass / wet.liquidDensity;
        const total = solid + liquid;
        const uLiquid = uMass / wet.liquidDensity;
        const u = uMass ? Math.hypot((liquid / total ** 2) * uSolid, (solid / total ** 2) * uLiquid) : null;
        wetValue = { phi: solid / total, u };
      } else if (wet.method === 'wet') {
        if (!positive(wet.volume) || wet.volume < solid)
          throw new Error('湿堆积需要压实后混合物的体积（cm³），且不小于固体体积。');
        wetValue = bulk(wet.volume);
      } else {
        if (!(positive(wet.phi) && wet.phi < 1)) throw new Error('粘度拟合的 φm 须在 0 与 1 之间（填小数）。');
        wetValue = { phi: wet.phi, u: null };
      }
    }
    const l = bulk(loose),
      t = bulk(tapped);
    return {
      solid,
      weights: volumes.map((v) => v / solid),
      loose: l.phi,
      tapped: t.phi,
      wet: wetValue.phi,
      uncertainty: { loose: l.u, tapped: t.u, wet: wetValue.u },
    };
  }
  // Labels typed by hand differ in spacing, width and case; compare them in one normal form.
  const normalize = (value) => String(value ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  function protocolKey(protocol, mode, method = '') {
    return JSON.stringify([
      normalize(protocol.vessel),
      normalize(protocol.fill),
      normalize(protocol.condition),
      mode === 'tapped' ? normalize(protocol.tap) : mode === 'wet' ? method || '' : '',
    ]);
  }
  function protocolLabel(protocol, mode, method = '') {
    return [protocol.vessel, protocol.fill, protocol.condition,
      mode === 'tapped' ? protocol.tap : mode === 'wet' ? WET_METHODS[method] : '']
      .map((v) => String(v ?? '').trim()).filter(Boolean).join(' · ');
  }
  function saveRun(book, run) {
    const r = book.recipes.find((r) => r.id === run.recipeId);
    if (!r) throw new Error('请先选择实验配方。');
    measure(r, run);
    if (
      book.runs.some(
        (t) =>
          t.id !== run.id && t.recipeId === run.recipeId && t.preparation.trim() === run.preparation.trim()
      )
    )
      throw new Error('该配方已有这个装样编号，请编辑原记录或填写新的独立编号。');
    const i = book.runs.findIndex((t) => t.id === run.id);
    if (i < 0) book.runs.push(run);
    else book.runs[i] = run;
  }
  function restore(value) {
    if (value === undefined) return empty();
    if (!value || !Array.isArray(value.recipes) || !Array.isArray(value.runs))
      throw new Error('实验记录格式无效。');
    const book = empty(),
      ids = new Set();
    for (const r of value.recipes) {
      checkRecipe(r);
      if (ids.has(r.id)) throw new Error('实验配方编号重复。');
      ids.add(r.id);
      book.recipes.push(r);
    }
    const rows = new Set();
    for (const run of value.runs) {
      if (rows.has(run?.id)) throw new Error('装样记录编号重复。');
      saveRun(book, run);
      rows.add(run.id);
    }
    return book;
  }
  function series(book, mode, protocol) {
    const groups = new Map();
    for (const run of book.runs) {
      if ((run[mode] ?? null) === null || protocolKey(run.protocol, mode, run.wet?.method) !== protocol) continue;
      const r = book.recipes.find((x) => x.id === run.recipeId);
      const m = measure(r, run);
      if (!groups.has(r.id)) groups.set(r.id, { recipe: r, trials: [] });
      groups.get(r.id).trials.push({ id: run.id, phi: m[mode], u: m.uncertainty[mode], weights: m.weights });
    }
    return [...groups.values()]
      .map((group) => {
        const { trials } = group,
          n = trials.length;
        const mean = trials.reduce((s, t) => s + t.phi, 0) / n;
        const sd = n > 1 ? Math.sqrt(trials.reduce((s, t) => s + (t.phi - mean) ** 2, 0) / (n - 1)) : null;
        return { ...group, n, mean, sd, ci: sd === null ? null : stats.meanInterval(sd, n) };
      })
      .sort((a, b) => b.mean - a.mean);
  }
  // Recipes with at least three runs, compared with the highest mean by Welch's t test.
  // p ≥ 0.05 means no difference was detected at this sample size — not that the recipes are equal.
  function compare(groups) {
    const candidates = groups.filter((g) => g.n >= 3);
    const recipes = new Set(
      candidates.map((g) =>
        JSON.stringify(
          g.recipe.components
            .map((p) => [p.key, Number(p.fraction.toPrecision(10))])
            .sort((a, b) => a[0].localeCompare(b[0]))
        )
      )
    );
    if (recipes.size < 2) return [];
    const best = candidates[0];
    return candidates.map((g) => ({ group: g, best: g === best, test: g === best ? null : stats.welch(g, best) }));
  }
  function comparable(groups) {
    return compare(groups).filter((c) => c.best || c.test.p >= 0.05).map((c) => c.group);
  }
  // Randomised run order: replicates of each recipe interleaved to spread drift (humidity, operator).
  function runOrder(recipes, replicates, seed) {
    const slots = recipes.flatMap((r) => Array.from({ length: replicates }, (_, i) => ({ recipe: r, replicate: i + 1 })));
    return stats.shuffle(slots, seed);
  }
  const api = { empty, recipe, addRecipe, measure, saveRun, restore, series, compare, comparable, runOrder,
    protocolKey, protocolLabel, normalize, MODES, WET_METHODS };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackBook = api;
})();

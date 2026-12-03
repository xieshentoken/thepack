(() => {
  'use strict';
  const model = typeof module === 'object' ? require('../model.js') : globalThis.DFModel;
  const { quantile } = model;
  const MAX_Q = 25;

  // Accept "0.25, 0.375, 0.5" or a range "0.20:0.025:0.50" (start:step:end).
  function parseModuli(text) {
    const value = String(text).trim();
    const range = /^([^:]+):([^:]+):([^:]+)$/.exec(value);
    if (range) {
      const [start, step, end] = range.slice(1).map(Number);
      if (![start, step, end].every(Number.isFinite) || !(step > 0) || !(end >= start)) {
        throw new Error('q 范围写作 起点:步长:终点，例如 0.20:0.025:0.50。');
      }
      const count = Math.floor((end - start) / step + 1e-9) + 1;
      if (count > MAX_Q) throw new Error('q 范围最多 ' + MAX_Q + ' 个取值，请增大步长。');
      return Array.from({ length: count }, (_, i) => Number((start + i * step).toPrecision(12)));
    }
    return value.split(/[\s,，、;；]+/).filter(Boolean).map(Number);
  }

  function prepare(distributions, settings, qs, custom = null) {
    if (!qs.length || qs.length > MAX_Q || qs.some((q) => !(q > 0 && Number.isFinite(q))))
      throw new Error('请填写 1 至 ' + MAX_Q + ' 个正数 q。');
    if (custom && !(custom[0] > 0 && custom[1] > custom[0] && custom.every(Number.isFinite)))
      throw new Error('自定范围需要两个递增的正粒径。');
    const { dmin, dmax } = settings;
    const bounds = settings.bounds ?? null;
    const d0 = Math.min(...distributions.map((d) => d.min));
    const d100 = Math.max(...distributions.map((d) => d.max));
    const d1 = Math.min(...distributions.map((d) => quantile(d, model.ROBUST_TAIL)));
    const d99 = Math.max(...distributions.map((d) => quantile(d, 1 - model.ROBUST_TAIL)));
    // Each single-end scenario swaps the current end for the other convention (D0 ↔ D1, D99 ↔ D100).
    const fineAlt = dmin === d1 ? ['细端改为 D0', d0] : ['细端改为 D1', d1];
    const coarseAlt = dmax === d99 ? ['粗端改为 D100', d100] : ['粗端改为 D99', d99];
    const bounds_ = [
      ['当前边界', dmin, dmax],
      ['D1 至 D99', d1, d99],
      ['全范围 D0–D100', d0, d100],
      [fineAlt[0], fineAlt[1], dmax],
      [coarseAlt[0], dmin, coarseAlt[1]],
    ];
    if (custom) bounds_.push(['自定边界', ...custom]);
    const seen = new Set();
    const choices = [];
    const skipped = [];
    for (const [label, lo, hi] of bounds_) {
      if (!(hi > lo)) {
        skipped.push(label);
        continue;
      }
      const key = lo + ':' + hi;
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push({ label, dmin: lo, dmax: hi });
    }
    const moduli = [...new Set([settings.q, ...qs])];
    const cache = new Map();
    function rowsFor({ label, dmin: lo, dmax: hi }) {
      return moduli.map((q) => {
        const key = JSON.stringify([q, lo, hi]);
        if (!cache.has(key)) {
          const result = model.analyze(distributions, { q, dmin: lo, dmax: hi, bounds });
          cache.set(key, {
            q,
            dmin: lo,
            dmax: hi,
            rmse: result.rmse,
            weights: result.recipe.map((p) => p.volume),
          });
        }
        return { ...cache.get(key), label, current: label === '当前边界' && q === settings.q };
      });
    }
    function all() {
      const rows = choices.flatMap(rowsFor);
      const ranges = distributions.map((d, i) => ({
        name: d.name,
        low: Math.min(...rows.map((r) => r.weights[i])),
        high: Math.max(...rows.map((r) => r.weights[i])),
      }));
      return { rows, ranges, skipped };
    }
    return { choices, skipped, rowsFor, all };
  }
  function scan(distributions, settings, qs, custom) {
    return prepare(distributions, settings, qs, custom).all();
  }
  const api = { prepare, scan, parseModuli, MAX_Q };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackSensitivity = api;
})();

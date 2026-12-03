(() => {
  'use strict';

  const { cumulativeAt } = globalThis.DFModel;

  function intervalText(band, format) {
    if (band.dLo === null) return '< ' + format(band.dHi);
    if (band.dHi === null) return '> ' + format(band.dLo);
    return (band.index === 1 ? '[' : '(') + format(band.dLo) + ', ' + format(band.dHi) + ']';
  }

  function adapt(result, distributions) {
    const { dmin: dMin, dmax: dMax, q, recipe: powders } = result;
    const lower = Math.log(dMin);
    const upper = Math.log(dMax);
    const logs = new Map();
    for (const { knots } of distributions) {
      for (const { x } of knots) logs.set(Math.exp(x), x);
    }
    result.bands.slice(0, -1).forEach(({ upper: diameter }, index) => {
      logs.set(diameter, index === 6 ? upper : lower + (upper - lower) * (index / 6));
    });
    const logOf = diameter => logs.get(diameter) ?? Math.log(diameter);
    const sample = (diameter, left) => distributions.map(({ knots }) => cumulativeAt(knots, logOf(diameter), left));

    const curve = { diameters: [], target: [], blend: [], components: powders.map(() => []) };
    function append(diameter, target, blend, components) {
      curve.diameters.push(diameter);
      curve.target.push(target);
      curve.blend.push(blend);
      components.forEach((value, index) => curve.components[index].push(value));
    }
    let before;
    for (const point of result.curve) {
      if (point.side === 'left') {
        before = point;
        continue;
      }
      const left = sample(point.size, true);
      const right = sample(point.size, false);
      if (before || left.some((value, index) => value !== right[index])) {
        append(point.size, point.target, before?.blend ?? point.blend, left);
      }
      append(point.size, point.target, point.blend, right);
      before = undefined;
    }

    const bands = result.bands.map(({ lower: dLo, upper: dHi, actual, target }, index) => {
      const start = dLo === null ? powders.map(() => 0) : sample(dLo, index === 1);
      const end = dHi === null ? powders.map(() => 1) : sample(dHi, index === 0);
      const components = end.map((value, i) => Math.max(0, value - start[i]) * powders[i].volume);
      return { index, dLo, dHi, blendVol: actual, targetVol: target, delta: target - actual, components };
    });
    return { q, dMin, dMax, powders, curve, bands, rmse: result.rmse,
      sourceSizes: [...new Set(distributions.flatMap(d => d.knots.map(k => k.x === lower ? dMin : k.x === upper ? dMax : Math.exp(k.x))))].sort((a,b) => a-b),
      domainMin: Math.min(dMin, curve.diameters[0]),
      domainMax: Math.max(dMax, curve.diameters.at(-1)),
    };
  }

  /** Interpolate in log diameter between explicit left and right CDF values. */
  function at(diameters, values, diameter, left = false) {
    let lo = 0;
    let hi = diameters.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (diameters[mid] < diameter || (!left && diameters[mid] === diameter)) lo = mid + 1;
      else hi = mid;
    }
    if (left && diameters[lo] === diameter) return values[lo];
    if (!lo) return 0;
    if (lo === diameters.length || diameters[lo - 1] === diameter) return values[lo - 1];
    const t = (Math.log(diameter) - Math.log(diameters[lo - 1])) /
      (Math.log(diameters[lo]) - Math.log(diameters[lo - 1]));
    return values[lo - 1] + t * (values[lo] - values[lo - 1]);
  }

  globalThis.ThepackResultsData = { adapt, at, intervalText };
})();

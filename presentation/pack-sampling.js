(() => {
  'use strict';

  // This factory is also embedded in the offline rendering worker.
  function numberSampling(at, sphereVolume) {
    function sampler(job, lo, hi, includeLo) {
      const { diameters, cumulative, components, weights } = job;
      const cells = [];
      let total = 0;
      function add(a, b, jump) {
        // Intervals exclude both endpoints; discrete jumps use the two limits at the same diameter.
        const delta = (curve) => at(diameters, curve, b, !jump) - at(diameters, curve, a, jump);
        const volume = delta(cumulative);
        if (!(volume > 0)) return;
        const width = Math.log(b / a);
        const fall = -Math.expm1(-3 * width);
        const number = (volume / sphereVolume(a)) * (jump ? 1 : fall / (3 * width));
        if (!(number > 0 && Number.isFinite(number))) return;
        total += number;
        const shares = components?.map((curve, i) => Math.max(0, delta(curve)) * weights[i]);
        cells.push({ a, b, fall, end: total, shares });
      }
      const edges = new Set([lo, hi]);
      for (const d of diameters) if (d > lo && d < hi) edges.add(d);
      const cuts = [...edges].sort((a, b) => a - b);
      if (includeLo) add(lo, lo, true);
      for (let i = 1; i < cuts.length; i++) {
        add(cuts[i - 1], cuts[i], false);
        add(cuts[i], cuts[i], true);
      }
      function draw(random) {
        const point = random() * total;
        let low = 0,
          high = cells.length - 1;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (point < cells[mid].end) high = mid;
          else low = mid + 1;
        }
        const cell = cells[low];
        const diameter = Math.min(cell.b, cell.a * Math.exp(-Math.log1p(-random() * cell.fall) / 3));
        let powder = -1;
        if (cell.shares) {
          let pick = random() * cell.shares.reduce((sum, n) => sum + n, 0);
          for (let i = 0; i < cell.shares.length; i++) {
            if (cell.shares[i] > 0) powder = i;
            pick -= cell.shares[i];
            if (pick < 0) break;
          }
        }
        return { diameter, powder };
      }
      return { total, draw };
    }

    function audit(job, cutoff, planned, placed) {
      const { diameters, cumulative, dMax } = job;
      const edges = [
        ...new Set([cutoff, ...(job.sourceSizes || diameters).filter((d) => d > cutoff && d < dMax), dMax]),
      ].sort((a, b) => a - b);
      const bottom = at(diameters, cumulative, cutoff, true);
      const span = at(diameters, cumulative, dMax) - bottom;
      const rows = edges.map((hi, i) => ({
        lo: edges[Math.max(0, i - 1)],
        hi,
        expected:
          span > 0
            ? (at(diameters, cumulative, hi) - (i ? at(diameters, cumulative, edges[i - 1]) : bottom)) / span
            : 0,
        planned: 0,
        placed: 0,
      }));
      function tally(items, key) {
        const total = items.reduce((sum, item) => sum + item.vol, 0);
        for (const item of items) {
          let lo = 0,
            hi = edges.length - 1;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (edges[mid] < 2 * item.r) lo = mid + 1;
            else hi = mid;
          }
          rows[lo][key] += item.vol / total;
        }
      }
      tally(planned, 'planned');
      tally(placed, 'placed');
      return rows.filter((r) => r.expected || r.planned || r.placed);
    }
    return { sampler, audit };
  }
  if (typeof module === 'object' && module.exports) module.exports = numberSampling;
  else globalThis.ThepackNumberSampling = numberSampling;
})();

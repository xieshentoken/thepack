/* Schematic sphere placement. Not part of the Dinger–Funk fit.
   Large spheres first, then smaller ones. No measured packing density.
*/
(function (root) {
  'use strict';

  const { at } = root.ThepackResultsData;
  const sampling = typeof module === 'object' ? require('./pack-sampling.js') : root.ThepackNumberSampling;
  installPackingCore(root, at, sampling);
  root.ThepackPack.workerSource = '(' + installPackingCore.toString() + ')(self, ' + at.toString() + ', ' + sampling.toString() + ');';

  function installPackingCore(root, cumAt, numberSampling) {
    "use strict";

    var FILL_ROOM = 0.32;

    function sphereVolume(d) {
      return Math.PI / 6 * d * d * d;
    }

    function mulberry32(seed) {
      var a = seed >>> 0;
      return function () {
        a |= 0;
        a = a + 0x6D2B79F5 | 0;
        var t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
      };
    }

    const { sampler, audit } = numberSampling(cumAt, sphereVolume);

    function suggestCutoff(job, L) {
      const { diameters, cumulative, dMin, dMax } = job;
      const budget = Math.max(1, Math.round(job.budget || 6500));
      const volume = FILL_ROOM * L ** 3;
      const upperCDF = cumAt(diameters, cumulative, dMax);
      function count(cut) {
        const share = upperCDF - cumAt(diameters, cumulative, cut, true);
        return share > 0 ? sampler({ diameters, cumulative }, cut, dMax, true).total * volume / share : 0;
      }
      if (count(dMin) <= budget) return dMin;
      // Stop at the occupied support. A point mass must survive even when the count budget binds.
      const support = [...new Set([dMin, ...diameters.filter(d => d > dMin && d < dMax), dMax])].sort((a,b) => a-b);
      const top = support.find(d => cumAt(diameters, cumulative, d) >= upperCDF);
      if (top === dMin || count(top) > budget) return top;
      const lastNonemptyCut = cumAt(diameters,cumulative,top,true) < upperCDF
        ? top : support[support.indexOf(top) - 1];
      let lo = dMin, hi = top;
      for (let i = 0; i < 20; i++) {
        const mid = Math.exp((Math.log(lo) + Math.log(hi)) / 2);
        if (count(mid) <= budget) hi = mid;
        else lo = mid;
      }
      return cumAt(diameters,cumulative,hi,true) < upperCDF ? hi : lastNonemptyCut;
    }

    function prepare(job) {
      var dMin = job.dMin;
      var dMax = job.dMax;
      var budget = Math.max(1, Math.round(job.budget || 6500));
      var boxFactor = job.boxFactor > 0 ? job.boxFactor : 5;
      var L = boxFactor * dMax;
      var diams = job.diameters;
      var values = job.cumulative;
      var cutoffAuto = !(job.cutoff > 0);
      var cutoff = cutoffAuto ? suggestCutoff(job, L) : job.cutoff;
      if (cutoff < dMin) cutoff = dMin;
      if (cutoff > dMax) cutoff = dMax;
      var cFine = cumAt(diams, values, dMin, true);
      var cCut = cumAt(diams, values, cutoff, true);
      var cTop = cumAt(diams, values, dMax);
      var span = Math.max(1e-12, cTop - cFine);
      var undrawn = Math.max(0, cCut - cFine) / span;
      var drawable = Math.max(0, cTop - cCut) / span;
      var vGoal = FILL_ROOM * L * L * L;
      var rand = mulberry32(job.seed >>> 0 || 1);
      var planned = [];
      var residualAbs = 0;
      var droppedAbs = 0;
      var b;
      for (b = job.bands.length - 1; b >= 0; b--) {
        var band = job.bands[b];
        var lo = Math.max(band.dLo, cutoff);
        var hi = Math.min(band.dHi, dMax);
        if (hi < lo) continue;
        var includeLo = band.dLo === dMin || cutoff > band.dLo;
        var vLo = cumAt(diams, values, lo, includeLo);
        var vHi = cumAt(diams, values, hi);
        var fUnit = Math.max(0, vHi - vLo) / span;
        if (!(fUnit > 0) || !(drawable > 0)) continue;
        var quota = (fUnit / drawable) * vGoal;
        if (planned.length >= budget) {
          droppedAbs += quota;
          continue;
        }
        const sizes = sampler(job, lo, hi, includeLo);
        if (!sizes.total) { residualAbs += quota; continue; }
        var guard = 0;
        while (quota > 0 && planned.length < budget && guard < budget + 8) {
          guard++;
          const { diameter: d, powder } = sizes.draw(rand);
          var vol = sphereVolume(d);
          if (vol > quota) {
            residualAbs += quota;
            quota = 0;
            break;
          } else {
            quota -= vol;
          }
          planned.push({ r: d / 2, band: band.index, powder: powder, vol: vol });
        }
        if (quota > 0) {
          if (planned.length >= budget) droppedAbs += quota;
          else residualAbs += quota;
        }
      }
      planned.sort(function (a, b2) { return b2.r - a.r; });

      var rMax = 0;
      var i;
      for (i = 0; i < planned.length; i++) if (planned[i].r > rMax) rMax = planned[i].r;
      if (!(rMax > 0)) rMax = dMax / 2;
      var n = Math.max(1, Math.ceil(L / rMax));
      var cell = L / n;
      var hash = new Map();

      return {
        done: planned.length === 0,
        cursor: 0,
        order: planned,
        job: job,
        placed: [],
        placedAbs: 0,
        unplacedAbs: 0,
        droppedAbs: droppedAbs,
        residualAbs: residualAbs,
        vGoal: vGoal,
        drawable: drawable,
        undrawn: undrawn,
        span: span,
        L: L,
        cell: cell,
        n: n,
        hash: hash,
        rMax: rMax,
        boundary: job.boundary === "rigid" ? "rigid" : "periodic",
        minSep: job.minSep > 0 ? job.minSep : 0,
        maxAttempts: job.maxAttempts > 0 ? Math.round(job.maxAttempts) : 40,
        rand: rand,
        cutoff: cutoff,
        cutoffAuto: cutoffAuto,
        budget: budget,
        boxFactor: boxFactor,
        dMin: dMin,
        dMax: dMax,
        seed: job.seed >>> 0 || 1,
        placedCount: 0
      };
    }

    function mod(i, n) {
      return ((i % n) + n) % n;
    }

    function dist2(ax, ay, az, bx, by, bz, L, periodic) {
      var dx = ax - bx;
      var dy = ay - by;
      var dz = az - bz;
      if (periodic) {
        dx -= L * Math.round(dx / L);
        dy -= L * Math.round(dy / L);
        dz -= L * Math.round(dz / L);
      }
      return dx * dx + dy * dy + dz * dz;
    }

    function overlaps(state, x, y, z, r) {
      var periodic = state.boundary === "periodic";
      var rad = Math.ceil((r + state.rMax) * (1 + state.minSep) / state.cell) + 1;
      var ix = Math.floor(x / state.cell);
      var iy = Math.floor(y / state.cell);
      var iz = Math.floor(z / state.cell);
      var dx, dy, dz, cx, cy, cz, list, p, o, lim;
      for (dx = -rad; dx <= rad; dx++) {
        for (dy = -rad; dy <= rad; dy++) {
          for (dz = -rad; dz <= rad; dz++) {
            cx = ix + dx;
            cy = iy + dy;
            cz = iz + dz;
            if (periodic) {
              cx = mod(cx, state.n);
              cy = mod(cy, state.n);
              cz = mod(cz, state.n);
            } else if (cx < 0 || cy < 0 || cz < 0 || cx >= state.n || cy >= state.n || cz >= state.n) {
              continue;
            }
            list = state.hash.get(cx + state.n * (cy + state.n * cz));
            if (!list) continue;
            for (p = 0; p < list.length; p++) {
              o = state.placed[list[p]];
              lim = (r + o.r) * (1 + state.minSep);
              if (dist2(x, y, z, o.x, o.y, o.z, state.L, periodic) < lim * lim * (1 - 1e-8)) return true;
            }
          }
        }
      }
      return false;
    }

    function samplePos(state, r) {
      var L = state.L;
      if (state.boundary === "rigid") {
        var lo = r;
        var hi = L - r;
        var span = hi - lo;
        return {
          x: lo + state.rand() * span,
          y: lo + state.rand() * span,
          z: lo + state.rand() * span
        };
      }
      return { x: state.rand() * L, y: state.rand() * L, z: state.rand() * L };
    }

    function accept(state, item, pos) {
      var index = state.placed.length;
      state.placed.push({
        x: pos.x,
        y: pos.y,
        z: pos.z,
        r: item.r,
        band: item.band,
        powder: item.powder,
        vol: item.vol
      });
      state.placedAbs += item.vol;
      var cx = mod(Math.floor(pos.x / state.cell), state.n);
      var cy = mod(Math.floor(pos.y / state.cell), state.n);
      var cz = mod(Math.floor(pos.z / state.cell), state.n);
      var key = cx + state.n * (cy + state.n * cz);
      var list = state.hash.get(key);
      if (!list) {
        list = [];
        state.hash.set(key, list);
      }
      list.push(index);
      state.placedCount = state.placed.length;
    }

    function step(state, count) {
      var stepped = 0;
      while (stepped < count && state.cursor < state.order.length) {
        var item = state.order[state.cursor];
        state.cursor++;
        stepped++;
        if (state.boundary === "rigid" && item.r * 2 >= state.L) {
          state.unplacedAbs += item.vol;
          continue;
        }
        var placed = false;
        var a;
        for (a = 0; a < state.maxAttempts; a++) {
          var pos = samplePos(state, item.r);
          if (!overlaps(state, pos.x, pos.y, pos.z, item.r)) {
            accept(state, item, pos);
            placed = true;
            break;
          }
        }
        if (!placed) state.unplacedAbs += item.vol;
      }
      state.done = state.cursor >= state.order.length;
      return state;
    }

    function unitOf(abs, state) {
      if (!(state.vGoal > 0)) return 0;
      return abs / state.vGoal * state.drawable;
    }

    function finish(state) {
      var count = state.placed.length;
      var buffer = new ArrayBuffer(count * 6 * 4);
      var view = new Float32Array(buffer);
      var i;
      for (i = 0; i < count; i++) {
        var p = state.placed[i];
        var o = i * 6;
        view[o] = p.x;
        view[o + 1] = p.y;
        view[o + 2] = p.z;
        view[o + 3] = p.r;
        view[o + 4] = p.band;
        view[o + 5] = p.powder;
      }
      var notes = [];
      if (state.boundary === "rigid") {
        notes.push("刚性容器要求球心落在壁内。壁面会使靠近边界的堆积偏松，占积率含壁面效应。");
      } else {
        notes.push("周期边界：球心坐标折回立方体。靠近边界的球不会在对面再画一次。");
      }
      if (state.cutoffAuto) notes.push("截止粒径按实例预算自动选取，使代表体里可绘制的粒径尽量细。");
      var L3 = state.L * state.L * state.L;
      return {
        buffer: buffer,
        count: count,
        meta: {
          boundary: state.boundary,
          boxSize: state.L,
          boxFactor: state.boxFactor,
          cutoff: state.cutoff,
          cutoffAuto: state.cutoffAuto,
          budget: state.budget,
          minSep: state.minSep,
          undrawnFineFraction: state.undrawn,
          droppedByBudgetFraction: unitOf(state.droppedAbs, state),
          unplacedFraction: unitOf(state.unplacedAbs, state),
          sampleResidualFraction: unitOf(state.residualAbs, state),
          placedSolidFraction: unitOf(state.placedAbs, state),
          occupancy: L3 > 0 ? state.placedAbs / L3 : 0,
          particleCount: count,
          seed: state.seed,
          dMin: state.dMin,
          dMax: state.dMax,
          fillRoom: FILL_ROOM,
          binAudit: audit(state.job, state.cutoff, state.order, state.placed),
          notes: notes
        }
      };
    }

    function generateSync(job) {
      var state = prepare(job);
      while (!state.done) step(state, 500);
      return finish(state);
    }

    root.ThepackPack = {
      FILL_ROOM: FILL_ROOM,
      sphereVolume: sphereVolume,
      prepare: prepare,
      step: step,
      finish: finish,
      generateSync: generateSync,
      suggestCutoff: suggestCutoff
    };
  }
})(typeof globalThis !== "undefined" ? globalThis : this);

(() => {
  'use strict';

  const model = typeof module === 'object' ? require('../model.js') : globalThis.DFModel;
  const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
  const percent = value => Number.isFinite(value) && value >= 0 && value <= 100;
  const explicitStart = bin => Number.isFinite(bin.lowerUm) && bin.lowerUm > 0;

  function snapshot(value) {
    if (!value || !id(value.materialId) || !id(value.sampleId) || !id(value.measurementId) ||
      typeof value.name !== 'string' || !value.name.trim() || !Array.isArray(value.bins)) {
      throw new Error('Registry 粒度记录的标识或数据不完整。');
    }
    const { materialId, sampleId, measurementId, name, bins } = value;
    const clean = { materialId, sampleId, measurementId, name, bins };
    if (typeof value.batchName === 'string') clean.batchName = value.batchName;
    if (value.metadata) {
      const science = typeof module === 'object' ? require('../science/observations.js') : globalThis.ThepackObservations;
      clean.metadata = Object.fromEntries(Object.entries(value.metadata).filter(([k,v]) => Object.hasOwn(science.labels,k) && typeof v === 'string'));
    }
    return clean;
  }

  function inspect(value) {
    const { name, bins } = snapshot(value);
    if (!bins.length) throw new Error('这条测量没有完整的粒度曲线。');
    let lastSize = 0;
    for (const bin of bins) {
      if (!bin || !Number.isFinite(bin.sizeUm) || bin.sizeUm <= lastSize ||
        (bin.lowerUm !== undefined && (!Number.isFinite(bin.lowerUm) || bin.lowerUm < 0 ||
          bin.lowerUm >= bin.sizeUm || (lastSize && bin.lowerUm !== lastSize))) ||
        (bin.intervalPct !== undefined && !percent(bin.intervalPct)) ||
        (bin.cumulativePct !== undefined && !percent(bin.cumulativePct))) {
        throw new Error('粒度档位或百分比无效，请检查 Registry 的原始测量。');
      }
      lastSize = bin.sizeUm;
    }

    const first = bins[0];
    const knownStart = explicitStart(first);
    const points = knownStart ? [{ size: first.lowerUm, value: 0 }] : [];
    if (bins.every(bin => bin.cumulativePct !== undefined)) {
      if (!knownStart && first.cumulativePct !== 0) throw new Error('累计曲线缺少可确认的 0% 细端。');
      let previous = 0;
      for (const { sizeUm, cumulativePct, intervalPct, lowerUm } of bins) {
        if (lowerUm !== undefined && intervalPct !== undefined &&
          Math.abs(cumulativePct - previous - intervalPct) > 0.020000001) {
          throw new Error('区间体积与累计体积不一致，请检查 Registry 的原始测量。');
        }
        points.push({ size: sizeUm, value: cumulativePct });
        previous = cumulativePct;
      }
      if (points.length < 2) throw new Error('至少需要两个有效粒度边界。');
      return model.makeDistribution(name, points, 'cumulative');
    }

    if (!bins.every(bin => bin.intervalPct !== undefined && bin.lowerUm !== undefined) ||
      (!knownStart && first.intervalPct !== 0)) {
      throw new Error('体积分档需要完整的区间边界和可确认的细端。');
    }
    let sum = 0;
    for (const { sizeUm, intervalPct, cumulativePct } of bins) {
      sum += intervalPct;
      if (cumulativePct !== undefined && Math.abs(cumulativePct - sum) > 0.050000001) {
        throw new Error('区间体积与累计体积不一致，请检查 Registry 的原始测量。');
      }
      points.push({ size: sizeUm, value: intervalPct });
    }
    if (points.length < 2 || Math.abs(sum - 100) > 0.050000001) {
      throw new Error('完整体积分档的合计须为 100%。');
    }
    return model.makeDistribution(name, points, 'bins');
  }

  function fromMeasurement(payload, selection) {
    const { measurement, material, sample } = payload ?? {};
    if (!measurement || measurement.id !== selection.measurementId || measurement.sample !== selection.sampleId ||
      sample?.id !== selection.sampleId || sample.material !== selection.materialId ||
      (measurement.material !== undefined && measurement.material !== selection.materialId)) {
      throw new Error('Registry 测量与所选材料或批次不一致，请重新选样。');
    }
    if (measurement.technique !== 'particle-size' || measurement.data?.kind !== 'particle-size') {
      throw new Error('该测量没有可读取的粒度数据。');
    }
    if (measurement.data.basis !== 'volume') throw new Error('需要体积分布，请选择以体积为基准的测量。');
    if (!Array.isArray(measurement.data.bins) || !measurement.data.bins.length) {
      throw new Error('该测量只有粒径摘要，缺少完整粒度曲线。');
    }
    const label = material?.name?.zh || material?.name?.en || selection.materialName || selection.materialId;
    const entry = snapshot({ ...selection, name: [label, sample.lot || sample.id, measurement.id].join(' · '),
      batchName: [label,sample.lot || sample.id].join(' · '), metadata: measurement.data.conditions, bins: measurement.data.bins });
    inspect(entry);
    return entry;
  }

  const api = { inspect, snapshot, fromMeasurement };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackRegistryCurve = api;
})();

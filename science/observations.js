(() => {
  'use strict';
  const model = typeof module === 'object' ? require('../model.js') : globalThis.DFModel;
  const labels = {
    instrument: '仪器',
    method: '测试方式',
    medium: '介质名称',
    ultrasound: '超声分散',
    dispersant: '分散剂',
    circulation: '循环速度',
    optical: '光学模式',
    refractive: '物质折射率',
  };
  const noteFields = {
    batch: '本地批次组',
    ...labels,
    shape: '显微形貌',
    thickness: '厚度（μm）',
    aspect: '长厚比',
    evidence: '显微图像或记录编号',
    agglomeration: '实际混料条件与团聚观察',
  };

  function readFields(values) {
    const result = {};
    for (const value of values) {
      const text = String(value).normalize('NFKC').trim();
      if (/^Bettersize.*(激光粒度|particle size)/i.test(text)) {
        result.instrument = text;
        if (/湿法|干法/.test(text)) result.method = text.match(/湿法|干法/)[0];
      }
      const match = /^([^:]+):\s*(.+)$/.exec(text);
      if (!match) continue;
      const key = Object.keys(labels).find((k) => labels[k] === match[1].trim());
      if (key) result[key] = match[2].trim();
    }
    return result;
  }

  function validateNotes(items = []) {
    if (!Array.isArray(items)) throw new Error('观测记录列表无效。');
    const out = new Map();
    for (const item of items) {
      if (
        !Array.isArray(item) ||
        item.length !== 2 ||
        typeof item[0] !== 'string' ||
        out.has(item[0]) ||
        !item[1] ||
        typeof item[1] !== 'object' ||
        Array.isArray(item[1])
      )
        throw new Error('观测记录无效或重复。');
      const notes = {};
      for (const [key, value] of Object.entries(item[1])) {
        if (!Object.hasOwn(noteFields, key) || typeof value !== 'string') throw new Error('观测字段无效。');
        if (!value.trim()) continue;
        if (['thickness', 'aspect'].includes(key) && !(Number.isFinite(Number(value)) && Number(value) > 0)) {
          throw new Error(noteFields[key] + '须为有限正数。');
        }
        notes[key] = value.trim();
      }
      out.set(item[0], notes);
    }
    return [...out];
  }

  const quantile = model.quantile;

  function summarize(items) {
    const { curve: first, group, label } = items[0];
    const observations = items.map((o) => ({
      id: o.id,
      name: o.curve.name,
      d50: quantile(o.curve, 0.5),
      reported: o.reported,
      notes: o.notes,
    }));
    const extra = { sampleKey: group, observations, repeatSpread: 0 };
    if (items.length === 1) return { ...first, name: label || first.name, ...extra };
    const diameters = [...new Set(items.flatMap((o) => o.curve.knots.map((k) => k.size)))].sort(
      (a, b) => a - b
    );
    let spread = 0;
    const knots = diameters.map((size) => {
      const x = Math.log(size);
      function mean(left) {
        const ys = items.map((o) => model.cumulativeAt(o.curve.knots, x, left));
        spread = Math.max(spread, Math.max(...ys) - Math.min(...ys));
        return ys.reduce((a, b) => a + b, 0) / ys.length;
      }
      return { size, x, before: mean(true), after: mean(false) };
    });
    knots.at(-1).after = 1;
    const densities = [...new Set(items.map((o) => o.curve.density).filter((d) => d !== null))];
    return {
      ...extra,
      name: label,
      density: densities.length === 1 ? densities[0] : null,
      min: knots[0].size,
      max: knots.at(-1).size,
      knots,
      unresolvedFine: items.some((o) => o.curve.unresolvedFine),
      repeatSpread: spread,
    };
  }

  function groupEntries(entries, source, selections, notes) {
    const groups = new Map();
    const seen = new Set();
    const lookup = new Map(notes);
    const rows = entries.map((entry, index) => {
      const observations = (entry.distributions || []).map((curve) => {
        const reg = source === 'registry' ? selections[index] : null;
        const id = reg
          ? 'registry:' + reg.measurementId
          : JSON.stringify([source, entry.sourceId || entry.name, curve.name]);
        const note = lookup.get(id) || {};
        const group = reg
          ? JSON.stringify(['registry', reg.materialId, reg.sampleId])
          : note.batch
            ? JSON.stringify(['batch', note.batch])
            : id;
        const label = reg
          ? reg.batchName || reg.name.split(' · ').slice(0, -1).join(' · ') || reg.sampleId
          : note.batch || curve.name;
        const o = { id, group, label, curve, index, reported: entry.metadata || {}, notes: note };
        if (seen.has(id)) throw new Error('同一份粒度观测重复加入，请移除重复文件。');
        seen.add(id);
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(o);
        return o;
      });
      return { ...entry, observations, distributions: [] };
    });
    const distributions = [];
    for (const items of groups.values()) {
      const powder = summarize(items);
      // Preserve existing single-measurement labels and old CSV recipes.
      if (source === 'registry' && items.length === 1) powder.name = items[0].curve.name;
      distributions.push(powder);
      rows[items[0].index].distributions.push(powder);
    }
    const names = distributions.map((d) => d.name.normalize('NFC').toLowerCase());
    const duplicates = distributions.filter((d, i) => names.indexOf(names[i]) !== i).map((d) => d.name);
    return {
      entries: rows,
      distributions,
      duplicates,
      valid: !!distributions.length && !duplicates.length && rows.every((r) => !r.error),
    };
  }

  const api = { labels, noteFields, readFields, quantile, groupEntries, validateNotes };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackObservations = api;
})();

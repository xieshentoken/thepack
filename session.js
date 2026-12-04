(() => {
  'use strict';

  const format = 'thepack-session';
  const version = 1;
  const modes = ['auto', 'bins', 'percent', 'fraction'];
  const positive = value => Number.isFinite(value) && value > 0;
  const fraction = value => Number.isFinite(value) && value >= 0 && value <= 1;

  const science = typeof module === 'object' ? require('./science/observations.js') : globalThis.ThepackObservations;
  function readComputed(snapshot) {
    if (snapshot === null) return null;
    if (!snapshot || !positive(snapshot.q) || !positive(snapshot.dmin) ||
      !positive(snapshot.dmax) || snapshot.dmin >= snapshot.dmax ||
      typeof snapshot.hasImages !== 'boolean' || typeof snapshot.hasLaser !== 'boolean' ||
      !Array.isArray(snapshot.distributions) || !snapshot.distributions.length) {
      throw new Error('方案中的计算快照不完整。');
    }
    if (snapshot.range !== undefined && !['robust', 'full'].includes(snapshot.range)) {
      throw new Error('方案中的粒径范围设置无效。');
    }
    if (snapshot.bounds != null) {
      if (!Array.isArray(snapshot.bounds) || snapshot.bounds.length !== snapshot.distributions.length ||
        snapshot.bounds.some(b => b !== null && !(b && fraction(b.min) && fraction(b.max) && b.min <= b.max))) {
        throw new Error('方案中的配比约束无效。');
      }
    }
    for (const distribution of snapshot.distributions) {
      const { name, density, min, max, knots, unresolvedFine } = distribution ?? {};
      if (typeof name !== 'string' || !name.trim() || !positive(min) || !positive(max) || min > max ||
        (density !== null && !positive(density)) || !Array.isArray(knots) || !knots.length ||
        typeof unresolvedFine !== 'boolean') {
        throw new Error('方案中的粉体分布不完整。');
      }
      if (distribution.observations !== undefined) {
        if (typeof distribution.sampleKey!=='string' || !Array.isArray(distribution.observations) || !distribution.observations.length ||
          !fraction(distribution.repeatSpread)) throw new Error('方案中的复测信息无效。');
        for (const o of distribution.observations) {
          if(!o || typeof o.id!=='string' || typeof o.name!=='string' || !positive(o.d50) ||
              !o.reported || typeof o.reported!=='object' || Array.isArray(o.reported) ||
              Object.entries(o.reported).some(([k,v])=>!Object.hasOwn(science.labels,k)||typeof v!=='string')) throw new Error('方案中的粒度观测无效。');
          science.validateNotes([[o.id,o.notes]]);
        }
      }
      let prior = { size: 0, x: -Infinity, after: 0 };
      for (const knot of knots) {
        if (!knot || !positive(knot.size) || !Number.isFinite(knot.x) ||
          Math.abs(knot.x - Math.log(knot.size)) > 1e-12 || knot.x < prior.x || knot.size <= prior.size ||
          !fraction(knot.before) || !fraction(knot.after) ||
          knot.before > knot.after || knot.before + 1e-12 < prior.after) {
          throw new Error('方案中的粒度节点无效。');
        }
        prior = knot;
      }
      if (knots[0].size !== min || knots.at(-1).size !== max || knots.at(-1).after !== 1) {
        throw new Error('方案中的粒度范围无效。');
      }
    }
    return snapshot.range === undefined ? { ...snapshot, range: 'full' } : snapshot;
  }

  function base64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function encode(current, computed) {
    const files = await Promise.all(current.files.map(async file =>
      ({ name: file.name, type: file.type, data: await base64(file) })));
    return JSON.stringify({ format, version, current: { ...current, files }, computed });
  }

  function readFile(file) {
    if (!file || typeof file.name !== 'string' || !file.name || typeof file.type !== 'string' ||
      typeof file.data !== 'string') throw new Error('方案里的原始文件不完整。');
    try {
      const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(file.data) :
        Uint8Array.from(atob(file.data), character => character.charCodeAt(0));
      return new File([bytes], file.name, { type: file.type });
    } catch {
      throw new Error('方案里的原始文件无法读取。');
    }
  }

  function readLegacy(data) {
    const { settings, powders } = data.inputs ?? {};
    const unitFactor = { 'μm': 1, 'µm': 1, mm: 1000, nm: 0.001 };
    const factor = unitFactor[settings?.sizeUnit || 'μm'];
    if (!settings || !positive(factor) || !Array.isArray(powders)) {
      throw new Error('旧版方案的粒度输入不完整。');
    }
    const densities = [];
    const files = [];
    for (const powder of powders) {
      if (powder?.include === false) continue;
      if (!powder || typeof powder.psdText !== 'string') throw new Error('旧版方案缺少粒度输入。');
      const name = typeof powder.name === 'string' && powder.name.trim() ? powder.name.trim() : '粉体 ' + (files.length + 1);
      const rows = [];
      for (const line of powder.psdText.split(/\r?\n/)) {
        const text = line.trim();
        if (!text || text.startsWith('#') || text.startsWith('//')) continue;
        const [size, value] = text.replaceAll('，', ',').split(/[,;\t ]+/).map(Number);
        if (Number.isFinite(size) && Number.isFinite(value)) rows.push([size * factor, value]);
        else if (rows.length) throw new Error('旧版方案的粒度行含有无效数字。');
      }
      if (!rows.length) throw new Error('旧版方案缺少可读取的粒度行。');
      const scale = rows.some(([, value]) => value > 1.5) ? 1 : 100;
      const csv = globalThis.DFCsv.encodeRows([['Size (μm)', 'Volume Under (%)'],
        ...rows.map(([size, value]) => [size, value * scale])]);
      files.push(new File([csv], name + '.csv', { type: 'text/csv' }));
      if (positive(Number(powder.density))) densities.push([name, String(powder.density)]);
    }
    const parameter = value => positive(value) ? String(value) : '';
    const parameters = [parameter(Number(settings.q)), parameter(Number(settings.dMin) * factor),
      parameter(Number(settings.dMax) * factor)];
    return { current: { source: 'files', mode: 'auto', text: '', files, parameters, densities, rangeMode: 'full' },
      computed: null, legacy: true };
  }

  function decode(text) {
    const data = JSON.parse(text);
    if (data?.format === 'geof-session' && data.version === 1) return readLegacy(data);
    if (data?.format !== format || data.version !== version) throw new Error('此方案文件的格式或版本不受支持。');
    const current = data.current;
    if (!current || !['files', 'paste', 'registry'].includes(current.source) || !modes.includes(current.mode) ||
      typeof current.text !== 'string' || !Array.isArray(current.parameters) || current.parameters.length !== 3 ||
      !current.parameters.every(value => typeof value === 'string') ||
      !Array.isArray(current.files) || !Array.isArray(current.densities) ||
      !current.densities.every(pair => Array.isArray(pair) && pair.length === 2 &&
        pair.every(value => typeof value === 'string'))) {
      throw new Error('方案中的当前输入不完整。');
    }
    const restored = { ...current, files: current.files.map(readFile) };
    // Plans saved before the D1–D99 default kept the full D0–D100 automatic range.
    if (current.rangeMode === undefined) restored.rangeMode = 'full';
    else if (!['robust', 'full'].includes(current.rangeMode)) throw new Error('方案中的粒径范围设置无效。');
    const strings = (list, width) => Array.isArray(list) && list.every(item =>
      Array.isArray(item) && item.length === width && item.every(value => typeof value === 'string'));
    if (current.constraints !== undefined && !strings(current.constraints, 3)) throw new Error('方案中的配比约束无效。');
    if (current.composite !== undefined) {
      const c = current.composite;
      if (!c || typeof c !== 'object' || Array.isArray(c) ||
        Object.entries(c).some(([key, value]) => key === 'powders' ? !strings(value, 3) : typeof value !== 'string')) {
        throw new Error('方案中的复合配方设置无效。');
      }
    }
    if (current.registry !== undefined) {
      if (!Array.isArray(current.registry)) throw new Error('方案中的 Registry 选样不完整。');
      const curve = typeof module === 'object' ? require('./registry/curve.js') : globalThis.ThepackRegistryCurve;
      restored.registry = current.registry.map(curve.snapshot);
      if (new Set(restored.registry.map(item => item.measurementId)).size !== restored.registry.length) {
        throw new Error('方案含有重复的 Registry 测量。');
      }
    }
    if (current.observationNotes !== undefined) restored.observationNotes = science.validateNotes(current.observationNotes);
    if (current.experimentBook !== undefined) {
      const book = typeof module === 'object' ? require('./experiments/book.js') : globalThis.ThepackBook;
      restored.experimentBook = book.restore(current.experimentBook);
    }
    if (current.packing !== undefined) {
      const p = current.packing;
      if (!p || typeof p !== 'object' || Array.isArray(p) || typeof p.state !== 'string' || typeof p.maxSize !== 'string' ||
        !strings(p.powders, 3)) throw new Error('方案中的堆积建议设置无效。');
    }
    const view = current.experimentView;
    const optionalText = ['qList', 'replicates', 'batch', 'resVolume', 'resMass'];
    if (view !== undefined && (!view || !['loose', 'tapped', 'wet'].includes(view.mode) || typeof view.protocol !== 'string' ||
      typeof view.recipe !== 'string' || typeof view.calculated !== 'boolean' ||
      optionalText.some(key => view[key] !== undefined && typeof view[key] !== 'string'))) throw new Error('实验比较设置无效。');
    if (view?.protocol) {
      let parts;
      // Older plans used the literal protocol labels as their comparison selection key.
      // Leave unrecognised keys for the comparison UI's existing fallback selection.
      try { parts = JSON.parse(view.protocol); } catch { parts = null; }
      if (Array.isArray(parts) && parts.length === 4 && parts.every(value => typeof value === 'string')) {
        const book = typeof module === 'object' ? require('./experiments/book.js') : globalThis.ThepackBook;
        const [vessel, fill, condition, tap] = parts;
        restored.experimentView = { ...view,
          protocol: book.protocolKey({ vessel, fill, condition, tap }, view.mode, view.mode === 'wet' ? tap : '') };
      }
    }
    if (current.sensitivity !== undefined && (!Array.isArray(current.sensitivity) || current.sensitivity.length!==3 ||
      !current.sensitivity.every(v=>typeof v==='string'))) throw new Error('方案中的敏感性参数无效。');
    return { current: restored, computed: readComputed(data.computed), legacy: false };
  }

  function fingerprint(snapshot, includeObservations = true) {
    const base = [snapshot.q, snapshot.dmin, snapshot.dmax, snapshot.hasImages, snapshot.hasLaser,
      snapshot.bounds ?? null,
      snapshot.distributions.map(({ name, density, unresolvedFine, min, max, knots }) =>
        [name, density, unresolvedFine, min, max, knots.map(({ size, before, after }) => [size, before, after])])];
    // Only exact inputs: ln(size) and D50 come from Math.log/exp, whose last bit differs between JS engines.
    if (includeObservations && snapshot.distributions.some(d=>d.observations)) base.push(snapshot.distributions.map(d=>[d.sampleKey,
      d.observations.map(({ id, name, reported, notes }) => [id, name, reported, notes]), d.repeatSpread]));
    return JSON.stringify(base);
  }

  const api = { encode, decode, fingerprint };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackSession = api;
})();

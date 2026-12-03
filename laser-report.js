(() => {
  'use strict';

  const cumulativeLabels = new Set([
    'q3', 'q3pct', 'q3%', 'q3fraction', 'volumeunder%', 'volumeunderpct', 'volumeundersize%',
    'cumulativevolume%', 'cumulativevolumepct', 'cumulativevolumeresult%',
    'cumulativevolumefraction', '累积体积%', '累计体积%', '累积体积通过率%', '累计体积通过率%',
    '体积累计通过率%', '累计体积百分比', '累积体积百分比', '累计体积分数',
  ]);
  const intervalLabels = new Set([
    'volumepct', 'volumein%', 'volumeinpct', 'binvolumepct', 'intervalvolumepct',
    'volumefractionin%', '区间体积%', '区间体积百分比', '分档体积百分比',
  ]);
  const unqualifiedCumulativeLabels = new Set(['cumulative%', 'cumulativepct', '累计%', '累积%', '累计通过率%']);
  const diameterLabels = new Set(['size', 'particlesize', 'sizeclasses', 'diameter', 'particlediameter',
    '球等效粒径', '等效球径', '等效粒径', '粒径', '粒度', '直径']);
  const lowerLabels = new Set(['lower', 'lowerbound', 'lowersize', 'sizelower', 'lowerdiameter',
    'diameterlower', 'dlower', '粒径下限', '下限粒径', '下限']);
  const upperLabels = new Set(['upper', 'upperbound', 'uppersize', 'sizeupper', 'upperdiameter',
    'diameterupper', 'dupper', '粒径上限', '上限粒径', '上限']);

  function compact(value) {
    return value.normalize('NFKC').toLowerCase().replace(/[\s()[\]_]/g, '');
  }

  function diameterColumn(label) {
    const unit = /(?:μm|um|nm|mm)$/.exec(label)?.[0];
    if (!unit) return null;
    const name = label.slice(0, -unit.length);
    const kind = lowerLabels.has(name) ? 'lower' : upperLabels.has(name) ? 'upper'
      : diameterLabels.has(name) ? 'diameter' : null;
    return kind ? { kind, unit: unit === 'um' ? 'μm' : unit } : null;
  }

  function inspectLaserReport(header, rows, options) {
    const labels = header.map(compact);
    const explicitVolume = labels.flatMap((label, i) => cumulativeLabels.has(label) ? [i] : []);
    const unqualified = labels.flatMap((label, i) => unqualifiedCumulativeLabels.has(label) ? [i] : []);
    const intervals = labels.flatMap((label, i) => intervalLabels.has(label) ? [i] : []);
    const { mode, source, readValue, checkWidth, makeDistribution } = options;
    const cumulative = explicitVolume.length ? explicitVolume : mode === 'percent' ? unqualified : [];
    const ambiguous = labels.some(label => label.startsWith('volumedensity') ||
      /^(?:q3|dv)\/d(?:log|ln|d)/.test(label) || label.includes('分布密度'));
    if (!cumulative.length && !intervals.length) {
      if (unqualified.length) {
        throw new Error('累计列未注明体积口径。请确认报告的分布基准为 Volume，再选择「累计体积（0–100）」。');
      }
      if (ambiguous) {
        throw new Error('请优先导出 Q3 累计体积通过率。若仪器说明 Volume Density 是各档体积百分比，可按区间模板录入。分布密度 dV/dlogD 需先按区间积分。');
      }
      return null;
    }

    if (cumulative.length > 1 || (!cumulative.length && intervals.length > 1)) {
      throw new Error('发现多列同类体积数据。请按单样品分别导出，或使用以粉体名为列标题的宽表。');
    }
    const kind = cumulative.length ? 'laser-cumulative' : 'laser-intervals';
    const volume = cumulative[0] ?? intervals[0];
    const columns = labels.map(diameterColumn);
    const getColumn = (...kinds) => {
      const indices = columns.flatMap((column, i) => kinds.includes(column?.kind) ? [i] : []);
      if (indices.length > 1) throw new Error('发现多个粒径列，请按模板保留对应的边界列。');
      return indices[0] ?? -1;
    };
    const upper = getColumn('upper');
    const diameter = upper >= 0 ? upper : getColumn('diameter');
    const lower = kind === 'laser-intervals' ? getColumn('lower') : -1;
    if (kind === 'laser-cumulative' && diameter < 0) {
      throw new Error('累计体积表需要带单位的粒径列，例如 Size (μm) 或 size_nm。');
    }
    if (kind === 'laser-intervals' && upper < 0) {
      throw new Error('区间体积表需要明确的粒径上限，例如 upper_um。只有档中心粒径时请导出 Q3 累计表。');
    }

    const field = labels[volume];
    const bareQ3 = field === 'q3';
    if (bareQ3 && !['percent', 'fraction'].includes(mode)) {
      throw new Error('Q3 列未标注百分比。请在「数据格式」选择累计体积的 0–100 或 0–1 口径，或使用 Q3 (%) 表头。');
    }
    const fraction = field.endsWith('fraction') || field.endsWith('体积分数') || (bareQ3 && mode === 'fraction');
    const scale = factor => factor === 'nm' ? 0.001 : factor === 'mm' ? 1000 : 1;
    const readSize = (row, i) => {
      const value = readValue(row, i, header[i], true) * scale(columns[i].unit);
      if (!(value > 0 && Number.isFinite(value))) throw new Error('第 ' + row.line + ' 行粒径超出换算范围。');
      return value;
    };
    const records = [];
    let density = null;
    let densitySeen = false;
    for (const row of rows) {
      checkWidth(row);
      if (row.cells[0].toLowerCase() === 'density_g_cm3') {
        if (densitySeen || records.length) throw new Error('第 ' + row.line + ' 行真密度只能在粒径数据前填写一次。');
        densitySeen = true;
        if (row.cells[volume]) density = readValue(row, volume, '真密度', true);
        continue;
      }
      const value = readValue(row, volume, header[volume], false, !fraction) * (fraction ? 100 : 1);
      if (value > 100.010000001) throw new Error('第 ' + row.line + ' 行体积值超出标注范围。');
      records.push({ size: readSize(row, diameter), value, line: row.line,
        lower: lower >= 0 ? readSize(row, lower) : null });
    }
    if (!records.length) throw new Error('激光粒度表没有数据行。');
    records.sort((a, b) => a.size - b.size);
    for (let i = 1; i < records.length; i++) {
      if (Math.log(records[i].size) === Math.log(records[i - 1].size)) {
        throw new Error('第 ' + records[i].line + ' 行粒径与第 ' + records[i - 1].line + ' 行重复或过于接近。');
      }
    }

    let points = records;
    if (kind === 'laser-cumulative') {
      for (let i = 1; i < records.length; i++) {
        if (records[i].value < records[i - 1].value) {
          throw new Error('第 ' + records[i].line + ' 行累计体积通过率下降，请检查数据口径和排序。');
        }
      }
      if (records[0].value > 0.010000001) {
        throw new Error('最小粒径处累计通过率为 ' + records[0].value + '%。请补充仪器报告中的 0% 细端边界。');
      }
    } else {
      const total = records.reduce((sum, row) => sum + row.value, 0);
      if (Math.abs(total - 100) > 0.050000001) {
        throw new Error('区间体积合计为 ' + Number(total.toPrecision(7)) + '%，应为 100%（容差 0.05 个百分点）。');
      }
      if (lower < 0 && records[0].value !== 0) {
        throw new Error('只有粒径上限时，请在首行填写已知的下边界和 0 权重，或导出每档上下限。');
      }
      if (lower >= 0) {
        points = [];
        for (const row of records) {
          const previous = points.at(-1);
          if (Math.log(row.lower) >= Math.log(row.size) || (previous && row.lower < previous.size)) {
            throw new Error('第 ' + row.line + ' 行粒径区间上下限无效或与其它区间重叠。');
          }
          if (!previous || row.lower > previous.size) points.push({ size: row.lower, value: 0 });
          points.push(row);
        }
      }
    }
    const units = new Set([columns[diameter].unit, ...(lower >= 0 ? [columns[lower].unit] : [])]);
    return { kind, records: records.length, unit: [...units].join(' / '),
      distributions: [makeDistribution(source || '激光粒度样品', points,
        kind === 'laser-cumulative' ? 'cumulative' : 'bins', density)] };
  }

  if (typeof module === 'object') module.exports = { inspectLaserReport };
  else globalThis.DFLaserReport = { inspectLaserReport };
})();

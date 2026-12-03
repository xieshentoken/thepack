(() => {
  'use strict';

  const xlsx = typeof module === 'object' ? require('./xlsx.js') : globalThis.DFXlsx;
  const observations = typeof module === 'object' ? require('./science/observations.js') : globalThis.ThepackObservations;
  const normalize = text => text.normalize('NFKC').replace(/\s/g, '');
  const numeric = '(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?';
  const interval = new RegExp('^(' + numeric + ')[-–−~](' + numeric + ')$', 'i');
  const range = new RegExp('^测试范围:(' + numeric + ')μm[-–−~](' + numeric + ')μm$', 'i');
  const percentage = new RegExp('^' + numeric + '%?$', 'i');
  const titles = ['粒径μm', '区间%', '累积%'];

  function inspectSheets(sheets, { source, makeDistribution }) {
    const tables = [];
    for (const sheet of sheets) {
      for (const [index, row] of sheet.rows.entries()) {
        if ([...row.cells.values()].some(value => normalize(value) === '粒度分布详细表')) {
          tables.push({ sheet, index });
        }
      }
    }
    if (tables.length !== 1) {
      throw new Error(tables.length
        ? 'XLSX 含多份粒度详细表，请将每种粉体分别导出。'
        : 'XLSX 中找不到 Bettersize 的「粒度分布详细表」。');
    }
    const { sheet, index } = tables[0];
    const metadata = sheet.rows.slice(0, index).flatMap(row => [...row.cells.values()].map(normalize));
    const distributionTypes = metadata.filter(value => value.startsWith('分布类型:'));
    if (!distributionTypes.length || distributionTypes.some(value => value !== '分布类型:体积分布')) {
      throw new Error('请确认 Bettersize 报告的「分布类型」为体积分布。');
    }

    const header = sheet.rows[index + 1];
    const columns = [...(header?.cells ?? [])].map(([column, value]) => [column, normalize(value)])
      .filter(([, value]) => titles.includes(value))
      .sort(([a], [b]) => a - b);
    if (!columns.length || columns.length % 3 !== 0 ||
      columns.some(([, value], i) => value !== titles[i % 3])) {
      throw new Error('粒度详细表应按「粒径μm、区间%、累积%」成组排列。');
    }

    const bins = [];
    for (const row of sheet.rows.slice(index + 2)) {
      for (let i = 0; i < columns.length; i += 3) {
        const [label, volume, cumulative] = columns.slice(i, i + 3)
          .map(([column]) => normalize(row.cells.get(column) ?? ''));
        const bounds = interval.exec(label);
        // Page footers use the first text column without distribution values.
        if (!bounds && !volume && !cumulative) continue;
        if (!bounds || !percentage.test(volume) || !percentage.test(cumulative)) {
          throw new Error(sheet.name + ' 第 ' + row.line + ' 行的粒径区间或百分比缺失或无效。');
        }
        const lower = Number(bounds[1]);
        const upper = Number(bounds[2]);
        const weight = Number(volume.replace(/%$/, ''));
        const passing = Number(cumulative.replace(/%$/, ''));
        if (!(lower > 0 && upper > lower && Number.isFinite(upper)) || weight > 100 || passing > 100.01) {
          throw new Error(sheet.name + ' 第 ' + row.line + ' 行粒径区间或百分比超出范围。');
        }
        bins.push({ lower, upper, weight, passing });
      }
    }
    bins.sort((a, b) => a.lower - b.lower);
    if (!bins.length) throw new Error('粒度分布详细表没有粒径数据。');
    const instrumentRange = metadata.map(value => range.exec(value)).find(Boolean);
    if (instrumentRange &&
      (bins[0].lower !== Number(instrumentRange[1]) || bins.at(-1).upper !== Number(instrumentRange[2]))) {
      throw new Error('粒度详细表的边界与报告测试范围不一致，请重新导出完整数据。');
    }

    let priorValue = 0;
    let priorUpper = bins[0].lower;
    const points = [{ size: priorUpper, value: 0 }];
    for (const { lower, upper, weight, passing } of bins) {
      if (lower !== priorUpper) throw new Error('粒径 ' + lower + ' μm 处的区间不连续或存在重叠。');
      if (passing < priorValue || Math.abs(passing - priorValue - weight) > 0.020000001) {
        throw new Error('粒径 ' + upper + ' μm 处的累积%与区间%不一致。');
      }
      points.push({ size: upper, value: passing });
      priorUpper = upper;
      priorValue = passing;
    }
    return { kind: 'laser-bettersize', records: bins.length, unit: 'μm',
      metadata: observations.readFields(sheet.rows.slice(0,index).flatMap(row => [...row.cells.values()])),
      distributions: [makeDistribution(source || '激光粒度样品', points, 'cumulative')] };
  }

  async function inspectWorkbook(bytes, options) {
    return inspectSheets(await xlsx.readWorkbook(bytes), options);
  }

  const api = { inspectSheets, inspectWorkbook };
  if (typeof module === 'object') module.exports = api;
  else globalThis.DFBettersize = api;
})();

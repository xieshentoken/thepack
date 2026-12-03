(() => {
  'use strict';

  const laser = typeof module === 'object' ? require('./laser-report.js') : globalThis.DFLaserReport;

  function readRows(text) {
    const input = text.replace(/^\uFEFF/, '');
    if (/[\u0000\uFFFD]/.test(input)) throw new Error('文件含无效字符，请另存为 UTF-8 文本。');
    const header = input.trimStart().match(/^(?:"(?:[^"]|"")*"|[^"\r\n])*/)?.[0] ?? '';
    const columns = header.replace(/"(?:[^"]|"")*"/g, '');
    const delimiters = [',', '\t', ';'].filter(delimiter => columns.includes(delimiter));
    if (delimiters.length > 1) throw new Error('表头混用了分隔符，请统一使用逗号、制表符或分号。');
    const delimiter = delimiters[0] ?? ',';
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    let closedQuote = false;
    let line = 1;
    let rowLine = 1;
    for (let i = 0; i <= input.length; i++) {
      const char = input[i];
      if (quoted) {
        if (char === undefined) throw new Error('第 ' + rowLine + ' 行的引号未闭合。');
        if (char === '"' && input[i + 1] === '"') {
          field += '"';
          i++;
        } else if (char === '"') {
          quoted = false;
          closedQuote = true;
        } else {
          field += char;
          if (char === '\n' || (char === '\r' && input[i + 1] !== '\n')) line++;
        }
      } else if (char === undefined || char === '\n' || char === '\r' || char === delimiter) {
        row.push(field.trim());
        field = '';
        closedQuote = false;
        if (char !== delimiter) {
          if (row.length > 1 || row.some(Boolean)) rows.push({ cells: row, line: rowLine });
          if (char === '\r' && input[i + 1] === '\n') i++;
          row = [];
          rowLine = ++line;
        }
      } else if (char === '"' && !field.trim() && !closedQuote) {
        field = '';
        quoted = true;
      } else if (char === '"' || (closedQuote && !/\s/.test(char))) {
        throw new Error('第 ' + rowLine + ' 行的 CSV 引号格式不正确。');
      } else {
        field += char;
      }
    }
    if (!rows.length) throw new Error('请输入 CSV 或选择粒径分布文件。');
    return rows;
  }

  function number(value, context, min, allowMin = true) {
    const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
    if (value === '') throw new Error(context + '缺值。确认无含量后填 0。');
    const parsed = decimal.test(value ?? '') ? Number(value) : NaN;
    if (!(Number.isFinite(parsed) && (allowMin ? parsed >= min : parsed > min))) {
      const expected = allowMin ? '非负数' : '正数';
      throw new Error(context + '必须为有限的' + expected + '。');
    }
    return parsed;
  }

  function inspectSource(text, { mode = 'auto', source = '', makeDistribution }) {
    const [header, ...data] = readRows(text);
    const keys = header.cells.map(cell => cell.normalize('NFC').toLowerCase());
    if (keys.some(key => !key) || new Set(keys).size !== keys.length) {
      throw new Error('第 ' + header.line + ' 行列名须非空且彼此不同。');
    }
    const readSize = (row, index, factor = 1) => {
      const size = readValue(row, index, '粒径', true) * factor;
      if (!Number.isFinite(size) || size === 0) throw new Error('第 ' + row.line + ' 行粒径超出换算范围。');
      return size;
    };
    const checkWidth = row => {
      if (row.cells.length !== keys.length) throw new Error('第 ' + row.line + ' 行列数与表头不一致。');
    };
    const readValue = (row, index, label, positive = false, allowPercent = false) => {
      const cell = row.cells[index];
      const value = allowPercent ? cell?.replace(/[%％]$/, '').trimEnd() : cell;
      return number(value, '第 ' + row.line + ' 行「' + label + '」', 0, !positive);
    };
    const finish = (distributions, kind, records, unit = 'μm') => ({
      distributions, kind, records, unit,
    });
    const checkCoverage = (points, label, tolerance, suggestion) => {
      const total = points.reduce((sum, point) => sum + point.value, 0);
      if (Math.abs(total - 100) > tolerance + 1e-9) {
        throw new Error(label + '合计为 ' + Number(total.toPrecision(7)) + '%，应为 100%（容差 ' +
          tolerance + ' 个百分点）。' + suggestion);
      }
    };
    if (keys.includes('circle_dia/um') || keys.includes('spherevol_percent')) {
      const diameter = keys.indexOf('circle_dia/um');
      const volume = keys.indexOf('spherevol_percent');
      if (diameter === -1 || volume === -1) {
        throw new Error('逐颗粒表需同时包含 circle_dia/um 和 sphereVol_percent 列。');
      }
      const points = data.map(row => {
        checkWidth(row);
        return { size: readSize(row, diameter), value: readValue(row, volume, '球形体积百分比') };
      });
      if (!points.length) throw new Error('逐颗粒表没有数据行。');
      checkCoverage(points, 'sphereVol_percent ', 0.05, '请检查是否只导出了部分颗粒。');
      return finish([makeDistribution(source || '图像样品', points, 'particles')], 'particles', points.length);
    }
    if (keys[0] === 'sieves' && keys.includes('vol_percent_range')) {
      const volume = keys.indexOf('vol_percent_range');
      const bins = data.map(row => {
        checkWidth(row);
        return { size: readSize(row, 0), value: readValue(row, volume, '体积百分比'), line: row.line };
      }).sort((a, b) => a.size - b.size);
      if (bins.length < 2 || bins.at(-1).value !== 0) {
        throw new Error('项目的 Vol_percent_range 格式要求最后一个区间边界的体积权重为 0。');
      }
      checkCoverage(bins, 'Vol_percent_range ', 0.05, '请检查筛孔范围，或导入逐颗粒明细。');
      checkSizes(bins);
      return finish([makeDistribution(source || '分档样品', bins.map((bin, i) => ({
        size: bin.size, value: i ? bins[i - 1].value : 0,
      })), 'bins')], 'legacy-bins', bins.length);
    }
    const laserReport = laser.inspectLaserReport(header.cells, data, {
      mode, source, readValue, checkWidth, makeDistribution,
    });
    if (laserReport) return laserReport;

    const explicitUnit = /^(?:size|diameter|sieves)_(um|μm|µm|nm|mm)$/.exec(keys[0])?.[1];
    if ((!explicitUnit && !['sieves', 'identifier', '粒径'].includes(keys[0])) || keys.length < 2) {
      throw new Error('第 ' + header.line + ' 行首列需标为 size_um、size_nm 或 size_mm，后面每列对应一种粉体。');
    }
    const names = header.cells.slice(1);
    if (keys.slice(1).some(key => /^(?:count|counts|number_pct|number_percent|颗粒数|数量频率)$/.test(key))) {
      throw new Error('表头含数量口径列。请先换算成体积分布，表头填写对应粉体名称。');
    }
    if (!['bins', 'percent', 'fraction'].includes(mode)) {
      throw new Error('请为这份表选择「分档体积权重」或「累计通过率」，并确认数据为体积口径。');
    }
    const densities = names.map(() => null);
    let densitySeen = false;
    let legacyDensitySeen = false;
    const points = names.map(() => []);
    const factor = explicitUnit === 'nm' ? 0.001 : explicitUnit === 'mm' ? 1000 : 1;
    const unit = explicitUnit === 'nm' || explicitUnit === 'mm' ? explicitUnit : 'μm';
    for (const row of data) {
      checkWidth(row);
      const key = row.cells[0].toLowerCase();
      if (key === 'true density' && keys[0] === 'identifier' && !points[0].length && !legacyDensitySeen) {
        legacyDensitySeen = true;
        continue;
      }
      if (key === 'density_g_cm3') {
        if (points[0].length || densitySeen) throw new Error('第 ' + row.line + ' 行真密度行应在粒径数据之前，且只能出现一次。');
        densitySeen = true;
        names.forEach((name, i) => {
          if (row.cells[i + 1]) densities[i] = readValue(row, i + 1, name + '真密度', true);
        });
        continue;
      }
      const size = readSize(row, 0, factor);
      names.forEach((name, i) => {
        const value = readValue(row, i + 1, name);
        if ((mode === 'fraction' && value > 1.00010000001) || (mode === 'percent' && value > 100.010000001)) {
          throw new Error('第 ' + row.line + ' 行「' + name + '」超出累计通过率范围。请检查 0–1 与 0–100 的单位。');
        }
        points[i].push({ size, value: mode === 'fraction' ? value * 100 : value, line: row.line });
      });
    }
    if (!points[0].length) throw new Error('表头下没有粒径数据。');
    points.forEach(column => column.sort((a, b) => a.size - b.size));
    checkSizes(points[0]);
    if (mode !== 'bins') {
      points.forEach((column, i) => {
        for (let j = 1; j < column.length; j++) {
          if (column[j].value < column[j - 1].value) {
            throw new Error('第 ' + column[j].line + ' 行「' + names[i] + '」的累计通过率低于较小粒径（第 ' +
              column[j - 1].line + ' 行），请保持非递减。');
          }
        }
      });
    }
    return finish(names.map((name, i) => makeDistribution(
      source && names.length === 1 ? source : name, points[i],
      mode === 'bins' ? 'bins' : 'cumulative', densities[i])), mode, points[0].length, unit);
  }

  function checkSizes(points) {
    for (let i = 1; i < points.length; i++) {
      if (points[i].size === points[i - 1].size) {
        throw new Error('第 ' + points[i].line + ' 行的粒径与第 ' + points[i - 1].line + ' 行重复。');
      }
    }
  }

  function parseDistributions(text, options) {
    return inspectSource(text, options).distributions;
  }

  function encodeRows(rows) {
    const quote = cell => {
      if (cell === null) return '';
      const text = String(cell);
      const safe = typeof cell === 'string' && /^[\s\uFEFF]*[=+\-@]/.test(text) ? "'" + text : text;
      return /[,"\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
    };
    return rows.map(row => row.map(quote).join(',')).join('\r\n') + '\r\n';
  }

  const api = { parseDistributions, inspectSource, encodeRows };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.DFCsv = api;
})();

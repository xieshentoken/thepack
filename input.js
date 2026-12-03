(() => {
  'use strict';

  const csv = typeof module === 'object' ? require('./csv.js') : globalThis.DFCsv;
  const model = typeof module === 'object' ? require('./model.js') : globalThis.DFModel;
  const bettersize = typeof module === 'object' ? require('./bettersize-report.js') : globalThis.DFBettersize;

  const identities = new WeakMap();
  async function contentId(bytes) {
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
  }

  function fileId(file) {
    if (!identities.has(file)) identities.set(file, file.arrayBuffer().then(contentId));
    return identities.get(file);
  }

  async function inspectFile(file, mode) {
    const options = { mode, source: file.name.replace(/\.[^.]+$/, ''), makeDistribution: model.makeDistribution };
    if (/\.xlsx$/i.test(file.name)) {
      if (file.size > 32 * 1024 * 1024) throw new Error('XLSX 文件过大，请仅导出粒度报告。');
      return bettersize.inspectWorkbook(new Uint8Array(await file.arrayBuffer()), options);
    }
    if (/\.xls$/i.test(file.name)) throw new Error('请将旧版 XLS 文件另存为 XLSX 或 UTF-8 CSV。');
    const bytes = await file.arrayBuffer();
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new Error('编码无效，请另存为 UTF-8 CSV。');
    }
    return csv.inspectSource(text, options);
  }

  async function inspectInputs({ files, text, mode }) {
    const sources = files.length
      ? files.map(file => ({ name: file.name, inspect: async () => ({
        ...await inspectFile(file, mode), sourceId: await fileId(file),
      }) }))
      : [{ name: '粘贴内容', inspect: async () => ({
        ...csv.inspectSource(text, { mode, makeDistribution: model.makeDistribution }),
        sourceId: await contentId(new TextEncoder().encode(text)),
      }) }];
    const entries = await Promise.all(sources.map(async ({ name, inspect }) => {
      try {
        return { name, ...await inspect() };
      } catch (error) {
        return { name, error: error.message };
      }
    }));
    const distributions = entries.flatMap(entry => entry.distributions ?? []);
    const seen = new Set();
    const duplicates = new Set();
    for (const { name } of distributions) {
      const key = name.normalize('NFC').toLowerCase();
      if (seen.has(key)) duplicates.add(name);
      seen.add(key);
    }
    return { entries, distributions, duplicates: [...duplicates],
      valid: entries.every(entry => !entry.error) && duplicates.size === 0 };
  }

  const api = { inspectInputs };
  if (typeof module === 'object') module.exports = api;
  else globalThis.DFInput = api;
})();

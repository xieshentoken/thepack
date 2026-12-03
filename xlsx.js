(() => {
  'use strict';

  const zip = typeof module === 'object' ? require('./zip.js') : globalThis.DFZip;
  const descendants = (element, name) => Array.from(element.getElementsByTagNameNS('*', name));
  const children = (element, name) => Array.from(element.children).filter(child => child.localName === name);
  const richText = element => Array.from(element.children)
    .flatMap(child => child.localName === 'r' ? children(child, 't') : child.localName === 't' ? [child] : [])
    .map(node => node.textContent).join('');

  // Workbook relationship targets are package paths, resolved without opening external links.
  function packagePath(target) {
    const base = new URL('https://xlsx.invalid/xl/workbook.xml');
    let url;
    try {
      url = new URL(target, base);
    } catch {
      throw new Error('XLSX 工作表路径无效。');
    }
    if (url.origin !== base.origin || url.search || url.hash) throw new Error('XLSX 工作表路径无效。');
    return decodeURIComponent(url.pathname.slice(1));
  }

  async function readWorkbook(bytes) {
    const archive = zip.openZip(bytes);
    const readXml = async (path, rootName) => {
      const xml = await archive.readText(path);
      if (xml.includes('<!DOCTYPE')) throw new Error('XLSX 工作表包含不受支持的 XML 文档类型。');
      const node = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
      if (node.localName !== rootName || descendants(node, 'parsererror').length) {
        throw new Error('XLSX 部件内容无效：' + path);
      }
      return node;
    };
    const [book, relations] = await Promise.all([
      readXml('xl/workbook.xml', 'workbook'),
      readXml('xl/_rels/workbook.xml.rels', 'Relationships'),
    ]);
    const links = children(relations, 'Relationship').filter(link => link.getAttribute('TargetMode') !== 'External');
    const shared = links.find(link => link.getAttribute('Type')?.endsWith('/sharedStrings'));
    const strings = shared
      ? children(await readXml(packagePath(shared.getAttribute('Target')), 'sst'), 'si').map(richText)
      : [];
    const worksheets = new Map(links.filter(link => link.getAttribute('Type')?.endsWith('/worksheet'))
      .map(link => [link.getAttribute('Id'), link.getAttribute('Target')]));
    const sheets = [];
    for (const sheet of descendants(book, 'sheet')) {
      const relation = Array.from(sheet.attributes).find(attribute => attribute.localName === 'id')?.value;
      const target = worksheets.get(relation);
      if (!target) continue;
      const worksheet = await readXml(packagePath(target), 'worksheet');
      const sheetData = children(worksheet, 'sheetData')[0];
      if (!sheetData) continue;
      const rows = children(sheetData, 'row').map((row, index) => {
        const cells = new Map();
        for (const [i, cell] of children(row, 'c').entries()) {
          const ref = cell.getAttribute('r');
          const location = ref === null ? null : /^([A-Z]+)[1-9]\d*$/.exec(ref);
          if (ref !== null && !location) throw new Error('XLSX 单元格地址无效。');
          let column = i;
          if (location) {
            column = [...location[1]].reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0) - 1;
          }
          const value = children(cell, 'v')[0]?.textContent ?? '';
          const type = cell.getAttribute('t');
          const inline = type === 'inlineStr' ? children(cell, 'is')[0] : null;
          const text = type === 's' ? strings[Number(value)] : inline ? richText(inline) : value;
          if (text === undefined || (type === 's' && !/^\d+$/.test(value))) {
            throw new Error('XLSX 共享字符串无效。');
          }
          if (text.trim()) cells.set(column, text.trim());
        }
        return { line: Number(row.getAttribute('r')) || index + 1, cells };
      });
      sheets.push({ name: sheet.getAttribute('name'), rows });
    }
    return sheets;
  }

  if (typeof module === 'object') module.exports = { readWorkbook };
  else globalThis.DFXlsx = { readWorkbook };
})();

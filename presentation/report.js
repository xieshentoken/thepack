(() => {
  'use strict';

  const { intervalText } = globalThis.ThepackResultsData;
  const escape = value => String(value).replace(/[&<>"']/g,
    character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const size = value => Number(value.toPrecision(6)).toString();
  const percent = value => (value * 100).toFixed(2) + '%';
  const row = cells => '<tr>' + cells.map(cell => '<td>' + escape(cell) + '</td>').join('') + '</tr>';
  const headings = values => '<thead><tr>' + values.map(value => '<th scope="col">' + escape(value) + '</th>').join('') + '</tr></thead>';
  const figure = (caption, image, legend = '') => '<figure><figcaption>' + escape(caption) +
    '</figcaption>' + legend + '<img alt="' + escape(caption) + '" src="' + escape(image) + '"></figure>';
  const table = (columns, body) => '<div class="table-wrap"><table>' + headings(columns) + '<tbody>' + body + '</tbody></table></div>';
  const sectionBody = section => table(section.head, section.rows.map(row).join('')) +
    (section.note ? '<p>' + escape(section.note) + '</p>' : '');
  const disclosure = (name, body) => '<details><summary>' + escape(name) + '</summary>' + body + '</details>';
  function powderKey(names, visible = []) {
    return '<div class="key">' + names.map((name, i) => visible[i] === false ? '' : '<span><i style="border-color:' +
      globalThis.Thepack.palette.powder(i) + '"></i>' + escape(name) + '</span>').join('') + '</div>';
  }

  function build({ result, stale, notes, curve, visiblePowders, frequency, preview, previewNote, sensitivity, sections = [] }) {
    const { q, dMin, dMax, rmse, powders, bands } = result;
    const recipe = powders.map(({ name, density, volume, mass }) =>
      row([name, density ?? '—', percent(volume), mass === null ? '—' : percent(mass)])).join('');
    const intervals = bands.map(band => row([intervalText(band, size), percent(band.blendVol),
      percent(band.targetVol), (band.delta * 100).toFixed(2),
      ...(powders.length > 1 ? band.components.map(percent) : [])])).join('');
    const columns = powders.length > 1 ? powders.map(powder => powder.name) : [];
    const noteList = notes.map(note => '<p>' + escape(note) + '</p>').join('');
    const trend = sensitivity?.trend;
    const curveKey = '<div class="key"><span><i class="blend"></i>' + (powders.length === 1 ? '输入样品' : '建议配比') +
      '</span><span><i class="target"></i>Dinger–Funk 目标</span></div>' + powderKey(powders.map(p => p.name), visiblePowders);
    const recipeTable = table(['粉体', '真密度（g/cm³）', '体积占比', '质量占比'], recipe);
    const scenarios = sensitivity?.rows ? '<h2>配方敏感性</h2>' + sectionBody(sensitivity)
      : sensitivity?.note ? '<p>' + escape(sensitivity.note) + '</p>' : '';
    return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Thepack 级配报告</title>
<style>
:root{--s6:6px;--s12:12px;--s18:18px;--s24:24px;--line:#e2e8e5;--quiet:#51635f}
@page{size:A4;margin:12mm}
body{max-width:1100px;margin:0 auto;padding:var(--s24) var(--s12);color:#13211e;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,'PingFang SC','Microsoft YaHei',sans-serif;display:grid;gap:var(--s18)}
h1,h2,p,figure{margin:0}h1,h2{color:#0b322c;line-height:1.3}h1{font-size:26px}h2{font-size:16px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{border-bottom:1px solid var(--line);padding:var(--s6) var(--s12);text-align:left}thead th{background:#f4f6f5;color:#51635f;font-size:12px}
img{width:100%;height:auto}figure{display:grid;gap:var(--s6);break-inside:avoid}figcaption{font-weight:650}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:var(--s24)}.preview img{max-width:340px;max-height:220px;object-fit:contain}
.key{display:flex;gap:var(--s6) var(--s12);flex-wrap:wrap}.key i{display:inline-block;width:16px;border-top:3px solid;margin-right:4px}.key span{overflow-wrap:anywhere}
.key .blend{border-color:${globalThis.Thepack.palette.blend}}.key .target{border-color:${globalThis.Thepack.palette.target};border-top-style:dashed}
details{border-top:1px solid var(--line);padding-top:var(--s6)}details>:not(summary){margin-top:var(--s12)}.table-wrap{overflow-x:auto}summary{cursor:pointer;color:#0f735f;font-weight:650;min-height:32px;line-height:32px}
.meta{display:grid;gap:var(--s6)}.meta h1{margin-bottom:var(--s6)}.meta p{color:var(--quiet)}
.stale{background:#fbf0dc;color:#7f4f06;padding:var(--s6) var(--s12);font-weight:700}
</style></head><body>
<header class="meta"><h1>Thepack 级配报告</h1>
${stale ? '<p class="stale">结果已过期，以下为上一次计算的结果。</p>' : ''}
<p>q = ${size(q)} · 目标粒径 ${size(dMin)}–${size(dMax)} μm · RMSE ${rmse.toFixed(2)} 个百分点</p>
<p>目标范围外体积 · 细端 ${percent(bands[0].blendVol)} · 粗端 ${percent(bands.at(-1).blendVol)}</p>
<p>RMSE 衡量现有粉体能多接近 Dinger–Funk 目标曲线，不代表堆积密度；不同目标边界之间的 RMSE 不可直接比较。</p>
${noteList}</header>
<div class="charts">${figure('累计通过曲线', curve, curveKey)}${trend ? figure(trend.title + ' · ' + trend.boundary, trend.image, powderKey(trend.names)) : ''}</div>
${disclosure('查看详细配方', '<h2>当前配方</h2>' + recipeTable + scenarios)}
${disclosure('区间体积频率与差额', figure('区间体积频率', frequency) + '<h2>各区间的体积贡献</h2>' + table(['粒径（μm）', '当前', '目标', '目标−当前（百分点）', ...columns], intervals))}
${preview ? '<div class="preview">' + figure('三维装填示意', preview) + '<p>' + escape(previewNote) + '</p></div>' : ''}
<p>三维示意的填充率是所绘球体体积除以容器体积，受 32% 的示意预算限制，不是堆积密度。实际堆积或振实密度须通过试样测量。</p>
${sections.map(section => disclosure(section.title, sectionBody(section))).join('')}
</body></html>`;
  }

  globalThis.ThepackReport = { build };
})();

(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const { encodeRows } = globalThis.DFCsv;
  const view = globalThis.ThepackResultsView;
  const { intervalText } = globalThis.ThepackResultsData;
  const exportCurve = byId('export-curve');
  const sizeText = value => Number(value.toPrecision(6)).toString();
  const shortSize = value => Number(value.toPrecision(value >= 100 ? 4 : 3)).toString();
  const percent = value => (100 * value).toFixed(2) + '%';
  const workspace = globalThis.ThepackWorkspace;
  const experiments = globalThis.ThepackExperiments.setup();
  const sensitivity = globalThis.ThepackSensitivityView.setup(experiments.candidate);
  const composite = globalThis.ThepackCompositeView.setup();
  const packing = globalThis.ThepackPackingView.setup({ onAddRecipe: experiments.addCustom });
  const palette = globalThis.Thepack.palette;
  const boundText = { min: '达最小', max: '达最大', fixed: '锁定' };
  let snapshotNow = null;
  let cpm = null;
  let packingCalibrated = false; // the packing tile already shows the calibrated φ of the current recipe
  const recipeButton = byId('toggle-recipe');
  const disclosure = globalThis.ThepackRecipeDisclosure.mount(document, sensitivity.showDetails);
  let alternatives = null;
  let evidence = null;
  let report = null;
  let presentation = null;
  let stale = false;

  function replaceRows(id, rows) {
    const elements = rows.map(cells => {
      const row = document.createElement('tr');
      cells.forEach((cell, i) => {
        const entry = document.createElement(i ? 'td' : 'th');
        if (!i) entry.scope = 'row';
        entry.textContent = cell;
        row.append(entry);
      });
      return row;
    });
    byId(id).replaceChildren(...elements);
  }

  function recipeSummary(result) {
    const items = result.recipe.map((powder, i) => {
      const item = document.createElement('li');
      const dot = document.createElement('i');
      dot.className = 'powder-dot';
      item.style.setProperty('--series-color', palette.powder(i));
      dot.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.className = 'recipe-name series-name';
      name.textContent = powder.name;
      const value = document.createElement('b');
      value.textContent = percent(powder.volume);
      const mass = document.createElement('small');
      mass.textContent = powder.mass === null ? '' : '（' + percent(powder.mass) + '）';
      item.append(dot, name, value, mass);
      if (powder.bound) {
        const tag = document.createElement('em');
        tag.textContent = boundText[powder.bound];
        item.append(tag);
      }
      if (!(powder.volume > 0)) item.classList.add('is-zero');
      return item;
    });
    byId('recipe-summary').replaceChildren(...items);
  }

  // The band where the blend misses the target most; the band edges come from the result view.
  function worstBand(bands) {
    const inner = bands.slice(1, -1);
    return inner.reduce((worst, band) => Math.abs(band.delta) > Math.abs(worst.delta) ? band : worst, inner[0]);
  }

  function renderAlternatives(snapshot) {
    const target = byId('alternatives-table');
    try {
      alternatives = globalThis.DFModel.alternatives(snapshot.distributions, snapshot);
    } catch (error) {
      alternatives = null;
      target.replaceChildren();
      return;
    }
    const names = snapshot.distributions.map(d => d.name);
    const rows = alternatives.rows.map(row => {
      if (row.skipped) return ['去除 ' + row.name, ...names.map(() => '—'), '—', row.skipped, ''];
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '加入实验';
      button.onclick = () => experiments.candidate(snapshot, { label: '去除 ' + row.name, q: snapshot.q,
        dmin: snapshot.dmin, dmax: snapshot.dmax, weights: row.weights });
      return ['去除 ' + row.name, ...row.weights.map(percent), row.rmse.toFixed(2),
        (row.delta >= 0 ? '+' : '') + row.delta.toFixed(2) + (row.delta < 0.1 ? ' · 相当' : ''), button];
    });
    globalThis.ThepackTables.table(target, ['方案', ...names, 'RMSE', 'ΔRMSE', '试配'],
      rows.length ? rows : [['只有一种粉体，或没有占比大于零的粉体可去除。', ...names.map(() => ''), '', '', '']]);
  }

  function renderCPM() {
    const tile = byId('cpm-metric');
    const parts = snapshotNow && report ? snapshotNow.distributions.map(d => ({ key: d.sampleKey || d.name })) : null;
    const weights = report?.recipe.map(p => p.volume);
    const usable = cpm && parts && parts.every((p, i) => !(weights[i] > 0) || cpm.model.powders.has(p.key));
    tile.hidden = !usable || packingCalibrated;
    composite.setCPM(cpm);
    if (!usable) return;
    const phi = globalThis.ThepackCPM.predict(parts, weights, cpm.model);
    byId('cpm-phi').textContent = percent(phi);
    byId('cpm-note').textContent = cpm.label + ' · K ' + cpm.model.k.toFixed(2);
  }

  function render(result, snapshot) {
    const { hasImages, hasLaser, distributions } = snapshot;
    snapshotNow = snapshot;
    experiments.set(snapshot,result);
    evidence = globalThis.ThepackObservationFields.observationReport(distributions);
    globalThis.ThepackTables.table(byId('observation-table'), evidence.head, evidence.rows);
    byId('observation-warning').textContent = evidence.note;
    report = result;
    const single = result.recipe.length === 1;
    byId('empty').hidden = true;
    byId('report').hidden = false;
    // Replay the staggered entrance for each new result (CSS honours reduced motion).
    byId('report').classList.remove('is-entering');
    void byId('report').offsetWidth;
    byId('report').classList.add('is-entering');
    recipeButton.hidden = false;
    disclosure.close();
    byId('result-context').hidden = false;
    byId('result-context').textContent = result.recipe.length + ' 种粉体 · Dinger–Funk 模型' +
      (result.constrained ? ' · 含配比约束' : '');
    byId('band-section').open = false;
    sensitivity.set(snapshot);
    byId('export-report').disabled = false;
    byId('blend-label').textContent = single ? '输入样品' : '建议配比';
    byId('blend-summary-label').textContent = (single ? '输入样品' : '建议配比') + ' · 固体体积（质量）';
    recipeSummary(result);
    byId('rmse').textContent = result.rmse.toFixed(2);
    byId('range-value').textContent = shortSize(result.dmin) + '–' + shortSize(result.dmax);
    byId('range-value').title = sizeText(result.dmin) + '–' + sizeText(result.dmax) + ' μm';
    const rangeLabel = snapshot.range === 'full' ? 'D0–D100' : 'D1–D99';
    byId('range-note').textContent = 'μm · q ' + sizeText(result.q) + ' · 自动 ' + rangeLabel;
    byId('tails').textContent = '范围外 · 细端 ' + percent(result.bands[0].actual) + ' · 粗端 ' + percent(result.bands.at(-1).actual);
    byId('fine-note').hidden = result.unresolvedFine.length === 0;
    byId('fine-note').textContent = result.unresolvedFine.join('、') +
      ' 的首个粒径点已有通过量。该体积集中记在首点，细端分布未知。';
    byId('image-note').hidden = !hasImages;
    byId('laser-note').hidden = !hasLaser;
    byId('density-note').hidden = result.recipe.every(item => item.mass !== null);
    replaceRows('recipe', result.recipe.map(({ name, volume, mass, bound }, i) =>
      [name, percent(volume), mass === null ? '—' : percent(mass), constraintText(snapshot.bounds?.[i], bound)]));
    disclosure.setRecipe(result.recipe, byId('recipe').rows);
    presentation = view.show(result, distributions);
    const worst = worstBand(presentation.bands);
    byId('worst-band').textContent = intervalText(worst, shortSize);
    byId('worst-note').textContent = 'μm · 当前 ' + percent(worst.blendVol) + ' · 目标 ' + percent(worst.targetVol) +
      (worst.delta > 0 ? ' · 偏少' : ' · 偏多');
    renderAlternatives(snapshot);
    composite.set(snapshot, result);
    packing.set(snapshot, result);
    renderCPM();
    const heading = byId('band-head');
    while (heading.cells.length > 4) heading.deleteCell(-1);
    if (!single) for (const { name } of result.recipe) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = name;
      heading.append(cell);
    }
    replaceRows('bands', presentation.bands.map(band => {
      const delta = (100 * band.delta).toFixed(2);
      return [intervalText(band, sizeText), percent(band.blendVol), percent(band.targetVol),
        Number(delta) > 0 ? '+' + delta : Number(delta) === 0 ? '0.00' : delta,
        ...(single ? [] : band.components.map(percent))];
    }));
    Array.from(byId('bands').rows).forEach((row, index) => { row.dataset.band = index; });
    setStale(false);
    workspace.step('grading', 'RMSE ' + result.rmse.toFixed(2), 'done');
  }

  function constraintText(bound, active) {
    if (!bound) return '—';
    const text = bound.min === bound.max ? '锁定 ' + percent(bound.min)
      : percent(bound.min) + '–' + percent(bound.max);
    return active ? text + ' · ' + boundText[active] : text;
  }

  function clear(message) {
    report = null;
    evidence = null;
    recipeButton.hidden = true;
    disclosure.close();
    byId('result-context').hidden = true;
    experiments.set(null,null);
    sensitivity.set(null);
    composite.set(null, null);
    packing.set(null, null);
    presentation = null;
    snapshotNow = null;
    alternatives = null;
    byId('cpm-metric').hidden = true;
    workspace.step('grading', '未计算');
    byId('empty-text').textContent = message;
    byId('empty').hidden = false;
    byId('report').hidden = true;
    byId('export-report').disabled = true;
    view.reset();
    setStale(false);
  }

  function setStale(value, legacy = false) {
    stale = value;
    const banner = byId('result-stale');
    banner.textContent = legacy ? '已打开旧版方案，请重新计算以更新结果。' : '结果已过期，请重新计算。';
    banner.hidden = !stale;
    for (const id of ['export-curve', 'export-recipe', 'export-bands']) byId(id).disabled = !report || stale;
    view.setStale(stale);
    experiments.setStale(stale);
    sensitivity.setStale(stale);
    composite.setStale(stale);
    packing.setStale(stale);
    byId('alternatives-table').querySelectorAll('button').forEach(button => { button.disabled = stale; });
    if (report) workspace.step('grading', stale ? '已过期' : 'RMSE ' + report.rmse.toFixed(2), stale ? 'stale' : 'done');
  }

  function download(name, rows) {
    downloadBlob(name, new Blob(['\uFEFF', encodeRows(rows)], { type: 'text/csv;charset=utf-8' }));
  }

  function downloadBlob(name, blob) {
    const url = URL.createObjectURL(blob);
    downloadURL(name, url);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function downloadURL(name, url) {
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
  }

  exportCurve.addEventListener('click', () => {
    if (!report) return;
    const rows = report.curve.map(point => [point.size, point.target * 100,
      point.blend * 100, point.side]);
    download('df-curve.csv', [['size_um', 'target_cpft_pct', 'blend_cpft_pct', 'side'], ...rows]);
  });
  byId('export-recipe').addEventListener('click', () => {
    if (!report) return;
    const bounds = snapshotNow?.bounds;
    const rows = report.recipe.map(({ name, density, volume, mass }, i) =>
      [name, density, 100 * volume, mass === null ? null : 100 * mass,
        bounds?.[i] ? 100 * bounds[i].min : null, bounds?.[i] ? 100 * bounds[i].max : null]);
    download('df-recipe.csv', [['powder', 'density_g_cm3', 'volume_pct', 'mass_pct', 'min_volume_pct', 'max_volume_pct'], ...rows]);
  });
  byId('export-bands').addEventListener('click', () => {
    if (!report) return;
    const rows = report.bands.map(({ lower, upper, actual, target }) =>
      [lower, upper, actual * 100, target * 100, (target - actual) * 100]);
    download('df-bands.csv', [['lower_um', 'upper_um', 'actual_pct', 'target_pct', 'delta_pp'], ...rows]);
  });
  byId('export-curve-png').addEventListener('click', () => downloadURL('Thepack-累计曲线.png', view.curvePNG()));
  byId('export-frequency-png').addEventListener('click', () => downloadURL('Thepack-区间频率.png', view.frequencyPNG()));
  byId('export-preview-png').addEventListener('click', () => {
    const image = view.previewPNG();
    if (image) downloadURL('Thepack-三维示意.png', image);
  });
  byId('export-report').addEventListener('click', () => {
    if (!presentation) return;
    const notes = ['fine-note', 'image-note', 'laser-note'].map(byId)
      .filter(note => !note.hidden).map(note => note.textContent);
    const html = globalThis.ThepackReport.build({ result: presentation, stale, notes,
      sensitivity: sensitivity.report(), sections: [packing.report(), alternativesSection(), composite.report(), evidence,
        ...experiments.report()].filter(Boolean),
      curve: view.curvePNG(), visiblePowders: view.visiblePowders(),
      frequency: view.frequencyPNG(), preview: view.previewPNG(), previewNote: view.previewNote() });
    downloadBlob('Thepack-级配报告.html', new Blob([html], { type: 'text/html;charset=utf-8' }));
  });

  function alternativesSection() {
    if (!alternatives?.rows.length || !snapshotNow) return null;
    const names = snapshotNow.distributions.map(d => d.name);
    return { title: '替代配方 · 各去除一种粉体', head: ['方案', ...names, 'RMSE（百分点）', 'ΔRMSE'],
      rows: alternatives.rows.map(row => row.skipped ? ['去除 ' + row.name, ...names.map(() => '—'), '—', row.skipped]
        : ['去除 ' + row.name, ...row.weights.map(percent), row.rmse.toFixed(2), row.delta.toFixed(2)]) };
  }

  workspace.on('packing', detail => {
    packingCalibrated = !!detail?.calibrated;
    composite.setPacking(detail);
    if (report && snapshotNow) renderCPM();
  });
  workspace.on('composite-source', source => composite.useSource(source));
  workspace.on('cpm', detail => {
    cpm = detail;
    sensitivity.setCPM(detail);
    if (report) renderCPM();
    else composite.setCPM(null);
  });

  function study() {
    return { experimentBook: experiments.get(), experimentView: experiments.settings(),
      sensitivity: sensitivity.settings(), composite: composite.settings(), packing: packing.settings() };
  }
  function restoreStudy(current) {
    experiments.restore(current.experimentBook, current.experimentView);
    sensitivity.restore(current.sensitivity);
    packing.restore(current.packing);
    composite.restore(current.composite);
  }
  globalThis.DFResults = { study, restoreStudy, clear, render, setStale, download, downloadBlob, sizeText };
})();

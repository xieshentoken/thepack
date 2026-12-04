(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const exportsMenu = byId('result-exports');
  const compact = matchMedia('(max-width: 760px)');
  function fitExportMenu() { exportsMenu.open = !compact.matches; }
  compact.addEventListener('change', fitExportMenu);
  fitExportMenu();
  function closeExports(returnFocus) {
    if (!compact.matches || !exportsMenu.open) return;
    exportsMenu.open = false;
    if (returnFocus) exportsMenu.querySelector('summary').focus();
  }
  document.addEventListener('click', event => {
    if (!exportsMenu.contains(event.target)) closeExports(false);
    else if (event.target.closest('button')) closeExports(true);
  });
  exportsMenu.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeExports(true);
  });
  exportsMenu.addEventListener('focusout', event => {
    if (event.relatedTarget && !exportsMenu.contains(event.relatedTarget)) closeExports(false);
  });
  const { adapt, intervalText } = globalThis.ThepackResultsData;
  const palette = globalThis.Thepack.palette;
  const preview = globalThis.ThepackPreview.mount(byId('panel-preview'), {
    onStatus: syncPreviewExport,
    onPick: info => {
      if (!result) return;
      picked = info;
      pinned = info.bandIndex;
      hovered = null;
      const label = result.powders[info.powderIndex]?.name ?? '目标分布';
      preview.setPickText('直径 ' + size(info.diameter) + ' μm · ' +
        intervalText(result.bands[info.bandIndex], size) + ' · ' + label);
      applySelection();
    },
  });
  const hooks = {
    onHover: info => { hovered = info.bandIndex; applySelection(); },
    onLeave: () => { hovered = null; applySelection(); },
    onPin: info => pin(info.bandIndex),
    onClear: clearSelection,
  };
  const curve = globalThis.ThepackCharts.mountCumulative(byId('chart'), byId('readout-curve'), hooks);
  const frequency = globalThis.ThepackCharts.mountFrequency(byId('chart-frequency'), byId('readout-frequency'), hooks);
  const previewPanel = byId('panel-preview');
  const previewError = byId('preview-error');
  let result = null;
  let powderOn = [];
  let bandOn = [];
  let hovered = null;
  let pinned = null;
  let picked = null;
  let stale = false;
  let previewDirty = false;

  function size(value) { return Number(value.toPrecision(6)).toString(); }
  const checked = name => previewPanel.querySelector('input[name="' + name + '"]:checked').value;

  function syncPreviewExport() {
    byId('export-preview-png').disabled = !result || stale || previewDirty || !preview.hasScene();
  }

  function setStale(on) {
    stale = on;
    preview.setStale(stale || previewDirty);
    byId('export-curve-png').disabled = !result || stale;
    byId('export-frequency-png').disabled = !result || stale;
    syncPreviewExport();
  }

  function applySelection() {
    const selection = hovered ?? pinned;
    curve.setSelection(selection);
    frequency.setSelection(selection);
    preview.setSelection(selection, picked?.bandIndex === selection ? picked.instanceId : null);
    for (const row of byId('bands').rows) {
      row.classList.toggle('is-selected', Number(row.dataset.band) === selection);
    }
  }

  function pin(index) {
    pinned = pinned === index ? null : index;
    picked = null;
    applySelection();
  }

  function clearSelection() {
    hovered = pinned = picked = null;
    applySelection();
  }

  function toggle(label, color, changed) {
    const group = document.createElement('label');
    const box = document.createElement('input');
    const swatch = document.createElement('span');
    box.type = 'checkbox';
    box.checked = true;
    box.addEventListener('change', () => changed(box.checked));
    swatch.className = 'swatch';
    group.style.setProperty('--series-color', color);
    swatch.setAttribute('aria-hidden', 'true');
    group.append(box, swatch, label);
    return group;
  }

  function updateVisibility() {
    curve.setPowderOn(powderOn);
    preview.setVisibility(bandOn, powderOn);
  }

  function seedFor(values) {
    let hash = 2166136261;
    for (const character of JSON.stringify(values)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return hash >>> 0;
  }

  // Three.js (≈670 KB) loads only when the 3D section is first opened.
  const previewDetails = byId('preview-details');
  let threeLoading = null;
  function loadThree() {
    if (globalThis.THREE) return Promise.resolve();
    if (!threeLoading) {
      threeLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'vendor/three/three.min.js';
        script.onload = resolve;
        script.onerror = () => { threeLoading = null; reject(new Error('无法载入本地 three.js。')); };
        document.head.append(script);
      });
    }
    return threeLoading;
  }
  previewDetails.addEventListener('toggle', () => {
    if (!previewDetails.open || !result || preview.hasScene()) return;
    byId('preview-status').textContent = '正在载入三维组件…';
    loadThree().then(regeneratePreview, error => {
      previewError.textContent = error.message;
      previewError.hidden = false;
    });
  });

  function regeneratePreview() {
    if (!result) return;
    if (!previewDetails.open) {
      previewDirty = false;
      setStale(stale);
      return;
    }
    if (!globalThis.THREE) {
      loadThree().then(regeneratePreview, () => {});
      return;
    }
    const controls = ['preview-cutoff', 'preview-budget', 'preview-box', 'preview-gap'].map(byId);
    previewError.hidden = true;
    if (controls.some(control => !control.validity.valid)) {
      previewError.textContent = '请检查截止粒径、实例预算、容器边长和最小间隙。';
      previewError.hidden = false;
      return;
    }
    const [cutoff, budget, boxFactor, minSep] = controls.map(control => control.valueAsNumber);
    const boxSize = boxFactor * result.dMax;
    const boxVolume = boxSize ** 3;
    if (!Number.isFinite(boxVolume) || !boxVolume || !Number.isFinite(Math.fround(boxSize)) || !Math.fround(result.dMax)) {
      previewError.textContent = '当前粒径尺度超出三维视口的范围。';
      previewError.hidden = false;
      return;
    }
    const source = checked('preview-source');
    const boundary = checked('preview-boundary');
    const { diameters, blend, target, components } = result.curve;
    const cumulative = source === 'blend' ? blend : target;
    const weights = result.powders.map(powder => powder.volume);
    const seed = seedFor([diameters, cumulative, cutoff, budget, boxFactor, minSep, boundary, weights]);
    previewDirty = false;
    preview.generate({
      seed, diameters, cumulative, weights, cutoff: Number.isFinite(cutoff) ? cutoff : null,
      budget, boxFactor, boundary, minSep, maxAttempts: 32,
      dMin: result.dMin, dMax: result.dMax, sourceSizes: result.sourceSizes,
      bands: result.bands.slice(1, -1),
      components: source === 'blend' ? components : null,
    });
    preview.setColorMode(checked('preview-color'));
    updateVisibility();
    preview.setSection(Number(byId('preview-section').value) / 100);
    setStale(stale);
  }

  function show(analysis, distributions) {
    result = adapt(analysis, distributions);
    preview.reset();
    powderOn = result.powders.map(() => true);
    bandOn = result.bands.map(() => true);
    previewDirty = false;
    byId('powder-legend').replaceChildren(...result.powders.map((powder, index) =>
      toggle(powder.name, palette.powder(index), visible => {
        powderOn[index] = visible;
        updateVisibility();
      })));
    byId('band-toggles').replaceChildren(...result.bands.slice(1, -1).map(band =>
      toggle(intervalText(band, size), palette.band(band.index), visible => {
        bandOn[band.index] = visible;
        updateVisibility();
      })));
    curve.setResult(result, powderOn);
    frequency.setResult(result);
    curve.resize();
    frequency.resize();
    clearSelection();
    setStale(stale);
    regeneratePreview();
    return result;
  }

  function reset() {
    result = null;
    preview.reset();
    curve.setResult(null);
    frequency.setResult(null);
    setStale(false);
  }

  previewPanel.addEventListener('change', event => {
    if (event.target.name === 'preview-color') preview.setColorMode(checked('preview-color'));
    else if (['preview-source', 'preview-boundary'].includes(event.target.name) ||
      ['preview-cutoff', 'preview-budget', 'preview-box', 'preview-gap'].includes(event.target.id)) {
      previewDirty = true;
      setStale(stale);
    }
  });
  byId('preview-section').addEventListener('input', event => preview.setSection(Number(event.target.value) / 100));
  byId('update-preview').addEventListener('click', regeneratePreview);
  byId('frame-preview').addEventListener('click', () => preview.frame());
  byId('reveal-preview').addEventListener('click', () => preview.reveal());
  const bands = byId('bands');
  const bandIndex = event => Number(event.target.closest('tr[data-band]')?.dataset.band);
  bands.addEventListener('pointerover', event => { hovered = bandIndex(event); if (Number.isNaN(hovered)) hovered = null; applySelection(); });
  bands.addEventListener('pointerleave', hooks.onLeave);
  bands.addEventListener('click', event => { const index = bandIndex(event); if (!Number.isNaN(index)) pin(index); });

  globalThis.ThepackResultsView = { show, setStale, reset, curvePNG: curve.toPNG, frequencyPNG: frequency.toPNG,
    visiblePowders: () => [...powderOn],
    previewPNG: () => previewDirty ? null : preview.toPNG(),
    previewNote: () => ['preview-occ', 'preview-fine', 'preview-miss', 'preview-note']
      .map(id => byId(id).textContent).filter(Boolean).join(' ') };
})();

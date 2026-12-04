(() => {
  'use strict';

  const { analyze, resolveSettings } = globalThis.DFModel;
  const { inspectInputs } = globalThis.DFInput;
  const { setup: setupRegistryPicker, inspectSelections } = globalThis.ThepackRegistryPicker;
  const { clear, render, setStale, download, downloadBlob, sizeText } = globalThis.DFResults;
  const { encode: encodeSession, decode: decodeSession, fingerprint } = globalThis.ThepackSession;
  const byId = id => document.getElementById(id);
  const settings = byId('settings');
  const files = byId('files');
  const csv = byId('csv');
  const format = byId('format');
  const calculate = byId('calculate');
  const parameterError = byId('parameter-error');
  const status = byId('validation-status');
  const entries = byId('validation-entries');
  const sampleDetails = byId('sample-details');
  const saveSession = byId('save-session');
  const rangeMode = byId('range-mode');
  const workspace = globalThis.ThepackWorkspace;
  const densityFields = globalThis.DFDensityFields.setupDensityFields(() => {
    byId('error').hidden = true;
    checkParameters();
  });
  const edited = fn => (...args) => { workspace.markDirty(); return fn(...args); };
  const fileImport = globalThis.DFFileImport.setupFileImport({
    picker: byId('file-drop'), input: files, count: byId('file-count'), onChange: edited(recheck),
  });
  const observationFields = globalThis.ThepackObservationFields.setup(recheck);
  const registryPicker = setupRegistryPicker(edited(recheck));
  const parameterFields = [byId('modulus'), byId('minimum'), byId('maximum')];
  // Constraint drafts survive re-inspection; keyed by powder name.
  let constraintDrafts = new Map();
  const example = [
    ['size_um', '细粉', '中粉', '粗粉'],
    ['density_g_cm3', 2.6, 3.1, 3.5],
    [0.2, 0, 0, 0], [0.5, 20, 0, 0], [1, 65, 0, 0], [2, 95, 5, 0],
    [5, 100, 40, 0], [10, 100, 80, 2], [20, 100, 100, 15], [50, 100, 100, 55], [100, 100, 100, 100],
  ];
  const kindNames = {
    'laser-bettersize': 'Bettersize · 累计体积分布',
    'laser-cumulative': '激光粒度 · 累计体积通过率',
    'laser-intervals': '激光粒度 · 区间体积百分比',
    'registry-volume': 'Registry · 体积分布',
    particles: '逐颗粒 · 球形体积估算', 'legacy-bins': '原项目分档',
    bins: '分档体积权重', percent: '累计通过率（%）', fraction: '累计通过率（0–1）',
  };
  const formatHints = {
    auto: '可直接选 Bettersize XLSX 报告。文本表推荐使用粒径和 Volume Under (%) 或 Q3 (%)。',
    bins: '适用于体积权重宽表。每行是区间上界及该档权重，首行可用零权重注明第一档下界。',
    percent: '每列用 0–100 的数字填写体积累计通过率，末行应达到 100。',
    fraction: '每列用 0–1 的数字填写体积累计通过率，末行应达到 1。',
  };
  let inspection = null;
  let resolved = null;
  let revision = 0;
  let timer;
  let computed = null;
  let computedKey = null;
  let legacySession = false;
  let openAttempt = 0;
  let inspectionPending = false;
  let saving = false;

  function updateSaveState() {
    saveSession.disabled = inspectionPending || saving;
  }

  function stepSamples() {
    if (!inspection) workspace.step('samples', inspectionPending ? '检查中' : '待导入');
    else if (inspection.valid) workspace.step('samples', inspection.distributions.length + ' 种粉体', 'done');
    else workspace.step('samples', '需修正', 'error');
  }

  function renderConstraints() {
    const details = byId('constraint-details');
    const distributions = inspection?.valid ? inspection.distributions : [];
    details.hidden = distributions.length < 2;
    if (details.hidden) return;
    const input = (name, index) => {
      const field = document.createElement('input');
      field.type = 'number';
      field.min = '0';
      field.max = '100';
      field.step = 'any';
      field.inputMode = 'decimal';
      field.placeholder = index ? '100' : '0';
      field.value = constraintDrafts.get(name)?.[index] ?? '';
      field.setAttribute('aria-label', name + (index ? ' 最大' : ' 最小') + '体积占比（%）');
      field.addEventListener('input', () => {
        const draft = [...(constraintDrafts.get(name) ?? ['', ''])];
        draft[index] = field.value;
        constraintDrafts.set(name, draft);
        byId('error').hidden = true;
        checkParameters();
      });
      return field;
    };
    globalThis.ThepackTables.table(byId('constraint-table'), ['粉体', '最小 %', '最大 %'],
      distributions.map(d => [d.name, input(d.name, 0), input(d.name, 1)]));
    if ([...constraintDrafts.values()].some(([a, b]) => a || b)) details.open = true;
  }

  function readBounds(distributions) {
    let any = false;
    const bounds = distributions.map(d => {
      const [min, max] = constraintDrafts.get(d.name) ?? ['', ''];
      if (!min && !max) return null;
      any = true;
      const parse = (text, fallback) => {
        if (!text) return fallback;
        const value = Number(text);
        if (!(Number.isFinite(value) && value >= 0 && value <= 100)) throw new Error(d.name + ' 的配比约束须在 0–100% 之间。');
        return value / 100;
      };
      return { min: parse(min, 0), max: parse(max, 1) };
    });
    return any ? bounds : null;
  }

  function showPendingEntries(names, removeAt, fallback) {
    sampleDetails.hidden = false;
    entries.hidden = false;
    entries.replaceChildren(...names.map((name, index) => {
      const item = document.createElement('li');
      const title = document.createElement('strong');
      const detail = document.createElement('span');
      title.textContent = name;
      detail.className = 'entry-detail';
      detail.textContent = '正在检查…';
      item.append(title, detail);
      if (removeAt) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'entry-remove';
        remove.textContent = '移除';
        remove.setAttribute('aria-label', '移除 ' + name);
        remove.addEventListener('click', () => {
          removeAt(index);
          const next = entries.children[Math.min(index, entries.children.length - 1)]?.querySelector('button');
          (next ?? fallback).focus();
        });
        item.append(remove);
      }
      return item;
    }));
  }

  function showInspection(result, sources, restoredDensities) {
    status.textContent = result.valid ? '通过 · ' + result.distributions.length + ' 种粉体'
      : result.duplicates.length ? '重复的粉体名称：' + result.duplicates.join('、')
        : '请检查下列输入。';
    status.dataset.state = result.valid ? 'valid' : 'error';
    if (!result.valid) sampleDetails.open = true;
    result.entries.forEach((entry, index) => {
      const item = entries.children[index];
      const recordUnit = ['laser-bettersize', 'registry-volume'].includes(entry.kind) ? ' 档 · ' : ' 行 · ';
      item.querySelector('.entry-detail').textContent = entry.error ??
        (kindNames[entry.kind] + ' · ' + entry.records + recordUnit +
          (entry.unit === 'μm' ? 'μm' : entry.unit + ' 已换算为 μm'));
      item.dataset.state = entry.error ? 'error' : 'valid';
      if (!entry.error) {
        densityFields.append(item, entry.distributions, sources[index], restoredDensities);
        observationFields.append(item, entry, settings.elements.source.value === 'registry');
      }
    });
  }

  function checkParameters({ keepSavedResult = false } = {}) {
    resolved = null;
    parameterError.hidden = true;
    parameterFields.forEach(field => field.removeAttribute('aria-invalid'));
    const distributions = inspection?.valid ? inspection.distributions : [];
    let inferred = null;
    try {
      if (distributions.length) {
        const auto = resolveSettings(distributions, { range: rangeMode.value });
        inferred = [auto.dmin, auto.dmax];
      }
    } catch { inferred = null; }
    parameterFields.slice(1).forEach((field, i) => {
      field.placeholder = inferred ? sizeText(inferred[i]) + '（自动）' : '自动';
    });
    if (distributions.length) {
      try {
        const invalid = parameterFields.filter((field, index) => field.validity.badInput ||
          ((field.value || index === 0) && !(field.valueAsNumber > 0 && Number.isFinite(field.valueAsNumber))));
        if (invalid.length) {
          invalid.forEach(field => field.setAttribute('aria-invalid', 'true'));
          throw new Error('分布模量和已填写的粒径必须为正数。');
        }
        const [q, dmin, dmax] = parameterFields.map(field => field.value ? field.valueAsNumber : undefined);
        const bounds = readBounds(distributions);
        globalThis.DFModel.resolveBounds(distributions.length, bounds);
        resolved = { ...resolveSettings(distributions, { q, dmin, dmax, range: rangeMode.value }), bounds };
      } catch (error) {
        parameterError.textContent = error.message;
        parameterError.hidden = false;
      }
    }
    const validDensities = densityFields.isValid();
    calculate.disabled = !resolved || !validDensities;
    if (!validDensities) sampleDetails.open = true;
    // While reopening a plan, keep its saved result visible until its files have been checked.
    if (keepSavedResult) return;
    const current = computed && calculationSnapshot();
    setStale(legacySession || (computed !== null && (!current || fingerprint(current, !!computed.distributions[0].observations) !== computedKey)), legacySession);
  }

  function calculationSnapshot() {
    if (!resolved || !densityFields.isValid()) return null;
    const { q, dmin, dmax, range, bounds } = resolved;
    return { q, dmin, dmax, range, bounds, distributions: densityFields.getDistributions(),
      hasImages: inspection.entries.some(entry => entry.kind === 'particles'),
      hasLaser: inspection.entries.some(entry => entry.kind.startsWith('laser-') || entry.kind === 'registry-volume'),
    };
  }

  async function validate(expected, autoCalculate, restoredDensities, keepDetails) {
    const source = settings.elements.source.value;
    const useFiles = source === 'files';
    const useRegistry = source === 'registry';
    const activeFiles = useFiles ? fileImport.getFiles() : [];
    const selections = useRegistry ? registryPicker.getSelections() : [];
    const text = source === 'paste' ? csv.value : '';
    if (!activeFiles.length && !selections.length && !text.trim()) {
      status.textContent = useRegistry ? '加入 Registry 粒度测量后自动检查。'
        : useFiles ? '选择或拖入文件后自动检查格式。' : '粘贴数据后自动检查格式。';
      return;
    }
    status.textContent = '正在检查数据…';
    const sources = useRegistry ? selections : activeFiles;
    showPendingEntries(source === 'paste' ? ['粘贴内容'] : sources.map(item => item.name),
      useRegistry ? registryPicker.remove : useFiles ? fileImport.remove : null,
      useRegistry ? byId('registry-measurement') : files);
    const raw = useRegistry ? inspectSelections(selections)
      : await inspectInputs({ files: activeFiles, text, mode: format.value });
    if (expected !== revision) return;
    const result = globalThis.ThepackObservations.groupEntries(raw.entries,source,selections,observationFields.get());
    if (keepDetails) result.entries.forEach(entry => { entry.openId = keepDetails; });
    inspection = result;
    showInspection(result, sources, restoredDensities);
    renderConstraints();
    checkParameters();
    stepSamples();
    if (autoCalculate && resolved) settings.requestSubmit();
  }

  function recheck({ delay = 0, autoCalculate = false, restoredDensities, keepDetails, keepSavedResult = false } = {}) {
    const expected = ++revision;
    clearTimeout(timer);
    inspectionPending = true;
    updateSaveState();
    inspection = null;
    densityFields.reset();
    status.textContent = '';
    delete status.dataset.state;
    entries.hidden = true;
    sampleDetails.hidden = true;
    entries.replaceChildren();
    byId('error').hidden = true;
    renderConstraints();
    checkParameters({ keepSavedResult });
    stepSamples();
    async function run() {
      try {
        await validate(expected, autoCalculate, restoredDensities, keepDetails);
      } catch (error) {
        if (expected !== revision) return;
        inspection = null;
        checkParameters();
        status.dataset.state = 'error';
        status.textContent = '检查粒度输入失败：' + error.message;
      } finally {
        if (expected === revision) {
          inspectionPending = false;
          if (!inspection) checkParameters();
          updateSaveState();
          stepSamples();
        }
      }
    }
    if (delay) timer = setTimeout(run, delay);
    else run();
  }

  function updateSource() {
    const source = settings.elements.source.value;
    const useRegistry = source === 'registry';
    byId('file-source').hidden = source !== 'files';
    byId('paste-source').hidden = source !== 'paste';
    byId('registry-source').hidden = !useRegistry;
    byId('local-format').hidden = useRegistry;
    if (useRegistry) registryPicker.enter();
    else registryPicker.leave();
  }

  settings.addEventListener('change', event => {
    if (event.target.name !== 'source') return;
    updateSource();
    recheck();
  });
  rangeMode.addEventListener('change', () => {
    byId('error').hidden = true;
    checkParameters();
  });
  csv.addEventListener('input', () => {
    densityFields.clearPaste();
    recheck({ delay: 220 });
  });
  format.addEventListener('change', () => {
    byId('format-help').textContent = formatHints[format.value];
    recheck();
  });
  parameterFields.forEach(field => field.addEventListener('input', () => {
    byId('error').hidden = true;
    checkParameters();
  }));
  byId('example').addEventListener('click', () => {
    workspace.markDirty();
    settings.elements.source.value = 'paste';
    densityFields.clearPaste();
    csv.value = example.map(row => row.join(',')).join('\n');
    format.value = 'percent';
    byId('format-help').textContent = formatHints.percent;
    parameterFields[0].value = '0.375';
    parameterFields[1].value = '';
    parameterFields[2].value = '';
    rangeMode.value = 'robust';
    constraintDrafts = new Map();
    updateSource();
    recheck({ autoCalculate: true });
  });
  byId('template').addEventListener('click', () => {
    const template = [['size_um', '细粉', '粗粉'], ['density_g_cm3', 2.6, 3.5], [0.5, 0, 0]];
    if (format.value === 'auto') {
      download('df-laser-q3-template.csv', [['Size (μm)', 'Volume Under (%)'], [0.5, 0], [1, 25], [5, 72], [20, 100]]);
    } else if (format.value === 'bins') {
      download('df-bins-template.csv', [...template, [1, 70, 25], [4, 30, 75]]);
    } else {
      const scale = format.value === 'fraction' ? 1 : 100;
      download('df-cpft-template.csv', [...template, [1, 0.7 * scale, 0.25 * scale], [4, scale, scale]]);
    }
  });
  settings.addEventListener('submit', event => {
    event.preventDefault();
    const snapshot = calculationSnapshot();
    if (!snapshot) return;
    const error = byId('error');
    error.hidden = true;
    try {
      render(analyze(snapshot.distributions, snapshot), snapshot);
      computed = snapshot;
      computedKey = fingerprint(snapshot);
      legacySession = false;
      workspace.markDirty();
      if (matchMedia('(max-width: 760px)').matches) byId('curve-title').focus();
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
    }
  });

  const sessionFile = byId('session-file');
  const sessionStatus = byId('session-status');

  let sessionTimer = 0;
  function sessionMessage(message, error = false) {
    sessionStatus.hidden = false;
    sessionStatus.classList.toggle('error', error);
    sessionStatus.textContent = message;
    clearTimeout(sessionTimer);
    if (!error) sessionTimer = setTimeout(() => { sessionStatus.hidden = true; }, 6000);
  }

  function currentState() {
    return { source: settings.elements.source.value, mode: format.value, text: csv.value,
      files: fileImport.getFiles(), parameters: parameterFields.map(field => field.value),
      rangeMode: rangeMode.value,
      constraints: [...constraintDrafts].filter(([, [a, b]]) => a || b).map(([name, [a, b]]) => [name, a, b]),
      densities: densityFields.getDrafts(),
      registry: registryPicker.getSelections(), observationNotes: observationFields.get(), ...globalThis.DFResults.study(),
    };
  }
  workspace.setProvider(() => encodeSession(currentState(), computed));

  async function save() {
    if (saveSession.disabled) return;
    saving = true;
    updateSaveState();
    try {
      const json = await encodeSession(currentState(), computed);
      downloadBlob('Thepack-级配方案.json', new Blob([json], { type: 'application/json' }));
      workspace.markExported();
      sessionMessage('已导出级配方案。');
    } catch (error) {
      sessionMessage('保存方案失败：' + error.message, true);
    } finally {
      saving = false;
      updateSaveState();
    }
  }
  saveSession.addEventListener('click', save);

  // Shared by "open file" and "restore autosave"; the restore itself is not a user edit.
  async function openSessionText(text, { fromAutosave = false } = {}) {
    const attempt = ++openAttempt;
    try {
      const session = decodeSession(text);
      if (attempt !== openAttempt) return false;
      await workspace.quietly(async () => {
        const { current, computed: snapshot, legacy } = session;
        const previous = snapshot && analyze(snapshot.distributions, snapshot);
        computed = snapshot;
        computedKey = snapshot && fingerprint(snapshot);
        legacySession = legacy;
        settings.elements.source.value = current.source;
        format.value = current.mode;
        csv.value = current.text;
        rangeMode.value = current.rangeMode;
        constraintDrafts = new Map((current.constraints ?? []).map(([name, a, b]) => [name, [a, b]]));
        globalThis.DFResults.restoreStudy(current);
        densityFields.clearSamples();
        fileImport.replace(current.files);
        registryPicker.replace(current.registry ?? []);
        observationFields.replace(current.observationNotes || []);
        densityFields.clearPaste();
        parameterFields.forEach((field, index) => { field.value = current.parameters[index]; });
        byId('format-help').textContent = formatHints[current.mode];
        updateSource();
        if (previous) render(previous, snapshot);
        else clear('输入通过格式检查后，即可计算候选级配。');
        recheck({ restoredDensities: new Map(current.densities), keepSavedResult: !!previous && !legacy });
        if (fromAutosave) {
          sessionMessage('已恢复上次自动保存的工作。导出方案 JSON 可长期保存。');
        } else {
          sessionMessage(legacy ? '已读取旧版方案的输入。' : '已打开级配方案。');
        }
        if (previous && matchMedia('(max-width: 760px)').matches) byId('curve-title').focus();
      });
      if (fromAutosave) workspace.markDirty();
      else workspace.markExported('已打开');
      return true;
    } catch (error) {
      if (attempt === openAttempt) sessionMessage('打开方案失败：' + error.message, true);
      return false;
    }
  }

  const replaceAllowed = () => !workspace.isDirty() || exportedOrConfirmed();
  function exportedOrConfirmed() {
    return confirm('当前页面有改动。打开方案会替换页面内容，请先导出需要保留的工作，继续吗？');
  }
  byId('open-session').addEventListener('click', () => { if (replaceAllowed()) sessionFile.click(); });
  sessionFile.addEventListener('change', async () => {
    const file = sessionFile.files[0];
    sessionFile.value = '';
    if (file) await openSessionText(await file.text());
  });

  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      save();
    } else if (key === 'o') {
      event.preventDefault();
      if (replaceAllowed()) sessionFile.click();
    }
  });

  // Any user edit in the inputs, results or lab marks the work as unsaved (the 3D view is not saved).
  for (const type of ['input', 'change']) {
    document.addEventListener(type, event => {
      if (event.target.closest?.('#panel-preview, .file-actions, #restore-banner')) return;
      workspace.markDirty();
    }, true);
  }

  updateSource();
  byId('format-help').textContent = formatHints[format.value];
  clear('输入通过格式检查后，即可计算候选级配。');
  recheck();
  workspace.offerAutosave({
    restore: json => openSessionText(json, { fromAutosave: true }),
    canRestore: replaceAllowed,
    report: sessionMessage,
  });
})();

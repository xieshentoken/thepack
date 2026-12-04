(() => {
  'use strict';
  const B = globalThis.ThepackBook,
    CPM = globalThis.ThepackCPM;
  const { table } = globalThis.ThepackTables;
  const workspace = globalThis.ThepackWorkspace;
  const byId = (id) => document.getElementById(id);
  const percent = (x) => (x === null || x === undefined ? '—' : (100 * x).toFixed(2) + '%');
  const MODE_LABEL = { loose: '松装', tapped: '振实', wet: '湿态 / φm' };

  function setup(getBook, getCurrent, onAddOptimum) {
    const method = byId('compare-mode'),
      protocol = byId('compare-protocol');
    let groups = [],
      sections = [],
      prediction = null,
      model = null,
      optimum = null;

    function publish() {
      const label = model ? MODE_LABEL[method.value] + ' · ' + (protocol.selectedOptions[0]?.textContent || '') : '';
      workspace.emit('cpm', model ? { model, label, short: MODE_LABEL[method.value], mode: method.value } : null);
      workspace.step('cpm', model ? 'K ' + model.k.toFixed(2) : '待标定', model ? 'done' : '');
    }

    function refresh() {
      const book = getBook(),
        previous = protocol.value,
        choices = new Map();
      for (const run of book.runs)
        if ((run[method.value] ?? null) !== null) {
          const key = B.protocolKey(run.protocol, method.value, run.wet?.method);
          if (!choices.has(key)) choices.set(key, B.protocolLabel(run.protocol, method.value, run.wet?.method));
        }
      protocol.replaceChildren(...[...choices].map(([k, s]) => new Option(s, k)));
      if (choices.has(previous)) protocol.value = previous;
      groups = B.series(book, method.value, protocol.value);
      const compared = new Map(B.compare(groups).map((c) => [c.group, c]));
      const head = ['实验配方', '独立装样', '平均 φ', '样本标准差（百分点）', '95% 置信区间', '与最高均值比较（Welch p）'];
      const rows = groups.map((g) => {
        const c = compared.get(g);
        return [
          g.recipe.label,
          g.n,
          percent(g.mean),
          g.sd === null ? '—' : (100 * g.sd).toFixed(2),
          g.ci === null ? '—' : percent(g.mean - g.ci) + '–' + percent(g.mean + g.ci),
          !c ? (g.n < 3 ? '需 ≥ 3 次' : '—') : c.best ? '最高均值' : c.test.p.toFixed(3) + (c.test.p < 0.05 ? ' · 有差异' : ' · 未检出差异'),
        ];
      });
      table(byId('compare-table'), head, rows);
      const process = protocol.selectedOptions[0]?.textContent || '';
      sections = rows.length ? [{ title: MODE_LABEL[method.value] + ' · ' + process, head, rows }] : [];
      const comparable = B.comparable(groups);
      let message = '同一规程至少两种不同配方各达到三次独立装样后，用 Welch t 检验与最高均值比较。';
      if (comparable.length) {
        const keys = new Map(comparable.flatMap((g) => g.recipe.components.map((p) => [p.key, p.name])));
        const range = [...keys].map(([key, name]) => {
          const values = comparable.map((g) => g.recipe.components.find((c) => c.key === key)?.fraction || 0);
          return name + ' ' + percent(Math.min(...values)) + '–' + percent(Math.max(...values));
        });
        message =
          '与最高均值未检出显著差异（p ≥ 0.05）的配方：' +
          comparable.map((g) => g.recipe.label).join('、') +
          '。对应候选体积范围为 ' +
          range.join('，') +
          '。未检出差异不等于相同，样本量小时检验功效有限。';
      }
      byId('compare-summary').textContent = message;
      if (sections.length) sections[0].note = message;
      prediction = null;
      model = null;
      optimum = null;
      byId('cpm-table').replaceChildren();
      byId('cpm-warnings').replaceChildren();
      byId('cpm-optimum').hidden = true;
      byId('cpm-status').textContent = '单粉和二元装样用于标定，三元及以上装样留作独立配方检验。';
      publish();
    }
    method.onchange = refresh;
    protocol.onchange = refresh;

    // The recipe that maximises CPM φ for the powders of the current calculation.
    function refreshOptimum() {
      const box = byId('cpm-optimum');
      optimum = null;
      box.hidden = true;
      const current = getCurrent();
      if (!model || !current) return;
      const ds = current.ds;
      const parts = ds.map((d) => ({ key: d.sampleKey || d.name }));
      const calibrated = parts.map((p) => model.powders.has(p.key));
      if (!calibrated.some(Boolean)) return;
      const bounds = current.settings.bounds;
      const lower = ds.map((_, i) => (calibrated[i] ? bounds?.[i]?.min ?? 0 : 0));
      const upper = ds.map((_, i) => (calibrated[i] ? bounds?.[i]?.max ?? 1 : 0));
      try {
        if (ds.some((_, i) => !calibrated[i] && (bounds?.[i]?.min ?? 0) > 0)) throw new Error('未标定的粉体设有最小占比，无法求 CPM 推荐配方。');
        const result = CPM.optimize(parts, model, { lower, upper });
        optimum = { weights: result.weights, phi: result.phi };
        table(byId('cpm-optimum-table'), ['粉体', '体积占比', '状态'], [
          ...ds.map((d, i) => [d.name, percent(result.weights[i]), calibrated[i] ? '已标定' : '未标定，固定为 0']),
          ['预测 φ', percent(result.phi), MODE_LABEL[method.value]],
        ]);
        box.hidden = false;
      } catch (e) {
        byId('cpm-status').textContent += ' ' + e.message;
      }
    }
    byId('cpm-add-optimum').onclick = () => {
      const current = getCurrent();
      if (!optimum || !current) return;
      onAddOptimum(current.settings, optimum.weights, 'CPM 推荐 · ' + MODE_LABEL[method.value] + ' · K=' + model.k.toFixed(2));
    };

    byId('run-cpm').onclick = () => {
      byId('cpm-status').textContent = '正在标定，并用参数自助法估计 K 的区间…';
      byId('cpm-status').setAttribute('aria-busy', 'true');
      byId('run-cpm').disabled = true;
      // Let the status paint before the calibration occupies the main thread.
      setTimeout(calibrateNow, 30);
    };
    function calibrateNow(restoring = false) {
      byId('run-cpm').disabled = false;
      byId('cpm-status').removeAttribute('aria-busy');
      try {
        const result = CPM.evaluate(getBook(), groups);
        if (!result.predictions) {
          byId('cpm-status').textContent = result.message;
          return;
        }
        const head = ['配方', '用途', '名义配比预测 φ', '按实称预测 φ', '实测平均 φ', '留出误差（百分点）'];
        const rows = result.predictions.map((p) => [
          p.label,
          p.role,
          percent(p.nominal),
          percent(p.actualWeightsPrediction),
          percent(p.measured),
          p.error === null ? '—' : ((Math.abs(p.error) < 0.00005 ? 0 : p.error) * 100).toFixed(2),
        ]);
        const [k0, k1] = result.kRange;
        const note =
          'K = ' + result.k.toFixed(3) +
          '（95% 区间 ' + k0.toFixed(2) + '–' + k1.toFixed(2) +
          (result.kRangeBasis === 'bootstrap'
            ? '，参数自助法：复测标准差 ' + (100 * result.replicateSd).toFixed(2) + '、读数不确定度 ' +
              (100 * result.readingSd).toFixed(2) + ' 个百分点'
            : '，暂无复测和读数分辨率，按 0.5 个百分点估计') + '）' +
          ' · 二元标定配方 ' + result.binaries + ' 组 · 标定 RMSE ' +
          (100 * Math.sqrt(result.loss)).toFixed(2) + ' 个百分点 · ' +
          (result.validationN
            ? '留出配方 ' + result.validationN + ' 组，平均绝对误差 ' + (100 * result.mae).toFixed(2) + ' 个百分点。'
            : '待录入三元及以上留出装样。') +
          (result.boundary ? ' K 达到搜索边界，参数辨识有限。' : '');
        byId('cpm-status').textContent = note;
        byId('cpm-warnings').replaceChildren(...result.warnings.map((text) =>
          Object.assign(document.createElement('li'), { textContent: text })));
        table(byId('cpm-table'), head, rows);
        prediction = { title: 'CPM 工况标定与检验', head, rows, note: note + ' ' + result.warnings.join(' ') };
        model = result;
        publish();
        refreshOptimum();
        if (!restoring) workspace.markDirty();
      } catch (e) {
        byId('cpm-status').textContent = '标定失败 · ' + e.message;
      }
    }
    function restore(state) {
      method.value = state?.mode || 'loose';
      refresh();
      if (state?.protocol && [...protocol.options].some((option) => option.value === state.protocol)) {
        protocol.value = state.protocol;
        refresh();
      }
      if (state?.calculated) calibrateNow(true);
    }
    return {
      refresh,
      restore,
      refreshOptimum,
      settings: () => ({ mode: method.value, protocol: protocol.value, calculated: !!prediction }),
      report: () => (prediction ? [...sections, prediction] : sections),
    };
  }
  globalThis.ThepackComparison = { setup };
})();

(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const pct = value => (value * 100).toFixed(2) + '%';
  const fmt = value => String(+value.toPrecision(5));
  const range = row => fmt(row.dmin) + '–' + fmt(row.dmax);
  const { table } = globalThis.ThepackTables;
  const DEFAULT_Q = '0.20:0.025:0.50';

  function setup(onCandidate) {
    const boundary = byId('scan-boundary'), details = byId('recipe-details');
    const inputs = ['scan-q', 'scan-min', 'scan-max'].map(byId);
    const showAll = byId('scenario-all');
    const chart = globalThis.ThepackSensitivityChart.mount(byId('chart-sensitivity'), byId('trend-legend'), byId('trend-readout'));
    let snapshot = null, plan = null, full = null, plotted = null, stale = false, cpm = null;
    let selectedBoundary = '';
    let sort = { column: null, descending: false };

    function clearPlot() {
      plotted = null;
      byId('trend-plot').hidden = true;
      chart.clear();
    }
    function invalidate(message) {
      plan = full = null;
      clearPlot();
      boundary.replaceChildren();
      boundary.disabled = true;
      byId('scan-details').hidden = true;
      byId('sensitivity-scenarios').replaceChildren();
      byId('sensitivity-ranges').replaceChildren();
      byId('sensitivity-status').textContent = message;
      byId('scan-details-status').textContent = message;
    }
    function drawBoundary() {
      if (!plan) return;
      const choice = plan.choices[boundary.selectedIndex];
      try {
        const names = snapshot.distributions.map(d => d.name);
        const data = globalThis.ThepackSensitivityChart.plotData(plan.rowsFor(choice), names);
        byId('trend-plot').hidden = false;
        byId('sensitivity-title').textContent = data.title;
        chart.show(data, snapshot.q);
        plotted = { title: data.title, boundary: choice.label + ' · ' + range(choice) + ' μm', names };
        byId('sensitivity-status').textContent = plan.skipped.length ? '已跳过无有效范围的边界组：' + plan.skipped.join('、') + '。' : '';
      } catch (error) {
        clearPlot();
        byId('sensitivity-status').textContent = error.message;
      }
    }
    // CPM φ for a scan row, when every powder with a positive share was calibrated.
    function cpmPhi(row) {
      if (!cpm || !snapshot) return null;
      const parts = snapshot.distributions.map(d => ({ key: d.sampleKey || d.name }));
      if (!parts.every((p, i) => !(row.weights[i] > 0) || cpm.model.powders.has(p.key))) return null;
      return globalThis.ThepackCPM.predict(parts, row.weights, cpm.model);
    }
    const cells = row => {
      const phi = cpmPhi(row);
      return [row.label, row.q, range(row), ...row.weights.map(pct), row.rmse.toFixed(2),
        ...(cpm ? [phi === null ? '—' : pct(phi)] : [])];
    };
    function allScenarios() {
      if (full) return full;
      const { rows, ranges } = plan.all();
      const head = ['目标边界', 'q', 'Dmin–Dmax（μm）', ...snapshot.distributions.map(d => d.name), 'RMSE（百分点）'];
      full = { rows, ranges, head };
      return full;
    }
    function sortValue(row, column) {
      const n = snapshot.distributions.length;
      if (column === 1) return row.q;
      if (column >= 3 && column < 3 + n) return row.weights[column - 3];
      if (column === 3 + n) return row.rmse;
      if (column === 4 + n) return cpmPhi(row) ?? -1;
      return null;
    }
    function drawScenarios() {
      const { rows, head } = allScenarios();
      const current = plan.choices[boundary.selectedIndex]?.label;
      let visible = showAll.checked ? rows : rows.filter(row => row.label === current);
      if (sort.column !== null) {
        visible = [...visible].sort((a, b) => {
          const d = sortValue(a, sort.column) - sortValue(b, sort.column);
          return sort.descending ? -d : d;
        });
      }
      const columns = [...head, ...(cpm ? ['CPM φ（' + cpm.short + '）'] : []), '试配'];
      table(byId('sensitivity-scenarios'), columns, visible.map(row => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = '加入实验';
        button.disabled = stale;
        button.onclick = () => { if (!stale) onCandidate(snapshot, row); };
        const values = cells(row);
        if (row.current) values[0] = values[0] + ' · 当前';
        return [...values, button];
      }));
      const scenarioTable = byId('sensitivity-scenarios');
      scenarioTable.querySelectorAll('tbody tr').forEach((tr, i) => tr.classList.toggle('is-current', !!visible[i].current));
      // Sortable numeric headers.
      if (cpm) scenarioTable.tHead.rows[0].cells[head.length].title = 'CPM 预测 φ · ' + cpm.label;
      [...scenarioTable.tHead.rows[0].cells].forEach((th, column) => {
        if (sortValue(rows[0], column) === null) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sort';
        button.textContent = th.textContent;
        const active = sort.column === column;
        th.setAttribute('aria-sort', active ? (sort.descending ? 'descending' : 'ascending') : 'none');
        if (active) button.dataset.direction = sort.descending ? 'desc' : 'asc';
        button.onclick = () => {
          sort = { column, descending: active ? !sort.descending : false };
          drawScenarios();
        };
        th.replaceChildren(button);
      });
      byId('scan-details-status').textContent = visible.length + ' 个情景' + (showAll.checked ? '（全部边界组）' : '（' + current + '）') +
        '。配比范围涵盖全部扫描边界。';
    }
    function showDetails() {
      if (!plan || details.hidden || !byId('scan-details').hidden) return;
      try {
        const { ranges } = allScenarios();
        table(byId('sensitivity-ranges'), ['组分', '最低体积占比', '最高体积占比'], ranges.map(r => [r.name, pct(r.low), pct(r.high)]));
        drawScenarios();
        byId('scan-details').hidden = false;
      } catch (error) {
        byId('scan-details-status').textContent = error.message;
      }
    }
    function calculate() {
      invalidate('');
      if (!snapshot) return;
      const [qField, minField, maxField] = inputs;
      try {
        const qs = globalThis.ThepackSensitivity.parseModuli(qField.value);
        const ends = [minField, maxField];
        const custom = ends.some(f => f.value || f.validity.badInput) ? ends.map(f => f.valueAsNumber) : null;
        plan = globalThis.ThepackSensitivity.prepare(snapshot.distributions, snapshot, qs, custom);
        boundary.replaceChildren(...plan.choices.map(c => new Option(c.label + ' · ' + range(c) + ' μm', c.label)));
        if (plan.choices.some(c => c.label === selectedBoundary)) boundary.value = selectedBoundary;
        selectedBoundary = boundary.value;
        boundary.disabled = false;
        drawBoundary();
        showDetails();
      } catch (error) {
        invalidate(error.message);
      }
    }
    inputs.forEach(input => input.addEventListener('input', () => invalidate('扫描参数已修改。点击「运行扫描」更新曲线。')));
    boundary.addEventListener('change', () => {
      selectedBoundary = boundary.value;
      drawBoundary();
      if (plan && !byId('scan-details').hidden) drawScenarios();
    });
    showAll.addEventListener('change', () => { if (plan && !byId('scan-details').hidden) drawScenarios(); });
    byId('run-sensitivity').addEventListener('click', () => { if (!stale) calculate(); });

    return {
      set(data) {
        snapshot = data;
        stale = false;
        selectedBoundary = '';
        sort = { column: null, descending: false };
        byId('sensitivity-title').textContent = data?.distributions.length === 1 ? '拟合误差随 q 的变化' : '配方随 q 的变化';
        calculate();
      },
      showDetails,
      setCPM(value) {
        cpm = value;
        if (plan && !byId('scan-details').hidden) drawScenarios();
      },
      setStale(value) {
        stale = value;
        byId('sensitivity-controls').disabled = value;
        byId('sensitivity-scenarios').querySelectorAll('tbody button').forEach(b => { b.disabled = value; });
      },
      report() {
        const trend = plotted && { ...plotted, image: chart.image() };
        if (!plan) return { trend, note: byId('sensitivity-status').textContent };
        try {
          const { head, rows, ranges } = allScenarios();
          return { trend, title: '配方敏感性', head: [...head, ...(cpm ? ['CPM φ'] : [])], rows: rows.map(cells),
            note: ranges.map(r => r.name + ' ' + pct(r.low) + '–' + pct(r.high)).join(' · ') +
              '。RMSE 只在同一目标边界内可比。' };
        } catch (error) {
          return { trend, note: error.message };
        }
      },
      settings: () => inputs.map(f => f.value),
      restore(values = [DEFAULT_Q, '', '']) {
        inputs.forEach((field, i) => { field.value = values[i]; });
        invalidate('');
      },
    };
  }
  globalThis.ThepackSensitivityView = { setup };
})();

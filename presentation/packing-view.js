/* Maximum-packing suggestions: the recipe with the largest predicted φ and which extra powder would help. */
(() => {
  'use strict';
  const byId = (id) => document.getElementById(id);
  const P = globalThis.ThepackPacking;
  const { quantile } = globalThis.DFModel;
  const { table } = globalThis.ThepackTables;
  const workspace = globalThis.ThepackWorkspace;
  const palette = globalThis.Thepack.palette;
  const pct = (x) => (x === null || x === undefined ? '—' : (100 * x).toFixed(2) + '%');
  const pp = (x) => (x >= 0 ? '+' : '') + (100 * x).toFixed(2) + ' 个百分点';
  const size = (x) => String(Number(x.toPrecision(3)));

  function setup({ onAddRecipe }) {
    const state = byId('packing-state');
    const maxSize = byId('packing-max-size');
    let snapshot = null, fit = null, stale = false, cpm = null, advice = null, addition = null;
    let drafts = new Map(); // name → [phi, bulk]
    let token = 0, timer = 0, userPickedState = false, extraPhi = P.DEFAULT_PHI;

    function options() {
      const phis = snapshot.distributions.map((d) => {
        const value = Number(drafts.get(d.name)?.[0]);
        return drafts.get(d.name)?.[0] && value > 0 && value < 1 ? value : null;
      });
      const usable = cpm && snapshot.distributions.every((d) => cpm.model.powders.has(P.keyOf(d)));
      if (state.value === 'calibrated' && !usable) throw new Error('已标定 CPM 暂不可用或未覆盖全部当前粉体。');
      const calibrated = state.value === 'calibrated' ? cpm.model : null;
      const k = calibrated ? cpm.model.k : preset().k;
      return { k, phis, calibrated, bounds: snapshot.bounds, reference: fit.recipe.map((p) => p.volume) };
    }

    // The preset actually used: falls back to loose when the calibrated model cannot be applied.
    const preset = () => P.STATES[state.value] ?? P.STATES.loose;
    function stateLabel() {
      return advice?.calibrated ? '已标定 CPM · ' + cpm.label : preset().label + ' · K ' + preset().k + ' · 未标定估计';
    }

    function drawPowders() {
      const field = (name, index, attrs) => {
        const input = document.createElement('input');
        Object.assign(input, { type: 'number', step: 'any', min: '0', ...attrs });
        input.value = drafts.get(name)?.[index] ?? '';
        return input;
      };
      const rows = snapshot.distributions.map((d) => {
        const phi = field(d.name, 0, { max: '1', placeholder: '假设 ' + P.DEFAULT_PHI.toFixed(2) });
        phi.setAttribute('aria-label', d.name + ' 单粉堆积率 φ');
        const bulk = field(d.name, 1, { placeholder: d.density ? '选填' : '需真密度' });
        bulk.setAttribute('aria-label', d.name + ' 单粉松装或振实密度（g/cm³）');
        bulk.disabled = !d.density;
        phi.addEventListener('input', () => {
          drafts.set(d.name, [phi.value, bulk.value]);
          schedule();
        });
        bulk.addEventListener('input', () => {
          const value = Number(bulk.value);
          if (d.density && value > 0) phi.value = String(Number((value / d.density).toFixed(4)));
          drafts.set(d.name, [phi.value, bulk.value]);
          schedule();
        });
        return [d.name, size(quantile(d, 0.5)), d.density ?? '—', bulk, phi];
      });
      table(byId('packing-powders'), ['粉体', 'D50（μm）', '真密度（g/cm³）', '单粉松装 / 振实密度（g/cm³）', '单粉 φ'], rows);
    }

    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(compute, 250);
    }

    function setButtons() {
      byId('packing-add').disabled = !advice || stale;
      byId('packing-use').disabled = !advice || stale;
    }

    function compute() {
      clearTimeout(timer);
      const run = ++token;
      advice = null;
      addition = null;
      byId('packing-addition').replaceChildren();
      byId('packing-addition-status').removeAttribute('aria-busy');
      byId('packing-addition-status').textContent = '';
      byId('packing-notes').replaceChildren();
      drawChart();
      setButtons();
      if (!snapshot) return;
      const status = byId('packing-summary');
      try {
        const opts = options();
        advice = P.advise(snapshot.distributions, opts);
        const names = snapshot.distributions.map((d) => d.name);
        const densities = snapshot.distributions.map((d) => d.density);
        const masses = densities.every((x) => x > 0)
          ? (() => {
            const m = advice.weights.map((w, i) => w * densities[i]);
            const total = m.reduce((a, b) => a + b, 0);
            return m.map((x) => x / total);
          })() : null;
        const rows = names.map((name, i) => [name, pct(advice.weights[i]), masses ? pct(masses[i]) : '—',
          pct(opts.reference[i]), pct(advice.singles[i]) + (advice.assumed[i] ? '（假设）' : '')]);
        table(byId('packing-table'), ['粉体', '最大堆积配比（体积）', '质量占比', '级配拟合配比', '单粉 φ'], rows);
        const best = Math.max(...advice.singles);
        status.textContent = names.length === 1
          ? '单一粉体预计 φ ' + pct(advice.phi) + ' · ' + stateLabel() + '。只有一种粉体时配比无法调整，提高 φ 需要补充其他粒径，见下方建议。'
          : '预计 φ ' + pct(advice.phi) + ' · 级配拟合配方 ' + pct(advice.reference) +
            '（' + pp(advice.phi - advice.reference) + '）· 最好的单粉 ' + pct(best) + ' · ' + stateLabel();
        byId('packing-spread').textContent = advice.spread
          ? '有粉体使用假设的单粉 φ。把假设值在 ' + P.SCENARIOS.join(' / ') + ' 之间改变，最优配比范围为：' +
            names.map((n, i) => n + ' ' + pct(advice.spread[i][0]) + '–' + pct(advice.spread[i][1])).join('，') +
            '。填写实测单粉堆积密度可缩小这一范围。'
          : '';
        const notes = [];
        if (snapshot.distributions.some((d) => quantile(d, 0.5) < 10)) {
          notes.push('含 D50 小于 10 μm 的细粉：干法下范德华力使其堆积偏松，CPM 按非黏性颗粒计算，可能高估细粉的贡献。树脂中分散良好时更接近预测。');
        }
        if (!advice.calibrated) notes.push('这是未标定估计，适合比较配方和判断方向。用「堆积实验」实测单粉、二元混粉后标定 CPM，再看推荐配方。');
        if (snapshot.bounds) notes.push('已按「配比约束」限制各粉体占比。');
        byId('packing-notes').replaceChildren(...notes.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
        byId('packing-metric').hidden = false;
        byId('packing-phi').textContent = pct(advice.phi);
        byId('packing-note').textContent = '当前配比 ' + pct(advice.reference) + ' · ' +
          (advice.calibrated ? '已标定' : preset().label + '估计');
        workspace.emit('packing', { weights: advice.weights, phi: advice.phi, label: stateLabel(), calibrated: advice.calibrated });
        setButtons();
        startAddition(run, opts);
      } catch (error) {
        status.textContent = error.message;
        byId('packing-table').replaceChildren();
        byId('packing-spread').textContent = '';
        byId('packing-metric').hidden = true;
        workspace.emit('packing', null);
      }
    }

    // The extra-powder scan runs one grid point per task so the page stays responsive.
    function startAddition(run, opts) {
      const cap = Number(maxSize.value) > 0 ? Number(maxSize.value) : null;
      // Like-for-like: the extra powder packs on its own like the median existing powder.
      const sorted = [...advice.singles].sort((a, b) => a - b);
      extraPhi = sorted[Math.floor((sorted.length - 1) / 2)];
      const plan = P.planAddition(snapshot.distributions, { model: advice.model, weights: advice.weights, phi: advice.phi,
        bounds: opts.bounds, maxSize: cap, defaultPhi: extraPhi });
      const statusEl = byId('packing-addition-status');
      if (!plan.grid.length) {
        statusEl.textContent = '最大允许粒径过小，没有可扫描的补充粒径。';
        return;
      }
      const rows = [];
      let i = 0;
      statusEl.setAttribute('aria-busy', 'true');
      const next = () => {
        if (run !== token) return;
        if (i < plan.grid.length) {
          statusEl.textContent = '正在估算补充粉体 ' + (i + 1) + ' / ' + plan.grid.length + '…';
          const row = plan.step(i++);
          if (row) rows.push(row);
          setTimeout(next, 0);
          return;
        }
        addition = plan.finish(rows);
        statusEl.removeAttribute('aria-busy');
        drawAddition(plan);
      };
      setTimeout(next, 0);
    }

    function drawAddition(plan) {
      const list = byId('packing-addition');
      const statusEl = byId('packing-addition-status');
      const items = [];
      const describe = (label, row) => {
        const li = document.createElement('li');
        li.textContent = label + '：D50 ≈ ' + size(row.d50) + ' μm（约 ' + size(row.d10) + '–' + size(row.d90) +
          ' μm，D99 ≈ ' + size(row.d99) + ' μm）的粉体约占 ' + pct(row.share) + '，预计 φ ' + pct(addition.base) +
          ' → ' + pct(row.phi) + '（' + pp(row.gain) + '）。';
        return li;
      };
      if (addition.finer) items.push(describe('补充更细的粉体', addition.finer));
      if (addition.between) items.push(describe('补在现有粒径之间', addition.between));
      if (addition.coarser) items.push(describe('补充更粗的粉体', addition.coarser));
      if (!items.length) items.push(Object.assign(document.createElement('li'), { textContent: '在扫描范围内，加入第三种粒径的粉体提高 φ 不到 0.5 个百分点。' }));
      list.replaceChildren(...items);
      statusEl.textContent = '假设补充粉体为对数正态分布，宽度与现有粉体相近（ln σ = ' + addition.sigma.toFixed(2) +
        '），单粉 φ 取现有粉体的中位数 ' + extraPhi.toFixed(2) + '。给出的是达到该侧最大增益 ' + Math.round(P.KNEE * 100) +
        '% 的、最接近现有粉体的粒径：更细或更粗还能略增 φ，但细粉易团聚、粗粉受胶层厚度限制。' +
        (addition.capped ? '已按最大允许粒径限制 D99。' : '未设最大允许粒径；用于导热界面材料时请按胶层厚度填写。');
      drawChart(plan);
    }

    // φ against the D50 of the extra powder; existing powders marked on the axis.
    function drawChart(plan) {
      const canvas = byId('chart-packing');
      const frame = canvas.parentElement;
      frame.hidden = !addition?.rows.length;
      if (frame.hidden) return;
      const width = frame.clientWidth || 600, height = 220, ratio = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      canvas.style.height = height + 'px';
      const ctx = canvas.getContext('2d');
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.fillStyle = palette.paper;
      ctx.fillRect(0, 0, width, height);
      const rows = addition.rows;
      const left = 52, right = 16, top = 26, bottom = 40;
      const xs = rows.map((r) => Math.log(r.d50));
      const x0 = Math.min(...xs, ...plan.d50s.map(Math.log)), x1 = Math.max(...xs, ...plan.d50s.map(Math.log));
      const ys = rows.map((r) => r.phi).concat(addition.base);
      const y0 = Math.floor(Math.min(...ys) * 100) / 100, y1 = Math.ceil(Math.max(...ys) * 100 + 0.5) / 100;
      const X = (d) => left + ((Math.log(d) - x0) / (x1 - x0 || 1)) * (width - left - right);
      const Y = (v) => top + (1 - (v - y0) / (y1 - y0 || 1)) * (height - top - bottom);
      ctx.font = '12px ' + palette.font;
      ctx.fillStyle = palette.muted;
      ctx.fillText('加入第 ' + (snapshot.distributions.length + 1) + ' 种粉体后的预计 φ（%）', 8, 15);
      ctx.strokeStyle = palette.grid;
      ctx.textAlign = 'right';
      for (let t = 0; t <= 4; t++) {
        const v = y0 + ((y1 - y0) * t) / 4;
        ctx.beginPath(); ctx.moveTo(left, Y(v)); ctx.lineTo(width - right, Y(v)); ctx.stroke();
        ctx.fillText((100 * v).toFixed(1), left - 6, Y(v) + 4);
      }
      ctx.textAlign = 'center';
      const ticks = globalThis.ThepackCharts.logTicks(Math.exp(x0), Math.exp(x1)).filter((t) => t.label);
      for (const tick of ticks) ctx.fillText(globalThis.ThepackCharts.tickText(tick.value), X(tick.value), height - bottom + 16);
      ctx.fillText('补充粉体 D50（μm，对数轴）', (left + width - right) / 2, height - 6);
      // Baseline without the extra powder.
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = palette.target;
      ctx.beginPath(); ctx.moveTo(left, Y(addition.base)); ctx.lineTo(width - right, Y(addition.base)); ctx.stroke();
      ctx.setLineDash([]);
      // Existing powders.
      plan.d50s.forEach((d, i) => {
        ctx.strokeStyle = palette.powder(i);
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(X(d), height - bottom); ctx.lineTo(X(d), height - bottom - 10); ctx.stroke();
      });
      ctx.lineWidth = 2;
      ctx.strokeStyle = palette.blend;
      ctx.beginPath();
      rows.forEach((r, i) => (i ? ctx.lineTo(X(r.d50), Y(r.phi)) : ctx.moveTo(X(r.d50), Y(r.phi))));
      ctx.stroke();
      for (const pick of [addition.finer, addition.between, addition.coarser].filter(Boolean)) {
        ctx.fillStyle = palette.target;
        ctx.strokeStyle = palette.ring;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(X(pick.d50), Y(pick.phi), 5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      }
      canvas.setAttribute('aria-label', '加入补充粉体后的预计堆积分数随其 D50 的变化。' +
        byId('packing-addition').textContent);
    }

    state.addEventListener('change', () => { userPickedState = true; compute(); });
    maxSize.addEventListener('input', schedule);
    byId('packing-add').addEventListener('click', () => {
      if (!advice || stale) return;
      onAddRecipe(snapshot, advice.weights, '最大堆积 · ' + (advice.calibrated ? '已标定 CPM' : preset().label + '估计'));
    });
    byId('packing-use').addEventListener('click', () => {
      if (!advice || stale) return;
      workspace.emit('composite-source', 'packing');
      byId('composite-section').scrollIntoView({ block: 'start' });
    });
    new ResizeObserver(() => { if (addition) drawChart({ d50s: snapshot.distributions.map((d) => quantile(d, 0.5)) }); })
      .observe(byId('chart-packing').parentElement);

    workspace.on('cpm', (detail) => {
      cpm = detail;
      const option = state.querySelector('option[value=calibrated]');
      const usable = !!detail && !!snapshot && snapshot.distributions.every((d) => detail.model.powders.has(P.keyOf(d)));
      option.disabled = !usable;
      option.textContent = usable ? '已标定 CPM · ' + detail.label : '已标定 CPM（待标定或未覆盖全部粉体）';
      if (usable && !userPickedState) state.value = 'calibrated';
      if (!usable && state.value === 'calibrated' && !userPickedState) state.value = 'loose';
      if (snapshot) compute();
    });

    return {
      set(nextSnapshot, nextResult) {
        snapshot = nextSnapshot;
        fit = nextResult;
        stale = false;
        if (!snapshot) {
          token++;
          clearTimeout(timer);
          advice = null;
          addition = null;
          setButtons();
          workspace.emit('packing', null);
          byId('packing-addition-status').removeAttribute('aria-busy');
          byId('packing-addition-status').textContent = '';
          byId('packing-addition').replaceChildren();
          drawChart();
          byId('packing-metric').hidden = true;
          byId('packing-table').replaceChildren();
          byId('packing-powders').replaceChildren();
          return;
        }
        drawPowders();
        if (cpm) {
          const option = state.querySelector('option[value=calibrated]');
          const usable = snapshot.distributions.every((d) => cpm.model.powders.has(P.keyOf(d)));
          option.disabled = !usable;
          option.textContent = usable ? '已标定 CPM · ' + cpm.label : '已标定 CPM（未覆盖全部粉体）';
          if (usable && !userPickedState) state.value = 'calibrated';
          if (!usable && state.value === 'calibrated' && !userPickedState) state.value = 'loose';
        }
        compute();
      },
      setStale(value) {
        stale = value;
        setButtons();
      },
      settings: () => ({ state: state.value, maxSize: maxSize.value,
        powders: [...drafts].map(([name, [phi, bulk]]) => [name, phi ?? '', bulk ?? '']) }),
      restore(saved) {
        state.value = [...state.options].some(option => option.value === saved?.state) ? saved.state : 'loose';
        userPickedState = !!saved?.state;
        maxSize.value = saved?.maxSize ?? '';
        drafts = new Map((saved?.powders ?? []).map(([name, phi, bulk]) => [name, [phi, bulk]]));
      },
      report() {
        if (!advice || !snapshot) return null;
        const rows = snapshot.distributions.map((d, i) => [d.name, pct(advice.weights[i]), pct(fit.recipe[i].volume),
          pct(advice.singles[i]) + (advice.assumed[i] ? '（假设）' : '')]);
        const extra = addition ? [addition.finer, addition.between, addition.coarser].filter(Boolean).map((r) =>
          '补充 D50 ≈ ' + size(r.d50) + ' μm 约 ' + pct(r.share) + ' → φ ' + pct(r.phi)).join('；') : '';
        return { title: '最大堆积建议', head: ['粉体', '最大堆积配比', '级配拟合配比', '单粉 φ'], rows,
          note: byId('packing-summary').textContent + ' ' + byId('packing-spread').textContent + ' ' + extra };
      },
    };
  }
  globalThis.ThepackPackingView = { setup };
})();

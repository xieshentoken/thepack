(() => {
  'use strict';
  const B = globalThis.ThepackBook,
    { table } = globalThis.ThepackTables;
  const workspace = globalThis.ThepackWorkspace;
  const byId = (id) => document.getElementById(id);
  const pct = (x) => +(100 * x).toFixed(4);
  const show = (x, u) => (x === null ? '—' : (100 * x).toFixed(2) + (u ? ' ± ' + (100 * u).toFixed(2) : '') + '%');
  const PROTOCOL = ['vessel', 'fill', 'tap', 'condition'];
  function number(label, value = '') {
    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    input.min = '0';
    input.value = value ?? '';
    input.setAttribute('aria-label', label);
    return input;
  }
  const read = (field) => (field.validity.badInput ? NaN : field.value === '' ? null : field.valueAsNumber);

  function setup() {
    let book = B.empty(),
      current = null,
      editing = null,
      stale = false,
      shares = [],
      parts = [];
    function addCustom(snapshot, weights, label) {
      if (stale) return;
      const r = add(label, snapshot.distributions, weights, null);
      drawSelect(r.id);
      say('lab-status', '已加入「' + label + '」，可录入实际称量。');
    }
    const comparison = globalThis.ThepackComparison.setup(() => book, () => current, addCustom);
    const select = byId('lab-recipe'),
      builder = byId('lab-build'),
      entry = byId('lab-entry');
    const say = (id, msg) => {
      byId(id).textContent = msg;
    };
    const selected = () => book.recipes.find((r) => r.id === select.value);

    // ---------- weighing sheet ----------
    function targetMasses(r) {
      const total = read(byId('lab-batch'));
      if (!(total > 0)) return null;
      const densities = parts.map((p) => read(p.density));
      if (densities.some((d) => !(d > 0))) return null;
      const weights = r.components.map((c, i) => c.fraction * densities[i]);
      const sum = weights.reduce((a, b) => a + b, 0);
      return weights.map((w) => (total * w) / sum);
    }
    function drawTargets() {
      const r = selected();
      if (!r) return;
      const masses = targetMasses(r);
      parts.forEach((p, i) => {
        p.target.textContent = masses ? masses[i].toFixed(masses[i] < 10 ? 3 : 2) : '—';
      });
    }

    // ---------- live checks before saving ----------
    function draftRun() {
      const r = selected();
      const protocol = Object.fromEntries(PROTOCOL.map((k) => [k, byId('lab-' + k).value.trim()]));
      const method = byId('lab-wet-method').value;
      const wet = !method ? null : method === 'oil'
        ? { method, liquidMass: read(byId('lab-liquid-mass')), liquidDensity: read(byId('lab-liquid-density')) }
        : method === 'wet' ? { method, volume: read(byId('lab-wet-volume')) }
          : { method, phi: read(byId('lab-phim')) };
      const resolution = {};
      const resVolume = read(byId('lab-res-volume')), resMass = read(byId('lab-res-mass'));
      if (resVolume !== null) resolution.volume = resVolume;
      if (resMass !== null) resolution.mass = resMass;
      return {
        id: editing || crypto.randomUUID(),
        recipeId: r.id,
        preparation: byId('lab-preparation').value.trim(),
        protocol,
        loose: read(byId('lab-loose')),
        tapped: read(byId('lab-tapped')),
        wet,
        ...(Object.keys(resolution).length ? { resolution } : {}),
        parts: parts.map((p) => ({ key: p.key, mass: read(p.mass), density: read(p.density) })),
      };
    }
    function preview() {
      const out = byId('run-preview');
      const r = selected();
      out.replaceChildren();
      out.dataset.state = '';
      if (!r) return;
      const run = draftRun();
      const lines = [];
      let problem = false;
      const masses = run.parts.map((p) => p.mass), densities = run.parts.map((p) => p.density);
      if (masses.every((m) => m > 0) && densities.every((d) => d > 0)) {
        const volumes = masses.map((m, i) => m / densities[i]);
        const solid = volumes.reduce((a, b) => a + b, 0);
        const deviation = Math.max(...volumes.map((v, i) => Math.abs(v / solid - r.components[i].fraction)));
        lines.push('固体体积 ' + solid.toFixed(3) + ' cm³ · 实际配比与目标最大相差 ' + (100 * deviation).toFixed(2) + ' 个百分点' +
          (deviation > 0.01 ? '（超过 1 个百分点，请复核称量）' : ''));
        if (deviation > 0.01) problem = true;
        for (const [key, label] of [['loose', '松装'], ['tapped', '振实']]) {
          const v = run[key];
          if (v === null) continue;
          if (!(v > 0)) { lines.push(label + '体积须为正数。'); problem = true; }
          else if (v < solid) { lines.push(label + '体积小于固体体积，请检查质量、真密度与单位。'); problem = true; }
          else lines.push(label + ' φ ≈ ' + (100 * solid / v).toFixed(2) + '%');
        }
      } else if (masses.some((m) => m !== null)) {
        lines.push('填齐各组分实称质量和真密度后显示固体体积和 φ。');
      }
      if (run.loose !== null && run.tapped !== null && run.tapped > run.loose) {
        lines.push('振实体积大于松装体积，请复核。');
        problem = true;
      }
      if (run.tapped !== null && !run.protocol.tap) {
        lines.push('振实测量需要填写振实规程。');
        problem = true;
      }
      const missing = [['preparation', '装样编号'], ['vessel', '容器'], ['fill', '装料方法']]
        .filter(([k]) => !(k === 'preparation' ? run.preparation : run.protocol[k])).map(([, l]) => l);
      if (missing.length && (run.loose !== null || run.tapped !== null || run.wet)) lines.push('尚缺：' + missing.join('、') + '。');
      out.dataset.state = problem ? 'warning' : '';
      out.append(...lines.map((text) => Object.assign(document.createElement('span'), { textContent: text })));
    }

    // ---------- protocol presets ----------
    function protocols() {
      const seen = new Map();
      for (const run of book.runs) {
        const key = B.protocolKey(run.protocol, 'tapped');
        if (!seen.has(key)) seen.set(key, run.protocol);
      }
      return [...seen.values()];
    }
    function drawPresets() {
      const list = protocols();
      byId('lab-preset').replaceChildren(new Option('—', ''),
        ...list.map((p, i) => new Option([p.vessel, p.fill, p.condition, p.tap].filter(Boolean).join(' · '), String(i))));
      for (const key of PROTOCOL) {
        const values = [...new Set(book.runs.map((run) => run.protocol[key].trim()).filter(Boolean))];
        byId('list-' + key).replaceChildren(...values.map((v) => new Option(v)));
      }
    }
    byId('lab-preset').onchange = () => {
      const p = protocols()[Number(byId('lab-preset').value)];
      if (p) for (const key of PROTOCOL) byId('lab-' + key).value = p[key];
      preview();
    };
    function showWetFields() {
      const method = byId('lab-wet-method').value;
      document.querySelectorAll('[data-wet]').forEach((label) => { label.hidden = label.dataset.wet !== method; });
    }
    byId('lab-wet-method').addEventListener('change', () => { showWetFields(); preview(); });
    entry.addEventListener('input', preview);
    byId('lab-batch').addEventListener('input', drawTargets);

    function drawRun(run = null) {
      const r = selected();
      editing = run?.id || null;
      entry.disabled = !r;
      if (!r) {
        parts = [];
        byId('lab-parts').replaceChildren();
        preview();
        return;
      }
      parts = r.components.map((p, i) => ({
        key: p.key,
        mass: number(p.name + ' 实称质量', run?.parts[i].mass),
        density: number(p.name + ' 实测真密度', run?.parts[i].density ?? p.density),
        target: document.createElement('span'),
      }));
      parts.forEach((p) => p.density.addEventListener('input', drawTargets));
      table(
        byId('lab-parts'),
        ['组分', '目标体积占比', '目标质量（g）', '实际质量（g）', '实测真密度（g/cm³）'],
        r.components.map((p, i) => [p.name, (100 * p.fraction).toFixed(2) + '%', parts[i].target, parts[i].mass, parts[i].density])
      );
      for (const key of ['preparation', 'loose', 'tapped']) byId('lab-' + key).value = run?.[key] ?? '';
      const wet = run?.wet ?? null;
      byId('lab-wet-method').value = wet?.method ?? '';
      byId('lab-liquid-mass').value = wet?.liquidMass ?? '';
      byId('lab-liquid-density').value = wet?.liquidDensity ?? '';
      byId('lab-wet-volume').value = wet?.volume ?? '';
      byId('lab-phim').value = wet?.phi ?? '';
      showWetFields();
      if (run) {
        for (const key of PROTOCOL) byId('lab-' + key).value = run.protocol[key];
        byId('lab-res-volume').value = run.resolution?.volume ?? '';
        byId('lab-res-mass').value = run.resolution?.mass ?? '';
      }
      byId('save-run').textContent = editing ? '保存更正' : '记录本次装样';
      byId('cancel-run-edit').hidden = !editing;
      const n = book.runs.filter((t) => t.recipeId === r.id).length;
      say('lab-progress', '此配方已有 ' + n + ' 次装样。每种规程建议至少三次独立装样。');
      drawTargets();
      preview();
    }
    function drawHistory() {
      const rows = book.runs.map((run) => {
        const r = book.recipes.find((r) => r.id === run.recipeId),
          v = B.measure(r, run);
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.textContent = '编辑';
        edit.onclick = () => {
          select.value = r.id;
          drawRun(run);
          byId('lab-preparation').focus();
        };
        const deviation = Math.max(...v.weights.map((w, i) => Math.abs(w - r.components[i].fraction)));
        return [
          r.label,
          run.preparation,
          run.protocol.vessel + ' · ' + run.protocol.fill,
          +v.solid.toFixed(4),
          (100 * deviation).toFixed(2),
          show(v.loose, v.uncertainty.loose),
          show(v.tapped, v.uncertainty.tapped),
          v.wet === null ? '—' : show(v.wet, v.uncertainty.wet) + ' · ' + B.WET_METHODS[run.wet.method],
          edit,
        ];
      });
      table(
        byId('lab-history'),
        ['配方', '装样', '容器与装料', '固体体积（cm³）', '配比偏差（百分点）', '松装 φ', '振实 φ', '湿态 / φm', '记录'],
        rows
      );
      drawPresets();
      comparison.refresh();
      workspace.step('lab', book.recipes.length ? book.recipes.length + ' 配方 · ' + book.runs.length + ' 次' : '无配方',
        book.runs.length ? 'done' : '');
    }
    function drawSelect(id) {
      select.replaceChildren(...book.recipes.map((r) => new Option(r.label, r.id)));
      if (id) select.value = id;
      drawRun();
      drawHistory();
    }
    function add(label, ds, weights, origin) {
      const r = B.addRecipe(book, B.recipe(label, ds, weights, origin));
      workspace.markDirty();
      return r;
    }
    function fromScenario(snapshot, r) {
      const label =
        r.label +
        ' · q=' +
        r.q +
        ' · ' +
        Number(r.dmin.toPrecision(5)) +
        '–' +
        Number(r.dmax.toPrecision(5)) +
        ' μm';
      return add(label, snapshot.distributions, r.weights, { q: r.q, dmin: r.dmin, dmax: r.dmax });
    }
    function candidate(snapshot, r) {
      if (stale) return;
      const saved = fromScenario(snapshot, r);
      drawSelect(saved.id);
      byId('lab-panel').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      select.focus({ preventScroll: true });
      say('lab-status', '已加入候选配方，可录入实际称量。');
    }
    byId('lab-three').onclick = () => {
      if (stale || !current) return;
      try {
        const qs = globalThis.ThepackSensitivity.parseModuli(byId('lab-q-list').value);
        if (!qs.length || qs.length > 12 || qs.some((q) => !(q > 0))) throw new Error('请填写 1 至 12 个正数 q。');
        const ids = qs.map((q) => {
          const base = globalThis.DFModel.analyze(current.ds, { ...current.settings, q });
          return fromScenario(current.settings, {
            ...base,
            label: '当前边界',
            weights: base.recipe.map((p) => p.volume),
          }).id;
        });
        drawSelect(ids[0]);
        say('lab-status', '已建立 ' + qs.length + ' 组 q 对照，各组请独立装样至少三次。');
      } catch (e) {
        say('lab-status', e.message);
      }
    };
    byId('lab-add-recipe').onclick = () => {
      if (stale || !current) return;
      try {
        const r = add(
          byId('lab-label').value,
          current.ds,
          shares.map((f) => f.valueAsNumber),
          null
        );
        drawSelect(r.id);
        say('lab-status', '已加入实验配方。');
      } catch (e) {
        say('lab-status', e.message);
      }
    };
    byId('make-order').onclick = () => {
      const list = byId('run-order');
      const n = Math.round(read(byId('order-replicates')) ?? 0);
      if (!book.recipes.length || !(n >= 1 && n <= 20)) {
        list.replaceChildren(Object.assign(document.createElement('li'), { textContent: '先建立实验配方，并填写 1–20 次重复。' }));
        return;
      }
      const order = B.runOrder(book.recipes, n, Date.now());
      list.replaceChildren(...order.map((slot) => Object.assign(document.createElement('li'),
        { textContent: slot.recipe.label + ' · 第 ' + slot.replicate + ' 次' })));
    };
    select.onchange = () => {
      drawRun();
      say('run-status', '');
    };
    byId('cancel-run-edit').onclick = () => drawRun();
    byId('save-run').onclick = () => {
      try {
        const r = selected();
        if (!r) throw new Error('请先选择实验配方。');
        const run = draftRun();
        if ([run.loose, run.tapped].some(Number.isNaN) || run.parts.some((p) => Number.isNaN(p.mass) || Number.isNaN(p.density)))
          throw new Error('请检查数值格式。');
        B.saveRun(book, run);
        workspace.markDirty();
        drawRun();
        drawHistory();
        say('run-status', '已记录 ' + run.preparation + '。已自动保存在本机浏览器；导出方案 JSON 可长期保留原始称量。');
      } catch (e) {
        say('run-status', e.message);
      }
    };
    function set(snapshot, result) {
      current = snapshot ? { ds: snapshot.distributions, settings: snapshot } : null;
      stale = false;
      builder.disabled = !current;
      shares = [];
      comparison.refreshOptimum();
      if (!current) {
        byId('lab-shares').replaceChildren();
        return;
      }
      shares = result.recipe.map((p) => number(p.name + ' 体积份数', pct(p.volume)));
      table(
        byId('lab-shares'),
        ['当前粉体', '体积份数'],
        current.ds.map((d, i) => [d.name, shares[i]])
      );
    }
    drawSelect();
    showWetFields();
    const viewFields = { qList: 'lab-q-list', replicates: 'order-replicates', batch: 'lab-batch',
      resVolume: 'lab-res-volume', resMass: 'lab-res-mass' };
    return {
      set,
      candidate,
      addCustom,
      setStale(v) {
        stale = v;
        builder.disabled = v || !current;
      },
      get: () => book,
      settings: () => ({ ...comparison.settings(), recipe: select.value,
        ...Object.fromEntries(Object.entries(viewFields).map(([k, id]) => [k, byId(id).value])) }),
      report: comparison.report,
      restore(v, state) {
        book = B.restore(v);
        for (const k of ['vessel', 'fill', 'tap', 'condition', 'preparation', 'loose', 'tapped', 'liquid-mass',
          'liquid-density', 'wet-volume', 'phim'])
          byId('lab-' + k).value = '';
        byId('lab-wet-method').value = '';
        const defaults = { qList: '0.25, 0.375, 0.50', replicates: '3', batch: '', resVolume: '', resMass: '' };
        for (const [k, id] of Object.entries(viewFields)) byId(id).value = state?.[k] ?? defaults[k];
        byId('run-order').replaceChildren();
        drawSelect(book.recipes.some((r) => r.id === state?.recipe) ? state.recipe : undefined);
        comparison.restore(state);
        for (const k of ['lab-status', 'run-status']) say(k, '');
      },
    };
  }
  globalThis.ThepackExperiments = { setup };
})();

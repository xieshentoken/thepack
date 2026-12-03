/* Composite formulation: filler recipe in a matrix, weighing list, Lewis–Nielsen and conductor checks. */
(() => {
  'use strict';
  const byId = (id) => document.getElementById(id);
  const C = globalThis.ThepackComposite;
  const { quantile } = globalThis.DFModel;
  const { table } = globalThis.ThepackTables;
  const pct = (x) => (x === null || x === undefined ? '—' : (100 * x).toFixed(2) + '%');
  const grams = (x) => (x === null ? '—' : x.toFixed(x < 10 ? 3 : 2));
  const ROLES = { thermal: '导热（电绝缘）', conductive: '导电', other: '其他' };
  const FIELDS = ['matrix-name', 'matrix-density', 'loading-value', 'loading-basis', 'batch-mass', 'batch-basis',
    'matrix-k', 'shape-factor', 'phim-source', 'phim-value'];

  function setup() {
    let snapshot = null, result = null, stale = false, cpmPhi = null, cpmLabel = '';
    let powderDrafts = new Map(); // name → [role, k]
    let last = null;

    const number = (id) => {
      const field = byId(id);
      return field.value === '' ? null : field.valueAsNumber;
    };

    function powders() {
      return result.recipe.map((p, i) => ({
        name: p.name,
        volume: p.volume,
        density: p.density,
        role: powderDrafts.get(p.name)?.[0] || 'thermal',
        k: Number(powderDrafts.get(p.name)?.[1]) || null,
        d50: quantile(snapshot.distributions[i], 0.5),
      }));
    }

    function control(name, index, make) {
      const element = make();
      element.value = powderDrafts.get(name)?.[index] ?? element.value;
      element.addEventListener(element.tagName === 'SELECT' ? 'change' : 'input', () => {
        const draft = [...(powderDrafts.get(name) ?? ['thermal', ''])];
        draft[index] = element.value;
        powderDrafts.set(name, draft);
        compute(false);
      });
      return element;
    }

    function compute(redraw = true) {
      const summary = byId('composite-summary'), ln = byId('conductivity-result'), notes = byId('conductor-notes');
      byId('export-composite').disabled = true;
      last = null;
      notes.replaceChildren();
      ln.textContent = '';
      if (!result) {
        byId('composite-table').replaceChildren();
        summary.textContent = '';
        return;
      }
      const list = powders();
      const loading = number('loading-value');
      const basis = byId('loading-basis').value;
      let formulation = null, error = '';
      if (list.some((p) => p.volume > 0 && !(p.density > 0))) {
        error = '请先在「样品、真密度与测量条件」填齐占比大于零的粉体真密度，并重新计算。';
      } else if (number('matrix-density') !== null && loading !== null) {
        try {
          formulation = C.formulate({
            powders: list,
            matrixDensity: number('matrix-density'),
            loading: { basis, value: loading / 100 },
            batch: { basis: byId('batch-basis').value, mass: number('batch-mass') },
          });
        } catch (problem) {
          error = problem.message;
        }
      } else {
        error = '填写基体密度和填料含量后，换算体积分数、质量分数与称量。';
      }
      const roleSelect = (p) => control(p.name, 0, () => {
        const select = document.createElement('select');
        select.setAttribute('aria-label', p.name + ' 角色');
        for (const [value, label] of Object.entries(ROLES)) select.append(new Option(label, value));
        return select;
      });
      const kInput = (p) => control(p.name, 1, () => {
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0';
        input.step = 'any';
        input.placeholder = '选填';
        input.setAttribute('aria-label', p.name + ' 导热系数（W/m·K）');
        return input;
      });
      const rows = list.map((p, i) => [p.name, roleSelect(p), kInput(p), pct(p.volume),
        pct(formulation?.rows[i].compositeVolume ?? null), pct(formulation?.rows[i].compositeMass ?? null),
        formulation ? grams(formulation.rows[i].mass) : '—']);
      if (formulation) {
        const m = formulation.matrix;
        rows.push([byId('matrix-name').value.trim() || '基体', '基体', '', '—', pct(m.compositeVolume), pct(m.compositeMass), grams(m.mass)]);
      }
      if (redraw) table(byId('composite-table'), ['粉体', '角色', 'k（W/m·K）', '填料内体积', '复合物体积分数', '复合物质量分数', '称量（g）'], rows);
      if (!formulation) {
        summary.textContent = error;
      } else {
        summary.textContent = '填料 ' + pct(formulation.phi) + ' vol · ' + pct(formulation.fillerMass) + ' wt · 复合物密度 ' +
          formulation.density.toFixed(3) + ' g/cm³' + (formulation.total === null ? '' : ' · 总量 ' + grams(formulation.total) +
          ' g，约 ' + formulation.volume.toFixed(2) + ' cm³');
        last = formulation;
        byId('export-composite').disabled = stale;
      }
      // Lewis–Nielsen
      const phiMax = byId('phim-source').value === 'cpm' && cpmPhi !== null ? cpmPhi : number('phim-value');
      if (byId('phim-source').value === 'cpm' && cpmPhi !== null) byId('phim-value').value = cpmPhi.toFixed(4);
      const km = number('matrix-k');
      const withK = list.filter((p) => p.volume > 0);
      if (formulation && km !== null && phiMax !== null) {
        if (withK.some((p) => !(p.k > 0))) {
          ln.textContent = '在上表为占比大于零的每种粉体填写导热系数后估算。';
        } else {
          const kf = withK.reduce((s, p) => s + p.volume * p.k, 0) / withK.reduce((s, p) => s + p.volume, 0);
          try {
            const estimate = C.lewisNielsen({ km, kf, phi: formulation.phi, phiMax, shape: number('shape-factor') ?? 1.5 });
            ln.textContent = estimate.valid
              ? 'Lewis–Nielsen 估算 k ≈ ' + estimate.k.toFixed(2) + ' W/m·K（填料加权 kf ' + kf.toFixed(1) + '，φ ' +
                pct(formulation.phi) + '，φm ' + pct(phiMax) + '）。界面热阻、取向和团聚会使实测偏离，请以样品测试为准。'
              : estimate.message;
          } catch (problem) {
            ln.textContent = problem.message;
          }
        }
      } else if (formulation) {
        ln.textContent = '填写基体导热系数和 φm 后估算复合物导热系数。';
      }
      const report = C.conductorReport({ powders: list, phi: formulation?.phi ?? null });
      if (report) {
        const head = document.createElement('li');
        head.textContent = '导电填料占填料 ' + pct(report.share) +
          (report.compositeShare === null ? '' : '，占复合物 ' + pct(report.compositeShare) + ' vol') + '。';
        notes.append(head, ...report.notes.map((text) => Object.assign(document.createElement('li'), { textContent: text })));
      }
    }

    FIELDS.forEach((id) => byId(id).addEventListener(byId(id).tagName === 'SELECT' ? 'change' : 'input', compute));
    byId('export-composite').addEventListener('click', () => {
      if (!last || stale) return;
      const rows = last.rows.map((r) => [r.name, 100 * r.fillerVolume, 100 * r.compositeVolume, 100 * r.compositeMass, r.mass]);
      rows.push([byId('matrix-name').value.trim() || 'matrix', null, 100 * last.matrix.compositeVolume, 100 * last.matrix.compositeMass, last.matrix.mass]);
      globalThis.DFResults.download('thepack-composite.csv',
        [['component', 'filler_volume_pct', 'composite_volume_pct', 'composite_mass_pct', 'mass_g'], ...rows]);
    });

    return {
      set(nextSnapshot, nextResult) {
        snapshot = nextSnapshot;
        result = nextResult;
        stale = false;
        compute();
      },
      setStale(value) {
        stale = value;
        byId('export-composite').disabled = value || !last;
      },
      setCPM(phi, label) {
        cpmPhi = phi;
        cpmLabel = label;
        const option = byId('phim-source').querySelector('option[value=cpm]');
        option.disabled = phi === null;
        option.textContent = phi === null ? 'CPM 预测（待标定）' : 'CPM 预测 · ' + label;
        if (phi === null && byId('phim-source').value === 'cpm') byId('phim-source').value = 'manual';
        compute();
      },
      settings() {
        const out = Object.fromEntries(FIELDS.map((id) => [id, byId(id).value]));
        out.powders = [...powderDrafts].map(([name, [role, k]]) => [name, role, k]);
        return out;
      },
      restore(state) {
        const defaults = { 'loading-basis': 'volume', 'batch-basis': 'composite', 'shape-factor': '1.5', 'phim-source': 'manual' };
        FIELDS.forEach((id) => { byId(id).value = state?.[id] ?? defaults[id] ?? ''; });
        if (byId('phim-source').selectedOptions[0]?.disabled) byId('phim-source').value = 'manual';
        powderDrafts = new Map((state?.powders ?? []).map(([name, role, k]) => [name, [role, k]]));
        compute();
      },
      report() {
        if (!last) return null;
        return {
          title: '复合配方与称量',
          head: ['组分', '复合物体积分数', '复合物质量分数', '称量（g）'],
          rows: [...last.rows.map((r) => [r.name, pct(r.compositeVolume), pct(r.compositeMass), grams(r.mass)]),
            [byId('matrix-name').value.trim() || '基体', pct(last.matrix.compositeVolume), pct(last.matrix.compositeMass), grams(last.matrix.mass)]],
          note: byId('composite-summary').textContent + ' ' + byId('conductivity-result').textContent,
        };
      },
      label: () => cpmLabel,
    };
  }
  globalThis.ThepackCompositeView = { setup };
})();

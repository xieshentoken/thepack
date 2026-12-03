(() => {
  'use strict';
  const { noteFields, labels, validateNotes } = globalThis.ThepackObservations;
  function observationReport(distributions) {
    const fmt = (x) => String(Number(x.toPrecision(5)));
    const notes = [];
    const rows = distributions.flatMap((d) => {
      const obs = d.observations || [];
      if (!obs.length) return [];
      const sizes = obs.map((o) => o.d50);
      const detail =
        obs.length + ' 次 · D50 ' + fmt(Math.min(...sizes)) + '–' + fmt(Math.max(...sizes)) + ' μm';
      const conditions = obs.map((o) => ({ ...o.reported, ...o.notes }));
      const differences = Object.keys(labels).filter(
        (key) => new Set(conditions.map((c) => c[key]).filter(Boolean)).size > 1
      );
      if (differences.length)
        notes.push(
          d.name +
            ' 的观测条件有差异（' +
            differences.map((k) => labels[k]).join('、') +
            '），请核对这些观测是否代表同一混料状态。'
        );
      return obs.map((o, i) => [
        d.name,
        o.name,
        detail,
        ((d.repeatSpread || 0) * 100).toFixed(2),
        Object.entries(conditions[i])
          .filter(([key]) => key !== 'batch')
          .map(([key, v]) => noteFields[key] + ' ' + v)
          .join(' · ') || '未记录',
      ]);
    });
    return {
      title: '粒度观测与复测波动',
      head: ['配方组分', '观测', '重复与 D50 范围', '最大累计差（百分点）', '测量与形貌条件'],
      rows,
      note: notes.join(' '),
    };
  }
  function setup(onChange) {
    let notes = new Map();
    function append(row, entry, registry) {
      for (const observation of entry.observations) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = '测量条件与形貌 · ' + observation.curve.name;
        const fields = document.createElement('div');
        fields.className = 'science-grid';
        details.append(summary, fields);
        for (const [key, label] of Object.entries(noteFields)) {
          if (registry && key === 'batch') continue;
          const wrapper = document.createElement('label');
          const input = document.createElement('input');
          input.value = notes.get(observation.id)?.[key] || '';
          input.placeholder =
            observation.reported[key] || (key === 'batch' ? '同批复测填写相同组名' : '未记录');
          wrapper.append(label, input);
          if (observation.reported[key]) {
            const original = document.createElement('small');
            original.textContent = '报告原值 · ' + observation.reported[key];
            wrapper.append(original);
          }
          input.addEventListener('change', () => {
            const next = { ...notes.get(observation.id), [key]: input.value };
            try {
              const [, valid] = validateNotes([[observation.id, next]])[0];
              notes.set(observation.id, valid);
              if (key === 'batch') onChange();
              else {
                observation.notes = valid;
                onChange({ keepDetails: observation.id });
              }
            } catch (e) {
              input.value = notes.get(observation.id)?.[key] || '';
              input.setCustomValidity(e.message);
              input.reportValidity();
              input.addEventListener('input', () => input.setCustomValidity(''), { once: true });
            }
          });
          fields.append(wrapper);
        }
        details.open = entry.openId === observation.id;
        row.append(details);
        const reported = Object.keys(labels).filter((k) => observation.reported[k]);
        if (reported.length)
          details.title = reported.map((k) => labels[k] + ' ' + observation.reported[k]).join(' · ');
      }
    }
    return {
      append,
      get: () => [...notes],
      replace: (values) => {
        notes = new Map(validateNotes(values));
      },
    };
  }
  globalThis.ThepackObservationFields = { setup, observationReport };
})();

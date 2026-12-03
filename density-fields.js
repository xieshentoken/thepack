(() => {
  'use strict';

  function readDensity(text) {
    const value = text.trim();
    if (!value) return null;
    const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
    const number = Number(value);
    return decimal.test(value) && Number.isFinite(number) && number > 0 ? number : NaN;
  }

  function setupDensityFields(onChange) {
    const fileDrafts = new WeakMap();
    const sampleDrafts = new Map();
    const pasteDrafts = new Map();
    const fields = [];
    let nextFieldId = 0;

    function append(row, distributions, file, restored) {
      if (!distributions.length) return;
      const drafts = file ? fileDrafts.get(file) ?? new Map() : pasteDrafts;
      if (file) fileDrafts.set(file, drafts);
      const group = document.createElement('div');
      group.className = 'density-fields';
      for (const distribution of distributions) {
        const { name, density } = distribution;
        if (distribution.sampleKey && sampleDrafts.has(distribution.sampleKey)) drafts.set(name,sampleDrafts.get(distribution.sampleKey));
        if (restored?.has(name)) drafts.set(name, restored.get(name));
        const label = document.createElement('label');
        const caption = document.createElement('span');
        const input = document.createElement('input');
        const error = document.createElement('span');
        const id = 'density-field-' + ++nextFieldId;
        input.type = 'text';
        input.id = id;
        input.inputMode = 'decimal';
        input.autocomplete = 'off';
        input.placeholder = '选填';
        input.value = drafts.get(name) ?? (density === null ? '' : String(density));
        caption.textContent = (distributions.length > 1 ? name + ' · ' : '') + '真密度（g/cm³）';
        input.setAttribute('aria-label', name + ' 真密度（g/cm³）');
        error.id = id + '-error';
        error.className = 'density-error';
        error.textContent = '请输入大于零的数值。';
        const field = { distribution, input, value: null };
        fields.push(field);
        function validate() {
          field.value = readDensity(input.value);
          error.hidden = !Number.isNaN(field.value);
          if (error.hidden) {
            input.removeAttribute('aria-invalid');
            input.removeAttribute('aria-describedby');
          } else {
            input.setAttribute('aria-invalid', 'true');
            input.setAttribute('aria-describedby', error.id);
          }
        }
        input.addEventListener('input', () => {
          drafts.set(name, input.value);
          if(distribution.sampleKey) sampleDrafts.set(distribution.sampleKey,input.value);
          validate();
          onChange();
        });
        validate();
        label.append(caption, input, error);
        group.append(label);
      }
      row.append(group);
    }

    return { append, isValid: () => fields.every(field => !Number.isNaN(field.value)),
      getDrafts: () => fields.map(({ distribution, input }) => [distribution.name, input.value]),
      getDistributions: () => fields.map(({ distribution, value }) => ({ ...distribution, density: value })),
      reset: () => { fields.length = 0; },
      clearSamples: () => sampleDrafts.clear(), clearPaste: () => pasteDrafts.clear() };
  }

  const api = { readDensity, setupDensityFields };
  if (typeof module === 'object') module.exports = api;
  else globalThis.DFDensityFields = api;
})();

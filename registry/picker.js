(() => {
  'use strict';

  const { fromMeasurement, inspect } = globalThis.ThepackRegistryCurve;
  const byId = id => document.getElementById(id);

  function setup(onChange) {
    const search = byId('registry-search');
    const material = byId('registry-material');
    const batch = byId('registry-batch');
    const measurement = byId('registry-measurement');
    const add = byId('registry-add');
    const status = byId('registry-status');
    const picker = byId('registry-picker');
    let picked = [];
    let measurements = [];
    let batchesFor = '';
    let request;
    let loaded = false;

    function message(text, error = false) {
      status.textContent = text;
      status.classList.toggle('error', error);
    }

    function options(select, label, records) {
      select.replaceChildren(new Option(label, ''), ...records.map(row => new Option(row.label, row.id)));
      select.disabled = !records.length;
    }

    function updateAdd() {
      add.disabled = !measurement.value || picked.some(item => item.measurementId === measurement.value);
    }

    async function read(path, success) {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const response = await fetch('/registry-api/' + path, { signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || '无法读取 Registry。');
        if (!controller.signal.aborted) success(data);
      } catch (error) {
        if (!controller.signal.aborted) message(error instanceof SyntaxError || error instanceof TypeError
          ? '无法连接 Registry。请检查 Thepack 的本机服务和启动配置。' : error.message, true);
      } finally {
        if (request === controller) {
          request = undefined;
          updateAdd();
        }
      }
    }

    function searchMaterials() {
      if (location.protocol === 'file:') return;
      loaded = false;
      batchesFor = '';
      options(material, '选择材料', []);
      options(batch, '选择批次', []);
      options(measurement, '选择测量', []);
      updateAdd();
      message('正在读取 Registry 材料…');
      return read('materials?' + new URLSearchParams({ q: search.value.trim() }), list => {
        loaded = true;
        options(material, '选择材料', list.map(item => ({ id: item.id, label: item.name + ' · ' + item.id })));
        message(list.length ? '请选择材料和批次。' : '未找到匹配的材料。');
      });
    }

    byId('registry-find').addEventListener('click', searchMaterials);
    search.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      searchMaterials();
    });
    function loadBatches() {
      request?.abort();
      options(batch, '选择批次', []);
      options(measurement, '选择测量', []);
      updateAdd();
      const materialId = material.value;
      batchesFor = '';
      if (!materialId) { message('请选择材料。'); return; }
      message('正在读取批次…');
      read('materials/' + encodeURIComponent(materialId), detail => {
        batchesFor = materialId;
        measurements = detail.measurements;
        options(batch, '选择批次', detail.samples.map(sample =>
          ({ id: sample.id, label: sample.id === sample.lot ? sample.id : sample.lot + ' · ' + sample.id })));
        message(detail.samples.length ? '请选择批次。' : '这项材料尚无已归档批次。');
      });
    }
    material.addEventListener('change', loadBatches);
    batch.addEventListener('change', () => {
      request?.abort();
      const matching = measurements.filter(item => item.sample === batch.value);
      options(measurement, '选择测量', matching.map(item => ({ id: item.id,
        label: [item.performedOn, item.instrument, item.id].filter(Boolean).join(' · ') })));
      updateAdd();
      message(!batch.value ? '请选择批次。' : matching.length
        ? '请选择粒度测量。' : '这个批次尚无粒度测量。');
    });
    measurement.addEventListener('change', () => {
      request?.abort();
      updateAdd();
      message(measurement.value && add.disabled ? '已加入这条测量。' : '可加入测量后继续选样。');
    });
    add.addEventListener('click', () => {
      const selection = {
        materialId: material.value, sampleId: batch.value, measurementId: measurement.value,
        materialName: material.selectedOptions[0]?.textContent,
      };
      add.disabled = true;
      message('正在读取完整粒度曲线…');
      read('measurements/' + encodeURIComponent(selection.measurementId), payload => {
        const entry = fromMeasurement(payload, selection);
        if (!picked.some(item => item.measurementId === entry.measurementId)) {
          picked.push(entry);
          onChange();
        }
        message('已加入测量。可继续选样或计算级配。');
      });
    });

    return {
      enter() {
        if (location.protocol === 'file:') {
          picker.disabled = true;
          message('请配置 Registry 连接并通过 launch.command 启动 Thepack。已保存的选样仍可离线使用。');
        } else if (!loaded) {
          searchMaterials();
        } else if (material.value && batchesFor !== material.value) {
          loadBatches();
        } else {
          updateAdd();
        }
      },
      leave() {
        if (!request) return;
        request.abort();
        updateAdd();
        message('请选择材料、批次或粒度测量。');
      },
      getSelections: () => [...picked],
      replace(next) { picked = [...next]; updateAdd(); },
      remove(index) { picked.splice(index, 1); updateAdd(); onChange(); },
    };
  }

  function inspectSelections(selections) {
    const entries = selections.map(selection => {
      const { name } = selection;
      try {
        return { name, kind: 'registry-volume', metadata:selection.metadata, records: selection.bins.length, unit: 'μm',
          distributions: [inspect(selection)] };
      } catch (error) {
        return { name, error: error.message };
      }
    });
    return { entries, distributions: entries.flatMap(entry => entry.distributions ?? []),
      duplicates: [], valid: entries.length > 0 && entries.every(entry => !entry.error) };
  }

  globalThis.ThepackRegistryPicker = { setup, inspectSelections };
})();

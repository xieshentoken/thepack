(() => {
  'use strict';

  function setupFileImport({ picker, input, count, onChange }) {
    const files = [];
    let dragDepth = 0;
    const isFileDrag = event => Array.from(event.dataTransfer?.types ?? []).includes('Files');

    function updateCount() {
      count.textContent = files.length ? '已添加 ' + files.length + ' 个文件' : '尚未添加文件';
    }

    function update() {
      updateCount();
      onChange();
    }

    function append(incoming) {
      if (!incoming.length) return;
      files.push(...incoming);
      update();
    }

    function resetDrag() {
      dragDepth = 0;
      delete picker.dataset.dragging;
    }

    input.addEventListener('change', () => {
      const incoming = Array.from(input.files);
      input.value = '';
      append(incoming);
    });
    picker.addEventListener('dragenter', event => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      dragDepth++;
      picker.dataset.dragging = 'true';
    });
    picker.addEventListener('dragleave', () => {
      if (dragDepth && --dragDepth === 0) resetDrag();
    });
    window.addEventListener('dragover', event => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = event.composedPath().includes(picker) ? 'copy' : 'none';
    });
    window.addEventListener('drop', event => {
      if (!isFileDrag(event) && !event.dataTransfer?.files.length) return;
      event.preventDefault();
      resetDrag();
      if (event.composedPath().includes(picker)) append(Array.from(event.dataTransfer.files));
    });

    return {
      getFiles: () => [...files],
      replace(next) {
        files.splice(0, files.length, ...next);
        updateCount();
      },
      remove(index) {
        if (index < 0 || index >= files.length) return;
        files.splice(index, 1);
        update();
      },
    };
  }

  globalThis.DFFileImport = { setupFileImport };
})();

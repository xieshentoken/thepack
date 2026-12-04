/* Workspace services shared by the panels: event bus, unsaved-change tracking, local autosave
   (IndexedDB, this browser only) and the four workflow step badges in the header. */
(() => {
  'use strict';

  const bus = new EventTarget();
  const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));
  const on = (type, handler) => bus.addEventListener(type, (event) => handler(event.detail));

  // ---------- autosave store ----------
  const DB = 'thepack', STORE = 'autosave', KEY = 'current';
  function open() {
    return new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) return reject(new Error('此浏览器不支持本地自动保存。'));
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function transact(mode, work) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const result = work(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(result.result);
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('本地保存事务未完成。'));
      });
    } finally {
      db.close();
    }
  }
  const store = {
    read: () => transact('readonly', (s) => s.get(KEY)),
    write: (value) => transact('readwrite', (s) => s.put(value, KEY)),
    clear: (expected) => transact('readwrite', (s) => {
      const result = { result: false };
      const read = s.get(KEY);
      read.onsuccess = () => {
        const current = read.result;
        if (expected && current?.json === expected.json && current?.time === expected.time) {
          s.delete(KEY);
          result.result = true;
        }
      };
      return result;
    }),
  };

  // The banner refers to the draft read at startup, which may have since been replaced.
  async function offerAutosave({ restore, canRestore, report }) {
    const banner = document.getElementById('restore-banner');
    const restoreButton = document.getElementById('restore-autosave');
    const discardButton = document.getElementById('discard-autosave');
    const text = document.getElementById('restore-text');
    const retrying = restoreButton.textContent === '重试读取';
    const disable = value => { restoreButton.disabled = discardButton.disabled = value; };
    disable(true);
    let saved;
    try { saved = await store.read(); }
    catch (error) {
      text.textContent = '无法读取本机草稿，请重试读取。';
      banner.hidden = false;
      restoreButton.textContent = '重试读取';
      restoreButton.disabled = false;
      restoreButton.onclick = () => offerAutosave({ restore, canRestore, report });
      report('读取草稿失败：' + error.message, true);
      return;
    }
    restoreButton.textContent = '恢复';
    disable(false);
    if (retrying) report(saved?.json ? '已读取本机草稿。' : '本机没有可恢复的草稿。');
    if (!saved?.json) { banner.hidden = true; return; }
    text.textContent = '发现 ' + new Date(saved.time).toLocaleString() +
      ' 自动保存的草稿。恢复会替换当前页面的内容。';
    banner.hidden = false;
    restoreButton.onclick = async () => {
      if (!canRestore()) return;
      disable(true);
      try {
        if (await restore(saved.json)) banner.hidden = true;
      } catch (error) { report('恢复草稿失败：' + error.message, true); }
      finally { disable(false); }
    };
    discardButton.onclick = async () => {
      disable(true);
      try {
        const removed = await store.clear(saved);
        banner.hidden = true;
        report(removed ? '已丢弃这份自动保存的草稿。' : '这份草稿已更新或已移除，未删除其他自动保存。');
      } catch (error) { report('丢弃草稿失败：' + error.message + ' 请重试。', true); }
      finally { disable(false); }
    };
  }

  // ---------- dirty state ----------
  let provider = null;
  let dirty = false;
  let exported = true;
  let suspended = 0;
  let timer = 0;
  let pending = false;
  let lastAutosave = null;
  let lastExport = null;
  let exportLabel = '已导出';
  let autosaveError = null;
  const time = (date) => date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  function render() {
    const element = document.getElementById('save-state');
    if (!element) return;
    let text = '';
    let state = 'clean';
    if (autosaveError) {
      text = '自动保存失败，请导出方案';
      state = 'error';
    } else if (!exported) {
      text = pending ? '未导出 · 正在自动保存…' : lastAutosave ? '未导出 · 已自动保存 ' + time(lastAutosave) : '未导出';
      state = 'dirty';
    } else if (lastExport) {
      text = exportLabel + ' ' + time(lastExport);
    }
    element.textContent = text;
    element.dataset.state = state;
  }

  async function autosave() {
    timer = 0;
    if (!provider || !dirty) return;
    dirty = false;
    try {
      const json = await provider();
      await store.write({ json, time: Date.now() });
      lastAutosave = new Date();
      autosaveError = null;
    } catch (error) {
      autosaveError = error;
      dirty = true;
    } finally {
      pending = !!timer;
      render();
    }
  }

  function markDirty() {
    if (suspended) return;
    dirty = true;
    exported = false;
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(autosave, 1500);
    render();
  }

  function markExported(label = '已导出') {
    exported = true;
    exportLabel = label;
    lastExport = new Date();
    render();
  }

  // Run restores without flagging them as user edits.
  async function quietly(work) {
    suspended++;
    try {
      return await work();
    } finally {
      suspended--;
    }
  }

  // Switching tabs or minimising is a good moment to write pending edits without waiting for the debounce.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && timer) {
      clearTimeout(timer);
      autosave();
    }
  });

  addEventListener('beforeunload', (event) => {
    // Unsaved edits are kept locally once autosave has caught up; warn only while it has not.
    if (dirty || pending || autosaveError) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  // ---------- workflow step badges ----------
  function step(name, text, state = '') {
    const badge = document.getElementById('step-' + name);
    if (!badge) return;
    badge.textContent = text;
    badge.closest('a')?.setAttribute('data-state', state);
  }

  // ---------- header: current section ----------
  function watchSections() {
    const header = document.querySelector('.page-header');
    const title = header.querySelector('.screen-title');
    const links = [...header.querySelectorAll('.steps a')];
    const sections = [
      ['input-title', 'samples'],
      ['curve-title', 'grading'],
      ['packing-title', 'grading'],
      ['composite-title', 'grading'],
      ['lab-title', 'lab'],
      ['cpm-title', 'cpm'],
    ].map(([id, step]) => ({ heading: document.getElementById(id), step }));
    const mark = () => {
      let current = sections[0];
      const readingLine = header.getBoundingClientRect().bottom + 40;
      sections.slice(1).forEach(section => {
        const { heading } = section;
        if (!heading.getClientRects().length) return;
        if (heading.id === 'curve-title' && scrollY <= 40 && location.hash !== '#curve-title') return;
        if (heading.getBoundingClientRect().top <= readingLine) current = section;
      });
      const label = current.step === 'samples' ? sections[1].heading.textContent : current.heading.textContent;
      if (title.textContent !== label) title.textContent = label;
      links.forEach(link => {
        if (link.dataset.step === current.step) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      });
    };
    new ResizeObserver(() => {
      document.documentElement.style.setProperty('--header-height', header.offsetHeight + 'px');
      mark();
    }).observe(header);
    addEventListener('scroll', mark, { passive: true });
    addEventListener('hashchange', mark);
    mark();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchSections);
  else watchSections();

  globalThis.ThepackWorkspace = {
    emit, on, store, offerAutosave, markDirty, markExported, quietly, step,
    setProvider(fn) { provider = fn; },
    isDirty: () => dirty || pending || !exported,
    flush: () => (timer ? (clearTimeout(timer), autosave()) : Promise.resolve()),
  };
})();

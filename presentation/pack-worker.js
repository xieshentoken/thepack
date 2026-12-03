(() => {
  'use strict';

  function run(event) {
    try {
      const pack = self.ThepackPack;
      const state = pack.prepare(event.data);
      let last = 0;
      while (!state.done) {
        pack.step(state, 350);
        if (state.cursor - last >= 700 || state.done) {
          last = state.cursor;
          self.postMessage({ type: 'progress', cursor: state.cursor,
            total: state.order.length, placed: state.placedCount });
        }
      }
      const result = pack.finish(state);
      self.postMessage({ type: 'done', ...result }, [result.buffer]);
    } catch (error) {
      self.postMessage({ type: 'error', message: error.message });
    }
  }

  // A self-contained worker also works from the portable file:// launcher.
  function createWorker() {
    const script = globalThis.ThepackPack.workerSource + '\nself.onmessage = ' + run.toString() + ';';
    const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    try {
      const worker = new Worker(url);
      return { worker, dispose() { worker.terminate(); URL.revokeObjectURL(url); } };
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  }

  globalThis.ThepackPackWorker = { createWorker };
})();

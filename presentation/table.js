(() => {
  'use strict';
  function table(node, head, rows) {
    const line = (tag, cells) => {
      const tr = document.createElement('tr');
      for (const val of cells) {
        const cell = document.createElement(tag);
        if (val instanceof Node) cell.append(val);
        else cell.textContent = val;
        tr.append(cell);
      }
      return tr;
    };
    const headings = document.createElement('thead'),
      body = document.createElement('tbody');
    headings.append(line('th', head));
    body.append(...rows.map((row) => line('td', row)));
    node.replaceChildren(headings, body);
  }
  globalThis.ThepackTables = { table };
})();

(() => {
  'use strict';

  function mount(doc, onOpen) {
    const element = id => doc.getElementById(id);
    const button = element('toggle-recipe'), panel = element('recipe-details');
    const origin = element('recipe-origin'), destination = element('recipe-destination');
    const strip = element('recipe-strip'), label = element('recipe-button-label');
    const reduced = doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)');
    let motion = null;

    function setOpen(open, animate) {
      const before = animate && !reduced.matches && strip.getBoundingClientRect();
      motion?.cancel();
      motion = null;
      panel.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      label.textContent = open ? '收起详细配方' : '查看详细配方';
      (open ? destination : origin).append(strip);
      if (open) onOpen();
      if (!before?.width || !strip.animate) return;
      const after = strip.getBoundingClientRect(), viewport = doc.defaultView.innerHeight;
      if (!after.width || after.bottom <= 0 || before.bottom <= 0 || after.top >= viewport || before.top >= viewport) return;
      const from = 'translate(' + (before.left - after.left) + 'px,' + (before.top - after.top) + 'px) scale(' +
        before.width / after.width + ',' + before.height / after.height + ')';
      motion = strip.animate([{ transform: from }, { transform: 'none' }],
        { duration: 240, easing: 'cubic-bezier(.2,.75,.25,1)' });
    }

    button.addEventListener('click', () => setOpen(panel.hidden, true));
    reduced.addEventListener('change', () => { if (reduced.matches) motion?.cancel(); });
    return {
      close: () => setOpen(false, false),
      setRecipe(recipe, rows) {
        const segments = [];
        recipe.forEach((powder, i) => {
          const color = globalThis.Thepack.palette.powder(i);
          const dot = doc.createElement('i');
          dot.className = 'powder-dot';
          dot.setAttribute('aria-hidden', 'true');
          dot.style.backgroundColor = color;
          rows[i].cells[0].prepend(dot);
          if (powder.volume > 0) {
            const segment = doc.createElement('i');
            segment.style.flexGrow = powder.volume;
            segment.style.backgroundColor = color;
            segments.push(segment);
          }
        });
        strip.replaceChildren(...segments);
      },
    };
  }
  const api = { mount };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackRecipeDisclosure = api;
})();

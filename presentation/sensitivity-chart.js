(() => {
  'use strict';

  // Each plot contains solved points for one diameter range on a numeric q axis.
  function plotData(rows, names) {
    const ordered = [...rows].sort((a, b) => a.q - b.q);
    const single = names.length === 1;
    const series = single
      ? [{ name: names[0], values: ordered.map(row => row.rmse) }]
      : names.map((name, i) => ({ name, values: ordered.map(row => 100 * row.weights[i]) }));
    return { qs: ordered.map(row => row.q), series, unit: single ? ' 个百分点' : '%',
      axis: single ? 'RMSE（百分点）' : '固体体积占比（%）',
      title: single ? '拟合误差随 q 的变化' : '配方随 q 的变化' };
  }

  function mount(canvas, legend, readout) {
    const ctx = canvas.getContext('2d');
    const palette = globalThis.Thepack.palette;
    const height = palette.chartHeight, left = 44, right = 24, top = 31, bottom = 49;
    canvas.style.height = height + 'px';
    let data = null, modelQ = null, selected = -1;
    let width = 360;
    const xAt = q => {
      const lo = data.qs[0], hi = data.qs.at(-1);
      return left + (width - left - right) * (hi === lo ? 0.5 : (q - lo) / (hi - lo));
    };

    function draw(active = selected) {
      if (!data) return;
      width = canvas.parentElement.clientWidth || width;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const pixels = Math.round(width * ratio);
      if (canvas.width !== pixels || canvas.height !== Math.round(height * ratio)) {
        canvas.width = pixels;
        canvas.height = Math.round(height * ratio);
      }
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      ctx.fillStyle = palette.paper;
      ctx.fillRect(0, 0, width, height);
      const peak = Math.max(...data.series[0].values);
      const step = peak ? 10 ** Math.floor(Math.log10(peak)) : 1;
      const ymax = data.unit === '%' ? 100 : Math.max(step, Math.ceil(peak / step) * step);
      const base = height - bottom;
      const yAt = value => base - (base - top) * value / ymax;
      ctx.font = '12px ' + palette.font;
      ctx.fillStyle = palette.muted;
      ctx.textAlign = 'left';
      ctx.fillText(data.axis, 8, 16);
      ctx.lineWidth = 1;
      ctx.textAlign = 'right';
      for (let tick = 0; tick <= 4; tick++) {
        const value = tick * ymax / 4, y = yAt(value);
        ctx.fillText(String(+value.toPrecision(4)), left - 6, y + 4);
        ctx.strokeStyle = palette.grid;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(width - right, y);
        ctx.stroke();
      }
      const guide = xAt(active < 0 ? modelQ : data.qs[active]);
      ctx.strokeStyle = palette.muted;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(guide, top);
      ctx.lineTo(guide, base);
      ctx.stroke();
      ctx.setLineDash([]);

      // Reserve space for the endpoint labels when q values are tightly clustered.
      const shortLabels = data.qs.map(q => String(+q.toPrecision(6)));
      const labels = data.qs.map((q, i) => {
        const short = shortLabels[i];
        const text = short === shortLabels[i - 1] || short === shortLabels[i + 1] ? String(q) : short;
        const w = ctx.measureText(text).width;
        const center = Math.max(w / 2 + 2, Math.min(width - w / 2 - 2, xAt(q)));
        return { text, center, start: center - w / 2, end: center + w / 2 };
      });
      let end = -Infinity;
      ctx.textAlign = 'center';
      labels.forEach((label, i) => {
        if (label.start < end + 5 || (i > 0 && i < labels.length - 1 && label.end + 5 > labels.at(-1).start)) return;
        ctx.fillText(label.text, label.center, base + 17);
        end = label.end;
      });
      ctx.fillText('分布模量 q', (left + width - right) / 2, height - 7);

      data.series.forEach((series, i) => {
        ctx.strokeStyle = ctx.fillStyle = palette.powder(i);
        ctx.lineWidth = 2;
        ctx.beginPath();
        series.values.forEach((value, k) => {
          const x = xAt(data.qs[k]), y = yAt(value);
          if (k) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        });
        ctx.stroke();
        ctx.strokeStyle = palette.ring;
        series.values.forEach((value, k) => {
          ctx.beginPath();
          ctx.arc(xAt(data.qs[k]), yAt(value), k === active ? 5.5 : 4, 0, 2 * Math.PI);
          ctx.fill();
          ctx.stroke();
        });
      });
    }

    function select(index) {
      selected = index;
      readout.textContent = index < 0
        ? '当前 q = ' + modelQ + '。' + (matchMedia('(hover: none)').matches ? '轻点曲线读取计算点。' : '点选或用方向键读取计算点。')
        : ['q = ' + data.qs[index], ...data.series.map(s => s.name + ' ' + s.values[index].toFixed(2) + data.unit)].join(' · ');
      draw();
    }

    function pick(event) {
      if (!data) return;
      const box = canvas.getBoundingClientRect();
      const x = (event.clientX - box.left) * width / box.width;
      const closest = data.qs.reduce((best, q, i) =>
        Math.abs(xAt(q) - x) < Math.abs(xAt(data.qs[best]) - x) ? i : best, 0);
      if (closest !== selected) select(closest);
    }
    canvas.addEventListener('pointerdown', pick);
    canvas.addEventListener('pointermove', event => { if (event.pointerType === 'mouse') pick(event); });
    canvas.addEventListener('pointerleave', event => { if (data && event.pointerType === 'mouse') select(-1); });
    canvas.addEventListener('keydown', event => {
      if (!data) return;
      const index = selected < 0 ? data.qs.indexOf(modelQ) : selected;
      const keys = { ArrowLeft: Math.max(0, index - 1), ArrowRight: Math.min(data.qs.length - 1, index + 1),
        Home: 0, End: data.qs.length - 1, Escape: -1 };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      select(keys[event.key]);
    });
    new ResizeObserver(() => draw()).observe(canvas.parentElement);

    function show(next, q) {
      data = next;
      modelQ = q;
      legend.replaceChildren();
      canvas.setAttribute('aria-label', next.title + '，横轴为分布模量 q，纵轴为' + next.axis);
      next.series.forEach((series, index) => {
        const item = document.createElement('span'), swatch = document.createElement('i');
        item.className = 'series-name';
        item.style.setProperty('--series-color', palette.powder(index));
        swatch.className = 'swatch';
        swatch.setAttribute('aria-hidden', 'true');
        item.append(swatch, series.name);
        legend.append(item);
      });
      select(-1);
    }
    return {
      show,
      clear() { data = null; selected = -1; legend.replaceChildren(); readout.textContent = ''; },
      image() {
        if (!data) return null;
        draw(-1);
        try { return canvas.toDataURL('image/png'); } finally { draw(); }
      },
    };
  }

  const api = { plotData, mount };
  if (typeof module === 'object') module.exports = api;
  else globalThis.ThepackSensitivityChart = api;
})();

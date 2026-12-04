/* Cumulative and interval charts. Canvas only, no runtime network. */
(function (root) {
  "use strict";

  var palette = root.Thepack.palette;
  var { at: valueOn, intervalText } = root.ThepackResultsData;

  function mountCumulative(canvas, readout, hooks) {
    return mount(canvas, readout, hooks, "cumulative");
  }

  function mountFrequency(canvas, readout, hooks) {
    return mount(canvas, readout, hooks, "frequency");
  }

  function mount(canvas, readout, hooks, kind) {
    var ctx = canvas.getContext("2d");
    var result = null;
    var powderOn = [];
    var externalBand = null;
    var pointer = null;
    var dpr = 1;
    var observer = new ResizeObserver(function () { resize(); });
    observer.observe(canvas.parentElement || canvas);

    function resize() {
      var wrap = canvas.parentElement || canvas;
      var cssW = wrap.clientWidth || canvas.closest(".results")?.clientWidth || 320;
      var cssH = kind === "cumulative" ? palette.chartHeight : 280;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.style.width = "100%";
      canvas.style.height = cssH + "px";
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      draw();
    }

    function box() {
      var padL = 54 * dpr;
      var padR = 22 * dpr;
      var padT = 31 * dpr;
      var padB = 49 * dpr;
      return {
        dpr: dpr,
        l: padL,
        t: padT,
        w: canvas.width - padL - padR,
        h: canvas.height - padT - padB,
        width: canvas.width,
        height: canvas.height
      };
    }

    function activeBand() {
      if (pointer && pointer.bandIndex != null) return pointer.bandIndex;
      return externalBand;
    }

    function setResult(next, visibility) {
      result = next;
      powderOn = visibility || [];
      pointer = null;
      draw();
    }

    function setSelection(bandIndex) {
      externalBand = bandIndex;
      draw();
    }

    function setPowderOn(visibility) {
      powderOn = visibility || [];
      draw();
    }

    function toPNG() {
      draw();
      return canvas.toDataURL("image/png");
    }

    function readPointer(ev) {
      if (!result) return;
      var rect = canvas.getBoundingClientRect();
      var x = (ev.clientX - rect.left) * (canvas.width / rect.width);
      var y = (ev.clientY - rect.top) * (canvas.height / rect.height);
      pointer = hit(x, y);
      draw();
      if (pointer && hooks.onHover) hooks.onHover(pointer);
      else if (!pointer && hooks.onLeave) hooks.onLeave();
    }
    canvas.addEventListener("pointermove", function (ev) {
      if (ev.pointerType !== "touch") readPointer(ev);
    });
    canvas.addEventListener("pointerleave", function (ev) {
      if (ev.pointerType === "touch") return;
      pointer = null;
      draw();
      if (hooks.onLeave) hooks.onLeave();
    });
    canvas.addEventListener("click", function (ev) {
      if (ev.detail) readPointer(ev);
      if (!pointer || hooks.onPin == null) return;
      hooks.onPin(pointer);
    });
    canvas.tabIndex = 0;
    canvas.addEventListener("keydown", function (ev) {
      if (!result || (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight" && ev.key !== "Enter" && ev.key !== "Escape")) return;
      ev.preventDefault();
      var bands = result.bands;
      var current = activeBand();
      var next = current == null ? 0 : current;
      if (ev.key === "ArrowLeft") next = Math.max(0, (current == null ? 0 : current) - 1);
      if (ev.key === "ArrowRight") next = Math.min(bands.length - 1, (current == null ? -1 : current) + 1);
      if (ev.key === "Escape") {
        externalBand = null;
        pointer = null;
        draw();
        if (hooks.onClear) hooks.onClear();
        return;
      }
      var band = bands[next];
      var info = {
        bandIndex: next,
        diameter: bandDiameter(band),
        text: readoutForBand(result, next)
      };
      pointer = info;
      draw();
      if (ev.key === "Enter" && hooks.onPin) hooks.onPin(info);
      else if (hooks.onHover) hooks.onHover(info);
    });

    function draw() {
      if (!ctx) return;
      var b = box();
      ctx.clearRect(0, 0, b.width, b.height);
      ctx.fillStyle = palette.paper;
      ctx.fillRect(0, 0, b.width, b.height);
      if (!result) {
        ctx.fillStyle = palette.muted;
        ctx.font = (13 * b.dpr) + "px " + palette.font;
        ctx.fillText("计算后在此绘制。", b.l, b.t + 24 * b.dpr);
        return;
      }
      if (kind === "cumulative") drawCumulative(ctx, b, result, powderOn, activeBand(), pointer);
      else drawFrequency(ctx, b, result, activeBand());
      ctx.fillStyle = palette.muted;
      ctx.font = (12 * b.dpr) + "px " + palette.font;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(kind === "cumulative" ? "累计体积通过率（%）" : "区间体积占比（%）", 8 * b.dpr, 16 * b.dpr);
      ctx.textAlign = "center";
      ctx.fillText(kind === "cumulative" ? "粒径（μm，对数轴）" : "区间下界（μm）", b.l + b.w / 2, b.height - 7 * b.dpr);
      if (readout) {
        var gesture = matchMedia("(hover: none)").matches ? "轻点" : "移动指针或用方向键选择";
        readout.textContent = pointer ? pointer.text : (kind === "cumulative"
          ? gesture + "粒径，读取累计通过率。"
          : gesture + "区间，读取体积占比和差额。");
      }
    }

    function hit(x, y) {
      var b = box();
      if (!result) return null;
      var dMin = result.domainMin;
      var dMax = result.domainMax;
      if (kind === "cumulative") {
        if (x < b.l || x > b.l + b.w) return null;
        var t = (x - b.l) / b.w;
        var d = Math.exp(Math.log(dMin) + t * (Math.log(dMax) - Math.log(dMin)));
        var bandIndex = bandOf(result, d);
        return { bandIndex: bandIndex, diameter: d, text: readoutAtDiameter(result, d, powderOn) };
      }
      var n = result.bands.length;
      var slot = b.w / n;
      var index = Math.floor((x - b.l) / slot);
      if (index < 0 || index >= n || y < b.t || y > b.t + b.h) return null;
      return { bandIndex: index, diameter: bandDiameter(result.bands[index]), text: readoutForBand(result, index) };
    }

    resize();
    return {
      setResult: setResult,
      setSelection: setSelection,
      setPowderOn: setPowderOn,
      resize: resize,
      toPNG: toPNG,
      destroy: function () { observer.disconnect(); }
    };
  }

  function bandOf(result, d) {
    if (d < result.dMin) return 0;
    return result.bands.findIndex(function (band) {
      return band.dHi === null || (band.dLo !== null && d <= band.dHi);
    });
  }

  function bandDiameter(band) {
    return band.dLo === null || band.dHi === null ? null
      : Math.exp((Math.log(band.dLo) + Math.log(band.dHi)) / 2);
  }

  function fmt(n) {
    if (n >= 100) return n.toFixed(1);
    if (n >= 10) return n.toFixed(2);
    if (n >= 1) return n.toFixed(3);
    return n.toPrecision(3);
  }

  function pct(v) {
    return (v * 100).toFixed(1) + "%";
  }

  function readoutAtDiameter(result, d, powderOn) {
    var unit = result.sizeUnit || "μm";
    var target = valueOn(result.curve.diameters, result.curve.target, d);
    var blend = valueOn(result.curve.diameters, result.curve.blend, d);
    var parts = [
      "d = " + fmt(d) + " " + unit,
      "目标 " + pct(target),
      "混合 " + pct(blend)
    ];
    var i;
    for (i = 0; i < result.powders.length; i++) {
      if (powderOn.length && powderOn[i] === false) continue;
      var y = valueOn(result.curve.diameters, result.curve.components[i], d);
      parts.push(result.powders[i].name + " " + pct(y));
    }
    return parts.join(" · ");
  }

  function readoutForBand(result, index) {
    var band = result.bands[index];
    var unit = result.sizeUnit || "μm";
    return intervalText(band, fmt) + " " + unit
      + " · 目标 " + pct(band.targetVol)
      + " · 混合 " + pct(band.blendVol)
      + " · 目标−混合 " + signedPct(band.delta);
  }

  function signedPct(v) {
    var n = v * 100;
    return (n > 0 ? "+" : "") + n.toFixed(1) + " 个百分点";
  }

  function xOf(d, b, dMin, dMax) {
    var t = (Math.log(d) - Math.log(dMin)) / (Math.log(dMax) - Math.log(dMin));
    return b.l + Math.max(0, Math.min(1, t)) * b.w;
  }

  function yOf(v, b) {
    return b.t + (1 - v) * b.h;
  }

  function drawCumulative(ctx, b, result, powderOn, bandIndex, pointer) {
    var dpr = b.dpr;
    var dMin = result.domainMin;
    var dMax = result.domainMax;
    var targetStart = xOf(result.dMin, b, dMin, dMax);
    var targetEnd = xOf(result.dMax, b, dMin, dMax);
    ctx.fillStyle = palette.zoneTarget;
    ctx.fillRect(targetStart, b.t, targetEnd - targetStart, b.h);
    if (bandIndex != null) {
      var band = result.bands[bandIndex];
      ctx.fillStyle = palette.band(bandIndex);
      ctx.globalAlpha = 0.18;
      var bandStart = xOf(band.dLo ?? dMin, b, dMin, dMax);
      var bandEnd = xOf(band.dHi ?? dMax, b, dMin, dMax);
      ctx.fillRect(bandStart, b.t, Math.max(1, bandEnd - bandStart), b.h);
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1 * dpr;
    ctx.font = (11 * dpr) + "px " + palette.font;
    ctx.fillStyle = palette.muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    var g;
    for (g = 0; g <= 4; g++) {
      var gv = g / 4;
      var gy = yOf(gv, b);
      ctx.beginPath();
      ctx.moveTo(b.l, gy);
      ctx.lineTo(b.l + b.w, gy);
      ctx.stroke();
      ctx.fillText(String(g * 25), b.l - 6 * dpr, gy);
    }
    var ticks = logTicks(dMin, dMax);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    var ti;
    var lastLabel = -Infinity;
    for (ti = 0; ti < ticks.length; ti++) {
      var tick = ticks[ti];
      var tx = xOf(tick.value, b, dMin, dMax);
      ctx.strokeStyle = tick.major ? palette.grid : palette.gridMinor;
      ctx.beginPath();
      ctx.moveTo(tx, b.t);
      ctx.lineTo(tx, b.t + b.h);
      ctx.stroke();
      if (!tick.label) continue;
      var text = tickText(tick.value);
      var half = ctx.measureText(text).width / 2;
      if (tx - half < lastLabel + 6 * dpr) continue;
      ctx.fillStyle = tick.major ? palette.ink : palette.muted;
      ctx.fillText(text, tx, b.t + b.h + 6 * dpr);
      lastLabel = tx + half;
    }
    ctx.fillStyle = palette.muted;
    var i;
    for (i = 0; i < result.powders.length; i++) {
      if (powderOn.length && powderOn[i] === false) continue;
      strokeSeries(ctx, b, result.curve.diameters, result.curve.components[i], dMin, dMax, palette.powder(i), 1.4 * dpr, []);
    }
    strokeSeries(ctx, b, result.curve.diameters, result.curve.target, dMin, dMax, palette.target, 2 * dpr, [5 * dpr, 4 * dpr]);
    strokeSeries(ctx, b, result.curve.diameters, result.curve.blend, dMin, dMax, palette.blend, 2.4 * dpr, []);

    ctx.setLineDash([]);
    ctx.strokeStyle = palette.muted;
    ctx.lineWidth = 1 * dpr;
    [result.dMin, result.dMax].forEach(function (d) {
      var x = xOf(d, b, dMin, dMax);
      ctx.beginPath();
      ctx.moveTo(x, b.t);
      ctx.lineTo(x, b.t + b.h);
      ctx.stroke();
    });
    if (pointer && pointer.diameter) {
      var hx = xOf(pointer.diameter, b, dMin, dMax);
      ctx.strokeStyle = palette.amberDeep || "#6d4710";
      ctx.beginPath();
      ctx.moveTo(hx, b.t);
      ctx.lineTo(hx, b.t + b.h);
      ctx.stroke();
      dot(ctx, hx, yOf(valueOn(result.curve.diameters, result.curve.target, pointer.diameter), b), palette.target, 3.5 * dpr);
      dot(ctx, hx, yOf(valueOn(result.curve.diameters, result.curve.blend, pointer.diameter), b), palette.blend, 4 * dpr);
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
  }

  function drawFrequency(ctx, b, result, bandIndex) {
    var dpr = b.dpr;
    var maxV = 0.02;
    var i;
    for (i = 0; i < result.bands.length; i++) {
      maxV = Math.max(maxV, result.bands[i].blendVol, result.bands[i].targetVol);
    }
    // Ticks step in 1-2-5 percentage points so every label is a whole, evenly spaced value.
    var step = niceStep(maxV * 1.08 / 4);
    var yMax = step * Math.ceil(maxV * 1.08 / step);
    ctx.font = (11 * dpr) + "px " + palette.font;
    ctx.fillStyle = palette.muted;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1 * dpr;
    var steps = Math.round(yMax / step);
    for (i = 0; i <= steps; i++) {
      var val = step * i;
      var y = b.t + b.h - (val / yMax) * b.h;
      ctx.beginPath();
      ctx.moveTo(b.l, y);
      ctx.lineTo(b.l + b.w, y);
      ctx.stroke();
      ctx.fillText(String(Number((val * 100).toPrecision(4))), b.l - 6 * dpr, y);
    }
    var n = result.bands.length;
    var slot = b.w / n;
    var barW = Math.max(2, slot * 0.7);
    for (i = 0; i < n; i++) {
      var band = result.bands[i];
      var x = b.l + i * slot + (slot - barW) / 2;
      var h = (band.blendVol / yMax) * b.h;
      ctx.fillStyle = palette.band(i);
      ctx.globalAlpha = bandIndex == null || bandIndex === i ? 1 : 0.35;
      // Data end rounded (4 px), base square on the axis.
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, b.t + b.h - h, barW, h, [Math.min(4 * dpr, h, barW / 2), Math.min(4 * dpr, h, barW / 2), 0, 0]);
      else ctx.rect(x, b.t + b.h - h, barW, h);
      ctx.fill();
      ctx.globalAlpha = 1;
      var ty = b.t + b.h - (band.targetVol / yMax) * b.h;
      ctx.strokeStyle = palette.target;
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(x - 1 * dpr, ty);
      ctx.lineTo(x + barW + 1 * dpr, ty);
      ctx.stroke();
      if (bandIndex === i) {
        ctx.strokeStyle = palette.ink;
        ctx.lineWidth = 1.5 * dpr;
        ctx.strokeRect(x - 1, b.t + b.h - h, barW + 2, h);
      }
    }
    ctx.fillStyle = palette.muted;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.font = (10 * dpr) + "px " + palette.font;
    var labelEvery = n > 14 ? 3 : n > 8 ? 2 : 1;
    for (i = 0; i < n; i += labelEvery) {
      var label = result.bands[i].dLo === null ? "细端" : result.bands[i].dHi === null ? "粗端" : fmt(result.bands[i].dLo);
      ctx.fillText(label, b.l + (i + 0.5) * slot, b.t + b.h + 6 * dpr);
    }
  }

  function strokeSeries(ctx, b, diams, values, dMin, dMax, color, width, dash) {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    var i;
    for (i = 0; i < diams.length; i++) {
      var x = xOf(diams[i], b, dMin, dMax);
      var y = yOf(values[i], b);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Markers carry a 2 px surface ring so they stay legible where they overlap lines.
  function dot(ctx, x, y, color, r) {
    ctx.beginPath();
    ctx.fillStyle = color;
    ctx.strokeStyle = palette.ring;
    ctx.lineWidth = r / 2;
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Decade gridlines labelled 1, 10, 100…; minor gridlines at 2–9. Over narrow ranges 2 and 5 are labelled too.
  function logTicks(dMin, dMax) {
    var ticks = [];
    var decades = Math.log10(dMax / dMin);
    var e0 = Math.floor(Math.log10(dMin));
    var e1 = Math.ceil(Math.log10(dMax));
    var e, m;
    for (e = e0; e <= e1; e++) {
      for (m = 1; m <= 9; m++) {
        var v = m * Math.pow(10, e);
        if (v < dMin * 0.999 || v > dMax * 1.001) continue;
        var major = m === 1;
        ticks.push({ value: v, major: major, label: major || (decades <= 3.2 && (m === 2 || m === 5)) });
      }
    }
    if (ticks.filter(function (t) { return t.label; }).length < 2) {
      ticks.forEach(function (t) { t.label = true; });
    }
    if (!ticks.some(function (t) { return t.label; })) {
      ticks.push({ value: dMin, major: true, label: true }, { value: dMax, major: true, label: true });
    }
    return ticks;
  }

  function tickText(v) {
    return String(Number(v.toPrecision(3)));
  }

  function niceStep(x) {
    if (!(x > 0)) return 0.05;
    var e = Math.pow(10, Math.floor(Math.log10(x)));
    var m = x / e;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * e;
  }

  root.ThepackCharts = {
    mountCumulative: mountCumulative,
    mountFrequency: mountFrequency,
    logTicks: logTicks,
    tickText: tickText
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

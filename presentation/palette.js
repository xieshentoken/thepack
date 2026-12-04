/* Shared colours for tables, charts and the 3D schematic. Presentation only.
   Powder colours are categorical, assigned in this fixed order and never cycled by rank.
   Validated on white (OKLab ΔE×100, Machado 2009 CVD simulation): slots 1–4 separate in every pair
   (normal ≥ 18.9, CVD ≥ 9.5), slots 5–8 from their neighbours (CVD ≥ 9.9); all ≥ 3:1 contrast.
   Size bands are ordered fine → coarse, so they use one sequential teal ramp, light → dark. */
(function (root) {
  "use strict";

  var BANDS = ["#b9e2d6", "#88d1be", "#55bda6", "#24a88f", "#168f79", "#177664", "#2a5b50", "#21453c"];
  var POWDERS = ["#11846e", "#b0581c", "#758ce2", "#834791", "#9b931c", "#0288b8", "#876125", "#71699d"];
  var FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", ' +
    '"Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", Roboto, sans-serif';

  root.Thepack = root.Thepack || {};
  root.Thepack.palette = {
    band: function (i) { return BANDS[Math.min(Math.max(0, i), BANDS.length - 1)]; },
    powder: function (i) { return POWDERS[i % POWDERS.length]; },
    bandCount: BANDS.length,
    chartHeight: 288,
    font: FONT,
    amberDeep: "#7b4c0b",
    target: "#a8690f",
    blend: "#13322d",
    ink: "#13211e",
    muted: "#6b7f79",
    grid: "#dfe7e4",
    gridMinor: "#eef2f0",
    paper: "#ffffff",
    ring: "#ffffff",
    zoneTarget: "rgba(22, 141, 116, 0.06)"
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

/* Shared colours for tables, charts and the 3D schematic. Presentation only.
   Powder colours are categorical, assigned in this fixed order and never cycled by rank.
   Size bands are ordered fine → coarse, so they use one sequential teal ramp, light → dark. */
(function (root) {
  "use strict";

  var BANDS = ["#b9e2d6", "#88d1be", "#55bda6", "#24a88f", "#168f79", "#177664", "#2a5b50", "#21453c"];
  var POWDERS = ["#8780b4", "#be6539", "#4d7cca", "#1d795e", "#9b931c", "#0288b8", "#876125", "#71699d"];
  var FONT = '"Liberation Serif", "Times New Roman", "Noto Serif CJK SC", serif';

  root.Thepack = root.Thepack || {};
  root.Thepack.palette = {
    band: function (i) { return BANDS[Math.min(Math.max(0, i), BANDS.length - 1)]; },
    powder: function (i) { return POWDERS[i % POWDERS.length]; },
    bandCount: BANDS.length,
    chartHeight: 288,
    font: FONT,
    target: "#cc7a5a",
    blend: "#188a69",
    ink: "#232427",
    muted: "#545251",
    grid: "#dcd8d1",
    gridMinor: "#edeae4",
    paper: "#f9f8f4",
    ring: "#f9f8f4",
    zoneTarget: "rgba(232, 229, 223, 0.7)"
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

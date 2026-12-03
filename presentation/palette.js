/* Shared swatches for the table, charts, and schematic. Presentation only. */
(function (root) {
  "use strict";

  var BANDS = [
    "#1e4636", "#2c6e4e", "#4d8b55", "#7ea15a", "#c2a15a", "#d0892e",
    "#c2612d", "#8d4034", "#7a4e78", "#3c5e8c", "#3d7d86", "#6d5b40",
    "#a24d62", "#4f6e38", "#8a7044", "#2e4a44", "#b86a3c", "#5a6e8a",
    "#6e8f6a", "#8f5d4a", "#3f6a62", "#a38b4e", "#6a4a5c", "#355e48"
  ];

  var POWDERS = ["#117669", "#b45931", "#4369a4", "#79548b", "#687525", "#9c4b70", "#326d82", "#825e3c"];

  root.Thepack = root.Thepack || {};
  root.Thepack.palette = {
    band: function (i) { return BANDS[i % BANDS.length]; },
    powder: function (i) { return POWDERS[i % POWDERS.length]; },
    bandCount: BANDS.length,
    chartHeight: 288,
    amberDeep: "#805008",
    target: "#9f6410",
    blend: "#17393e",
    ink: "#183338",
    muted: "#52696a",
    grid: "#c9d8d2",
    gridMinor: "#e6eeea",
    paper: "#f6f9f7",
    zoneTarget: "rgba(74, 135, 116, 0.07)"
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

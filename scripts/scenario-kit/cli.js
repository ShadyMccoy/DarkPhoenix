/** scripts/scenario-kit/cli.js — CLI range syntax shared by investigate.js's
 * generic, topic-driven argument parsing. */
"use strict";

/** "5-50" (by `step`) or "5,10,20" -> a number array. A single bare number is a one-element list. */
function parseRangeOrList(spec, step = 1) {
  if (spec.includes("-") && !spec.includes(",")) {
    const [min, max] = spec.split("-").map(Number);
    return Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, i) => min + i * step);
  }
  return spec.split(",").map(Number);
}

module.exports = { parseRangeOrList };

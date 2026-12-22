/**
 * scripts/test-rcl6-links.js — Rung 3b staged mid-game RCL6 A/B race (~2s!).
 *
 * Races the EXACT same bot on two staged RCL6 worlds (2 far sources, 20
 * extensions, storage, spawn):
 *   A. Hauling only (no links)
 *   B. Standing links at both sources + spawn hub + controller
 *
 * Proves link displacement in ~2 seconds without paying 15,000 ticks of cold start!
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 1500);

const terrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : ".")).join("")
);

function stageRcl6(withLinks) {
  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false });
  const objects = [
    { type: "controller", x: 25, y: 6, owned: true, level: 7, progress: 0 },
    { type: "source", x: 6, y: 42 },
    { type: "source", x: 44, y: 42 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 27, energy: 5000 }
  ];
  // 20 checkerboard extensions (level 7 -> 100e each = 2300e capacity!)
  let extCount = 0;
  for (let x = 21; x <= 29 && extCount < 20; x++) {
    for (let y = 21; y <= 29 && extCount < 20; y++) {
      if ((x + y) % 2 !== 0) continue;
      if (x === 25 && (y === 25 || y === 27)) continue;
      objects.push({ type: "extension", x, y, level: 7, energy: 100 });
      extCount++;
    }
  }
  if (withLinks) {
    objects.push({ type: "link", x: 8, y: 42 });   // src0 link
    objects.push({ type: "link", x: 42, y: 42 });  // src1 link
    objects.push({ type: "link", x: 25, y: 23 });  // spawn hub link
    objects.push({ type: "link", x: 25, y: 8 });   // controller link
  }
  sim.addRoom("W0N0", terrain, objects);
  const cp0 = sim.roomSummary("W0N0").totalCp;
  const perf = sim.run(TICKS);
  const sum = sim.roomSummary("W0N0");
  const gainedCp = sum.totalCp - cp0;
  return {
    perf,
    sum,
    gainedCp,
    cpPerIntent: sim.intentCpuTotal > 0 ? gainedCp / sim.intentCpuTotal : 0,
    lastPlan: sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0],
    lastRecon: sim.consoleLines.filter(l => l.startsWith("[RECON]")).slice(-1)[0],
    errors: sim.errors
  };
}

const haul = stageRcl6(false);
const link = stageRcl6(true);

console.log(`\n=== Rung 3b Staged RCL6 A/B Race (${TICKS} ticks, 2 far sources d~30) ===`);
console.log(
  `  A (haul only):  +CP=${String(haul.gainedCp).padStart(6)} (${(haul.gainedCp / TICKS).toFixed(2)}/t)  creeps=${String(haul.sum.creeps).padStart(2)}  ` +
    `iCPU=${haul.perf.avgIntentCpu.toFixed(2)}  CP/iCPU=${haul.cpPerIntent.toFixed(2)}  ` +
    `${Math.round(haul.perf.ticksPerSec)} t/s  errs=${haul.sum.errors}`
);
console.log(
  `  B (with links): +CP=${String(link.gainedCp).padStart(6)} (${(link.gainedCp / TICKS).toFixed(2)}/t)  creeps=${String(link.sum.creeps).padStart(2)}  ` +
    `iCPU=${link.perf.avgIntentCpu.toFixed(2)}  CP/iCPU=${link.cpPerIntent.toFixed(2)}  ` +
    `${Math.round(link.perf.ticksPerSec)} t/s  errs=${link.sum.errors}`
);
const cpDelta = haul.gainedCp > 0 ? ((link.gainedCp - haul.gainedCp) / haul.gainedCp) * 100 : 0;
const effDelta = haul.cpPerIntent > 0 ? ((link.cpPerIntent - haul.cpPerIntent) / haul.cpPerIntent) * 100 : 0;
console.log(`  DELTA: CP ${cpDelta >= 0 ? "+" : ""}${cpDelta.toFixed(1)}%  |  CP/iCPU ${effDelta >= 0 ? "+" : ""}${effDelta.toFixed(1)}%`);
if (link.lastPlan) console.log(`  ${link.lastPlan}`);
if (link.lastRecon) console.log(`  ${link.lastRecon}`);
if (link.errors.length) console.log(`  ERR: ${link.errors[0]}`);

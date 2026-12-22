/**
 * scripts/repro-road-haul.js — Min-repro A/B for the `roadHaul` op.
 *
 * Compares two identical 2-source RCL 4 rooms in FastSim:
 *   1. Unpaved: expects `haul` (1C:1M bodies).
 *   2. Roaded corridors (spawn <-> src0, spawn <-> src1, spawn <-> ctrl):
 *      expects `roadHaul` (2C:1M bodies), lower spawn-part load, and 0 residual.
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 2000);

const openTerrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : ".")).join("")
);

function lineTiles(ax, ay, bx, by) {
  const out = [];
  let cx = ax;
  let cy = ay;
  const maxSteps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
  for (let i = 1; i < maxSteps; i++) {
    cx += Math.sign(bx - cx);
    cy += Math.sign(by - cy);
    if (Math.max(Math.abs(cx - bx), Math.abs(cy - by)) <= 1) break;
    out.push({ x: cx, y: cy });
  }
  return out;
}

function runCase(label, paved) {
  const objs = [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", x: 10, y: 25 },
    { type: "source", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "container", x: 11, y: 25, freezeDecay: true },
    { type: "container", x: 39, y: 25, freezeDecay: true },
    { type: "container", x: 25, y: 11, freezeDecay: true }
  ];
  // Add 10 extensions (800e capacity) safely around spawn (away from roads).
  const extSpots = [
    [24, 23], [26, 23], [24, 27], [26, 27], [23, 22],
    [27, 22], [23, 28], [27, 28], [22, 24], [28, 24]
  ];
  for (const [x, y] of extSpots) objs.push({ type: "extension", x, y, level: 4, energy: 50 });

  if (paved) {
    const seen = new Set();
    const pairs = [
      [25, 25, 10, 25],
      [25, 25, 40, 25],
      [25, 25, 25, 10]
    ];
    for (const [ax, ay, bx, by] of pairs) {
      for (const t of lineTiles(ax, ay, bx, by)) {
        const key = `${t.x},${t.y}`;
        if (!seen.has(key)) {
          seen.add(key);
          objs.push({ type: "road", x: t.x, y: t.y });
        }
      }
    }
  }

  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
  sim.addRoom("W1N1", openTerrain, objs);
  const perf = sim.run(TICKS);
  const sum = sim.roomSummary("W1N1");
  const a = sim.getEnergyAudit("W1N1");
  const lastPlan = sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0] || "";
  const opKinds = (sim.memoryData.opsPlans?.W1N1?.ops || []).reduce((m, o) => ((m[o.kind] = (m[o.kind] || 0) + 1), m), {});
  console.log(
    `${label.padEnd(10)} | upg=${String(a.upgraded).padStart(5)} (${(a.upgraded / TICKS).toFixed(2)}/t) bld=${String(a.built).padStart(5)} | ` +
      `spn=${String(a.spawnedTotal).padStart(5)} dec=${String(a.pileDecay).padStart(4)} res=${a.residual} err=${sum.errors} | ` +
      `ops=${JSON.stringify(opKinds)} | iCPU=${perf.avgIntentCpu.toFixed(2)}`
  );
  console.log(`   ${lastPlan}`);
}

console.log(`\n=== roadHaul Min-Repro (${path.basename(BOT_FILE)}, ${TICKS}t) ===`);
runCase("unpaved", false);
runCase("roaded", true);

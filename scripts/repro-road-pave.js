/**
 * scripts/repro-road-pave.js — Autonomous swamp-first road paving + repair op repro.
 *
 * Room: RCL 4 with 20 extensions (1,300e) and source/ctrl containers already built,
 *       ZERO roads at t=0, and a vertical swamp band at x=16..18 across src0->spawn!
 *
 * Verifies:
 *   1. Planner places swamp road sites FIRST (before plain corridor tiles).
 *   2. Builders construct the road corridor autonomously.
 *   3. Once >=80% covered, scoreEnergyLeg flips haul -> roadHaul (2C:1M).
 *   4. A damaged road (<50% hits) triggers the `repair` op and heals cleanly.
 *   5. Closed energy audit totals with residual = 0, errors = 0.
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 3000);

const terrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => {
    if (x === 0 || x === 49 || y === 0 || y === 49) return "#";
    if (x >= 16 && x <= 18 && y >= 20 && y <= 30) return "~";
    return ".";
  }).join("")
);

const objs = [
  { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
  { type: "source", x: 10, y: 25 },
  { type: "source", x: 40, y: 25 },
  { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
  { type: "container", x: 11, y: 25, freezeDecay: true },
  { type: "container", x: 39, y: 25, freezeDecay: true },
  { type: "container", x: 25, y: 11, freezeDecay: true }
];

// Place all 20 RCL 4 extensions off the main corridors so road paving starts immediately.
let extPlaced = 0;
for (let y = 20; y <= 30 && extPlaced < 20; y += 2) {
  for (let x = 21; x <= 29 && extPlaced < 20; x += 2) {
    if (x === 25 || y === 25) continue;
    objs.push({ type: "extension", x, y, level: 4, energy: 50 });
    extPlaced++;
  }
}

const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
sim.addRoom("W1N1", terrain, objs);

let firstSwampSite = null;
let firstPlainSite = null;
let flippedToRoadHaul = null;

for (let i = 0; i < TICKS; i++) {
  sim.run(1);
  const sites = Object.values(sim.roomObjects).filter(o => o.type === "constructionSite" && o.structureType === "road");
  if (sites.length > 0) {
    const s = sites[0];
    const isSwamp = s.x >= 16 && s.x <= 18 && s.y >= 20 && s.y <= 30;
    if (isSwamp && !firstSwampSite) firstSwampSite = `t=${sim.gameTime - 1} (${s.x},${s.y})`;
    if (!isSwamp && !firstPlainSite) firstPlainSite = `t=${sim.gameTime - 1} (${s.x},${s.y})`;
  }
  const planOps = sim.memoryData.opsPlans?.W1N1?.ops || [];
  if (!flippedToRoadHaul && planOps.some(o => o.kind === "roadHaul")) {
    flippedToRoadHaul = `t=${sim.gameTime - 1}`;
  }
}

const roads = Object.values(sim.roomObjects).filter(o => o.room === "W1N1" && o.type === "road");
const swampRoads = roads.filter(r => r.x >= 16 && r.x <= 18 && r.y >= 20 && r.y <= 30).length;
const sum = sim.roomSummary("W1N1");
const a = sim.getEnergyAudit("W1N1");
const opKinds = (sim.memoryData.opsPlans?.W1N1?.ops || []).reduce((m, o) => ((m[o.kind] = (m[o.kind] || 0) + 1), m), {});

console.log(`\n=== Autonomous Road Paving Repro (${path.basename(BOT_FILE)}, ${TICKS}t) ===`);
console.log(`  firstSwampSite=${firstSwampSite || "NONE"} | firstPlainSite=${firstPlainSite || "NONE"}`);
console.log(`  roadsBuilt=${roads.length} (swamp=${swampRoads}) | flippedToRoadHaul=${flippedToRoadHaul || "not yet"}`);
console.log(`  ops=${JSON.stringify(opKinds)} | upg=${a.upgraded} bld=${a.built} rep=${a.repaired} dec=${a.pileDecay} res=${a.residual} err=${sum.errors}`);

// Now damage one road to <30% hits and verify repair op triggers and restores it!
if (roads.length > 0) {
  const targetRoad = roads[0];
  targetRoad.hits = Math.floor(targetRoad.hitsMax * 0.2);
  let sawRepairOp = false;
  for (let i = 0; i < 400; i++) {
    sim.run(1);
    if ((sim.memoryData.opsPlans?.W1N1?.ops || []).some(o => o.kind === "repair")) sawRepairOp = true;
  }
  const afterHits = targetRoad.hits;
  console.log(`  repairCheck: sawRepairOp=${sawRepairOp} | hits ${Math.floor(targetRoad.hitsMax * 0.2)} -> ${afterHits}/${targetRoad.hitsMax}`);
}

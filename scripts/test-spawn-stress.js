/**
 * scripts/test-spawn-stress.js — Single Greedy Spawn Torture Suite.
 *
 * Hammers ONE spawn with 3 scenarios:
 *   1. Forced deadlock recovery: kill all miners/haulers, drain spawn/ext/storage
 *      to 0, leave a lone 15W upgrader alive -> verify heartbeat breaks the lock
 *      and rebuilds to full steady state!
 *   2. High-RCL TTL wave (links + 15W upgraders + 5W1C link miners): compress
 *      every creep's TTL into 15..55 -> verify clean recovery to >18 cp/t.
 *   3. 4-source high-load single spawn (40 e/t gross, varied distances & swamp):
 *      measure steady-state CP/t vs theoretical max + spawn utilization.
 */
"use strict";

const assert = require("assert");
const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));

function makeTerrain() {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (x === 0 || x === 49 || y === 0 || y === 49) return "#";
      if (x === 33 && y >= 24 && y <= 41) return "#";
      if (x >= 13 && x <= 18 && y >= 18 && y <= 22) return "~";
      return ".";
    }).join("")
  );
}

function buildRcl7Objects(terrain, sources, withLinks) {
  const SPAWN = { x: 25, y: 24 };
  const CTRL = { x: 25, y: 8 };
  const objs = [
    { type: "controller", x: CTRL.x, y: CTRL.y, owned: true, level: 7, progress: 0 },
    ...sources.map(s => ({ type: "source", x: s.x, y: s.y })),
    { type: "spawn", name: "Spawn1", x: SPAWN.x, y: SPAWN.y, energy: 300 },
    { type: "storage", x: SPAWN.x, y: SPAWN.y + 2, energy: 5000 }
  ];
  const reserved = new Set();
  const reserve = (x, y) => reserved.add(`${x},${y}`);
  reserve(SPAWN.x, SPAWN.y);
  reserve(SPAWN.x, SPAWN.y + 2);
  reserve(SPAWN.x, SPAWN.y - 2);
  reserve(CTRL.x, CTRL.y);
  reserve(CTRL.x, CTRL.y + 2);
  reserve(CTRL.x + 1, CTRL.y + 2);
  for (const s of sources) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) reserve(s.x + dx, s.y + dy);
    }
    if (s.linkPos) reserve(s.linkPos.x, s.linkPos.y);
  }
  let ext = 0;
  for (let r = 1; r <= 14 && ext < 50; r++) {
    for (let x = SPAWN.x - r; x <= SPAWN.x + r && ext < 50; x++) {
      for (let y = SPAWN.y - r; y <= SPAWN.y + r && ext < 50; y++) {
        if (Math.max(Math.abs(x - SPAWN.x), Math.abs(y - SPAWN.y)) !== r) continue;
        if ((x + y) % 2 !== 0 || x <= 1 || x >= 48 || y <= 1 || y >= 48) continue;
        if (reserved.has(`${x},${y}`) || terrain[y][x] !== ".") continue;
        objs.push({ type: "extension", x, y, level: 7, energy: 100 });
        ext++;
      }
    }
  }
  if (withLinks) {
    objs.push({ type: "link", x: SPAWN.x, y: SPAWN.y - 2 });
    objs.push({ type: "link", x: CTRL.x, y: CTRL.y + 2 });
    for (const s of sources) {
      if (s.linkPos) objs.push({ type: "link", x: s.linkPos.x, y: s.linkPos.y });
    }
  }
  for (const s of sources) {
    if (withLinks && s.linkPos) continue;
    objs.push({ type: "container", x: s.x + (s.x < SPAWN.x ? 1 : -1), y: s.y });
  }
  objs.push({ type: "container", x: withLinks ? CTRL.x + 1 : CTRL.x, y: CTRL.y + 2 });
  return objs;
}

const THREE_SOURCES = [
  { id: "near", x: 20, y: 29, distEst: 6, linkPos: null },
  { id: "mid", x: 9, y: 19, distEst: 22, linkPos: { x: 11, y: 19 } },
  { id: "far", x: 43, y: 36, distEst: 28, linkPos: { x: 41, y: 36 } }
];

// --- 1. Forced Starvation / Lone-Upgrader Deadlock Recovery ---
{
  const terrain = makeTerrain();
  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false });
  sim.addRoom("W0N0", terrain, buildRcl7Objects(terrain, THREE_SOURCES, true));
  sim.run(1200);

  // Kill EVERY creep except one parked upgrader, and zero out spawn/extensions/storage!
  const memCreeps = sim.memoryData.creeps || {};
  let keptUpgrader = false;
  for (const [id, o] of Object.entries(sim.roomObjects)) {
    if (o.type === "creep") {
      const job = (memCreeps[o.name] || {}).job || "";
      if (!keptUpgrader && job.startsWith("upgrade:")) {
        keptUpgrader = true;
      } else {
        delete sim.roomObjects[id];
        delete memCreeps[o.name];
      }
    } else if (o.type === "spawn" || o.type === "extension" || o.type === "storage") {
      if (o.store) o.store.energy = 0;
    } else if (o.type === "link" || o.type === "container") {
      if (o.store) o.store.energy = 0;
    }
  }
  assert(keptUpgrader, "expected at least one upgrader alive before starvation test");

  // Run recovery window (1000t), then measure steady-state 1000t.
  sim.run(1000);
  const cp0 = sim.roomSummary("W0N0").totalCp;
  sim.run(1000);
  const sum = sim.roomSummary("W0N0");
  const steadyCp = (sum.totalCp - cp0) / 1000;
  console.log(`[1] Deadlock Recovery (0 energy, lone 15W upgrader): creeps=${sum.creeps}  recovered=${steadyCp.toFixed(2)} cp/t  errs=${sum.errors}`);
  assert.strictEqual(sim.errors.length, 0, sim.errors[0]);
  assert(steadyCp >= 18, `expected recovery >=18 cp/t, got ${steadyCp.toFixed(2)}`);
}

// --- 2. High-RCL TTL Wave (links + 15W upgraders + 5W1C miners) ---
{
  const terrain = makeTerrain();
  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false });
  sim.addRoom("W0N0", terrain, buildRcl7Objects(terrain, THREE_SOURCES, true));
  sim.run(1500);
  const live = Object.values(sim.roomObjects).filter(o => o.type === "creep" && !o.spawning);
  live.forEach((c, i) => {
    c.ageTime = sim.gameTime + 15 + (i % 5) * 10;
  });
  const cpWave0 = sim.roomSummary("W0N0").totalCp;
  sim.run(400);
  const cpWave1 = sim.roomSummary("W0N0").totalCp;
  sim.run(800);
  const sum = sim.roomSummary("W0N0");
  const waveCp = (cpWave1 - cpWave0) / 400;
  const postCp = (sum.totalCp - cpWave1) / 800;
  console.log(`[2] RCL7 Link TTL Wave (${live.length} creeps -> TTL 15..55): during=${waveCp.toFixed(2)} cp/t  after=${postCp.toFixed(2)} cp/t  creeps=${sum.creeps}  errs=${sum.errors}`);
  assert.strictEqual(sim.errors.length, 0, sim.errors[0]);
  assert(postCp >= 20, `expected post-wave >=20 cp/t, got ${postCp.toFixed(2)}`);
}

// --- 3. 4-Source High-Load Single Spawn (40 e/t gross, mixed links + hauls) ---
{
  const FOUR_SOURCES = [
    { id: "near", x: 20, y: 29, distEst: 6, linkPos: null },
    { id: "northW", x: 10, y: 12, distEst: 20, linkPos: null },
    { id: "mid", x: 9, y: 19, distEst: 22, linkPos: { x: 11, y: 19 } },
    { id: "far", x: 43, y: 36, distEst: 28, linkPos: { x: 41, y: 36 } }
  ];
  const terrain = makeTerrain();
  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false });
  sim.addRoom("W0N0", terrain, buildRcl7Objects(terrain, FOUR_SOURCES, true));
  sim.run(1600);
  const cp0 = sim.roomSummary("W0N0").totalCp;
  const i0 = sim.intentCpuTotal;
  const perf = sim.run(2400);
  const sum = sim.roomSummary("W0N0");
  const steadyCp = (sum.totalCp - cp0) / 2400;
  const iCpu = (sim.intentCpuTotal - i0) / 2400;
  // Rough 4-source theoretical max (~34.5 cp/t with 2 links + 2 hauls + bridge + 35W upgraders).
  const maxEst = 34.4;
  console.log(`[3] 4-Source Greedy Spawn (40 e/t gross, 4 links): steady=${steadyCp.toFixed(2)} / ~${maxEst} (${((steadyCp / maxEst) * 100).toFixed(1)}%)  creeps=${sum.creeps}  iCPU=${iCpu.toFixed(2)}  CP/iCPU=${(steadyCp / Math.max(iCpu, 0.01)).toFixed(2)}  ${Math.round(perf.ticksPerSec)} t/s  errs=${sum.errors}`);
  const lastPlan = sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0];
  const lastRecon = sim.consoleLines.filter(l => l.startsWith("[RECON]")).slice(-1)[0];
  if (lastPlan) console.log(`    ${lastPlan}`);
  if (lastRecon) console.log(`    ${lastRecon}`);
  assert.strictEqual(sim.errors.length, 0, sim.errors[0]);
  assert(steadyCp >= 28, `expected 4-source steady >=28 cp/t, got ${steadyCp.toFixed(2)}`);
}

console.log("ALL SINGLE-SPAWN STRESS TESTS PASSED ✅");

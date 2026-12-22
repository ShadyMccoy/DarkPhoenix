/**
 * scripts/bench-ideal.js — Theoretical Upper-Bound Benchmark.
 *
 * Stages a realistic single-spawn room with multiple sources at varied
 * distances (near, medium, far, and terrain-detour), computes the exact
 * mathematical steady-state maximum net CP/t physically extractable from
 * Screeps rules, then measures our bot's ACTUAL steady-state CP/t, mined e/t,
 * delivered e/t, and intent CPU as a % of that ideal ceiling!
 *
 * Usage:
 *   node scripts/bench-ideal.js [botFile=dist/ops-main.js] [ticks=3000] [withLinks=0|1]
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 3000);
const WITH_LINKS = process.argv[4] === "1";

const SOURCE_RATE = 10;
const CREEP_LIFE = 1500;
const LINK_LOSS = 0.03;
const SPAWN_PARTS_MAX = 1 / 3; // 500 parts per 1500t

// Real-world-ish room: one spawn + controller + 3 sources at varied distances
// (near plain d~7, medium plain d~19, far behind a wall detour d~32).
const terrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => {
    if (x === 0 || x === 49 || y === 0 || y === 49) return "#";
    // Ridge forcing a detour to the far source (south-east)
    if (x === 33 && y >= 24 && y <= 41) return "#";
    // Small swamp patch between spawn and medium source
    if (x >= 13 && x <= 18 && y >= 18 && y <= 22) return "~";
    return ".";
  }).join("")
);

const SPAWN = { x: 25, y: 24 };
const CTRL = { x: 25, y: 8 };
const SOURCES = [
  { id: "near", x: 20, y: 29, distEst: 6, linkPos: null },
  { id: "mid", x: 9, y: 19, distEst: 22, linkPos: { x: 11, y: 19 } },
  { id: "far", x: 43, y: 36, distEst: 28, linkPos: { x: 41, y: 36 } }
];

function theoreticalMax(withLinks) {
  let grossMined = 0;
  let totalLoss = 0;
  let totalBodyEt = 0;
  let totalSpawnPartsEt = 0;

  console.log("\n=== Theoretical Steady-State Ceiling (3 sources, 1 spawn, RCL7) ===");
  for (let i = 0; i < SOURCES.length; i++) {
    const s = SOURCES[i];
    const life = Math.max(1, CREEP_LIFE - s.distEst);
    grossMined += SOURCE_RATE;

    const useLink = withLinks && s.linkPos !== null;
    // Ideal static miner: 5W + 1M (or 5W + 1C + 1M for link)
    const mCost = useLink ? 600 : 550;
    const mParts = useLink ? 7 : 6;
    const mEt = mCost / life;
    const mSpawn = mParts / life;

    if (useLink) {
      // Direct link: 3% loss, 0 hauler cost, 0 hauler spawn time!
      const loss = SOURCE_RATE * LINK_LOSS;
      totalLoss += loss;
      totalBodyEt += mEt;
      totalSpawnPartsEt += mSpawn;
      console.log(
        `  src[${s.id}] d=${s.distEst}: LINK  gross=${SOURCE_RATE.toFixed(1)}  loss=-${loss.toFixed(2)}  ` +
          `miner=-${mEt.toFixed(2)}  net=${(SOURCE_RATE - loss - mEt).toFixed(2)} e/t`
      );
    } else {
      // Ideal unpaved 1C:1M hauler: carryParts = 2 * flow * dist / 50
      const carry = (2 * SOURCE_RATE * s.distEst) / 50;
      const hCost = carry * 100; // 50 CARRY + 50 MOVE per pair
      const hParts = carry * 2;
      const hEt = hCost / CREEP_LIFE;
      const hSpawn = hParts / CREEP_LIFE;
      totalBodyEt += mEt + hEt;
      totalSpawnPartsEt += mSpawn + hSpawn;
      console.log(
        `  src[${s.id}] d=${s.distEst}: HAUL  gross=${SOURCE_RATE.toFixed(1)}  miner=-${mEt.toFixed(2)}  ` +
          `haul(${carry.toFixed(1)}C)=-${hEt.toFixed(2)}  net=${(SOURCE_RATE - mEt - hEt).toFixed(2)} e/t`
      );
    }
  }

  // Ideal hub->controller bridge cost for any source hauled to spawn (d~16).
  const ctrlDist = 16;
  const hauledToSpawn = withLinks ? 10 : 30;
  const bridgeFlow = Math.max(0, hauledToSpawn - totalBodyEt);
  if (bridgeFlow > 0) {
    const bCarry = (2 * bridgeFlow * ctrlDist) / 50;
    const bEt = (bCarry * 100) / CREEP_LIFE;
    const bSpawn = (bCarry * 2) / CREEP_LIFE;
    totalBodyEt += bEt;
    totalSpawnPartsEt += bSpawn;
    console.log(`  bridge(spawn->ctrl d=${ctrlDist}): flow=${bridgeFlow.toFixed(1)}  haul(${bCarry.toFixed(1)}C)=-${bEt.toFixed(2)} e/t`);
  }

  // Upgrader overhead (parked at controller: 1W per cp/t, amortized 100e / 1500t)
  const netBeforeUp = grossMined - totalLoss - totalBodyEt;
  const upCostPerEt = 100 / CREEP_LIFE; // 100e per WORK / 1500t
  const upPartsPerEt = 1 / CREEP_LIFE;
  const maxCpEt = netBeforeUp / (1 + upCostPerEt);
  const upBodyEt = maxCpEt * upCostPerEt;
  totalBodyEt += upBodyEt;
  totalSpawnPartsEt += maxCpEt * upPartsPerEt;

  const spawnUtilPct = (totalSpawnPartsEt / SPAWN_PARTS_MAX) * 100;
  console.log(
    `  IDEAL TOTAL: gross=${grossMined.toFixed(2)} e/t  loss=${totalLoss.toFixed(2)}  ` +
      `bodyOverhead=${totalBodyEt.toFixed(2)}  spawn=${spawnUtilPct.toFixed(1)}%  => MAX=${maxCpEt.toFixed(2)} cp/t`
  );
  return { grossMined, maxCpEt, spawnUtilPct };
}

const ideal = theoreticalMax(WITH_LINKS);

const sim = new FastSim({ botFile: BOT_FILE, logConsole: false });
const objects = [
  { type: "controller", x: CTRL.x, y: CTRL.y, owned: true, level: 7, progress: 0 },
  ...SOURCES.map(s => ({ type: "source", x: s.x, y: s.y })),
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
for (const s of SOURCES) {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      reserve(s.x + dx, s.y + dy);
    }
  }
  if (s.linkPos) reserve(s.linkPos.x, s.linkPos.y);
}
// Full RCL7 checkerboard extensions (50 x 100e) so builders don't confound the
// pure steady-state mining->logistics->upgrade ceiling measurement!
let ext = 0;
for (let r = 1; r <= 14 && ext < 50; r++) {
  for (let x = SPAWN.x - r; x <= SPAWN.x + r && ext < 50; x++) {
    for (let y = SPAWN.y - r; y <= SPAWN.y + r && ext < 50; y++) {
      if (Math.max(Math.abs(x - SPAWN.x), Math.abs(y - SPAWN.y)) !== r) continue;
      if ((x + y) % 2 !== 0) continue;
      if (x <= 1 || x >= 48 || y <= 1 || y >= 48) continue;
      if (reserved.has(`${x},${y}`)) continue;
      if (terrain[y][x] !== ".") continue;
      objects.push({ type: "extension", x, y, level: 7, energy: 100 });
      ext++;
    }
  }
}
if (WITH_LINKS) {
  // 4 legal RCL7 links: spawn hub, controller, mid source, far source.
  objects.push({ type: "link", x: SPAWN.x, y: SPAWN.y - 2 });
  objects.push({ type: "link", x: CTRL.x, y: CTRL.y + 2 });
  for (const s of SOURCES) {
    if (s.linkPos) objects.push({ type: "link", x: s.linkPos.x, y: s.linkPos.y });
  }
}
// Standing containers at sources (where no link) + controller for pure steady-state test.
for (const s of SOURCES) {
  if (WITH_LINKS && s.linkPos) continue;
  objects.push({ type: "container", x: s.x + (s.x < SPAWN.x ? 1 : -1), y: s.y });
}
objects.push({ type: "container", x: WITH_LINKS ? CTRL.x + 1 : CTRL.x, y: CTRL.y + 2 });
sim.addRoom("W0N0", terrain, objects);

// Warm up, then measure steady-state window separately!
const warmup = Math.floor(TICKS * 0.4);
const measure = TICKS - warmup;
sim.run(warmup);
const cp0 = sim.roomSummary("W0N0").totalCp;
const iCpu0 = sim.intentCpuTotal;
const perf = sim.run(measure);
const cp1 = sim.roomSummary("W0N0").totalCp;
const iCpu1 = sim.intentCpuTotal;
const sum = sim.roomSummary("W0N0");

const steadyCpEt = (cp1 - cp0) / measure;
const steadyICpu = (iCpu1 - iCpu0) / measure;
const pctOfIdeal = (steadyCpEt / ideal.maxCpEt) * 100;

console.log(`\n=== Actual Bot Performance (${path.basename(BOT_FILE)}, links=${WITH_LINKS}) ===`);
console.log(`  Warmup: t0..t${warmup} | Steady-state window: t${warmup}..t${TICKS} (${measure}t)`);
console.log(`  Steady CP/t: ${steadyCpEt.toFixed(2)} / ${ideal.maxCpEt.toFixed(2)} ideal  (${pctOfIdeal.toFixed(1)}% of theoretical max!)`);
console.log(`  Total CP:    ${sum.totalCp}  |  Creeps: ${sum.creeps}  |  Steady iCPU: ${steadyICpu.toFixed(2)}  |  CP/iCPU: ${(steadyCpEt / Math.max(steadyICpu, 0.01)).toFixed(2)}`);
console.log(`  Errors:      ${sum.errors}  |  Sim speed: ${Math.round(perf.ticksPerSec)} t/s`);
const lastPlan = sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0];
const lastRecon = sim.consoleLines.filter(l => l.startsWith("[RECON]")).slice(-1)[0];
if (lastPlan) console.log(`  ${lastPlan}`);
if (lastRecon) console.log(`  ${lastRecon}`);

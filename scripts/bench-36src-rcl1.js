/**
 * scripts/bench-36src-rcl1.js — 36-Source / 9-Room (3x3), 1 RCL-1 Spawn Benchmark.
 *
 * World layout: 3x3 grid W0N0..W2N2 (9 rooms, open exits between all neighbors).
 *   - Center room W1N1: 1 spawn (25,25), 1 controller (25,10), 4 sources (corners).
 *   - 8 surrounding rooms: 4 sources each (corners) -> 36 sources total = 360 e/t gross!
 *
 * Part 1: Exact mathematical spawn-constrained frontier (1 spawn = 0.3333 parts/tick)
 *         comparing body caps:
 *           - RCL 1 (300e max body, no extensions/links)
 *           - RCL 2 (550e max body)
 *           - RCL 3 (800e max body)
 *           - RCL 7 (5,300e max body, haul only)
 *         Shows EXACTLY when spawn time (500 parts / 1500t) slams shut!
 *
 * Part 2: Runs our ACTUAL bot (dist/ops-main.js) inside FastSim on the real
 *         9-room, 36-source RCL 1 world (2500t) with a closed 0-residual energy audit
 *         (plus note: our bot currently plans single-room only, so it sees W1N1's
 *         4 home sources and leaves the 32 remote sources untouched — quantifying
 *         the exact next step!).
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 2500);

const CREEP_LIFE = 1500;
const SPAWN_PARTS_MAX = 1 / 3; // 500 parts / 1500t
const SOURCE_RATE = 10;

// 3x3 grid coordinates relative to center (1, 1) -> W1N1
const SPAWN_GLOBAL = { x: 1 * 50 + 25, y: 1 * 50 + 25 };
const CTRL_GLOBAL = { x: 1 * 50 + 25, y: 1 * 50 + 10 };
const SRC_OFFSETS = [
  { x: 10, y: 10 },
  { x: 40, y: 10 },
  { x: 10, y: 40 },
  { x: 40, y: 40 }
];

const allSources = [];
for (let rx = 0; rx < 3; rx++) {
  for (let ry = 0; ry < 3; ry++) {
    const room = `W${rx}N${ry}`;
    for (let si = 0; si < SRC_OFFSETS.length; si++) {
      const off = SRC_OFFSETS[si];
      const gx = rx * 50 + off.x;
      const gy = ry * 50 + off.y;
      const distSpawn = Math.max(Math.abs(gx - SPAWN_GLOBAL.x), Math.abs(gy - SPAWN_GLOBAL.y));
      const distCtrl = Math.max(Math.abs(gx - CTRL_GLOBAL.x), Math.abs(gy - CTRL_GLOBAL.y));
      allSources.push({ room, localX: off.x, localY: off.y, distSpawn, distCtrl, isHome: rx === 1 && ry === 1 });
    }
  }
}

/** Compute optimal steady-state CP/t for 1 spawn (0.3333 parts/tick) given max body budget. */
function solveSpawnCeiling(budget, label) {
  // Ideal unpaved 1:1 bodies capped at `budget` (50-part limit also enforced).
  // Ideal unpaved static miner: W-heavy + 1M (up to 5W + 1M = 550e, 6 parts).
  const mWork = Math.min(5, Math.floor((budget - 50) / 100));
  const mMove = 1;
  const mCost = mWork * 100 + mMove * 50;
  const mParts = mWork + mMove;
  const mRate = mWork * 2; // e/t per miner

  // Hauler: paired 1C:1M (max 25 pairs = 50 parts).
  const hPairs = Math.min(25, Math.floor(budget / 100));
  const hCost = hPairs * 100;
  const hParts = hPairs * 2;

  // Upgrader: W-heavy + 1C + 1M (parked at controller, 100% WORK uptime via same-tick withdraw).
  const uWork = Math.min(15, Math.floor((budget - 100) / 100));
  const uCost = uWork * 100 + 100;
  const uParts = uWork + 2;

  // Note: for each source, route DIRECTLY to ctrl (cheaper when haul > spawn!) OR to spawn to pay body costs.
  // Spawn-part cost per e/t of a source delivering to ctrl = (miner parts + hauler parts) / 1500
  // Marginal CP/spawnPart ranking: pick sources with smallest (spawnParts + energyOverhead -> upgraderParts) per net CP!
  const ranked = allSources
    .map(s => {
      // Unpaved walk time for miner (with mMove vs mWork: ticks per step = ceil(mWork / mMove))
      const mWalkTicks = s.distSpawn * Math.ceil(mWork / mMove);
      const mLife = Math.max(1, CREEP_LIFE - mWalkTicks);
      const miners = Math.ceil(SOURCE_RATE / mRate);
      const mEnergyEt = (miners * mCost) / mLife;
      const mSpawnEt = (miners * mParts) / mLife;

      // Hauler distance = source -> ctrl (direct bypass, 1:1 speed = 1 tile/tick)
      const hCarryNeed = (2 * SOURCE_RATE * s.distCtrl) / 50;
      const hLife = Math.max(1, CREEP_LIFE - s.distSpawn); // worst-case spawn delivery walk
      const hEnergyEt = (hCarryNeed * 100) / CREEP_LIFE; // continuous C:M pairs
      const hSpawnEt = (hCarryNeed * 2) / hLife;

      // Energy cost to replace miners + haulers + amortized upgrader body per e/t
      const upEnergyPerCp = uCost / (uWork * Math.max(1, CREEP_LIFE - 15));
      const upSpawnPerCp = uParts / (uWork * Math.max(1, CREEP_LIFE - 15));

      const netCp = (SOURCE_RATE - mEnergyEt - hEnergyEt) / (1 + upEnergyPerCp);
      const totalSpawn = mSpawnEt + hSpawnEt + Math.max(0, netCp) * upSpawnPerCp;
      const efficiency = totalSpawn > 0 ? netCp / totalSpawn : 0;
      return { ...s, miners, hCarryNeed, mEnergyEt, hEnergyEt, netCp, totalSpawn, efficiency, mSpawnEt, hSpawnEt };
    })
    .sort((a, b) => b.efficiency - a.efficiency);

  // Fill the 1 spawn (0.3333 parts/tick) strictly in best CP-per-spawnPart order!
  // Allow fractional last source to represent exact optimal partial saturation.
  let spawnUsed = 0;
  let totalCp = 0;
  let totalMined = 0;
  let totalBodyEt = 0;
  let fullSources = 0;
  let partialFrac = 0;
  let homeUsed = 0;
  let remoteUsed = 0;

  for (const s of ranked) {
    if (s.netCp <= 0 || spawnUsed >= SPAWN_PARTS_MAX) break;
    const take = Math.min(1, (SPAWN_PARTS_MAX - spawnUsed) / s.totalSpawn);
    spawnUsed += take * s.totalSpawn;
    totalCp += take * s.netCp;
    totalMined += take * SOURCE_RATE;
    totalBodyEt += take * (SOURCE_RATE - s.netCp);
    if (take >= 0.999) {
      fullSources += 1;
      if (s.isHome) homeUsed++;
      else remoteUsed++;
    } else {
      partialFrac = take;
    }
  }

  // Also estimate total live creeps at that steady state
  const liveParts = spawnUsed * CREEP_LIFE;
  const avgParts = (mParts + hParts + uParts) / 3;
  const estCreeps = Math.round(liveParts / avgParts);

  console.log(
    `  ${label.padEnd(22)} cap=${String(budget).padStart(4)}e  ` +
      `M(${mWork}W${mMove}M) H(${hPairs}C) U(${uWork}W)  |  ` +
      `MAX=${totalCp.toFixed(2).padStart(5)} cp/t  ` +
      `(${((totalCp / 360) * 100).toFixed(1)}% of 360)  ` +
      `src=${fullSources}${partialFrac > 0.01 ? `+${partialFrac.toFixed(2)}` : ""}/36 ` +
      `(home=${homeUsed}, rem=${remoteUsed})  ` +
      `spawn=${((spawnUsed / SPAWN_PARTS_MAX) * 100).toFixed(1)}%  ` +
      `~${estCreeps} creeps`
  );
  return { totalCp, fullSources, partialFrac, spawnUsed };
}

console.log("\n=== Part 1: 36-Source / 9-Room (3x3) Exact 1-Spawn Ceiling (360 e/t gross!) ===");
console.log("  1 Spawn = 500 creep parts / 1500t = 0.3333 parts/tick (NO links, NO terminals, unpaved)");
console.log(`  Source distances to W1N1 ctrl: home d=${allSources.filter(s => s.isHome).map(s => s.distCtrl).join(",")} | remote min=${Math.min(...allSources.filter(s => !s.isHome).map(s => s.distCtrl))}, max=${Math.max(...allSources.filter(s => !s.isHome).map(s => s.distCtrl))}\n`);

solveSpawnCeiling(300, "RCL 1 (no ext)");
solveSpawnCeiling(550, "RCL 2 (5 ext)");
solveSpawnCeiling(800, "RCL 3 (10 ext)");
solveSpawnCeiling(1300, "RCL 4 (20 ext)");
solveSpawnCeiling(1800, "RCL 5 (30 ext)");
solveSpawnCeiling(2300, "RCL 6 (40 ext)");
solveSpawnCeiling(5300, "RCL 7 (50 ext)");

// --- Also show the spawn-part wall source-by-source for RCL 1 (300e) ---
console.log("\n=== RCL 1 (300e) Spawn-Part Budget Breakdown (500 parts / 1500t = 0.3333 parts/t) ===");
const mWork = 2, mMove = 1, mCost = 250, mParts = 3, mRate = 4; // 2W1M miner (250e, 3 parts, 4 e/t)
const uWork = 2, uCost = 300, uParts = 4; // 2W1C1M upgrader (300e, 4 parts, 2 cp/t)
const sortedR1 = allSources
  .map(s => {
    const miners = Math.ceil(SOURCE_RATE / mRate); // 3 miners = 12W -> capped to 10 e/t (9 parts!)
    const mLife = Math.max(1, CREEP_LIFE - s.distSpawn * 2);
    const mSpawnEt = (miners * mParts) / mLife;
    const mEnergyEt = (miners * mCost) / mLife;
    const hCarry = (2 * SOURCE_RATE * s.distCtrl) / 50;
    const hSpawnEt = (hCarry * 2) / Math.max(1, CREEP_LIFE - s.distSpawn);
    const hEnergyEt = (hCarry * 100) / CREEP_LIFE;
    const netCp = (SOURCE_RATE - mEnergyEt - hEnergyEt) / (1 + uCost / (uWork * Math.max(1, CREEP_LIFE - 15)));
    const uSpawnEt = Math.max(0, netCp) * (uParts / (uWork * Math.max(1, CREEP_LIFE - 15)));
    return { ...s, mSpawnEt, hSpawnEt, uSpawnEt, totalSpawn: mSpawnEt + hSpawnEt + uSpawnEt, netCp };
  })
  .sort((a, b) => (b.netCp / b.totalSpawn) - (a.netCp / a.totalSpawn));

let cum = 0;
let cumCp = 0;
for (let i = 0; i < Math.min(10, sortedR1.length); i++) {
  const s = sortedR1[i];
  const prev = cum;
  cum += s.totalSpawn;
  cumCp += s.netCp;
  const tag = prev >= SPAWN_PARTS_MAX ? "BLOCKED (spawn full!)" : cum > SPAWN_PARTS_MAX ? "PARTIAL (spawn wall!)" : "OK";
  console.log(
    `  #${String(i + 1).padStart(2)} ${s.room}(${s.localX},${s.localY}) d=${String(s.distCtrl).padStart(2)}: ` +
      `spawn=${((s.totalSpawn / SPAWN_PARTS_MAX) * 100).toFixed(1).padStart(5)}% ` +
      `(M:${((s.mSpawnEt / SPAWN_PARTS_MAX) * 100).toFixed(1)}% H:${((s.hSpawnEt / SPAWN_PARTS_MAX) * 100).toFixed(1)}% U:${((s.uSpawnEt / SPAWN_PARTS_MAX) * 100).toFixed(1)}%)  ` +
      `net=${s.netCp.toFixed(2)} cp/t  cum=${((cum / SPAWN_PARTS_MAX) * 100).toFixed(1).padStart(5)}%  ${tag}`
  );
}

// --- Part 2: Run ACTUAL bot on the real 9-room, 36-source RCL 1 world in FastSim ---
console.log(`\n=== Part 2: Actual Bot on 9-Room / 36-Source RCL 1 World (${TICKS}t) ===`);
const openTerrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => {
    // Corner pillars only so all 4 room exits stay completely open!
    if ((x === 0 || x === 49) && (y === 0 || y === 49)) return "#";
    return ".";
  }).join("")
);

const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
for (let rx = 0; rx < 3; rx++) {
  for (let ry = 0; ry < 3; ry++) {
    const room = `W${rx}N${ry}`;
    const isHome = rx === 1 && ry === 1;
    const objs = [
      { type: "controller", x: 25, y: 10, owned: isHome, level: isHome ? 1 : 0, progress: 0 },
      ...SRC_OFFSETS.map(o => ({ type: "source", x: o.x, y: o.y }))
    ];
    if (isHome) objs.push({ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 });
    sim.addRoom(room, openTerrain, objs);
  }
}

const perf = sim.run(TICKS);
const sum = sim.roomSummary("W1N1");
const a = sim.getEnergyAudit("W1N1");
console.log(
  `  Bot: ${path.basename(BOT_FILE)} | W1N1 RCL=${sum.rcl} | Total CP=${sum.totalCp} (${(sum.totalCp / TICKS).toFixed(2)}/t) | ` +
    `Creeps=${sum.creeps} | iCPU=${perf.avgIntentCpu.toFixed(2)} | CP/iCPU=${(sum.totalCp / Math.max(sim.intentCpuTotal, 0.01)).toFixed(2)} | ` +
    `${Math.round(perf.ticksPerSec)} t/s | errs=${sum.errors}`
);
console.log(
  `  W1N1 Audit (4 home src = 40 e/t pot): harvested=${a.harvested} (${(a.harvested / TICKS).toFixed(2)}/t) | ` +
    `upgraded=${a.upgraded} (${(a.upgraded / TICKS).toFixed(2)}/t) | spawned=${a.spawnedTotal} (${(a.spawnedTotal / TICKS).toFixed(2)}/t) | ` +
    `decay=${a.pileDecay} (${(a.pileDecay / TICKS).toFixed(2)}/t) | built=${a.built} | residual=${a.residual}`
);
// Multi-room closed energy audit across all 9 rooms
let totHarv = 0;
let totUp = 0;
let totSpn = 0;
let totDec = 0;
let totBld = 0;
let totRes = 0;
const activeRooms = [];
for (let rx = 0; rx < 3; rx++) {
  for (let ry = 0; ry < 3; ry++) {
    const rn = `W${rx}N${ry}`;
    const ra = sim.getEnergyAudit(rn);
    totHarv += ra.harvested;
    totUp += ra.upgraded;
    totSpn += ra.spawnedTotal;
    totDec += ra.pileDecay;
    totBld += ra.built;
    totRes += ra.residual;
    if (ra.harvested > 0 || ra.pileDecay > 0 || ra.upgraded > 0) {
      activeRooms.push(`${rn}:h=${ra.harvested},d=${ra.pileDecay},r=${ra.residual}`);
    }
  }
}
console.log(
  `  9-Room Total Audit: harvested=${totHarv} | upgraded=${totUp} | spawned=${totSpn} | ` +
    `decay=${totDec} | built=${totBld} | residual=${totRes}`
);
console.log(`  Active rooms: ${activeRooms.join(" | ")}`);
console.log(`  Spawning by op: ${Object.entries(a.spawnedByOp).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k}=${v}(x${a.spawnCountByOp[k]})`).join("  ")}`);
const lastPlan = sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0];
const lastRecon = sim.consoleLines.filter(l => l.startsWith("[RECON]")).slice(-1)[0];
if (lastPlan) console.log(`  ${lastPlan}`);
if (lastRecon) console.log(`  ${lastRecon}`);

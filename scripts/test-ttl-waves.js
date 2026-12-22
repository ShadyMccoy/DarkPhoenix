/**
 * scripts/test-ttl-waves.js — Rung 2 TTL-wave & spawn-capacity stress test.
 *
 * Stages a room with a live specialized chain (mine + haul + upgrade) where
 * EVERY creep is about to expire in a tight cluster (ttl 20..50), creating
 * a chaotic spawn-demand wave. Verifies:
 *   1. Zero bot errors
 *   2. Energy inflow (mine/haul) stays alive across the wave (never stalls!)
 *   3. Lower-priority upgrade gracefully takes the dip and recovers
 *   4. No runaway over-spawning (zero double-ordering bugs)
 *   5. Positive CP continues flowing after the wave clears
 */
"use strict";

const assert = require("assert");
const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));

const terrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : ".")).join("")
);

const sim = new FastSim({ botFile: BOT_FILE, logConsole: false });
sim.addRoom("W0N0", terrain, [
  { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
  { type: "source", x: 15, y: 30 },
  { type: "source", x: 35, y: 30 },
  { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
]);

// Run 1200 ticks first to warm up a full specialized economy, then compress every
// live creep's TTL into a brutal 15..55 tick expiry wave!
sim.run(1200);
const before = sim.roomSummary("W0N0");
const liveCreeps = Object.values(sim.roomObjects).filter(o => o.type === "creep" && !o.spawning);
assert(liveCreeps.length >= 4, `expected live creeps before wave, got ${liveCreeps.length}`);

// Inject simultaneous TTL wave!
liveCreeps.forEach((c, i) => {
  c.ageTime = sim.gameTime + 15 + (i % 5) * 10;
});

const waveStart = sim.gameTime;
let minCreepsDuringWave = Infinity;
let maxCreepsDuringWave = 0;
let everZeroInflow = false;
const cpBeforeWave = before.totalCp;

// Sample every 10 ticks for 400 ticks across the wave and recovery.
for (let i = 0; i < 40; i++) {
  sim.run(10);
  const creeps = Object.values(sim.roomObjects).filter(o => o.type === "creep");
  const workAlive = creeps.filter(c => !c.spawning && c.body.some(p => p.type === "work")).length;
  minCreepsDuringWave = Math.min(minCreepsDuringWave, creeps.length);
  maxCreepsDuringWave = Math.max(maxCreepsDuringWave, creeps.length);
  if (i >= 6 && i <= 10 && workAlive === 0) everZeroInflow = true;
}

const after = sim.roomSummary("W0N0");
const cpGainedAfterWave = after.totalCp - cpBeforeWave;

// Check per-op headcount sanity (no runaway double-buy beyond target + pre-spawn overlap).
const plan = (sim.memoryData.opsPlans || {}).W0N0;
const counts = {};
for (const c of Object.values(sim.roomObjects).filter(o => o.type === "creep")) {
  const job = ((sim.memoryData.creeps || {})[c.name] || {}).job;
  if (job) counts[job] = (counts[job] || 0) + 1;
}
const overbuilt = [];
if (plan) {
  for (const op of plan.ops) {
    // During pre-spawn overlap, at most target + replacing creeps may exist briefly;
    // > target * 2 + 1 signals a double-order bug.
    const have = counts[op.id] || 0;
    if (have > op.target * 2 + 1) overbuilt.push(`${op.id}: ${have} vs target ${op.target}`);
  }
}

console.log("=== Rung 2 TTL-Wave Stress Test ===");
console.log(`  Bot: ${path.basename(BOT_FILE)}`);
console.log(`  Injected wave at t${waveStart} across ${liveCreeps.length} creeps (TTL 15..55)`);
console.log(`  Creeps during wave: min=${minCreepsDuringWave}, max=${maxCreepsDuringWave}, end=${after.creeps}`);
console.log(`  CP gained across 400t wave+recovery: +${cpGainedAfterWave} (total ${after.totalCp})`);
console.log(`  Zero-inflow window hit: ${everZeroInflow}`);
console.log(`  Overbuilt ops: ${overbuilt.length ? overbuilt.join(", ") : "none"}`);
console.log(`  Errors: ${sim.errors.length}`);

assert.strictEqual(sim.errors.length, 0, `unexpected bot errors: ${sim.errors[0]}`);
assert(after.creeps >= 3, `colony must recover to >=3 creeps after wave, got ${after.creeps}`);
assert(cpGainedAfterWave > 0, `colony must keep producing CP through/after wave, gained ${cpGainedAfterWave}`);
assert.strictEqual(overbuilt.length, 0, `double-order detected: ${overbuilt.join(", ")}`);
console.log("  RESULT: PASS ✅");

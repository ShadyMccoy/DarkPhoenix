/**
 * scripts/repro-from-snapshot.js — Resume ANY bot from a saved FastSim snapshot.
 *
 * Usage:
 *   node scripts/repro-from-snapshot.js <snapshot.json> [botFile] [ticks] [homeRoom]
 * Example:
 *   node scripts/repro-from-snapshot.js dist/snapshots/9room-t15000.json dist/ops-main.js 2000 W1N1
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const SNAP_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/snapshots/9room-t15000.json"));
const BOT_FILE = path.resolve(process.argv[3] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[4] || 2000);
const HOME = process.argv[5] || "W1N1";

const t0 = Date.now();
const sim = FastSim.loadSnapshot(SNAP_FILE, { botFile: BOT_FILE, logConsole: false, audit: false });
const loadMs = Date.now() - t0;
const startTick = sim.gameTime - 1;
const startSum = sim.roomSummary(HOME);

const perf = sim.run(TICKS);
const endSum = sim.roomSummary(HOME);
const deltaCp = endSum.totalCp - startSum.totalCp;
const exts = Object.values(sim.roomObjects).filter(o => o.room === HOME && o.type === "extension").length;
const conts = Object.values(sim.roomObjects).filter(o => o.room === HOME && o.type === "container").length;
const roads = Object.values(sim.roomObjects).filter(o => o.room === HOME && o.type === "road").length;
const creeps = Object.values(sim.roomObjects).filter(o => o.type === "creep");
const claims = creeps.filter(o => o.body.some(p => p.type === "claim")).length;
const resRooms = Object.values(sim.roomObjects)
  .filter(o => o.type === "controller" && o.reservation && o.reservation.endTime > sim.gameTime)
  .map(o => o.room);

console.log(
  `\n[snap] loaded in ${loadMs}ms | ${path.basename(BOT_FILE)} | t=${startTick} -> ${sim.gameTime - 1} (${TICKS}t @ ${Math.round(perf.ticksPerSec)} t/s)`
);
console.log(
  `  ${HOME}: RCL=${endSum.rcl} | +CP=${deltaCp} (${(deltaCp / TICKS).toFixed(2)} cp/t) | ext=${exts} cont=${conts} roads=${roads} | ` +
    `creeps=${creeps.length} (claim=${claims}) res=[${resRooms.join(",")}] | iCPU=${perf.avgIntentCpu.toFixed(2)} | errs=${endSum.errors}`
);
const lastPlan = sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0];
const lastRecon = sim.consoleLines.filter(l => l.startsWith("[RECON]")).slice(-1)[0];
if (lastPlan) console.log(`  ${lastPlan}`);
if (lastRecon) console.log(`  ${lastRecon}`);

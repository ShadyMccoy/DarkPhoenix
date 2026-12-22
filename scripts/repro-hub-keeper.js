/**
 * scripts/repro-hub-keeper.js — Minimal repro verifying the bidirectional
 * hub/storage link keeper feeds spawn.link from storage -> controllerLink
 * (replacing the bridge hauler!).
 *
 * Usage:
 *   node scripts/repro-hub-keeper.js [botFile] [ticks]
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 1000);

const bordered = () =>
  Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : ".")).join("")
  );

const objs = [
  { type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
  { type: "link", x: 25, y: 12 }, // controllerLink
  { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
  { type: "storage", x: 25, y: 23, energy: 50000 }, // storage adjacent to spawn.link
  { type: "link", x: 26, y: 23 }, // spawnLink (range 1 of storage, range 2 of spawn)
  { type: "source", x: 21, y: 25 },
  { type: "container", x: 22, y: 25, energy: 1000 },
  { type: "source", x: 29, y: 25 },
  { type: "container", x: 28, y: 25, energy: 1000 }
];
// Add 30 extensions (RCL 5 cap) so the room immediately tests steady-state link feeding.
let placed = 0;
for (let r = 2; r <= 8 && placed < 30; r++) {
  for (let x = 25 - r; x <= 25 + r && placed < 30; x++) {
    for (let y = 25 - r; y <= 25 + r && placed < 30; y++) {
      if (Math.max(Math.abs(x - 25), Math.abs(y - 25)) !== r) continue;
      if ((x + y) % 2 !== 0) continue;
      if (objs.some(o => o.x === x && o.y === y)) continue;
      objs.push({ type: "extension", x, y, energy: 50 });
      placed++;
    }
  }
}

const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
sim.addRoom("W0N0", bordered(), objs);
const perf = sim.run(TICKS);
const a = sim.getEnergyAudit("W0N0");
const sum = sim.roomSummary("W0N0");

console.log(
  `\n[repro-hub-keeper] ${path.basename(BOT_FILE)} | ${TICKS}t | CP=${a.upgraded} (${(a.upgraded / TICKS).toFixed(2)} cp/t) | ` +
    `linkSent=${a.linkSent} (${a.linkShots} shots) | linkTax=${a.linkTax} | Dec=${a.pileDecay} | ` +
    `iCPU=${perf.avgIntentCpu.toFixed(2)} | Res=${a.residual} | Err=${sum.errors}`
);
const lastPlan = sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0];
const lastRecon = sim.consoleLines.filter(l => l.startsWith("[RECON]")).slice(-1)[0];
if (lastPlan) console.log(`  ${lastPlan}`);
if (lastRecon) console.log(`  ${lastRecon}`);

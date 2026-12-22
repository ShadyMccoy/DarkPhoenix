/**
 * scripts/snapshot-9room.js — Run the 9-room open world once and save a FastSim snapshot.
 *
 * Usage:
 *   node scripts/snapshot-9room.js [botFile] [atTick] [outFile]
 * Example:
 *   node scripts/snapshot-9room.js dist/champion-rung4e.js 15000 dist/snapshots/9room-t15000.json
 */
"use strict";

const path = require("path");
const fs = require("fs");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const AT_TICK = Number(process.argv[3] || 15000);
const OUT_FILE = path.resolve(process.argv[4] || path.resolve(__dirname, `../dist/snapshots/9room-t${AT_TICK}.json`));

const openTerrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);
const SRC_OFFSETS = [
  { x: 10, y: 10 },
  { x: 40, y: 10 },
  { x: 10, y: 40 },
  { x: 40, y: 40 }
];

const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: false });
for (let rx = 0; rx < 3; rx++) {
  for (let ry = 0; ry < 3; ry++) {
    const isHome = rx === 1 && ry === 1;
    const objs = [
      { type: "controller", x: 25, y: 10, owned: isHome, level: isHome ? 1 : 0, progress: 0 },
      ...SRC_OFFSETS.map(o => ({ type: "source", x: o.x, y: o.y }))
    ];
    if (isHome) objs.push({ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 });
    sim.addRoom(`W${rx}N${ry}`, openTerrain, objs);
  }
}

const perf = sim.run(AT_TICK);
const sum = sim.roomSummary("W1N1");
const exts = Object.values(sim.roomObjects).filter(o => o.room === "W1N1" && o.type === "extension").length;
const conts = Object.values(sim.roomObjects).filter(o => o.room === "W1N1" && o.type === "container").length;
const roads = Object.values(sim.roomObjects).filter(o => o.room === "W1N1" && o.type === "road").length;
const saved = sim.saveSnapshot(OUT_FILE);
const sizeKB = Math.round(fs.statSync(saved).size / 1024);

console.log(
  `Saved snapshot: ${saved} (${sizeKB} KB) | t=${sim.gameTime - 1} | RCL=${sum.rcl} CP=${sum.totalCp} | ` +
    `ext=${exts} cont=${conts} roads=${roads} | ${Math.round(perf.ticksPerSec)} t/s | errs=${sum.errors}`
);

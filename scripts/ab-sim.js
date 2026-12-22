/**
 * scripts/ab-sim.js — Champion vs Challenger A/B harness on FastSim.
 *
 * Races two compiled bots across multiple worlds (open, asymmetric, swamp,
 * three-chamber maze, plus a real captured shard room) using the REAL
 * @screeps/engine game API and processor rules at hundreds of ticks/sec.
 *
 * Usage:
 *   node scripts/ab-sim.js [ticks=1500]
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const TICKS = Number(process.argv[2] || 1500);
const CHAMPION = path.resolve(__dirname, "../dist/main.js");
const CHALLENGER = path.resolve(__dirname, "../dist/ops-main.js");

function bordered(fillFn) {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) =>
      x === 0 || x === 49 || y === 0 || y === 49 ? "#" : fillFn ? fillFn(x, y) : "."
    ).join("")
  );
}

function buildWorlds() {
  const worlds = [
    {
      name: "two-source (open)",
      room: "W0N0",
      terrain: bordered(),
      objects: [
        { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
        { type: "source", x: 15, y: 30 },
        { type: "source", x: 35, y: 30 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
      ]
    },
    {
      name: "asymmetric (near+far)",
      room: "W0N0",
      terrain: bordered(),
      objects: [
        { type: "controller", x: 25, y: 8, owned: true, level: 1, progress: 0 },
        { type: "source", x: 22, y: 22 },
        { type: "source", x: 45, y: 45 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
      ]
    },
    {
      name: "swamp-barrier",
      room: "W0N0",
      terrain: bordered((x, y) => (y >= 31 && y <= 40 ? "~" : ".")),
      objects: [
        { type: "controller", x: 25, y: 8, owned: true, level: 1, progress: 0 },
        { type: "source", x: 25, y: 46 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
      ]
    },
    {
      name: "three-chamber (maze)",
      room: "W0N0",
      terrain: bordered((x, y) => {
        // Horizontal wall separating controller (north) with narrow doorway
        if (y === 16 && !(x >= 24 && x <= 25)) return "#";
        // Horizontal wall separating source (south) with offset doorway
        if (y === 34 && !(x >= 10 && x <= 11)) return "#";
        return ".";
      }),
      objects: [
        { type: "controller", x: 25, y: 8, owned: true, level: 1, progress: 0 },
        { type: "source", x: 40, y: 42 },
        { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
      ]
    }
  ];

  // Add a real captured shard terrain fixture if present.
  const realPath = path.resolve(__dirname, "../test/fixtures/real-rooms/shard3-W12N42.json");
  if (fs.existsSync(realPath)) {
    const fix = JSON.parse(fs.readFileSync(realPath, "utf8"));
    const ctrl = (fix.objects || []).find(o => o.type === "controller");
    const srcs = (fix.objects || []).filter(o => o.type === "source");
    if (ctrl && srcs.length > 0) {
      const objs = [
        { type: "controller", x: ctrl.x, y: ctrl.y, owned: true, level: 1, progress: 0 },
        ...srcs.map(s => ({ type: "source", x: s.x, y: s.y })),
        { type: "spawn", name: "Spawn1", x: 26, y: 22, energy: 300 }
      ];
      worlds.push({
        name: `real ${fix.room || "shard3-W12N42"}`,
        room: fix.room || "W12N42",
        terrain: fix.terrain,
        objects: objs
      });
    }
  }

  return worlds;
}

function runOne(botFile, world) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(world.room, world.terrain, world.objects);
  const perf = sim.run(TICKS);
  const sum = sim.roomSummary(world.room);
  return { perf, sum, consoleTail: sim.consoleLines.slice(-4), errors: sim.errors };
}

const worlds = buildWorlds();
console.log(`\n=== FastSim A/B Race: Champion (M1) vs Challenger (Nodes & Ops) — ${TICKS} ticks ===\n`);

let champTotalCp = 0;
let challTotalCp = 0;

for (const w of worlds) {
  const a = runOne(CHAMPION, w);
  const b = runOne(CHALLENGER, w);
  champTotalCp += a.sum.totalCp;
  challTotalCp += b.sum.totalCp;

  const deltaPct = a.sum.totalCp > 0 ? ((b.sum.totalCp - a.sum.totalCp) / a.sum.totalCp) * 100 : 0;
  const sign = deltaPct >= 0 ? "+" : "";
  console.log(`WORLD: ${w.name}`);
  console.log(
    `  Champion   (M1):  CP=${String(a.sum.totalCp).padStart(6)}  RCL=${a.sum.rcl}  creeps=${a.sum.creeps}  ` +
      `intentCpu=${a.perf.avgIntentCpu.toFixed(2)}  ${a.perf.ticksPerSec.toFixed(0)} t/s  errs=${a.sum.errors}`
  );
  console.log(
    `  Challenger (Ops): CP=${String(b.sum.totalCp).padStart(6)}  RCL=${b.sum.rcl}  creeps=${b.sum.creeps}  ` +
      `intentCpu=${b.perf.avgIntentCpu.toFixed(2)}  ${b.perf.ticksPerSec.toFixed(0)} t/s  errs=${b.sum.errors}  (${sign}${deltaPct.toFixed(1)}%)`
  );
  const lastRecon = [...b.consoleTail].reverse().find(l => l.startsWith("[RECON]"));
  if (lastRecon) console.log(`  ${lastRecon}`);
  const lastPlan = [...b.consoleTail].reverse().find(l => l.startsWith("[ops]"));
  if (lastPlan) console.log(`  ${lastPlan}`);
  if (b.errors.length > 0) console.log(`  CHALLENGER ERR: ${b.errors[0]}`);
  console.log();
}

const totalDelta = champTotalCp > 0 ? ((challTotalCp - champTotalCp) / champTotalCp) * 100 : 0;
console.log(
  `TOTAL CP: Champion=${champTotalCp} vs Challenger=${challTotalCp} (${totalDelta >= 0 ? "+" : ""}${totalDelta.toFixed(1)}%)`
);

/**
 * scripts/repro-unmined.js — Sprint #2 Min-Repro Harness for Unmined Source Gap.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { FastSim, parseTerrain } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 2500);
const VERBOSE = process.argv[4] === "v";

function bordered() {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : ".")).join("")
  );
}

function findSpawnSpot(terrain, avoid, preferred) {
  const arr = parseTerrain(terrain);
  const blocked = (x, y) => {
    if (x < 3 || x > 46 || y < 3 || y > 46) return true;
    if (arr[y * 50 + x] & 1) return true;
    for (const a of avoid) if (Math.max(Math.abs(a.x - x), Math.abs(a.y - y)) <= 2) return true;
    return false;
  };
  if (preferred && !blocked(preferred.x, preferred.y)) return preferred;
  return { x: 25, y: 25 };
}

function loadReal(file, spawnPref, label) {
  const fix = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../test/fixtures/real-rooms", file), "utf8"));
  const ctrl = fix.objects.find(o => o.type === "controller");
  const srcs = fix.objects.filter(o => o.type === "source");
  const sp = findSpawnSpot(fix.terrain, [ctrl, ...srcs], spawnPref);
  return {
    name: label,
    room: fix.room,
    terrain: fix.terrain,
    objects: [
      { type: "controller", x: ctrl.x, y: ctrl.y, owned: true, level: 1, progress: 0 },
      ...srcs.map(s => ({ type: "source", x: s.x, y: s.y })),
      { type: "spawn", name: "Spawn1", x: sp.x, y: sp.y, energy: 300 }
    ]
  };
}

const worlds = [
  loadReal("shard3-W1N6.json", { x: 28, y: 30 }, "W1N6"),
  loadReal("shard3-W21N9.json", { x: 19, y: 12 }, "W21N9"),
  {
    name: "4src-open",
    room: "W1N1",
    terrain: bordered(),
    objects: [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 10, y: 10 },
      { type: "source", x: 40, y: 10 },
      { type: "source", x: 10, y: 40 },
      { type: "source", x: 40, y: 40 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ]
  }
];

let totPot = 0, totCp = 0, totUnm = 0, totDec = 0, totBld = 0;
for (const w of worlds) {
  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
  sim.addRoom(w.room, w.terrain, w.objects);
  if (VERBOSE) {
    console.log(`\n--- ${w.name} timeline ---`);
    for (let t = 0; t < TICKS; t += 500) {
      sim.run(500);
      const a = sim.getEnergyAudit(w.room);
      const srcs = Object.values(sim.roomObjects).filter(o => o.type === "source").map(s => `(${s.x},${s.y}):${s.energy}`).join(" ");
      const sites = Object.values(sim.roomObjects).filter(o => o.type === "constructionSite").map(s => `${s.structureType}@(${s.x},${s.y}):${s.progress}/${s.progressTotal}`).join(" ");
      const creeps = Object.values(sim.roomObjects).filter(o => o.type === "creep");
      const mCnt = creeps.filter(c => ((sim.memoryData.creeps||{})[c.name]||{}).job?.startsWith("mine:")).length;
      const bCnt = creeps.filter(c => ((sim.memoryData.creeps||{})[c.name]||{}).job?.startsWith("build:")).length;
      console.log(`  t${sim.gameTime} rcl=${sim.roomSummary(w.room).rcl} cap=${sim.roomSummary(w.room).structures} M=${mCnt} B=${bCnt} n=${creeps.length} cp=${a.upgraded} unm=${a.unminedGap} dec=${a.pileDecay} bld=${a.built} srcs=[${srcs}] sites=[${sites}]`);
    }
    const lastPlan = sim.consoleLines.filter(l => l.startsWith("[ops]")).slice(-1)[0];
    if (lastPlan) console.log(`  ${lastPlan}`);
  } else {
    sim.run(TICKS);
  }
  const a = sim.getEnergyAudit(w.room);
  totPot += a.potential; totCp += a.upgraded; totUnm += a.unminedGap; totDec += a.pileDecay; totBld += a.built;
  console.log(
    `${w.name.padEnd(10)} CP=${String(a.upgraded).padStart(6)} (${((a.upgraded / a.potential) * 100).toFixed(1)}%)  ` +
      `Unm=${String(a.unminedGap).padStart(6)} (${((a.unminedGap / a.potential) * 100).toFixed(1)}%)  ` +
      `Dec=${String(a.pileDecay).padStart(6)} (${((a.pileDecay / a.potential) * 100).toFixed(1)}%)  ` +
      `Bld=${String(a.built).padStart(4)}  Spn=${String(a.spawnedTotal).padStart(5)}  res=${a.residual}  errs=${sim.errors.length}`
  );
}
console.log(
  `TOTAL      CP=${String(totCp).padStart(6)} (${((totCp / totPot) * 100).toFixed(1)}%)  ` +
    `Unm=${String(totUnm).padStart(6)} (${((totUnm / totPot) * 100).toFixed(1)}%)  ` +
    `Dec=${String(totDec).padStart(6)} (${((totDec / totPot) * 100).toFixed(1)}%)  Bld=${totBld}`
);

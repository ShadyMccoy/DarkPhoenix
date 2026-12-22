/**
 * scripts/repro-decay.js — Sprint #1 Min-Repro Harness for Cold-Start Pile Decay.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { FastSim, parseTerrain } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 2500);

function bordered() {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : ".")).join("")
  );
}

const worlds = [
  {
    name: "two-source",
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

const w13Path = path.resolve(__dirname, "../test/fixtures/real-rooms/shard3-W13N8.json");
if (fs.existsSync(w13Path)) {
  const fix = JSON.parse(fs.readFileSync(w13Path, "utf8"));
  const ctrl = fix.objects.find(o => o.type === "controller");
  const srcs = fix.objects.filter(o => o.type === "source");
  worlds.push({
    name: "W13N8",
    room: fix.room,
    terrain: fix.terrain,
    objects: [
      { type: "controller", x: ctrl.x, y: ctrl.y, owned: true, level: 1, progress: 0 },
      ...srcs.map(s => ({ type: "source", x: s.x, y: s.y })),
      { type: "spawn", name: "Spawn1", x: 38, y: 18, energy: 300 }
    ]
  });
}

let totPot = 0, totCp = 0, totDec = 0, totUnm = 0, totSpn = 0;
for (const w of worlds) {
  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
  sim.addRoom(w.room, w.terrain, w.objects);
  const i0 = sim.intentCpuTotal;
  sim.run(TICKS);
  const iCpu = (sim.intentCpuTotal - i0) / TICKS;
  const a = sim.getEnergyAudit(w.room);
  totPot += a.potential; totCp += a.upgraded; totDec += a.pileDecay; totUnm += a.unminedGap; totSpn += a.spawnedTotal;
  console.log(
    `${w.name.padEnd(12)} CP=${String(a.upgraded).padStart(6)} (${((a.upgraded / a.potential) * 100).toFixed(1)}%)  ` +
      `Dec=${String(a.pileDecay).padStart(6)} (${((a.pileDecay / a.potential) * 100).toFixed(1)}%)  ` +
      `Unm=${String(a.unminedGap).padStart(6)} (${((a.unminedGap / a.potential) * 100).toFixed(1)}%)  ` +
      `Spn=${String(a.spawnedTotal).padStart(5)}  Bld=${String(a.built).padStart(4)}  ` +
      `iCPU=${iCpu.toFixed(2)}  CP/C=${(a.upgraded / TICKS / Math.max(iCpu, 0.01)).toFixed(2)}  res=${a.residual}  errs=${sim.errors.length}`
  );
}
console.log(
  `TOTAL        CP=${String(totCp).padStart(6)} (${((totCp / totPot) * 100).toFixed(1)}%)  ` +
    `Dec=${String(totDec).padStart(6)} (${((totDec / totPot) * 100).toFixed(1)}%)  ` +
    `Unm=${String(totUnm).padStart(6)} (${((totUnm / totPot) * 100).toFixed(1)}%)  ` +
    `Spn=${String(totSpn).padStart(5)}`
);

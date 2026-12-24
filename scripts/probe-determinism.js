/**
 * Is the 3x3 run reproducible? Builds the same world twice in ONE process and
 * compares, so any difference is the harness, not the machine. Run the script
 * twice to compare across processes too.
 *
 *   node scripts/probe-determinism.js 2000
 *   node scripts/probe-determinism.js 2000 --audit-each-tick
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const TICKS = Number(process.argv[2] || 2000);
const PER_TICK_AUDIT = process.argv.includes("--audit-each-tick");
const BOT = path.resolve(__dirname, "../dist/ops-main.js");
const HOME = "W1N1";

const terrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);
const sources = [[10, 10], [40, 10], [10, 40], [40, 40]];

function build() {
  const sim = new FastSim({ botFile: BOT, logConsole: false, audit: true });
  for (let rx = 0; rx < 3; rx++) for (let ry = 0; ry < 3; ry++) {
    const name = `W${rx}N${ry}`;
    const home = name === HOME;
    const objs = [
      { type: "controller", x: 25, y: 10, owned: home, level: home ? 1 : 0, progress: 0 },
      ...sources.map(([x, y]) => ({ type: "source", x, y }))
    ];
    if (home) objs.push({ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 });
    sim.addRoom(name, terrain, objs);
  }
  return sim;
}

const WINDOW = Number(((process.argv.find(a => a.startsWith("--windows=")) || "").split("=")[1]) || 0);

function run(label) {
  const sim = build();
  if (WINDOW) {
    for (let done = 0; done < TICKS; done += WINDOW) {
      sim.resetAudit();
      sim.run(Math.min(WINDOW, TICKS - done));
    }
  } else if (PER_TICK_AUDIT) {
    for (let t = 0; t < TICKS; t++) { sim.resetAudit(); sim.tick(); }
  } else {
    sim.run(TICKS);
  }
  const s = sim.roomSummary(HOME);
  const creeps = Object.values(sim.roomObjects).filter(o => o && o.type === "creep").length;
  const exts = Object.values(sim.roomObjects).filter(o => o && o.room === HOME && o.type === "extension").length;
  const out = { label, rcl: s.rcl, totalCp: s.totalCp, creeps, exts, errors: sim.errors.length };
  console.log(JSON.stringify(out));
  return out;
}

const a = run("A");
const b = run("B");
const same = a.rcl === b.rcl && a.totalCp === b.totalCp && a.creeps === b.creeps && a.exts === b.exts;
console.log(same
  ? `SAME within process (${TICKS} ticks, perTickAudit=${PER_TICK_AUDIT})`
  : `DIFFERENT within process (${TICKS} ticks, perTickAudit=${PER_TICK_AUDIT})`);

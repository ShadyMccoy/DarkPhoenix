/**
 * scripts/repro-haul.js — one long haul, one complication per case.
 *
 * Every case is the same room (RCL3, one far source with a container, spawn,
 * 10 extensions) plus one change, so a difference from "clean" has one cause.
 *
 * Usage: node scripts/repro-haul.js [botFile=dist/ops-main.js] [case ...]
 */
"use strict";
const path = require("path");
const { isMainThread, parentPort, workerData } = require("worker_threads");
const { FastSim } = require("../test/sim/fastSim");
const { runHaulAudit } = require("../test/sim/haulAudit");
const { runParallel } = require("../test/sim/runParallel");

const ROOM = "W0N0";
const terrain = fill =>
  Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : (fill && fill(x, y)) || ".")).join("")
  );
const SPAWN = { x: 10, y: 25 };
function exts(n) {
  const out = [];
  for (let r = 2; out.length < n; r++)
    for (let dy = -r; dy <= r && out.length < n; dy++)
      for (let dx = -r; dx <= r && out.length < n; dx++)
        if (Math.max(Math.abs(dx), Math.abs(dy)) === r && (dx + dy) % 2 === 0 && dx && dy)
          out.push({ type: "extension", x: SPAWN.x + dx, y: SPAWN.y + dy, energy: 50 });
  return out;
}
const room = ({ far = 44, box = true, extra = [] } = {}) => [
  { type: "controller", x: 10, y: 10, owned: true, level: 3, progress: 0 },
  { type: "source", x: far, y: 25 },
  ...(box ? [{ type: "container", x: far - 1, y: 25, energy: 0 }] : []),
  { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
  ...exts(10),
  ...extra
];

const CASES = {
  clean: { terrain: terrain(), objects: room() },
  tight: { terrain: terrain(), objects: room({ far: 48 }) },
  near: { terrain: terrain(), objects: room({ far: 24 }) },
  swamp: { terrain: terrain(x => (x >= 24 && x <= 31 ? "~" : null)), objects: room() },
  detour: { terrain: terrain((x, y) => (x === 27 && y > 10 && y < 40 ? "#" : null)), objects: room() },
  gap: { terrain: terrain((x, y) => (x === 16 && y !== 25 ? "#" : null)), objects: room() },
  "gap+loop": { terrain: terrain((x, y) => (x === 16 && y !== 25 && y !== 4 ? "#" : null)), objects: room() },
  "gap+loop+parked": {
    terrain: terrain((x, y) => (x === 16 && y !== 25 && y !== 4 ? "#" : null)),
    objects: room({ extra: [{ type: "creep", name: "parked", x: 16, y: 25, body: ["move"], ttl: 100000 }] })
  },
  narrow: { terrain: terrain((x, y) => (x >= 20 && x <= 34 && y !== 25 ? "#" : null)), objects: room() },
  "no-box": { terrain: terrain(), objects: room({ box: false }) },
  "two-src": {
    terrain: terrain(),
    objects: room({ extra: [{ type: "source", x: 30, y: 40 }, { type: "container", x: 29, y: 39, energy: 0 }] })
  }
};

function runCase(name, botFile, warmup = 3000, ticks = 3000) {
  const c = CASES[name];
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(ROOM, c.terrain, c.objects);
  sim.run(warmup);
  sim.resetAudit(ROOM);
  const { rows, planned, piles } = runHaulAudit(sim, ROOM, ticks);
  const a = sim.getEnergyAudit(ROOM);
  return {
    name, rows, planned, errors: sim.errors.length, residual: a.residual,
    loss: (piles.places.source || { loss: 0 }).loss, allPiles: a.pileDecay / a.ticks, mined: a.harvested / a.ticks
  };
}

function print(r) {
  const f = (v, n = 0) => v.toFixed(n);
  console.log(`\n${r.name}: source pile loss ${f(r.loss, 2)} e/t (all piles ${f(r.allPiles, 2)}), mined ${f(r.mined, 1)}, errors ${r.errors}, residual ${r.residual}`);
  console.log("  plan: " + r.planned.map(p => `${p.count}x${p.carry}C d=${p.d} trip ${2 * (p.d + 1)} -> ${p.sink}`).join(" ; "));
  for (const x of r.rows)
    console.log(
      `  ${x.route}: got ${f(x.got, 1)} e/t | trip ${f(x.trip)} (tiles ${f(x.tiles)} tired ${f(x.tired)} blocked ${f(x.blocked)}) | load ${f(x.load)}% | ` +
        `time source ${f(x.atSource)} out ${f(x.out)} back ${f(x.back)} sink ${f(x.atSink)} % | ` +
        `crew ${f(x.crew, 2)}/${f(x.target, 2)} short ${f(x.short)}% | box full ${f(x.full)}%`
    );
}

module.exports = { CASES, runCase, print };

if (!isMainThread && workerData.task && workerData.task.haul) {
  const { name, botFile } = workerData.task;
  parentPort.postMessage(runCase(name, botFile));
} else if (require.main === module) {
  const args = process.argv.slice(2);
  const botFile = path.resolve(args[0] || path.resolve(__dirname, "../dist/ops-main.js"));
  const names = args.length > 1 ? args.slice(1) : Object.keys(CASES);
  runParallel(names.map(name => ({ haul: true, name, botFile })), __filename, {
    runSerial: t => runCase(t.name, botFile)
  }).then(all => all.forEach(print));
}

/**
 * scripts/repro-piles.js — minimal worlds, one per ground-pile mechanism.
 *
 * Each case stages one room just before the leak and reports the loss at the
 * place it targets, next to the ops that miss their plan. scripts/pile-map.js
 * is the full-length map these were cut from.
 *
 * Usage: node scripts/repro-piles.js [botFile=dist/ops-main.js] [case ...] [-v]
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { isMainThread, parentPort, workerData } = require("worker_threads");
const { FastSim } = require("../test/sim/fastSim");
const { runPileAudit, byLoss } = require("../test/sim/pileAudit");
const { runParallel } = require("../test/sim/runParallel");

const ROOM = "W0N0";
const terrain = fill =>
  Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : (fill && fill(x, y)) || ".")).join("")
  );
const ctrl = (x, y, level) => ({ type: "controller", x, y, owned: true, level, progress: 0 });
const src = (x, y) => ({ type: "source", x, y });
const box = (x, y, energy = 0) => ({ type: "container", x, y, energy });
const spawn = (x, y) => ({ type: "spawn", name: "Spawn1", x, y, energy: 300 });
/** n full extensions on a checkerboard around the spawn, clear of its 8 neighbours. */
function exts(n, sx, sy) {
  const out = [];
  for (let r = 2; out.length < n; r++)
    for (let dy = -r; dy <= r && out.length < n; dy++)
      for (let dx = -r; dx <= r && out.length < n; dx++)
        if (Math.max(Math.abs(dx), Math.abs(dy)) === r && (dx + dy) % 2 === 0 && dx !== 0 && dy !== 0)
          out.push({ type: "extension", x: sx + dx, y: sy + dy, energy: 50 });
  return out;
}

const realTerrain = name =>
  JSON.parse(fs.readFileSync(path.resolve(__dirname, `../test/fixtures/real-rooms/shard3-${name}.json`), "utf8")).terrain;
const at = (type, xys, extra) => xys.map(([x, y]) => ({ type, x, y, ...extra }));
const FULL = { energy: 50 };
const W1N6_EXTS = [[26,30], [26,32], [28,32], [30,32], [25,29], [25,31], [25,33], [29,33], [31,29], [30,30]];
const W1N6_ROADS = [[31,30], [31,31], [20,22], [27,29], [26,28], [25,27], [24,26], [23,25], [22,24], [21,23], [19,21], [18,20], [17,19], [16,18], [44,28], [43,29], [32,30]];
const W13N8_EXTS = [[36,18], [38,16], [38,20], [40,16], [40,18], [40,20], [35,17], [35,19], [37,15], [37,21], [39,15], [39,21], [41,15], [41,17], [41,19], [41,21], [36,20], [34,18], [34,20], [34,22], [36,14], [40,14], [40,22], [42,14], [42,16], [42,18], [42,20], [42,22], [33,15], [33,17]];
const W13N8_ROADS = [[41,27], [35,21], [41,10], [40,11], [39,12], [38,13], [38,14], [38,15], [40,26], [37,17], [36,16], [35,16], [34,16], [33,16], [32,16], [31,16], [39,25], [38,24], [38,23], [38,22], [38,21], [37,23], [36,22], [33,19], [32,18], [31,17], [30,16]];

const CASES = {
  "A-cold-drop": {
    about: "cold start: miners drop on bare ground, one pile per miner",
    place: "source", warmup: 0, ticks: 1500, terrain: terrain(),
    objects: [ctrl(25, 10, 1), src(15, 30), src(35, 30), spawn(25, 25)]
  },
  "B-far-haul": {
    about: "W1N6: long hauls planned with no slack, so a full container never drains",
    place: "source", warmup: 1000, ticks: 3000, terrain: realTerrain("W1N6"),
    objects: [ctrl(14, 9, 3), src(45, 27), box(44, 26, 2000), src(38, 38), box(39, 39, 2000), box(16, 12), spawn(28, 30),
      ...at("extension", W1N6_EXTS, FULL), ...at("road", W1N6_ROADS)]
  },
  "C-ctrl-source": {
    about: "source beside the controller: parked upgraders eat the spawn's supply",
    place: "source", warmup: 1000, ticks: 1500, terrain: terrain(),
    objects: [ctrl(8, 6, 4), src(8, 4), src(41, 41), spawn(19, 12), ...exts(8, 19, 12)]
  },
  "D-spawn-overflow": {
    about: "W13N8: extensions full, no storage: haulers drop beside the spawn",
    place: "spawn", warmup: 1000, ticks: 3000, terrain: realTerrain("W13N8"),
    objects: [ctrl(28, 16, 4), src(43, 8), box(42, 9), src(43, 29), box(42, 28), box(31, 15), spawn(38, 18),
      ...at("extension", W13N8_EXTS.slice(0, 20), FULL), ...at("road", W13N8_ROADS)]
  },
  "E-ctrl-drop": {
    about: "controller link but no container: direct haul drops beside the controller",
    place: "ctrl", warmup: 1000, ticks: 1500, terrain: terrain(),
    objects: [ctrl(25, 10, 5), src(15, 30), box(16, 29), src(35, 30), box(34, 29), spawn(25, 25), ...exts(30, 25, 25),
      { type: "storage", x: 23, y: 23 }, { type: "link", x: 22, y: 22 }, { type: "link", x: 23, y: 12 }]
  }
};

function runCase(name, botFile) {
  const c = CASES[name];
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(ROOM, c.terrain, c.objects);
  sim.run(c.warmup);
  sim.resetAudit(ROOM);
  const { places, tiles } = runPileAudit(sim, ROOM, c.ticks);
  const a = sim.getEnergyAudit(ROOM);
  const recon = sim.consoleLines.filter(l => l.startsWith("[RECON]")).pop() || "";
  const ops = [...recon.matchAll(/(\S+) ([\d.]+)\/([\d.]+) \(([\d.]+)x\)/g)].map(m => ({
    id: m[1].replace(/0{8,}/g, ""), got: +m[2], plan: +m[3], ratio: +m[4]
  }));
  const objs = Object.values(sim.roomObjects).map(o => ({ type: o.type, x: o.x, y: o.y, e: o.type === "energy" ? o.energy : (o.store && o.store.energy) || 0 }));
  return {
    name, places, tiles: byLoss(tiles).slice(0, 4), ops, objs, errors: sim.errors.length, residual: a.residual,
    per: Object.fromEntries(["harvested", "upgraded", "built", "spawnedTotal", "pileDecay"].map(k => [k, a[k] / a.ticks]))
  };
}

if (!isMainThread) {
  parentPort.postMessage(runCase(workerData.task.name, workerData.task.botFile));
} else if (require.main === module) {
  const args = process.argv.slice(2);
  const verbose = args.includes("-v");
  const pos = args.filter(a => a !== "-v");
  const botFile = path.resolve(pos[0] || path.resolve(__dirname, "../dist/ops-main.js"));
  const names = pos.length > 1 ? Object.keys(CASES).filter(n => pos.slice(1).some(p => n.startsWith(p))) : Object.keys(CASES);
  const f = v => v.toFixed(2);
  runParallel(names.map(name => ({ name, botFile })), __filename, { runSerial: t => runCase(t.name, botFile) }).then(all => {
    for (const r of all) {
      const c = CASES[r.name];
      const hit = r.places[c.place] || { loss: 0, held: 0, piles: 0 };
      console.log(`\n${r.name}: ${c.about}`);
      console.log(`  LOSS at ${c.place} ${f(hit.loss)} e/t (${Math.round(hit.held)}e in ${hit.piles.toFixed(1)} piles) | all piles ${f(r.per.pileDecay)}`);
      console.log(`  mined ${f(r.per.harvested)} upgraded ${f(r.per.upgraded)} built ${f(r.per.built)} spawned ${f(r.per.spawnedTotal)} | residual ${r.residual} errors ${r.errors}`);
      console.log("  worst tiles: " + r.tiles.map(([k, v]) => `${k} -${f(v.loss)} (${Math.round(v.held)}e)`).join(", "));
      console.log("  ops under plan: " + (r.ops.filter(o => o.ratio < 0.7).map(o => `${o.id} ${o.got}/${o.plan}`).join(", ") || "none"));
      if (verbose) for (const o of r.objs) if (!["extension", "road", "creep"].includes(o.type)) console.log(`    ${o.type} ${o.x},${o.y} ${o.e}`);
    }
  });
}

module.exports = { runCase };

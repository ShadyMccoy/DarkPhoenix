/**
 * scripts/repro-links.js — why a source link backs up. One RCL7 room with a far
 * source link (26 tiles from the controller link); each case adds one rival for
 * the controller link's room.
 *
 * Usage: node scripts/repro-links.js [botFile=dist/ops-main.js] [case ...]
 */
"use strict";
const path = require("path");
const { isMainThread, parentPort, workerData } = require("worker_threads");
const { FastSim } = require("../test/sim/fastSim");
const { runLinkAudit } = require("../test/sim/linkAudit");
const { runPileAudit } = require("../test/sim/pileAudit");
const { runParallel } = require("../test/sim/runParallel");

const ROOM = "W0N0";
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);
const SPAWN = { x: 25, y: 24 };
const FAR = [{ type: "source", x: 43, y: 36 }, { type: "link", x: 41, y: 36 }];
const NEAR = [{ type: "source", x: 9, y: 19 }, { type: "link", x: 11, y: 19 }];
const HAULED = [{ type: "source", x: 10, y: 12 }, { type: "container", x: 11, y: 12, energy: 0 }];
const HUB = [{ type: "link", x: SPAWN.x, y: SPAWN.y - 2 }];

function room(...parts) {
  const objs = [
    { type: "controller", x: 25, y: 8, owned: true, level: 7, progress: 0 },
    { type: "link", x: 25, y: 10 },
    { type: "container", x: 26, y: 10, energy: 0 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "storage", x: SPAWN.x, y: SPAWN.y + 2, energy: 5000 },
    ...[].concat(...parts)
  ];
  const taken = new Set(objs.map(o => `${o.x},${o.y}`));
  for (let r = 2, n = 0; n < 50; r++)
    for (let dy = -r; dy <= r && n < 50; dy++)
      for (let dx = -r; dx <= r && n < 50; dx++) {
        const x = SPAWN.x + dx;
        const y = SPAWN.y + dy;
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || (x + y) % 2 || y < 12 || taken.has(`${x},${y}`)) continue;
        objs.push({ type: "extension", x, y, level: 7, energy: 100 });
        n++;
      }
  return objs;
}

const CASES = {
  "far-only": room(FAR),
  "far+near-link": room(FAR, NEAR),
  "far+hauled": room(FAR, HAULED),
  "far+hub-link": room(FAR, HUB),
  all: room(FAR, NEAR, HAULED, HUB)
};

function runCase(name, botFile, warmup = 1500, ticks = 8000) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(ROOM, TERRAIN, CASES[name]);
  sim.run(warmup);
  sim.resetAudit(ROOM);
  let links;
  const { places } = runPileAudit({ tick: null, run: n => (links = runLinkAudit(sim, ROOM, n)), set onPileDecay(f) { sim.onPileDecay = f; }, get roomObjects() { return sim.roomObjects; } }, ROOM, ticks);
  const a = sim.getEnergyAudit(ROOM);
  return {
    name, links, errors: sim.errors.length,
    loss: (places.source || { loss: 0 }).loss, upgraded: a.upgraded / ticks, mined: a.harvested / ticks, pile: a.pileDecay / ticks
  };
}

function print(r) {
  const far = r.links.find(l => l.at === "41,36") || { full: 0, shots: 0, perShot: 0, sent: 0, cooling: 0 };
  console.log(
    `${r.name.padEnd(14)} far link: full ${far.full.toFixed(1)}% | ${far.shots} shots avg ${far.perShot.toFixed(0)} | ` +
      `sent ${far.sent.toFixed(2)} e/t || source piles ${r.loss.toFixed(2)} | mined ${r.mined.toFixed(1)} up ${r.upgraded.toFixed(1)} err ${r.errors}`
  );
}

module.exports = { CASES, runCase, print, room, TERRAIN, ROOM };

if (!isMainThread && workerData.task && workerData.task.links) {
  parentPort.postMessage(runCase(workerData.task.name, workerData.task.botFile));
} else if (require.main === module) {
  const args = process.argv.slice(2);
  const botFile = path.resolve(args[0] || path.resolve(__dirname, "../dist/ops-main.js"));
  const names = args.length > 1 ? args.slice(1) : Object.keys(CASES);
  runParallel(names.map(name => ({ links: true, name, botFile })), __filename, {
    runSerial: t => runCase(t.name, botFile)
  }).then(all => all.forEach(print));
}

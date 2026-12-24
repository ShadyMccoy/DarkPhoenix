/**
 * scripts/pile-map.js — where dropped energy sits and what it costs.
 *
 * Grows cold worlds and, per phase, prints the closed energy budget (e/t)
 * plus ground-pile loss split by place (source / spawn / ctrl / site / transit).
 * A pile loses ceil(energy/1000) per tick.
 *
 * Usage: node scripts/pile-map.js [botFile=dist/ops-main.js] [world ...]
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { isMainThread, parentPort, workerData } = require("worker_threads");
const { FastSim } = require("../test/sim/fastSim");
const { runPileAudit, byLoss } = require("../test/sim/pileAudit");
const { runParallel } = require("../test/sim/runParallel");

const SPAWNS = { W12N42: [26, 22], W13N8: [38, 18], W1N6: [28, 30], W21N9: [19, 12] };
const PHASES = [[0, 3000], [3000, 20000], [20000, 50000], [50000, 80000]];

function buildWorld(sim, name) {
  if (name === "open") {
    const terrain = Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
    );
    sim.addRoom("W0N0", terrain, [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 15, y: 30 },
      { type: "source", x: 35, y: 30 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ]);
    return "W0N0";
  }
  const file = path.resolve(__dirname, `../test/fixtures/real-rooms/shard3-${name}.json`);
  const fix = JSON.parse(fs.readFileSync(file, "utf8"));
  const pick = type => fix.objects.filter(o => o.type === type).map(o => ({ type, x: o.x, y: o.y }));
  sim.addRoom(name, fix.terrain, [
    { ...pick("controller")[0], owned: true, level: 1, progress: 0 },
    ...pick("source"),
    { type: "spawn", name: "Spawn1", x: SPAWNS[name][0], y: SPAWNS[name][1], energy: 300 }
  ]);
  return name;
}

function runWorld(name, botFile) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const room = buildWorld(sim, name);
  const rows = [];
  for (const [from, to] of PHASES) {
    sim.resetAudit(room);
    const { places, tiles } = runPileAudit(sim, room, to - from);
    const a = sim.getEnergyAudit(room);
    const per = v => v / a.ticks;
    rows.push({
      phase: `${from / 1000}-${to / 1000}k`,
      rcl: sim.roomSummary(room).rcl,
      budget: {
        potential: per(a.potential), unmined: per(a.unminedGap), upgrade: per(a.upgraded), spawn: per(a.spawnedTotal),
        build: per(a.built + a.repaired), pile: per(a.pileDecay), tomb: per(a.tombstoneDecay), death: per(a.otherDeathLoss)
      },
      places,
      top: byLoss(tiles).slice(0, 4)
    });
  }
  return { name, rows, errors: sim.errors.length };
}

if (!isMainThread) {
  parentPort.postMessage(runWorld(workerData.task.name, workerData.task.botFile));
} else {
  const botFile = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
  const names = process.argv.length > 3 ? process.argv.slice(3) : ["open", ...Object.keys(SPAWNS)];
  runParallel(names.map(name => ({ name, botFile })), __filename, { runSerial: t => runWorld(t.name, botFile) }).then(all => {
    const f = v => v.toFixed(2);
    for (const w of all) {
      console.log(`\n== ${w.name} (errors ${w.errors}) — e/t`);
      for (const r of w.rows) {
        console.log(`${r.phase.padEnd(7)} RCL${r.rcl} ` + Object.entries(r.budget).map(([k, v]) => `${k} ${f(v)}`).join(" | "));
        console.log("        piles: " + byLoss(r.places)
          .map(([k, v]) => `${k} -${f(v.loss)} (${Math.round(v.held)}e in ${v.piles.toFixed(1)})`).join(", "));
        console.log("        worst: " + r.top.map(([k, v]) => `${k} -${f(v.loss)} (${Math.round(v.held)}e)`).join(", "));
      }
    }
  });
}

/**
 * scripts/repro-spawn-jam.js — W12N42 cold start: energy backs up beside the
 * spawn between t6000 and t10000 while upgrading nearly stops.
 *
 * Seen with src/ops/traffic.ts (d129941); not at its parent 7239a3a.
 *
 * Usage: node scripts/repro-spawn-jam.js [botFile=dist/ops-main.js]
 */
"use strict";
const path = require("path");
const { FastSim } = require("../test/sim/fastSim");
const { runPileAudit } = require("../test/sim/pileAudit");
const fix = require("../test/fixtures/real-rooms/shard3-W12N42.json");

const ROOM = "W12N42";
const botFile = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const sim = new FastSim({ botFile, logConsole: false, audit: true });
const at = type => fix.objects.filter(o => o.type === type).map(o => ({ type, x: o.x, y: o.y }));
sim.addRoom(ROOM, fix.terrain, [
  { ...at("controller")[0], owned: true, level: 1, progress: 0 },
  ...at("source"),
  { type: "spawn", name: "Spawn1", x: 26, y: 22, energy: 300 }
]);
sim.run(6000);
sim.resetAudit(ROOM);
const { places } = runPileAudit(sim, ROOM, 4000);
const a = sim.getEnergyAudit(ROOM);
const spawn = places.spawn || { loss: 0, held: 0 };
console.log(
  `t6000-10000: spawn pile loss ${spawn.loss.toFixed(2)} e/t (${Math.round(spawn.held)}e held) | ` +
    `upgraded ${(a.upgraded / 4000).toFixed(2)} e/t | errors ${sim.errors.length} residual ${a.residual}`
);

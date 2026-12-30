#!/usr/bin/env node
"use strict";

// What one dose (30 units, one body part) of each economic boost is worth over a creep's life, and its lab time.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSync } = require("esbuild");
const C = require("@screeps/common/lib/constants");
Object.assign(global, C);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boost-worth-"));
const outfile = path.join(dir, "trade.js");
buildSync({
  entryPoints: [path.join(__dirname, "../src/ops/trade.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile
});
const { labTicks } = require(outfile);
fs.rmSync(dir, { recursive: true });

const LIFE = C.CREEP_LIFE_TIME;
const COST = C.BODYPART_COST;
const BATCH = 1000;
const LABS = [3, 6, 10];
const SOURCE_RATE = C.SOURCE_ENERGY_CAPACITY / C.ENERGY_REGEN_TIME;
const PLAIN_MINER = SOURCE_RATE / C.HARVEST_POWER;

const minerWork = times => Math.ceil(PLAIN_MINER / times);
const JOBS = [
  { job: "upgrader", part: "work", effect: "upgradeController", worth: x => (x - 1) * LIFE },
  { job: "wall repairer", part: "work", effect: "repair", worth: x => (x - 1) * LIFE },
  { job: "builder", part: "work", effect: "build", worth: x => (x - 1) * C.BUILD_POWER * LIFE },
  {
    job: "miner",
    part: "work",
    effect: "harvest",
    worth: x => ((PLAIN_MINER - minerWork(x)) * (COST.work + COST.move / 2)) / minerWork(x)
  },
  { job: "hauler", part: "carry", effect: "capacity", worth: x => (x - 1) * (COST.carry + COST.move) },
  { job: "any mover", part: "move", effect: "fatigue", worth: x => (x - 1) * COST.move }
];

console.log(
  `${"job".padEnd(14)}${"boost".padEnd(7)}does   energy   lab ticks, ${LABS.join(
    "/"
  )} labs   energy per lab tick, 3 labs`
);
for (const { job, part, effect, worth } of JOBS) {
  for (const [good, effects] of Object.entries(C.BOOSTS[part])) {
    if (!effects[effect]) continue;
    const ticks = LABS.map(n => (labTicks(good, BATCH, {}, n) * C.LAB_BOOST_MINERAL) / BATCH);
    const energy = worth(effects[effect]);
    console.log(
      job.padEnd(14) + good.padEnd(7) + `${effects[effect]}x`.padEnd(5),
      String(Math.round(energy)).padStart(7),
      ticks
        .map(t => t.toFixed(0))
        .join("/")
        .padStart(14),
      (energy / ticks[0]).toFixed(1).padStart(20)
    );
  }
}

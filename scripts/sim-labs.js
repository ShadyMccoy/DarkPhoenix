#!/usr/bin/env node
"use strict";

const os = require("os");
const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");
const C = require("@screeps/common/lib/constants");
Object.assign(global, { REACTIONS: C.REACTIONS, REACTION_TIME: C.REACTION_TIME });

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const BOOSTS = Object.keys(C.REACTION_TIME).filter(r => r.startsWith("X"));
const wanted = arg("target", "XGH2O,XLH2O");
const targets = wanted === "all" ? BOOSTS : wanted.split(",");
const counts = arg("labs", "3,4,5,6,7,8").split(",").map(Number);
const batch = Number(arg("batch", 1000));
const cycles = Number(arg("cycles", 3.3));
const carry = arg("carry") && Number(arg("carry"));
const WARMUP = 100;
const detail = process.argv.includes("--phases");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sim-labs-"));
const bundle = (entry, name) => {
  const outfile = path.join(dir, name);
  buildSync({
    entryPoints: [path.join(__dirname, "..", entry)],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile
  });
  return outfile;
};
const botFile = bundle("test/sim/labBot.ts", "bot.js");
const { labStamp, recipeChain, firingPeriod } = require(bundle("src/ops/labs.ts", "labs.js"));
const { labWorld, runLabs, ORIGIN } = require("../test/sim/labWorld");

console.log("target   labs   busy   limit  made/1k  ofMax  cycles  cpu/t  rejected errors");
for (const target of targets) {
  for (const count of counts) {
    const world = labWorld({ botFile, stamp: labStamp(count, ORIGIN), count, target, batch, carry });
    const chain = recipeChain(target);
    const ideal = chain.reduce((s, p) => s + C.REACTION_TIME[p], 0);
    const real = chain.reduce((s, p) => s + firingPeriod(count, C.REACTION_TIME[p]), 0);
    const best = (C.LAB_REACTION_AMOUNT * count) / real;
    const ticks = WARMUP + Math.ceil((cycles * batch) / best);
    const r = runLabs(world, ticks, { warmup: WARMUP });
    const pct = x => `${(100 * x).toFixed(2)}%`.padStart(7);
    console.log(
      target.padEnd(8),
      String(count).padStart(3),
      pct(r.busy),
      pct(ideal / real),
      (1000 * r.cycleRate).toFixed(1).padStart(7),
      pct(r.cycleRate / best),
      String(r.cycles).padStart(5),
      (world.sim.intentCpuTotal / ticks).toFixed(2).padStart(6),
      String(r.failures.length).padStart(5),
      String(world.sim.errors.length).padStart(5)
    );
    if (detail)
      for (const [p, v] of Object.entries(r.phases))
        console.log("   ", p.padEnd(6), String(v.ticks).padStart(6), pct(v.busy));
    if (r.failures.length) console.log("   ", [...new Set(r.failures)].slice(0, 4).join("; "));
    if (world.sim.errors.length) console.log(world.sim.errors[0].slice(0, 600));
  }
}
fs.rmSync(dir, { recursive: true });

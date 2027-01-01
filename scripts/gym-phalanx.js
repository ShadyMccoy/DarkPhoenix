#!/usr/bin/env node
/**
 * Phalanx Drilling & Marching Gym (docs/WAR_ECONOMY.md § 7).
 *
 *   npm run gym:phalanx
 *   node scripts/gym-phalanx.js [--case <id>]
 *   node scripts/watch.js gym phalanx --no-open -- --case 7-live-fire
 *
 * Exits 1 while any drill fails its hard pass invariants.
 */
"use strict";

const os = require("os");
const { execFile } = require("child_process");
const { printTable } = require("../test/sim/gymStrip");
const { PHALANX_DRILLS, cleanupCompiled, runPhalanxDrill } = require("../test/sim/phalanxGym");

const args = process.argv.slice(2);
const option = name => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const one = option("--one");
const only = option("--case");
const creepsOpt = option("--creeps");
if (creepsOpt) process.env.SWARM_N = creepsOpt;

const runApart = id =>
  new Promise((done, fail) =>
    execFile(process.execPath, [__filename, "--one", id], { env: process.env }, (err, out, errOut) =>
      err ? fail(new Error(errOut || err.message)) : done(JSON.parse(out.trim().split("\n").pop()))
    )
  );

async function runAll(cases) {
  const results = new Map();
  const queue = [...cases];
  const workers = Math.min(queue.length, Math.max(1, Math.min(6, os.cpus().length - 1)));
  const worker = async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      results.set(c.id, await runApart(c.id));
    }
  };
  await Promise.all(Array.from({ length: workers }, worker));
  return cases.map(c => results.get(c.id));
}

function print(results, seconds) {
  printTable(
    `gym:phalanx (${seconds.toFixed(1)}s)`,
    [
      { header: "drill", width: 18, value: r => r.id },
      { header: "ticks", width: 6, value: r => `${r.ticks}t` },
      { header: "creeps", width: 6, value: r => r.creeps },
      { header: "tears", width: 5, value: r => r.tears },
      { header: "bounce", width: 6, value: r => r.bounces },
      { header: "wallMs", width: 7, value: r => r.wallMs.toFixed(2) },
      { header: "iCpu", width: 6, value: r => r.iCpu.toFixed(1) },
      { header: "err", width: 3, value: r => r.errors },
      { header: "verdict", width: 7, value: r => (r.pass ? "pass" : "FAIL") },
      { header: "detail", width: 54, value: r => r.detail }
    ],
    results
  );
}

async function main() {
  try {
    if (one) {
      console.log(JSON.stringify(runPhalanxDrill(one)));
      return;
    }
    const word = only || args.find(a => !a.startsWith("--"));
    const cases = PHALANX_DRILLS.filter(d => !word || d.id.includes(word));
    if (cases.length === 0) {
      throw new Error(`No phalanx drill matches "${word}". Available: ${PHALANX_DRILLS.map(d => d.id).join(", ")}`);
    }
    const started = Date.now();
    const results = cases.length === 1 ? [runPhalanxDrill(cases[0].id)] : await runAll(cases);
    print(results, (Date.now() - started) / 1000);
    process.exitCode = results.every(r => r.pass) ? 0 : 1;
  } finally {
    cleanupCompiled();
  }
}

main().catch(err => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});

/**
 * Walled gym: does the bot pay for creeps at a source or controller another player walled in? (test/sim/walledGym.js)
 *
 *   npm run gym:walled
 *   node scripts/gym-walled.js [bot] [--case <id>] [--ticks <n>]
 *
 * Exits 1 while a case fails.
 */
"use strict";

const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { printTable } = require("../test/sim/gymStrip");
const { WALLED_CASES, runWalledCase } = require("../test/sim/walledGym");

const args = process.argv.slice(2);
const option = name => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const one = option("--one");
const only = option("--case");
const ticks = Number(option("--ticks") || 1500);
const bot = path.resolve(args[0] || path.resolve(__dirname, "../dist/ops-main.js"));

/** Each case is a world of its own, so each gets a process of its own. */
const runApart = id =>
  new Promise((done, fail) =>
    execFile("node", [__filename, bot, "--one", id, "--ticks", String(ticks)], (err, out, errOut) =>
      err ? fail(new Error(errOut || err.message)) : done(JSON.parse(out.trim().split("\n").pop()))
    )
  );

async function runAll(cases) {
  const results = new Map();
  // The longest first, so that none is left running alone at the end.
  const queue = [...cases].sort((a, b) => (b.fallsAt || 0) - (a.fallsAt || 0));
  const worker = async () => {
    for (let c = queue.shift(); c; c = queue.shift()) results.set(c.id, await runApart(c.id));
  };
  await Promise.all(Array.from({ length: Math.min(4, os.cpus().length) }, worker));
  return cases.map(c => results.get(c.id));
}

function print(results, seconds) {
  const rate = key => r => r[key].toFixed(1);
  printTable(
    `gym:walled (${ticks} ticks, ${seconds.toFixed(1)}s)`,
    [
      { header: "case", width: 12, value: r => r.id },
      { header: "start", width: 5, value: r => (r.start ? `${r.start}t` : "-") },
      { header: "hired", width: 5, value: r => r.hired },
      { header: "promised/t", width: 10, value: rate("promised") },
      { header: "dug/t", width: 6, value: rate("dug") },
      { header: "salvaged/t", width: 10, value: rate("salvaged") },
      { header: "bodies/t", width: 8, value: rate("spent") },
      { header: "net/t", width: 6, value: rate("net") },
      { header: "walls", width: 5, value: r => r.walls },
      { header: "claimers", width: 8, value: r => r.reservers },
      { header: "reserved", width: 8, value: r => r.reservedFor },
      { header: "err", width: 3, value: r => r.errors },
      { header: "", width: 4, value: r => (r.pass ? "pass" : "FAIL") }
    ],
    results
  );
  for (const r of results) console.log(`${r.id}: ${r.asks}`);
  console.log("start: tick the source was first harvested, when the steady-state rate window begins");
  console.log("promised: what the plan says the source gives; salvaged: energy from dismantling");
  console.log("claimers: creeps hired to reserve the room; reserved: ticks its reservation still has at the end");
  console.log("bodies: energy in the creeps hired for the source");
}

async function main() {
  if (one) {
    const spec = WALLED_CASES.find(c => c.id === one);
    console.log(JSON.stringify(runWalledCase(spec, bot, ticks)));
    return;
  }
  const cases = WALLED_CASES.filter(c => !only || c.id === only);
  if (!cases.length) throw new Error(`No case "${only}". Available: ${WALLED_CASES.map(c => c.id).join(", ")}`);
  require("./stale-bundle")(bot);
  const started = Date.now();
  const results = await runAll(cases);
  print(results, (Date.now() - started) / 1000);
  process.exitCode = results.every(r => r.pass) ? 0 : 1;
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});

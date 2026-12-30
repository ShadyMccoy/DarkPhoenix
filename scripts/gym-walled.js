/**
 * Walled gym: does the bot pay for creeps at a source another player walled in? (test/sim/walledGym.js)
 *
 *   npm run gym:walled
 *   node scripts/gym-walled.js [bot] [--case <id>] [--ticks <n>]
 *
 * Exits 1 while a case fails.
 */
"use strict";

const path = require("path");
const { printTable } = require("../test/sim/gymStrip");
const { WALLED_CASES, runWalledCase } = require("../test/sim/walledGym");

const args = process.argv.slice(2);
const option = name => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const only = option("--case");
const ticks = Number(option("--ticks") || 1500);
const bot = path.resolve(args[0] || path.resolve(__dirname, "../dist/ops-main.js"));
const cases = WALLED_CASES.filter(c => !only || c.id === only);
if (!cases.length) {
  console.error(`No case "${only}". Available: ${WALLED_CASES.map(c => c.id).join(", ")}`);
  process.exit(1);
}

require("./stale-bundle")(bot);
const t0 = Date.now();
const results = cases.map(c => runWalledCase(c, bot, ticks));
const rate = key => r => r[key].toFixed(1);

printTable(
  `gym:walled (${ticks} ticks, ${((Date.now() - t0) / 1000).toFixed(1)}s)`,
  [
    { header: "case", width: 12, value: r => r.id },
    { header: "hired", width: 5, value: r => r.hired },
    { header: "promised/t", width: 10, value: rate("promised") },
    { header: "dug/t", width: 6, value: rate("dug") },
    { header: "bodies/t", width: 8, value: rate("spent") },
    { header: "net/t", width: 6, value: rate("net") },
    { header: "walls", width: 5, value: r => r.walls },
    { header: "err", width: 3, value: r => r.errors },
    { header: "", width: 4, value: r => (r.pass ? "pass" : "FAIL") }
  ],
  results
);
for (const r of results) console.log(`${r.id}: ${r.asks}`);
console.log("promised: what the plan says the source gives; bodies: energy in the creeps hired for it");
process.exitCode = results.every(r => r.pass) ? 0 : 1;

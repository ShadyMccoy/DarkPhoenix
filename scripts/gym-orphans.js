/**
 * Orphan gym: when the plan changes, does every living creep still have work?
 *
 *   npm run gym:orphans
 *   node scripts/gym-orphans.js [bot] [--case <id>] [--ticks <n>] [--who]
 *
 * Exits 1 while any creep is stranded. The root cause and the live sighting are in docs/HANDOVER_ORPHANS.md.
 */
"use strict";

const path = require("path");
const { printTable } = require("../test/sim/gymStrip");
const { ORPHAN_CASES, PATIENCE, runOrphanCase } = require("../test/sim/orphanGym");

const args = process.argv.slice(2);
const option = name => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const only = option("--case");
const ticks = Number(option("--ticks") || 300);
const who = args.includes("--who");
const bot = path.resolve(args.find(a => !a.startsWith("--")) || path.resolve(__dirname, "../dist/ops-main.js"));
const cases = ORPHAN_CASES.filter(c => !only || c.id === only);
if (!cases.length) {
  console.error(`No case "${only}". Available: ${ORPHAN_CASES.map(c => c.id).join(", ")}`);
  process.exit(1);
}

require("./stale-bundle")(bot);
const t0 = Date.now();
const results = cases.map(c => runOrphanCase(c, bot, ticks));
const rows = results.reduce(
  (all, r) => [...all, { name: r.id, pass: r.pass, ...r.changed }, { name: "  no change", ...r.twin }],
  []
);

printTable(
  `gym:orphans (${ticks} ticks after the change, ${((Date.now() - t0) / 1000).toFixed(1)}s)`,
  [
    { header: "case", width: 12, value: r => r.name },
    { header: "creeps", width: 6, value: r => r.creeps },
    { header: "hired", width: 5, value: r => r.hired },
    { header: "crew+", width: 5, value: r => r.crewHired },
    { header: "took", width: 4, value: r => (r.took ? "yes" : "") },
    { header: "site+", width: 5, value: r => (r.gained === undefined ? "" : r.gained) },
    { header: "stranded", width: 8, value: r => r.stranded },
    { header: "longest", width: 7, value: r => `${r.longest}t` },
    { header: "no work", width: 7, value: r => `${(100 * r.share).toFixed(1)}%` },
    { header: "held", width: 5, value: r => r.heldPerTick.toFixed(0) },
    { header: "err", width: 3, value: r => r.errors },
    { header: "", width: 4, value: r => (r.pass === undefined ? "" : r.pass ? "pass" : "FAIL") }
  ],
  rows
);
for (const r of results) console.log(`${r.id}: ${r.asks}`);
console.log("crew+: hired for the job that changed; site+: energy built into the colony's spawn");
console.log("took: the idle builder from the next room took the job");
console.log(
  `stranded: creeps left without work for more than ${PATIENCE} ticks in a row; held: energy they sit on, per tick`
);

if (who) {
  for (const r of results) {
    for (const [name, x] of Object.entries(r.changed.tally)) {
      if (x.abandoned) console.log(`${r.id} ${name}: ${x.abandoned} ticks without work, longest ${x.longest}`);
    }
  }
}
process.exitCode = results.every(r => r.pass) ? 0 : 1;

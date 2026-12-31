/**
 * What a grown room earns from the source keeper room beside it.
 *
 *   npm run gym:keeper                                 build, run every case
 *   node scripts/gym-keeper.js [bot] [filter] [ticks]  e.g. dist/ops-main.js "RCL7 near" 2500
 *   node scripts/gym-keeper.js [bot] [filter] [ticks] --boost [--market]
 *   DRAWS=3 BODIES=1 npm run gym:keeper
 *
 * `gain` is the line to raise: net value per tick less that of the same home with no keeper room.
 */
"use strict";

const { execFile } = require("child_process");
const os = require("os");
const path = require("path");
const { CASES, controlOf, labelOf, runKeeperCase } = require("../test/sim/keeperGym");
const { printTable } = require("../test/sim/gymStrip");

const WARM = 1000;
const DEFAULT_TICKS = 2500;

if (process.argv[2] === "--one") {
  const { bot, c, ticks, draw, boost, market } = JSON.parse(process.argv[3]);
  process.stdout.write(JSON.stringify(runKeeperCase({ botFile: bot }, c, { warm: WARM, ticks, draw, boost, market })));
} else {
  main().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}

function runOne(job) {
  return new Promise((resolve, reject) => {
    const args = [__filename, "--one", JSON.stringify(job)];
    execFile(process.execPath, args, { maxBuffer: 1 << 26 }, (err, out) => (err ? reject(err) : resolve(JSON.parse(out))));
  });
}

/** Every world in a process of its own, a few at a time. */
async function runAll(jobs) {
  const results = [];
  const queue = jobs.map((job, i) => ({ job, i }));
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) results[next.i] = await runOne(next.job);
  };
  await Promise.all(Array.from({ length: Math.max(1, os.cpus().length - 1) }, work));
  return results;
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const boost = rawArgs.includes("--boost");
  const market = rawArgs.includes("--market");
  const args = rawArgs.filter(a => !a.startsWith("--"));
  const bot = path.resolve(args[0] || path.resolve(__dirname, "../dist/ops-main.js"));
  const filter = args[1] || "";
  const ticks = Number(args[2] || DEFAULT_TICKS);
  const draws = Number(process.env.DRAWS || 1);

  const cases = CASES.filter(c => labelOf(c).includes(filter));
  if (cases.length === 0) throw new Error(`No case matches "${filter}": ${CASES.map(labelOf).join(" | ")}`);
  const controls = [...new Map(cases.map(controlOf).map(c => [labelOf(c), c])).values()];
  const jobs = [...controls, ...cases].flatMap(c =>
    Array.from({ length: draws }, (_, draw) => ({ bot, c, ticks, draw, boost, market }))
  );

  const t0 = Date.now();
  const results = await runAll(jobs);
  const drawsOf = c => results.filter(r => r.label === labelOf(c));
  const row = c => {
    const rs = drawsOf(c);
    const base = drawsOf(controlOf(c));
    const gains = rs.map((r, i) => r.net - base[i].net);
    const mean = key => rs.reduce((sum, r) => sum + r[key], 0) / rs.length;
    const boosted = {};
    for (const r of rs) {
      for (const [k, v] of Object.entries(r.boostedParts || {})) {
        boosted[k] = (boosted[k] || 0) + v;
      }
    }
    const boosts =
      Object.entries(boosted)
        .sort()
        .map(([k, v]) => `${k}:${Math.round(v / rs.length)}`)
        .join(" ") || "-";
    return { label: labelOf(c), mean, gains, boosts, bodies: rs[0].bodies };
  };

  const f = (n, digits = 1) => n.toFixed(digits);
  const signed = n => (n >= 0 ? "+" : "") + f(n);
  const gainOf = r => {
    if (!r.gains) return "-";
    const mean = signed(r.gains.reduce((a, b) => a + b, 0) / r.gains.length);
    return draws > 1 ? `${mean} (${signed(Math.min(...r.gains))}..${signed(Math.max(...r.gains))})` : mean;
  };
  const columns = [
    { header: "case", width: 24, value: r => r.label },
    { header: "net/t", width: 7, value: r => f(r.mean("net")) },
    { header: "gain/t", width: draws > 1 ? 22 : 7, value: gainOf },
    { header: "SK e/t mined/promised/max", width: 26, value: r => ["energyMined", "energyPromised", "energyPossible"].map(k => f(r.mean(k))).join(" / ") },
    { header: "X/t dug/promised/landed", width: 24, value: r => ["mineralDug", "mineralPromised", "mineralLanded"].map(k => f(r.mean(k), 2)).join(" / ") },
    { header: "kills", width: 6, value: r => f(r.mean("kills"), 0) },
    { header: "keepers", width: 8, value: r => `${f(r.mean("keepersOut"))}/${f(r.mean("lairs"), 0)}` },
    { header: "lost e/t", width: 9, value: r => f(r.mean("lostEt")) },
    { header: "rot", width: 6, value: r => f(r.mean("rot")) },
    { header: "cpu/t", width: 6, value: r => f(r.mean("intentCpuPerTick")) },
    { header: "spawn", width: 6, value: r => `${f(100 * r.mean("spawnBusy"), 0)}%` },
    ...(boost ? [{ header: "boosts", width: 20, value: r => r.boosts }] : [])
  ];
  const seconds = Math.round((Date.now() - t0) / 1000);
  const rows = [...controls.map(c => ({ ...row(c), gains: null })), ...cases.map(row)];
  const mode = boost ? (market ? " [boost+market]" : " [boost]") : "";
  printTable(`keeper gym${mode}, ticks ${WARM}-${WARM + ticks}, ${draws} draw(s), ${seconds}s`, columns, rows, { showBodies: Boolean(process.env.BODIES) });
  for (const r of results.filter(r => r.errorCount)) console.log(`${r.label} draw ${r.draw}: ${r.errorCount} failed ticks, ${r.firstError}`);
}

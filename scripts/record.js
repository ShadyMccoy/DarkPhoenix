/**
 * Race a bot on fixed local worlds and keep what every op promised and gave.
 *
 *   npm run record                          build, run, write records/<commit>.json
 *   node scripts/record.js bot.js name      record some other bundle
 *   node scripts/record.js --diff a b       compare two records
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { FastSim } = require("../test/sim/fastSim");
const { bankEnergyOf, bankCredit, profitScore } = require("../test/sim/profit");

const TICKS = 3000;
const OUT = path.resolve(__dirname, "../records");

const open = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);
const room = (level, sources) => [
  { type: "controller", x: 25, y: 8, owned: true, level, progress: 0 },
  { type: "spawn", name: "Spawn1", x: 25, y: 24, energy: 300 },
  ...sources.map(([x, y]) => ({ type: "source", x, y }))
];
const WORLDS = {
  "rcl1-near": room(1, [[20, 27], [30, 27]]),
  "rcl3-far": room(3, [[9, 25], [43, 10]])
};

function run(botFile, objects) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom("W0N0", open, JSON.parse(JSON.stringify(objects)));
  const bankStart = bankEnergyOf(sim.roomObjects, "W0N0");
  const windows = [];
  let start;
  for (let tick = 0; tick < TICKS; tick++) {
    sim.tick();
    const ledgers = sim.globals?.opsLedger ?? sim.memoryData?.opsLedger;
    const now = ledgers?.W0N0?.start;
    if (start !== undefined && now !== start) {
      const plans = sim.globals?.opsPlans ?? sim.memoryData?.opsPlans;
      const variances = sim.globals?.opsVariance ?? sim.memoryData?.opsVariance;
      windows.push({
        end: now,
        chains: plans.W0N0.chains,
        ops: variances.W0N0
      });
    }
    start = now;
  }
  const bankEnd = bankEnergyOf(sim.roomObjects, "W0N0");
  const summary = sim.roomSummary("W0N0");
  return {
    controlPoints: summary.totalCp,
    energy: energyOf(sim.audit.W0N0, bankStart, bankEnd, summary.rcl),
    errors: sim.errors.slice(0, 5),
    windows
  };
}

/** Where the mined energy went. Upgrading and building count alike as productive
 * (owner 2026-12-24); profit also includes bounded bank changes; decay, link tax and what dies with a creep are waste. */
function energyOf(a, bankStart = 0, bankEnd = 0, rcl = 1) {
  const bCred = Math.round(bankCredit(bankStart, bankEnd, rcl));
  return {
    harvested: a.harvested,
    productive: a.upgraded + a.built,
    profit: Math.round(profitScore({ cp: a.upgraded, built: a.built, bankStart, bankEnd, rcl })),
    bankStart,
    bankEnd,
    bankCredit: bCred,
    upgraded: a.upgraded,
    built: a.built,
    repaired: a.repaired,
    spawned: a.spawnedTotal,
    wasted: a.pileDecay + a.tombstoneDecay + a.linkTax + a.otherDeathLoss
  };
}

/** Mean promised and given rate per kind and good, over all windows. */
function totals(world) {
  const sums = {};
  for (const w of world.windows) {
    for (const op of w.ops) {
      for (const line of [op, ...op.also]) {
        const t = (sums[`${op.kind} ${line.good}`] ??= { planned: 0, actual: 0 });
        t.planned += line.planned / world.windows.length;
        t.actual += line.actual / world.windows.length;
      }
    }
  }
  return sums;
}

function diff(a, b) {
  const [was, now] = [a, b].map(f => JSON.parse(fs.readFileSync(f, "utf8")));
  console.log(`${was.version} -> ${now.version}`);
  for (const name of Object.keys(now.worlds)) {
    if (!was.worlds[name]) continue;
    console.log(`\n${name}: control points ${was.worlds[name].controlPoints} -> ${now.worlds[name].controlPoints}`);
    const [e0, e1] = [was.worlds[name].energy, now.worlds[name].energy];
    if (e0 && e1) {
      for (const k of ["profit", "productive", "wasted", "harvested"]) {
        const v0 = e0[k] ?? (k === "profit" ? e0.productive : 0);
        const v1 = e1[k] ?? (k === "profit" ? e1.productive : 0);
        console.log(`  energy ${k.padEnd(13)} ${String(v0).padStart(6)} -> ${v1}`);
      }
    }
    const [x, y] = [totals(was.worlds[name]), totals(now.worlds[name])];
    for (const k of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()) {
      const show = t => (t ? `${t.actual.toFixed(2)}/${t.planned.toFixed(2)}` : "-");
      console.log(`  ${k.padEnd(20)} ${show(x[k]).padStart(13)} -> ${show(y[k])}`);
    }
  }
}

const { isMainThread, parentPort, workerData, Worker } = require("worker_threads");

if (!isMainThread) {
  const { name, botFile, objects } = workerData;
  parentPort.postMessage({ name, result: run(botFile, objects) });
} else {
  const args = process.argv.slice(2);
  if (args[0] === "--diff") {
    diff(args[1], args[2]);
  } else {
    const botFile = path.resolve(args[0] || path.resolve(__dirname, "../dist/ops-main.js"));
    require("./stale-bundle")(botFile);
    const git = cmd => execSync(`git ${cmd}`).toString().trim();
    const version = args[1] || git("rev-parse --short HEAD") + (git("status --porcelain -- src") ? "-dirty" : "");
    const entries = Object.entries(WORLDS);
    Promise.all(
      entries.map(
        ([name, objects]) =>
          new Promise((resolve, reject) => {
            const w = new Worker(__filename, { workerData: { name, botFile, objects } });
            w.on("message", resolve);
            w.on("error", reject);
            w.on("exit", code => {
              if (code !== 0) reject(new Error(`record worker for ${name} exited with code ${code}`));
            });
          })
      )
    )
      .then(results => {
        const worlds = {};
        for (const { name, result } of results) {
          worlds[name] = result;
          const e = result.energy;
          console.log(
            `${name}: control points ${result.controlPoints}, profit ${e.profit} (productive ${e.productive}: ` +
              `upgraded ${e.upgraded}, built ${e.built}, bank ${e.bankCredit >= 0 ? "+" : ""}${e.bankCredit}), wasted ${e.wasted}, ${result.windows.length} windows`
          );
        }
        fs.mkdirSync(OUT, { recursive: true });
        const file = path.join(OUT, `${version}.json`);
        fs.writeFileSync(file, JSON.stringify({ version, ticks: TICKS, worlds }, null, 1));
        console.log(`wrote ${path.relative(process.cwd(), file)}`);
      })
      .catch(err => {
        console.error(err);
        process.exit(1);
      });
  }
}

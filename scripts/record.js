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
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom("W0N0", open, JSON.parse(JSON.stringify(objects)));
  const windows = [];
  let start;
  for (let tick = 0; tick < TICKS; tick++) {
    sim.tick();
    const now = sim.memoryData.opsLedger?.W0N0?.start;
    if (start !== undefined && now !== start) {
      windows.push({
        end: now,
        chains: sim.memoryData.opsPlans.W0N0.chains,
        ops: sim.memoryData.opsVariance.W0N0
      });
    }
    start = now;
  }
  return { controlPoints: sim.roomSummary("W0N0").totalCp, errors: sim.errors.slice(0, 5), windows };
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
    const [x, y] = [totals(was.worlds[name]), totals(now.worlds[name])];
    for (const k of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()) {
      const show = t => (t ? `${t.actual.toFixed(2)}/${t.planned.toFixed(2)}` : "-");
      console.log(`  ${k.padEnd(20)} ${show(x[k]).padStart(13)} -> ${show(y[k])}`);
    }
  }
}

const args = process.argv.slice(2);
if (args[0] === "--diff") {
  diff(args[1], args[2]);
} else {
  const botFile = path.resolve(args[0] || path.resolve(__dirname, "../dist/ops-main.js"));
  const git = cmd => execSync(`git ${cmd}`).toString().trim();
  const version = args[1] || git("rev-parse --short HEAD") + (git("status --porcelain -- src") ? "-dirty" : "");
  const worlds = {};
  for (const [name, objects] of Object.entries(WORLDS)) {
    worlds[name] = run(botFile, objects);
    console.log(`${name}: control points ${worlds[name].controlPoints}, ${worlds[name].windows.length} windows`);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `${version}.json`);
  fs.writeFileSync(file, JSON.stringify({ version, ticks: TICKS, worlds }, null, 1));
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
}

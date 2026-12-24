/**
 * Run a bot on the 3x3 open world (four sources a room, one spawn in the
 * centre) and report control points and where the energy went.
 *
 *   npm run audit:3x3                        build, run 20000 ticks
 *   node scripts/audit-3x3.js [bot] [ticks]  writes records/3x3-<version>.md
 *                                            and .jsonl, the run log
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const C = require("@screeps/common/lib/constants");
const { FastSim } = require("../test/sim/fastSim");
const { openRunLog } = require("../test/sim/runLog");

const BOT = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 20000);
const WINDOW = 1000;
const HOME = "W1N1";
const OUT = path.resolve(__dirname, "../records");

const terrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);
const sources = [[10, 10], [40, 10], [10, 40], [40, 40]];

const sim = new FastSim({ botFile: BOT, logConsole: false, audit: true });
const rooms = [];
for (let rx = 0; rx < 3; rx++) {
  for (let ry = 0; ry < 3; ry++) {
    const name = `W${rx}N${ry}`;
    const home = name === HOME;
    const objects = [
      { type: "controller", x: 25, y: 10, owned: home, level: home ? 1 : 0, progress: 0 },
      ...sources.map(([x, y]) => ({ type: "source", x, y }))
    ];
    if (home) objects.push({ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 });
    sim.addRoom(name, terrain, objects);
    rooms.push(name);
  }
}

const log = openRunLog(sim, HOME);
const windows = [];
let cp = sim.roomSummary(HOME).totalCp;
for (let done = 0; done < TICKS; ) {
  const ticks = Math.min(WINDOW, TICKS - done);
  sim.resetAudit();
  for (let i = 0; i < ticks; i++) {
    sim.tick();
    log.observe();
  }
  done += ticks;

  const energy = {};
  for (const room of rooms) {
    for (const [key, value] of Object.entries(sim.getEnergyAudit(room))) {
      if (typeof value === "number") energy[key] = (energy[key] || 0) + value;
    }
  }
  const all = Object.values(sim.roomObjects).filter(Boolean);
  const summary = sim.roomSummary(HOME);
  const w = {
    tick: done,
    ticks,
    rcl: summary.rcl,
    totalCp: summary.totalCp,
    cpPerTick: (summary.totalCp - cp) / ticks,
    creeps: all.filter(o => o.type === "creep").length,
    built: all.filter(o => o.name !== "Spawn1").reduce((sum, o) => sum + (C.CONSTRUCTION_COST[o.type] || 0), 0),
    extensions: all.filter(o => o.room === HOME && o.type === "extension").length,
    energy
  };
  cp = summary.totalCp;
  windows.push(w);
  console.log(`t=${w.tick} RCL${w.rcl} CP=${w.totalCp} CP/t=${w.cpPerTick.toFixed(2)} creeps=${w.creeps} buildings=${w.built}`);
}

const git = cmd => execSync(`git ${cmd}`).toString().trim();
const version = git("rev-parse --short HEAD") + (git("status --porcelain -- src") ? "-dirty" : "");
const total = key => windows.reduce((sum, w) => sum + (w.energy[key] || 0), 0);
const rate = key => total(key) / TICKS;
const income = rate("harvested") + rate("spawnRegen");
const uses = [
  ["Upgrading (CP)", rate("upgraded")],
  ["Rotted in ground piles", rate("pileDecay")],
  ["Spawning creeps", rate("spawnedTotal")],
  ["Building", rate("built")],
  ["Repair", rate("repaired")],
  ["Link tax", rate("linkTax")],
  ["Lost on death", rate("tombstoneDecay") + rate("otherDeathLoss")],
  ["Left in stores", rate("bufDelta")]
];
const last = windows[windows.length - 1];
const assets = windows.map((w, i) => {
  const total = w.totalCp + w.built;
  const before = i > 0 ? windows[i - 1].totalCp + windows[i - 1].built : 0;
  return `| ${w.tick} | ${w.totalCp} | ${w.built} | ${total} | ${((total - before) / w.ticks).toFixed(1)} |`;
});
const report = [
  `# 3x3 world, ${TICKS} ticks (${version})`,
  "",
  `- Control points: **${last.totalCp}** (RCL${last.rcl})`,
  `- CP per tick: **${(last.totalCp / TICKS).toFixed(1)}** average, ${last.cpPerTick.toFixed(1)} in the last window`,
  `- Buildings: **${last.built}** (energy cost of what stands, not counting the first spawn)`,
  `- CP + Buildings: **${last.totalCp + last.built}**, ${((last.totalCp + last.built) / TICKS).toFixed(1)} per tick`,
  `- Script errors: ${sim.errors.length}`,
  `- Energy residual: ${total("residual")}`,
  "",
  "| Tick | CP | Buildings | CP + B | (CP + B)/tick |",
  "|---|---|---|---|---|",
  ...assets,
  "",
  "| Use | e/tick | Share of income |",
  "|---|---|---|",
  ...uses.map(([label, v]) => `| ${label} | ${v.toFixed(2)} | ${((100 * v) / income).toFixed(0)}% |`),
  "",
  "| Tick | RCL | CP/tick | Creeps | Extensions | Harvest | Spawn | Build | Rot |",
  "|---|---|---|---|---|---|---|---|---|",
  ...windows.map(w => {
    const per = key => ((w.energy[key] || 0) / w.ticks).toFixed(1);
    return `| ${w.tick} | ${w.rcl} | ${w.cpPerTick.toFixed(1)} | ${w.creeps} | ${w.extensions} | ${per("harvested")} | ${per("spawnedTotal")} | ${per("built")} | ${per("pileDecay")} |`;
  }),
  ""
].join("\n");

fs.mkdirSync(OUT, { recursive: true });
const file = path.join(OUT, `3x3-${version}.md`);
fs.writeFileSync(file, report);
const rows = [{ type: "run", version, ticks: TICKS, home: HOME }, ...log.close()];
fs.writeFileSync(path.join(OUT, `3x3-${version}.jsonl`), rows.map(r => JSON.stringify(r)).join("\n") + "\n");
console.log(`wrote ${path.relative(process.cwd(), file)}`);

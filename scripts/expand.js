/**
 * How fast one spawn spreads over an A x B world, and what the whole colony makes of it.
 *
 *   node scripts/expand.js [bot.js] <cols>x<rows>[~draw] <ticks> [gcl] [trace-every]
 *
 * SNAP=<dir> saves the world every 2000 ticks, for FastSim.loadSnapshot.
 * gcl is how many rooms the account may own (default: all of them). Prints a line per 1000 ticks
 * and ends with one JSON line. CP + B is control points plus construction, over every room.
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");
const { addGrid } = require("../test/sim/gridWorld");

const args = process.argv.slice(2);
const bot = path.resolve(/\.js$/.test(args[0]) ? args.shift() : path.join(__dirname, "../dist/ops-main.js"));
require("./stale-bundle")(bot);
const [, cols, rows, draw = "0"] = /^(\d+)x(\d+)(?:~(\d))?$/.exec(args[0]).map(String).map(s => (s === "undefined" ? undefined : s));
const TICKS = Number(args[1]);
const GCL = Number(args[2] || cols * rows);
const TRACE = Number(args[3] || 0);
const WINDOW = 1000;

const sim = new FastSim({ botFile: bot, logConsole: false, audit: true });
const { rooms, home } = addGrid(sim, +cols, +rows, { gcl: GCL, draw: +draw, claim: true });
const milestones = Object.fromEntries(rooms.map(r => [r, {}]));
const mark = (room, what) => (milestones[room][what] ??= sim.gameTime);
const total = key => rooms.reduce((n, r) => n + (sim.audit[r]?.[key] || 0), 0);

const started = Date.now();
const windows = [];
let before = { upgraded: 0, built: 0, harvested: 0, bot: 0 };
for (let t = 1; t <= TICKS; t++) {
  sim.tick();
  if (t % 10 === 0) {
    for (const o of Object.values(sim.roomObjects)) {
      if (o.type === "controller" && o.user) {
        mark(o.room, "claimed");
        if (o.level > 1) mark(o.room, `rcl${o.level}`);
      } else if (o.type === "spawn") mark(o.room, "spawn");
    }
  }
  if (TRACE && t % TRACE === 0) {
    const jobs = {};
    for (const o of Object.values(sim.roomObjects)) {
      if (o.type !== "creep") continue;
      const m = sim.memoryData.creeps?.[o.name] || {};
      const key = `${m.opRoom}/${(m.job || "?").replace(/0{8,}/g, "")}`;
      jobs[key] = (jobs[key] || 0) + 1;
    }
    console.log(`-- t${t}`, JSON.stringify(jobs));
    for (const p of Object.values(sim.globals?.opsPlans ?? sim.memoryData?.opsPlans ?? {})) console.log(`   ${p.room}: ${p.chains.join(" ; ")}`);
    for (const [r, s] of Object.entries(sim.memoryData.opsSpawn || {})) console.log(`   ${r} spawn: ${s.rule} ${s.order} ready=${s.ready} ${s.energy}/${s.capacity}`);
  }
  if (t % WINDOW === 0) {
    const now = { upgraded: total("upgraded"), built: total("built"), harvested: total("harvested"), bot: sim.wallMsTotal };
    const per = k => +((now[k] - before[k]) / WINDOW).toFixed(1);
    const count = what => rooms.filter(r => milestones[r][what]).length;
    const w = { t, claimed: count("claimed"), spawns: count("spawn"), cpEt: per("upgraded"), buildEt: per("built"), minedEt: per("harvested"), botMs: per("bot"), sum: now.upgraded + now.built };
    windows.push(w);
    before = now;
    if (process.env.SNAP && t % 2000 === 0) sim.saveSnapshot(path.join(process.env.SNAP, `${args[0]}-g${GCL}-${t}.json`));
    console.log(`t=${t} rooms ${w.claimed} spawns ${w.spawns} | mined ${w.minedEt} cp ${w.cpEt} build ${w.buildEt} e/t | CP+B ${w.sum} | bot ${w.botMs} ms/t`);
  }
}
const loopErrors = sim.consoleLines.filter(l => l.includes("LOOP ERROR"));
if (loopErrors.length) console.log(loopErrors[0]);
console.log(JSON.stringify({ world: args[0], ticks: TICKS, gcl: GCL, home, secs: Math.round((Date.now() - started) / 1000), sum: total("upgraded") + total("built"), cp: total("upgraded"), built: total("built"), mined: total("harvested"), rot: total("pileDecay"), spawned: total("spawnedTotal"), errors: sim.errors.length + loopErrors.length, milestones, windows }));

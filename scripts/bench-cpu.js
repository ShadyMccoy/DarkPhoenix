#!/usr/bin/env node
/**
 * What the bot costs in ms a tick on a copy of the live world, from a restart on (scripts/live-copy.js makes the copy).
 *
 *   npm run build:ops:fast
 *   node scripts/bench-cpu.js [dist/ops-main.js] [--ticks 100] [--snap test/fixtures/snapshots/live-shard0.json]
 *     --shut 40:W1S1,60:W1S1:0   the bot learns at tick 40 that a room is closed, and at tick 60 that it is open
 *     --profile 50               the functions that cost most from that tick on
 *
 * Intents are not in the ms: the server takes 0.2 for each. Two builds that decide alike print the same `plans` and
 * `creeps`. Compare on the same machine with nothing else running.
 */
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const inspector = require("inspector");
const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const bundle = args[0] && !args[0].startsWith("--") ? args[0] : path.resolve(__dirname, "../dist/ops-main.js");
const ticks = Number(option("--ticks", 100));
const snap = option("--snap", path.resolve(__dirname, "../test/fixtures/snapshots/live-shard0.json"));
const profileFrom = Number(option("--profile", Infinity));
const shuts = option("--shut", "")
  .split(",")
  .filter(Boolean)
  .map(s => s.split(":"));
const SHOWN = 40;

const timed = `
;{const run=module.exports.loop;module.exports={loop:()=>{const from=__now();try{run();}finally{__spent.ms=__now()-from;}}};}`;
const sim = FastSim.loadSnapshot(snap, {
  botCode: fs.readFileSync(bundle, "utf8") + timed,
  fog: true,
  cpuLimit: 272,
  bucket: 0
});
const spent = (sim.globals.__spent = { ms: 0 });
sim.globals.__now = () => Number(process.hrtime.bigint()) / 1e6;

const session = new inspector.Session();
session.connect();
const post = (method, params) =>
  new Promise((done, failed) => session.post(method, params, (e, got) => (e ? failed(e) : done(got))));

const mean = list => (list.reduce((sum, n) => sum + n, 0) / list.length).toFixed(1);
const hash = what => crypto.createHash("sha1").update(JSON.stringify(what)).digest("hex").slice(0, 10);

function costs({ nodes, samples, timeDeltas }) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const parent = new Map();
  for (const n of nodes) for (const c of n.children || []) parent.set(c, n.id);
  const nameOf = id => {
    const { functionName, url, lineNumber } = byId.get(id).callFrame;
    return `${functionName || "-"} ${path.basename(url)}:${lineNumber + 1}`;
  };
  const sums = new Map();
  samples.forEach((id, i) => {
    const seen = new Set();
    for (let at = id; at !== undefined; at = parent.get(at)) seen.add(nameOf(at));
    for (const name of seen) sums.set(name, (sums.get(name) || 0) + timeDeltas[i] / 1000);
  });
  return [...sums].sort((a, b) => b[1] - a[1]).slice(0, SHOWN);
}

async function main() {
  const ms = [];
  const intents = [];
  for (let t = 0; t < ticks; t++) {
    for (const [at, room, on] of shuts) {
      if (Number(at) !== t) continue;
      const rooms = sim.memoryData.opsRooms;
      rooms[room] = { ...rooms[room], closedUntil: on === "0" ? 0 : 1e9 };
    }
    if (t === profileFrom) {
      await post("Profiler.enable");
      await post("Profiler.start");
    }
    const { intentCpu } = sim.tick();
    ms.push(spent.ms);
    intents.push(intentCpu);
  }
  if (profileFrom < ticks) {
    const { profile } = await post("Profiler.stop");
    for (const [name, sum] of costs(profile)) console.log((sum / (ticks - profileFrom)).toFixed(1).padStart(8), name);
  }
  const late = Math.floor(ticks / 2);
  console.log(ms.map(n => n.toFixed(0)).join(" "));
  console.log(`first ${ms[0].toFixed(0)}  most ${Math.max(...ms).toFixed(0)}  mean ${mean(ms)}`);
  console.log(`second half: ms ${mean(ms.slice(late))} + intents ${mean(intents.slice(late))}`);
  const creeps = Object.values(sim.roomObjects)
    .filter(o => o.type === "creep" && o.user === "bot")
    .map(o => [o.name, o.room, o.x, o.y, o.store.energy])
    .sort();
  console.log(`plans ${hash(sim.memoryData.opsPlans)}  creeps ${hash(creeps)}  errors ${sim.errors.length}`);
}

main().then(() => process.exit());

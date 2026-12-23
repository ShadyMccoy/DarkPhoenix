/**
 * scripts/repro-rcl2-speed.js — Tiny, fast benchmark for time-to-RCL2 (200 CP).
 *
 * Usage:
 *   node scripts/repro-rcl2-speed.js [botFile] [maxTicks=2000]
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const MAX_TICKS = Number(process.argv[3] || 2000);

const bordered = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x === 0 || x === 49 || y === 0 || y === 49 ? "#" : ".")).join("")
);

const CASES = [
  {
    name: "tight-1src",
    desc: "spawn(25,20) src(25,22) ctrl(25,10) — dist=2/10",
    room: "W0N0",
    objects: [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 25, y: 22 },
      { type: "spawn", name: "Spawn1", x: 25, y: 20, energy: 300 }
    ]
  },
  {
    name: "two-source",
    desc: "spawn(25,25) srcs(15,30),(35,30) ctrl(25,10)",
    room: "W0N0",
    objects: [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 15, y: 30 },
      { type: "source", x: 35, y: 30 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ]
  },
  {
    name: "4src-open",
    desc: "spawn(25,25) 4 corners ctrl(25,10) (matches 3x3 W1N1)",
    room: "W1N1",
    objects: [
      { type: "controller", x: 25, y: 10, owned: true, level: 1, progress: 0 },
      { type: "source", x: 10, y: 10 },
      { type: "source", x: 40, y: 10 },
      { type: "source", x: 10, y: 40 },
      { type: "source", x: 40, y: 40 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }
    ]
  }
];

function fmtBody(body) {
  const m = { work: "W", carry: "C", move: "M", claim: "K", attack: "A", ranged_attack: "R", heal: "H", tough: "T" };
  return body.map(b => m[b.type] || b.type[0].toUpperCase()).join("");
}

const WORK_VERBS = [
  "harvest",
  "upgradeController",
  "build",
  "repair",
  "reserveController",
  "attack",
  "rangedAttack",
  "rangedMassAttack",
  "heal",
  "rangedHeal"
];

function createActivityTracker() {
  return {
    spawnTotal: 0,
    spawnBusy: 0,
    spawnIdleFull: 0,
    creepTicks: 0,
    creepIdle: 0,
    creepWork: 0,
    creepMoveOnly: 0,
    creepEnergyOnly: 0,
    prevPos: Object.create(null),
    prevEnergy: Object.create(null)
  };
}

function sampleActivity(tracker, sim) {
  const roomEnergyAvail = Object.create(null);
  const creeps = [];
  const spawns = [];

  for (const id of Object.keys(sim.roomObjects)) {
    const o = sim.roomObjects[id];
    if (!o) continue;
    if (o.type === "spawn") {
      spawns.push(o);
      roomEnergyAvail[o.room] = (roomEnergyAvail[o.room] || 0) + ((o.store && o.store.energy) || 0);
    } else if (o.type === "extension") {
      roomEnergyAvail[o.room] = (roomEnergyAvail[o.room] || 0) + ((o.store && o.store.energy) || 0);
    } else if (o.type === "creep") {
      creeps.push(o);
    }
  }

  for (const sp of spawns) {
    tracker.spawnTotal++;
    if (sp.spawning) tracker.spawnBusy++;
    else if ((roomEnergyAvail[sp.room] || 0) >= 300) tracker.spawnIdleFull++;
  }

  const nextPos = Object.create(null);
  const nextEnergy = Object.create(null);
  for (const c of creeps) {
    const id = c._id || c.name;
    const posKey = `${c.room}:${c.x},${c.y}`;
    const e = (c.store && c.store.energy) || 0;
    nextPos[id] = posKey;
    nextEnergy[id] = e;

    // Exclude creeps still inside the spawn hatch so they don't inflate idle time.
    if (c.spawning) continue;
    tracker.creepTicks++;

    const log = c.actionLog;
    let didWork = false;
    if (log) {
      for (let i = 0; i < WORK_VERBS.length; i++) {
        if (log[WORK_VERBS[i]]) {
          didWork = true;
          break;
        }
      }
    }
    const prevP = tracker.prevPos[id];
    const prevE = tracker.prevEnergy[id];
    const moved = prevP !== undefined && prevP !== posKey;
    const energyChanged = prevE !== undefined && prevE !== e;

    if (didWork) tracker.creepWork++;
    else if (moved) tracker.creepMoveOnly++;
    else if (energyChanged) tracker.creepEnergyOnly++;
    else tracker.creepIdle++;
  }
  tracker.prevPos = nextPos;
  tracker.prevEnergy = nextEnergy;
}

function runCase(c) {
  const t0 = Date.now();
  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
  sim.addRoom(c.room, bordered, c.objects);

  let rcl2Tick = null;
  let firstHarvestTick = null;
  let firstCpTick = null;
  const seenCreeps = new Set();
  const spawns = [];
  const activity = createActivityTracker();

  for (let t = 1; t <= MAX_TICKS; t++) {
    sim.tick();
    sampleActivity(activity, sim);
    const a = sim.audit[c.room];
    if (firstHarvestTick === null && a && a.harvested > 0) firstHarvestTick = t;
    const sum = sim.roomSummary(c.room);
    if (firstCpTick === null && sum.totalCp > 0) firstCpTick = t;

    for (const id of Object.keys(sim.roomObjects)) {
      const o = sim.roomObjects[id];
      if (!o || o.type !== "creep" || seenCreeps.has(o.name)) continue;
      seenCreeps.add(o.name);
      const mem = sim.memoryData.creeps?.[o.name] || {};
      const job = mem.job || mem.op || mem.role || "?";
      const cost = o.body.reduce((s, b) => {
        const costs = { work: 100, carry: 50, move: 50, attack: 80, ranged_attack: 150, heal: 250, claim: 600, tough: 10 };
        return s + (costs[b.type] || 0);
      }, 0);
      spawns.push({ tick: t, name: o.name, body: fmtBody(o.body), cost, job });
    }

    if (sum.rcl >= 2) {
      rcl2Tick = t;
      break;
    }
  }

  const ms = Date.now() - t0;
  const a = sim.getEnergyAudit(c.room);
  const sum = sim.roomSummary(c.room);
  const status = rcl2Tick !== null ? `RCL2 @ t=${String(rcl2Tick).padStart(4)}` : `MISS (${sum.totalCp}/200 CP)`;
  const spSat = activity.spawnTotal > 0 ? (activity.spawnBusy / activity.spawnTotal) * 100 : 0;
  const spIdle = activity.spawnTotal - activity.spawnBusy;
  const cIdlePct = activity.creepTicks > 0 ? (activity.creepIdle / activity.creepTicks) * 100 : 0;
  const cWorkPct = activity.creepTicks > 0 ? (activity.creepWork / activity.creepTicks) * 100 : 0;
  const cMovePct = activity.creepTicks > 0 ? (activity.creepMoveOnly / activity.creepTicks) * 100 : 0;
  const cEnergyPct = activity.creepTicks > 0 ? (activity.creepEnergyOnly / activity.creepTicks) * 100 : 0;

  console.log(`\n========================================================================`);
  console.log(`${c.name} — ${status} | ${ms}ms | iCPU=${(sim.intentCpuTotal / a.ticks).toFixed(2)} | err=${sum.errors}`);
  console.log(`  ${c.desc}`);
  console.log(`  firstHarvest=${firstHarvestTick ?? "-"}  firstCP=${firstCpTick ?? "-"}  creepsSpawned=${spawns.length}`);
  console.log(`  spawnSat=${spSat.toFixed(1)}% (${activity.spawnBusy}/${activity.spawnTotal}t busy, ${spIdle}t idle, ${activity.spawnIdleFull}t idle>=300e)`);
  console.log(
    `  creepActivity=${activity.creepTicks} live-ct: ` +
      `work=${cWorkPct.toFixed(1)}% moveOnly=${cMovePct.toFixed(1)}% energyOnly=${cEnergyPct.toFixed(1)}% idle=${cIdlePct.toFixed(1)}% (${activity.creepIdle}ct)`
  );
  console.log(`  harvest=${a.harvested}e  spawnRegen=${a.spawnRegen}e  upgraded=${a.upgraded}e  spawned=${a.spawnedTotal}e  built=${a.built}e  pileDecay=${a.pileDecay}e  res=${a.residual}e`);
  console.log(`  Spawn log (first 12):`);
  for (const s of spawns.slice(0, 12)) {
    console.log(`    t=${String(s.tick).padStart(4)}  ${s.name.padEnd(10)} ${s.body.padEnd(8)} (${String(s.cost).padStart(3)}e)  ${s.job}`);
  }
  if (spawns.length > 12) console.log(`    ... +${spawns.length - 12} more`);
}

console.log(`Bot: ${BOT_FILE} | maxTicks=${MAX_TICKS}`);
for (const c of CASES) runCase(c);

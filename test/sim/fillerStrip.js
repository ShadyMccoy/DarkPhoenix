"use strict";

const { buildSync } = require("esbuild");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { FastSim } = require("./fastSim");
const { BORDERED_TERRAIN, EXTENSION_SIZE, body, extensions } = require("./gymStrip");

const SPAWN = { x: 25, y: 25 };
const BANK = { x: 25, y: 23 };
const SOURCE = { x: 25, y: 40 };
const CTRL = { x: 25, y: 10 };

let placementMod = null;
function getPlacement() {
  if (placementMod) return placementMod;
  const res = buildSync({
    entryPoints: [path.resolve(__dirname, "../../src/ops/placement.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false
  });
  const mod = { exports: {} };
  const fn = new Function("require", "module", "exports", res.outputFiles[0].text);
  fn(require, mod, mod.exports);
  placementMod = mod.exports;
  return placementMod;
}

function sacLayout(room, ctrl, sources, bank, extraObstacles = []) {
  const { computeRoomPlacement } = getPlacement();
  const g = global;
  const globals = {
    TERRAIN_MASK_WALL: 1,
    TERRAIN_MASK_SWAMP: 2,
    STRUCTURE_EXTENSION: "extension",
    STRUCTURE_STORAGE: "storage",
    STRUCTURE_LINK: "link",
    STRUCTURE_TERMINAL: "terminal",
    STRUCTURE_CONTAINER: "container",
    STRUCTURE_SPAWN: "spawn",
    STRUCTURE_TOWER: "tower",
    Game: {
      cpu: { getUsed: () => 0 },
      map: {
        getRoomTerrain: () => ({
          get: (x, y) => (BORDERED_TERRAIN[y] && BORDERED_TERRAIN[y][x] === "#" ? 1 : 0)
        })
      }
    }
  };
  const saved = {};
  for (const [k, v] of Object.entries(globals)) {
    saved[k] = g[k];
    g[k] = v;
  }
  try {
    const occupied = new Set([bank, ...extraObstacles].map(t => t.x * 50 + t.y));
    return computeRoomPlacement({
      roomName: room,
      spawnNode: {
        id: `spawn:${room}`,
        ...SPAWN,
        stores: [{ structureType: "storage", pos: bank }]
      },
      controllerNode: { id: `ctrl:${room}`, ...ctrl },
      sourceNodes: sources.map((s, i) => ({ id: `s${i}`, room, ...s })),
      occupiedPositions: occupied,
      containerPositions: new Set()
    });
  } finally {
    for (const k of Object.keys(globals)) g[k] = saved[k];
  }
}

let cachedFillerHarness = null;
function buildFillerHarnessBot() {
  if (cachedFillerHarness && fs.existsSync(cachedFillerHarness)) return cachedFillerHarness;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ops-filler-gym-"));
  const entry = path.join(dir, "entry.ts");
  const out = path.join(dir, "bot.js");
  const opsDir = path.resolve(__dirname, "../../src/ops");
  fs.writeFileSync(
    entry,
    `
import ${JSON.stringify(path.join(opsDir, "ambient"))};
import { buildNodeGraph } from ${JSON.stringify(path.join(opsDir, "nodes"))};
import { computeRoomPlacement } from ${JSON.stringify(path.join(opsDir, "placement"))};
import { planRoom } from ${JSON.stringify(path.join(opsDir, "planner"))};
import { runFilling } from ${JSON.stringify(path.join(opsDir, "ops"))};
import { beginTraffic, installTraffic, resolveTraffic } from ${JSON.stringify(path.join(opsDir, "traffic"))};
installTraffic();
export const loop = () => {
  beginTraffic();
  for (const room of Object.values(Game.rooms)) {
    const graph = buildNodeGraph(room);
    if (!graph.spawnNode) continue;
    const pl = computeRoomPlacement(graph);
    if (pl.storage) graph.spawnNode.bank = { x: pl.storage.x, y: pl.storage.y, room: room.name };
    if (!Memory.fillerSpec) Memory.fillerSpec = {};
    if (!Memory.fillerSpec[room.name]) {
      const plan = planRoom(graph);
      const fillOp = plan.ops.find(o => o.kind === "fill");
      Memory.fillerSpec[room.name] = {
        want: fillOp ? fillOp.target : 0,
        carry: fillOp ? fillOp.body.carry : 0,
        move: fillOp ? fillOp.body.move : 0
      };
    }
    const myFillers = Object.values(Game.creeps)
      .filter(c => c.room.name === room.name && !c.spawning && (c.memory.job || "").startsWith("fill:"))
      .sort((a, b) => a.name.localeCompare(b.name));
    myFillers.forEach((c, slot) => {
      const peers = myFillers
        .filter(p => p.id !== c.id)
        .map(p => ({ x: p.pos.x, y: p.pos.y, energy: p.store[RESOURCE_ENERGY] }));
      runFilling(graph.spawnNode, pl.sacs, graph.obstaclePositions, c, slot, peers);
    });
  }
  resolveTraffic();
};
`
  );
  buildSync({ entryPoints: [entry], bundle: true, platform: "node", format: "cjs", outfile: out });
  cachedFillerHarness = out;
  return out;
}

const FILLER_CASES = [
  { id: "F01", name: "RCL4 20e sac 1sp", rcl: 4, exts: 20, stock: 100000, layout: "sac", spawns: 1, drain: 1300, drainT: 39 },
  { id: "F02", name: "RCL5 30e sac 1sp", rcl: 5, exts: 30, stock: 100000, layout: "sac", spawns: 1, drain: 1800, drainT: 54 },
  { id: "F03", name: "RCL6 40e sac 1sp", rcl: 6, exts: 40, stock: 100000, layout: "sac", spawns: 1, drain: 2300, drainT: 69 },
  { id: "F04", name: "RCL7 50e sac 1sp", rcl: 7, exts: 50, stock: 100000, layout: "sac", spawns: 1, drain: 3000, drainT: 90 },
  { id: "F05", name: "RCL8 60e sac 1sp", rcl: 8, exts: 60, stock: 100000, layout: "sac", spawns: 1, drain: 5000, drainT: 150 },
  { id: "F06", name: "RCL4 20e row 1sp", rcl: 4, exts: 20, stock: 100000, layout: "row", spawns: 1, drain: 1300, drainT: 39 },
  { id: "F07", name: "RCL7 50e row 1sp", rcl: 7, exts: 50, stock: 100000, layout: "row", spawns: 1, drain: 3000, drainT: 90 },
  { id: "F08", name: "RCL8 60e row 1sp", rcl: 8, exts: 60, stock: 100000, layout: "row", spawns: 1, drain: 5000, drainT: 150 },
  { id: "F09", name: "RCL7 50e sac 2sp", rcl: 7, exts: 50, stock: 100000, layout: "sac", spawns: 2, drain: 3000, drainT: 45 },
  { id: "F10", name: "RCL8 60e sac 3sp", rcl: 8, exts: 60, stock: 100000, layout: "sac", spawns: 3, drain: 5000, drainT: 50 }
];

function extraSpawnsFor(n, i, bank) {
  const spots = [
    { x: SPAWN.x - 1, y: SPAWN.y },
    { x: SPAWN.x + 1, y: SPAWN.y }
  ].filter(p => !(p.x === bank.x && p.y === bank.y));
  return spots.slice(0, Math.max(0, n - 1)).map((p, k) => ({
    type: "spawn",
    name: `Spawn${i}_${k + 2}`,
    x: p.x,
    y: p.y,
    energy: 300
  }));
}

function energyOf(o) {
  if (o.store && typeof o.store.energy === "number") return o.store.energy;
  return o.energy || 0;
}

function capOf(o) {
  if (o.type === "spawn") return 300;
  if (o.storeCapacityResource && typeof o.storeCapacityResource.energy === "number") {
    return o.storeCapacityResource.energy;
  }
  return EXTENSION_SIZE[o.level] || 50;
}

function buildFillerRoom(c, i, opts = {}) {
  const room = `W${i}N0`;
  const extraSpawns = extraSpawnsFor(c.spawns || 1, i, BANK);
  const extSize = EXTENSION_SIZE[c.rcl] || 50;
  const extObjs =
    c.layout === "row"
      ? extensions(c.exts, c.rcl, { energy: 0 })
      : sacLayout(room, CTRL, [SOURCE], BANK, extraSpawns).extensions.slice(0, c.exts).map(e => ({
          type: "extension",
          x: e.x,
          y: e.y,
          level: c.rcl,
          energy: 0
        }));
  const nFill = opts.fillers !== undefined ? opts.fillers : 1;
  const carry = opts.carry !== undefined ? opts.carry : 8;
  const move = opts.move !== undefined ? opts.move : carry;
  const fillers = [];
  for (let k = 0; k < nFill; k++) {
    fillers.push({
      type: "creep",
      name: `f${i}_${k}`,
      body: body(0, carry, move),
      x: BANK.x - 1 + (k >= 2 ? 2 : 0),
      y: BANK.y + (k % 2)
    });
  }
  return [
    { _id: `c${i}`, type: "controller", ...CTRL, owned: true, level: c.rcl, progress: 0 },
    { _id: `s${i}`, type: "source", ...SOURCE },
    { type: "spawn", name: `Spawn${i}`, ...SPAWN, energy: 0 },
    ...extraSpawns,
    { _id: `bank${i}`, type: "storage", ...BANK, energy: c.stock },
    ...extObjs,
    { type: "container", x: SOURCE.x, y: SOURCE.y - 1, energy: 500, freezeDecay: true },
    { type: "creep", name: `m${i}`, body: body(5, 1, 1), x: SOURCE.x, y: SOURCE.y - 1 },
    { type: "creep", name: `h${i}`, body: body(0, 8, 8), x: SPAWN.x + 1, y: SPAWN.y + 3 },
    ...fillers
  ];
}

function fillerJobsOf(c, i, nFill = 1) {
  const room = `W${i}N0`;
  const jobs = {
    [`m${i}`]: { job: `mine:src:s${i}`, arrived: true },
    [`h${i}`]: { job: `haul:src:s${i}->spawn:${room}`, arrived: true }
  };
  for (let k = 0; k < nFill; k++) jobs[`f${i}_${k}`] = { job: `fill:${room}`, arrived: true };
  return jobs;
}

/**
 * Pure filler throughput strip: uses the bot's own planRoom() to choose filler
 * headcount & body and runs its own runFilling() against a stocked bank and
 * constant high spawn demand. Runs all 10 cases in <5s.
 */
function runFillerStrip(cases = FILLER_CASES, ticks = 500, opts = {}) {
  const botFile = opts.botFile || buildFillerHarnessBot();
  const oracle = Boolean(opts.oracle);
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.memoryData.creeps = {};
  cases.forEach((c, i) => {
    const startFillers = opts.fillers !== undefined ? opts.fillers : 1;
    sim.addRoom(`W${i}N0`, BORDERED_TERRAIN, buildFillerRoom(c, i, { fillers: startFillers, carry: opts.carry || 8 }));
    Object.assign(sim.memoryData.creeps, fillerJobsOf(c, i, startFillers));
  });

  const indexOf = o => {
    const m = o && o.room ? /^W(\d+)N0$/.exec(o.room) : null;
    return m ? Number(m[1]) : NaN;
  };
  const state = cases.map(() => ({
    cd: 0,
    busy: 0,
    idle: 0,
    drained: 0,
    fills: 0,
    waitStart: 0,
    waitSum: 0,
    maxWait: 0,
    filled: 0,
    planWant: 0,
    planCarry: 0,
    planMove: 0,
    spawnedExtra: 0,
    activeFillers: 0
  }));

  const spawnFillerAt = (i, k, carry, move) => {
    const room = `W${i}N0`;
    const name = `f${i}_${k}`;
    const sp = Object.values(sim.roomObjects).find(o => o && o.room === room && o.type === "spawn");
    const obj = {
      _id: `creep_${name}`,
      type: "creep",
      room,
      name,
      user: sp ? sp.user : "user1",
      x: BANK.x - 1 + (k >= 2 ? 2 : 0),
      y: BANK.y + (k % 2),
      hits: (carry + move) * 100,
      hitsMax: (carry + move) * 100,
      ticksToLive: 1400,
      fatigue: 0,
      body: body(0, carry, move).map(type => ({ type, hits: 100 })),
      store: { energy: 0 },
      storeCapacity: carry * 50,
      spawning: false
    };
    sim.roomObjects[obj._id] = obj;
    sim.memoryData.creeps[name] = { job: `fill:${room}`, arrived: true };
    state[i].spawnedExtra++;
  };

  for (let t = 1; t <= ticks; t++) {
    const prevHeld = new Map();
    for (const o of Object.values(sim.roomObjects)) {
      if (!o) continue;
      const i = indexOf(o);
      if (Number.isNaN(i)) continue;
      if (o.type === "creep") {
        o.ticksToLive = 1400;
        const job = (sim.memoryData.creeps[o.name] || {}).job || "";
        if (job.startsWith("fill:")) prevHeld.set(o._id, energyOf(o));
      }
      if (oracle && (o.type === "spawn" || o.type === "extension")) {
        const need = capOf(o) - energyOf(o);
        if (need > 0) {
          if (o.store) o.store.energy = capOf(o);
          state[i].filled += need;
        }
      }
    }

    sim.tick();

    if (t === 1 && !oracle && opts.fillers === undefined) {
      cases.forEach((c, i) => {
        const spec = (sim.memoryData.fillerSpec || {})[`W${i}N0`];
        if (!spec) return;
        state[i].planWant = spec.want;
        state[i].planCarry = spec.carry;
        state[i].planMove = spec.move;
        for (const o of Object.values(sim.roomObjects)) {
          if (o && o.room === `W${i}N0` && o.type === "creep" && o.name.startsWith(`f${i}_`)) {
            if (spec.carry !== 8 || spec.move !== 8) {
              o.body = body(0, spec.carry, spec.move).map(type => ({ type, hits: 100 }));
              o.storeCapacity = spec.carry * 50;
            }
          }
        }
        for (let k = 1; k < spec.want; k++) spawnFillerAt(i, k, spec.carry, spec.move);
      });
    } else if (t === 1) {
      cases.forEach((_, i) => {
        const spec = (sim.memoryData.fillerSpec || {})[`W${i}N0`];
        if (spec) {
          state[i].planWant = spec.want;
          state[i].planCarry = spec.carry;
          state[i].planMove = spec.move;
        }
      });
    }

    const refsByRoom = cases.map(() => []);
    const liveFillers = cases.map(() => 0);
    for (const o of Object.values(sim.roomObjects)) {
      if (!o) continue;
      const i = indexOf(o);
      if (Number.isNaN(i)) continue;
      if (o.type === "spawn" || o.type === "extension") refsByRoom[i].push(o);
      else if (o.type === "storage" && o.store && o.store.energy < 50000) o.store.energy = 100000;
      else if (o.type === "creep" && ((sim.memoryData.creeps[o.name] || {}).job || "").startsWith("fill:")) {
        liveFillers[i]++;
        if (!oracle) {
          const had = prevHeld.get(o._id);
          if (had !== undefined) {
            const diff = had - energyOf(o);
            if (diff > 0) state[i].filled += diff;
          }
        }
      }
    }

    cases.forEach((c, i) => {
      const s = state[i];
      s.activeFillers = Math.max(s.activeFillers, liveFillers[i]);
      if (s.cd > 0) {
        s.cd--;
        s.busy++;
        return;
      }
      const refs = refsByRoom[i];
      const avail = refs.reduce((a, r) => a + energyOf(r), 0);
      if (avail >= c.drain) {
        let rem = c.drain;
        refs.sort((a, b) => (a.type === "spawn" ? 0 : 1) - (b.type === "spawn" ? 0 : 1));
        for (const r of refs) {
          if (rem <= 0) break;
          const take = Math.min(rem, energyOf(r));
          if (r.store) r.store.energy -= take;
          rem -= take;
        }
        if (s.waitStart) {
          const w = t - s.waitStart;
          s.waitSum += w;
          s.maxWait = Math.max(s.maxWait, w);
          s.waitStart = 0;
        }
        s.drained += c.drain;
        s.fills++;
        s.cd = c.drainT;
        s.busy++;
      } else {
        s.idle++;
        if (!s.waitStart) s.waitStart = t;
      }
    });
  }

  const rooms = cases.map((c, i) => {
    const s = state[i];
    return {
      ...c,
      room: `W${i}N0`,
      label: `${c.id} ${c.name}`,
      oracle,
      demandEt: c.drain / c.drainT,
      drainedEt: s.drained / ticks,
      filledEt: s.filled / ticks,
      spawnBusy: s.busy / ticks,
      spawnIdleLow: s.idle / ticks,
      avgWait: s.fills ? s.waitSum / s.fills : 0,
      maxWait: s.maxWait,
      planWant: s.planWant,
      planBody: `${s.planCarry}C${s.planMove}M`,
      activeFillers: s.activeFillers
    };
  });

  return { rooms, errors: sim.errors, sim };
}

module.exports = { FILLER_CASES, runFillerStrip, buildFillerRoom, sacLayout, buildFillerHarnessBot };

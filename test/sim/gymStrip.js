/**
 * Reusable 1x10 diagnostic strip runner for FastSim gyms.
 *
 * Stands up N walled-off owned rooms in one FastSim world, runs them together
 * under one bot, and collects standard per-room telemetry (CP/t, build, harvest,
 * rot, spawn utilization, creep bodies) plus any custom metrics the gym adds.
 */
"use strict";

const { FastSim } = require("./fastSim");

const BORDERED_TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);
const EXTENSION_SIZE = { 7: 100, 8: 200 };

const roomName = i => `W${i}N0`;
const many = (n, part) => Array(n).fill(part);
const body = (work, carry, move) => [...many(work, "work"), ...many(carry, "carry"), ...many(move, "move")];

/** Every tower the level allows, loaded, in a far corner: a finished room has nothing left to defend itself with. */
function towers(level) {
  const count = [0, 0, 0, 1, 1, 2, 2, 3, 6][level];
  return Array.from({ length: count }, (_, i) => ({ type: "tower", x: 45, y: 4 + 2 * i, energy: 1000 }));
}

/** Rows of extensions two apart, off the lanes between source, spawn and controller. */
function extensions(count, level, opts = {}) {
  const size = EXTENSION_SIZE[level] || 50;
  const energy = opts.energy === undefined ? size : opts.energy;
  const spots = [];
  for (let y = 29; y <= 37; y += 2) {
    for (let x = 5; x <= 21; x += 2) spots.push({ x, y });
    for (let x = 29; x <= 45; x += 2) spots.push({ x, y });
  }
  spots.sort((a, b) => Math.abs(a.x - 25) + a.y - (Math.abs(b.x - 25) + b.y));
  return spots.slice(0, count).map(s => ({ type: "extension", ...s, level, energy }));
}

const capacityOf = c => 300 + (c.exts || 0) * (EXTENSION_SIZE[c.rcl] || 50);

/**
 * Run a list of handcrafted room cases together in one FastSim world.
 *
 * Options:
 *   botFile      path to bundled ops bot (e.g. dist/ops-main.js)
 *   cases        array of scenario specs
 *   ticks        ticks to simulate
 *   buildRoom    (c, i, room) => object[]  — objects for room W{i}N0
 *   initMemory   optional (c, i, room) => { creeps?: {...}, ... }
 *   terrain      optional terrain (string[] or (c, i) => string[])
 *   keepSites    optional Set<string> of constructionSite IDs to keep; when set,
 *                any other site placed by the bot is removed each tick
 *   onTick       optional (sim, t, state, indexOf) => void
 *   onAction     optional (creep, action, delta, roomState) => void
 *   summarize    optional (c, i, base, state, sim) => object
 */
function runGymStrip(opts) {
  const { botFile, cases, ticks, buildRoom, initMemory, terrain, keepSites, onTick, onAction, summarize } = opts;
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.memoryData.creeps = {};
  cases.forEach((c, i) => {
    const name = roomName(i);
    const map = typeof terrain === "function" ? terrain(c, i) : terrain || BORDERED_TERRAIN;
    sim.addRoom(name, map, buildRoom(c, i, name));
    if (initMemory) {
      const mem = initMemory(c, i, name);
      if (mem && mem.creeps) Object.assign(sim.memoryData.creeps, mem.creeps);
    }
  });

  const indexOf = o => Number(/^W(\d+)N0$/.exec(o.room)[1]);
  const state = cases.map(() => ({
    busy: 0,
    idleFull: 0,
    burned: 0,
    built: 0,
    bodies: {},
    extra: {}
  }));

  // Counted from the creeps: at RCL8 the controller itself stops counting.
  sim.onCreepAction = (creep, action, delta) => {
    const i = indexOf(creep);
    if (Number.isNaN(i)) return;
    if (action === "upgradeController") state[i].burned -= delta;
    if (action === "build") state[i].built -= delta;
    if (onAction) onAction(creep, action, delta, state[i]);
  };

  for (let t = 1; t <= ticks; t++) {
    if (keepSites) {
      for (const [id, o] of Object.entries(sim.roomObjects)) {
        if (o && o.type === "constructionSite" && !keepSites.has(id)) delete sim.roomObjects[id];
      }
    }
    sim.tick();

    const spawnBusyThisTick = cases.map(() => false);
    const energyNow = cases.map(() => 0);
    const energyCap = cases.map(() => 0);
    for (const o of Object.values(sim.roomObjects)) {
      if (!o) continue;
      const i = indexOf(o);
      if (Number.isNaN(i)) continue;
      if (o.type === "spawn") {
        if (o.spawning) spawnBusyThisTick[i] = true;
        energyNow[i] += o.store?.energy || 0;
        energyCap[i] += 300;
      } else if (o.type === "extension") {
        energyNow[i] += o.store?.energy || 0;
        energyCap[i] += EXTENSION_SIZE[o.level] || 50;
      } else if (o.type === "creep") {
        const room = state[i];
        if (!room.bodies[o.name]) {
          const job = (sim.memoryData.creeps[o.name] || {}).job || "";
          const parts = p => o.body.filter(b => b.type === p).length;
          room.bodies[o.name] = `${job.split(":")[0]} ${parts("work")}W${parts("carry")}C${parts("move")}M`;
        }
      }
    }
    for (let i = 0; i < cases.length; i++) {
      if (spawnBusyThisTick[i]) state[i].busy++;
      else if (energyCap[i] > 0 && energyNow[i] >= energyCap[i]) state[i].idleFull++;
    }

    if (onTick) onTick(sim, t, state, indexOf);
  }

  const rooms = cases.map((c, i) => {
    const e = sim.getEnergyAudit(roomName(i));
    const base = {
      ...c,
      room: roomName(i),
      label: c.label || (c.rcl ? `RCL${c.rcl} ${c.name}` : c.name),
      capacity: capacityOf(c),
      cpEt: state[i].burned / ticks,
      built: state[i].built,
      harvestedEt: (e.harvested || 0) / ticks,
      spawnBusy: state[i].busy / ticks,
      spawnIdleFull: state[i].idleFull / ticks,
      rot: (e.pileDecay || 0) / ticks,
      tombstoneDecay: e.tombstoneDecay || 0,
      bodies: state[i].bodies
    };
    return summarize ? { ...base, ...summarize(c, i, base, state[i], sim) } : base;
  });

  return { rooms, errors: sim.errors, sim };
}

/** Print an aligned diagnostic table for CLI gym scripts (supports BODIES=1). */
function printTable(title, columns, rows, opts = {}) {
  const pad = (cells, widths) =>
    cells.map((c, i) => (i ? String(c).padStart(widths[i]) : String(c).padEnd(widths[i]))).join(" ");
  const widths = columns.map(c => c.width);
  if (title) console.log(title);
  console.log(pad(columns.map(c => c.header), widths));
  for (const r of rows) {
    console.log(pad(columns.map(c => c.value(r)), widths));
    if (opts.showBodies && r.bodies) {
      const counts = {};
      for (const b of Object.values(r.bodies)) counts[b] = (counts[b] || 0) + 1;
      console.log("   " + Object.entries(counts).map(([b, k]) => `${k}x ${b}`).join(", "));
    }
  }
}

/** Print a 2D comparison matrix (rowKeys x colKeys) to spot cliffs and inflection points. */
function printMatrix(title, rowHeader, colKeys, rowKeys, cellAt, opts = {}) {
  const rowW = Math.max(rowHeader.length, ...rowKeys.map(k => String(k).length)) + 2;
  const colW = opts.colWidth || Math.max(8, ...colKeys.map(k => String(k).length + 2));
  const line = (head, cells) =>
    String(head).padEnd(rowW) + cells.map(c => String(c).padStart(colW)).join("");
  if (title) console.log(title);
  console.log(line(rowHeader, colKeys));
  for (const r of rowKeys) {
    console.log(line(r, colKeys.map(c => cellAt(r, c))));
  }
}

module.exports = {
  BORDERED_TERRAIN,
  EXTENSION_SIZE,
  roomName,
  many,
  body,
  extensions,
  towers,
  capacityOf,
  runGymStrip,
  printTable,
  printMatrix
};

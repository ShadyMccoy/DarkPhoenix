"use strict";

const { FastSim } = require("./fastSim");
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";
const RAW = ["H", "O", "U", "L", "K", "Z", "X"];
const RAW_STOCK = 20000;
const ORIGIN = { x: 20, y: 20 };
const SPAWN = { x: ORIGIN.x + 7, y: ORIGIN.y + 1 };
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);

const spareExtensions = n => Array.from({ length: n }, (_, i) => ({ x: 30 + (i % 6), y: 26 + 2 * Math.floor(i / 6) }));

/** A hand-drawn cluster of 3 to 8 labs, for claims about the reactions alone. */
function labStamp(count) {
  const at = (x, y) => ({ x: ORIGIN.x + x, y: ORIGIN.y + y });
  const labs = [at(1, 0), at(2, 0), at(1, 2), at(0, 0), at(0, 1), at(0, 2), at(3, 0), at(3, 2)];
  return { labs: labs.slice(0, count), terminal: at(2, 2), posts: [at(1, 1), at(2, 1)], entrance: at(3, 1) };
}

/** One owned room: the stamp's labs and terminal, a spawn, and spawn energy. */
function labWorld({ botFile, stamp, count = stamp.labs.length, target, batch, terrain = TERRAIN, spawn = SPAWN, extensions, carry = count > 3 ? 32 : 16 }) {
  const sim = new FastSim({ botFile });
  const move = Math.ceil(carry / 2);
  const energy = (carry + move) * 50;
  const store = {};
  for (const r of RAW) store[r] = RAW_STOCK;
  sim.addRoom(ROOM, terrain, [
    { type: "controller", x: 40, y: 40, owned: true, level: 8 },
    { type: "terminal", ...stamp.terminal, store },
    ...stamp.labs.map(spot => ({ type: "lab", ...spot })),
    { type: "spawn", name: "Spawn1", ...spawn, energy: 300 },
    ...(extensions || spareExtensions(Math.ceil(energy / 200))).map(spot => ({
      type: "extension", level: 8, ...spot, energy: 200
    }))
  ]);
  const body = [...Array(carry).fill("carry"), ...Array(move).fill("move")];
  sim.memoryData.lab = { target, batch, posts: stamp.posts, body };
  const objs = Object.values(sim.roomObjects);
  const labs = objs.filter(o => o.type === "lab");
  const terminal = objs.find(o => o.type === "terminal");
  const energyStores = objs.filter(o => o.type === "extension" || o.type === "spawn");
  return { sim, labs, terminal, energyStores };
}

/**
 * Runs the world for `ticks`, holding raw minerals and spawn energy at their
 * starting level. `busy` is the share of lab-ticks spent cooling after `warmup`;
 * `cycleRate` is end product per tick over whole production cycles only, so a
 * stockpile that is merely filling or draining cannot flatter it.
 */
function runLabs(world, ticks, { warmup = 0, onTick } = {}) {
  const { sim, labs, terminal, energyStores } = world;
  const last = new Map(labs.map(l => [l._id, l.cooldownTime]));
  const made = {};
  const time = {};
  const busyIn = {};
  let busy = 0;
  let measured = 0;
  const target = sim.memoryData.lab.target;
  const cycleEnds = [];
  let previous = null;
  for (let i = 0; i < ticks; i++) {
    for (const r of RAW) terminal.store[r] = RAW_STOCK;
    for (const o of energyStores) o.store.energy = o.type === "spawn" ? 300 : 200;
    const now = sim.gameTime;
    sim.tick();
    const cooling = labs.filter(l => l.cooldownTime > now).length;
    const make = sim.memoryData.lab.make;
    if (i >= warmup) {
      busy += cooling;
      measured += labs.length;
      time[make] = (time[make] || 0) + 1;
      busyIn[make] = (busyIn[make] || 0) + cooling / labs.length;
    }
    for (const l of labs) {
      if (l.cooldownTime === last.get(l._id)) continue;
      last.set(l._id, l.cooldownTime);
      const product = Object.keys(l.store).find(r => r !== "energy" && l.store[r] > 0);
      if (i >= warmup) made[product] = (made[product] || 0) + C.LAB_REACTION_AMOUNT;
    }
    if (previous === target && make !== target) cycleEnds.push({ tick: now, output: made[target] || 0 });
    previous = make;
    if (onTick) onTick(world, now);
  }
  const first = cycleEnds[0];
  const end = cycleEnds[cycleEnds.length - 1];
  const cycles = Math.max(0, cycleEnds.length - 1);
  const cycleRate = cycles ? (end.output - first.output) / (end.tick - first.tick) : 0;
  const phases = {};
  for (const p of Object.keys(time)) phases[p] = { ticks: time[p], busy: busyIn[p] / time[p] };
  const failures = sim.consoleLines.filter(l => l.startsWith("FAIL"));
  return { busy: busy / measured, made, phases, cycles, cycleRate, failures };
}

/**
 * Packs multiple independent lab worlds into one multi-room FastSim (W0N0, W1N0, ...)
 * so shared per-tick engine setup is amortized across all cases. Each room runs and is
 * measured only up to its own `spec.ticks`, matching single-room `runLabs` behavior.
 */
function runLabStrip(botFile, specs) {
  const sim = new FastSim({ botFile });
  sim.memoryData.labs = {};
  const entries = specs.map((spec, idx) => {
    const roomName = `W${idx}N0`;
    const count = spec.count !== undefined ? spec.count : spec.stamp.labs.length;
    const carry = spec.carry !== undefined ? spec.carry : count > 3 ? 32 : 16;
    const move = Math.ceil(carry / 2);
    const energy = (carry + move) * 50;
    const store = {};
    for (const r of RAW) store[r] = RAW_STOCK;
    const terrain = spec.terrain || TERRAIN;
    const spawn = spec.spawn || SPAWN;
    const exts = spec.extensions || spareExtensions(Math.ceil(energy / 200));
    sim.addRoom(roomName, terrain, [
      { type: "controller", x: 40, y: 40, owned: true, level: 8 },
      { type: "terminal", ...spec.stamp.terminal, store },
      ...spec.stamp.labs.map(spot => ({ type: "lab", ...spot })),
      { type: "spawn", name: `Spawn_${roomName}`, ...spawn, energy: 300 },
      ...exts.map(spot => ({ type: "extension", level: 8, ...spot, energy: 200 }))
    ]);
    const body = [...Array(carry).fill("carry"), ...Array(move).fill("move")];
    const cfg = { target: spec.target, batch: spec.batch, posts: spec.stamp.posts, body };
    sim.memoryData.labs[roomName] = cfg;
    const objs = Object.values(sim.roomObjects).filter(o => o && o.room === roomName);
    const labs = objs.filter(o => o.type === "lab");
    const terminal = objs.find(o => o.type === "terminal");
    const energyStores = objs.filter(o => o.type === "extension" || o.type === "spawn");
    return {
      roomName,
      spec,
      cfg,
      labs,
      terminal,
      energyStores,
      ticks: spec.ticks,
      warmup: spec.warmup || 0,
      last: new Map(labs.map(l => [l._id, l.cooldownTime])),
      made: {},
      time: {},
      busyIn: {},
      busy: 0,
      measured: 0,
      cycleEnds: [],
      previous: null,
      active: true
    };
  });

  const maxTicks = entries.reduce((m, e) => Math.max(m, e.ticks), 0);
  for (let i = 0; i < maxTicks; i++) {
    for (let ei = 0; ei < entries.length; ei++) {
      const e = entries[ei];
      if (!e.active) continue;
      if (i >= e.ticks) {
        e.active = false;
        delete sim.memoryData.labs[e.roomName];
        for (const id in sim.roomObjects) {
          if (sim.roomObjects[id] && sim.roomObjects[id].room === e.roomName) delete sim.roomObjects[id];
        }
        delete sim.rooms[e.roomName];
        sim._roomMetaDirty = true;
        continue;
      }
      for (let ri = 0; ri < RAW.length; ri++) e.terminal.store[RAW[ri]] = RAW_STOCK;
      for (let si = 0; si < e.energyStores.length; si++) {
        const o = e.energyStores[si];
        o.store.energy = o.type === "spawn" ? 300 : 200;
      }
    }
    const now = sim.gameTime;
    sim.tick();
    for (let ei = 0; ei < entries.length; ei++) {
      const e = entries[ei];
      if (!e.active) continue;
      let cooling = 0;
      for (let li = 0; li < e.labs.length; li++) {
        if (e.labs[li].cooldownTime > now) cooling++;
      }
      const make = e.cfg.make;
      if (i >= e.warmup) {
        e.busy += cooling;
        e.measured += e.labs.length;
        e.time[make] = (e.time[make] || 0) + 1;
        e.busyIn[make] = (e.busyIn[make] || 0) + cooling / e.labs.length;
      }
      for (let li = 0; li < e.labs.length; li++) {
        const l = e.labs[li];
        if (l.cooldownTime === e.last.get(l._id)) continue;
        e.last.set(l._id, l.cooldownTime);
        const product = Object.keys(l.store).find(r => r !== "energy" && l.store[r] > 0);
        if (i >= e.warmup) e.made[product] = (e.made[product] || 0) + C.LAB_REACTION_AMOUNT;
      }
      if (e.previous === e.spec.target && make !== e.spec.target) {
        e.cycleEnds.push({ tick: now, output: e.made[e.spec.target] || 0 });
      }
      e.previous = make;
    }
  }

  const allFailures = sim.consoleLines.filter(l => l.startsWith("FAIL"));
  return {
    sim,
    errors: sim.errors,
    results: entries.map(e => {
      const first = e.cycleEnds[0];
      const end = e.cycleEnds[e.cycleEnds.length - 1];
      const cycles = Math.max(0, e.cycleEnds.length - 1);
      const cycleRate = cycles ? (end.output - first.output) / (end.tick - first.tick) : 0;
      const phases = {};
      for (const p of Object.keys(e.time)) phases[p] = { ticks: e.time[p], busy: e.busyIn[p] / e.time[p] };
      const prefix = `FAIL ${e.roomName} `;
      const failures = allFailures.filter(l => l.startsWith(prefix));
      return { busy: e.busy / e.measured, made: e.made, phases, cycles, cycleRate, failures };
    })
  };
}

module.exports = { labWorld, runLabs, runLabStrip, labStamp };

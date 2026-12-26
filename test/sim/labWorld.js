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

module.exports = { labWorld, runLabs, labStamp };

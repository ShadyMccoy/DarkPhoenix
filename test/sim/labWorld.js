"use strict";

const { FastSim } = require("./fastSim");
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";
const RAW = ["H", "O", "U", "L", "K", "Z", "X"];
const RAW_STOCK = 20000;
const ORIGIN = { x: 20, y: 20 };
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);

/** One owned room: the stamp's labs and terminal, a spawn, and spawn energy. */
function labWorld({ botFile, stamp, count, target, batch, carry = count > 3 ? 32 : 16 }) {
  const sim = new FastSim({ botFile });
  const move = Math.ceil(carry / 2);
  const energy = (carry + move) * 50;
  const store = {};
  for (const r of RAW) store[r] = RAW_STOCK;
  sim.addRoom(ROOM, TERRAIN, [
    { type: "controller", x: 40, y: 40, owned: true, level: 8 },
    { type: "terminal", ...stamp.terminal, store },
    ...stamp.labs.map(spot => ({ type: "lab", ...spot })),
    { type: "spawn", name: "Spawn1", x: ORIGIN.x + 7, y: ORIGIN.y + 1, energy: 300 },
    ...Array.from({ length: Math.ceil(energy / 200) }, (_, i) => ({
      type: "extension", level: 8, x: 30 + (i % 6), y: 26 + 2 * Math.floor(i / 6), energy: 200
    }))
  ]);
  const body = [...Array(carry).fill("carry"), ...Array(move).fill("move")];
  sim.memoryData.lab = { target, batch, count, origin: ORIGIN, body };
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

module.exports = { labWorld, runLabs, ORIGIN };

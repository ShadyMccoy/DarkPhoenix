#!/usr/bin/env node
"use strict";

const C = require("@screeps/common/lib/constants");
const { FastSim } = require("../test/sim/fastSim");

const CHILD = "W0N0";
const LIFE = C.CREEP_LIFE_TIME;
const PRICE = { GH: 6, GH2O: 11, XGH2O: 15, LH: 3, LH2O: 6, XLH2O: 10 };
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (y === 0 || y === 49 ? "#" : x % 49 === 0 && (y < 20 || y > 30) ? "#" : ".")).join("")
);

const BOT = `module.exports.loop = () => {
  const { task, labId, storeId, targetId, sourceId, sip } = Memory;
  const target = Game.getObjectById(targetId);
  const lab = labId && Game.getObjectById(labId);
  for (const creep of Object.values(Game.creeps)) {
    if (lab && !creep.memory.boosted) {
      if (lab.boostCreep(creep) === OK) creep.memory.boosted = true;
      continue;
    }
    if (!target) continue;
    const range = creep.room.name === target.pos.roomName ? creep.pos.getRangeTo(target) : Infinity;
    if (task === "pioneer") {
      const source = Game.getObjectById(sourceId);
      if (creep.store.getUsedCapacity() === 0) creep.memory.build = false;
      if (creep.store.getFreeCapacity() === 0) creep.memory.build = true;
      const goal = creep.memory.build ? target : source;
      const reach = creep.memory.build ? 3 : 1;
      if (creep.room.name !== goal.pos.roomName || creep.pos.getRangeTo(goal) > reach) creep.moveTo(goal, { range: reach, reusePath: 50, maxRooms: 16 });
      else if (creep.memory.build) creep.build(target);
      else creep.harvest(source);
      continue;
    }
    const store = Game.getObjectById(storeId);
    if (range > 3 || !creep.pos.isNearTo(store)) creep.moveTo(store, { range: 1, reusePath: 50, maxRooms: 16 });
    else {
      if (!sip) creep.withdraw(store, RESOURCE_ENERGY);
      else if (creep.store.energy < 2 * sip) creep.withdraw(store, RESOURCE_ENERGY, Math.min(sip, store.store.energy));
      if (task === "upgrade") creep.upgradeController(target);
      else creep.build(target);
    }
  }
};`;

const body = (work, carry, move) => [...Array(move).fill("move"), ...Array(work).fill("work"), ...Array(carry).fill("carry")];
const costOf = parts => parts.reduce((sum, p) => sum + C.BODYPART_COST[p], 0);

function run({ task, parts, boost, rooms, supply, site = "terminal", ticks = LIFE, count = 1, sip = 0 }) {
  const sim = new FastSim({ botCode: BOT });
  const work = parts.filter(p => p === "work").length;
  for (let i = 0; i <= rooms; i++) {
    sim.addRoom(`W${i}N0`, TERRAIN, i > 0 ? (i === rooms ? [{ type: "controller", x: 40, y: 8, owned: true, level: 6 }] : []) : [
      { _id: "ctrl", type: "controller", x: 25, y: 12, owned: true, level: rooms === 0 ? 6 : 5 },
      { _id: "src", type: "source", x: 20, y: 25 },
      ...(task === "pioneer" ? [] : [{ _id: "box", type: "container", x: task === "upgrade" ? 25 : 27, y: task === "upgrade" ? 14 : 25, energy: 0, freezeDecay: true }]),
      ...(task === "upgrade" ? [] : [{ _id: "site", type: "constructionSite", x: 25, y: 25, structureType: site, name: "SpawnNew" }])
    ]);
  }
  const home = `W${rooms}N0`;
  const at = rooms === 0 ? { x: 35, y: 25 } : { x: 25, y: 25 };
  const store = boost ? { energy: 2000, [boost]: 3000 } : {};
  sim.addRoomObjects(home, [
    ...(boost ? [{ _id: "lab", type: "lab", x: at.x + 1, y: at.y + 2, store }] : []),
    ...Array.from({ length: count }, (_, i) => ({ type: "creep", name: `c${i}`, x: at.x + i, y: at.y + 1, body: parts, energy: 0 }))
  ]);
  Object.assign(sim.memoryData, { task, labId: boost ? "lab" : null, storeId: "box", targetId: task === "upgrade" ? "ctrl" : "site", sourceId: "src", sip });
  const o = sim.roomObjects;
  const start = o.ctrl.progress;
  let given = 0;
  let done = null;
  let built = 0;
  let first = null;
  for (let t = 1; t <= ticks; t++) {
    if (o.box) {
      const add = Math.min(supply, C.CONTAINER_CAPACITY - o.box.store.energy);
      o.box.store.energy += add;
      given += add;
    }
    sim.tick();
    if (o.site) built = o.site.progress;
    else if (done === null && task !== "upgrade") done = t;
    const points = task === "upgrade" ? o.ctrl.progress - start : built;
    if (first === null && points > 0) first = t;
    if (done) break;
  }
  if (sim.errors.length) throw new Error(sim.errors[0]);
  const points = task === "upgrade" ? o.ctrl.progress - start : done ? C.CONSTRUCTION_COST[site] : built;
  const spent = given - (o.box ? o.box.store.energy : 0) - Object.values(o).filter(x => x.type === "creep").reduce((s, c) => s + c.store.energy, 0);
  const extra = count * (costOf(parts) + (boost ? work * (C.LAB_BOOST_ENERGY + C.LAB_BOOST_MINERAL * PRICE[boost]) : 0));
  return { points, spent, all: points / (spent + extra), first, done };
}

const table = rows => console.table(rows);
const upgraders = [];
for (const [rooms, name] of [[0, "local"], [1, "lent, 1 room"], [2, "lent, 2 rooms"]]) {
  for (const boost of [null, "GH", "GH2O", "XGH2O"]) {
    const r = run({ task: "upgrade", parts: body(15, 2, 8), boost, rooms, supply: 15 });
    upgraders.push({ who: name, boost: boost || "-", startsAt: r.first, points: r.points, "points/energy": (r.points / r.spent).toFixed(2), "all costs in": r.all.toFixed(2) });
  }
}
console.log("Upgrader 15W2C8M, 15 energy a tick at the controller, one life");
table(upgraders);

const builders = [];
const BUILDERS = [
  ["10W, 50 e/t, full speed", body(10, 2, 6), 50, 0],
  ["10W, 10 e/t, sipping 10", body(10, 2, 6), 10, 10],
  ["10W, 5 e/t, sipping 5", body(10, 2, 6), 5, 5]
];
for (const [label, parts, supply, sip] of BUILDERS) {
  for (const boost of [null, "LH", "LH2O", "XLH2O"]) {
    const r = run({ task: "build", parts, boost, rooms: 1, supply, sip });
    builders.push({ who: label, boost: boost || "-", built: r.points, "energy in": r.spent, "ends at": r.done || "-", "built/energy": (r.points / r.spent).toFixed(2), "all costs in": r.all.toFixed(2) });
  }
}
console.log("Builder lent one room away, one life, terminal site of 100k");
table(builders);

const pioneers = [];
for (const boost of [null, "LH", "LH2O", "XLH2O"]) {
  const r = run({ task: "pioneer", parts: body(10, 10, 10), boost, rooms: 1, supply: 0, site: "spawn", count: 2, ticks: 3 * LIFE });
  pioneers.push({ boost: boost || "-", "first build": r.first, "spawn done at": r.done || `never, ${r.points}/15000` });
}
console.log("Two self-feeding 10W10C10M builders raise the first spawn of a new room, one room away");
table(pioneers);

/**
 * scripts/repro-link-backup.js — the smallest world where a source link backs up.
 *
 * No spawning, hauling or planner. One miner feeds a source link 26 tiles from
 * the controller link and one upgrader drains that link, both at 10 e/t. The
 * only variable is how long the upgrader stops, as it does between one dying
 * and its replacement arriving. The link fires as runLink in src/ops/ops.ts.
 *
 * Usage: node scripts/repro-link-backup.js
 */
"use strict";
const { FastSim } = require("../test/sim/fastSim");

const ROOM = "W0N0";
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);
const STOP_AT = 1000;
const TICKS = 2000;

const bot = gap => `
module.exports.loop = function () {
  const at = (x, y) => new RoomPosition(x, y, "${ROOM}").lookFor(LOOK_STRUCTURES)[0];
  const far = at(41, 36), ctrl = at(25, 10);
  const miner = Game.creeps.miner, up = Game.creeps.upgrader;
  if (miner.store.getFreeCapacity() <= 10 && far.store.getFreeCapacity("energy") > 0) miner.transfer(far, "energy");
  miner.harvest(miner.pos.findClosestByRange(FIND_SOURCES));

  const have = far.store.energy, free = ctrl.store.getFreeCapacity("energy");
  if (!far.cooldown && free > 0 && (have >= 800 || (free < 800 && have >= free && free >= 400)))
    far.transferEnergy(ctrl, Math.min(have, free));

  if (Memory.start === undefined) Memory.start = Game.time;
  const t = Game.time - Memory.start;
  if (t >= ${STOP_AT} && t < ${STOP_AT + gap}) return;
  if (up.store.energy <= 20) up.withdraw(ctrl, "energy");
  up.upgradeController(up.room.controller);
};`;

const parts = o => Object.entries(o).flatMap(([type, n]) => Array(n).fill(type));
const creep = (name, x, y, body) => ({ type: "creep", name, x, y, body: parts(body), ttl: 100000 });

function run(gap) {
  const sim = new FastSim({ botCode: bot(gap), logConsole: false, audit: true });
  sim.addRoom(ROOM, TERRAIN, [
    { type: "controller", x: 25, y: 8, owned: true, level: 7, progress: 0 },
    { type: "source", x: 43, y: 36 },
    { type: "link", x: 41, y: 36 },
    { type: "link", x: 25, y: 10 },
    creep("miner", 42, 36, { work: 5, carry: 1, move: 1 }),
    creep("upgrader", 24, 10, { work: 10, carry: 1, move: 1 })
  ]);
  sim.run(STOP_AT);
  sim.resetAudit(ROOM);
  let full = 0;
  let peak = 0;
  for (let i = 0; i < TICKS; i++) {
    sim.tick();
    const objs = Object.values(sim.roomObjects);
    if (objs.some(o => o.type === "link" && o.x === 41 && o.store.energy >= 800)) full++;
    peak = Math.max(peak, objs.filter(o => o.type === "energy").reduce((s, o) => s + o.energy, 0));
  }
  if (sim.errors.length) throw sim.errors[0];
  const a = sim.getEnergyAudit(ROOM);
  return { full, peak, lost: a.pileDecay, up: a.upgraded };
}

console.log("upgrader stops | far link full | biggest pile | energy rotted | upgraded in 2000t");
for (const gap of [0, 50, 100, 150, 200, 300, 500]) {
  const r = run(gap);
  console.log(
    `${String(gap).padStart(8)} ticks | ${String(r.full).padStart(7)} ticks | ${String(r.peak).padStart(12)} | ${String(r.lost).padStart(13)} | ${r.up}`
  );
}

/**
 * scripts/repro-link-bank.js — repro-link-backup.js with a core bank added.
 *
 * far link -> core link -> tender -> storage, and back out to the controller
 * link when it is low. The tender has no MOVE and never leaves its post.
 *
 * Usage: node scripts/repro-link-bank.js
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
  const far = at(41, 36), core = at(31, 23), ctrl = at(25, 10), bank = at(29, 25);
  const miner = Game.creeps.miner, up = Game.creeps.upgrader, tender = Game.creeps.tender;
  if (miner.store.getFreeCapacity() <= 10 && far.store.getFreeCapacity("energy") > 0) miner.transfer(far, "energy");
  miner.harvest(miner.pos.findClosestByRange(FIND_SOURCES));

  const fire = (from, to) => {
    const have = from.store.energy, free = to.store.getFreeCapacity("energy");
    if (!from.cooldown && free > 0 && (have >= 800 || (free < 800 && have >= free && free >= 400)))
      from.transferEnergy(to, Math.min(have, free));
  };

  const feed = ctrl.store.energy < 400;
  const carried = tender.store.energy, room = tender.store.getFreeCapacity();
  if (feed) {
    if (core.store.energy < 800 && room > 0) tender.withdraw(bank, "energy");
    if (carried > 0 && core.store.getFreeCapacity("energy") > 0) tender.transfer(core, "energy");
    fire(core, ctrl);
  } else {
    if (core.store.energy > 0 && room > 0) tender.withdraw(core, "energy");
    if (carried > 0) tender.transfer(bank, "energy");
  }
  fire(far, core);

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
    { type: "link", x: 31, y: 23 },
    { type: "link", x: 25, y: 10 },
    { type: "storage", x: 29, y: 25, energy: 10000 },
    creep("miner", 42, 36, { work: 5, carry: 1, move: 1 }),
    creep("tender", 30, 24, { carry: 16 }),
    creep("upgrader", 24, 10, { work: 10, carry: 1, move: 1 })
  ]);
  sim.run(STOP_AT);
  sim.resetAudit(ROOM);
  let full = 0;
  let peak = 0;
  const bankNow = () => Object.values(sim.roomObjects).find(o => o.type === "storage").store.energy;
  const start = bankNow();
  let top = start;
  let low = start;
  for (let i = 0; i < TICKS; i++) {
    sim.tick();
    const objs = Object.values(sim.roomObjects);
    if (objs.some(o => o.type === "link" && o.x === 41 && o.store.energy >= 800)) full++;
    peak = Math.max(peak, objs.filter(o => o.type === "energy").reduce((s, o) => s + o.energy, 0));
    top = Math.max(top, bankNow());
    low = Math.min(low, bankNow());
  }
  if (sim.errors.length) throw sim.errors[0];
  const a = sim.getEnergyAudit(ROOM);
  return { full, peak, lost: a.pileDecay, up: a.upgraded, start, top, low, end: bankNow() };
}

console.log("upgrader stops | far link full | energy rotted | upgraded in 2000t | bank start/low/high/end");
for (const gap of [0, 50, 100, 200, 500, 1000]) {
  const r = run(gap);
  console.log(
    `${String(gap).padStart(8)} ticks | ${String(r.full).padStart(7)} ticks | ${String(r.lost).padStart(13)} | ${String(r.up).padStart(17)} | ${r.start}/${r.low}/${r.top}/${r.end}`
  );
}

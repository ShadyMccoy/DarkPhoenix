/**
 * A bank float the bot does not know about, and the reasons a spawn waits.
 *
 * `lendFloat` stands in for a bank that keeps `size` energy back for bodies: a filler standing at an empty bank
 * may still load, and the loan is paid back from what reaches the bank next, before anyone else can take it.
 * No energy is made: `debt` never passes `size`, and that is what the float would have cost to save up.
 */
"use strict";

const near = (a, b, n) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= n;
const energyOf = o => (o.store && o.store.energy) || 0;
const byRoom = (sim, room) => Object.values(sim.roomObjects).filter(o => o && o.room === room);
const isFiller = (sim, o) =>
  o.type === "creep" && !o.spawning && ((sim.memoryData.creeps[o.name] || {}).job || "").startsWith("fill:");
const isStore = o => (o.type === "spawn" || o.type === "extension") && !o.off;

/** Call before each tick. `loan` is `{ debt: 0 }`, kept by the caller for one room. */
function lendFloat(sim, room, size, loan) {
  if (!(size > 0)) return;
  const objects = byRoom(sim, room);
  const bank = objects.find(o => o.type === "storage");
  if (!bank) return;
  const paid = Math.min(loan.debt, energyOf(bank));
  bank.store.energy = energyOf(bank) - paid;
  loan.debt -= paid;
  if (energyOf(bank) > 0) return;
  let short = objects.filter(isStore).reduce((n, o) => n + o.storeCapacityResource.energy - energyOf(o), 0);
  for (const f of objects.filter(o => isFiller(sim, o))) short -= energyOf(f);
  for (const f of objects.filter(o => isFiller(sim, o) && near(o, bank, 1))) {
    const lent = Math.max(0, Math.min(short, f.storeCapacity - energyOf(f), size - loan.debt));
    f.store.energy = energyOf(f) + lent;
    loan.debt += lent;
    short -= lent;
  }
}

/**
 * Call after each tick. Why the room's idle spawn is not building:
 *   "empty"    it is short, and bank and fillers together cannot make up the difference
 *   "carrying" it is short, and they can: the energy has yet to be carried over
 *   "saving"   it has the energy, and the queue keeps it for a body that matters more
 *   null       every spawn is busy, or nothing is wanted
 */
function whyWaiting(sim, room) {
  const pick = (sim.memoryData.opsSpawn || {})[room];
  if (!pick || pick.ready || pick.tick < sim.gameTime - 1) return null;
  const objects = byRoom(sim, room);
  if (!objects.some(o => o.type === "spawn" && !o.off && !o.spawning)) return null;
  const wanted = pick.queue.find(q => q.id === pick.order) || pick.queue[0];
  if (!wanted) return null;
  const has = objects.filter(isStore).reduce((n, o) => n + energyOf(o), 0);
  if (has >= wanted.cost) return "saving";
  const bank = objects.find(o => o.type === "storage");
  const piles = objects.filter(o => o.type === "energy" && bank && near(o, bank, 2)).reduce((n, o) => n + (o.energy || 0), 0);
  const carried = objects.filter(o => isFiller(sim, o)).reduce((n, o) => n + energyOf(o), 0);
  return (bank ? energyOf(bank) : 0) + piles + carried < wanted.cost - has ? "empty" : "carrying";
}

module.exports = { lendFloat, whyWaiting };

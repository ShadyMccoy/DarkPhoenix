/**
 * Bank-adjusted profit scoring for swarm efficiency evaluation.
 *
 *   Profit = dCP + Built + bankCredit(bankStart, bankEnd, rcl)
 *
 * Drawdowns (bankEnd < bankStart) are deducted 100% so liquidating prior
 * savings never inflates efficiency. Modest buildups up to a healthy working
 * float B_cap = max(2000, 2 * energyCapacityAvailable) receive 100% credit so
 * buffering does not penalize profit; hoarding beyond B_cap at RCL < 8 gets 0
 * credit. At RCL 8 (15 cp/t controller cap), all banked surplus counts.
 */
"use strict";

const RCL_ENERGY_CAP = { 1: 300, 2: 550, 3: 800, 4: 1300, 5: 1800, 6: 2300, 7: 5600, 8: 12900 };

/** Energy in the home room's colony bank: Storage if present, else core containers within range 3 of spawn. */
function bankEnergyOf(roomObjects, home) {
  const objs = Array.isArray(roomObjects) ? roomObjects : Object.values(roomObjects || {});
  let storage = 0;
  let hasStorage = false;
  let spawn = null;
  for (const o of objs) {
    if (!o || o.room !== home) continue;
    if (o.type === "spawn" && !spawn) spawn = o;
    if (o.type === "storage") {
      hasStorage = true;
      storage += o.store?.energy || 0;
    }
  }
  if (hasStorage) return storage;
  if (!spawn) return 0;
  let bank = 0;
  for (const o of objs) {
    if (!o || o.room !== home || o.type !== "container") continue;
    if (Math.max(Math.abs(o.x - spawn.x), Math.abs(o.y - spawn.y)) <= 3) bank += o.store?.energy || 0;
  }
  return bank;
}

/** Healthy working-float cap for the home bank at a given RCL. */
function bankCap(rcl = 1) {
  if (rcl >= 8) return Infinity;
  return Math.max(2000, 2 * (RCL_ENERGY_CAP[rcl] || 300));
}

/** Net bank contribution to profit: 100% deduction on drawdown, capped credit on buildup (uncapped at RCL8). */
function bankCredit(bankStart, bankEnd, rcl = 1) {
  const b0 = bankStart || 0;
  const b1 = bankEnd || 0;
  if (rcl >= 8) return b1 - b0;
  const cap = bankCap(rcl);
  return Math.min(b1, Math.max(b0, cap)) - b0;
}

/** Total bank-adjusted profit over a window. */
function profitScore({ cp = 0, built = 0, bankStart = 0, bankEnd = 0, rcl = 1 }) {
  return cp + built + bankCredit(bankStart, bankEnd, rcl);
}

module.exports = { RCL_ENERGY_CAP, bankEnergyOf, bankCap, bankCredit, profitScore };

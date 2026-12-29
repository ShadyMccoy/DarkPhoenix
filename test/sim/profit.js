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

/** Default shadow price of 1 deterministic intentCpu (0.2 CPU per non-free intent) in energy-equivalents. */
const DEFAULT_CPU_PRICE = 3.0;
const CPU_PRICE_GRID = [0, 3, 6];
const RAW_MINERAL_CREDIT_CAP = 50000;
const RAW_MINERALS = new Set(["H", "O", "U", "L", "K", "Z", "X"]);

/**
 * Shadow price sheet (energy-equivalents per unit) so energy, minerals, compounds,
 * and deterministic CPU can be compared on one unified scale.
 */
const RESOURCE_PRICES = {
  energy: 1.0,
  H: 1.5,
  O: 1.5,
  U: 1.5,
  L: 1.5,
  K: 1.5,
  Z: 1.5,
  X: 4.0,
  OH: 4.0,
  ZK: 4.0,
  UL: 4.0,
  G: 8.0,
  GH: 6.0,
  GH2O: 12.0,
  XGH2O: 22.0
};

function resourcePrice(resourceType) {
  if (RESOURCE_PRICES[resourceType] != null) return RESOURCE_PRICES[resourceType];
  if (!resourceType || resourceType === "energy") return 1.0;
  if (resourceType.startsWith("X") && resourceType.length >= 4) return 15.0;
  if (resourceType.includes("2O")) return 8.0;
  return 3.0;
}

/** Sum non-energy resource stock across home Storage, Terminal, and Labs. */
function nonEnergyStockOf(roomObjects, home) {
  const objs = Array.isArray(roomObjects) ? roomObjects : Object.values(roomObjects || {});
  const stock = {};
  for (const o of objs) {
    if (!o || o.room !== home) continue;
    if (o.type !== "storage" && o.type !== "terminal" && o.type !== "lab") continue;
    for (const [res, amt] of Object.entries(o.store || {})) {
      if (res === "energy" || !amt) continue;
      stock[res] = (stock[res] || 0) + amt;
    }
  }
  return stock;
}

/**
 * Net energy-equivalent credit for non-energy stock changes over a window.
 * Drawdowns deduct 100%; raw mineral buildups cap at RAW_MINERAL_CREDIT_CAP to prevent hoarding mirages.
 */
function resourceCredit(stockStart = {}, stockEnd = {}) {
  const keys = new Set([...Object.keys(stockStart || {}), ...Object.keys(stockEnd || {})]);
  let total = 0;
  for (const res of keys) {
    if (res === "energy") continue;
    const s0 = stockStart[res] || 0;
    const s1 = stockEnd[res] || 0;
    const effEnd = RAW_MINERALS.has(res) ? Math.min(s1, Math.max(s0, RAW_MINERAL_CREDIT_CAP)) : s1;
    total += (effEnd - s0) * resourcePrice(res);
  }
  return total;
}

/** Net energy-equivalent throughput per tick after crediting construction and pricing intentCpu and non-energy goods. */
function netValuePerTick({
  cpSust = 0,
  builtPerTick = 0,
  mineralCreditPerTick = 0,
  intentCpuPerTick = 0,
  cpuPrice = DEFAULT_CPU_PRICE
}) {
  return cpSust + builtPerTick + mineralCreditPerTick - cpuPrice * intentCpuPerTick;
}

/** Evaluate netValuePerTick across a grid of CPU shadow prices (zero extra sim cost). */
function cpuSensitivity(
  { cpSust = 0, builtPerTick = 0, mineralCreditPerTick = 0, intentCpuPerTick = 0 },
  prices = CPU_PRICE_GRID
) {
  const out = {};
  for (const p of prices) {
    out[p] = Number(netValuePerTick({ cpSust, builtPerTick, mineralCreditPerTick, intentCpuPerTick, cpuPrice: p }).toFixed(2));
  }
  return out;
}

/** Return sorted metadata for all rooms owned by `userId`. */
function ownedRoomsOf(roomObjects, userId = "bot") {
  const objs = Array.isArray(roomObjects) ? roomObjects : Object.values(roomObjects || {});
  const byRoom = new Map();
  for (const o of objs) {
    if (!o || !o.room) continue;
    if (o.type === "controller" && o.user === userId) {
      byRoom.set(o.room, {
        room: o.room,
        level: o.level || 0,
        progress: o.progress || 0,
        spawns: 0,
        extensions: 0,
        links: 0,
        hasStorage: false,
        hasTerminal: false,
        storageEnergy: 0,
        terminalEnergy: 0
      });
    }
  }
  for (const o of objs) {
    if (!o || !o.room) continue;
    const entry = byRoom.get(o.room);
    if (!entry) continue;
    if (o.type === "spawn") entry.spawns += 1;
    else if (o.type === "extension") entry.extensions += 1;
    else if (o.type === "link") entry.links += 1;
    else if (o.type === "storage") {
      entry.hasStorage = true;
      entry.storageEnergy += (o.store && o.store.energy) || 0;
    } else if (o.type === "terminal") {
      entry.hasTerminal = true;
      entry.terminalEnergy += (o.store && o.store.energy) || 0;
    }
  }
  return [...byRoom.values()].sort((a, b) => a.room.localeCompare(b.room));
}

/**
 * Total banked energy across ALL owned rooms (Storage + Terminal, or core containers before Storage).
 * Summing across all owned rooms makes inter-room terminal transfers net-zero except for real transfer tax.
 */
function colonyBankEnergyOf(roomObjects, userId = "bot") {
  const objs = Array.isArray(roomObjects) ? roomObjects : Object.values(roomObjects || {});
  const owned = ownedRoomsOf(objs, userId);
  let total = 0;
  for (const r of owned) {
    total += bankEnergyOf(objs, r.room) + r.terminalEnergy;
  }
  return total;
}

/** Sum non-energy resource stock across Storage, Terminal, and Labs of ALL owned rooms. */
function colonyNonEnergyStockOf(roomObjects, userId = "bot") {
  const objs = Array.isArray(roomObjects) ? roomObjects : Object.values(roomObjects || {});
  const ownedSet = new Set(ownedRoomsOf(objs, userId).map(r => r.room));
  const stock = {};
  for (const o of objs) {
    if (!o || !ownedSet.has(o.room)) continue;
    if (o.type !== "storage" && o.type !== "terminal" && o.type !== "lab") continue;
    for (const [res, amt] of Object.entries(o.store || {})) {
      if (res === "energy" || !amt) continue;
      stock[res] = (stock[res] || 0) + amt;
    }
  }
  return stock;
}

/**
 * Anti-mirage colony sustainable GCL/t rate over a steady window.
 * Drawdowns deduct 100%; hoarding surplus in RCL 8 storage earns 0 credit whenever any owned room
 * is < RCL 8 or expansion rooms remain available (forcing coordination instead of hoarding).
 */
function colonySustainableGclRate({ gclRate = 0, bufDeltaRate = 0, allRoomsRcl8AndSaturated = false }) {
  if (allRoomsRcl8AndSaturated) return gclRate + Math.max(0, bufDeltaRate);
  return gclRate + Math.min(0, bufDeltaRate);
}

/**
 * Default planner & training weight on RCL 8 controller points relative to < RCL 8 controller points (1.0).
 * Discounting capped RCL 8 GCL points (e.g. 0.5 vs 1.0) teaches both the multi-room planner and
 * training benchmarks to funnel surplus energy, pioneers, remotes, and CPU into growing < RCL 8 rooms
 * even across terminal transfer tax or cross-room walk overhead.
 */
const DEFAULT_RCL8_CP_WEIGHT = 0.5;

/**
 * Split total account GCL progress into < RCL 8 room progression (`subRcl8Cp`, from per-room controller
 * progress audits) and capped RCL 8 GCL-only points (`rcl8Cp`).
 */
function splitColonyGcl({ gclDelta = 0, rclCpDelta = 0 }) {
  const total = Math.max(0, gclDelta);
  const subRcl8Cp = Math.max(0, Math.min(total, rclCpDelta));
  const rcl8Cp = Math.max(0, total - subRcl8Cp);
  return { subRcl8Cp, rcl8Cp };
}

/**
 * Weighted colony control points: 1.0 per < RCL 8 CP + `rcl8CpWeight` (default 0.5) per RCL 8 CP.
 * At `rcl8CpWeight = 1.0`, reduces identically to `gclDelta`.
 */
function colonyWeightedGcl({ gclDelta = 0, rclCpDelta = 0, rcl8CpWeight = DEFAULT_RCL8_CP_WEIGHT }) {
  const { subRcl8Cp, rcl8Cp } = splitColonyGcl({ gclDelta, rclCpDelta });
  return subRcl8Cp + rcl8CpWeight * rcl8Cp;
}

/** Total CPU-net colony GCL value over a window: energy taken out of the banks is charged in full, energy put in earns nothing. */
function colonyNetGcl({ gclDelta = 0, built = 0, mineralCredit = 0, bankDelta = 0, intentCpu = 0, cpuPrice = DEFAULT_CPU_PRICE }) {
  return gclDelta + built + mineralCredit + Math.min(0, bankDelta) - cpuPrice * intentCpu;
}

/** Total CPU-net weighted colony score (valuing < RCL 8 CP at 1.0 and RCL 8 CP at `rcl8CpWeight`). */
function colonyNetWeightedGcl({
  gclDelta = 0,
  rclCpDelta = 0,
  rcl8CpWeight = DEFAULT_RCL8_CP_WEIGHT,
  built = 0,
  mineralCredit = 0,
  bankDelta = 0,
  intentCpu = 0,
  cpuPrice = DEFAULT_CPU_PRICE
}) {
  return (
    colonyWeightedGcl({ gclDelta, rclCpDelta, rcl8CpWeight }) + built + mineralCredit + Math.min(0, bankDelta) - cpuPrice * intentCpu
  );
}

/** Evaluate colonyNetGcl (total and per-tick) across the standard CPU shadow price grid. */
function colonyGclSensitivity(
  { gclDelta = 0, built = 0, mineralCredit = 0, bankDelta = 0, intentCpu = 0, ticks = 1 },
  prices = CPU_PRICE_GRID
) {
  const denom = Math.max(1, ticks);
  const total = {};
  const perTick = {};
  for (const p of prices) {
    const net = colonyNetGcl({ gclDelta, built, mineralCredit, bankDelta, intentCpu, cpuPrice: p });
    total[p] = Math.round(net);
    perTick[p] = Number((net / denom).toFixed(2));
  }
  return { total, perTick };
}

/** Evaluate colonyNetWeightedGcl (total and per-tick) across the standard CPU shadow price grid. */
function colonyWeightedSensitivity(
  {
    gclDelta = 0,
    rclCpDelta = 0,
    rcl8CpWeight = DEFAULT_RCL8_CP_WEIGHT,
    built = 0,
    mineralCredit = 0,
    bankDelta = 0,
    intentCpu = 0,
    ticks = 1
  },
  prices = CPU_PRICE_GRID
) {
  const denom = Math.max(1, ticks);
  const total = {};
  const perTick = {};
  for (const p of prices) {
    const net = colonyNetWeightedGcl({ gclDelta, rclCpDelta, rcl8CpWeight, built, mineralCredit, bankDelta, intentCpu, cpuPrice: p });
    total[p] = Math.round(net);
    perTick[p] = Number((net / denom).toFixed(2));
  }
  return { total, perTick };
}

module.exports = {
  RCL_ENERGY_CAP,
  DEFAULT_CPU_PRICE,
  DEFAULT_RCL8_CP_WEIGHT,
  CPU_PRICE_GRID,
  RAW_MINERAL_CREDIT_CAP,
  RESOURCE_PRICES,
  bankEnergyOf,
  bankCap,
  bankCredit,
  profitScore,
  resourcePrice,
  nonEnergyStockOf,
  resourceCredit,
  netValuePerTick,
  cpuSensitivity,
  ownedRoomsOf,
  colonyBankEnergyOf,
  colonyNonEnergyStockOf,
  colonySustainableGclRate,
  splitColonyGcl,
  colonyWeightedGcl,
  colonyNetGcl,
  colonyNetWeightedGcl,
  colonyGclSensitivity,
  colonyWeightedSensitivity
};

#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSync } = require("esbuild");
const C = require("@screeps/common/lib/constants");
Object.assign(global, C);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pool-boost-"));
const outfile = path.join(dir, "trade.js");
buildSync({ entryPoints: [path.join(__dirname, "../src/ops/trade.ts")], bundle: true, platform: "node", format: "cjs", outfile });
const { labTicks } = require(outfile);
fs.rmSync(dir, { recursive: true });

const STEP = 200;
const LIFE = C.CREEP_LIFE_TIME;
const PRICE = { GH: 6, GH2O: 11, XGH2O: 15 };
const START_LEVEL = 4;
const START_TICK = 30000;
const BUILD = { 5: 45000, 6: 35000, 7: 55000, 8: 0 };
const LABS = { 6: 3, 7: 6, 8: 10 };
const LAB_BILL = { 6: C.CONSTRUCTION_COST.terminal + 3 * C.CONSTRUCTION_COST.lab, 7: 3 * C.CONSTRUCTION_COST.lab, 8: 4 * C.CONSTRUCTION_COST.lab };
const LENT_LIFE = 0.93;
const MARKS = [100000, 200000, 400000];

const boostedParts = {};
for (const good of Object.keys(PRICE)) {
  boostedParts[good] = {};
  for (const n of [3, 6, 10]) boostedParts[good][n] = (1000 / labTicks(good, 1000, {}, n)) * (LIFE / C.LAB_BOOST_MINERAL);
}

function bestBoost(labs, burn, price) {
  let best = { gain: 0, cost: 0, good: null };
  for (const good of Object.keys(PRICE)) {
    if (!boostedParts[good][labs]) continue;
    const parts = Math.min(burn, boostedParts[good][labs]);
    const factor = C.BOOSTS.work[good].upgradeController - 1;
    const cost = (parts * (C.LAB_BOOST_MINERAL * PRICE[good] * price + C.LAB_BOOST_ENERGY)) / LIFE;
    const gain = parts * factor * (1 - cost / Math.max(burn, 1));
    if (gain - cost > best.gain - best.cost) best = { gain, cost, good };
  }
  return best;
}

/** Free minerals: the best mix of the three, or with `ready` as much XGH2O as we can use and no reactions. */
function freeBoost(labs, burn, ready) {
  const energy = C.LAB_BOOST_ENERGY / LIFE;
  if (ready) return { gain: burn - burn * energy, cost: burn * energy, share: 1 };
  const goods = Object.keys(PRICE);
  const STEPS = 40;
  let best = { gain: 0, cost: 0, share: 0 };
  for (let i = 0; i <= STEPS; i++) {
    for (let j = 0; i + j <= STEPS; j++) {
      const parts = [i, j, STEPS - i - j].map((n, g) => (n / STEPS) * boostedParts[goods[g]][labs]);
      const all = parts.reduce((a, b) => a + b, 0);
      const fits = Math.min(1, burn / all);
      const gain = fits * parts.reduce((sum, n, g) => sum + n * (C.BOOSTS.work[goods[g]].upgradeController - 1), 0);
      const cost = fits * all * energy;
      if (gain - cost > best.gain - best.cost) best = { gain, cost, share: (fits * all) / burn };
    }
  }
  return best;
}

/**
 * One race: sources in each room, energy a source leaves to upgrade with, the share lost on the way to another
 * room, how far everyone pools into the first room, and which rooms have labs.
 */
function race({ sources, perSource, loss = 0.15, poolTo = 0, labs = "none", labLevel = 6, price = 1, burnCap = 100, free = null }) {
  const rooms = sources.map(n => ({ income: n * perSource, level: START_LEVEL, left: C.CONTROLLER_LEVELS[START_LEVEL], bill: 0, labs: 0 }));
  const hub = rooms[0];
  const hit = {};
  const at = {};
  let total = 0;
  let t = START_TICK;
  while (rooms.some(r => r.level < 8) && t < 2e7) {
    const climbing = rooms.filter(r => r.level < 8);
    const pooling = hub.level < poolTo || (poolTo > 0 && hub.level === poolTo && hub.bill > 0);
    for (const r of rooms) r.gets = 0;
    const lowest = climbing.reduce((a, b) => (b.level < a.level || (b.level === a.level && b.left > a.left) ? b : a));
    for (const r of rooms) {
      const to = pooling ? hub : r.level < 8 || r.bill > 0 ? r : lowest;
      const room = burnCap - to.gets;
      const sent = Math.min(r.income, to === r ? Infinity : room / (1 - loss));
      to.gets += to === r ? sent : sent * (1 - loss);
      if (to !== r && r.level < 8) r.gets += r.income - sent;
    }
    for (const r of rooms) {
      r.burn = 0;
      if (r.bill > 0) r.bill -= r.gets * STEP;
      else {
        if (r.nextLabs) [r.labs, r.nextLabs] = [r.nextLabs, 0];
        if (r.level < 8) r.burn = r.gets;
      }
      r.free = r.burn;
      r.points = r.burn;
    }
    for (const r of rooms.filter(x => x.labs)) {
      const lends = labs === "hub" || labs === "both";
      const reach = lends ? rooms.reduce((s, x) => s + x.free, 0) : r.free;
      if (reach <= 0) continue;
      const own = Math.min(1, r.free / reach);
      const life = own + (1 - own) * LENT_LIFE;
      const { gain, cost, good, share } = free ? freeBoost(r.labs, reach, free === "ready") : bestBoost(r.labs, reach, price);
      const net = gain * life - cost;
      const used = share ?? Math.min(1, boostedParts[good || "GH"][r.labs] / reach);
      for (const x of lends ? rooms : [r]) {
        x.points += (net * x.free) / reach;
        x.free *= 1 - used;
      }
    }
    total += climbing.reduce((sum, r) => sum + r.points, 0) * STEP;
    for (const mark of MARKS) if (t < mark) at[mark] = total;
    for (const r of climbing) {
      r.left -= r.points * STEP;
      if (r.left > 0) continue;
      r.level++;
      const key = `L${r.level}`;
      hit[key] = hit[key] || t;
      r.bill = BUILD[r.level];
      const mayBuild = labs === "each" || labs === "both" ? r.level >= labLevel : labs === "hub" && r === hub && r.level >= labLevel;
      const useful = r.level < 8 || (r === hub && labs !== "each");
      if (mayBuild && useful && LABS[r.level]) {
        for (let l = 6; l <= r.level; l++) if (LABS[l] > (r.labs || r.nextLabs || 0)) r.bill += LAB_BILL[l];
        r.nextLabs = LABS[r.level];
      }
      r.left = r.level < 8 ? C.CONTROLLER_LEVELS[r.level] + r.left : 0;
    }
    t += STEP;
  }
  return { ticks: t, first6: hit.L6, first7: hit.L7, at };
}

console.log("WORK parts kept boosted, by labs, all steps made from raw minerals");
console.table(Object.fromEntries(Object.entries(boostedParts).map(([g, by]) => [g, Object.fromEntries(Object.entries(by).map(([n, v]) => [`${n} labs`, +v.toFixed(1)]))])));

const k = x => Math.round(x / 1000);
const PLANS = [
  ["even, no labs", {}],
  ["even, each room its own labs", { labs: "each" }],
  ["even, first room lends", { labs: "hub" }],
  ["pool to 6, lend, then all have labs", { labs: "both", poolTo: 6 }],
  ["pool to 7, lend, then all have labs", { labs: "both", poolTo: 7 }],
  ["pool to 6, then lend", { labs: "hub", poolTo: 6 }],
  ["pool to 7, then lend", { labs: "hub", poolTo: 7 }],
  ["pool to 8, then lend", { labs: "hub", poolTo: 8 }],
  ["pool to 6, no labs", { poolTo: 6 }],
  ["pool to 7, no labs", { poolTo: 7 }]
];
const sweep = (title, base, plans = PLANS) => {
  const none = race(base).ticks;
  console.log(`\n${title}`);
  console.table(plans.map(([plan, opts]) => {
    const r = race({ ...base, ...opts });
    return { plan, "first L6 (k)": k(r.first6), "first L7 (k)": k(r.first7), ...Object.fromEntries(MARKS.map(m => [`Mpts by ${k(m)}k`, +(r.at[m] / 1e6).toFixed(2)])), "all L8 (k)": k(r.ticks), "vs no labs": `${((100 * (r.ticks - none)) / none).toFixed(0)}%` };
  }));
};

const RACE = { sources: [2, 2, 2, 1], perSource: 7.9 };
sweep("2x2 race, 7 sources, minerals at market price", RACE);
sweep("2x2 race, free raw minerals, the best mix of boosts", { ...RACE, free: "raw" });
sweep("2x2 race, free XGH2O, ready made", { ...RACE, free: "ready" });
sweep("Nine rooms, 14 sources", { sources: [2, 2, 2, 2, 2, 1, 1, 1, 1], perSource: 7.9 });

console.log("\n2x2 race, all rooms level 8 (k ticks), by what minerals cost against docs/MARKET.md and what a haul loses");
const row = opts => Object.fromEntries([0, 1, 1.5, 2, 3].map(price => [`x${price}`, k(race({ ...RACE, ...opts, price }).ticks)]));
console.table({
  "no labs": row({}),
  "even, own labs": row({ labs: "each" }),
  "pool to 6, lend, all labs": row({ labs: "both", poolTo: 6 }),
  "same, hauls lose 30%": row({ labs: "both", poolTo: 6, loss: 0.3 }),
  "no labs, hauls lose 30%": row({ loss: 0.3 })
});

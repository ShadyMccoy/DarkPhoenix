#!/usr/bin/env node
/**
 * Run the worth calculation of src/ops/trade.ts over the saved order books. Trades nothing.
 *
 *   node scripts/market-replay.js [room]
 *
 * The bid for each ingredient is chosen on the first 60% of the time saved and judged on the rest. A bid is
 * taken to win SHARE of the units really sold into bids at its price or less. That share is a guess.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
require("../test/register-esbuild.js");
Object.assign(global, require("@screeps/common/lib/constants"));
const { boostWorth, creditRate, energyBidNet, gainOf, ingredientWorth } = require("../src/ops/trade.ts");
const { median, shipShare } = require("../src/ops/worth.ts");

const DIR = path.resolve(__dirname, "..", "records", "market");
const HOME = process.argv[2] || "W8S26";
const SHARE = 0.25;
const WORLD = 182;
/** Units a day for 17 WORK of upgraders, 9 on GH2O and 8 on GH. */
const NEED = { H: 10300, O: 3700, U: 6700, L: 6700, K: 6700 };
const GH2O = { H: 2, O: 1, U: 1, L: 1, K: 1, Z: 1 };

const spot = room => {
  const [, ew, x, ns, y] = /^([WE])(\d+)([NS])(\d+)$/.exec(room);
  return [ew === "W" ? -x - 1 : +x, ns === "N" ? -y - 1 : +y];
};
const range = room => {
  const home = spot(HOME);
  return Math.max(...spot(room).map((v, i) => Math.min(Math.abs(v - home[i]), WORLD - Math.abs(v - home[i]))));
};

const shots = fs
  .readdirSync(DIR)
  .filter(f => f.endsWith(".json.gz"))
  .sort()
  .map(f => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, f)))));
const open = (shot, good, type) =>
  shot.orders[good]
    .filter(o => o.type === type && o.roomName && o.amount >= 1000)
    .map(o => ({ price: o.price, range: range(o.roomName) }));

const nets = shots.map(s => energyBidNet(open(s, "energy", "buy")));
const soldAt = median(nets);
const credit = creditRate(0, 1, soldAt, 1.05 * median(shots[shots.length - 1].history.energy.map(d => d.avgPrice)));
console.log(`${shots.length} saves, ${shots[0].time} to ${shots[shots.length - 1].time}`);
console.log(`credits per energy sold: middle ${soldAt.toFixed(1)}, from ${Math.min(...nets).toFixed(1)} to ${Math.max(...nets).toFixed(1)}`);

/** Units sold into bids between saves of a good. Prices under 2% of usual are taken for gifts between accounts. */
function sold(good) {
  const seen = shots.filter(s => s.orders[good]);
  const usual = median(seen[seen.length - 1].history[good].map(d => d.avgPrice));
  const out = [];
  for (let i = 1; i < seen.length; i++) {
    const now = new Map(seen[i].orders[good].map(o => [o._id, o]));
    for (const was of seen[i - 1].orders[good]) {
      const is = now.get(was._id);
      const units = is ? was.remainingAmount - is.remainingAmount : 0;
      if (was.type === "buy" && units > 0 && was.price >= 0.02 * usual) out.push({ at: Date.parse(seen[i].time), price: was.price, units });
    }
  }
  return { out, from: Date.parse(seen[0].time), to: Date.parse(seen[seen.length - 1].time), seen };
}
const perDay = (trades, price, from, to) =>
  (trades.filter(t => t.at > from && t.at <= to && t.price <= price).reduce((n, t) => n + t.units, 0) * SHARE * 864e5) / (to - from);

const rows = {};
const costs = { Z: 0 };
for (const good of Object.keys(NEED)) {
  const { out, from, to, seen } = sold(good);
  const cut = from + 0.6 * (to - from);
  const prices = [...new Set(out.filter(t => t.at <= cut).map(t => t.price))].sort((a, b) => a - b);
  const bid = prices.find(p => perDay(out, p, from, cut) >= NEED[good]) ?? prices[prices.length - 1];
  const asks = seen.map(s => Math.min(...open(s, good, "sell").map(o => o.price * credit + shipShare(o.range))));
  if (bid === undefined) continue;
  costs[good] = bid * credit * 1.05;
  rows[good] = {
    "need/day": NEED[good],
    bid: +bid.toFixed(1),
    "filled/day before": Math.round(perDay(out, bid, from, cut)),
    "filled/day after": Math.round(perDay(out, bid, cut, to)),
    "cost by bid": +costs[good].toFixed(2),
    "cost by offer": +median(asks.filter(Number.isFinite)).toFixed(2)
  };
}
const product = boostWorth(BOOSTS.work.GH2O.upgradeController, 1);
const worth = ingredientWorth(product, GH2O, costs);
for (const good of Object.keys(rows)) {
  rows[good].worth = +worth[good].toFixed(1);
  rows[good]["gain by bid"] = +gainOf("postBid", { price: rows[good].bid, credit, range: 0, here: worth[good] }).toFixed(1);
}
console.table(rows);
const total = key => Object.keys(rows).reduce((n, r) => n + GH2O[r] * rows[r][key], 0);
console.log(`GH2O: worth ${product.toFixed(1)}, costs ${total("cost by bid").toFixed(1)} by bids, ${total("cost by offer").toFixed(1)} by offers`);

#!/usr/bin/env node
/**
 * What the ingredients of GH would have cost: the bot's own bids (src/ops/trade.ts) against accepting the cheapest
 * offers, over the saved order books. Trades nothing.
 *
 *   node scripts/market-buy-replay.js [room] [share]
 *
 * One order stands per good for STOCK units, refilled as it fills. Its price follows the rule at every save, fees for
 * raising included. It wins `share` of the units really sold into bids at its price or less: a guess, so try others.
 * A bid under 2% of ours that filled is taken for a gift between accounts.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
require("../test/register-esbuild.js");
Object.assign(global, require("@screeps/common/lib/constants"));
const { MARKET_CUT, QUEUE_AHEAD, bidPrice, energyBidNet, offerCost } = require("../src/ops/trade.ts");
const { MIN_LOT, median } = require("../src/ops/worth.ts");

const DIR = path.resolve(__dirname, "..", "records", "market");
const HOME = process.argv[2] || "W8S26";
const SHARE = Number(process.argv[3]) || 0.25;
const WORLD = 182;
const GOODS = ["H", "K", "U", "L", "Z"];
const STOCK = 1000;
/** GH a day for 17 WORK of upgraders. */
const NEED = 6700;
const LOWER_BY = 0.05;

const spot = room => {
  const [, ew, x, ns, y] = /^([WE])(\d+)([NS])(\d+)$/.exec(room);
  return [ew === "W" ? -x - 1 : +x, ns === "N" ? -y - 1 : +y];
};
const home = spot(HOME);
const range = room => Math.max(...spot(room).map((v, i) => Math.min(Math.abs(v - home[i]), WORLD - Math.abs(v - home[i]))));
const book = (shot, good, type) =>
  shot.orders[good]
    .filter(o => o.type === type && o.roomName && o.amount > 0)
    .map(o => ({ price: o.price, amount: o.amount, range: range(o.roomName) }));

const shots = fs
  .readdirSync(DIR)
  .filter(f => f.endsWith(".json.gz"))
  .sort()
  .map(f => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, f)))));

function replay(good) {
  const seen = shots.filter(s => s.orders[good] && s.orders.energy);
  const asks = [];
  let price = null;
  let paid = 0;
  let units = 0;
  for (let i = 1; i < seen.length; i++) {
    const [was, is] = [seen[i - 1], seen[i]];
    const credit = 1 / energyBidNet(book(was, "energy", "buy"));
    const offers = book(was, good, "sell").filter(o => o.amount >= MIN_LOT);
    const ask = offerCost(offers, credit);
    if (ask !== null) asks.push(ask);
    const next = bidPrice(book(was, good, "buy"), offers, credit, Infinity, QUEUE_AHEAD);
    if (next === null) continue;
    if (price === null || next > price) paid += MARKET_CUT * STOCK * (next - (price ?? 0));
    if (price === null || next > price || next < price * (1 - LOWER_BY)) price = next;
    const now = new Map(is.orders[good].map(o => [o._id, o]));
    for (const o of was.orders[good]) {
      const left = now.get(o._id);
      const sold = o.type === "buy" && left ? o.remainingAmount - left.remainingAmount : 0;
      if (sold <= 0 || o.price > price || o.price < 0.02 * price) continue;
      units += sold * SHARE;
      paid += sold * SHARE * price * (1 + MARKET_CUT);
    }
  }
  const days = (Date.parse(seen[seen.length - 1].time) - Date.parse(seen[0].time)) / 864e5;
  return { saves: seen.length, "filled/day": Math.round(units / days), "by bid": units ? paid / units : Infinity, "by offer": median(asks) };
}

const rows = {};
for (const good of GOODS) rows[good] = replay(good);
const total = key => GOODS.reduce((n, g) => n + rows[g][key], 0);
const [bid, offer] = [total("by bid"), total("by offer")];
console.table(rows);
console.log(`credits for one GH: ${bid.toFixed(0)} by our bids, ${offer.toFixed(0)} by the cheapest offers (${(bid / offer).toFixed(2)}x)`);
console.log(`the slowest good fills ${Math.min(...GOODS.map(g => rows[g]["filled/day"]))} a day, ${NEED} are needed`);
const passed = GOODS.every(g => rows[g]["by bid"] < rows[g]["by offer"]);
console.log(passed ? "PASS: every good is cheaper by bid" : "FAIL: some good is cheaper by offer");
process.exitCode = passed ? 0 : 1;

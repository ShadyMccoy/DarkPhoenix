#!/usr/bin/env node
/**
 * Save the live market order book, to see what trades and at what price. Reads only.
 *
 *   node scripts/market-snapshot.js [good...]  save one snapshot to records/market/
 *   node scripts/market-snapshot.js --report   what shrank between the saved snapshots
 *
 * Needs SCREEPS_TOKEN. The token may ask for orders 60 times an hour, one request per good.
 * A trade on an order both posted and filled between two snapshots is missed.
 */
"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const DIR = path.resolve(__dirname, "..", "records", "market");
const SHARD = process.env.SCREEPS_SHARD || "shard0";
const GOODS = "energy H O U L K Z X G GH OH ZK UL power ops oxidant reductant zynthium_bar keanium_bar battery".split(" ");

function get(endpoint) {
  const out = execFileSync("curl", ["-sS", "--fail-with-body", "-m", "60", "-K", "-", "https://screeps.com/api/game/market/" + endpoint], {
    input: `header = "X-Token: ${process.env.SCREEPS_TOKEN}"\n`,
    encoding: "utf8",
    maxBuffer: 1 << 28
  });
  const reply = JSON.parse(out);
  if (reply.ok !== 1) throw new Error(`${endpoint}: ${out.slice(0, 200)}`);
  return reply;
}

function fills(before, after) {
  const now = new Map(after.map(o => [o._id, o]));
  const sides = { buy: { units: 0, credits: 0, gone: 0 }, sell: { units: 0, credits: 0, gone: 0 } };
  for (const was of before) {
    const side = sides[was.type];
    const is = now.get(was._id);
    if (!is) {
      side.gone += was.remainingAmount;
      continue;
    }
    const units = Math.max(0, was.remainingAmount - is.remainingAmount);
    side.units += units;
    side.credits += units * was.price;
  }
  return sides;
}

/** A snapshot that never asked about a good says nothing about it, so it is skipped, not read as empty. */
function totals(shots, good) {
  const total = { buy: { units: 0, credits: 0, gone: 0 }, sell: { units: 0, credits: 0, gone: 0 } };
  const asked = shots.map(s => s.orders[good]).filter(Boolean);
  for (let i = 1; i < asked.length; i++) {
    const step = fills(asked[i - 1], asked[i]);
    for (const side of ["buy", "sell"]) for (const k in total[side]) total[side][k] += step[side][k];
  }
  return total;
}

function save(goods) {
  const time = new Date().toISOString();
  const orders = {};
  const history = {};
  for (const good of goods) {
    orders[good] = get(`orders?resourceType=${good}&shard=${SHARD}`).list;
    history[good] = get(`stats?resourceType=${good}&shard=${SHARD}`).stats;
  }
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, time.replace(/:/g, "-") + ".json.gz");
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ time, shard: SHARD, orders, history })));
  console.log(`${file}: ${goods.length} goods, ${fs.statSync(file).size} bytes`);
}

function report() {
  const shots = fs
    .readdirSync(DIR)
    .filter(f => f.endsWith(".json.gz"))
    .sort()
    .map(f => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, f)))));
  if (shots.length < 2) return console.log("need two snapshots");
  console.log(`${shots.length} snapshots, ${shots[0].time} to ${shots[shots.length - 1].time}`);
  const rows = [];
  for (const good of GOODS) {
    const total = totals(shots, good);
    for (const side of ["buy", "sell"]) {
      const t = total[side];
      if (t.units || t.gone) rows.push({ good, order: side, filled: t.units, avgPrice: t.units ? +(t.credits / t.units).toFixed(2) : null, vanished: t.gone });
    }
  }
  console.table(rows);
}

if (require.main === module) {
  if (process.argv.includes("--report")) report();
  else if (!process.env.SCREEPS_TOKEN) {
    console.error("market-snapshot: set SCREEPS_TOKEN");
    process.exit(1);
  } else save(process.argv.length > 2 ? process.argv.slice(2) : GOODS);
}

module.exports = { fills, totals };

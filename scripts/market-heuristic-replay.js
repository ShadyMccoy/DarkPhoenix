#!/usr/bin/env node
/**
 * Chronological backtest of the 4-quadrant market heuristic (postOffer / takeBid / postBid / takeOffer)
 * and ready-made compound economics over the saved shard order books in records/market/.
 * Trades nothing and makes no edits to src/.
 *
 *   node scripts/market-heuristic-replay.js [room=W8S26] [share=0.25] [margin=0.30]
 */
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
require("../test/register-esbuild.js");
Object.assign(global, require("@screeps/common/lib/constants"));
const {
  MARKET_CUT,
  QUEUE_AHEAD,
  bidPrice,
  boostWorth,
  energyBidNet,
  offerCost,
  offerPrice,
  takeBidNet
} = require("../src/ops/trade.ts");
const { MIN_LOT, median, shipShare } = require("../src/ops/worth.ts");
const { planRecipe, recipeChain, recipeOf } = require("../src/ops/labs.ts");

const DIR = path.resolve(__dirname, "..", "records", "market");
const HOME = process.argv[2] || "W8S26";
const SHARE = process.argv[3] !== undefined ? Number(process.argv[3]) : 0.25;
const MARGIN = process.argv[4] !== undefined ? Number(process.argv[4]) : 0.30;

const WORLD = 182;
const LOWER_BY = 0.05;
const RAISE_BY = 0.05;
const SELL_GOODS = ["energy", "H", "O", "U", "L", "K", "Z", "X", "GH"];
const RAW_GOODS = ["H", "O", "U", "L", "K", "Z", "X"];
const COMPOUNDS = ["GH", "G", "OH", "ZK", "UL"];
const MARGINS = [0.10, 0.20, 0.30, 0.40, 0.50];

const FREE_STORAGE = 300000;
const PER_GOOD_CAP = Math.min(25000, Math.floor(0.15 * FREE_STORAGE));
const STARTING_CREDITS = 10_000_000;
const OUTLIER_LOW_MULT = 0.02;

const spot = room => {
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(room);
  return m ? [m[1] === "W" ? -m[2] - 1 : +m[2], m[3] === "N" ? -m[4] - 1 : +m[4]] : [0, 0];
};
const home = spot(HOME);
const range = room => Math.max(...spot(room).map((v, i) => Math.min(Math.abs(v - home[i]), WORLD - Math.abs(v - home[i]))));

const book = (shot, good, type) =>
  (shot.orders[good] || [])
    .filter(o => o.type === type && o.roomName && o.amount > 0)
    .map(o => ({
      _id: o._id,
      price: o.price,
      amount: o.amount,
      remainingAmount: o.remainingAmount,
      range: range(o.roomName)
    }));

const shots = fs
  .readdirSync(DIR)
  .filter(f => f.endsWith(".json.gz"))
  .sort()
  .map(f => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, f)))));

if (shots.length === 0) {
  console.error(`No market snapshots found in ${DIR}`);
  process.exit(1);
}

const fmt = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? "-" : v.toFixed(d));
const pct = v => (v === null || v === undefined || !Number.isFinite(v) ? "-" : `${(v * 100).toFixed(1)}%`);
const hrsSpan = seen => (seen.length > 1 ? (Date.parse(seen[seen.length - 1].time) - Date.parse(seen[0].time)) / 36e5 : 0);

/** Landed credit cost per unit to immediately fulfill a standing sell order (shipping included). */
const landedAsk = (ask, credit) => ask.price + shipShare(ask.range) / credit;

/** Raw ingredient requirements per 1 unit of a compound. */
function rawUsesOf(target) {
  const chain = recipeChain(target);
  if (chain.length === 0) return null;
  const raws = new Set();
  for (const product of chain) {
    const recipe = recipeOf(product);
    if (!recipe) continue;
    for (const r of recipe) if (!recipeOf(r)) raws.add(r);
  }
  const plenty = {};
  for (const r of raws) plenty[r] = Infinity;
  const plan = planRecipe(target, 1, plenty);
  return plan ? plan.uses : null;
}

// ---------- Section 1: Selling Replay (postOffer vs takeBid) ----------
function runSellingReplay() {
  const rows = {};
  const energyStats = { bidNet: null, offerNet: null };
  for (const good of SELL_GOODS) {
    const seen = shots.filter(s => s.orders[good] && s.orders.energy);
    if (seen.length < 2) {
      rows[good] = { saves: seen.length, hrs: 0 };
      continue;
    }
    const tranche = good === "energy" ? 10000 : 1000;
    let price = null;
    let repriceFees = 0;
    let cutFeeWaste = 0;
    let units = 0;
    let grossEarned = 0;
    let vanishUnits = 0;
    let vanishEarned = 0;
    let takeBidBeats = 0;
    let steps = 0;
    const bidNets = [];
    const postedPrices = [];

    for (let i = 1; i < seen.length; i++) {
      const [was, is] = [seen[i - 1], seen[i]];
      const eNet = energyBidNet(book(was, "energy", "buy"));
      if (eNet <= 0) continue;
      const credit = 1 / eNet;
      const bids = book(was, good, "buy");
      const asks = book(was, good, "sell");
      const bestBid = takeBidNet(good, bids, credit);
      if (bestBid > 0) bidNets.push(bestBid);
      const bestRawBid = bids.filter(b => b.amount >= MIN_LOT).reduce((m, b) => Math.max(m, b.price), 0);
      const histMed = median((was.history?.[good] || []).map(d => d.avgPrice));
      const refHigh = Math.max(bestRawBid, histMed ?? 0);
      const ceiling = refHigh > 0 ? refHigh * 3 : Infinity;
      const next = offerPrice(good, bids, asks, histMed, credit, 0, QUEUE_AHEAD);

      steps++;
      if (next === null) {
        if (bestBid > 0) takeBidBeats++;
      } else {
        if (price === null) {
          price = next;
        } else if (next < price * (1 - LOWER_BY)) {
          cutFeeWaste += MARKET_CUT * tranche * (price - next);
          price = next;
        } else if (next > price * (1 + RAISE_BY)) {
          repriceFees += MARKET_CUT * tranche * (next - price);
          price = next;
        }
        postedPrices.push(price);
        if (bestBid > price * (1 - MARKET_CUT)) takeBidBeats++;
      }

      if (price !== null) {
        const now = new Map((is.orders[good] || []).map(o => [o._id, o]));
        for (const o of was.orders[good] || []) {
          if (o.type !== "sell") continue;
          if (o.price < price || o.price > ceiling) continue;
          const left = now.get(o._id);
          if (left) {
            const bought = o.remainingAmount - left.remainingAmount;
            if (bought <= 0) continue;
            units += bought * SHARE;
            grossEarned += bought * SHARE * price * (1 - MARKET_CUT);
          } else if (o.amount >= MIN_LOT) {
            vanishUnits += o.amount * SHARE;
            vanishEarned += o.amount * SHARE * price * (1 - MARKET_CUT);
          }
        }
      }
    }

    const hrs = hrsSpan(seen);
    const days = hrs / 24;
    const baseEarned = grossEarned > 0 ? grossEarned : vanishEarned;
    const medOffer =
      units > 0
        ? (grossEarned - repriceFees) / units
        : vanishUnits > 0
        ? (vanishEarned - repriceFees) / vanishUnits
        : null;
    const offerLabel = units > 0 ? +medOffer.toFixed(2) : medOffer !== null ? `${medOffer.toFixed(2)}*` : "-";
    const medBid = median(bidNets);
    if (good === "energy") {
      energyStats.bidNet = medBid;
      energyStats.offerNet = medOffer;
    }
    rows[good] = {
      saves: seen.length,
      hrs: +hrs.toFixed(1),
      "filled/d": days > 0 ? Math.round(units / days) : 0,
      "+vanish/d": days > 0 ? Math.round(vanishUnits / days) : 0,
      "post med": postedPrices.length ? +median(postedPrices).toFixed(2) : "-",
      "offer net/u": offerLabel,
      "bid net/u": medBid !== null ? +medBid.toFixed(2) : "-",
      uplift: medOffer !== null && medBid !== null && medBid > 0 ? `${(medOffer / medBid).toFixed(2)}x` : "-",
      "bid>off%": steps > 0 ? pct(takeBidBeats / steps) : "-",
      "reprice drag": baseEarned > 0 ? pct(repriceFees / baseEarned) : "-",
      "cut waste%": baseEarned > 0 ? pct(cutFeeWaste / baseEarned) : "-"
    };
  }
  return { rows, energyStats };
}

// ---------- Section 2 & 3: Buying Replay (postBid vs Tier 1 & Tier 2 Bargains) ----------
function runBuyingReplay(margin) {
  const rows = {};
  let totalCreditsLeft = STARTING_CREDITS;
  const agg = {
    goodsTriggered: 0,
    t2Orders: 0,
    t2Units: 0,
    t2Outliers: 0,
    t2DiscountRefSum: 0,
    t2DiscountSavedSum: 0,
    hoardedUnits: 0,
    hoardedSaved: 0
  };

  for (const good of RAW_GOODS) {
    const seen = shots.filter(s => s.orders[good] && s.orders.energy);
    const bidCosts = [];
    const refCosts = [];
    const histMeds = [];
    const t1Seen = new Map();
    const t2Seen = new Map();
    const t2Outliers = new Set();
    const rawBargainIds = new Set();
    const boughtIds = new Set();
    let minRatio = Infinity;
    let hoarded = 0;
    let spent = 0;
    let savedVsRef = 0;

    for (const s of seen) {
      const eNet = energyBidNet(book(s, "energy", "buy"));
      if (eNet <= 0) continue;
      const credit = 1 / eNet;
      const bids = book(s, good, "buy");
      const asks = book(s, good, "sell").filter(o => o.amount >= MIN_LOT);
      const bidP = bidPrice(bids, asks, credit, Infinity, QUEUE_AHEAD);
      const bidCost = bidP !== null ? bidP * (1 + MARKET_CUT) : null;
      const histMed = median((s.history?.[good] || []).map(d => d.avgPrice));
      const refCost = Math.min(histMed ?? Infinity, bidCost ?? Infinity);

      if (bidCost !== null) bidCosts.push(bidCost);
      if (histMed !== null) histMeds.push(histMed);
      if (Number.isFinite(refCost)) refCosts.push(refCost);

      // Process cheapest qualifying asks first for deterministic hoarding cap simulation
      const ranked = asks
        .map(o => ({ ...o, landed: landedAsk(o, credit) }))
        .sort((a, b) => a.landed - b.landed);

      for (const o of ranked) {
        if (bidCost !== null && bidCost > 0) {
          const ratio = o.landed / bidCost;
          if (ratio < minRatio) minRatio = ratio;
        }
        if (bidCost !== null && o.landed < bidCost && !t1Seen.has(o._id)) {
          t1Seen.set(o._id, { amount: o.amount, landed: o.landed, ref: bidCost });
        }
        if (Number.isFinite(refCost) && refCost > 0) {
          if (o.price >= OUTLIER_LOW_MULT * refCost && o.price <= (1 - margin) * refCost) {
            rawBargainIds.add(o._id);
          }
          if (o.landed < OUTLIER_LOW_MULT * refCost) {
            t2Outliers.add(o._id);
            continue;
          }
          if (o.landed <= (1 - margin) * refCost) {
            if (!t2Seen.has(o._id)) {
              t2Seen.set(o._id, { amount: o.amount, landed: o.landed, ref: refCost });
            }
            if (!boughtIds.has(o._id) && hoarded < PER_GOOD_CAP && o.landed > 0) {
              const roomCap = PER_GOOD_CAP - hoarded;
              const credCap = Math.floor(totalCreditsLeft / o.landed);
              const qty = Math.floor(Math.min(o.amount, roomCap, credCap));
              if (qty >= MIN_LOT) {
                boughtIds.add(o._id);
                hoarded += qty;
                const cost = qty * o.landed;
                spent += cost;
                totalCreditsLeft -= cost;
                savedVsRef += qty * (refCost - o.landed);
              }
            }
          }
        }
      }
    }

    let t1Units = 0;
    for (const v of t1Seen.values()) t1Units += v.amount;
    let t2Units = 0;
    let t2RefSum = 0;
    let t2SavedSum = 0;
    for (const v of t2Seen.values()) {
      t2Units += v.amount;
      t2RefSum += v.amount * v.ref;
      t2SavedSum += v.amount * (v.ref - v.landed);
    }

    if (t2Seen.size > 0) agg.goodsTriggered++;
    agg.t2Orders += t2Seen.size;
    agg.t2Units += t2Units;
    agg.t2Outliers += t2Outliers.size;
    agg.t2DiscountRefSum += t2RefSum;
    agg.t2DiscountSavedSum += t2SavedSum;
    agg.hoardedUnits += hoarded;
    agg.hoardedSaved += savedVsRef;

    const medBidCost = median(bidCosts);
    const medHist = median(histMeds);
    const medRef = median(refCosts);
    rows[good] = {
      saves: seen.length,
      hrs: +hrsSpan(seen).toFixed(1),
      "bid cost": medBidCost !== null ? +medBidCost.toFixed(2) : "-",
      "hist med": medHist !== null ? +medHist.toFixed(2) : "-",
      "ref cost": medRef !== null ? +medRef.toFixed(2) : "-",
      "min ask/bid": Number.isFinite(minRatio) ? `${minRatio.toFixed(2)}x` : "-",
      [`raw<=${pct(1 - margin)}`]: rawBargainIds.size,
      "T1 ord": t1Seen.size,
      "T2 ord": t2Seen.size,
      "T2 units": Math.round(t2Units),
      "T2 outl": t2Outliers.size,
      hoarded,
      "saved cr": Math.round(savedVsRef)
    };
  }

  return { rows, agg, creditsLeft: totalCreditsLeft };
}

// ---------- Section 4: Ready-Made Compounds ----------
function runCompoundsReplay(margin) {
  const lastRawBidCost = {};
  const stats = {};
  for (const c of COMPOUNDS) {
    stats[c] = {
      saves: 0,
      costSaves: 0,
      firstTime: null,
      lastTime: null,
      makeCosts: [],
      histMeds: [],
      minAsks: [],
      maxBids: [],
      buyBelowMake: new Set(),
      buyAtMargin: new Set(),
      sellAboveMake: new Set(),
      sellAboveMakeSnaps: 0,
      missingRaws: new Set(),
      ownWorthCredits: [],
      askBelowOwn: new Set(),
      bidAboveOwn: new Set()
    };
  }
  const ghFactor = BOOSTS.work.GH.upgradeController;
  const ghOwnEnergy = boostWorth(ghFactor, 1);

  for (const s of shots) {
    const eNet = s.orders.energy ? energyBidNet(book(s, "energy", "buy")) : 0;
    if (eNet <= 0) continue;
    const credit = 1 / eNet;

    // Causal update of raw bid costs (no lookahead)
    for (const r of RAW_GOODS) {
      if (!s.orders[r]) continue;
      const bids = book(s, r, "buy");
      const asks = book(s, r, "sell").filter(o => o.amount >= MIN_LOT);
      const bidP = bidPrice(bids, asks, credit, Infinity, QUEUE_AHEAD);
      if (bidP !== null) lastRawBidCost[r] = bidP * (1 + MARKET_CUT);
    }

    const t = Date.parse(s.time);
    for (const c of COMPOUNDS) {
      if (!s.orders[c]) continue;
      const st = stats[c];
      st.saves++;
      if (st.firstTime === null || t < st.firstTime) st.firstTime = t;
      if (st.lastTime === null || t > st.lastTime) st.lastTime = t;

      const histMed = median((s.history?.[c] || []).map(d => d.avgPrice));
      if (histMed !== null) st.histMeds.push(histMed);

      const asks = book(s, c, "sell").filter(o => o.amount >= MIN_LOT);
      const bids = book(s, c, "buy").filter(o => o.amount >= MIN_LOT);
      const rankedAsks = asks.map(o => ({ ...o, landed: landedAsk(o, credit) })).sort((a, b) => a.landed - b.landed);
      const rankedBids = bids.map(o => ({ ...o, net: o.price - shipShare(o.range) / credit })).sort((a, b) => b.net - a.net);
      if (rankedAsks.length) st.minAsks.push(rankedAsks[0].landed);
      if (rankedBids.length) st.maxBids.push(rankedBids[0].net);

      if (c === "GH") {
        const ownCr = ghOwnEnergy / credit;
        st.ownWorthCredits.push(ownCr);
        for (const a of rankedAsks) if (a.landed < ownCr) st.askBelowOwn.add(a._id);
        for (const b of rankedBids) if (b.net > ownCr) st.bidAboveOwn.add(b._id);
      }

      const uses = rawUsesOf(c);
      if (!uses) continue;
      const missing = Object.keys(uses).filter(r => lastRawBidCost[r] === undefined);
      if (missing.length > 0) {
        for (const r of missing) st.missingRaws.add(r);
        continue;
      }
      const makeCost = Object.keys(uses).reduce((sum, r) => sum + uses[r] * lastRawBidCost[r], 0);
      st.costSaves++;
      st.makeCosts.push(makeCost);

      for (const a of rankedAsks) {
        if (a.landed < makeCost) st.buyBelowMake.add(a._id);
        if (a.landed <= (1 - margin) * makeCost) st.buyAtMargin.add(a._id);
      }
      let snapHit = false;
      for (const b of rankedBids) {
        if (b.net > makeCost) {
          st.sellAboveMake.add(b._id);
          snapHit = true;
        }
      }
      if (snapHit) st.sellAboveMakeSnaps++;
    }
  }

  const rows = {};
  for (const c of COMPOUNDS) {
    const st = stats[c];
    const hrs = st.firstTime !== null && st.lastTime !== null ? (st.lastTime - st.firstTime) / 36e5 : 0;
    rows[c] = {
      saves: st.saves,
      costSaves: st.costSaves,
      hrs: +hrs.toFixed(1),
      "makeCost": st.makeCosts.length ? +median(st.makeCosts).toFixed(0) : "-",
      "histMed": st.histMeds.length ? +median(st.histMeds).toFixed(0) : "-",
      "ask med": st.minAsks.length ? +median(st.minAsks).toFixed(0) : "-",
      "ask min": st.minAsks.length ? +Math.min(...st.minAsks).toFixed(0) : "-",
      "bid med": st.maxBids.length ? +median(st.maxBids).toFixed(0) : "-",
      "bid max": st.maxBids.length ? +Math.max(...st.maxBids).toFixed(0) : "-",
      "asks<make": st.buyBelowMake.size,
      [`asks<=${pct(1 - margin)}`]: st.buyAtMargin.size,
      "bids>make": st.sellAboveMake.size,
      "bid>mk snp": st.sellAboveMakeSnaps,
      "missing": st.missingRaws.size ? [...st.missingRaws].join(",") : "-"
    };
  }
  const gh = stats.GH;
  const ghNote = gh.ownWorthCredits.length
    ? `GH own-use worth: median ${fmt(median(gh.ownWorthCredits), 0)} cr (${fmt(ghOwnEnergy, 1)} e @ eBidNet) | unique asks < own-use: ${gh.askBelowOwn.size} | unique bids > own-use: ${gh.bidAboveOwn.size}`
    : "GH own-use worth: no snapshots";
  return { rows, ghNote };
}

// ---------- Print Report ----------
const totalHrs = hrsSpan(shots);
console.log(`Market Heuristic Backtest — ${shots.length} saves, ${shots[0].time} to ${shots[shots.length - 1].time} (${totalHrs.toFixed(1)}h)`);
console.log(`Params: room=${HOME}, fillShare=${SHARE}, bargainMargin=${pct(MARGIN)}, queueAhead=${QUEUE_AHEAD}, freeStorage=${FREE_STORAGE}, perGoodCap=${PER_GOOD_CAP}, startCredits=${STARTING_CREDITS.toLocaleString()}`);
console.log("Note: credit rate c uses live energy takeBid net (1 / energyBidNet). If selling shifts to postOffer, credit is worth less energy (raising credit-denominated ship cost in energy terms).\n");

console.log("=== 1. Selling Replay: postOffer vs takeBid ===");
const sellResult = runSellingReplay();
console.table(sellResult.rows);
const { bidNet: eBidNet, offerNet: eOfferNet } = sellResult.energyStats;
if (eBidNet && eOfferNet) {
  console.log(
    `* = offer net/u estimated from asks that vanished completely between 6-min saves (energy asks clear fast). ` +
      `Energy takeBid median: ${eBidNet.toFixed(1)} cr/e vs postOffer est: ${eOfferNet.toFixed(1)} cr/e (${(eOfferNet / eBidNet).toFixed(2)}x) — ` +
      `shifting energy sales to postOffer makes credit-denominated shipping cost ${(eOfferNet / eBidNet).toFixed(2)}x more in credits, further favoring postBid over takeOffer.`
  );
} else {
  console.log("* = offer net/u estimated from asks that vanished completely between 6-min saves (energy asks clear fast).");
}

console.log(`\n=== 2. Buying Replay: postBid vs Opportunistic takeOffer (Tier 1 & Tier 2 @ ${pct(MARGIN)} margin) ===`);
const buyResult = runBuyingReplay(MARGIN);
console.table(buyResult.rows);
console.log(`Storage-bounded buyer end credits: ${Math.round(buyResult.creditsLeft).toLocaleString()} (spent ${(STARTING_CREDITS - buyResult.creditsLeft).toLocaleString()})`);

console.log("\n=== 3. Margin Sensitivity Sweep (Tier 2 Bargains Across Raw Minerals) ===");
const sweepRows = {};
for (const m of MARGINS) {
  const { agg } = runBuyingReplay(m);
  sweepRows[pct(m)] = {
    "goods hit": `${agg.goodsTriggered}/${RAW_GOODS.length}`,
    "T2 ord": agg.t2Orders,
    "T2 units": Math.round(agg.t2Units),
    "T2 outl": agg.t2Outliers,
    "avg disc": agg.t2DiscountRefSum > 0 ? pct(agg.t2DiscountSavedSum / agg.t2DiscountRefSum) : "-",
    "hoarded": agg.hoardedUnits,
    "saved cr": Math.round(agg.hoardedSaved)
  };
}
console.table(sweepRows);

console.log(`\n=== 4. Ready-Made Compounds (Causal raw bidCost make-vs-buy, margin=${pct(MARGIN)}) ===`);
const compResult = runCompoundsReplay(MARGIN);
console.table(compResult.rows);
console.log(compResult.ghNote);

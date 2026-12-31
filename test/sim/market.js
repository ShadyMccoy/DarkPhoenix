/**
 * Other players for a simulated market: they buy energy and minerals, and sell minerals into our bids or from their
 * own offers. Prices and volumes are those of the books saved from 28 to 30 December. `flow` is the units a tick we
 * win at a quarter of what traded into bids, `offered` the same for offers, at 19,700 ticks a day and counting only
 * the hours a good was watched. The seller pays the shipping, so `range` puts the energy buyer where a sale leaves
 * what the best bids left W8S26: 82 to 90 of the 148 credits. `from` is how far the offers are, for the same reason.
 */
"use strict";

const C = require("@screeps/common/lib/constants");

const EVERY = 50;
/** A standing order holds at most this many ticks of its flow. */
const DEPTH = 3000;
const STALL = "W5N5";
const ENERGY = { usual: 148, bid: 148, flow: 37, range: 34 };
const RAWS = {
  H: { bid: 354, ask: 481, from: 36, flow: 4.05, offered: 1.67 },
  K: { bid: 80, ask: 66, from: 27, flow: 2.18, offered: 1.23 },
  U: { bid: 60, ask: 58, from: 10, flow: 1.04, offered: 1.32 },
  L: { bid: 18, ask: 466, from: 29, flow: 2.5, offered: 0.42 },
  Z: { bid: 3.5, ask: 1.4, from: 22, flow: 1.54, offered: 1.63 },
  O: { bid: 221, ask: 305, from: 27, flow: 1.07, offered: 3.85 },
  X: { bid: 700, ask: 1096, from: 27, flow: 0.35, offered: 1.26 }
};

/** Credits one energy brings, counting the energy that ships it. */
const energyNet = (range = ENERGY.range) => ENERGY.bid / (2 - Math.exp(-range / 30));

/** Credits a unit of a good is worth at our buying prices, a compound at what its raw goods cost. */
function priceOf(good, scale) {
  if (RAWS[good]) return RAWS[good].bid * scale;
  for (const [a, row] of Object.entries(C.REACTIONS)) {
    for (const [b, product] of Object.entries(row)) if (product === good) return priceOf(a, scale) + priceOf(b, scale);
  }
  return 0;
}

const PRESETS = {
  cheap: { scale: 0.01, depth: 10, credits: 1e6 }
};

function resolveMarket(mode, overrides = {}) {
  const clean = Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined));
  if (mode === "sell") return { scale: 1, sellers: false, ...clean };
  if (PRESETS[mode]) return { ...PRESETS[mode], sellers: true, ...clean };
  const scale = Number(mode);
  if (!(scale > 0)) throw new Error("--market is a number above 0, sell, or cheap");
  return { scale, sellers: true, ...clean };
}

/**
 * @param {number} opts.scale What minerals cost against the saved books
 * @param {number} [opts.depth=1] How much of them trades against the saved books
 * @param {number} [opts.range=34] Rooms to the energy buyer
 * @param {boolean} [opts.sellers=true] Without sellers our own ore still sells: the gain of trading alone
 * @param {number} [opts.credits] Optional starting credit balance applied on open() when setCredits is not false
 */
function syntheticMarket({ scale, depth = 1, range = ENERGY.range, sellers = true, credits }) {
  const orders = [{ type: "buy", good: "energy", price: ENERGY.bid, flow: ENERGY.flow, room: `W${range}N0` }];
  for (const [good, r] of Object.entries(RAWS)) {
    orders.push({ type: "buy", good, price: r.bid * scale, flow: r.flow * depth, room: STALL });
    if (sellers) orders.push({ type: "sell", good, price: r.ask * scale, flow: r.offered * depth, room: `W${r.from}N0` });
  }
  const prices = new Map();
  const price = good => {
    if (!prices.has(good)) prices.set(good, priceOf(good, scale));
    return prices.get(good);
  };

  /** Prices for a new world, or other prices for a saved one. */
  function open(sim, opts = {}) {
    for (const [id, o] of Object.entries(sim.marketOrders)) if (!o.user) delete sim.marketOrders[id];
    sim.setHistory("energy", Array(14).fill(ENERGY.usual));
    if (sellers) for (const [good, r] of Object.entries(RAWS)) sim.setHistory(good, Array(14).fill(((r.bid + r.ask) / 2) * scale));
    else sim.setHistory("H", Array(14).fill(RAWS.H.bid * scale));
    if (credits !== undefined && opts.setCredits !== false && sim.user) {
      sim.user.money = Math.round(credits * 1000);
    }
  }

  function step(sim) {
    if (sim.gameTime % EVERY) return;
    const standing = Object.values(sim.marketOrders);
    for (const o of orders) {
      const mine = standing.find(x => !x.user && x.type === o.type && x.resourceType === o.good);
      const most = Math.ceil(o.flow * DEPTH);
      if (!mine) sim.addOrder({ type: o.type, resourceType: o.good, price: o.price, amount: Math.ceil(o.flow * EVERY), roomName: o.room });
      else mine.remainingAmount = mine.amount = Math.min(most, mine.remainingAmount + Math.ceil(o.flow * EVERY));
    }
    for (const [good, r] of Object.entries(RAWS)) {
      let left = Math.round(r.offered * depth * EVERY);
      const offers = standing
        .filter(x => x.user && x.type === "sell" && x.active && x.resourceType === good && x.price < r.ask * scale * 1000)
        .sort((a, b) => a.price - b.price);
      for (const offer of offers) if (left > 0) left -= sim.buyFrom(offer._id, left);
    }
    if (!sellers) return;
    for (const [good, r] of Object.entries(RAWS)) {
      let left = Math.round(r.flow * depth * EVERY);
      const bids = standing
        .filter(x => x.user && x.type === "buy" && x.active && x.resourceType === good && x.price > r.bid * scale * 1000)
        .sort((a, b) => b.price - a.price);
      for (const bid of bids) if (left > 0) left -= sim.sellInto(bid._id, left);
    }
  }

  /** Credits, and what the minerals in every store would cost to buy again. */
  function purse(sim) {
    let stock = 0;
    for (const o of Object.values(sim.roomObjects)) {
      if (!o || !o.store || !["storage", "terminal", "lab"].includes(o.type)) continue;
      for (const [good, n] of Object.entries(o.store)) if (good !== "energy" && n > 0) stock += n * price(good);
    }
    return { credits: sim.credits, stock };
  }

  return { open, step, purse, energyPerCredit: 1 / energyNet(range), scale, depth, sellers, credits };
}

/** Credits a tick that last: a growing stock pays for what was spent on it, but is no income until it is sold. */
function purseRate(from, to, ticks) {
  const credits = to.credits - from.credits;
  return Math.min(credits + to.stock - from.stock, Math.max(0, credits)) / ticks;
}

module.exports = { syntheticMarket, resolveMarket, purseRate, energyNet, ENERGY, RAWS, PRESETS };

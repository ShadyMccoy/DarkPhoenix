/**
 * Other players for a simulated market: they buy energy and minerals, and sell minerals into our bids or from their
 * own offers. Prices and volumes are those of the books saved on 28 and 29 December (scripts/market-buy-replay.js):
 * `flow` is the units a tick we win at a quarter of what traded, 19,700 ticks a day.
 */
"use strict";

const C = require("@screeps/common/lib/constants");

const EVERY = 50;
/** A standing order holds at most this many ticks of its flow. */
const DEPTH = 3000;
const STALL = "W5N5";
const ENERGY = { usual: 150, bid: 100, flow: 37, room: "W10N0" };
const RAWS = {
  H: { bid: 367, ask: 534, flow: 3.3 },
  K: { bid: 83, ask: 115, flow: 1.9 },
  U: { bid: 62, ask: 84, flow: 0.58 },
  L: { bid: 18, ask: 384, flow: 2.4 },
  Z: { bid: 3.5, ask: 52, flow: 1.4 },
  O: { bid: 17, ask: 267, flow: 0.7 },
  X: { bid: 700, ask: 1204, flow: 0.14 }
};

/** Credits a unit of a good is worth at our buying prices, a compound at what its raw goods cost. */
function priceOf(good, scale) {
  if (RAWS[good]) return RAWS[good].bid * scale;
  for (const [a, row] of Object.entries(C.REACTIONS)) {
    for (const [b, product] of Object.entries(row)) if (product === good) return priceOf(a, scale) + priceOf(b, scale);
  }
  return 0;
}

/**
 * @param {number} opts.scale What minerals cost against the saved books
 * @param {number} [opts.depth=1] How much of them trades against the saved books
 * @param {boolean} [opts.sellers=true] Without sellers our own ore still sells: the gain of trading alone
 */
function syntheticMarket({ scale, depth = 1, sellers = true }) {
  const orders = [{ type: "buy", good: "energy", price: ENERGY.bid, flow: ENERGY.flow, room: ENERGY.room }];
  for (const [good, r] of Object.entries(RAWS)) {
    orders.push({ type: "buy", good, price: r.bid * scale, flow: r.flow * depth, room: STALL });
    if (sellers) orders.push({ type: "sell", good, price: r.ask * scale, flow: r.flow * depth, room: STALL });
  }
  const prices = new Map();
  const price = good => {
    if (!prices.has(good)) prices.set(good, priceOf(good, scale));
    return prices.get(good);
  };

  /** Prices for a new world, or other prices for a saved one. */
  function open(sim) {
    for (const [id, o] of Object.entries(sim.marketOrders)) if (!o.user) delete sim.marketOrders[id];
    sim.setHistory("energy", Array(14).fill(ENERGY.usual));
    if (sellers) for (const [good, r] of Object.entries(RAWS)) sim.setHistory(good, Array(14).fill(((r.bid + r.ask) / 2) * scale));
    else sim.setHistory("H", Array(14).fill(RAWS.H.bid * scale));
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

  return { open, step, purse };
}

/** Credits a tick that last: a growing stock pays for what was spent on it, but is no income until it is sold. */
function purseRate(from, to, ticks) {
  const credits = to.credits - from.credits;
  return Math.min(credits + to.stock - from.stock, Math.max(0, credits)) / ticks;
}

/** Energy that brings one credit, shipping paid. */
const ENERGY_PER_CREDIT = (2 - Math.exp(-10 / 30)) / ENERGY.bid;

module.exports = { syntheticMarket, purseRate, ENERGY_PER_CREDIT, RAWS };

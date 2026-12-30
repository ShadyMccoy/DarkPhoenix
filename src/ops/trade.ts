import { FIRE, Goods, firingPeriod, planRecipe, recipeChain, recipeOf } from "./labs";
import { MIN_LOT, Market, Use, shipShare } from "./worth";

/** The market's share of every order posted. */
export const MARKET_CUT = 0.05;

/** What one more unit is worth: stock covers the best uses first, and beyond the last use it is worth nothing. */
export function nextWorth(uses: Use[], stock: number): number {
  let covered = 0;
  for (const use of [...uses].sort((a, b) => b.worth - a.worth)) {
    covered += use.amount;
    if (stock < covered) return use.worth;
  }
  return 0;
}

/** Credits the best bid gives for each energy spent on it, shipping included. */
export const energyBidNet = (bids: { price: number; range: number; amount?: number }[]): number =>
  bids
    .filter(b => (b.amount ?? Infinity) >= MIN_LOT)
    .reduce((best, b) => Math.max(best, b.price / (1 + shipShare(b.range))), 0);

/**
 * The energy a credit is worth: what `soldAt` credits an energy make it when the balance is empty, sliding to what
 * `boughtAt` makes it once `wanted` are held.
 */
export function creditRate(balance: number, wanted: number, soldAt: number, boughtAt: number): number {
  const short = 1 / soldAt;
  const rich = 1 / Math.max(soldAt, boughtAt);
  const held = Math.min(1, Math.max(0, balance / wanted));
  return short + (rich - short) * held;
}

/** What a unit of a boost saves a creep that works its whole life at `energyPerTick` a part, less the lab's energy. */
export const boostWorth = (factor: number, energyPerTick: number): number =>
  ((factor - 1) * energyPerTick * CREEP_LIFE_TIME - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL;

/** What a unit of each ingredient is worth in a product: what is left once the others are paid at `costs`. */
export function ingredientWorth(
  product: number,
  uses: Record<string, number>,
  costs: Record<string, number>
): Record<string, number> {
  const names = Object.keys(uses);
  const left = names.reduce((sum, r) => sum - uses[r] * costs[r], product);
  const worth: Record<string, number> = {};
  for (const r of names) worth[r] = costs[r] + left / uses[r];
  return worth;
}

export type Move = "takeBid" | "postOffer" | "takeOffer" | "postBid" | "send";

export interface Trade {
  /** Credits a unit. */
  price: number;
  /** Energy worth a credit. */
  credit: number;
  /** Rooms between the two terminals. */
  range: number;
  /** What the next unit is worth in this room. */
  here: number;
  /** What it is worth in our room at the other end of a `send`. */
  there?: number;
}

const GAINS: Record<Move, (t: Trade) => number> = {
  takeBid: t => t.price * t.credit - shipShare(t.range) - t.here,
  postOffer: t => t.price * t.credit * (1 - MARKET_CUT) - t.here,
  takeOffer: t => t.here - t.price * t.credit - shipShare(t.range),
  postBid: t => t.here - t.price * t.credit * (1 + MARKET_CUT),
  send: t => (t.there ?? 0) - t.here - shipShare(t.range)
};

/** Energy worth gained by each unit a move trades. */
export const gainOf = (move: Move, trade: Trade): number => GAINS[move](trade);

/** Lives of every WORK part for which a boost is kept in stock. */
const BOOST_LIVES = 2;

/** What our own upgraders want of each boost: two lives of every WORK part, less what stronger boosts in stock cover. */
export function upgraderUses(workParts: number, held: Record<string, number>): Record<string, Use> {
  const wanted = workParts * LAB_BOOST_MINERAL * BOOST_LIVES;
  const factors = Object.entries(BOOSTS.work as Record<string, Record<string, number>>)
    .map(([boost, effects]) => ({ boost, factor: effects.upgradeController ?? 1 }))
    .filter(b => b.factor > 1)
    .sort((a, b) => b.factor - a.factor);
  const uses: Record<string, Use> = {};
  let covered = 0;
  for (const { boost, factor } of factors) {
    uses[boost] = { worth: boostWorth(factor, 1), amount: Math.max(0, wanted - covered) };
    covered += held[boost] || 0;
  }
  return uses;
}

/** An order as the two sides of the book show it. */
export interface Quote {
  price: number;
  amount: number;
  range: number;
}

/** A bid beats the one below it by this much. */
const STEP = 0.001;
/** With nobody else bidding, the share of the cheapest offer a first bid starts at. */
const OPENING = 0.5;

const thousandths = (price: number): number => Math.round(price * 1000) / 1000;

/** Credits a unit that accepting the cheapest offer costs, shipping included, or null with no offers. */
export function offerCost(offers: Quote[], credit: number): number | null {
  if (offers.length === 0) return null;
  return Math.min(...offers.map(o => o.price + shipShare(o.range) / credit));
}

/**
 * What to bid, in credits: just over the first bid that leaves no more than `ahead` units before us. Never more than
 * `most`, nor than what makes accepting an offer cheaper. Null when that is no longer worth bidding.
 */
export function bidPrice(bids: Quote[], offers: Quote[], credit: number, most: number, ahead: number): number | null {
  const offer = offerCost(offers, credit);
  const cap = Math.min(most, offer ?? Infinity) / (1 + MARKET_CUT);
  let before = 0;
  let price = offer === null ? null : thousandths(offer * OPENING);
  for (const bid of [...bids].sort((a, b) => b.price - a.price)) {
    if (bid.price + STEP <= cap) {
      price = thousandths(bid.price + STEP);
      before += bid.amount;
      if (before > ahead) return price;
    } else before += bid.amount;
  }
  return price !== null && price > 0 && price <= cap ? price : null;
}

/** Units that may stand before our bid: the saved books filled a day's need from there (scripts/market-replay.js). */
export const QUEUE_AHEAD = 5000;
/** No more than this share of the balance goes into open bids. */
const BID_SHARE = 0.25;

export interface Order {
  resource: string;
  /** Credits a unit. */
  price: number;
  /** Units to have on order. */
  amount: number;
}

export interface Shopping {
  /** The raw goods the target still takes, each worth what it costs to buy again. */
  needs: Record<string, Use>;
  bids: Order[];
  /** Credits missing before the bids for a full stock fit in their share of the balance. */
  short: number;
  /** Energy worth gained by each credit spent on the target. */
  creditGain: number;
  /** Energy worth gained by each unit of the target. */
  gain: number;
}

const NOTHING: Shopping = { needs: {}, bids: [], short: 0, creditGain: 0, gain: 0 };

/** What to bid for so that the labs can keep `wanted` of `target`, worth `worth` energy each, in stock. */
export function shopFor(target: string, wanted: number, worth: number, stock: Goods, market: Market): Shopping {
  const usual = market.usual("energy");
  const units = Math.floor(wanted - (stock[target] || 0));
  if (!usual || units <= 0) return NOTHING;
  const credits = market.credits ?? 0;
  const credit = 1 / (energyBidNet(market.bids("energy")) || usual);

  const raws = new Set<string>();
  for (const product of recipeChain(target)) for (const r of recipeOf(product)!) if (!recipeOf(r)) raws.add(r);
  const plenty: Goods = {};
  for (const r of raws) plenty[r] = Infinity;
  const each = planRecipe(target, 1, plenty)!.uses;
  const { uses } = planRecipe(target, units, { ...stock, ...plenty, [target]: 0 })!;

  const prices: Goods = {};
  const costs: Goods = {};
  for (const r of raws) {
    const offers = (market.asks?.(r) ?? []).filter(o => o.amount >= MIN_LOT);
    const price = bidPrice(market.bids(r), offers, credit, Infinity, QUEUE_AHEAD);
    if (price === null && (stock[r] || 0) < (uses[r] || 0)) return NOTHING;
    prices[r] = price ?? 0;
    costs[r] = prices[r] * credit * (1 + MARKET_CUT);
  }
  const names = [...raws];
  const unitCost = names.reduce((sum, r) => sum + each[r] * costs[r], 0);
  const gain = worth - unitCost;
  if (gain <= 0) return NOTHING;

  const needs: Record<string, Use> = {};
  for (const r of names) needs[r] = { worth: costs[r], amount: uses[r] || 0 };

  const missing = (r: string): number => Math.max(0, Math.ceil((uses[r] || 0) - (stock[r] || 0)));
  const bill = names.reduce((sum, r) => sum + missing(r) * prices[r] * (1 + MARKET_CUT), 0);
  const fits = bill > 0 ? Math.min(1, (credits * BID_SHARE) / bill) : 1;
  const bids = names
    .map(r => ({ resource: r, price: prices[r], amount: Math.floor(missing(r) * fits) }))
    .filter(o => o.amount >= MIN_LOT);
  return {
    needs,
    bids,
    short: Math.max(0, (wanted * unitCost) / credit / BID_SHARE - credits),
    creditGain: unitCost > 0 ? (worth * credit) / unitCost : 0,
    gain
  };
}

export interface EnergySale {
  order: string;
  price: number;
  amount: number;
  ship: number;
}

/** The energy to sell for the credits `shopping` is short of, when they gain more than the energy they cost. */
export function energySale(shopping: Shopping, market: Market, spare: number): EnergySale | null {
  if (shopping.short <= 0) return null;
  const net = (b: Quote): number => b.price / (1 + shipShare(b.range));
  const best = market
    .bids("energy")
    .filter(b => b.amount >= MIN_LOT)
    .sort((a, b) => net(b) - net(a))[0];
  if (!best || net(best) * shopping.creditGain <= 1) return null;
  const ship = shipShare(best.range);
  const amount = Math.floor(Math.min(best.amount, spare / (1 + ship), Math.ceil(shopping.short / best.price)));
  return { order: best.id, price: best.price, amount: Math.max(0, amount), ship };
}

/** Ticks in which our upgraders use up the stock kept of a boost. */
export const BOOST_CYCLE = BOOST_LIVES * 1500;

/** Ticks `labs` need for `units` of the target when every raw good is at hand and `stock` holds the rest. */
export function labTicks(target: string, units: number, stock: Goods, labs: number): number {
  if (labs < 3) return Infinity;
  const goods: Goods = { ...stock, [target]: 0 };
  for (const product of recipeChain(target)) for (const r of recipeOf(product)!) if (!recipeOf(r)) goods[r] = Infinity;
  const { makes } = planRecipe(target, units, goods)!;
  return Object.keys(makes).reduce(
    (sum, p) => sum + (makes[p] * firingPeriod(labs, (REACTION_TIME as Goods)[p])) / (FIRE * labs),
    0
  );
}

/**
 * The boost to shop for: what the units in stock, and those the labs can add before they are used up, gain in all.
 * A stronger boost wins when the labs are many enough, or when the stock already holds part of the way to it.
 */
export function shopForBoost(
  labs: number,
  uses: Record<string, Use>,
  stock: Goods,
  market: Market
): { target: string; list: Shopping } | null {
  if (labs < 3) return null;
  let best: { target: string; list: Shopping } | null = null;
  let most = 0;
  for (const target of Object.keys(uses)) {
    const { worth, amount } = uses[target];
    const units = Math.floor(amount - (stock[target] || 0));
    if (units < MIN_LOT) continue;
    const list = shopFor(target, amount, worth, stock, market);
    const made = Math.min(units, (units * BOOST_CYCLE) / labTicks(target, units, stock, labs));
    const total = ((stock[target] || 0) + made) * list.gain;
    if (total > most) {
      best = { target, list };
      most = total;
    }
  }
  return best;
}

const factorOf = (boost?: string): number =>
  (boost && (BOOSTS.work as Record<string, Record<string, number>>)[boost]?.upgradeController) || 1;

/** Controller points one energy gives with these creeps at work. */
export function pointsPerEnergy(creeps: Creep[]): number {
  let points = 0;
  let count = 0;
  for (const c of creeps) {
    if (c.spawning) continue;
    const work = c.body.filter(p => p.type === WORK && p.hits !== 0);
    if (work.length === 0) continue;
    points += Math.floor(work.reduce((sum, p) => sum + factorOf(p.boost as string | undefined), 0) + 1e-9);
    count += work.length;
  }
  return count === 0 ? 1 : points / count;
}

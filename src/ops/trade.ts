import {
  BUILD_POWER,
  FIGHT_PART_COST,
  HARVEST_POWER,
  PART_COST,
  SOURCE_RATE,
  SPAWN_TICKS_PER_PART
} from "../primitives";
import {
  Buy,
  HIST_SHIP_RANGE,
  MIN_LOT,
  Market,
  Use,
  bestBuy,
  creditWorth,
  shipShare,
  usualWorth,
  worthOf
} from "./worth";
export { HIST_SHIP_RANGE };
import { FIRE, Goods, firingPeriod, planRecipe, recipeChain, recipeOf } from "./labs";

/** The market's share of every order posted. */
export const MARKET_CUT = 0.05;
export const BOOST_FUEL = 2000;

interface BoostFactor {
  boost: string;
  factor: number;
}

const EMPTY_QUOTES: Quote[] = [];
const byWorthDesc = (a: Use, b: Use): number => b.worth - a.worth;
const byFactorDesc = (a: BoostFactor, b: BoostFactor): number => b.factor - a.factor;
const byPriceDesc = (a: Quote, b: Quote): number => b.price - a.price;
const byPriceAsc = (a: Quote, b: Quote): number => a.price - b.price;

let cachedBoostsRef: unknown = null;
let boostFactorsCache: Record<string, Record<string, BoostFactor[]>> = Object.create(null) as Record<
  string,
  Record<string, BoostFactor[]>
>;

function boostFactorsOf(part: string, effect: string): BoostFactor[] {
  if (cachedBoostsRef !== BOOSTS) {
    cachedBoostsRef = BOOSTS;
    boostFactorsCache = Object.create(null) as Record<string, Record<string, BoostFactor[]>>;
  }
  let byEffect = boostFactorsCache[part];
  if (byEffect) {
    const hit = byEffect[effect];
    if (hit) return hit;
  } else {
    byEffect = Object.create(null) as Record<string, BoostFactor[]>;
    boostFactorsCache[part] = byEffect;
  }
  const table = (BOOSTS as Record<string, Record<string, Record<string, number>>>)[part];
  if (!table) {
    const empty: BoostFactor[] = [];
    byEffect[effect] = empty;
    return empty;
  }
  const out: BoostFactor[] = [];
  for (const boost of Object.keys(table)) {
    const factor = table[boost][effect] ?? 1;
    if (factor > 1) out.push({ boost, factor });
  }
  out.sort(byFactorDesc);
  byEffect[effect] = out;
  return out;
}

function filterMinLot(quotes: Quote[] | undefined): Quote[] {
  if (!quotes || quotes.length === 0) return EMPTY_QUOTES;
  let out: Quote[] | null = null;
  for (let i = 0; i < quotes.length; i++) {
    const q = quotes[i];
    if (q.amount >= MIN_LOT) {
      if (out !== null) out.push(q);
    } else if (out === null) {
      out = quotes.slice(0, i);
    }
  }
  return out ?? quotes;
}

/** What one more unit is worth: stock covers the best uses first, and beyond the last use it is worth nothing. */
export function nextWorth(uses: Use[], stock: number): number {
  const len = uses.length;
  if (len === 0) return 0;
  if (len === 1) return stock < uses[0].amount ? uses[0].worth : 0;
  const sorted = uses.slice().sort(byWorthDesc);
  let covered = 0;
  for (const use of sorted) {
    covered += use.amount;
    if (stock < covered) return use.worth;
  }
  return 0;
}

/** Credits the best bid gives for each energy spent on it, shipping included. */
export function energyBidNet(bids: { price: number; range: number; amount?: number }[]): number {
  let best = 0;
  for (const b of bids) {
    if (b.amount !== undefined && !(b.amount >= MIN_LOT)) continue;
    const net = b.price / (1 + shipShare(b.range));
    if (net > best) best = net;
  }
  return best;
}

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
  let left = product;
  for (const r of names) left -= uses[r] * costs[r];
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

/** Energy worth gained by each unit a move trades. */
export function gainOf(move: Move, t: Trade): number {
  switch (move) {
    case "takeBid":
      return t.price * t.credit - shipShare(t.range) - t.here;
    case "postOffer":
      return t.price * t.credit * (1 - MARKET_CUT) - t.here;
    case "takeOffer":
      return t.here - t.price * t.credit - shipShare(t.range);
    case "postBid":
      return t.here - t.price * t.credit * (1 + MARKET_CUT);
    case "send":
      return (t.there ?? 0) - t.here - shipShare(t.range);
  }
}

/** Lives of every WORK part for which a boost is kept in stock. */
const BOOST_LIVES = 2;

/** What our own upgraders want of each boost: two lives of every WORK part, less what stronger boosts in stock cover. */
export function upgraderUses(workParts: number, held: Record<string, number>): Record<string, Use> {
  const wanted = workParts * LAB_BOOST_MINERAL * BOOST_LIVES;
  const factors = boostFactorsOf(WORK, "upgradeController");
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

export const thousandths = (price: number): number => Math.round(price * 1000) / 1000;

/** Credits a unit that accepting the cheapest offer costs, shipping included, or null with no offers. */
export function offerCost(offers: Quote[], credit: number): number | null {
  if (offers.length === 0) return null;
  let best = Infinity;
  for (const o of offers) {
    const cost = o.price + shipShare(o.range) / credit;
    if (cost < best) best = cost;
  }
  return best;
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
  const len = bids.length;
  if (len === 1) {
    const bid = bids[0];
    if (bid.price + STEP <= cap) {
      price = thousandths(bid.price + STEP);
      before += bid.amount;
      if (before > ahead) return price;
    }
  } else if (len > 1) {
    const sorted = bids.slice().sort(byPriceDesc);
    for (const bid of sorted) {
      if (bid.price + STEP <= cap) {
        price = thousandths(bid.price + STEP);
        before += bid.amount;
        if (before > ahead) return price;
      } else before += bid.amount;
    }
  }
  return price !== null && price > 0 && price <= cap ? price : null;
}

/** Units that may stand before our bid: the saved books filled a day's need from there (scripts/market-replay.js). */
export const QUEUE_AHEAD = 5000;
/** No more than this share of the balance goes into open bids. */
const BID_SHARE = 0.25;
/** Multiplier above max(bestRawBid, histMed) past which asks are treated as placeholder joke walls. */
export const OFFER_CEILING_MULT = 3;
/** Markup above the best raw bid used as fallback when no valid asks sit under the ceiling (e.g. energy). */
export const OFFER_FALLBACK_MARKUP = 1.02;

/** Credits a unit that accepting the best standing bid pays, shipping included (0 when no valid bid exists). */
export function takeBidNet(resource: string, bids: Quote[], credit: number): number {
  if (bids.length === 0) return 0;
  if (resource === "energy") {
    let bestEnergy = 0;
    for (const b of bids) {
      if (!(b.amount >= MIN_LOT)) continue;
      const net = b.price / (1 + shipShare(b.range));
      if (net > bestEnergy) bestEnergy = net;
    }
    return bestEnergy;
  }
  if (!Number.isFinite(credit) || credit <= 0) return 0;
  let best = 0;
  for (const b of bids) {
    if (!(b.amount >= MIN_LOT)) continue;
    const net = b.price - shipShare(b.range) / credit;
    if (net > best) best = net;
  }
  return best;
}

export function effectiveWorth(resource: string, market?: Pick<Market, "usual" | "bids">): number {
  const credit = creditWorth(market);
  if (credit === null || !market) return usualWorth(resource, market);
  const bids = market.bids(resource);
  const hasBid = bids.some(bid => bid.amount >= MIN_LOT);
  const liveBest = hasBid ? takeBidNet(resource, bids, credit) * credit : null;
  const price = market.usual(resource);
  const histNet = price !== null ? price * credit - shipShare(HIST_SHIP_RANGE) : null;
  if (liveBest === null && histNet === null) return worthOf(resource);
  return Math.max(0, liveBest ?? 0, histNet ?? 0);
}

/**
 * What to ask when posting a sell offer, in credits: just under the first valid ask (<= ceiling) that leaves no
 * more than `ahead` units before us, and never below `floor` (the better of taking a live bid or `minWorth`).
 * Falls back to `max(floor, bestRawBid * 1.02)` (or `histMed`) when the ask book is empty or holds only joke walls.
 * Returns null when cheaper asks below `floor` already exceed `ahead` (meaning `takeBid` or holding wins).
 */
export function offerPrice(
  resource: string,
  bids: Quote[],
  offers: Quote[],
  histMed: number | null,
  credit: number,
  minWorth = 0,
  ahead = QUEUE_AHEAD
): number | null {
  let bestBid = 0;
  let bestRawBid = 0;
  const isEnergy = resource === "energy";
  const validCredit = Number.isFinite(credit) && credit > 0;
  for (const b of bids) {
    if (!(b.amount >= MIN_LOT)) continue;
    if (b.price > bestRawBid) bestRawBid = b.price;
    if (isEnergy) {
      const net = b.price / (1 + shipShare(b.range));
      if (net > bestBid) bestBid = net;
    } else if (validCredit) {
      const net = b.price - shipShare(b.range) / credit;
      if (net > bestBid) bestBid = net;
    }
  }
  const minCredits = credit > 0 && minWorth > 0 ? minWorth / credit : 0;
  const floor = Math.max(bestBid, minCredits) / (1 - MARKET_CUT);
  const refHigh = Math.max(bestRawBid, histMed ?? 0);
  const ceiling = refHigh > 0 ? refHigh * OFFER_CEILING_MULT : Infinity;
  const fallbackRaw =
    bestRawBid > 0
      ? thousandths(bestRawBid * OFFER_FALLBACK_MARKUP)
      : histMed !== null && histMed > 0
      ? thousandths(histMed)
      : null;
  const floorTick = floor > 0 ? thousandths(floor) : 0;
  const fallback = fallbackRaw !== null ? Math.max(floorTick, fallbackRaw) : floorTick > 0 ? floorTick : null;

  const valid: Quote[] = [];
  for (const o of offers) {
    if (o.amount >= MIN_LOT && o.price <= ceiling) valid.push(o);
  }
  if (valid.length === 0) return fallback !== null && fallback > 0 ? fallback : null;
  valid.sort(byPriceAsc);

  let before = 0;
  let price: number | null = null;
  for (const ask of valid) {
    if (ask.price - STEP < floor) {
      before += ask.amount;
      if (before > ahead) return null;
    } else {
      price = thousandths(ask.price - STEP);
      before += ask.amount;
      if (before > ahead) return price;
    }
  }
  if (price !== null && price > 0) return price;
  return before <= ahead && fallback !== null && fallback > 0 ? fallback : null;
}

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
  /** Credits missing for the next few lots. A full stock is not saved for: every room draws on one balance. */
  short: number;
  /** Energy worth gained by each credit spent on the target. */
  creditGain: number;
  /** Energy worth gained by each unit of the target. */
  gain: number;
  /** The balance does not pay for the next few lots, so the labs wait for money. */
  broke: boolean;
}

/** Lots of the scarcest ingredients the balance should always pay for. */
const LOTS_AHEAD = 5;
const NOTHING: Shopping = { needs: {}, bids: [], short: 0, creditGain: 0, gain: 0, broke: false };

interface RawInfo {
  raws: string[];
  plenty: Goods;
  each: Goods | null;
}

let cachedReactionsRef: unknown = null;
let rawInfoCache: Record<string, RawInfo> = Object.create(null) as Record<string, RawInfo>;

function rawInfoOf(target: string): RawInfo {
  if (cachedReactionsRef !== REACTIONS) {
    cachedReactionsRef = REACTIONS;
    rawInfoCache = Object.create(null) as Record<string, RawInfo>;
  }
  const hit = rawInfoCache[target];
  if (hit) return hit;
  const seen = new Set<string>();
  for (const product of recipeChain(target)) {
    const recipe = recipeOf(product);
    if (!recipe) continue;
    for (const r of recipe) {
      if (!recipeOf(r)) seen.add(r);
    }
  }
  const raws = Array.from(seen);
  const plenty: Goods = {};
  for (const r of raws) plenty[r] = Infinity;
  const each = raws.length > 0 ? planRecipe(target, 1, plenty)?.uses ?? null : null;
  const info: RawInfo = { raws, plenty, each };
  rawInfoCache[target] = info;
  return info;
}

function roomExternalBudget(market: Market, available: number): number {
  const ext = (market as Market & { roomBudget?: number }).roomBudget;
  if (typeof ext === "number" && Number.isFinite(ext)) {
    return Math.max(0, Math.min(available, ext));
  }
  const buyers = Math.max(1, (market as Market & { buyingRooms?: number }).buyingRooms ?? 1);
  return available / buyers;
}

const byBoostPick = (a: BoostPick, b: BoostPick): number => b.gainEt - a.gainEt || b.gainPerLabTick - a.gainPerLabTick;

/** What to bid for so that the labs can keep `wanted` of `target`, worth `worth` energy each, in stock. */
export function shopFor(target: string, wanted: number, worth: number, stock: Goods, market: Market): Shopping {
  const usual = market.usual("energy");
  const units = Math.floor(wanted - (stock[target] || 0));
  if (!usual || units <= 0) return NOTHING;
  const credits = market.credits ?? 0;
  const credit = 1 / (energyBidNet(market.bids("energy")) || usual);

  const { raws: names, plenty, each } = rawInfoOf(target);
  const nameCount = names.length;
  const { uses } = planRecipe(target, units, { ...stock, ...plenty, [target]: 0 })!;

  const prices = new Array<number>(nameCount);
  const costs = new Array<number>(nameCount);
  for (let i = 0; i < nameCount; i++) {
    const r = names[i];
    const offers = filterMinLot(market.asks?.(r));
    const price = bidPrice(market.bids(r), offers, credit, Infinity, QUEUE_AHEAD);
    if (price === null && (stock[r] || 0) < (uses[r] || 0)) return NOTHING;
    const p = price ?? 0;
    prices[i] = p;
    costs[i] = price === null ? usualWorth(r, market) : p * credit * (1 + MARKET_CUT);
  }
  let unitCost = 0;
  if (each) {
    for (let i = 0; i < nameCount; i++) unitCost += each[names[i]] * costs[i];
  }
  const gain = worth - unitCost;
  if (gain <= 0) return NOTHING;

  const needs: Record<string, Use> = {};
  const missingCounts = new Array<number>(nameCount);
  let most = -Infinity;
  for (let i = 0; i < nameCount; i++) {
    const r = names[i];
    const need = uses[r] || 0;
    needs[r] = { worth: costs[i], amount: need };
    const miss = Math.max(0, Math.ceil(need - (stock[r] || 0)));
    missingCounts[i] = miss;
    if (miss > most) most = miss;
  }
  const bill = (fillAmount: number): number => {
    let sum = 0;
    for (let i = 0; i < nameCount; i++) {
      const amount = missingCounts[i] - most + fillAmount;
      if (amount > 0) sum += amount * prices[i] * (1 + MARKET_CUT);
    }
    return sum;
  };
  let committed = 0;
  if (market.myOrders) {
    for (const o of market.myOrders) {
      if (o.type === "buy" && o.active && o.remainingAmount > 0) {
        committed += o.remainingAmount * o.price;
      }
    }
  }
  const available = Math.max(0, credits - committed);
  const roomCap = roomExternalBudget(market, available);
  const budget = roomCap * BID_SHARE;
  let step = 0;
  let over = most + 1;
  while (over - step > 1) {
    const mid = Math.floor((step + over) / 2);
    if (bill(mid) <= budget) step = mid;
    else over = mid;
  }
  if (step < MIN_LOT && bill(MIN_LOT) <= roomCap) step = MIN_LOT;
  const short = Math.max(0, bill(Math.min(most, LOTS_AHEAD * MIN_LOT)) - available);
  const fill = Math.min(step, most);
  const bids: Order[] = [];
  for (let i = 0; i < nameCount; i++) {
    const amount = missingCounts[i] - most + fill;
    if (amount >= MIN_LOT) bids.push({ resource: names[i], price: prices[i], amount });
  }
  return {
    needs,
    bids,
    short,
    creditGain: unitCost > 0 ? (worth * credit) / unitCost : 0,
    gain,
    broke: short > 0
  };
}

export interface RawOfferBuy {
  resource: string;
  orderId: string;
  price: number;
  amount: number;
  shipEach: number;
  unitCost: number;
  netGain: number;
  reason: "cheaperThanBid" | "urgent";
}

export function bestRawOfferBuy(
  shopping: Shopping,
  target: string,
  market: Market,
  stock: Goods,
  fuel: number,
  rawFilter: (resource: string) => boolean,
  urgentBatch: number
): RawOfferBuy | null {
  const usual = market.usual("energy");
  if (!usual || !market.asks || shopping.gain <= 0) return null;
  const credit = 1 / (energyBidNet(market.bids("energy")) || usual);
  const credits = market.credits ?? 0;
  let committed = 0;
  if (market.myOrders) {
    for (const o of market.myOrders) {
      if (o.type === "buy" && o.active && o.remainingAmount > 0) {
        committed += o.remainingAmount * o.price;
      }
    }
  }
  const available = Math.max(0, credits - committed);
  const budget = roomExternalBudget(market, available) * BID_SHARE;
  if (budget <= 0) return null;

  const evalMarket: Market = {
    ...market,
    usual: r => (r === "energy" ? 1 / credit : market.usual(r)),
    asks: r => market.asks!(r).filter(o => o.price > 0)
  };
  const { each } = rawInfoOf(target);
  const plannedBids = new Map<string, number>();
  for (const b of shopping.bids) plannedBids.set(b.resource, b.price);

  let best: RawOfferBuy | null = null;
  let bestGain = 0;
  for (const resource of Object.keys(shopping.needs)) {
    if (!rawFilter(resource)) continue;
    const needEntry = shopping.needs[resource];
    const held = stock[resource] || 0;
    const missing = Math.ceil(needEntry.amount - held);
    if (missing < MIN_LOT) continue;
    const perUnit = each?.[resource] ?? 0;
    const vWorth = perUnit > 0 ? needEntry.worth + shopping.gain / perUnit : needEntry.worth;
    if (vWorth <= 0) continue;

    let bestStandingBid = 0;
    for (const b of market.bids(resource)) {
      if (b.amount >= MIN_LOT && b.price > bestStandingBid) bestStandingBid = b.price;
    }
    const refBidPrice = Math.max(plannedBids.get(resource) ?? 0, bestStandingBid);
    const bidCost = refBidPrice > 0 ? refBidPrice * credit * (1 + MARKET_CUT) : 0;
    const cheaperTarget = bidCost > 0 ? Math.min(vWorth, bidCost + 1e-12) : 0;

    let candidate: Buy | null = null;
    let reason: RawOfferBuy["reason"] = "cheaperThanBid";
    if (cheaperTarget > 0) {
      candidate = bestBuy(resource, evalMarket, cheaperTarget, missing, fuel, budget);
    }
    if (!candidate && bestStandingBid <= 0 && held < urgentBatch) {
      const urgentNeed = Math.min(missing, Math.max(0, urgentBatch - held));
      if (urgentNeed >= MIN_LOT) {
        candidate = bestBuy(resource, evalMarket, vWorth, urgentNeed, fuel, budget);
        reason = "urgent";
      }
    }
    if (!candidate) continue;
    const netGain = candidate.amount * (vWorth - candidate.unitCost);
    if (netGain <= 0 || netGain <= bestGain) continue;
    bestGain = netGain;
    best = {
      resource,
      orderId: candidate.ask.id,
      price: candidate.ask.price,
      amount: candidate.amount,
      shipEach: shipShare(candidate.ask.range),
      unitCost: candidate.unitCost,
      netGain,
      reason
    };
  }
  return best;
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
  const energyBids = market.bids("energy");
  let best: (typeof energyBids)[number] | undefined;
  let bestNet = -Infinity;
  for (const b of energyBids) {
    if (!(b.amount >= MIN_LOT)) continue;
    const net = b.price / (1 + shipShare(b.range));
    if (net > bestNet) {
      bestNet = net;
      best = b;
    }
  }
  if (!best || bestNet * shopping.creditGain <= 1) return null;
  const ship = shipShare(best.range);
  const amount = Math.floor(
    Math.min(best.amount, spare / (1 + ship), Math.max(MIN_LOT, Math.ceil(shopping.short / best.price)))
  );
  return { order: best.id, price: best.price, amount: Math.max(0, amount), ship };
}

/** Ticks in which our upgraders use up the stock kept of a boost. */
export const BOOST_CYCLE = BOOST_LIVES * 1500;

/** Ticks `labs` need for `units` of the target when every raw good is at hand and `stock` holds the rest. */
export function labTicks(target: string, units: number, stock: Goods, labs: number): number {
  if (labs < 3) return Infinity;
  const { raws } = rawInfoOf(target);
  const goods: Goods = { ...stock, [target]: 0 };
  for (const r of raws) goods[r] = Infinity;
  const { makes } = planRecipe(target, units, goods)!;
  const denom = FIRE * labs;
  const times = REACTION_TIME as Goods;
  let sum = 0;
  for (const p of Object.keys(makes)) {
    sum += (makes[p] * firingPeriod(labs, times[p])) / denom;
  }
  return sum;
}

function boostProgressStock(target: string, uses: Record<string, Use>, stock: Goods): Goods {
  const targetWorth = uses[target]?.worth ?? 0;
  const out: Goods = {};
  for (const key of Object.keys(uses)) {
    const qty = stock[key] || 0;
    if (qty <= 0) continue;
    if (key === target || qty >= uses[key].amount || uses[key].worth > targetWorth) out[key] = qty;
  }
  return out;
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
    const held = stock[target] || 0;
    const units = Math.floor(amount - held);
    if (units < MIN_LOT) continue;
    const list = shopFor(target, amount, worth, stock, market);
    const ticks = labTicks(target, units, boostProgressStock(target, uses, stock), labs);
    const made = Math.min(units, (units * BOOST_CYCLE) / ticks);
    const total = (held + made) * list.gain;
    if (total > most) {
      best = { target, list };
      most = total;
    }
  }
  return best;
}

/** Controller points one energy gives with these creeps at work. */
export function pointsPerEnergy(creeps: Creep[]): number {
  const workBoosts = BOOSTS.work as Record<string, Record<string, number>>;
  let points = 0;
  let count = 0;
  for (const c of creeps) {
    if (c.spawning) continue;
    let workSum = 0;
    let workCount = 0;
    for (const p of c.body) {
      if (p.type !== WORK || p.hits === 0) continue;
      const boost = p.boost as string | undefined;
      workSum += (boost && workBoosts[boost]?.upgradeController) || 1;
      workCount++;
    }
    if (workCount === 0) continue;
    points += Math.floor(workSum + 1e-9);
    count += workCount;
  }
  return count === 0 ? 1 : points / count;
}

export interface BoostDemand {
  upgraderWork?: number;
  builderWork?: number;
  builderDuty?: number;
  minerSources?: number;
  minerSourceRate?: number;
  haulerCarry?: number;
  haulerMove?: number;
  haulerRoaded?: boolean;
  hunterAttack?: number;
  hunterGainEt?: number;
  hunterHeal?: number;
  hunterHealGainEt?: number;
  spawnTickWorth?: number;
}

const addPartUses = (
  uses: Record<string, Use>,
  part: string,
  effect: string,
  parts: number,
  worthOfFactor: (factor: number) => number,
  held: Record<string, number>
): void => {
  if (parts <= 0) return;
  const wanted = parts * LAB_BOOST_MINERAL * BOOST_LIVES;
  let covered = 0;
  for (const { boost, factor } of boostFactorsOf(part, effect)) {
    const worth = worthOfFactor(factor);
    if (worth > 0) uses[boost] = { worth, amount: Math.max(0, wanted - covered) };
    covered += held[boost] || 0;
  }
};

const addScaledUses = (
  uses: Record<string, Use>,
  part: string,
  effect: string,
  plainParts: number,
  partsPerLife: (factor: number) => number,
  worthOfFactor: (factor: number) => number,
  held: Record<string, number>,
  keep: (boost: string, factor: number, boostedParts: number) => boolean = () => true
): void => {
  if (plainParts <= 0) return;
  let coveredLives = 0;
  for (const { boost, factor } of boostFactorsOf(part, effect)) {
    const boostedParts = partsPerLife(factor);
    if (boostedParts <= 0) continue;
    if (keep(boost, factor, boostedParts)) {
      const worth = worthOfFactor(factor);
      if (worth > 0) {
        const remainingLives = Math.max(0, BOOST_LIVES - coveredLives);
        uses[boost] = { worth, amount: Math.ceil(remainingLives * boostedParts) * LAB_BOOST_MINERAL };
      }
    }
    coveredLives += (held[boost] || 0) / (LAB_BOOST_MINERAL * boostedParts);
  }
};

export function roleBoostUses(demand: BoostDemand, held: Record<string, number>): Record<string, Use> {
  const uses: Record<string, Use> = {};
  const spawnWorth = Math.max(0, demand.spawnTickWorth ?? 0);
  if ((demand.upgraderWork ?? 0) > 0) {
    Object.assign(uses, upgraderUses(demand.upgraderWork!, held));
  }
  const builderWork = demand.builderWork ?? 0;
  if (builderWork > 0) {
    const duty = Math.max(0, Math.min(1, demand.builderDuty ?? 1));
    addPartUses(uses, WORK, "build", builderWork, f => boostWorth(f, BUILD_POWER * duty), held);
  }
  const minerSources = demand.minerSources ?? 0;
  if (minerSources > 0) {
    const sourceRate = demand.minerSourceRate ?? SOURCE_RATE;
    const plainWork = Math.ceil(sourceRate / HARVEST_POWER);
    const minerWork = (factor: number): number => Math.ceil(sourceRate / (HARVEST_POWER * factor));
    const dominated = new Set<string>();
    let bestWork = plainWork;
    const harvestFactors = boostFactorsOf(WORK, "harvest");
    for (let i = harvestFactors.length - 1; i >= 0; i--) {
      const { boost, factor } = harvestFactors[i];
      const work = minerWork(factor);
      if (work >= bestWork) dominated.add(boost);
      else bestWork = work;
    }
    const minerPartValue = PART_COST.work + PART_COST.move / 2 + 1.5 * SPAWN_TICKS_PER_PART * spawnWorth;
    addScaledUses(
      uses,
      WORK,
      "harvest",
      minerSources,
      f => minerSources * minerWork(f),
      f => {
        const work = minerWork(f);
        return (((plainWork - work) * minerPartValue) / work - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL;
      },
      held,
      boost => !dominated.has(boost)
    );
  }
  const haulerCarry = demand.haulerCarry ?? 0;
  if (haulerCarry > 0) {
    const moveParts = demand.haulerRoaded ? 0.5 : 1;
    const moveCost = demand.haulerRoaded ? PART_COST.move / 2 : PART_COST.move;
    const carryPartValue = PART_COST.carry + moveCost + (1 + moveParts) * SPAWN_TICKS_PER_PART * spawnWorth;
    addScaledUses(
      uses,
      CARRY,
      "capacity",
      haulerCarry,
      f => Math.ceil(haulerCarry / f),
      f => ((f - 1) * carryPartValue - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL,
      held
    );
  }
  const haulerMove = demand.haulerMove ?? 0;
  if (haulerMove > 0) {
    const movePartValue = PART_COST.move + SPAWN_TICKS_PER_PART * spawnWorth;
    addScaledUses(
      uses,
      MOVE,
      "fatigue",
      haulerMove,
      f => Math.ceil(haulerMove / f),
      f => ((f - 1) * movePartValue - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL,
      held
    );
  }
  const hunterAttack = demand.hunterAttack ?? 0;
  if (hunterAttack > 0) {
    const extraPerDose =
      (demand.hunterGainEt ?? 0) > 0 ? ((demand.hunterGainEt ?? 0) * CREEP_LIFE_TIME) / hunterAttack : 0;
    const attackPartValue = FIGHT_PART_COST.attack + PART_COST.move + 2 * SPAWN_TICKS_PER_PART * spawnWorth;
    addPartUses(
      uses,
      ATTACK,
      "attack",
      hunterAttack,
      f => ((f - 1) * attackPartValue + extraPerDose - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL,
      held
    );
  }
  const hunterHeal = demand.hunterHeal ?? 0;
  if (hunterHeal > 0) {
    const extraPerDose =
      (demand.hunterHealGainEt ?? 0) > 0 ? ((demand.hunterHealGainEt ?? 0) * CREEP_LIFE_TIME) / hunterHeal : 0;
    const loWorth = (extraPerDose - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL;
    if (loWorth > 0) {
      addScaledUses(
        uses,
        HEAL,
        "heal",
        hunterHeal,
        () => hunterHeal,
        () => loWorth,
        held,
        boost => boost === "LO"
      );
    }
  }
  return uses;
}

export interface BoostDose {
  mineral: string;
  parts: number;
}

export interface BoostOption {
  boosts: BoostDose[];
  plainBillEt: number;
  boostedBillEt: number;
  extraOutputEt?: number;
  plainSpawnPartsEt?: number;
  boostedSpawnPartsEt?: number;
  spawnTickWorth?: number;
  lifeTicks?: number;
  mineralCosts?: Record<string, number>;
  credit?: number;
  market?: Market;
  stock?: Goods;
  labs?: number;
}

export interface BoostPrice {
  boosts: string[];
  billSavingsEt: number;
  extraOutputEt: number;
  mineralCostEt: number;
  labEnergyEt: number;
  netGainEt: number;
  labTicksNeeded: number;
  worthwhile: boolean;
}

const compoundUnitCost = (target: string, market: Market, creditOverride?: number): number | null => {
  const energyRate = energyBidNet(market.bids("energy")) || market.usual("energy") || 0;
  const credit = creditOverride ?? (energyRate > 0 ? 1 / energyRate : 0);
  if (credit <= 0) return null;
  const { raws, each } = rawInfoOf(target);
  if (raws.length === 0 || !each) return null;
  let total = 0;
  for (const r of raws) {
    const offers = filterMinLot(market.asks?.(r));
    const price = bidPrice(market.bids(r), offers, credit, Infinity, QUEUE_AHEAD);
    if (price === null) return null;
    total += (each[r] || 0) * price * credit * (1 + MARKET_CUT);
  }
  return total;
};

export function compoundFallbackCost(target: string, market?: Market): number {
  const credit = creditWorth(market);
  if (credit === null) return 0;
  const direct = market?.usual(target) ?? null;
  if (direct !== null) return direct * credit;
  const { raws, each } = rawInfoOf(target);
  if (raws.length === 0 || !each) return usualWorth(target, market);
  let total = 0;
  for (const r of raws) {
    total += (each[r] || 0) * usualWorth(r, market);
  }
  return total;
}

export function boostNetGainEt(option: BoostOption): BoostPrice {
  const boosts: BoostDose[] = [];
  const names: string[] = [];
  for (const b of option.boosts) {
    if (b.parts > 0) {
      boosts.push(b);
      names.push(b.mineral);
    }
  }
  const billSavingsEt = option.plainBillEt - option.boostedBillEt;
  const extraOutputEt = option.extraOutputEt ?? 0;
  const life = option.lifeTicks ?? CREEP_LIFE_TIME;
  if (life <= 0) {
    return {
      boosts: names,
      billSavingsEt,
      extraOutputEt,
      mineralCostEt: 0,
      labEnergyEt: 0,
      netGainEt: 0,
      labTicksNeeded: 0,
      worthwhile: false
    };
  }
  let mineralCostEt = 0;
  let labEnergyEt = 0;
  let labTicksNeeded = 0;
  const hasLabs = Boolean(option.labs && option.labs >= 3);
  const stockLeft: Goods | null = hasLabs ? { ...(option.stock ?? {}) } : null;
  for (const { mineral, parts } of boosts) {
    const units = parts * LAB_BOOST_MINERAL;
    labEnergyEt += (parts * LAB_BOOST_ENERGY) / life;
    let unitCost: number | null;
    if (option.mineralCosts && option.mineralCosts[mineral] !== undefined) {
      unitCost = option.mineralCosts[mineral];
    } else if (option.market) {
      unitCost = compoundUnitCost(mineral, option.market, option.credit);
    } else {
      unitCost = 0;
    }
    if (unitCost === null) {
      return {
        boosts: names,
        billSavingsEt,
        extraOutputEt,
        mineralCostEt: Infinity,
        labEnergyEt,
        netGainEt: -Infinity,
        labTicksNeeded: Infinity,
        worthwhile: false
      };
    }
    mineralCostEt += (units * unitCost) / life;
    if (stockLeft !== null) {
      const held = stockLeft[mineral] || 0;
      const needed = Math.max(0, units - held);
      stockLeft[mineral] = Math.max(0, held - units);
      if (needed > 0) labTicksNeeded += labTicks(mineral, needed, stockLeft, option.labs!);
    }
  }
  const spawnSavingsEt =
    ((option.plainSpawnPartsEt ?? 0) - (option.boostedSpawnPartsEt ?? 0)) *
    SPAWN_TICKS_PER_PART *
    Math.max(0, option.spawnTickWorth ?? 0);
  const netGainEt = billSavingsEt + extraOutputEt + spawnSavingsEt - mineralCostEt - labEnergyEt;
  return {
    boosts: names,
    billSavingsEt,
    extraOutputEt,
    mineralCostEt,
    labEnergyEt,
    netGainEt,
    labTicksNeeded,
    worthwhile: Number.isFinite(netGainEt) && netGainEt > 0
  };
}

export interface BoostPick {
  target: string;
  list: Shopping;
  units: number;
  labTicks: number;
  gainEt: number;
  gainPerLabTick: number;
}

export interface BoostPlan {
  uses: Record<string, Use>;
  ranked: BoostPick[];
  best: BoostPick | null;
}

export function bestBoostPlan(labs: number, demand: BoostDemand, held: Goods, owned: Goods, market: Market): BoostPlan {
  const uses = roleBoostUses(demand, held);
  if (labs < 3) return { uses, ranked: [], best: null };
  const ranked: BoostPick[] = [];
  for (const target of Object.keys(uses)) {
    const { worth, amount } = uses[target];
    const heldOwned = owned[target] || 0;
    const units = Math.floor(amount - heldOwned);
    if (units < LAB_BOOST_MINERAL || worth <= 0) continue;
    const list = shopFor(target, amount, worth, owned, market);
    if (list.gain <= 0) continue;
    const ticks = labTicks(target, units, boostProgressStock(target, uses, owned), labs);
    if (!Number.isFinite(ticks) || ticks <= 0) continue;
    const made = Math.min(units, (units * BOOST_CYCLE) / ticks);
    const gainEt = ((heldOwned + made) * list.gain) / BOOST_CYCLE;
    const gainPerLabTick = (units * list.gain) / ticks;
    ranked.push({ target, list, units, labTicks: ticks, gainEt, gainPerLabTick });
  }
  ranked.sort(byBoostPick);
  return { uses, ranked, best: ranked[0] ?? null };
}

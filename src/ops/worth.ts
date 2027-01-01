import { RAW_MINERAL_CAP } from "../primitives";

/** What a unit of a resource is worth in energy before any market has priced it. */
const WORTH: Record<string, number> = { energy: 1, H: 1.5, O: 1.5, U: 1.5, L: 1.5, K: 1.5, Z: 1.5, X: 4 };

/** A raw mineral stocked beyond this adds nothing. */
export const ORE_CAP = RAW_MINERAL_CAP;

/** Fewer units than this are not worth a deal. */
export const MIN_LOT = 100;

export const worthOf = (resource: string): number => WORTH[resource] ?? 0;

/** One use of a good: energy worth a unit, and how much stock it calls for. */
export interface Use {
  worth: number;
  amount: number;
}

export interface Bid {
  id: string;
  /** Credits a unit. */
  price: number;
  amount: number;
  /** Rooms between the buyer's terminal and ours. */
  range: number;
}

export interface MyOrder {
  id: string;
  type: "buy" | "sell";
  resourceType: string;
  roomName: string;
  price: number;
  remainingAmount: number;
  active: boolean;
}

/** The market as the plan reads it. */
export interface Market {
  /** The usual price of a resource over the last days, in credits, or null when it has none. */
  usual(resource: string): number | null;
  /** Units that change hands on a usual day, or null when that is not known. */
  traded?(resource: string): number | null;
  /** Other players' standing buy orders. */
  bids(resource: string): Bid[];
  /** Other players' standing sell orders. */
  asks?(resource: string): Bid[];
  /** Credits held. */
  credits?: number;
  myOrders?: MyOrder[];
}

export interface Sale {
  bid: Bid;
  amount: number;
  /** Stock in the terminal below which this bid no longer beats keeping the rest. */
  leave: number;
  /** Energy worth a unit, after shipping. */
  net: number;
}

/** The middle day, so that one odd day does not move the price. */
export function median(prices: number[]): number | null {
  if (prices.length === 0) return null;
  const sorted = [...prices].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

/** Energy burnt to ship one unit over `range` rooms. */
export const shipShare = (range: number): number => 1 - Math.exp(-range / 30);

/** The most that ships for the same fee as `amount`: the game rounds the fee up to whole energy. */
export function fullLot(amount: number, range: number): number {
  const ship = shipShare(range);
  if (ship <= 0) return amount;
  const fee = Math.ceil(amount * ship);
  const most = Math.floor(fee / ship);
  return Math.max(amount, Math.ceil(most * ship) > fee ? most - 1 : most);
}

/** The energy one credit buys, or null when energy has no price. */
export function creditWorth(market: Pick<Market, "usual"> | undefined): number | null {
  const price = market?.usual("energy") ?? null;
  return price !== null && price > 0 ? 1 / price : null;
}

/** What a unit usually fetches, in energy. */
export function usualWorth(resource: string, market?: Pick<Market, "usual">): number {
  const credit = creditWorth(market);
  const price = market?.usual(resource) ?? null;
  return credit !== null && price !== null ? price * credit : worthOf(resource);
}

/** What the next unit is worth when `stock` are already kept: less the fuller the stock, nothing at the cap. */
export const keepWorth = (usual: number, stock: number): number => usual * Math.max(0, 1 - stock / ORE_CAP);

/** A store this full or less costs nothing to keep, so nothing in it sells below its usual price. */
export const HOLD_SHARE = 0.25;

/** What a seller holds out for: the usual price while there is room, then less the fuller the store, nothing at the cap. */
export const holdWorth = (usual: number, stock: number): number =>
  Math.min(usual, keepWorth(usual, stock) / (1 - HOLD_SHARE));

/** A good that trades less than this a day has no price worth waiting for: one lot would be over a twentieth of it. */
const THIN_VOLUME = 100000;

export const isThin = (resource: string, market: Pick<Market, "traded">): boolean =>
  (market.traded?.(resource) ?? Infinity) < THIN_VOLUME;

export const HIST_SHIP_RANGE = 30;

export function resaleWorth(resource: string, market?: Market): number {
  const credit = creditWorth(market);
  if (!market || credit === null) return worthOf(resource);
  let bestBid = 0;
  let hasBid = false;
  for (const b of market.bids(resource)) {
    if (b.amount < MIN_LOT) continue;
    hasBid = true;
    const net = b.price * credit - shipShare(b.range);
    if (net > bestBid) bestBid = net;
  }
  if (isThin(resource, market)) return bestBid;
  const price = market.usual(resource);
  if (price === null && !hasBid) return worthOf(resource);
  const histNet = price !== null ? Math.max(0, price * credit - shipShare(HIST_SHIP_RANGE)) : 0;
  return Math.max(bestBid, histNet);
}

/**
 * The bid that gains the most over keeping the ore, and how much of it to serve: down to the stock at which
 * keeping is worth as much, and no more than `fuel` ships. `inUse` is what a unit is worth to the labs. What our own
 * creeps want (`own`) goes only to a bid that pays more than it saves them. Null when keeping beats every bid.
 */
export function bestSale(
  ore: string,
  market: Market,
  stock: number,
  atTerminal: number,
  fuel: number,
  inUse = 0,
  own?: Use
): Sale | null {
  const credit = creditWorth(market);
  if (credit === null) return null;
  const usual = isThin(ore, market) ? inUse : Math.max(inUse, usualWorth(ore, market));
  let best: Sale | null = null;
  let bestGain = 0;
  for (const bid of market.bids(ore)) {
    const ship = shipShare(bid.range);
    const net = bid.price * credit - ship;
    if (net <= holdWorth(usual, stock)) continue;
    const keep = net < usual ? ORE_CAP * (1 - (1 - HOLD_SHARE) * (net / usual)) : 0;
    const wanted = own && net <= own.worth ? own.amount : 0;
    const leave = Math.max(0, Math.ceil(Math.max(keep, wanted) - (stock - atTerminal)));
    const amount = Math.floor(Math.min(bid.amount, atTerminal - leave, ship > 0 ? fuel / ship : Infinity));
    if (amount < MIN_LOT) continue;
    const gain = amount * (net - holdWorth(usual, stock - amount / 2));
    if (gain > bestGain) {
      best = { bid, amount, leave, net };
      bestGain = gain;
    }
  }
  return best;
}

const MARKET_FEE = 0.05;
const SPREAD_RATIO = (1 + MARKET_FEE) / (1 - MARKET_FEE);
const INVERSE_SPREAD_RATIO = (1 - MARKET_FEE) / (1 + MARKET_FEE);

export interface Buy {
  ask: Bid;
  amount: number;
  unitCost: number;
  netGain: number;
}

export interface OrderPlan {
  action: "none" | "create" | "reprice" | "extend";
  price: number;
  amount: number;
  fee: number;
}

export const buyCostEach = (ask: Bid, credit: number): number => ask.price * credit + shipShare(ask.range);

export function bestBuy(
  resource: string,
  market: Market | undefined,
  targetWorth: number,
  need: number,
  fuel: number,
  maxCredits: number
): Buy | null {
  if (!market?.asks || need < MIN_LOT || maxCredits < 0) return null;
  const credit = creditWorth(market);
  if (credit === null) return null;
  let best: Buy | null = null;
  let bestGain = 0;
  for (const ask of market.asks(resource)) {
    const ship = shipShare(ask.range);
    const unitCost = buyCostEach(ask, credit);
    if (unitCost >= targetWorth) continue;
    const amount = Math.floor(
      Math.min(need, ask.amount, ship > 0 ? fuel / ship : Infinity, ask.price > 0 ? maxCredits / ask.price : Infinity)
    );
    if (amount < MIN_LOT) continue;
    const netGain = amount * (targetWorth - unitCost);
    if (netGain > bestGain) {
      best = { ask, amount, unitCost, netGain };
      bestGain = netGain;
    }
  }
  return best;
}

export function fairPrice(
  regionalAvg: number,
  shardAvg: number,
  nRegional: number,
  shipCredits: number,
  k = 5
): number {
  const n = Math.max(0, nRegional);
  const w = n + k > 0 ? n / (n + k) : 0;
  const cap = Math.max(0, shipCredits);
  const diff = Math.max(-cap, Math.min(cap, regionalAvg - shardAvg));
  return shardAvg + w * diff;
}

export function tiltedValue(fair: number, stock: number, target: number, scale: number, tilt: number): number {
  if (scale <= 0) return Math.max(0, fair);
  return Math.max(0, fair * (1 - (tilt * (stock - target)) / scale));
}

const feeOf = (price: number, amount: number): number => Math.ceil(price * amount * MARKET_FEE);

function capOrderAmount(
  wanted: number,
  price: number,
  creditsFree: number,
  budget: number,
  includeNotional: boolean
): number {
  if (wanted <= 0 || price <= 0 || creditsFree < 0) return 0;
  let qty = Math.min(wanted, Math.floor(Math.floor(creditsFree) / (price * MARKET_FEE)));
  if (includeNotional) {
    if (budget <= 0) return 0;
    qty = Math.min(qty, Math.floor(budget / (price * (1 + MARKET_FEE))));
    if (qty > 0 && qty * price + feeOf(price, qty) > budget) {
      qty = Math.max(0, Math.floor((budget - feeOf(price, qty)) / price));
    }
  }
  if (qty > 0 && feeOf(price, qty) > creditsFree) {
    qty = Math.max(0, Math.floor((Math.floor(creditsFree) - 1) / (price * MARKET_FEE)));
  }
  return Math.max(0, qty);
}

export function orderAction(
  side: "buy" | "sell",
  fair: number,
  existingOrder: MyOrder | null,
  amount: number,
  creditsFree: number,
  creditCapShare = 0.25,
  repriceThreshold = 0.03,
  pairedPrice?: number
): OrderPlan {
  let price = fair;
  if (pairedPrice !== undefined && pairedPrice > 0) {
    price =
      side === "sell"
        ? Math.max(price, pairedPrice * SPREAD_RATIO)
        : Math.min(price, pairedPrice * INVERSE_SPREAD_RATIO);
  }
  if (!Number.isFinite(price) || price <= 0) return { action: "none", price: 0, amount: 0, fee: 0 };

  const wanted = Math.floor(Math.max(0, amount));
  const cap = Math.max(0, creditCapShare * Math.max(0, creditsFree));
  const hasOrder = existingOrder !== null && existingOrder.active && existingOrder.remainingAmount > 0;

  if (!hasOrder) {
    const qty = capOrderAmount(wanted, price, creditsFree, cap, side === "buy");
    if (qty <= 0) return { action: "none", price, amount: 0, fee: 0 };
    return { action: "create", price, amount: qty, fee: feeOf(price, qty) };
  }

  const oldPrice = existingOrder.price;
  const rem = existingOrder.remainingAmount;
  const outsideDeadband = oldPrice <= 0 || Math.abs(price - oldPrice) > oldPrice * Math.max(0, repriceThreshold);

  if (outsideDeadband) {
    if (price > oldPrice) {
      const fee = Math.ceil((price - oldPrice) * rem * MARKET_FEE);
      if (fee > creditsFree) return { action: "none", price: oldPrice, amount: 0, fee: 0 };
      if (side === "buy" && price * rem + fee > cap) return { action: "none", price: oldPrice, amount: 0, fee: 0 };
      return { action: "reprice", price, amount: rem, fee };
    }
    return { action: "reprice", price, amount: rem, fee: 0 };
  }

  if (wanted > rem) {
    const budget = side === "buy" ? Math.max(0, cap - oldPrice * rem) : Infinity;
    const qty = capOrderAmount(wanted - rem, oldPrice, creditsFree, budget, side === "buy");
    if (qty > 0) return { action: "extend", price: oldPrice, amount: qty, fee: feeOf(oldPrice, qty) };
  }

  return { action: "none", price: oldPrice, amount: 0, fee: 0 };
}

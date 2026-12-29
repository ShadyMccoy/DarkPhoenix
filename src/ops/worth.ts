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

/** The market as the plan reads it. */
export interface Market {
  /** The usual price of a resource over the last days, in credits, or null when it has none. */
  usual(resource: string): number | null;
  /** Other players' standing buy orders. */
  bids(resource: string): Bid[];
  /** Other players' standing sell orders. */
  offers(resource: string): Bid[];
  /** Credits held. */
  credits: number;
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

/** The energy one credit buys, or null when energy has no price. */
export function creditWorth(market: Market | undefined): number | null {
  const price = market?.usual("energy") ?? null;
  return price !== null && price > 0 ? 1 / price : null;
}

/** What a unit usually fetches, in energy. */
export function usualWorth(resource: string, market?: Market): number {
  const credit = creditWorth(market);
  const price = market?.usual(resource) ?? null;
  return credit !== null && price !== null ? price * credit : worthOf(resource);
}

/** What the next unit is worth when `stock` are already kept: less the fuller the stock, nothing at the cap. */
export const keepWorth = (usual: number, stock: number): number => usual * Math.max(0, 1 - stock / ORE_CAP);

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
  const usual = Math.max(inUse, usualWorth(ore, market));
  let best: Sale | null = null;
  let bestGain = 0;
  for (const bid of market.bids(ore)) {
    const ship = shipShare(bid.range);
    const net = bid.price * credit - ship;
    if (net <= keepWorth(usual, stock)) continue;
    const keep = usual > 0 ? Math.max(0, ORE_CAP * (1 - net / usual)) : 0;
    const wanted = own && net <= own.worth ? own.amount : 0;
    const leave = Math.max(0, Math.ceil(Math.max(keep, wanted) - (stock - atTerminal)));
    const amount = Math.floor(Math.min(bid.amount, atTerminal - leave, ship > 0 ? fuel / ship : Infinity));
    if (amount < MIN_LOT) continue;
    const gain = amount * (net - keepWorth(usual, stock - amount / 2));
    if (gain > bestGain) {
      best = { bid, amount, leave, net };
      bestGain = gain;
    }
  }
  return best;
}

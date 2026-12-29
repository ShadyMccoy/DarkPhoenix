import { Use, shipShare } from "./worth";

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
export const energyBidNet = (bids: { price: number; range: number }[]): number =>
  bids.reduce((best, b) => Math.max(best, b.price / (1 + shipShare(b.range))), 0);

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

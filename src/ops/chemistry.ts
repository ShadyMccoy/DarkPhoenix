import { FIRE, Goods, LabGoal, firingPeriod, largestBatch, planRecipe, recipeChain } from "./labs";
import { HIST_SHIP_RANGE, MIN_LOT, Market, Use, creditWorth, isThin, keepWorth, shipShare, worthOf } from "./worth";

export const BATCH = 1000;
const SWITCH_GAIN = 1.2;

export interface LabChoice {
  goal: LabGoal;
  gainEt: number;
  reactEt: number;
  inUse: Goods;
}

export type Uses = Record<string, Use>;

interface Valuation {
  thin: boolean;
  floor: number;
  bids: Use[];
  tranches: Use[];
}

function validBids(resource: string, market: Market, credit: number): Use[] {
  const out: Use[] = [];
  for (const b of market.bids(resource)) {
    if (b.amount < MIN_LOT) continue;
    const worth = b.price * credit - shipShare(b.range);
    if (worth > 0) out.push({ worth, amount: b.amount });
  }
  return out;
}

function trancheMeanWorth(tranches: Use[], floor: number, from: number, to: number): number {
  if (to <= from) return 0;
  if (tranches.length === 0) return floor;
  const sorted = tranches.slice().sort((a, b) => b.worth - a.worth);
  let pos = 0;
  let total = 0;
  for (const { worth, amount } of sorted) {
    if (worth <= floor || amount <= 0) continue;
    const end = pos + amount;
    const lo = Math.max(from, pos);
    const hi = Math.min(to, end);
    if (hi > lo) total += (hi - lo) * (worth - floor);
    pos = end;
    if (pos >= to) break;
  }
  return floor + total / (to - from);
}

function valuate(resource: string, stock: number, market?: Market, own?: Use): Valuation {
  const credit = creditWorth(market);
  if (!market || credit === null) {
    const fallbackFloor = keepWorth(worthOf(resource), stock);
    const fallbackTranches = own && own.amount > 0 && own.worth > fallbackFloor ? [own] : [];
    return { thin: true, floor: fallbackFloor, bids: [], tranches: fallbackTranches };
  }
  const thin = isThin(resource, market);
  const bids = validBids(resource, market, credit);
  const price = thin ? null : market.usual(resource);
  const base = thin
    ? 0
    : price !== null
    ? Math.max(0, price * credit - shipShare(HIST_SHIP_RANGE))
    : bids.length > 0
    ? 0
    : worthOf(resource);
  const floor = keepWorth(base, stock);
  const tranches = own && own.amount > 0 && own.worth > floor ? [...bids, own] : bids;
  return { thin, floor, bids, tranches };
}

function givenUp(resource: string, amount: number, stock: number, market?: Market, own?: Use): number {
  const { floor, tranches } = valuate(resource, stock, market, own);
  return trancheMeanWorth(tranches, floor, Math.max(0, stock - amount), stock);
}

function batchSizes(have: number, thin: boolean, bids: Use[], own?: Use): number[] {
  const sizes: number[] = [];
  const add = (n: number): void => {
    if (n >= FIRE && n <= BATCH && !sizes.includes(n)) sizes.push(n);
  };
  const ownAmount = own?.amount ?? 0;
  const ownBatch = Math.ceil((ownAmount - have) / FIRE) * FIRE;
  if (!thin) {
    add(BATCH);
    if (ownBatch > 0 && ownBatch < BATCH) add(ownBatch);
    return sizes;
  }
  const bidDepth = bids.reduce((sum, b) => sum + b.amount, 0);
  const totalBatch = Math.floor((ownAmount + bidDepth - have) / FIRE) * FIRE;
  const bidBatch = Math.floor((bidDepth - have) / FIRE) * FIRE;
  if (ownBatch > 0) add(Math.min(BATCH, ownBatch));
  if (totalBatch > 0) add(Math.min(BATCH, totalBatch));
  if (bidBatch > 0) add(Math.min(BATCH, bidBatch));
  return sizes;
}

function weigh(
  target: string,
  labs: number,
  held: Goods,
  owned: Goods,
  hire: number,
  most: number,
  uses: Uses,
  val: Valuation,
  market?: Market
): LabChoice | null {
  const have = owned[target] || 0;
  const batch =
    most >= FIRE &&
    trancheMeanWorth(val.tranches, val.floor, have, have + most) > 0 &&
    largestBatch(target, FIRE, most, held);
  const recipe = batch && planRecipe(target, batch, held);
  if (!batch || !recipe) return null;
  const { uses: spent, makes } = recipe;
  const price = (r: string): number => givenUp(r, spent[r], owned[r] || 0, market, uses[r]);
  const cost = Object.keys(spent).reduce((sum, r) => sum + spent[r] * price(r), 0);
  const time = Object.keys(makes).reduce(
    (sum, p) => sum + (makes[p] * firingPeriod(labs, (REACTION_TIME as Goods)[p])) / (FIRE * labs),
    0
  );
  const gain = batch * trancheMeanWorth(val.tranches, val.floor, have, have + batch) - cost;
  if (batch < BATCH && gain <= hire) return null;
  const inUse: Goods = {};
  for (const r of Object.keys(spent)) inUse[r] = price(r) + gain / spent[r];
  const reacted = Object.values(makes).reduce((sum, n) => sum + n, 0);
  return { goal: { target, batch }, gainEt: gain / time, reactEt: reacted / time, inUse };
}

export function chooseGoal(
  labs: number,
  held: Goods,
  owned: Goods,
  upkeepEt: number,
  hire: number,
  market?: Market,
  current?: string,
  uses: Uses = {}
): LabChoice | null {
  let best: LabChoice | null = null;
  const rank = (c: LabChoice): number => (c.gainEt - upkeepEt) * (c.goal.target === current ? SWITCH_GAIN : 1);
  for (const target of Object.keys(REACTION_TIME)) {
    if (recipeChain(target).length === 0) continue;
    const have = owned[target] || 0;
    const val = valuate(target, have, market, uses[target]);
    if (val.floor === 0 && val.tranches.length === 0) continue;
    for (const most of batchSizes(have, val.thin, val.bids, uses[target])) {
      const choice = weigh(target, labs, held, owned, hire, most, uses, val, market);
      if (choice && choice.gainEt > upkeepEt && (!best || rank(choice) > rank(best))) best = choice;
    }
  }
  return best;
}

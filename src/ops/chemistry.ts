import { FIRE, Goods, LabGoal, firingPeriod, largestBatch, planRecipe, recipeChain } from "./labs";
import { Market, Use, creditWorth, keepWorth, shipShare, usualWorth } from "./worth";

/** Units of the target worked towards at once: change-overs cost little beyond this. */
export const BATCH = 1000;
/** Another target must gain this much more before the labs change over to it. */
const SWITCH_GAIN = 1.2;

export interface LabChoice {
  goal: LabGoal;
  /** Energy worth gained per tick of lab time, before the tender's price. */
  gainEt: number;
  /** Units reacted per tick over all steps. */
  reactEt: number;
  /** What one more unit of each ingredient is worth to the labs. */
  inUse: Goods;
}

/** What the units between two stocks are worth each: those our own creeps want at what they save, the rest at `keep`. */
function meanWorth(keep: number, from: number, to: number, own?: Use): number {
  if (!own || own.worth <= keep || to <= from) return keep;
  const wanted = Math.max(0, Math.min(to, own.amount) - from);
  return keep + ((own.worth - keep) * wanted) / (to - from);
}

/** What giving up `amount` units costs each: what keeping them is worth, or the best bid for all of them. */
function givenUp(resource: string, amount: number, stock: number, market?: Market, own?: Use): number {
  const usual = keepWorth(usualWorth(resource, market), stock);
  const keep = meanWorth(usual, Math.max(0, stock - amount), stock, own);
  const credit = creditWorth(market);
  if (!market || credit === null) return keep;
  const bids = market.bids(resource).filter(b => b.amount >= amount);
  return Math.max(keep, ...bids.map(b => b.price * credit - shipShare(b.range)));
}

/** What our own creeps want of each good. */
export type Uses = Record<string, Use>;

/** A full batch, or only what our own creeps still want when the rest would not pay. */
function batchSizes(target: string, owned: Goods, uses: Uses): number[] {
  const wanted = (uses[target]?.amount ?? 0) - (owned[target] || 0);
  const own = Math.ceil(wanted / FIRE) * FIRE;
  return own > 0 && own < BATCH ? [BATCH, own] : [BATCH];
}

function weigh(
  target: string,
  labs: number,
  held: Goods,
  owned: Goods,
  hire: number,
  most: number,
  uses: Uses,
  market?: Market
): LabChoice | null {
  const have = owned[target] || 0;
  const usual = keepWorth(usualWorth(target, market), have);
  const batch =
    most >= FIRE && meanWorth(usual, have, have + most, uses[target]) > 0 && largestBatch(target, FIRE, most, held);
  const recipe = batch && planRecipe(target, batch, held);
  if (!batch || !recipe) return null;
  const { uses: spent, makes } = recipe;
  const price = (r: string): number => givenUp(r, spent[r], owned[r] || 0, market, uses[r]);
  const cost = Object.keys(spent).reduce((sum, r) => sum + spent[r] * price(r), 0);
  const time = Object.keys(makes).reduce(
    (sum, p) => sum + (makes[p] * firingPeriod(labs, (REACTION_TIME as Goods)[p])) / (FIRE * labs),
    0
  );
  const gain = batch * meanWorth(usual, have, have + batch, uses[target]) - cost;
  if (batch < BATCH && gain <= hire) return null;
  const inUse: Goods = {};
  for (const r of Object.keys(spent)) inUse[r] = price(r) + gain / spent[r];
  const reacted = Object.values(makes).reduce((sum, n) => sum + n, 0);
  return { goal: { target, batch }, gainEt: gain / time, reactEt: reacted / time, inUse };
}

/**
 * The compound that gains most per tick of lab time, and none when nothing gains more than `upkeepEt`, the price of
 * the tender. `held` is within the labs' reach, `owned` is all the room has. The last of the stock must also
 * earn `hire`, the price of a tender still to be bought. `uses` is what our own creeps want.
 */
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
    for (const most of batchSizes(target, owned, uses)) {
      const choice = weigh(target, labs, held, owned, hire, most, uses, market);
      if (choice && choice.gainEt > upkeepEt && (!best || rank(choice) > rank(best))) best = choice;
    }
  }
  return best;
}

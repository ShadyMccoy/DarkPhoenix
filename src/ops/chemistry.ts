import { FIRE, Goods, LabGoal, firingPeriod, largestBatch, planRecipe, recipeChain } from "./labs";
import { Market, creditWorth, keepWorth, shipShare, usualWorth } from "./worth";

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

/** What giving up `amount` units costs each: what keeping them is worth, or the best bid for all of them. */
function givenUp(resource: string, amount: number, stock: number, market?: Market): number {
  const keep = keepWorth(usualWorth(resource, market), stock);
  const credit = creditWorth(market);
  if (!market || credit === null) return keep;
  const bids = market.bids(resource).filter(b => b.amount >= amount);
  return Math.max(keep, ...bids.map(b => b.price * credit - shipShare(b.range)));
}

function weigh(
  target: string,
  labs: number,
  held: Goods,
  owned: Goods,
  hire: number,
  market?: Market
): LabChoice | null {
  const worth = keepWorth(usualWorth(target, market), owned[target] || 0);
  if (worth <= 0) return null;
  const batch = largestBatch(target, FIRE, BATCH, held);
  const recipe = batch && planRecipe(target, batch, held);
  if (!batch || !recipe) return null;
  const { uses, makes } = recipe;
  const price = (r: string): number => givenUp(r, uses[r], owned[r] || 0, market);
  const cost = Object.keys(uses).reduce((sum, r) => sum + uses[r] * price(r), 0);
  const time = Object.keys(makes).reduce(
    (sum, p) => sum + (makes[p] * firingPeriod(labs, (REACTION_TIME as Goods)[p])) / (FIRE * labs),
    0
  );
  const gain = batch * worth - cost;
  if (batch < BATCH && gain <= hire) return null;
  const inUse: Goods = {};
  for (const r of Object.keys(uses)) inUse[r] = price(r) + gain / uses[r];
  const reacted = Object.values(makes).reduce((sum, n) => sum + n, 0);
  return { goal: { target, batch }, gainEt: gain / time, reactEt: reacted / time, inUse };
}

/**
 * The compound that gains most per tick of lab time, and none when nothing gains more than `upkeepEt`, the price of
 * the tender. `held` is within the labs' reach, `owned` is all the room has. The last of the stock must also
 * earn `hire`, the price of a tender still to be bought.
 */
export function chooseGoal(
  labs: number,
  held: Goods,
  owned: Goods,
  upkeepEt: number,
  hire: number,
  market?: Market,
  current?: string
): LabChoice | null {
  let best: LabChoice | null = null;
  const rank = (c: LabChoice): number => (c.gainEt - upkeepEt) * (c.goal.target === current ? SWITCH_GAIN : 1);
  for (const target of Object.keys(REACTION_TIME)) {
    if (recipeChain(target).length === 0) continue;
    const choice = weigh(target, labs, held, owned, hire, market);
    if (choice && choice.gainEt > upkeepEt && (!best || rank(choice) > rank(best))) best = choice;
  }
  return best;
}

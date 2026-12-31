import {
  BUILD_POWER,
  FIGHT_PART_COST,
  HARVEST_POWER,
  PART_COST,
  SOURCE_RATE,
  SPAWN_TICKS_PER_PART
} from "../primitives";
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
/** Multiplier above max(bestRawBid, histMed) past which asks are treated as placeholder joke walls. */
export const OFFER_CEILING_MULT = 3;
/** Markup above the best raw bid used as fallback when no valid asks sit under the ceiling (e.g. energy). */
export const OFFER_FALLBACK_MARKUP = 1.02;

/** Credits a unit that accepting the best standing bid pays, shipping included (0 when no valid bid exists). */
export function takeBidNet(resource: string, bids: Quote[], credit: number): number {
  const valid = bids.filter(b => b.amount >= MIN_LOT);
  if (valid.length === 0) return 0;
  if (resource === "energy") return energyBidNet(valid);
  if (!Number.isFinite(credit) || credit <= 0) return 0;
  return valid.reduce((best, b) => Math.max(best, b.price - shipShare(b.range) / credit), 0);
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
  const bestBid = takeBidNet(resource, bids, credit);
  const minCredits = credit > 0 && minWorth > 0 ? minWorth / credit : 0;
  const floor = Math.max(bestBid, minCredits) / (1 - MARKET_CUT);
  const bestRawBid = bids.filter(b => b.amount >= MIN_LOT).reduce((m, b) => Math.max(m, b.price), 0);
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

  const valid = offers.filter(o => o.amount >= MIN_LOT && o.price <= ceiling).sort((a, b) => a.price - b.price);
  if (valid.length === 0) return fallback !== null && fallback > 0 ? fallback : null;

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
  const most = Math.max(...names.map(missing));
  /** The labs stop at the ingredient that runs out, so the scarcest is filled up first, `step` units of it. */
  const asks = (fill: number): { resource: string; price: number; amount: number }[] =>
    names.map(r => ({ resource: r, price: prices[r], amount: Math.max(0, missing(r) - most + fill) }));
  const bill = (fill: number): number => asks(fill).reduce((sum, o) => sum + o.amount * o.price * (1 + MARKET_CUT), 0);
  let step = 0;
  let over = most + 1;
  while (over - step > 1) {
    const mid = Math.floor((step + over) / 2);
    if (bill(mid) <= credits * BID_SHARE) step = mid;
    else over = mid;
  }
  /** A small balance still buys one lot, or it would never buy anything. */
  if (step < MIN_LOT && bill(MIN_LOT) <= credits) step = MIN_LOT;
  const short = Math.max(0, bill(Math.min(most, LOTS_AHEAD * MIN_LOT)) - credits);
  const bids = asks(Math.min(step, most)).filter(o => o.amount >= MIN_LOT);
  return {
    needs,
    bids,
    short,
    creditGain: unitCost > 0 ? (worth * credit) / unitCost : 0,
    gain,
    broke: short > 0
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
  spawnTickWorth?: number;
}

const boostFactorsOf = (part: string, effect: string): { boost: string; factor: number }[] => {
  const table = (BOOSTS as Record<string, Record<string, Record<string, number>>>)[part];
  if (!table) return [];
  return Object.entries(table)
    .map(([boost, effects]) => ({ boost, factor: effects[effect] ?? 1 }))
    .filter(b => b.factor > 1)
    .sort((a, b) => b.factor - a.factor);
};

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
    for (const { boost, factor } of [...boostFactorsOf(WORK, "harvest")].reverse()) {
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
  const raws = new Set<string>();
  for (const product of recipeChain(target)) for (const r of recipeOf(product)!) if (!recipeOf(r)) raws.add(r);
  if (raws.size === 0) return null;
  const plenty: Goods = {};
  for (const r of raws) plenty[r] = Infinity;
  const each = planRecipe(target, 1, plenty)?.uses;
  if (!each) return null;
  let total = 0;
  for (const r of raws) {
    const offers = (market.asks?.(r) ?? []).filter(o => o.amount >= MIN_LOT);
    const price = bidPrice(market.bids(r), offers, credit, Infinity, QUEUE_AHEAD);
    if (price === null) return null;
    total += (each[r] || 0) * price * credit * (1 + MARKET_CUT);
  }
  return total;
};

export function boostNetGainEt(option: BoostOption): BoostPrice {
  const boosts = option.boosts.filter(b => b.parts > 0);
  const names = boosts.map(b => b.mineral);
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
  const stockLeft: Goods = { ...(option.stock ?? {}) };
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
    if (option.labs && option.labs >= 3) {
      const held = stockLeft[mineral] || 0;
      const needed = Math.max(0, units - held);
      stockLeft[mineral] = Math.max(0, held - units);
      if (needed > 0) labTicksNeeded += labTicks(mineral, needed, stockLeft, option.labs);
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
    const units = Math.floor(amount - (owned[target] || 0));
    if (units < LAB_BOOST_MINERAL || worth <= 0) continue;
    const list = shopFor(target, amount, worth, owned, market);
    if (list.gain <= 0) continue;
    const ticks = labTicks(target, units, owned, labs);
    if (!Number.isFinite(ticks) || ticks <= 0) continue;
    const made = Math.min(units, (units * BOOST_CYCLE) / ticks);
    const gainEt = (((owned[target] || 0) + made) * list.gain) / BOOST_CYCLE;
    const gainPerLabTick = (units * list.gain) / ticks;
    ranked.push({ target, list, units, labTicks: ticks, gainEt, gainPerLabTick });
  }
  ranked.sort((a, b) => b.gainEt - a.gainEt || b.gainPerLabTick - a.gainPerLabTick);
  return { uses, ranked, best: ranked[0] ?? null };
}

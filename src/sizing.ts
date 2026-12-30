/**
 * sizing.ts — THE body-derivation module (REBOOT.md law 5, owner ruling
 * 2026-08-18: "that should've been a fundamentally solved issue"). Every
 * job kind calls this module and nothing else in src derives a body; a
 * second sizing site anywhere is the v1 thrash coming back. The economics
 * live here — route-based CARRY (#148's law), saturation-capped WORK, the
 * survival floor (spec-01: a colony must be able to buy SOMETHING
 * affordable right now) — and its unit suite is the exhaustive one.
 */
import {
  ATTACK_HIT,
  BODY_PART_LIMIT,
  BUILD_POWER,
  CARRY_CAP,
  CLAIM_LIFE,
  CLAIM_PART_COST,
  CORE_SERVICE_CARRY_PER_SENDER,
  CREEP_LIFE,
  DISMANTLE_HITS,
  EXTRACTOR_PERIOD,
  FIGHT_PART_COST,
  FighterShape,
  HARVEST_MINERAL_POWER,
  HARVEST_POWER,
  HEAL_HIT,
  KEEPER_HITS,
  KEEPER_SOURCE_ENERGY,
  KEEPER_SOURCE_RATE,
  LINK_PAYLOAD_CARRY,
  PART_COST,
  SHOT_HIT,
  SOURCE_RATE,
  SOURCE_REGEN_TICKS,
  SPAWN_TICKS_PER_PART,
  WorkmanShape,
  bodyCost,
  buildRate,
  effectiveLife,
  fitToHunt,
  haulRate,
  keeperOutShare,
  partCount,
  walkPace
} from "./primitives";

/** One structural body type for every job; the counts differ, the shape
 * doesn't. Alias kept so sizing reads as the general module it is. */
export type BodyShape = WorkmanShape;

export type HarvestBoost = "UO" | "UHO2" | "XUHO2";
export type CarryBoost = "KH" | "KH2O" | "XKH2O";
export type MoveBoost = "ZO" | "ZHO2" | "XZHO2";
export type UpgradeBoost = "GH" | "GH2O" | "XGH2O";
export type BuildBoost = "LH" | "LH2O" | "XLH2O";
export type AttackBoost = "UH" | "UH2O" | "XUH2O";
export type HealBoost = "LO" | "LHO2" | "XLHO2";

export interface BoostProfile {
  harvest?: HarvestBoost;
  carry?: CarryBoost;
  move?: MoveBoost;
  upgrade?: UpgradeBoost;
  build?: BuildBoost;
  attack?: AttackBoost;
  heal?: HealBoost;
}

export const BOOST_MULTS = {
  harvest: { UO: 3, UHO2: 5, XUHO2: 7 },
  carry: { KH: 2, KH2O: 3, XKH2O: 4 },
  move: { ZO: 2, ZHO2: 3, XZHO2: 4 },
  upgrade: { GH: 1.5, GH2O: 1.8, XGH2O: 2 },
  build: { LH: 1.5, LH2O: 1.8, XLH2O: 2 },
  attack: { UH: 2, UH2O: 3, XUH2O: 4 },
  heal: { LO: 2, LHO2: 3, XLHO2: 4 }
} as const;

export function boostMult(kind: keyof typeof BOOST_MULTS, boost?: string | null): number {
  if (!boost) return 1;
  const table: Record<string, number> = BOOST_MULTS[kind];
  return table[boost] ?? 1;
}

const boostedWalkPace = (s: BodyShape, moveMult: number): number =>
  moveMult === 1 ? walkPace(s) : s.move <= 0 ? 1 : Math.max(1, Math.ceil(s.work / (s.move * moveMult)));

export function boostedBuildRate(s: BodyShape, dist: number, boost?: BoostProfile): number {
  const buildMult = boostMult("build", boost?.build);
  const carryMult = boostMult("carry", boost?.carry);
  const moveMult = boostMult("move", boost?.move);
  if (buildMult === 1 && carryMult === 1 && moveMult === 1) return buildRate(s, dist);
  if (s.work <= 0 || s.carry <= 0 || s.move <= 0) return 0;
  const load = s.carry * CARRY_CAP * carryMult;
  const loaded = Math.max(1, Math.ceil((s.work + s.carry) / (s.move * moveMult)));
  const empty = boostedWalkPace(s, moveMult);
  const cycle = load / (s.work * BUILD_POWER) + Math.max(dist, 0) * (loaded + empty) + 1;
  return (load * buildMult) / cycle;
}

/**
 * Size a workman to a budget. The unit is [WORK, CARRY, MOVE, MOVE] (250e):
 * one move per other part keeps full speed off-road, loaded. Floor body is
 * [WORK, CARRY, MOVE] (200e) — half speed loaded, but alive; v1's spec-01
 * lesson is that a colony must be able to buy SOMETHING at the survival
 * floor rather than queue an unaffordable ideal. Returns null below 200.
 */
export function workmanBody(budget: number): BodyShape | null {
  if (budget < 200) return null;
  if (budget < 250) return { work: 1, carry: 1, move: 1 };
  const units = Math.min(5, Math.floor(budget / 250));
  return { work: units, carry: units, move: 2 * units };
}

/**
 * Static miner for a source `walk` plain tiles from the spawn: the body that digs the most per tick after
 * paying for itself over the life the walk leaves it. Near home that is WORK plus one MOVE; a long walk buys
 * more MOVE. Floor [1W,1M] at 150; WORK capped at saturation (5) because a sixth WORK on a source mines
 * nothing. Null below the floor, or when no body would earn its cost.
 */
export function minerBody(budget: number, sourceRate = SOURCE_RATE, walk = 0, boost?: BoostProfile): BodyShape | null {
  const power = HARVEST_POWER * boostMult("harvest", boost?.harvest);
  const moveMult = boostMult("move", boost?.move);
  const candidates: BodyShape[] = [];
  for (let work = 1; work <= Math.ceil(sourceRate / power); work++) {
    const maxMove = Math.ceil(work / moveMult);
    for (let move = 1; move <= maxMove; move++) {
      const body = { work, carry: 0, move };
      if (bodyCost(body) <= budget && partCount(body) <= BODY_PART_LIMIT) candidates.push(body);
    }
  }
  candidates.sort((a, b) => bodyCost(a) - bodyCost(b) || partCount(a) - partCount(b));
  let best: BodyShape | null = null;
  let bestNet = 0;
  for (const body of candidates) {
    const life = CREEP_LIFE - walk * boostedWalkPace(body, moveMult);
    if (life <= 0) continue;
    const net = Math.min(body.work * power, sourceRate) - bodyCost(body) / life;
    if (net > (best ? bestNet + 0.05 : 0)) {
      best = body;
      bestNet = net;
    }
  }
  return best;
}

export function mobileMinerBody(budget: number, sourceRate = SOURCE_RATE, boost?: BoostProfile): BodyShape | null {
  const power = HARVEST_POWER * boostMult("harvest", boost?.harvest);
  const moveMult = boostMult("move", boost?.move);
  const maxWork = Math.ceil(sourceRate / power);
  if (moveMult === 1) {
    const pairCost = PART_COST.work + PART_COST.move;
    if (budget < pairCost) return null;
    const work = Math.min(maxWork, Math.floor(budget / pairCost));
    return { work, carry: 0, move: work };
  }
  let best: BodyShape | null = null;
  for (let work = 1; work <= maxWork; work++) {
    const move = Math.ceil(work / moveMult);
    if (work + move > BODY_PART_LIMIT) break;
    const body = { work, carry: 0, move };
    if (bodyCost(body) > budget) break;
    best = body;
  }
  return best;
}

/**
 * Miner that works several sources in turn: WORK to dig `energy`, one refill of them all, in what
 * walking the `lap` leaves of a refill period, and MOVE for a tile a tick. Null when that cannot be bought.
 */
export function roundMinerBody(
  budget: number,
  energy: number,
  lap: number,
  roaded: boolean,
  boost?: BoostProfile
): BodyShape | null {
  const digging = SOURCE_REGEN_TICKS - lap;
  if (digging <= 0) return null;
  const power = HARVEST_POWER * boostMult("harvest", boost?.harvest);
  const moveMult = boostMult("move", boost?.move);
  const work = Math.ceil(energy / (power * digging));
  const body = { work, carry: 0, move: Math.ceil(work / ((roaded ? 2 : 1) * moveMult)) };
  return bodyCost(body) <= budget && partCount(body) <= BODY_PART_LIMIT ? body : null;
}

/** A miner that holds what it mines (no container under it, or a link beside it): one CARRY, the rest as minerBody. */
export function carryingMinerBody(
  budget: number,
  sourceRate = SOURCE_RATE,
  carryParts = 1,
  walk = 0,
  boost?: BoostProfile
): BodyShape | null {
  const carryMult = boostMult("carry", boost?.carry);
  const rawCarry = Math.max(0, Math.floor(carryParts));
  const carry = rawCarry === 0 ? 0 : Math.ceil(rawCarry / carryMult);
  const rest = minerBody(budget - carry * PART_COST.carry, sourceRate, walk, boost);
  if (!rest) return null;
  const body = { ...rest, carry };
  return partCount(body) <= BODY_PART_LIMIT ? body : null;
}

/**
 * Opens a walled source or controller, one breaker after another. It has the parts of `atLeast`, at a source the body
 * that will dig there, so it can stay and dig; more WORK or MOVE only when opening sooner pays for them. `worth` is
 * what the place nets over the horizon once open, less every body. Null when no body earns its cost.
 */
export function breakerBody(
  budget: number,
  atLeast: BodyShape,
  job: { hits: number; walk: number; gainEt: number; horizon: number }
): { body: BodyShape; worth: number; opensIn: number; lives: number } | null {
  let best: ReturnType<typeof breakerBody> = null;
  for (let work = atLeast.work; work < BODY_PART_LIMIT; work++) {
    for (let move = Math.max(1, atLeast.move); move <= Math.max(work, atLeast.move); move++) {
      const body = { work, carry: 0, move };
      if (bodyCost(body) > budget || partCount(body) > BODY_PART_LIMIT) break;
      const walk = job.walk * walkPace(body);
      if (walk >= CREEP_LIFE) continue;
      const digging = Math.ceil(job.hits / (work * DISMANTLE_HITS));
      const lives = Math.ceil(digging / (CREEP_LIFE - walk));
      const opensIn = partCount(body) * SPAWN_TICKS_PER_PART + walk + digging;
      const worth = job.gainEt * (job.horizon - opensIn) - lives * bodyCost(body);
      if (worth > (best ? best.worth : 0)) best = { body, worth, opensIn, lives };
    }
  }
  return best;
}

/** Ticks an opened source or controller has to pay for breaking its wall (owner 2026-12-30). */
export const BREACH_HORIZON = 5000;
/** Nobody stays to work beside a controller, so any breaker will do there. */
export const CONTROLLER_BREAKER: BodyShape = { work: 1, carry: 0, move: 1 };
/** Energy a tick a free room is taken to give once claimed. */
export const claimGainEt = (sources: number): number => sources * SOURCE_RATE;

/** Ticks until the wall in front of a free room's controller is down, or null when the room does not pay for it. */
export function claimOpensIn(budget: number, sources: number, hits: number, walk: number): number | null {
  const job = { hits, walk, gainEt: claimGainEt(sources), horizon: BREACH_HORIZON };
  return breakerBody(budget, CONTROLLER_BREAKER, job)?.opensIn ?? null;
}

export interface ClaimerPlan {
  body: BodyShape & { claim: number };
  /** Bodies sent one after another until the room is ours. */
  lives: number;
  opensIn: number;
  /** Not yet: it is cheaper to let the reservation run out by itself. */
  waits: boolean;
}

/**
 * The claimer of a room that Invaders hold for `held` more ticks. Each CLAIM takes a tick more off that a tick, so more
 * of them pay until the next saves less than it costs. Null when none can be bought or gets there alive.
 */
export function claimerFor(budget: number, job: { held: number; walk: number; gainEt: number }): ClaimerPlan | null {
  const works = CLAIM_LIFE - job.walk;
  if (works <= 0) return null;
  const pairCost = CLAIM_PART_COST + PART_COST.move;
  const most = Math.min(Math.floor(budget / pairCost), BODY_PART_LIMIT / 2);
  let best: ClaimerPlan | null = null;
  let bestWorth = -Infinity;
  const offer = (claim: number, lives: number, opensIn: number, waits: boolean): void => {
    const worth = -job.gainEt * opensIn - lives * claim * pairCost;
    if (worth <= bestWorth) return;
    bestWorth = worth;
    best = { body: { work: 0, carry: 0, move: claim, claim }, lives, opensIn, waits };
  };
  for (let claim = 1; claim <= most; claim++) {
    const arrives = 2 * claim * SPAWN_TICKS_PER_PART + job.walk;
    const wearing = Math.ceil(Math.max(0, job.held - arrives) / (claim + 1));
    offer(claim, Math.ceil((wearing + 1) / works), arrives + wearing, false);
    if (claim === 1 && job.held > arrives) offer(1, 1, job.held, true);
  }
  return best;
}

/**
 * Guards against a raid: RANGED_ATTACK with as many MOVE, MOVE taking the hits first.
 * The guard keeps its distance, so only the raid's shots count. The smallest body that
 * wins alone; else the biggest, sent one after another, as wounds without a healer stay.
 * Null when that takes more than `most` guards, or only single pairs, which never win.
 */
export function guardCrew(
  budget: number,
  foe: { hits: number; shots: number; heal: number },
  most: number
): { body: BodyShape & { ranged: number }; count: number } | null {
  const biggest = Math.min(25, Math.floor(budget / 200));
  for (let ranged = 2; ranged <= biggest; ranged++) {
    const bite = 10 * ranged - foe.heal;
    const lasts = foe.shots > 0 ? (200 * ranged) / foe.shots : Infinity;
    const needed = bite > 0 ? Math.ceil(foe.hits / (bite * lasts)) : Infinity;
    if (needed <= 1 || (ranged === biggest && needed <= most)) {
      return { body: { work: 0, carry: 0, move: ranged, ranged }, count: Math.min(2, Math.max(1, needed)) };
    }
  }
  if (biggest >= 2 && most >= 2 && 10 * biggest - foe.heal <= 0) {
    const lasts = Math.min(CREEP_LIFE, foe.shots > 0 ? (200 * biggest) / foe.shots : Infinity);
    for (let count = 2; count <= most; count++) {
      const bite = 10 * biggest * count - foe.heal;
      if (bite > 0 && bite * lasts >= foe.hits) {
        return { body: { work: 0, carry: 0, move: biggest, ranged: biggest }, count };
      }
    }
  }
  return null;
}

export function coreBusterBody(budget: number): (BodyShape & { attack: number }) | null {
  const pairs = Math.min(25, Math.floor(budget / 130));
  return pairs >= 1 ? { work: 0, carry: 0, move: pairs, attack: pairs } : null;
}

const PART_HITS = 100;
const KEEPER_SHIELD = 30;
const KEEPER_ARMS = 10;
const HUNTER_RESERVE = 0.2;

function partsLeft(lost: number, first: number, count: number, step = 1): number {
  let left = 0;
  for (let i = 0; i < count; i++) if ((first + i * step + 1) * PART_HITS > lost) left++;
  return left;
}

function boostedKeeperDuel(
  { move, attack, heal }: FighterShape,
  attackMult: number,
  { hurt = 0, foe = KEEPER_HITS, gap = 2 } = {}
): { lost: number; ticks: number } {
  const hits = (move + attack + heal) * PART_HITS - hurt;
  let lost = gap * KEEPER_ARMS * SHOT_HIT;
  let dealt = KEEPER_HITS - foe;
  let ticks = gap;
  while (dealt < KEEPER_HITS && lost < hits) {
    const blows = 2 * ATTACK_HIT * attackMult * partsLeft(hurt + lost, move - 1, attack);
    if (blows === 0) return { lost: Infinity, ticks };
    ticks++;
    lost +=
      2 * ATTACK_HIT * partsLeft(dealt, KEEPER_SHIELD, KEEPER_ARMS, 2) +
      SHOT_HIT * partsLeft(dealt, KEEPER_SHIELD + 1, KEEPER_ARMS, 2);
    dealt += blows;
  }
  return { lost: lost < hits ? lost : Infinity, ticks };
}

function boostedFitToHunt(body: FighterShape, attackMult: number, hurt = 0): boolean {
  const hits = (body.move + body.attack + body.heal) * PART_HITS;
  return hurt + boostedKeeperDuel(body, attackMult, { hurt }).lost <= (1 - HUNTER_RESERVE) * hits;
}

function boostedKeeperOutShare(
  body: FighterShape,
  lairs: number,
  hop: number,
  attackMult: number,
  moveMult: number,
  healMult: number
): number {
  if (lairs <= 0 || !boostedFitToHunt(body, attackMult)) return 1;
  const { move, attack, heal } = body;
  const due = new Array<number>(lairs).fill(0);
  let clock = 0;
  let hurt = 0;
  let out = 0;
  let from = 0;
  for (let visit = 0; clock < CREEP_LIFE; visit++) {
    const lair = visit % lairs;
    for (
      let walked = visit > 0 ? 0 : hop;
      walked < hop || clock < due[lair] || !boostedFitToHunt(body, attackMult, hurt);
      clock++
    ) {
      const legs = partsLeft(hurt, 0, move - 1) + partsLeft(hurt, move - 1 + attack, 1);
      walked += Math.min(1, (legs * moveMult) / (attack + heal));
      hurt = Math.max(0, hurt - heal * HEAL_HIT * healMult);
    }
    const gap = clock > due[lair] ? 2 : 0;
    const duel = boostedKeeperDuel(body, attackMult, { hurt, gap });
    const stood = clock + duel.ticks - due[lair];
    due[lair] = clock + gap + 1 + SOURCE_REGEN_TICKS;
    clock += duel.ticks;
    hurt += duel.lost;
    if (visit === lairs - 1) from = clock;
    if (visit >= lairs) out += stood;
  }
  return Math.min(1, out / (lairs * (clock - from)));
}

/** A walk in the game takes this much longer than on the map. */
const WALK_DRAG = 1.1;
const hunters = new Map<string, FighterShape | null>();

/**
 * The hunter of a keeper room with `lairs` lairs to hold, `lap` ticks to walk round them all: of the bodies that beat
 * a fresh keeper with hits to spare, the one whose price and the energy its keepers keep us from come to least.
 * At least one MOVE to each other part. Null when none can be bought. Remembered, as every plan asks again.
 */
export function hunterBody(budget: number, lairs: number, lap: number, boost?: BoostProfile): FighterShape | null {
  if (lairs <= 0) return null;
  const attackMult = boostMult("attack", boost?.attack);
  const moveMult = boostMult("move", boost?.move);
  const healMult = boostMult("heal", boost?.heal);
  const unboosted = attackMult === 1 && moveMult === 1 && healMult === 1;
  const key = unboosted
    ? `${budget}:${lairs}:${lap}`
    : `${budget}:${lairs}:${lap}:${attackMult}:${moveMult}:${healMult}`;
  const known = hunters.get(key);
  if (known !== undefined) return known;
  let best: FighterShape | null = null;
  let least = Infinity;
  const maxAttack = unboosted ? BODY_PART_LIMIT / 2 : BODY_PART_LIMIT;
  for (let attack = 1; attack < maxAttack; attack++) {
    for (let heal = 1; unboosted ? 2 * (attack + heal) <= BODY_PART_LIMIT : attack + heal < BODY_PART_LIMIT; heal++) {
      const minMove = Math.ceil((attack + heal) / moveMult);
      for (let move = minMove; move <= minMove + 2; move++) {
        const body = { work: 0, carry: 0, move, attack, heal };
        const cost = bodyCost(body) + attack * FIGHT_PART_COST.attack + heal * FIGHT_PART_COST.heal;
        if (cost > budget || cost >= least || move + attack + heal > BODY_PART_LIMIT) continue;
        if (!(unboosted ? fitToHunt(body) : boostedFitToHunt(body, attackMult))) continue;
        const hop = (WALK_DRAG * lap) / lairs;
        const out = unboosted
          ? keeperOutShare(body, lairs, hop)
          : boostedKeeperOutShare(body, lairs, hop, attackMult, moveMult, healMult);
        const price = cost + out * lairs * KEEPER_SOURCE_RATE * CREEP_LIFE;
        if (price >= least) continue;
        best = body;
        least = price;
      }
    }
  }
  hunters.set(key, best);
  return best;
}

/** Ticks of each refill its miner must do without: the changeover to its successor or, beside keepers, the 60 it hides as a rule and some for a late hunter. */
const RICH_SPARE = { calm: 20, keepers: 80 };

/**
 * Miner of a 4,000 source: alone, it digs it out with ticks to spare. More WORK does so in fewer ticks, and a tick of
 * digging costs `digPrice`, so the cheapest of body and digging together. One MOVE to two WORK, to step away.
 */
export function richMinerBody(
  budget: number,
  digPrice: number,
  beside: keyof typeof RICH_SPARE,
  boost?: BoostProfile
): BodyShape | null {
  const power = HARVEST_POWER * boostMult("harvest", boost?.harvest);
  const moveMult = boostMult("move", boost?.move);
  const digs = (work: number): number => KEEPER_SOURCE_ENERGY / (power * work);
  const price = (b: BodyShape): number => bodyCost(b) / CREEP_LIFE + (digPrice * digs(b.work)) / SOURCE_REGEN_TICKS;
  let best: BodyShape | null = null;
  for (let work = 1; work <= BODY_PART_LIMIT; work++) {
    const body = { work, carry: 0, move: Math.ceil(work / (2 * moveMult)) };
    if (bodyCost(body) > budget || partCount(body) > BODY_PART_LIMIT) break;
    if (digs(work) <= SOURCE_REGEN_TICKS - RICH_SPARE[beside] && (!best || price(body) < price(best))) best = body;
  }
  return best;
}

/** A miner born on a tile touching both spawn and source: it never walks, so it buys no MOVE. */
export function postMinerBody(budget: number, sourceRate = SOURCE_RATE, boost?: BoostProfile): BodyShape | null {
  const power = HARVEST_POWER * boostMult("harvest", boost?.harvest);
  const work = Math.min(Math.ceil(sourceRate / power), Math.floor((budget - PART_COST.carry) / PART_COST.work));
  return work > 0 ? { work, carry: 1, move: 0 } : null;
}

/**
 * The tender of `labs` labs. It stands between them and its cargo turns over all the time, so a small one keeps up:
 * 4 CARRY hold 3 labs, 2 a lab hold more of them at 95% of their pace. One MOVE for two CARRY.
 */
export function labTenderBody(budget: number, labs: number): BodyShape | null {
  const pairs = Math.min(labs <= 3 ? 2 : labs, Math.floor(budget / (2 * PART_COST.carry + PART_COST.move)));
  return pairs > 0 ? { work: 0, carry: 2 * pairs, move: pairs } : null;
}

/** Road repairer: walks the network, so one MOVE per part; two WORK once the budget allows. */
export function repairerBody(budget: number, decayHitsEt?: number): BodyShape | null {
  if (decayHitsEt !== undefined && decayHitsEt < 50 && budget >= 200) return { work: 1, carry: 1, move: 1 };
  if (budget >= 500) return { work: 2, carry: 2, move: 4 };
  if (budget >= 300) return { work: 1, carry: 2, move: 2 };
  return null;
}

function boostedHaulerMax(budget: number, carryLimit: number, roaded: boolean, moveMult: number): BodyShape | null {
  const perMove = (roaded ? 2 : 1) * moveMult;
  let best: BodyShape | null = null;
  for (let carry = 1; carry <= carryLimit; carry++) {
    const move = Math.ceil(carry / perMove);
    if (carry + move > BODY_PART_LIMIT) break;
    const body = { work: 0, carry, move };
    if (bodyCost(body) > budget) break;
    best = body;
  }
  return best;
}

/**
 * Hauler: paired CARRY+MOVE keeps full speed loaded off-road. Floor [1C,1M]
 * at 100; capped at 25 pairs, the 50-part body limit.
 */
export function haulerBody(budget: number, boost?: BoostProfile): BodyShape | null {
  const moveMult = boostMult("move", boost?.move);
  if (moveMult > 1) return boostedHaulerMax(budget, BODY_PART_LIMIT - 1, false, moveMult);
  const unitCost = PART_COST.carry + PART_COST.move;
  if (budget < unitCost) return null;
  const units = Math.min(25, Math.floor(budget / unitCost));
  return { work: 0, carry: units, move: units };
}

/**
 * Hauler sized to A ROUTE AND ITS FLOW — #148's law actually applied at
 * the quote (a budget-sized hauler on a sliver flow is the 24-CARRY-
 * hauler class: its idle capacity inflates the edge's unit cost, and a
 * mis-priced edge invites absurd challengers). Pairs cost the same per
 * CARRY at every size, so sizing to need loses nothing; budget and the
 * 50-part body limit cap it. A ROADED route runs 2C:1M (75e per CARRY
 * against 100) — `roaded` is instance data priced by one formula whose
 * terms shift, never a subclass (REBOOT piece 2, by name). A LINK-FED
 * route (a collector leg unloading into a port) caps at the landing
 * quantum instead: one arrival is one unload intent, and CARRY beyond
 * LINK_PAYLOAD_CARRY buys standing time at the port, never throughput
 * (v1 spec 45 leg 3, the 978–1,851e-into-800 measured class).
 */
export function haulerBodyFor(
  flow: number,
  dist: number,
  budget: number,
  roaded = false,
  linkFed = false,
  boost?: BoostProfile
): BodyShape | null {
  if (flow <= 0) return null;
  const carryMult = boostMult("carry", boost?.carry);
  const moveMult = boostMult("move", boost?.move);
  const need = Math.max(carryPartsFor(flow, dist, boost), 1);
  if (carryMult > 1 || moveMult > 1) {
    const carryCap = linkFed ? Math.ceil(LINK_PAYLOAD_CARRY / carryMult) : BODY_PART_LIMIT - 1;
    return boostedHaulerMax(budget, Math.min(need, carryCap), roaded, moveMult);
  }
  if (roaded) {
    const roadUnitCost = 2 * PART_COST.carry + PART_COST.move;
    if (budget < roadUnitCost) return null;
    const roadUnits = Math.min(
      Math.ceil(need / 2),
      Math.floor(budget / roadUnitCost),
      linkFed ? LINK_PAYLOAD_CARRY / 2 : 16
    );
    return { work: 0, carry: 2 * roadUnits, move: roadUnits };
  }
  const unitCost = PART_COST.carry + PART_COST.move;
  if (budget < unitCost) return null;
  const units = Math.min(need, Math.floor(budget / unitCost), linkFed ? LINK_PAYLOAD_CARRY : 25);
  return { work: 0, carry: units, move: units };
}

export function haulerFleetFor(
  flow: number,
  dist: number,
  budget: number,
  roaded = false,
  linkFed = false,
  sizeDist = dist,
  balanced = true,
  boost?: BoostProfile
): { body: BodyShape; count: number } | null {
  const effectiveSizeDist = Math.max(dist, sizeDist);
  const maxBody = haulerBodyFor(flow, effectiveSizeDist, budget, roaded, linkFed, boost);
  if (!maxBody) return null;
  const need = Math.max(carryPartsFor(flow, dist, boost), 1);
  if (maxBody.carry >= need) return { body: maxBody, count: 1 };
  const count = Math.ceil(need / maxBody.carry);
  const body = balanced
    ? haulerBodyFor(flow / count, effectiveSizeDist, budget, roaded, linkFed, boost) ?? maxBody
    : maxBody;
  return { body, count };
}

/**
 * The port tender — the THROAT of a haul-fed wire (REBOOT Addendum 4,
 * from v1's porttender; spec 54: "the container is the mouth, the tender
 * is the throat, the link is the pipe — splitting them across owners is
 * how the drain went missing"). It PARKS between the buffer and its link
 * and never walks a route, so it is CARRY-heavy with one MOVE (the
 * commute is a one-time walk). A parked withdraw+transfer cycle is ~2
 * ticks, so CARRY covers 2·flow, floored at one part; one whole volley
 * (LINK_PAYLOAD_CARRY) is the cap — staging more than 800 per cycle
 * cannot outrun the cooldown. It is a SERVICE body: sized to top the
 * link between volleys, never to average flow (v1's named feeder bug
 * class, spec 45 — "sizing it to average relay flow is the bug class").
 */
export function portTenderBody(flowEt: number): BodyShape {
  const carry = Math.min(Math.max(Math.ceil((2 * Math.max(flowEt, 0)) / CARRY_CAP), 1), LINK_PAYLOAD_CARRY);
  return { work: 0, carry, move: 1 };
}

/**
 * The bank hub's service body, PER SENDER — v1's hardened concurrency
 * form (the constant's docblock in primitives carries the owner quote
 * and the A/B). Every wire into the bank employs one: it keeps the hub
 * link EMPTY so any volley lands (arrivals first), and loads it when the
 * plan wants an outbound send. Today its bill rides the wire's fee; the
 * Tier-2 cutover hires it for real (recorded conversion — the
 * porttender wedge, a body charged but never spawned, is the failure
 * mode that conversion must close).
 */
export function hubServiceBody(): BodyShape {
  return { work: 0, carry: CORE_SERVICE_CARRY_PER_SENDER, move: 1 };
}

export function tellerBody(flowEt: number, budget: number): BodyShape | null {
  const cap = Math.floor(budget / PART_COST.carry);
  if (cap <= 0) return null;
  const want = flowEt > 20 ? LINK_PAYLOAD_CARRY : Math.max(4, Math.ceil((2 * Math.max(flowEt, 0)) / CARRY_CAP));
  return { work: 0, carry: Math.min(want, LINK_PAYLOAD_CARRY, cap), move: 0 };
}

/**
 * Extension filler: paired C+M so it crosses the core at full speed, CARRY
 * enough that two trips refill the whole spawn estate. Floor [1C,1M] at 100;
 * capped at 6 pairs at RCL5 (estate >= 1800, budget < 2000) to free spawn
 * parts on saturated 1-spawn RCL5 without regressing RCL4, and 8 pairs (400e
 * a trip) otherwise.
 */
export function fillerBody(budget: number, estate: number): BodyShape | null {
  const unitCost = PART_COST.carry + PART_COST.move;
  if (budget < unitCost) return null;
  const cap = estate >= 1800 && budget < 2000 ? 6 : 8;
  const units = Math.max(1, Math.min(cap, Math.floor(budget / unitCost), Math.ceil(estate / (2 * CARRY_CAP))));
  return { work: 0, carry: units, move: units };
}

export function fillerCount(
  body: BodyShape,
  estate: number,
  spawns = 1,
  extCap = 50,
  dist = 6,
  demandEt?: number
): number {
  const tripEnergy = Math.max(CARRY_CAP, body.carry * CARRY_CAP);
  const spawnCount = Math.max(1, spawns);
  const extEstate = Math.max(0, estate - spawnCount * 300);
  if (spawns <= 1 && extEstate <= 2 * tripEnergy) return 1;
  const transfers = Math.max(1, Math.ceil(tripEnergy / Math.max(1, extCap)));
  const perFillerEt = tripEnergy / (2 * dist + 1 + transfers);
  const maxDemandEt = (spawns >= 3 ? 1.5 : spawnCount) * (PART_COST.work / SPAWN_TICKS_PER_PART);
  const needEt = demandEt === undefined ? maxDemandEt : Math.min(maxDemandEt, Math.max(0, demandEt));
  return Math.max(1, Math.min(2, Math.ceil(needEt / perFillerEt)));
}

/**
 * Upgrader: parks at the bank branch and self-feeds — WORK-heavy, one
 * CARRY buffer, one MOVE (the founding kernel co-locates bank and
 * controller draw, so the last leg is its own body). Floor [1W,1C,1M] at
 * 200; WORK capped at 15, the RCL8 throttle, so no body ever exceeds what
 * any controller can drink.
 */
export function upgraderBody(budget: number, maxWork = 15, walk?: number, boost?: BoostProfile): BodyShape | null {
  const overhead = PART_COST.carry + PART_COST.move;
  if (maxWork <= 0 || budget < overhead + PART_COST.work) return null;
  let work = Math.min(15, maxWork, Math.floor((budget - overhead) / PART_COST.work));
  if (boost?.upgrade === "GH" && work > 1 && work % 2 === 1) work -= 1;
  const carryMult = boostMult("carry", boost?.carry);
  const moveMult = boostMult("move", boost?.move);
  const carry =
    carryMult === 1 && work >= 10 && budget >= 5000 && bodyCost({ work, carry: 2, move: 1 }) <= budget ? 2 : 1;
  let move = 1;
  if (work >= 12 && walk !== undefined && walk >= 15) {
    const valid: { m: number; score: number }[] = [];
    let bestScore = -1;
    const maxMove = Math.ceil(work / moveMult);
    for (let m = 1; m <= maxMove; m++) {
      const candidate = { work, carry, move: m };
      const cost = bodyCost(candidate);
      if (cost > budget || partCount(candidate) > BODY_PART_LIMIT) break;
      const life = CREEP_LIFE - walk * boostedWalkPace(candidate, moveMult);
      if (life <= 0) continue;
      const score = (work * life) / cost;
      valid.push({ m, score });
      if (score > bestScore) bestScore = score;
    }
    const picked = valid.find(v => v.score >= bestScore * 0.99);
    if (picked) move = picked.m;
  }
  return { work, carry, move };
}

/**
 * Builder: parks at a FED site and burns BUILD_POWER (5) e/t per WORK — the
 * same W-heavy shape as the upgrader, because the site's supply line is
 * transport's job, never this body's. WORK capped at 10: one 10W body
 * absorbs 50 e/t, more than any v0 project window asks for. Floor
 * [1W,1C,1M] at 200.
 */
export function builderBody(budget: number, boost?: BoostProfile): BodyShape | null {
  const overhead = PART_COST.carry + PART_COST.move;
  if (budget < overhead + PART_COST.work) return null;
  const maxWork = Math.ceil(10 / boostMult("build", boost?.build));
  const work = Math.min(maxWork, Math.floor((budget - overhead) / PART_COST.work));
  return { work, carry: 1, move: 1 };
}

/**
 * The builder for a site `dist` tiles from its energy, `walk` tiles from the
 * spawn: the smallest body that burns all `energyEt` on offer, else the fastest
 * builder the budget buys. Up to 5W6C below 5000e, 10W10C from 5000e, at half or full MOVE.
 */
export function builderBodyFor(
  budget: number,
  dist: number,
  energyEt: number,
  walk = dist,
  boost?: BoostProfile
): BodyShape | null {
  const buildMult = boostMult("build", boost?.build);
  const moveMult = boostMult("move", boost?.move);
  const unboosted = buildMult === 1 && boostMult("carry", boost?.carry) === 1 && moveMult === 1;
  const candidates: BodyShape[] = [];
  const base = builderBody(budget, boost);
  if (base) candidates.push(base);
  const maxWork = budget >= 5000 ? 10 : 5;
  const maxCarry = budget >= 5000 ? 10 : 6;
  for (let work = 1; work <= maxWork; work++) {
    for (let carry = 1; carry <= maxCarry; carry++) {
      const moves = unboosted
        ? [Math.ceil((work + carry) / 2), work + carry]
        : [Math.ceil((work + carry) / (2 * moveMult)), Math.ceil((work + carry) / moveMult)];
      for (const move of moves) {
        const body = { work, carry, move };
        if (bodyCost(body) <= budget && partCount(body) <= BODY_PART_LIMIT) candidates.push(body);
      }
    }
  }
  candidates.sort((a, b) => bodyCost(a) - bodyCost(b) || partCount(a) - partCount(b));
  let best: BodyShape | null = null;
  let bestRate = 0;
  for (const body of candidates) {
    const life = Math.max(0, CREEP_LIFE - walk * boostedWalkPace(body, moveMult));
    const rawRate = unboosted ? buildRate(body, dist) : boostedBuildRate(body, dist, boost);
    const rate = Math.min((rawRate * life) / CREEP_LIFE, energyEt * buildMult);
    if (rate > 0 && (!best || rate > bestRate + 0.05)) {
      best = body;
      bestRate = rate;
    }
  }
  return best;
}

/**
 * Tender: the spawning corp's own refill body (owner 2026-08-23 — the
 * tender is the spawn corp's, never a haul job). The estate is compact by
 * the founding kernel, so the body stays small: paired C+M, at most two
 * pairs; floor [1C,1M] at 100.
 */
export function tenderBody(budget: number): BodyShape | null {
  const unitCost = PART_COST.carry + PART_COST.move;
  if (budget < unitCost) return null;
  const units = Math.min(2, Math.floor(budget / unitCost));
  return { work: 0, carry: units, move: units };
}

/**
 * The IDEAL fleet's amortized bill for a flow over a route, e/t — the
 * replacement-scale price investment evaluation compares challengers
 * against. The gait composition (1C:1M unpaved, 2C:1M roaded) lives HERE
 * and nowhere else (law 5 — the review caught it re-derived inline in
 * the broker, the second-sizing-site disease returning).
 */
export function haulFleetBillEt(
  flow: number,
  dist: number,
  roaded: boolean,
  commute = 0,
  boost?: BoostProfile
): number {
  if (flow <= 0) return 0;
  const life = effectiveLife(commute);
  const pairs = Math.max(carryPartsFor(flow, dist, boost), 1);
  const moveMult = boostMult("move", boost?.move);
  if (moveMult === 1 && boostMult("carry", boost?.carry) === 1) {
    if (roaded) return (Math.ceil(pairs / 2) * (2 * PART_COST.carry + PART_COST.move)) / life;
    return (pairs * (PART_COST.carry + PART_COST.move)) / life;
  }
  const move = Math.ceil(pairs / ((roaded ? 2 : 1) * moveMult));
  return (pairs * PART_COST.carry + move * PART_COST.move) / life;
}

/**
 * #148's route law, generalized — THE logistics formula: CARRY parts to
 * move `flow` e/t over a one-way distance of `dist` tiles (round trip
 * 2·dist, CARRY_CAP per part). Transport pricing quotes through here; the
 * 24-CARRY hauler on a 1.7-CARRY route dies at this line.
 */
export function carryPartsFor(flow: number, dist: number, boost?: BoostProfile): number {
  return Math.ceil((flow * 2 * dist) / (CARRY_CAP * boostMult("carry", boost?.carry)));
}

export function mineralMinerBody(budget: number): BodyShape | null {
  if (budget < PART_COST.work + PART_COST.move) return null;
  let best: BodyShape | null = null;
  for (let move = 1; move <= 10; move++) {
    const work = Math.min(
      4 * move,
      BODY_PART_LIMIT - move,
      Math.floor((budget - move * PART_COST.move) / PART_COST.work)
    );
    if (work > 0 && (!best || work > best.work || (work === best.work && move < best.move))) {
      best = { work, carry: 0, move };
    }
  }
  return best;
}

export interface MineralCrew {
  miner: BodyShape;
  hauler: BodyShape;
  /** Ore a tick from all miners together, while they stand at the mineral. */
  rate: number;
  miners: number;
  haulers: number;
}

/**
 * The standing miner of a mineral `walk` tiles from the spawn, and the hauler that takes its ore `dist` tiles: the pair
 * whose ore over one life, at `worth` energy a unit and never more than is `left`, beats its price by the most. A
 * mineral grows back only once it is empty, so a remnant that pays for no crew still gets the smallest that
 * finishes it, if a full mineral would pay. Null when none does.
 */
export function mineralCrew(
  budget: number,
  dist: number,
  walk: number,
  worth: number,
  left: number
): MineralCrew | null {
  let best: MineralCrew | null = null;
  let finisher: MineralCrew | null = null;
  let bestGain = 0;
  let remnant = left;
  let cheapest = Infinity;
  const largest = mineralMinerBody(budget)?.work ?? 0;
  for (let work = 1; work <= largest; work++) {
    const miner = { work, carry: 0, move: Math.ceil(work / 4) };
    const rate = (work * HARVEST_MINERAL_POWER) / EXTRACTOR_PERIOD;
    const life = Math.max(0, CREEP_LIFE - walk * walkPace(miner));
    const hauler = haulerBodyFor(rate, dist + 1, budget, false);
    if (!hauler || haulRate(hauler.carry, dist + 1) < rate) break;
    const cost = bodyCost(miner) + bodyCost(hauler);
    const dug = Math.min(rate * life, left);
    const gain = dug * worth - cost;
    cheapest = Math.min(cheapest, cost);
    if (!finisher && dug >= left) finisher = { miner, hauler, rate, miners: 1, haulers: 1 };
    if (gain > bestGain) {
      best = { miner, hauler, rate, miners: 1, haulers: 1 };
      bestGain = gain;
      remnant = left - dug;
    }
  }
  if (!finisher || left <= 0 || remnant * worth >= cheapest) return best;
  return best || mineralCrew(budget, dist, walk, worth, Infinity) ? finisher : null;
}

/**
 * The crew with `miners` standing miners: they dig on the same tick, before the extractor rests, so each adds its full
 * rate. Null when one of them would have too little to dig for the largest body.
 */
export function mineralCrewOf(
  miners: number,
  budget: number,
  dist: number,
  walk: number,
  worth: number,
  left: number
): MineralCrew | null {
  const each = mineralCrew(budget, dist, walk, worth, left / miners);
  if (miners === 1 || !each) return each;
  const rate = each.rate * miners;
  const fleet = haulerFleetFor(rate, dist + 1, budget, false);
  if (!fleet || each.miner.work < (mineralMinerBody(budget)?.work ?? 0)) return null;
  return { miner: each.miner, hauler: fleet.body, rate, miners, haulers: fleet.count };
}

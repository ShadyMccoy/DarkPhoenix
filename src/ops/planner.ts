/**
 * src/ops/planner.ts — pure hypothetical chain search (docs/OPS_VISION.md).
 *
 * Chains ops together directly via their `score()` functions:
 *   creepSpawning -> sourceMining(S) -> hauling(S -> spawnHub) -> upgrading(spawnHub -> C)
 * and competes it against the fused generalist chain (`work`).
 *
 * Respects:
 *   - Real arrival TTL from creepSpawning (walk ticks paid in TTL)
 *   - Spawn capacity with headroom (0.85 cushion so TTL waves catch up)
 *   - Strict priority order during waves (heartbeat > mines > hauls > upgraders)
 *   - One headcount: live creeps outside their replaceLead + spawning creeps
 */
import {
  ATTACK_HIT,
  BUILD_POWER,
  CARRY_CAP,
  CLAIM_LIFE,
  CREEP_LIFE,
  HARVEST_POWER,
  HEAL_HIT,
  KEEPER_LOOT,
  KEEPER_SOURCE_RATE,
  LINK_CAPACITY,
  PART_COST,
  SOURCE_RATE,
  SOURCE_REGEN_TICKS,
  SOURCE_SATURATION_WORK,
  SPAWN_RATE,
  SPAWN_TICKS_PER_PART,
  UPGRADE_POWER,
  haulRate,
  keeperDuel,
  keeperOutShare,
  loadedTripTicks,
  plainWalk,
  walkPace,
  workmenPerSource
} from "../primitives";
import {
  AttackBoost,
  BREACH_HORIZON,
  BodyShape,
  BoostProfile,
  BuildBoost,
  CONTROLLER_BREAKER,
  CarryBoost,
  HarvestBoost,
  HealBoost,
  MineralCrew,
  MoveBoost,
  boostMult,
  breakerBody,
  builderBodyFor,
  carryingMinerBody,
  claimGainEt,
  claimerFor,
  coreBusterBody,
  fillerBody,
  fillerCount,
  guardCrew,
  haulerBodyFor,
  haulerFleetFor,
  hunterBody,
  labTenderBody,
  minerBody,
  mineralCrewOf,
  mobileMinerBody,
  postMinerBody,
  repairerBody,
  richMinerBody,
  tellerBody,
  upgraderBody,
  workmanBody
} from "../sizing";
import { BANK_KEEP_FREE, storageOf } from "./defs/shared";
import { BATCH, chooseGoal } from "./chemistry";
import { BODILESS, PLAN_INTERVAL, kindOfId, makeCrewedOp, makeOp, typeOf } from "./kinds";
import {
  BOOST_CYCLE,
  BOOST_FUEL,
  BoostDemand,
  MARKET_CUT,
  RawOfferBuy,
  bestBoostPlan,
  bestRawOfferBuy,
  boostNetGainEt,
  compoundFallbackCost,
  effectiveWorth,
  energyBidNet,
  energySale,
  offerPrice,
  roleBoostUses,
  shopForBoost,
  thousandths
} from "./trade";
import {
  BOOST_MIN_TTL,
  INTENT_CPU,
  labWorld,
  opsBodyCost,
  opsPartCount,
  planUpgraders,
  scoreBuild,
  scoreHaul,
  scoreHaulMineral,
  scoreLink,
  scoreMinHaul,
  scoreMine,
  scoreMineMineral,
  scoreReact,
  scoreRepair,
  scoreReserve,
  scoreRoadHaul,
  scoreSpawn,
  scoreUpgrade,
  scoreWork,
  waitsAtLab
} from "./ops";
import { BoostRequest, Goods, LabGoal, planRecipe, recipeChain, recipeOf, totalStock } from "./labs";
import { ClaimTarget, HeldRemote, NodeEdge, NodeGraph, Op, OpPlan, OpsBodyShape, Voyage, WorldNode } from "./types";
import { Flow, flow, flowOf, rateOf } from "./flow";
import { HORIZON, bankFlow, bankReserve, bankSpare, keepStock, stockFlow } from "./stock";
import type { Hire, Inputs, OpKind, OpOf, Site } from "./contract";
import {
  MIN_LOT,
  Market,
  ORE_CAP,
  bestSale,
  creditWorth,
  fullLot,
  holdWorth,
  isThin,
  resaleWorth,
  shipShare,
  usualWorth
} from "./worth";
import type { Raid, Wall } from "./ambient";
import { Survey, bestSite, colonySite, holdsTile, offeredSites, paysBack, propose, siteId, tilesLeft } from "./sites";
import { boostPartType, boostWalkLoss } from "./defs/react";
import { givenUpOn, isFull, recycleWorth, refundOf, walkTicks } from "./defs/recycle";
import { huntBoostNeeds, mineableSources } from "./nodes";
import { roundTripOf, scavengeCrew } from "./defs/scavenge";
import { CPU_PRICE } from "./upgradeScore";
import { DEFAULT_ENERGY_RESERVE } from "./boostShare";
import { FUEL_LOAD } from "./defs/haulMineral";
import { computeRoomPlacement } from "./placement";
import { crossId } from "./shards";
import { needsClaimRefresh } from "./colonies";
import { roomOwnEnergyValue } from "./energyDemand";
import { roomsRange } from "./paths";
import { towerMend } from "./upkeep";

/** Leave 15% average spawn headroom so TTL expiry clusters catch back up
 * naturally instead of spiraling. */
export const SPAWN_HEADROOM = 0.98;
/** Energy a fed room is kept stocked toward. */
const SEND_STOCK = 200000;
const DRIP_SHARE = 0.2;
const DRIP_DONOR_FLOOR = SEND_STOCK * 0.2;
const DRIP_MIN_GAP = 25000;
const DRIP_MIN_ET = 2;
/** Energy kept on the ground beside the spawn of a fed room without a storage: more only rots. */
const PILE_FLOAT = 10000;
const UPGRADE_BOOSTS: ResourceConstant[] = ["XGH2O", "GH2O", "GH"];
const HARVEST_BOOSTS: HarvestBoost[] = ["XUHO2", "UHO2", "UO"];
const CARRY_BOOSTS: CarryBoost[] = ["XKH2O", "KH2O", "KH"];
const MOVE_BOOSTS: MoveBoost[] = ["XZHO2", "ZHO2", "ZO"];
const ATTACK_BOOSTS: AttackBoost[] = ["XUH2O", "UH2O", "UH"];
const HEAL_BOOSTS: HealBoost[] = ["XLHO2", "LHO2", "LO"];
const BUILD_BOOSTS: BuildBoost[] = ["XLH2O", "LH2O", "LH"];
const ALL_BOOSTS: ResourceConstant[] = [
  ...UPGRADE_BOOSTS,
  ...BUILD_BOOSTS,
  ...HARVEST_BOOSTS,
  ...CARRY_BOOSTS,
  ...MOVE_BOOSTS,
  ...ATTACK_BOOSTS,
  ...HEAL_BOOSTS
];
const RAW_BOOST_MINERALS = new Set<string>(["H", "O", "U", "L", "K", "Z", "X"]);
const HAUL_BOOST_MIN_DIST = 10;
const BUILD_BOOST_MIN_TICKS = 200;
const BUILD_BOOST_MIN_ENERGY = 20000;
const BOOST_MINERAL_PER_PART = 30;
const BOOST_STAGE_LEAD = 30;
/** Free space a store must have before ore is sent to it. */
const MINERAL_ROOM = 2000;
/** Miners at one mineral at most. The first may take from upgrading, each further one only gets what that cannot use.
 * They shorten the digging, not the 50,000 ticks a mineral takes to grow back, so a fourth adds next to nothing. */
const MAX_MINERAL_MINERS = 3;
const BOOST_ENERGY_PER_PART = 20;
const BOOST_MAX_HAUL_ENERGY = 4000;

interface BoostInputLocal {
  mineral?: ResourceConstant;
  minerals?: ResourceConstant[];
  labNodeId?: string;
}

interface RoomBoostCtx {
  labNodeId: string;
  labCount: number;
  owned: Goods;
  energy: number;
  market?: Market;
  reserved: (r: string) => number;
  spawnTickWorth: number;
}

function boostPartTypeOf(mineral: ResourceConstant): BodyPartConstant | null {
  if (typeof BOOSTS === "undefined") return null;
  const table = BOOSTS as Record<string, Record<string, Record<string, number>>>;
  for (const part of Object.keys(table)) {
    if (table[part]?.[mineral]) return part as BodyPartConstant;
  }
  return null;
}

function unboostedPartsOf(creep: Creep, part: BodyPartConstant): number {
  if (!creep.body?.length) return 0;
  return creep.body.filter(p => p.type === part && (creep.spawning || p.hits > 0) && !p.boost).length;
}

function nextBoostForCreep(
  creep: Creep,
  minerals: ResourceConstant[]
): { mineral: ResourceConstant; parts: number } | null {
  for (const mineral of minerals) {
    const part = boostPartTypeOf(mineral);
    if (!part) continue;
    const parts = unboostedPartsOf(creep, part);
    if (parts > 0) return { mineral, parts };
  }
  return null;
}

function inWorkFor(goal: LabGoal | null | undefined, owned: Goods, r: string): number {
  if (!goal || r === goal.target) return 0;
  const steps = recipeChain(goal.target);
  if (!steps.includes(r)) return 0;
  let total = 0;
  const visit = (product: string, amount: number): void => {
    const recipe = recipeOf(product);
    if (!recipe || amount <= 0) return;
    const [a, b] = recipe;
    const check = (item: string, partner: string): void => {
      const paired = Math.min(amount, owned[partner] ?? 0);
      if (item === r) total += paired;
      else if (steps.includes(item)) visit(item, Math.max(0, paired - (owned[item] ?? 0)));
    };
    check(a, b);
    check(b, a);
  };
  visit(goal.target, goal.batch);
  return total;
}

function hasBoostParts(ctx: RoomBoostCtx | null, mineral: ResourceConstant, parts: number): boolean {
  if (!ctx || ctx.labCount < 1 || parts <= 0) return false;
  const usable = (ctx.owned[mineral] ?? 0) - ctx.reserved(mineral);
  return usable >= BOOST_MINERAL_PER_PART * parts && ctx.energy >= BOOST_ENERGY_PER_PART * parts;
}

function priceBoost(
  ctx: RoomBoostCtx,
  boosts: { mineral: ResourceConstant; parts: number }[],
  plainBillEt: number,
  boostedBillEt: number,
  extraOutputEt: number,
  lifeTicks: number,
  plainSpawnPartsEt = 0,
  boostedSpawnPartsEt = 0
) {
  const detour = boosts.length * BOOST_STAGE_LEAD;
  const effBill = lifeTicks > detour ? (boostedBillEt * lifeTicks) / (lifeTicks - detour) : boostedBillEt;
  const base = {
    boosts,
    plainBillEt,
    boostedBillEt: effBill,
    extraOutputEt,
    plainSpawnPartsEt,
    boostedSpawnPartsEt,
    spawnTickWorth: ctx.spawnTickWorth,
    lifeTicks,
    stock: ctx.owned,
    labs: ctx.labCount
  };
  if (!ctx.market) return boostNetGainEt(base);
  const priced = boostNetGainEt({ ...base, market: ctx.market });
  if (Number.isFinite(priced.mineralCostEt)) return priced;
  const mineralCosts: Record<string, number> = {};
  for (const { mineral } of boosts) mineralCosts[mineral] = compoundFallbackCost(mineral, ctx.market);
  return boostNetGainEt({ ...base, mineralCosts });
}

function huntCycleTicks(cand: OpsBodyShape, profile: BoostProfile, lairs: number, walkLap: number): number {
  const effA = (cand.attack ?? 0) * (profile.attack ? boostMult("attack", profile.attack) : 1);
  const effH = (cand.heal ?? 0) * (profile.heal ? boostMult("heal", profile.heal) : 1);
  const duel = keeperDuel({ work: 0, carry: 0, attack: effA, heal: effH, move: cand.move });
  if (!Number.isFinite(duel.lost)) return Infinity;
  const healT = duel.lost / Math.max(1, effH * HEAL_HIT);
  return lairs * (duel.ticks + healT) + walkLap;
}

function boostProfileMinerals(profile?: BoostProfile): ResourceConstant[] {
  if (!profile) return [];
  const out: ResourceConstant[] = [];
  if (profile.harvest) out.push(profile.harvest);
  if (profile.carry) out.push(profile.carry);
  if (profile.move) out.push(profile.move);
  if (profile.upgrade) out.push(profile.upgrade);
  if (profile.build) out.push(profile.build);
  if (profile.attack) out.push(profile.attack);
  if (profile.heal) out.push(profile.heal);
  return out;
}

function boostDosesFor(body: OpsBodyShape, profile?: BoostProfile): { mineral: ResourceConstant; parts: number }[] {
  if (!profile) return [];
  const doses: { mineral: ResourceConstant; parts: number }[] = [];
  if (profile.harvest && body.work > 0) doses.push({ mineral: profile.harvest, parts: body.work });
  if (profile.upgrade && body.work > 0) doses.push({ mineral: profile.upgrade, parts: body.work });
  if (profile.build && body.work > 0) doses.push({ mineral: profile.build, parts: body.work });
  if (profile.carry && body.carry > 0) doses.push({ mineral: profile.carry, parts: body.carry });
  if (profile.move && body.move > 0) doses.push({ mineral: profile.move, parts: body.move });
  if (profile.attack && (body.attack ?? 0) > 0) doses.push({ mineral: profile.attack, parts: body.attack ?? 0 });
  if (profile.heal && (body.heal ?? 0) > 0) doses.push({ mineral: profile.heal, parts: body.heal ?? 0 });
  return doses;
}

function boostMineralsOf(boost?: BoostInputLocal): ResourceConstant[] {
  if (!boost) return [];
  if (boost.minerals?.length) return boost.minerals;
  return boost.mineral ? [boost.mineral] : [];
}
const ENERGY_LOT = 10000;
/** Six labs keep about 60 WORK parts on GH, and a room feeds about 15 by itself. */
const FOCUS_WANT_ET = 45;
const BANK_NEW_FREE = 15000;
const upgradeCap = (rcl: number): number => (rcl === 8 ? 15 : Infinity);
/** What a unit of energy is worth in each sink (owner 2026-12-24). */
const SINK_WORTH = { build: 2, upgrade: 1 };
/** Sources of a new room that feed the building of its spawn, one team of builders each. */
const SETTLE_SOURCES = 4;
/** Builders on one site at once. */
const MAX_BUILDERS = 3;
const BUILD_SITE_WINDOW = 50;
const isBatchBuild = (type: StructureConstant): boolean =>
  type === STRUCTURE_SPAWN ||
  type === STRUCTURE_EXTENSION ||
  type === STRUCTURE_STORAGE ||
  type === STRUCTURE_TERMINAL ||
  type === STRUCTURE_LAB ||
  type === STRUCTURE_FACTORY ||
  type === STRUCTURE_NUKER ||
  type === STRUCTURE_POWER_SPAWN;
/** Guards that may be spent on one raid: home is worth a long fight, a remote is waited out. */
const GUARDS_FOR_HOME = 8;
const GUARDS_FOR_REMOTE = 2;
/** Ticks to pave a long route in, never slower than one tile alone. Raced at 50-1500:
 * from 300 up a road holds back the sites behind it. */
const ROAD_WINDOW = 150;
const ROAD_BODY_SHARE = 0.25;
const ROAD_FINISH_WINDOW = 1000;
/** A route half paved changes where it is fed from only for this much more. */
const SUPPLY_STICKS = 1.15;
/** Share of a remote source's energy that may never arrive: its crew must pay for itself without it. */
const REMOTE_LOSS = 0.35;
/** Income the spawn keeps beyond its bodies' bill, so a wave of replacements is still paid. */
const SPAWN_SLACK_ET = 6;
/** A road crew this close to the pace wanted is enough of a crew. */
const CREW_COVERS = 0.9;
/** Below this many ticks to downgrade the upgrade sink goes first again: any
 * upgrade restores the timer, so a short spell tops it back up. */
const DOWNGRADE_GUARD = 5000;
/** Ticks a hunter's successor may wait for the spawn and its price. */
const HUNTER_LEAD = 120;
/** How far ahead a production body's replacement holds back spending on sinks. */
const REPLACE_HORIZON = 100;
/** RCL2's full set: below it haulers refill on arrival. */
const FILLER_MIN_EXTENSIONS = 5;
/** Typical walk from the bank out to the extensions being filled. */
const FILLER_TRIP = 6;
/** Longest wait for a hauler while the room has no extensions. */
const SAVE_TICKS = 30;
const UPGRADE_RANGE = 3;
const RESERVE_CAP = 5000;
const RESERVE_EARLY_RCL7_CAP = 2100;
const RESERVE_CUSHION = 1500;
const RESERVE_URGENT = 400;
/** Energy kept in the terminal to ship ore with. */
const SHIPPING_FUEL = 1000;
const TERM_PRIME_FLOOR = DEFAULT_ENERGY_RESERVE + 1000;
const TERM_PRIME_FUEL = DEFAULT_ENERGY_RESERVE + 2000;
const TERM_PRIME_MIN_BANK = 10000;
const NOMARKET_CATALYST_CAP = 5000;

function hasNoMarketLabNeed(graph: NodeGraph, labCount: number, oreType: ResourceConstant, stock: number): boolean {
  if (labCount < 3 || !graph.empireLabPartners || stock >= NOMARKET_CATALYST_CAP) return false;
  const table = (REACTIONS as Record<string, Record<string, string>>)[oreType];
  if (!table) return false;
  return Object.keys(table).some(p => (graph.empireLabPartners![p as ResourceConstant] ?? 0) >= MIN_LOT);
}
/** Ticks a new lab tender has to find a free tile beside the old one. */
const RELIEF_OVERLAP = 20;

function edgeDist(graph: NodeGraph, fromId: string, toId: string): number {
  const from = graph.nodes[fromId];
  return from?.edges[toId]?.dist ?? Infinity;
}

function edgeSteps(graph: NodeGraph, fromId: string, toId: string): number {
  const from = graph.nodes[fromId];
  return from?.edges?.[toId]?.steps ?? Infinity;
}

function cheb(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function linkRangeOf(a: { pos: RoomPosition }, b: { pos: RoomPosition }): number {
  return Math.max(1, cheb(a.pos, b.pos));
}

function creepBody(c: Creep): BodyShape {
  return { work: c.getActiveBodyparts(WORK), carry: c.getActiveBodyparts(CARRY), move: c.getActiveBodyparts(MOVE) };
}

function isAlive(c: Creep, replaceLead: number): boolean {
  return c.spawning || (c.ticksToLive ?? 0) > replaceLead;
}

function isHaulJob(job: string): boolean {
  return job.startsWith("haul:") || job.startsWith("roadHaul:");
}

function routeOf(id: string): string {
  return id.slice(id.indexOf(":"));
}

function homeSourcePool(graph: NodeGraph): WorldNode[] {
  const all = mineableSources(graph);
  const home = all.filter(s => s.room === graph.roomName);
  return home.length > 0 ? home : all;
}

/** Steps from the spawn that will hire for `nodeId`: the nearest one. */
export function walkTo(graph: NodeGraph, nodeId: string): number {
  const walks = Object.values(graph.spawnNode?.walks ?? {}).map(w => w[nodeId] ?? Infinity);
  const nearest = Math.min(...walks);
  return Number.isFinite(nearest) ? nearest : edgeSteps(graph, graph.spawnNode?.id ?? "", nodeId);
}

/** Worst-case steps from any standing spawn to `nodeId`, used so slow-creep replacements arrive even on fallback spawns. */
export function maxWalkTo(graph: NodeGraph, nodeId: string): number {
  const walks = Object.values(graph.spawnNode?.walks ?? {})
    .map(w => w[nodeId])
    .filter((d): d is number => d !== undefined && Number.isFinite(d));
  return walks.length > 0 ? Math.max(...walks) : walkTo(graph, nodeId);
}

function roadedTileCounts(
  walkSteps: number,
  edge?: NodeEdge
): { paved: number; unpavedPlain: number; unpavedSwamp: number } | null {
  if (!edge?.roaded || edge.steps <= 0 || walkSteps < edge.steps) return null;
  const cov = Math.min(1, Math.max(0, edge.roadCoverage ?? 1));
  const unpaved = Math.min(edge.steps, Math.max(0, Math.ceil(edge.steps * (1 - cov) - 1e-9)));
  const extra = Math.max(0, edge.dist - edge.steps);
  const unpavedSwamp = Math.min(unpaved, Math.max(0, Math.ceil((2 * extra - unpaved) / 8)));
  const unpavedPlain = Math.max(0, unpaved - unpavedSwamp);
  return { paved: Math.max(0, edge.steps - unpavedPlain - unpavedSwamp), unpavedPlain, unpavedSwamp };
}

export function edgeWalkTicks(body: OpsBodyShape, walkSteps: number, edge?: NodeEdge): number {
  const tiles = roadedTileCounts(walkSteps, edge);
  if (!tiles) return walkSteps * walkPace(body);
  const heavy = body.work + (body.claim ?? 0);
  const roadPace = body.move <= 0 ? 1 : Math.max(1, Math.ceil(heavy / (body.move * 2)));
  const plainPace = walkPace(body);
  const swampPace = body.move <= 0 ? 1 : Math.max(1, Math.ceil((heavy * 5) / body.move));
  return tiles.paved * roadPace + tiles.unpavedPlain * plainPace + tiles.unpavedSwamp * swampPace;
}

function roadedMinerWalk(walkSteps: number, edge?: NodeEdge): { walk: number; roaded: boolean } {
  const tiles = roadedTileCounts(walkSteps, edge);
  if (!tiles) return { walk: walkSteps, roaded: false };
  return { walk: tiles.paved + 2 * tiles.unpavedPlain + 10 * tiles.unpavedSwamp, roaded: true };
}

const EMPTY_CREEPS: Creep[] = [];
const BODILESS_SET = new Set<string>(BODILESS);
const EMPTY_STRINGS = new Set<string>();

function groupCreepsByJob(creeps: Creep[]): Map<string, Creep[]> {
  const byJob = new Map<string, Creep[]>();
  for (const c of creeps) {
    const job = c.memory.job;
    if (!job) continue;
    let list = byJob.get(job);
    if (!list) {
      list = [];
      byJob.set(job, list);
    }
    list.push(c);
  }
  return byJob;
}

function countJobStaff(jc: Creep[], replaceLead: number, minCarry = 0): number {
  let n = 0;
  for (const c of jc) {
    if (minCarry > 0 && !c.spawning && c.getActiveBodyparts(CARRY) < minCarry) continue;
    if (isAlive(c, replaceLead)) n++;
  }
  return n;
}

/** The share of the op's body that `c` brings, at most 1. */
export function bodyShare(c: Creep, op: Op): number {
  const body = op.body;
  let least = 1;
  if (body.work) {
    const share = c.getActiveBodyparts(WORK) / body.work;
    if (share <= 0) return 0;
    if (share < least) least = share;
  }
  const carry = op.kind === "mine" && body.work < SOURCE_SATURATION_WORK ? 0 : body.carry;
  if (carry) {
    const share = c.getActiveBodyparts(CARRY) / carry;
    if (share <= 0) return 0;
    if (share < least) least = share;
  }
  if (body.claim) {
    const share = c.getActiveBodyparts(CLAIM) / body.claim;
    if (share <= 0) return 0;
    if (share < least) least = share;
  }
  return least;
}

const STAFF_FULL_SHARE = 0.75;

function jobDesignStaff(jc: Creep[], op: Op, replaceLead: number, pooledSlack = 0): number {
  let whole = 0;
  let pooled = 0;
  for (const c of jc) {
    if (!isAlive(c, replaceLead)) continue;
    const share = c.spawning ? 1 : bodyShare(c, op);
    if (share >= STAFF_FULL_SHARE) whole++;
    else pooled += share;
  }
  return whole + Math.floor(pooled + pooledSlack + 1e-9);
}

function isSmallBuildOp(openSites: NodeGraph["openSites"], op: OpOf<"build">): boolean {
  const site = op.inputs.site;
  if (!site) return false;
  if (site.structureType === STRUCTURE_ROAD) return true;
  let open: ConstructionSite | undefined;
  if (openSites) {
    for (const s of openSites) {
      if (
        s.pos.roomName === site.room &&
        s.pos.x === site.x &&
        s.pos.y === site.y &&
        s.structureType === site.structureType
      ) {
        open = s;
        break;
      }
    }
  }
  return (open ? open.progressTotal - open.progress : site.cost ?? Infinity) <= 300;
}

function smallBuildStaffCount(jc: Creep[], op: OpOf<"build">, lead: number): number {
  let whole = 0;
  let pooled = 0;
  for (const c of jc) {
    if (!isAlive(c, lead)) continue;
    const work = c.getActiveBodyparts(WORK);
    const carry = c.getActiveBodyparts(CARRY);
    const move = c.getActiveBodyparts(MOVE);
    const share = c.spawning
      ? 1
      : work >= op.body.work && carry > 0 && move >= Math.ceil((work + carry) / 2)
      ? 1
      : bodyShare(c, op);
    if (share >= STAFF_FULL_SHARE) whole++;
    else pooled += share;
  }
  return whole + Math.floor(pooled + 1e-9);
}

function buildDesignStaff(openSites: NodeGraph["openSites"], jc: Creep[], op: OpOf<"build">, lead: number): number {
  return isSmallBuildOp(openSites, op)
    ? smallBuildStaffCount(jc, op, lead)
    : jobDesignStaff(jc, op, lead, 1 - STAFF_FULL_SHARE);
}

/** Each hire counts as one, an adopted creep by what its body can do. */
function mixedStaff(jc: Creep[], op: Op, replaceLead: number): number {
  let whole = 0;
  let pooled = 0;
  let hired = 0;
  for (const c of jc) {
    if (!isAlive(c, replaceLead)) continue;
    if (c.memory.adopted) {
      const share = c.spawning ? 1 : bodyShare(c, op);
      if (share >= 0.75) whole++;
      else pooled += share;
    } else {
      hired++;
    }
  }
  return whole + Math.floor(pooled + 1e-9) + hired;
}

/** Count creeps assigned to `opId` that are NOT about to expire (one headcount!). */
export function countOpStaff(creeps: Creep[], opId: string, replaceLead: number, minCarry = 0): number {
  let n = 0;
  for (const c of creeps) {
    if (c.memory.job !== opId) continue;
    if (minCarry > 0 && !c.spawning && c.getActiveBodyparts(CARRY) < minCarry) continue;
    // Spawning creeps count by construction (no double-buy).
    if (isAlive(c, replaceLead)) n++;
  }
  return n;
}

/** WORK on station or on the way for `opId`, not counting bodies about to expire. */
function staffedWork(creeps: Creep[], opId: string, replaceLead: number): number {
  let work = 0;
  for (const c of creeps) {
    if (c.memory.job === opId && isAlive(c, replaceLead)) work += c.getActiveBodyparts(WORK);
  }
  return work;
}

function staffedCarry(creeps: Creep[], op: HaulOp, replaceLead: number): number {
  let carry = 0;
  for (const c of creeps) {
    if (c.memory.job !== op.id || !isAlive(c, replaceLead)) continue;
    if (c.spawning) {
      carry += op.body.carry;
    } else {
      const parts = c.getActiveBodyparts(CARRY);
      const move = c.getActiveBodyparts(MOVE);
      const pace = op.kind === "haul" && move > 0 && parts > move ? Math.ceil(parts / move) : 1;
      carry += (parts * 2) / (pace + 1);
    }
  }
  return carry;
}

/** Ticks until a hauler ordered now makes its first delivery. */
export function haulHorizon(body: OpsBodyShape, dist: number): number {
  return (scoreSpawn(body, 0).deliveryTicks ?? 0) + dist;
}

/** What the crew alive or spawning on the controller's buffer draws from it each tick. */
function sinkBurn(graph: NodeGraph, ops: Op[]): number {
  const { creeps, rcl } = graph.rooms[graph.roomName];
  const at = graph.controllerNode?.id;
  const upgrading = Math.min(
    rcl === 8 ? 15 : Infinity,
    staffedWork(creeps, `upgrade:${String(at)}`, 0) * UPGRADE_POWER
  );
  return ops.reduce(
    (burn, op) =>
      op.kind === "build" && op.inputs.supply.at === at ? burn + staffedWork(creeps, op.id, 0) * BUILD_POWER : burn,
    upgrading
  );
}

type HaulOp = OpOf<"haul"> | OpOf<"roadHaul">;

/** What replacing the producing bodies that come due within the horizon will cost:
 * a miner, filler or spawn-bound hauler whose replacement must leave soon and has
 * no younger body on the same job to cover it. */
function dueBill(graph: NodeGraph): number {
  const producing = (job: string): boolean =>
    job.startsWith("mine:") || job.startsWith("fill:") || (isHaulJob(job) && !job.includes("->ctrl:"));
  const byJob = new Map<string, Creep[]>();
  for (const c of graph.rooms[graph.roomName].creeps) {
    const job = c.memory.job ?? "";
    if (producing(job)) byJob.set(job, [...(byJob.get(job) ?? []), c]);
  }
  let bill = 0;
  for (const [job, crew] of byJob) {
    const from = job.split("->")[0].replace(/^[a-zA-Z]+:/, "");
    const dueBy = (c: Creep): number =>
      c.body.length * SPAWN_TICKS_PER_PART +
      edgeWalkTicks(creepBody(c), walkTo(graph, from), graph.spawnNode?.edges[from]) +
      REPLACE_HORIZON;
    const due = crew.filter(c => !c.spawning && (c.ticksToLive ?? 0) <= dueBy(c));
    if (due.length === 0 || due.length < crew.length) continue;
    bill += due.reduce((sum, c) => sum + c.body.reduce((e, p) => e + BODYPART_COST[p.type], 0), 0);
  }
  return bill;
}

function isHaulLike(op: Op): op is HaulOp {
  return op.kind === "haul" || op.kind === "roadHaul";
}

const fromNodeOf = (op: Op): string | undefined =>
  isHaulLike(op) || op.kind === "link"
    ? op.inputs.supply.at
    : op.kind === "mine" && op.inputs.handTo
    ? op.inputs.sourceNodeId
    : undefined;
const toNodeOf = (op: Op): string | undefined =>
  isHaulLike(op) || op.kind === "link" ? op.inputs.toNodeId : op.kind === "mine" ? op.inputs.handTo : undefined;

function makeHaul(
  kind: "haul" | "roadHaul",
  room: string,
  inputs: Omit<Inputs["haul"], "crew"> & Hire,
  tiles: number,
  order: { priority: number; replaceLead: number },
  swampTiles?: number
): [OpOf<"spawn">, Op] {
  return kind === "haul"
    ? makeCrewedOp("haul", room, inputs, order)
    : makeCrewedOp("roadHaul", room, { ...inputs, tiles, ...(swampTiles ? { swampTiles } : {}) }, order);
}

function rehireHaul(
  op: HaulOp,
  room: string,
  patch: {
    toNodeId?: string;
    dist?: number;
    count: number;
    tiles: number;
    swampTiles?: number;
    body?: BodyShape;
    replaceLead?: number;
  }
): [OpOf<"spawn">, Op] {
  const { crew, ...route } = op.inputs;
  return makeHaul(
    op.kind,
    room,
    {
      ...route,
      toNodeId: patch.toNodeId ?? route.toNodeId,
      dist: patch.dist ?? route.dist,
      count: patch.count,
      body: patch.body ?? crew.body,
      walk: crew.walk,
      spawnNodeId: crew.spawnNodeId
    },
    patch.tiles,
    { priority: op.priority, replaceLead: patch.replaceLead ?? op.replaceLead },
    patch.swampTiles
  );
}

function replaceOp(ops: Op[], at: number, opId: string, [rehired, moved]: [OpOf<"spawn">, Op]): void {
  ops[ops.findIndex(o => o.id === `spawn:${opId}`)] = rehired;
  ops[at] = moved;
}

/** Energy each staffed haul, link or hand-feeding miner is moving now. A relay link is fed by the
 * hauls that end at it; any other link by the miner standing on it. */
function staffedInflow(
  { rooms, roomName, relayNodes }: NodeGraph,
  ops: Op[],
  liveOnly = false,
  byJob?: Map<string, Creep[]>
): Map<string, number> {
  const index = byJob ?? groupCreepsByJob(rooms[roomName].creeps);
  const out = new Map<string, number>();
  const intoNode = new Map<string, number>();
  for (const op of ops) {
    if (!isHaulLike(op) && !(op.kind === "mine" && op.inputs.handTo)) continue;
    const full = rateOf(op.score, "energy");
    const lead = liveOnly ? 0 : op.replaceLead;
    const rate = Math.min(
      full,
      (countJobStaff(index.get(op.id) ?? EMPTY_CREEPS, lead) * full) / Math.max(1, op.target)
    );
    out.set(op.id, rate);
    const to = toNodeOf(op) ?? "";
    intoNode.set(to, (intoNode.get(to) ?? 0) + rate);
  }
  const relayLen = relayNodes.length;
  for (const op of ops) {
    if (op.kind !== "link") continue;
    const from = op.inputs.supply.at;
    const full = rateOf(op.score, "energy");
    let isRelay = false;
    for (let j = 0; j < relayLen; j++) {
      if (relayNodes[j].id === from) {
        isRelay = true;
        break;
      }
    }
    const mined = countJobStaff(index.get(`mine:${from}`) ?? EMPTY_CREEPS, liveOnly ? 0 : 10, 1) > 0;
    out.set(op.id, isRelay ? Math.min(full, intoNode.get(from) ?? 0) : mined ? full : 0);
  }
  return out;
}

/** What the spawn can put aside within SAVE_TICKS at the income it has now: at least one CARRY and its MOVE. */
function openingHaulBudget(graph: NodeGraph, ops: Op[]): number {
  const at = graph.spawnNode?.id;
  const { creeps } = graph.rooms[graph.roomName];
  let income = 1;
  for (const [id, rate] of staffedInflow(graph, ops)) {
    const op = ops.find(o => o.id === id);
    if (!op || toNodeOf(op) !== at || fromNodeOf(op) === at) continue;
    const full = rateOf(op.score, "energy");
    income +=
      isHaulLike(op) && op.inputs.dist > 0
        ? Math.min(full, haulRate(staffedCarry(creeps, op, op.replaceLead), op.inputs.dist))
        : rate;
  }
  return Math.max(PART_COST.carry + PART_COST.move, SAVE_TICKS * income);
}

/** Workmen who outlived their op keep working while nothing hauls for them: an
 * op like any other, so they are scored and reconciled. */
function carriedWorkers(graph: NodeGraph, ops: Op[]): Op[] {
  const spawnNode = graph.spawnNode;
  const ctrlNode = graph.controllerNode;
  if (!spawnNode || !ctrlNode || hasLiveHaul(graph, ops, false)) return [];
  const room = graph.rooms[graph.roomName];
  const bySource = new Map<string, Creep[]>();
  for (const c of room.creeps) {
    const job = c.memory.job ?? "";
    if (c.spawning || !job.startsWith("work:") || ops.some(o => o.id === job)) continue;
    const source = graph.nodes[job.slice(5)];
    if (source?.kind !== "source" || source.room !== graph.roomName) continue;
    bySource.set(source.id, [...(bySource.get(source.id) ?? []), c]);
  }
  const carried: Op[] = [];
  for (const [sourceId, workers] of bySource) {
    carried.push(
      ...makeCrewedOp(
        "work",
        graph.roomName,
        {
          spawnNodeId: spawnNode.id,
          sourceNodeId: sourceId,
          controllerNodeId: ctrlNode.id,
          body: creepBody(workers[0]),
          count: workers.length,
          walk: walkTo(graph, sourceId),
          dist: Math.max(1, edgeDist(graph, sourceId, spawnNode.id)),
          feedSpawn: room.rcl !== 1
        },
        { priority: 90, replaceLead: 0 }
      )
    );
  }
  return carried;
}

export const voyageKey = (v?: Voyage): string | undefined => v && `${v.trade}:${v.to}:${v.gone.length}`;

const crewOn = (graph: NodeGraph, job: string): boolean =>
  graph.rooms[graph.roomName].creeps.some(c => c.memory.job === job);

/** Something alive brings energy to the spawn: a workman, a filler with a stocked bank, or a haul (spawning counts: it is paid for) or link into it.
 * A miner alone does not - what it mines sits at the source. */
export function feedsSpawn(graph: NodeGraph, ops: Op[]): boolean {
  const roomName = graph.roomName;
  const { creeps } = graph.rooms[roomName];
  const hasBank = bankFlow(graph) > 0;
  for (const c of creeps) {
    const job = c.memory.job;
    if (!job) continue;
    if (hasBank && job.startsWith("fill:")) return true;
    if (!c.spawning && job.startsWith("work:") && c.room.name === roomName && c.getActiveBodyparts(WORK) > 0) {
      return true;
    }
  }
  return hasLiveHaul(graph, ops);
}

function hasLiveHaul(graph: NodeGraph, ops: Op[], onlySupplied = true, includeHand = true): boolean {
  const roomName = graph.roomName;
  const { creeps } = graph.rooms[roomName];
  const spawnId = graph.spawnNode?.id;
  const ctrlExclude = `->${graph.controllerNode?.id ?? "__none__"}`;
  for (const c of creeps) {
    const job = c.memory.job;
    if (!job) continue;
    if (includeHand && job.startsWith("mine:") && c.getActiveBodyparts(CARRY) > 0 && c.getActiveBodyparts(MOVE) === 0) {
      return true;
    }
    if (
      isHaulJob(job) &&
      !job.includes(ctrlExclude) &&
      c.getActiveBodyparts(MOVE) > 0 &&
      (!onlySupplied || haulSupplied(graph, job.slice(job.indexOf(":") + 1, job.indexOf("->")), j => j.memory.job))
    ) {
      return true;
    }
  }
  for (const o of ops) {
    if (o.kind !== "link" || o.inputs.toNodeId !== spawnId) continue;
    const mineJob = `mine:${o.inputs.supply.at}`;
    for (const c of creeps) {
      if (!c.spawning && c.memory.job === mineJob && c.getActiveBodyparts(CARRY) > 0) return true;
    }
  }
  return false;
}

function haulSupplied(graph: NodeGraph, at: string, jobOf: (c: Creep) => string | undefined): boolean {
  const node = graph.nodes[at];
  if (node?.kind !== "source" || node.bufferedEnergy > 0) return true;
  return graph.rooms[graph.roomName].creeps.some(
    c => jobOf(c) === `mine:${at}` && (c.spawning || c.getActiveBodyparts(WORK) > 0)
  );
}

const LOCKED_KINDS: OpKind[] = ["mine", "haul", "roadHaul", "reserve", "mineMineral", "react", "minHaul", "scavenge"];

const carriesOre = (c: Creep): boolean => {
  const kind = kindOfId(c.memory.job ?? "");
  return kind !== undefined && Boolean(typeOf(kind).traits.carriesOre) && c.store.getUsedCapacity() > 0;
};

/** Every place the op works at is still in the graph, and a haul still has something to carry. */
function stands(graph: NodeGraph, op: Op): boolean {
  if (op.kind === "mineMineral") return (graph.nodes[op.inputs.mineralNodeId]?.mineral?.mineralAmount ?? 0) > 0;
  if (op.kind === "react") {
    const labs = graph.nodes[op.inputs.labNodeId]?.labs;
    const { creeps } = graph.rooms[graph.roomName];
    return Boolean(labs && (labs.some(l => l.mineralType) || creeps.some(carriesOre)));
  }
  if (op.kind === "minHaul") {
    const storage = graph.spawnNode?.stores?.find(s => s.structureType === STRUCTURE_STORAGE);
    const desk = graph.nodes[op.inputs.terminalNodeId]?.terminal;
    const { creeps } = graph.rooms[graph.roomName];
    return Boolean(
      desk &&
        storage &&
        (op.inputs.resources.some(r => (storage.store[r] ?? 0) > 0) ||
          (desk.store[RESOURCE_ENERGY] ?? 0) < op.inputs.fuel ||
          creeps.some(c => c.memory.job === op.id && c.store.getUsedCapacity() > 0))
    );
  }
  if (op.kind === "scavenge") {
    return graph.rooms[graph.roomName].creeps.some(c => c.memory.job === op.id && c.store[RESOURCE_ENERGY] > 0);
  }
  if (op.kind === "reserve" && graph.nodes[op.inputs.controllerNodeId]?.sealed) return false;
  const from = fromNodeOf(op) ?? (op.kind === "mine" ? op.inputs.sourceNodeId : "");
  if (graph.nodes[from]?.sealed && !graph.nodes[from].bufferedEnergy) return false;
  const places =
    op.kind === "mine"
      ? [op.inputs.sourceNodeId]
      : op.kind === "reserve"
      ? [op.inputs.controllerNodeId]
      : [fromNodeOf(op), toNodeOf(op)];
  if (isHaulLike(op) && !haulSupplied(graph, op.inputs.supply.at, c => c.memory.job)) return false;
  return places.every(id => id !== undefined && graph.nodes[id] !== undefined);
}

function coldLockedOps(graph: NodeGraph, ids: Set<string>, creeps: Creep[]): Op[] {
  const spawnNode = graph.spawnNode;
  const roomState = graph.rooms[graph.roomName];
  if (!spawnNode || !roomState || (roomState.rcl ?? 0) <= 0) return [];
  const awayBlocked = (room: string): boolean =>
    room !== graph.roomName && Boolean(graph.raids?.[room] || graph.cutOff?.[room]);
  const ownedByOther = (id: string): boolean => {
    const owner = graph.miningRoomOf[id];
    return Boolean(owner && owner !== graph.roomName);
  };
  const living = (c: Creep): boolean =>
    !c.memory.lendTo && !c.memory.recycle && (c.spawning || (c.ticksToLive ?? 1) > 0);
  const rawWalk = (nodeId: string): number => {
    const w = walkTo(graph, nodeId);
    return Number.isFinite(w) && w >= 0 ? w : 0;
  };
  const byJob = new Map<string, Creep[]>();
  for (const c of creeps) {
    const job = c.memory.job;
    if (!job || ids.has(job) || !living(c)) continue;
    const list = byJob.get(job);
    if (list) list.push(c);
    else byJob.set(job, [c]);
  }
  const out: Op[] = [];
  for (const [job, list] of byJob) {
    if (job.startsWith("mine:")) {
      const sourceNodeId = job.slice(5);
      const node = graph.nodes[sourceNodeId];
      if (!node || node.kind !== "source" || awayBlocked(node.room) || ownedByOther(sourceNodeId)) continue;
      const workers = list.filter(c => c.spawning || c.getActiveBodyparts(WORK) > 0);
      if (workers.length === 0) continue;
      const body = creepBody(workers[0]);
      const handTo =
        node.room === graph.roomName && body.move === 0 && body.carry > 0 && node.posts?.length
          ? spawnNode.id
          : undefined;
      const [, mineOp] = makeCrewedOp(
        "mine",
        graph.roomName,
        {
          spawnNodeId: spawnNode.id,
          sourceNodeId,
          body,
          count: workers.length,
          walk: handTo ? 0 : rawWalk(sourceNodeId),
          sourceRate: node.sourceCapEt ?? SOURCE_RATE,
          ...(handTo ? { handTo } : {})
        },
        { priority: 400, replaceLead: 0 }
      );
      out.push(mineOp);
      continue;
    }
    const kind = job.startsWith("haul:") ? "haul" : job.startsWith("roadHaul:") ? "roadHaul" : undefined;
    if (!kind) continue;
    const arrow = job.indexOf("->");
    if (arrow < 0) continue;
    const fromId = job.slice(job.indexOf(":") + 1, arrow);
    const toNodeId = job.slice(arrow + 2);
    const fromNode = graph.nodes[fromId];
    const toNode = graph.nodes[toNodeId];
    if (!fromNode || fromNode.kind !== "source" || !toNode || ownedByOther(fromId)) continue;
    if (awayBlocked(fromNode.room) || awayBlocked(toNode.room)) continue;
    const haulers = list.filter(c => c.spawning || c.getActiveBodyparts(CARRY) > 0);
    if (haulers.length === 0) continue;
    const edge = fromNode.edges?.[toNodeId];
    const walk = rawWalk(fromId);
    const dist = edge?.dist && Number.isFinite(edge.dist) && edge.dist > 0 ? edge.dist : walk > 0 ? walk : 1;
    const [, haulOp] = makeHaul(
      kind,
      graph.roomName,
      {
        spawnNodeId: spawnNode.id,
        supply: flow("energy", fromId, fromNode.sourceCapEt ?? SOURCE_RATE),
        toNodeId,
        body: creepBody(haulers[0]),
        count: haulers.length,
        walk,
        dist
      },
      edge?.steps ?? dist,
      { priority: 300, replaceLead: 0 },
      edge?.swampTiles
    );
    out.push(haulOp);
  }
  return out;
}

/** A crew whose source left the plan works it until it dies, unless its place is gone, the room is
 * in recovery, or a build has nobody at all: then one miner that can carry is let go to be the first builder.
 * Where a haul delivers stays the plan's to choose: the spawn's bills change faster than a creep's life. */
export function keepCrews(graph: NodeGraph, plan: OpPlan, prior?: OpPlan): OpPlan {
  if (plan.ops.length === 0 || plan.ops.some(o => o.heartbeat)) return plan;
  const ids = new Set(plan.ops.map(o => o.id));
  const { creeps } = graph.rooms[graph.roomName];
  const candidates = prior ? prior.ops : coldLockedOps(graph, ids, creeps);
  if (candidates.length === 0) return plan;
  const crewed = new Set(creeps.map(c => c.memory.job));
  const bridge = `:${String(graph.spawnNode?.id)}->${String(graph.controllerNode?.id)}`;
  const isTermUnload = (op: Op): boolean =>
    op.kind === "haul" && op.inputs.supply.at.startsWith("terminal:") && op.inputs.toNodeId.startsWith("spawn:");
  const isTermLoad = (op: Op): boolean => op.kind === "haul" && op.inputs.toNodeId.startsWith("terminal:");
  const isCrossRoomSend = (op: Op): boolean =>
    op.kind === "haul" &&
    op.inputs.supply.at.startsWith("spawn:") &&
    op.inputs.toNodeId !== op.inputs.supply.at &&
    (op.inputs.toNodeId.startsWith("spawn:") || op.inputs.toNodeId.startsWith("bank:")) &&
    op.inputs.toNodeId !== `bank:${graph.roomName}`;
  const termSending = plan.ops.some(o => o.kind === "send" || isTermLoad(o));
  const termUnloading = plan.ops.some(isTermUnload);
  const rerouted = (op: HaulOp): boolean =>
    routeOf(op.id) === bridge ||
    (isTermUnload(op) && termSending) ||
    (isTermLoad(op) && termUnloading) ||
    (!isCrossRoomSend(op) && plan.ops.some(o => isHaulLike(o) && o.inputs.supply.at === op.inputs.supply.at));
  const kept = candidates.filter(
    op =>
      !ids.has(op.id) &&
      LOCKED_KINDS.includes(op.kind) &&
      crewed.has(op.id) &&
      stands(graph, op) &&
      !(isHaulLike(op) && rerouted(op))
  );
  const unbuilt = plan.ops.some(
    op => op.kind === "build" && op.inputs.site.room !== graph.colony?.room && !crewed.has(op.id)
  );
  const builds = (op: Op): boolean =>
    op.kind === "mine" && creeps.some(c => c.memory.job === op.id && c.getActiveBodyparts(CARRY) > 0);
  const builder = unbuilt ? kept.findIndex(builds) : -1;
  if (builder >= 0) kept.splice(builder, 1);
  const mined = new Set(kept.map(op => (op.kind === "mine" ? op.inputs.sourceNodeId : "")));
  const wires = prior
    ? prior.ops.filter(op => op.kind === "link" && !ids.has(op.id) && mined.has(op.inputs.supply.at))
    : [];
  return {
    ...plan,
    ops: [
      ...plan.ops,
      ...[...kept, ...wires].map(
        (op): Op =>
          op.kind === "react"
            ? { ...op, inputs: { ...op.inputs, goal: null }, retiring: true }
            : { ...op, retiring: true }
      )
    ]
  };
}

/** Whether a creep with these parts can do the op at all. */
function canDo(graph: NodeGraph, op: Op, c: Creep): boolean {
  const hasWork = c.getActiveBodyparts(WORK) > 0;
  const hasCarry = c.getActiveBodyparts(CARRY) > 0;
  if (BODILESS.includes(op.kind) || op.kind === "react" || op.kind === "minHaul" || op.kind === "cross") return false;
  if (op.kind === "guard") return c.getActiveBodyparts(RANGED_ATTACK) > 0;
  if (op.kind === "clearCore") return c.getActiveBodyparts(ATTACK) > 0;
  if (op.kind === "hunt") return c.getActiveBodyparts(ATTACK) > 0;
  if (op.kind === "scout") return c.body.every(p => p.type === MOVE);
  if (op.kind === "reserve" || op.kind === "claim") return c.getActiveBodyparts(CLAIM) > 0;
  if (op.kind === "upgrade" || op.kind === "work" || op.kind === "build" || op.kind === "repair")
    return hasWork && hasCarry;
  if (op.kind === "haulMineral" || op.kind === "fill" || op.kind === "scavenge") return hasCarry && !hasWork;
  if (op.kind === "mineMineral")
    return hasWork && !hasCarry && (op.body.work <= 10 || c.getActiveBodyparts(WORK) >= op.body.work * 0.5);
  if (isHaulLike(op))
    return hasCarry && !(op.inputs.supply.at === op.inputs.toNodeId && Boolean(graph.spawnNode?.post));
  return hasWork;
}

function builderShaped(c: Creep): boolean {
  const work = c.getActiveBodyparts(WORK);
  const carry = c.getActiveBodyparts(CARRY);
  return work >= 1 && carry >= 2 && c.getActiveBodyparts(MOVE) * 2 >= work + carry;
}

function stationOfOp(graph: NodeGraph, op: Op): { room: string; x: number; y: number } | undefined {
  if (op.kind === "build") return op.inputs.site;
  if (op.kind === "upgrade") return graph.nodes[op.inputs.supply.at] ?? graph.controllerNode ?? undefined;
  if (op.kind === "mine") return graph.nodes[op.inputs.sourceNodeId];
  if (op.kind === "fill") return graph.spawnNode ?? undefined;
  if (op.kind === "scavenge") return graph.spoils?.[op.inputs.room]?.node;
  if (isHaulLike(op)) return graph.nodes[op.inputs.supply.at] ?? graph.nodes[op.inputs.toNodeId];
  return graph.nodes[fromNodeOf(op) ?? toNodeOf(op) ?? ""] ?? graph.spawnNode ?? undefined;
}

function canReachStation(c: Creep, station: { room: string; x: number; y: number } | undefined, extra = 0): boolean {
  if (c.spawning || !station || !c.room?.name || c.room.name === station.room) return true;
  if (!Number.isFinite(station.x) || !Number.isFinite(station.y)) return true;
  const move = c.getActiveBodyparts(MOVE);
  if (move <= 0) return false;
  const from = c.pos ?? { x: 25, y: 25, roomName: c.room.name };
  const dist = roomsRange(from, station) + Math.max(0, extra);
  const carried = c.store?.getUsedCapacity ? c.store.getUsedCapacity() : c.store?.[RESOURCE_ENERGY] ?? 0;
  const load = Math.ceil(carried / CARRY_CAP);
  const heavy = c.body
    ? c.body.filter(p => p.type !== MOVE && p.type !== CARRY).length
    : c.getActiveBodyparts(WORK) +
      c.getActiveBodyparts(CLAIM) +
      c.getActiveBodyparts(ATTACK) +
      c.getActiveBodyparts(RANGED_ATTACK) +
      c.getActiveBodyparts(HEAL) +
      c.getActiveBodyparts(TOUGH);
  return (c.ticksToLive ?? 0) > loadedTripTicks(heavy, load, move, dist, false);
}

function canReachOp(graph: NodeGraph, op: Op, c: Creep): boolean {
  return canReachStation(c, stationOfOp(graph, op), isHaulLike(op) || op.kind === "scavenge" ? op.inputs.dist ?? 0 : 0);
}

/** The first room in `rooms`, other than home, this op sends its creeps into. */
function awayRoomIn(graph: NodeGraph, op: Op, rooms: Record<string, unknown>): string | undefined {
  const kind = op.kind;
  if (kind === "guard" || kind === "clearCore" || kind === "scout" || kind === "cross" || kind === "spawn")
    return undefined;
  const home = graph.roomName;
  const nodes = graph.nodes;
  const at = op.inputs as Partial<Record<"sourceNodeId" | "controllerNodeId" | "toNodeId", string>> & {
    supply?: { at: string };
    site?: { room: string };
  };
  let r: string | undefined = nodes[at.sourceNodeId ?? ""]?.room;
  if (r !== undefined && r !== home && rooms[r]) return r;
  r = nodes[at.controllerNodeId ?? ""]?.room;
  if (r !== undefined && r !== home && rooms[r]) return r;
  r = nodes[at.toNodeId ?? ""]?.room;
  if (r !== undefined && r !== home && rooms[r]) return r;
  r = nodes[at.supply?.at ?? ""]?.room;
  if (r !== undefined && r !== home && rooms[r]) return r;
  r = at.site?.room;
  return r !== undefined && r !== home && rooms[r] ? r : undefined;
}

/** The raided room, other than home, this op sends its creeps into. */
export const raidedRoom = (graph: NodeGraph, op: Op): string | undefined => awayRoomIn(graph, op, graph.raids);

const isCutOff = (graph: NodeGraph, op: Op): boolean =>
  graph.cutOff !== undefined && awayRoomIn(graph, op, graph.cutOff) !== undefined;

/** Which creep changes job: the plan's staffing, never the loop's choice. Whoever is left without one joins `idle`. */
export function assignCreeps(graph: NodeGraph, plan: OpPlan, idle: Creep[] = []): Map<Creep, string> {
  const { creeps } = graph.rooms[graph.roomName];
  const moves = new Map<Creep, string>();
  const ids = new Set(plan.ops.map(op => op.id));
  const jobOf = (c: Creep): string | undefined => moves.get(c) ?? c.memory.job;
  const haveOf = (id: string): number => creeps.filter(c => jobOf(c) === id).length;
  const fed = hasLiveHaul(graph, plan.ops, false);
  const surplus = (graph.spawnNode?.bufferedEnergy ?? 0) > 0;
  // A bridge the sink needs nothing from waits for the pile to drain: it keeps its job.
  const wire = plan.ops.find(
    (o): o is OpOf<"link"> =>
      o.kind === "link" && o.inputs.supply.at === graph.spawnNode?.id && o.inputs.toNodeId === graph.controllerNode?.id
  );
  const ctrlUpgrade = plan.ops.find(
    (o): o is OpOf<"upgrade"> => o.kind === "upgrade" && o.inputs.supply.at === graph.controllerNode?.id
  );
  const directCtrl = plan.ops.reduce(
    (s, o) =>
      o !== wire && toNodeOf(o) === graph.controllerNode?.id && fromNodeOf(o) !== graph.spawnNode?.id
        ? s + rateOf(o.score, "energy")
        : s,
    0
  );
  const pureWire = Boolean(
    wire && (!ctrlUpgrade || ctrlUpgrade.inputs.supply.rate <= directCtrl + rateOf(wire.score, "energy") + 1e-6)
  );
  const upgrading = plan.ops.some(o => o.kind === "upgrade");
  const buildingCtrl = plan.ops.some(o => o.kind === "build" && o.inputs.supply.at === graph.controllerNode?.id);
  const bridgeRoute = `:${String(graph.spawnNode?.id)}->${String(graph.controllerNode?.id)}`;
  const termLoadRoute = graph.spawnNode && graph.terminalNode ? `:${graph.spawnNode.id}->${graph.terminalNode.id}` : "";
  const isTermLoadRoute = (id?: string): boolean =>
    Boolean(termLoadRoute && id && isHaulJob(id) && routeOf(id) === termLoadRoute);
  const termLoadOp = termLoadRoute ? plan.ops.find(o => isHaulLike(o) && o.id.endsWith(termLoadRoute)) : undefined;
  const termSending = plan.ops.some(o => o.kind === "send" || (Boolean(termLoadRoute) && o.id.endsWith(termLoadRoute)));
  const termUnloading = plan.ops.some(
    o => o.kind === "haul" && o.inputs.supply.at.startsWith("terminal:") && o.inputs.toNodeId.startsWith("spawn:")
  );
  const starved = (op: Op): boolean => isHaulLike(op) && !haulSupplied(graph, op.inputs.supply.at, jobOf);
  const surplusIn = (id: string): boolean => plan.ops.some(o => o.id === id && haveOf(id) > o.target);
  const termLoadKeep = new Set<Creep>(
    termSending && !termUnloading && termLoadRoute
      ? creeps
          .filter(
            c =>
              isTermLoadRoute(c.memory.job) &&
              !(c.memory.spare && surplusIn(c.memory.job ?? "")) &&
              (c.spawning || (c.getActiveBodyparts(MOVE) > 0 && c.getActiveBodyparts(CARRY) > 0))
          )
          .sort(
            (a, b) =>
              Number(Boolean(termLoadOp && b.memory.job === termLoadOp.id)) -
                Number(Boolean(termLoadOp && a.memory.job === termLoadOp.id)) ||
              Number(Boolean(b.spawning)) - Number(Boolean(a.spawning)) ||
              Number(b.getActiveBodyparts(WORK) === 0) - Number(a.getActiveBodyparts(WORK) === 0) ||
              (b.ticksToLive ?? 0) - (a.ticksToLive ?? 0)
          )
          .slice(0, termLoadOp?.target ?? 1)
      : []
  );
  if (termLoadOp) {
    for (const c of termLoadKeep) {
      if (c.memory.job !== termLoadOp.id) moves.set(c, termLoadOp.id);
    }
  }

  for (const c of creeps) {
    if (c.memory.lendTo) continue;
    // A teller cannot walk to another job.
    if (!c.spawning && c.getActiveBodyparts(MOVE) === 0) continue;
    if (c.memory.job && ids.has(c.memory.job) && !(c.memory.spare && surplusIn(c.memory.job))) continue;
    const haulRoute = c.memory.job && isHaulJob(c.memory.job) ? routeOf(c.memory.job) : undefined;
    if (haulRoute) {
      const sameRoute = plan.ops.find(o => isHaulLike(o) && o.id.endsWith(haulRoute));
      if ((upgrading || buildingCtrl) && (!pureWire || sameRoute) && haulRoute === bridgeRoute) {
        if (sameRoute) moves.set(c, sameRoute.id);
        continue;
      }
      if (termLoadRoute && haulRoute === termLoadRoute && termLoadKeep.has(c)) {
        if (sameRoute) moves.set(c, sameRoute.id);
        continue;
      }
      if (sameRoute && (c.spawning || c.getActiveBodyparts(CARRY) > 0) && haveOf(sameRoute.id) < sameRoute.target) {
        moves.set(c, sameRoute.id);
        continue;
      }
    }
    if (haulRoute && c.getActiveBodyparts(CARRY) > 0) {
      const at = haulRoute.slice(1).split("->")[0];
      const onward = plan.ops
        .filter(
          o =>
            isHaulLike(o) &&
            !o.retiring &&
            !starved(o) &&
            o.inputs.supply.at === at &&
            graph.nodes[at]?.kind === "source" &&
            canReachOp(graph, o, c)
        )
        .sort((a, b) => haveOf(a.id) / a.target - haveOf(b.id) / b.target)[0];
      if (onward) {
        moves.set(c, onward.id);
        continue;
      }
    }
    if (c.spawning || c.memory.recycle || carriesOre(c)) continue;
    const hasWork = c.getActiveBodyparts(WORK) > 0;
    const hasCarry = c.getActiveBodyparts(CARRY) > 0;
    const hasClaim = c.getActiveBodyparts(CLAIM) > 0;
    if (hasClaim && !hasWork && !hasCarry) {
      idle.push(c);
      continue;
    }
    if (c.memory.job?.startsWith("mineMineral:")) continue;
    if (hasWork && hasCarry && !fed && mineableSources(graph).length > 0) {
      const existing = c.memory.job?.startsWith("work:") ? graph.nodes[c.memory.job.slice(5)] : undefined;
      if (existing?.kind === "source" && existing.room === graph.roomName) continue;
      const pool = homeSourcePool(graph).filter(s => canReachStation(c, s));
      if (pool.length > 0) {
        const hub = graph.spawnNode;
        const pick = hub
          ? [...pool].sort((a, b) => (a.edges[hub.id]?.dist ?? Infinity) - (b.edges[hub.id]?.dist ?? Infinity))[0]
          : pool[0];
        moves.set(c, `work:${pick.id}`);
        continue;
      }
    }
    const producer = !surplus && Boolean(c.memory.job?.startsWith("work:"));
    const order: OpKind[] = producer ? ["mine", "haul", "build", "upgrade"] : ["build", "upgrade", "haul", "mine"];
    const rank = (k: OpKind): number => (order.includes(k) ? order.indexOf(k) : order.length);
    const fits = (op: Op): boolean => {
      if (isCutOff(graph, op) && c.room.name === graph.roomName) return false;
      if (op.kind === "mine" && producer) return haveOf(op.id) + op.target < (graph.nodes[op.id.slice(5)]?.spots ?? 0);
      if (op.kind === "fill" && haveOf(op.id) > 0 && isHaulJob(c.memory.job ?? "")) return false;
      if (!canReachOp(graph, op, c)) return false;
      return canDo(graph, op, c);
    };
    const byFit = (a: Op, b: Op): number => {
      if (starved(a) !== starved(b)) return starved(a) ? 1 : -1;
      if (hasWork && hasCarry && rank(a.kind) !== rank(b.kind)) return rank(a.kind) - rank(b.kind);
      return b.priority - a.priority;
    };
    const best = plan.ops.filter(op => !op.retiring && haveOf(op.id) < op.target && fits(op)).sort(byFit)[0];
    if (best) {
      moves.set(c, best.id);
      continue;
    }
    if (hasWork || !hasCarry) {
      idle.push(c);
      continue;
    }
    const storage = graph.spawnNode?.stores?.find(s => s.structureType === STRUCTURE_STORAGE);
    const storageCapped =
      graph.rooms[graph.roomName].rcl === 8 &&
      storage !== undefined &&
      (storage.store?.getFreeCapacity?.(RESOURCE_ENERGY) ?? 0) < 10000;
    if (pureWire && (upgrading || buildingCtrl) && haulRoute === bridgeRoute) continue;
    if (storageCapped) {
      idle.push(c);
      continue;
    }
    const crowded = plan.ops
      .filter(op => isHaulLike(op) && !op.retiring && !isTermLoadRoute(op.id) && fits(op))
      .sort((a, b) => haveOf(a.id) - a.target - (haveOf(b.id) - b.target) || byFit(a, b))[0];
    if (crowded) moves.set(c, crowded.id);
    else idle.push(c);
  }

  // Borrow surviving builder-shaped creeps back from upgrading when a site opens.
  let build: OpOf<"build"> | undefined;
  let buildAssigned: Creep[] = [];
  for (const op of plan.ops) {
    if (op.kind !== "build" || op.inputs.site.room === graph.colony?.room) continue;
    const assigned = creeps.filter(c => jobOf(c) === op.id);
    if (buildDesignStaff(graph.openSites, assigned, op, op.replaceLead) < op.target) {
      build = op;
      buildAssigned = assigned;
      break;
    }
  }
  if (build) {
    const minTtl = Math.max(60, build.replaceLead);
    for (const c of creeps) {
      if (buildDesignStaff(graph.openSites, buildAssigned, build, build.replaceLead) >= build.target) break;
      if (c.spawning || c.memory.lendTo || !jobOf(c)?.startsWith("upgrade:")) continue;
      if (builderShaped(c) && (c.ticksToLive ?? 0) > minTtl && canReachOp(graph, build, c)) {
        moves.set(c, build.id);
        buildAssigned.push(c);
      }
    }
  }
  return moves;
}

/** The job of its own room that a worker no open job wants joins: the one it is in, or else the least crowded. */
export function crowdedJob(graph: NodeGraph, plan: OpPlan, c: Creep): string | undefined {
  const { creeps } = graph.rooms[graph.roomName];
  const surplus = (op: Op): number => creeps.filter(x => x.memory.job === op.id).length - op.target;
  const suits = (op: Op): boolean =>
    canReachOp(graph, op, c) &&
    (op.kind === "build"
      ? builderShaped(c) && op.inputs.site.structureType !== STRUCTURE_ROAD
      : op.kind === "upgrade" && canDo(graph, op, c));
  const jobs = plan.ops.filter(op => suits(op) && op.target > 0 && !op.retiring);
  const own = jobs.find(op => op.id === c.memory.job);
  return (own ?? jobs.sort((a, b) => surplus(a) - surplus(b) || b.priority - a.priority)[0])?.id;
}

/** Whoever has been without work too long goes back to the spawn, if it gives back more than the walk costs. A job that
 * opens on the way may still have it. Nobody goes while the room recovers: it may have no hands left to carry the energy. */
export function offerRecycling(
  graph: NodeGraph,
  plan: OpPlan,
  distOf: (graph: NodeGraph, station: Station, c: Creep) => number
): OpPlan {
  const hub = graph.spawnNode;
  if (!hub) return plan;
  const nobody = isFull(storageOf(hub)) || plan.ops.some(o => o.heartbeat);
  const creeps: Inputs["recycle"]["creeps"] = [];
  for (const c of nobody ? [] : graph.rooms[graph.roomName].creeps) {
    const carried = c.store[RESOURCE_ENERGY];
    if (c.memory.lendTo || !givenUpOn(c, graph.tick) || c.store.getUsedCapacity() > carried) continue;
    const dist = distOf(graph, hub, c);
    if (recycleWorth(c, dist) <= 0) continue;
    const walk = walkTicks(c, dist);
    creeps.push({ name: c.name, refund: refundOf(c.body, (c.ticksToLive ?? 0) - walk) + carried, walk });
  }
  const op = makeOp("recycle", graph.roomName, { spawnNodeId: hub.id, creeps }, { priority: 0, replaceLead: 0 });
  return { ...plan, ops: [...plan.ops, op] };
}

/** An open site keeps the claim it was chosen on. */
function standingSite(graph: NodeGraph, standing: ConstructionSite, prior?: OpPlan): Site {
  const room = standing.pos.roomName;
  const at = { x: standing.pos.x, y: standing.pos.y, structureType: standing.structureType, room };
  const id = siteId(room, at);
  for (const op of prior?.ops ?? []) {
    if (op.kind !== "build") continue;
    if (op.inputs.site.id === id || holdsTile(op.inputs.site, room, at)) return op.inputs.site;
  }
  return propose(graph.roomName, {
    ...at,
    forNodeId: mineableSources(graph).find(n => n.room === room)?.id ?? graph.spawnNode?.id ?? "",
    gainEt: 0,
    why: "standing site",
    cost: standing.progressTotal
  });
}

/** What to build now. A standing site is finished first, except that an open route
 * is weighed again beside every other site. */
function nextSite(survey: Survey, prior?: OpPlan): Site | null {
  const { graph } = survey;
  const isWorthFinishing = (s: ConstructionSite): boolean =>
    graph.leavesIn === undefined ||
    paysBack(graph, { cost: s.progressTotal - s.progress, gainEt: standingSite(graph, s, prior).gainEt });
  const open = graph.openSites.filter(isWorthFinishing);
  const other = open.find(s => s.structureType !== STRUCTURE_ROAD);
  if (other) return standingSite(graph, other, prior);
  const sites = offeredSites(survey);
  const stray = open.find(s => !sites.some(site => holdsTile(site, s.pos.roomName, s.pos)));
  return stray ? standingSite(graph, stray, prior) : bestSite(survey, sites);
}

function capRoadNeed(
  budget: number,
  dist: number,
  walk: number,
  energy: number,
  needEt: number,
  body: BodyShape
): { needEt: number; body: BodyShape } {
  const maxCost = energy * ROAD_BODY_SHARE;
  if (opsBodyCost(body) <= maxCost) return { needEt, body };
  const floorEt = Math.min(needEt, Math.max(2, energy / ROAD_FINISH_WINDOW));
  for (const scale of [0.75, 0.55, 0.4, 0.3, 0.22, 0.16, 0.12, 0.08, 0.05]) {
    const candEt = needEt * scale;
    if (candEt < floorEt) break;
    const cand = builderBodyFor(budget, dist, candEt, walk);
    if (cand && opsBodyCost(cand) <= maxCost) return { needEt: candEt, body: cand };
  }
  const floorBody = builderBodyFor(budget, dist, floorEt, walk);
  return floorBody && opsBodyCost(floorBody) < opsBodyCost(body)
    ? { needEt: floorEt, body: floorBody }
    : { needEt, body };
}

/** Energy a site still takes, the pace to build it at, and how far that work lies from `from` on average. */
function workLeft(graph: NodeGraph, site: Site, from: WorldNode): { energy: number; paceEt: number; dist: number } {
  const at = { x: site.x, y: site.y };
  const open = graph.openSites.find(
    s => s.pos.roomName === site.room && s.pos.x === at.x && s.pos.y === at.y && s.structureType === site.structureType
  );
  const tiles = site.tiles
    ? tilesLeft(graph, site.room, site.tiles)
    : [{ ...at, cost: open ? Math.max(0, open.progressTotal - open.progress) : site.cost }];
  const energy = tiles.reduce((sum, t) => sum + t.cost, 0);
  const reach = tiles.reduce((sum, t) => sum + t.cost * cheb(t, from), 0);
  const largest = tiles.reduce((most, t) => Math.max(most, t.cost), 1);
  const paceEt = Math.max(largest / BUILD_SITE_WINDOW, energy / ROAD_WINDOW);
  return { energy, paceEt, dist: Math.max(1, energy > 0 ? Math.round(reach / energy) : cheb(at, from)) };
}

/** The node a haul's energy ends up at, through a relay's link if it lands on one. */
function landsAt(graph: NodeGraph, ops: Op[], id: string): string {
  if (!graph.relayNodes.some(relay => relay.id === id)) return id;
  const wire = ops.find((op): op is OpOf<"link"> => op.kind === "link" && op.inputs.supply.at === id);
  return wire ? wire.inputs.toNodeId : id;
}

/** Pure planner: NodeGraph in -> OpPlan out. */
export function planRoom(graph: NodeGraph, prior?: OpPlan): OpPlan {
  return planRoomPass(graph, prior, 0);
}

function planRoomPass(graph: NodeGraph, prior: OpPlan | undefined, spawnTickWorth: number): OpPlan {
  const spawnNode = graph.spawnNode;
  const ctrlNode = graph.controllerNode;
  if (!spawnNode || !ctrlNode || mineableSources(graph).length === 0) {
    return {
      tick: graph.tick,
      room: graph.roomName,
      colony: graph.colony?.room,
      ops: [],
      chains: [],
      expectedCpEt: 0,
      expectedMinedEt: 0,
      expectedSpawnLoad: 0,
      expectedCpuPerTick: 0
    };
  }

  const roomName = graph.roomName;
  const { creeps, rcl, energyAvailable, energyCapacityAvailable } = graph.rooms[roomName];
  const rclUpgradeCap = upgradeCap(rcl);
  const spawnCount = spawnNode.spawns?.length ?? 1;
  const spawnCapPartsEt = spawnCount * SPAWN_RATE * SPAWN_HEADROOM;
  let spawnUsed = 0;
  const maxPhysSpawn = (): number => Math.max(0, spawnCount * SPAWN_RATE - spawnUsed);
  const ops: Op[] = [];
  const chains: string[] = [];
  const pushLink = (supply: Inputs["link"]["supply"], toNodeId: string, range: number, priority: number): void => {
    ops.push(makeOp("link", roomName, { supply, toNodeId, range }, { priority, replaceLead: 0 }));
  };
  const pushHaul = (
    kind: "haul" | "roadHaul",
    inputs: Omit<Inputs["haul"], "crew" | "spawnNodeId"> & Omit<Hire, "spawnNodeId">,
    tiles: number,
    priority: number,
    deliveryTicks = 0,
    swampTiles = 0
  ): void => {
    ops.push(
      ...makeHaul(
        kind,
        roomName,
        { spawnNodeId: spawnNode.id, ...inputs },
        tiles,
        { priority, replaceLead: deliveryTicks + 10 + boostMineralsOf(inputs.boost).length * BOOST_STAGE_LEAD },
        swampTiles
      )
    );
  };
  const pushWork = (
    inputs: Omit<Inputs["work"], "crew" | "spawnNodeId" | "controllerNodeId"> & Omit<Hire, "spawnNodeId">,
    order: { priority: number; replaceLead: number; heartbeat?: boolean }
  ): [OpOf<"spawn">, Op] => {
    const pair = makeCrewedOp(
      "work",
      roomName,
      { spawnNodeId: spawnNode.id, controllerNodeId: ctrlNode.id, ...inputs },
      order
    );
    ops.push(...pair);
    return pair;
  };

  const hasLiveInflow = feedsSpawn(graph, prior?.ops ?? []);
  const mined = creeps.some(
    c => !c.spawning && (c.memory.job ?? "").startsWith("mine:") && c.getActiveBodyparts(WORK) > 0
  );
  const hasLiveFill = creeps.some(c => (c.memory.job ?? "").startsWith("fill:") && c.getActiveBodyparts(CARRY) > 0);
  const canFillExtensions = hasLiveFill || hasLiveHaul(graph, prior?.ops ?? [], true, false);
  // No extensions yet: the spawn refills itself to all it can hold, so waiting always pays for the next body.
  const opening = energyCapacityAvailable <= SPAWN_ENERGY_CAPACITY;
  const budget =
    opening || (mined && canFillExtensions)
      ? energyCapacityAvailable
      : hasLiveInflow
      ? Math.min(energyCapacityAvailable, Math.max(energyAvailable, SPAWN_ENERGY_CAPACITY))
      : energyAvailable;

  const bankedEt = bankFlow(graph);
  const tellerBudget =
    !hasLiveFill && bankedEt === 0 && energyAvailable < 800
      ? Math.min(budget, Math.max(energyAvailable, SPAWN_ENERGY_CAPACITY))
      : budget;
  const fBody = fillerBody(budget, energyCapacityAvailable);
  // From a stocked bank one filler restarts the room, sooner than any miner can.
  const bankRestarts = fBody !== null && bankedEt > 0 && (graph.built.extension ?? 0) >= FILLER_MIN_EXTENSIONS;

  // Survival heartbeat: if nobody is alive to bring energy, emit one affordable
  // recovery work op right now so the spawn can never lock itself out.
  if (!hasLiveInflow && !bankRestarts && !opening) {
    const recoveryBody = workmanBody(Math.max(energyAvailable, PART_COST.work + PART_COST.carry + PART_COST.move));
    if (recoveryBody) {
      // Pick closest source by real BFS walk cost.
      const nearest = [...mineableSources(graph)].sort(
        (a, b) => edgeDist(graph, spawnNode.id, a.id) - edgeDist(graph, spawnNode.id, b.id)
      )[0];
      const walkSteps = walkTo(graph, nearest.id);
      const walkDist = edgeDist(graph, spawnNode.id, nearest.id);
      const [, recovery] = pushWork(
        {
          sourceNodeId: nearest.id,
          body: recoveryBody,
          count: 1,
          walk: walkSteps,
          dist: walkDist,
          feedSpawn: rcl !== 1
        },
        { priority: 1000, replaceLead: 0, heartbeat: true }
      );
      chains.push(`heartbeat: spawn -> work(${nearest.id}) ~${rateOf(recovery.score, "energy").toFixed(1)} e/t`);
    }
  }

  // While income is a trickle, saving up costs more than small bodies do: buy what a short wait pays for.
  const haulBudget = opening ? Math.min(budget, openingHaulBudget(graph, prior?.ops ?? [])) : budget;

  // With a core link that can forward, every source link fires into it.
  const spawnHasStore = Boolean(
    spawnNode.stores?.some(s => s.structureType === STRUCTURE_STORAGE || s.structureType === STRUCTURE_CONTAINER)
  );
  // Upgraders can stand beside the bank and still reach the controller: a pile dropped between them is one pile.
  const bankAt = spawnNode.bank ?? spawnNode;
  const bankInReach =
    !ctrlNode.link &&
    !ctrlNode.stores?.length &&
    Math.max(Math.abs(bankAt.x - ctrlNode.x), Math.abs(bankAt.y - ctrlNode.y)) <= UPGRADE_RANGE + 1;
  const spawnCanFeedCtrlLink = Boolean(spawnNode.link && ctrlNode.link && spawnHasStore && budget >= 600);
  const downgrading = (ctrlNode.controller?.ticksToDowngrade ?? Infinity) < DOWNGRADE_GUARD;
  const levelOf = (r: string): number =>
    graph.controllerNodes.find(c => c.room === r)?.controller?.level ??
    (typeof Game !== "undefined" ? Game.rooms?.[r]?.controller?.level : undefined) ??
    8;
  const storedOf = (r: string, bank?: WorldNode): number =>
    bank?.bufferedEnergy ??
    (typeof Game !== "undefined" ? Game.rooms?.[r]?.storage?.store?.[RESOURCE_ENERGY] : undefined) ??
    0;
  const ctrlOf = (r: string): StructureController | undefined =>
    r === roomName
      ? ctrlNode.controller
      : graph.controllerNodes.find(c => c.room === r)?.controller ??
        (typeof Game !== "undefined" ? Game.rooms?.[r]?.controller : undefined);
  const levelProgressOf = (r: string, lvl: number): { frac: number; rem: number } | null => {
    if (lvl < 1 || lvl >= 8) return null;
    const ctrl = ctrlOf(r);
    if (!ctrl || ctrl.progress === undefined) return null;
    const total = ctrl.progressTotal || (typeof CONTROLLER_LEVELS !== "undefined" ? CONTROLLER_LEVELS[lvl] ?? 0 : 0);
    if (total <= 0) return null;
    const prog = Math.max(0, Math.min(total, ctrl.progress));
    return { frac: prog / total, rem: Math.max(0, total - prog) };
  };
  const wantsEnergy = (r: string, stored: number): boolean => {
    const theirs = levelOf(r);
    return theirs < 8 && stored < Math.min(SEND_STOCK, upgradeCap(theirs) * CREEP_LIFE_TIME);
  };
  const hasClimbingNeighbor =
    (graph.banks ?? []).some(b => spawnNode.edges[b.id]?.dist !== undefined && wantsEnergy(b.room, b.bufferedEnergy)) ||
    (Boolean(graph.terminalNode?.terminal) &&
      (graph.terminalTargets ?? []).some(t => {
        const theirBank = (graph.banks ?? []).find(b => b.room === t.room);
        return wantsEnergy(t.room, storedOf(t.room, theirBank) + t.bufferedEnergy);
      }));
  const focusTerm = (graph.terminalTargets ?? []).find(t => t.room === graph.focus);
  const focusBank = (graph.banks ?? []).find(b => b.room === graph.focus);
  /** A room with labs boosts its own upgraders: that saves shipping the energy. */
  const ownLabs = (graph.labNode?.labs?.length ?? 0) >= 3;
  const pooling =
    !ownLabs &&
    focusTerm !== undefined &&
    Boolean(graph.terminalNode?.terminal) &&
    wantsEnergy(focusTerm.room, storedOf(focusTerm.room, focusBank) + focusTerm.bufferedEnergy);
  const yieldToClimbing =
    (pooling || ((rcl === 8 || graph.leavesIn !== undefined) && hasClimbingNeighbor)) && !downgrading;

  // Sort ALL world sources greedily by rate-adjusted efficiency to the hub —
  // zero "home" vs "remote" split and path-independent once reserving is affordable!
  const hubDist = (s: WorldNode): number =>
    opening
      ? edgeDist(graph, s.id, spawnNode.id)
      : Math.min(edgeDist(graph, s.id, spawnNode.id), edgeDist(graph, s.id, ctrlNode.id));
  const estSourceRate = (s: WorldNode): number => {
    const sc = s.controllerNodeId ? graph.nodes[s.controllerNodeId] : undefined;
    if (sc?.owned || budget >= 650) return Math.max(SOURCE_RATE, s.sourceCapEt ?? 0);
    return s.sourceCapEt ?? 5;
  };
  const orderedSources = [...mineableSources(graph)].sort((a, b) => {
    const ra = estSourceRate(a);
    const rb = estSourceRate(b);
    // Rough efficiency score: e/t divided by (base + distance penalty).
    const ea = ra / (10 + hubDist(a));
    const eb = rb / (10 + hubDist(b));
    return eb - ea;
  });
  const sourcesByCtrl = new Map<string, number>();
  for (const s of orderedSources) {
    if (s.controllerNodeId) {
      sourcesByCtrl.set(s.controllerNodeId, (sourcesByCtrl.get(s.controllerNodeId) ?? 0) + 1);
    }
  }

  const { terminalNode, labNode } = graph;
  const market = terminalNode ? graph.market : undefined;
  const storage = spawnNode.stores?.find(s => s.structureType === STRUCTURE_STORAGE);
  const oreStock = (ore: ResourceConstant): number =>
    (storage?.store[ore] ?? 0) + (terminalNode?.terminal?.store[ore] ?? 0);
  const uncommittedOreStock = (ore: ResourceConstant): number => {
    const stock = oreStock(ore);
    if (!market || isThin(ore, market) || creditWorth(market) === null) return stock;
    const atDesk = terminalNode?.terminal?.store[ore] ?? 0;
    if (atDesk <= 0) return stock;
    let offered = 0;
    for (const o of market.myOrders ?? []) {
      if (o.type === "sell" && o.active && o.resourceType === ore && o.roomName === roomName && o.remainingAmount > 0) {
        offered += o.remainingAmount;
      }
    }
    return Math.max(0, stock - Math.min(offered, atDesk));
  };
  const labCount = labNode?.labs?.length ?? 0;
  const priorReactGoal = prior?.ops.find((op): op is OpOf<"react"> => op.kind === "react" && !op.retiring)?.inputs.goal;
  const boostCtx: RoomBoostCtx | null = (() => {
    if (!labNode || !terminalNode || labCount < 1) return null;
    const crew = creeps.filter(c => c.memory.job === `react:${labNode.id}`);
    const world = labWorld(labNode, crew);
    const held: Goods = world ? totalStock(world) : {};
    if (!world && terminalNode.terminal) {
      for (const good of Object.keys(terminalNode.terminal.store) as ResourceConstant[]) {
        held[good] = (held[good] || 0) + (terminalNode.terminal.store[good] ?? 0);
      }
      for (const lab of labNode.labs ?? []) {
        if (lab.mineralType) held[lab.mineralType] = (held[lab.mineralType] || 0) + (lab.store[lab.mineralType] ?? 0);
      }
    }
    const owned: Goods = { ...held };
    for (const good of Object.keys(storage?.store ?? {}) as ResourceConstant[]) {
      owned[good] = (owned[good] || 0) + (storage?.store[good] ?? 0);
    }
    const labEnergy = (labNode.labs ?? []).reduce((s, l) => s + (l.store[RESOURCE_ENERGY] ?? 0), 0);
    const deskEnergy = terminalNode.terminal?.store[RESOURCE_ENERGY] ?? 0;
    const energy = labEnergy + deskEnergy + (storage?.store[RESOURCE_ENERGY] ?? 0);
    return {
      labNodeId: labNode.id,
      labCount,
      owned,
      energy,
      market,
      reserved: (r: string) => inWorkFor(priorReactGoal, owned, r),
      spawnTickWorth
    };
  })();

  const pickHaulFleetBoosted = (
    kind: "haul" | "roadHaul",
    flowEt: number,
    effDist: number,
    haulCapBudget: number,
    linkFed: boolean,
    sizeDist: number,
    balanced: boolean,
    fromSpawnSteps: number,
    tiles: number,
    swampTiles: number
  ) => {
    const roaded = kind === "roadHaul";
    const scoreOne = (b: BodyShape, cnt: number, ttl: number, profile?: BoostProfile) => {
      const minerals = boostProfileMinerals(profile);
      const boost = minerals.length > 0 ? { minerals } : undefined;
      return roaded
        ? scoreRoadHaul(b, effDist, ttl, flowEt, true, tiles, swampTiles, cnt, boost)
        : scoreHaul(b, effDist, ttl, flowEt, boost);
    };
    const plainFleet = haulerFleetFor(flowEt, effDist, haulCapBudget, roaded, linkFed, sizeDist, balanced);
    if (!plainFleet) return null;
    const plainSpawn = scoreSpawn(plainFleet.body, fromSpawnSteps);
    const plainEach = scoreOne(plainFleet.body, plainFleet.count, plainSpawn.arrivalTtl ?? 0);
    const plainRes = {
      body: plainFleet.body,
      count: plainFleet.count,
      hSpawn: plainSpawn,
      each: plainEach,
      boost: undefined as BoostInputLocal | undefined
    };
    if (!boostCtx || (effDist < HAUL_BOOST_MIN_DIST && swampTiles <= 0)) return plainRes;
    if (!plainEach.ok || plainEach.outputEt <= 0) return plainRes;
    const profiles: BoostProfile[] = [];
    for (const carry of CARRY_BOOSTS) profiles.push({ carry });
    for (const move of MOVE_BOOSTS) profiles.push({ move });
    for (const carry of CARRY_BOOSTS) {
      for (const move of MOVE_BOOSTS) profiles.push({ carry, move });
    }
    const plainOut = Math.min(flowEt, plainFleet.count * plainEach.outputEt);
    const plainBill = plainFleet.count * plainEach.consumes.energyEt;
    let best = plainRes;
    let bestGain = 0;
    for (const profile of profiles) {
      const fleet = haulerFleetFor(flowEt, effDist, haulCapBudget, roaded, linkFed, sizeDist, balanced, profile);
      if (!fleet) continue;
      const doses = boostDosesFor(fleet.body, profile);
      if (doses.length === 0 || !doses.every(d => hasBoostParts(boostCtx, d.mineral, d.parts))) continue;
      const hSpawn = scoreSpawn(fleet.body, fromSpawnSteps);
      const each = scoreOne(fleet.body, fleet.count, hSpawn.arrivalTtl ?? 0, profile);
      if (!each.ok || each.outputEt <= 0) continue;
      const candOut = Math.min(flowEt, fleet.count * each.outputEt);
      const candBill = fleet.count * each.consumes.energyEt;
      const priced = priceBoost(
        boostCtx,
        doses,
        plainBill,
        candBill,
        candOut - plainOut,
        hSpawn.arrivalTtl ?? 0,
        plainFleet.count * plainEach.consumes.spawnPartsEt,
        fleet.count * each.consumes.spawnPartsEt
      );
      if (!priced.worthwhile || priced.netGainEt <= bestGain + 1e-6) continue;
      bestGain = priced.netGainEt;
      best = {
        body: fleet.body,
        count: fleet.count,
        hSpawn,
        each,
        boost: { minerals: boostProfileMinerals(profile), labNodeId: boostCtx.labNodeId }
      };
    }
    return best;
  };

  interface ScoredLeg {
    kind: "haul" | "roadHaul" | "link" | "hand";
    fromId: string;
    toId: string;
    outputEt: number;
    eachOutputEt: number;
    bodyCostEt: number;
    spawnPartsEt: number;
    cpuPerTick: number;
    netEt: number;
    count: number;
    body: BodyShape;
    arrivalTtl?: number;
    deliveryTicks?: number;
    linkRange?: number;
    flow: number;
    dist: number;
    walk: number;
    tiles: number;
    swampTiles: number;
    relay?: WorldNode;
    relayFlowEt?: number;
    boost?: BoostInputLocal;
  }

  interface SourceChain {
    mineBody: BodyShape;
    minersWanted: number;
    minedRate: number;
    mSpawn: ReturnType<typeof scoreSpawn>;
    mScore: ReturnType<typeof scoreMine>;
    leg: ScoredLeg;
    totalSpawn: number;
    totalBodyCost: number;
    netEt: number;
    mineBoost?: BoostInputLocal;
  }

  const scoreEnergyLegs = (
    fromNode: WorldNode,
    toNode: WorldNode,
    flowEt: number,
    maxSpawnLeft: number,
    allowLink: boolean,
    fromSpawnSteps: number
  ): ScoredLeg[] => {
    if (flowEt <= 0.1) return [];
    const edge = fromNode.edges[toNode.id];
    if (!edge) return [];
    const srcCont =
      fromNode.kind === "source" && fromNode.room === roomName
        ? fromNode.stores?.find(st => st.structureType === STRUCTURE_CONTAINER)
        : undefined;
    const dstStore =
      srcCont && toNode.kind === "spawn"
        ? toNode.stores?.find(st => st.structureType === STRUCTURE_STORAGE) ??
          toNode.stores?.find(st => st.structureType === STRUCTURE_CONTAINER)
        : undefined;
    const storeExcess =
      srcCont && dstStore
        ? Math.max(0, Math.max(1, cheb(srcCont.pos, dstStore.pos) - 1) - Math.max(1, cheb(fromNode, toNode) - 1))
        : 0;
    const dist = Math.max(1, edge.dist + storeExcess);
    // Account for real round-trip turnaround ticks (1 withdraw + 1 deposit = +1 each way).
    const effDist = dist + 1;
    const bufferedSource =
      fromNode.kind === "source" &&
      fromNode.room === roomName &&
      (Boolean(srcCont) || (Boolean(edge.roaded) && fromNode.bufferedEnergy >= 200));
    const sizeDist = bufferedSource ? effDist + 1 : effDist;
    const cands: ScoredLeg[] = [];
    const pushHaulCand = (kind: "haul" | "roadHaul", tiles: number, swampTiles = 0): void => {
      const fleet = pickHaulFleetBoosted(
        kind,
        flowEt,
        effDist,
        kind === "haul" ? haulBudget : budget,
        false,
        sizeDist,
        fromNode.kind === "source" || (fromNode.kind === "spawn" && toNode.id === ctrlNode.id && spawnCanFeedCtrlLink),
        fromSpawnSteps,
        tiles,
        swampTiles
      );
      if (!fleet) return;
      const { body: hBody, count, hSpawn, each, boost } = fleet;
      if (!each.ok || each.outputEt <= 0) return;
      const outputEt = Math.min(flowEt, count * each.outputEt);
      const bodyCostEt = count * each.consumes.energyEt;
      const spawnPartsEt = count * each.consumes.spawnPartsEt;
      const netEt = outputEt - bodyCostEt;
      if (netEt > 0 && spawnPartsEt <= maxSpawnLeft) {
        cands.push({
          kind,
          flow: flowEt,
          dist: effDist,
          walk: fromSpawnSteps,
          tiles,
          swampTiles,
          fromId: fromNode.id,
          toId: toNode.id,
          outputEt,
          eachOutputEt: each.outputEt,
          bodyCostEt,
          spawnPartsEt,
          cpuPerTick: count * each.consumes.cpuPerTick,
          netEt,
          count,
          body: hBody,
          arrivalTtl: hSpawn.arrivalTtl,
          deliveryTicks: hSpawn.deliveryTicks,
          ...(boost ? { boost } : {})
        });
      }
    };

    // Candidate 1: haul(from -> to) using real terrain-BFS distance
    pushHaulCand("haul", 0);
    // Candidate 2: roadHaul(from -> to) — own score & requirement (paved corridor + 2C:1M)!
    if (edge.roaded) pushHaulCand("roadHaul", edge.steps, edge.swampTiles ?? 0);

    // Candidate 3: link(from -> to) if standing links exist on both nodes
    if (allowLink && fromNode.link && toNode.link && budget >= 600) {
      const linkRange = linkRangeOf(fromNode.link, toNode.link);
      const lScore = scoreLink(flowEt, linkRange);
      if (lScore.ok && lScore.outputEt > 0) {
        cands.push({
          kind: "link",
          flow: flowEt,
          dist: 0,
          walk: 0,
          tiles: 0,
          swampTiles: 0,
          fromId: fromNode.id,
          toId: toNode.id,
          outputEt: lScore.outputEt,
          eachOutputEt: lScore.outputEt,
          bodyCostEt: 0, // 3% link loss is already baked into outputEt!
          spawnPartsEt: 0,
          cpuPerTick: lScore.consumes.cpuPerTick,
          netEt: lScore.outputEt,
          count: 1,
          body: { work: 0, carry: 0, move: 0 },
          linkRange
        });
      }
    }

    return cands;
  };

  const scoreEnergyLeg = (
    fromNode: WorldNode,
    toNode: WorldNode,
    flowEt: number,
    maxSpawnLeft: number,
    allowLink: boolean,
    fromSpawnSteps: number
  ): ScoredLeg | null => {
    let best: ScoredLeg | null = null;
    for (const cand of scoreEnergyLegs(fromNode, toNode, flowEt, maxSpawnLeft, allowLink, fromSpawnSteps)) {
      if (!best) {
        best = cand;
      } else if (cand.kind === "link") {
        if (
          cand.netEt > best.netEt + 0.01 ||
          (Math.abs(cand.netEt - best.netEt) <= 0.01 && cand.cpuPerTick < best.cpuPerTick)
        ) {
          best = cand;
        }
      } else if (
        cand.netEt > best.netEt + 0.05 ||
        (Math.abs(cand.netEt - best.netEt) <= 0.1 && cand.spawnPartsEt < best.spawnPartsEt - 0.0005)
      ) {
        best = cand;
      }
    }
    return best;
  };

  /** A source beside the spawn needs no hauler: its miners stand on the shared tiles and feed the spawn themselves.
   * Miners without MOVE are born onto those tiles; once they are taken the next one walks and hands to a mate. */
  const handFeeding = (src: typeof spawnNode, destNode: typeof spawnNode) => {
    const posts = src.posts ?? [];
    if (
      destNode.id !== spawnNode.id ||
      posts.length === 0 ||
      src.link ||
      spawnNode.stores?.some(s => s.structureType === STRUCTURE_STORAGE)
    ) {
      return null;
    }
    const postBody = postMinerBody(budget);
    const settled = graph.rooms[graph.roomName].creeps.filter(
      c =>
        c.memory.job === `mine:${src.id}` &&
        (c.getActiveBodyparts(MOVE) === 0 || posts.some(p => c.pos.x === p.x && c.pos.y === p.y)) &&
        (c.spawning || (c.ticksToLive ?? 0) > c.body.length * SPAWN_TICKS_PER_PART + 2)
    ).length;
    const still = Boolean(postBody && postBody.work * HARVEST_POWER >= SOURCE_RATE) || settled < posts.length;
    const mineBody = still ? postBody : carryingMinerBody(budget);
    if (!mineBody) return null;
    const mSpawn = scoreSpawn(mineBody, still ? 0 : walkTo(graph, src.id));
    const mScore = scoreMine(mineBody, mSpawn.arrivalTtl ?? 0, SOURCE_RATE);
    if (!mScore.ok) return null;
    const minersWanted = Math.min(src.spots, Math.ceil(SOURCE_RATE / mScore.outputEt));
    const minedRate = Math.min(SOURCE_RATE, minersWanted * mScore.outputEt);
    const totalBodyCost = minersWanted * mScore.consumes.energyEt;
    const leg: ScoredLeg = {
      kind: "hand",
      fromId: src.id,
      toId: destNode.id,
      outputEt: minedRate,
      eachOutputEt: mScore.outputEt,
      bodyCostEt: 0,
      spawnPartsEt: 0,
      cpuPerTick: 0,
      netEt: minedRate,
      count: 0,
      body: { work: 0, carry: 0, move: 0 },
      flow: minedRate,
      dist: 0,
      walk: 0,
      tiles: 0,
      swampTiles: 0
    };
    const totalSpawn = minersWanted * mScore.consumes.spawnPartsEt;
    return {
      mineBody,
      minersWanted,
      minedRate,
      mSpawn,
      mScore,
      leg,
      totalSpawn,
      totalBodyCost,
      netEt: minedRate - totalBodyCost
    };
  };

  const straightWalk = plainWalk(walkTo(graph, ctrlNode.id), spawnNode.edges[ctrlNode.id]?.roadCoverage);
  const boostsUpgraders =
    graph.labNode &&
    (UPGRADE_BOOSTS.some(r => (graph.terminalNode?.terminal?.store[r] ?? 0) >= BOOST_MINERAL_PER_PART) ||
      (prior?.ops ?? []).some(o => o.kind === "upgrade" && o.inputs.boost));
  /** Upgraders that get a boost walk round by the labs. */
  const ctrlWalk =
    boostsUpgraders && graph.labNode && Number.isFinite(walkTo(graph, graph.labNode.id))
      ? Math.max(straightWalk, walkTo(graph, graph.labNode.id) + cheb(graph.labNode, ctrlNode))
      : straightWalk;
  const plainUpBody = upgraderBody(budget, 15, ctrlWalk);
  const upgradeSizingMineral: ResourceConstant | undefined =
    boostCtx && plainUpBody
      ? UPGRADE_BOOSTS.find(r => {
          const sized = upgraderBody(budget, 15, ctrlWalk, { upgrade: r as "GH" | "GH2O" | "XGH2O" });
          return Boolean(sized && hasBoostParts(boostCtx, r, sized.work));
        })
      : undefined;
  const upgradeSizingProfile: BoostProfile | undefined = upgradeSizingMineral
    ? { upgrade: upgradeSizingMineral as "GH" | "GH2O" | "XGH2O" }
    : undefined;
  const estUpBody = upgradeSizingProfile ? upgraderBody(budget, 15, ctrlWalk, upgradeSizingProfile) : plainUpBody;
  const ctrlLinkSpots = (): number => {
    if (!ctrlNode.link) return 0;
    let terrain: RoomTerrain | undefined;
    try {
      terrain = typeof Game !== "undefined" ? Game.map?.getRoomTerrain(ctrlNode.room) : undefined;
    } catch {
      return 8;
    }
    if (!terrain) return 8;
    let spots = 0;
    const lp = ctrlNode.link.pos;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        const x = lp.x + dx;
        const y = lp.y + dy;
        if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
        if (cheb({ x, y }, ctrlNode) > UPGRADE_RANGE) continue;
        if (terrain.get(x, y) === 1) continue;
        if (graph.obstaclePositions.has(x * 50 + y)) continue;
        spots++;
      }
    }
    return Math.max(1, spots);
  };
  const upWorkEt = (estUpBody?.work ?? 0) * UPGRADE_POWER;
  const ctrlLinkSpotsN = ctrlLinkSpots();
  const ctrlLinkMaxDrainEt = ctrlNode.link
    ? Math.min(rclUpgradeCap / 0.97, Math.max(SOURCE_RATE, ctrlLinkSpotsN * upWorkEt))
    : 0;
  const ctrlLinkSharedCapEt = ctrlNode.link
    ? Math.min(ctrlLinkMaxDrainEt, Math.max(SOURCE_RATE, Math.min(ctrlLinkSpotsN, 4) * upWorkEt))
    : 0;
  const ctrlLinkInflowEt = (): number =>
    ops.reduce((s, o) => (o.kind === "link" && o.inputs.toNodeId === ctrlNode.id ? s + o.inputs.supply.rate : s), 0);
  const relayFlow = new Map<string, { relay: WorldNode; dest: WorldNode; flowEt: number }>();
  const ctrlLinkRelayCapEt = spawnCanFeedCtrlLink
    ? Math.max(0, ctrlLinkSharedCapEt - SOURCE_RATE)
    : ctrlLinkSharedCapEt;
  let ctrlLinkRelayUsedEt = 0;

  const scoreRelayLeg = (
    src: WorldNode,
    destNode: WorldNode,
    flowEt: number,
    maxSpawnLeft: number,
    fromSpawnSteps: number,
    directLeg: ScoredLeg | null
  ): ScoredLeg | null => {
    if (graph.relayNodes.length === 0 || budget < 600) return null;
    if (src.room === roomName || destNode.room !== roomName) return null;
    if (
      !destNode.link ||
      (destNode.id !== ctrlNode.id && (destNode.id !== spawnNode.id || (ctrlNode.link && rcl < 8)))
    ) {
      return null;
    }
    const directDist = directLeg ? directLeg.dist : Math.max(1, edgeDist(graph, src.id, destNode.id)) + 1;
    if (!Number.isFinite(directDist)) return null;
    const ctrlLinkUsedEt = ctrlLinkInflowEt() + ctrlLinkRelayUsedEt;
    let best: ScoredLeg | null = null;
    let bestOverflow = false;
    let bestLoad = Infinity;
    for (const rn of graph.relayNodes) {
      if (!rn.link) continue;
      const prev = relayFlow.get(rn.id);
      if (prev && prev.dest.id !== destNode.id) continue;
      const edge = src.edges[rn.id];
      if (!edge || !Number.isFinite(edge.dist)) continue;
      const dist = Math.max(1, edge.dist) + 1;
      if (directDist - dist < 6) continue;
      const linkRange = linkRangeOf(rn.link, destNode.link);
      const linkCapEt = LINK_CAPACITY / linkRange;
      const softRelayEt = Math.min(0.8 * linkCapEt, destNode.id === ctrlNode.id ? rclUpgradeCap : Infinity);
      const maxRelayEt = Math.min(
        (rcl >= 8 ? 0.9 : 0.8) * linkCapEt,
        destNode.id === ctrlNode.id ? rclUpgradeCap : Infinity
      );
      const sizeDist = Math.min(directDist, dist + 3);
      const tryKind = (kind: "haul" | "roadHaul", tiles: number, swampTiles = 0): void => {
        const fleet = pickHaulFleetBoosted(
          kind,
          flowEt,
          dist,
          budget,
          rcl >= 8,
          sizeDist,
          true,
          fromSpawnSteps,
          tiles,
          swampTiles
        );
        if (!fleet) return;
        const { body: hBody, count, hSpawn, each: scored, boost } = fleet;
        if (!scored.ok || scored.outputEt <= 0) return;
        const legFlowEt = Math.min(flowEt, count * scored.outputEt);
        if (
          legFlowEt <= 0 ||
          (prev?.flowEt ?? 0) + legFlowEt > maxRelayEt + 1e-9 ||
          (destNode.id === ctrlNode.id && ctrlLinkUsedEt + legFlowEt > ctrlLinkRelayCapEt + 1e-9)
        ) {
          return;
        }
        const overflow = (prev?.flowEt ?? 0) + legFlowEt > softRelayEt + 1e-9;
        const load = ((prev?.flowEt ?? 0) + legFlowEt) / linkCapEt;
        const lScore = scoreLink(legFlowEt, linkRange);
        if (!lScore.ok || lScore.outputEt <= 0) return;
        const bodyCostEt = count * scored.consumes.energyEt;
        const spawnPartsEt = count * scored.consumes.spawnPartsEt;
        if (spawnPartsEt > maxSpawnLeft) return;
        if (directLeg && spawnPartsEt >= directLeg.spawnPartsEt - 1e-6) return;
        const netEt = lScore.outputEt - bodyCostEt;
        if (netEt <= 0) return;
        const cand: ScoredLeg = {
          kind,
          flow: flowEt,
          dist,
          walk: fromSpawnSteps,
          tiles,
          swampTiles,
          fromId: src.id,
          toId: rn.id,
          outputEt: lScore.outputEt,
          eachOutputEt: scored.outputEt,
          bodyCostEt,
          spawnPartsEt,
          cpuPerTick: count * scored.consumes.cpuPerTick + lScore.consumes.cpuPerTick,
          netEt,
          count,
          body: hBody,
          arrivalTtl: hSpawn.arrivalTtl,
          deliveryTicks: hSpawn.deliveryTicks,
          linkRange,
          relay: rn,
          relayFlowEt: legFlowEt,
          ...(boost ? { boost } : {})
        };
        const spawnDiff = best ? cand.spawnPartsEt - best.spawnPartsEt : 0;
        const loadDiff = load - bestLoad;
        const better =
          !best ||
          (!overflow && bestOverflow) ||
          (overflow === bestOverflow &&
            (Math.abs(spawnDiff) <= 0.005 && Math.abs(loadDiff) > 0.15
              ? loadDiff < 0
              : Math.abs(spawnDiff) > 0.0005
              ? spawnDiff < 0
              : Math.abs(loadDiff) > 0.05
              ? loadDiff < 0
              : cand.netEt > best.netEt + 0.01));
        if (better) {
          best = cand;
          bestOverflow = overflow;
          bestLoad = load;
        }
      };
      tryKind("haul", 0);
      if (edge.roaded) tryKind("roadHaul", edge.steps, edge.swampTiles ?? 0);
    }
    return best;
  };

  // Helper to evaluate a complete source chain targeting `destNode` (spawn or ctrl).
  /** What the keepers killed at a source leave there. */
  const lootAt = (src: WorldNode): number => (graph.dens?.[src.room] ? KEEPER_LOOT / SOURCE_REGEN_TICKS : 0);

  const evalSourceChain = (
    src: WorldNode,
    destNode: WorldNode,
    walkSteps: number,
    maxSpawnLeft: number,
    allowLink: boolean,
    sourceRate: number,
    spawnNeedLeftEt = 0,
    ctrlBridgeCapEt = Infinity
  ): SourceChain | null => {
    const loot = lootAt(src);
    // A miner without CARRY on the spot cannot fill the link: keep hauling until it goes.
    const spotHeld = creeps.some(
      c => !c.spawning && c.memory.job === `mine:${src.id}` && c.getActiveBodyparts(CARRY) === 0
    );
    const linkPossible = allowLink && Boolean(src.link && destNode.link && budget >= 600) && !spotHeld;
    const tryModes = linkPossible ? [true, false] : [false];
    const atPost = handFeeding(src, destNode);
    if (atPost) return atPost;
    let best: SourceChain | null = null;

    const srcEdge = spawnNode.edges[src.id];
    const minerMove = roadedMinerWalk(walkSteps, srcEdge);
    const scoreMinerSpawn = (body: BodyShape) => {
      const base = scoreSpawn(body, walkSteps);
      if (!minerMove.roaded) return base;
      const travelTicks = edgeWalkTicks(body, walkSteps, srcEdge);
      const parts = opsPartCount(body);
      const buildTicks = parts * SPAWN_TICKS_PER_PART;
      const arrivalTtl = Math.max(0, CREEP_LIFE - travelTicks);
      return {
        ...base,
        ok: arrivalTtl > 0,
        outputEt: arrivalTtl > 0 ? 1 / arrivalTtl : 0,
        arrivalTtl,
        deliveryTicks: buildTicks + travelTicks,
        consumes: {
          ...base.consumes,
          spawnPartsEt: arrivalTtl > 0 ? parts / arrivalTtl : Infinity
        },
        value: arrivalTtl / CREEP_LIFE
      };
    };

    for (const withLinkMiner of tryModes) {
      const hasContainer = src.stores?.some(st => st.structureType === STRUCTURE_CONTAINER);
      const sizeMiner = (profile?: BoostProfile): BodyShape | null =>
        sourceRate > SOURCE_RATE
          ? richMinerBody(budget, CPU_PRICE * INTENT_CPU, graph.dens?.[src.room] ? "keepers" : "calm", profile)
          : !hasContainer && !withLinkMiner && !src.link && rcl >= 8 && spawnCount >= 3 && budget >= 10000
          ? carryingMinerBody(budget, sourceRate, 5, minerMove.walk, profile, minerMove.roaded)
          : withLinkMiner ||
            (src.link && budget >= 600) ||
            (!hasContainer && (!opening || mined) && budget >= 300 && budget < 550) ||
            (!hasContainer && rcl >= 7 && budget >= 5000)
          ? carryingMinerBody(budget, sourceRate, 1, minerMove.walk, profile, minerMove.roaded)
          : minerBody(budget, sourceRate, minerMove.walk, profile, minerMove.roaded);
      const plainBody = sizeMiner();
      if (!plainBody) continue;
      let mBody = plainBody;
      let mSpawn = scoreMinerSpawn(mBody);
      let mScore = scoreMine(mBody, mSpawn.arrivalTtl ?? 0, sourceRate);
      if (!mScore.ok || mScore.outputEt <= 0) continue;
      let minersWanted = withLinkMiner ? 1 : Math.min(src.spots, Math.ceil(sourceRate / mScore.outputEt));
      let minedRate = Math.min(sourceRate, minersWanted * mScore.outputEt);
      let mineBoost: BoostInputLocal | undefined;
      if (boostCtx) {
        const plainBill = minersWanted * mScore.consumes.energyEt;
        let bestGain = 0;
        for (const harvest of HARVEST_BOOSTS) {
          const profile: BoostProfile = { harvest };
          const candBody = sizeMiner(profile);
          if (!candBody || !hasBoostParts(boostCtx, harvest, candBody.work)) continue;
          const candSpawn = scoreMinerSpawn(candBody);
          const candScore = scoreMine(candBody, candSpawn.arrivalTtl ?? 0, sourceRate, { mineral: harvest });
          if (!candScore.ok || candScore.outputEt <= 0) continue;
          const candWanted = withLinkMiner ? 1 : Math.min(src.spots, Math.ceil(sourceRate / candScore.outputEt));
          const candRate = Math.min(sourceRate, candWanted * candScore.outputEt);
          if (candBody.work >= plainBody.work && candWanted >= minersWanted && candRate <= minedRate + 0.1) continue;
          const candBill = candWanted * candScore.consumes.energyEt;
          const priced = priceBoost(
            boostCtx,
            [{ mineral: harvest, parts: candBody.work }],
            plainBill,
            candBill,
            candRate - minedRate,
            candSpawn.arrivalTtl ?? 0,
            minersWanted * mScore.consumes.spawnPartsEt,
            candWanted * candScore.consumes.spawnPartsEt
          );
          if (!priced.worthwhile || priced.netGainEt <= bestGain + 1e-6) continue;
          bestGain = priced.netGainEt;
          mBody = candBody;
          mSpawn = candSpawn;
          mScore = candScore;
          minersWanted = candWanted;
          minedRate = candRate;
          mineBoost = { minerals: [harvest], labNodeId: boostCtx.labNodeId };
        }
      }
      const mSpawnTotal = minersWanted * mScore.consumes.spawnPartsEt;
      if (mSpawnTotal >= maxSpawnLeft) continue;

      const directLeg = scoreEnergyLeg(
        src,
        destNode,
        minedRate + loot,
        maxSpawnLeft - mSpawnTotal,
        withLinkMiner,
        walkSteps
      );
      const relayLeg = !withLinkMiner
        ? scoreRelayLeg(src, destNode, minedRate + loot, maxSpawnLeft - mSpawnTotal, walkSteps, directLeg)
        : null;
      const leg = relayLeg ?? directLeg;
      if (!leg) continue;
      // Only keep the 5W1C miner mode when the leg actually chose the link.
      if (withLinkMiner && leg.kind !== "link") continue;

      const totalSpawn = mSpawnTotal + leg.spawnPartsEt;
      const totalBodyCost = minersWanted * mScore.consumes.energyEt + leg.bodyCostEt;
      // Score downstream hop & receiver tender using the REAL op scorers (zero shadow formulas!).
      let downstreamCost = 0;
      if (destNode.id === spawnNode.id) {
        if (
          leg.kind === "link" &&
          !spawnCanFeedCtrlLink &&
          !ops.some(o => o.kind === "link" && o.inputs.toNodeId === spawnNode.id)
        ) {
          const tBody = spawnNode.post
            ? tellerBody(leg.outputEt, tellerBudget)
            : haulerBodyFor(sourceRate, 2, Math.min(budget, 400), false, false);
          if (tBody) {
            const tSpawn = scoreSpawn(tBody, spawnNode.post ? 0 : 1);
            downstreamCost += scoreHaul(tBody, 2, tSpawn.arrivalTtl ?? 0, leg.outputEt).consumes.energyEt;
          }
        }
        const hopDist = Math.max(1, edgeDist(graph, spawnNode.id, ctrlNode.id));
        const bridgeFlowEt = Math.min(Math.max(0, leg.outputEt - spawnNeedLeftEt), ctrlBridgeCapEt);
        if (hopDist >= 4 && bridgeFlowEt > 0.1) {
          const bridgeLeg = scoreEnergyLeg(spawnNode, ctrlNode, bridgeFlowEt, Infinity, spawnCanFeedCtrlLink, 0);
          if (bridgeLeg) {
            downstreamCost +=
              bridgeLeg.bodyCostEt + (bridgeLeg.kind === "link" ? Math.max(0, bridgeFlowEt - bridgeLeg.outputEt) : 0);
          }
        }
      }
      const netEt = leg.outputEt - totalBodyCost - downstreamCost;

      const better =
        !best ||
        (Math.abs(netEt - best.netEt) <= 0.1 && totalSpawn < best.totalSpawn - 0.0005) ||
        netEt >
          best.netEt +
            (leg.kind === "link"
              ? 0.01
              : best.leg.kind === "link" && totalSpawn > best.totalSpawn + 0.0005
              ? 0.1
              : 0.05);
      if (better) {
        best = {
          mineBody: mBody,
          minersWanted,
          minedRate,
          mSpawn,
          mScore,
          leg,
          totalSpawn,
          totalBodyCost,
          netEt,
          ...(mineBoost ? { mineBoost } : {})
        };
      }
    }
    return best;
  };
  const estUpSpawn = estUpBody ? scoreSpawn(estUpBody, ctrlWalk) : null;
  const estUpScore = estUpBody && estUpSpawn ? scoreUpgrade(estUpBody, 0, estUpSpawn.arrivalTtl ?? 0, 100) : null;
  const upSpawnPerEt =
    estUpScore && estUpScore.ok && estUpScore.cpEt > 0 ? estUpScore.consumes.spawnPartsEt / estUpScore.cpEt : 0;
  const estBridge =
    edgeDist(graph, spawnNode.id, ctrlNode.id) >= 4
      ? scoreEnergyLeg(spawnNode, ctrlNode, SOURCE_RATE, Infinity, spawnCanFeedCtrlLink, 0)
      : null;
  const bridgeSpawnPerEt = estBridge && estBridge.outputEt > 0 ? estBridge.spawnPartsEt / estBridge.outputEt : 0;
  const extCap = rcl >= 8 ? 200 : rcl >= 7 ? 100 : 50;
  const fCount = fBody ? fillerCount(fBody, energyCapacityAvailable, spawnCount, extCap, FILLER_TRIP) : 0;
  const fSpawn = fBody ? scoreSpawn(fBody, 1) : null;
  const estFillSpawn =
    fBody && fSpawn && (graph.built.extension ?? 0) >= FILLER_MIN_EXTENSIONS
      ? scoreHaul(fBody, FILLER_TRIP, fSpawn.arrivalTtl ?? 0, 1).consumes.spawnPartsEt * fCount
      : 0;
  const bankedForUp = Math.min(bankedEt, rclUpgradeCap);
  let upSpawnReserve = Math.min(bankedForUp * upSpawnPerEt, spawnCapPartsEt / 2);
  const reservedUpSpawn = (): number => upSpawnReserve + estFillSpawn;

  // Decide once per unowned controller node whether reserving doubles its sources profitably.
  const reserveDecision = new Map<
    string,
    { body: OpsBodyShape; score: ReturnType<typeof scoreReserve>; walkSteps: number; ctrl: WorldNode }
  >();
  const reserveEmitted = new Set<string>();
  /** Controllers worth reserving once a wall in front of them is down. */
  const shutControllers = new Map<string, { walk: number; gainEt: number }>();
  const hunts = planHunts(graph, spawnNode, boostCtx, market, oreStock, uncommittedOreStock);
  const hunted = new Set<string>();
  const resBody: OpsBodyShape | null =
    budget >= 10000
      ? { work: 0, carry: 0, move: 6, claim: 6 }
      : budget >= 1300
      ? { work: 0, carry: 0, move: 2, claim: 2 }
      : budget >= 650
      ? { work: 0, carry: 0, move: 1, claim: 1 }
      : null;
  const claimMinePlan: (ClaimTarget & { walk: number })[] = [];
  const claimMineIds = new Set<string>();
  for (const target of graph.claimMine ?? []) {
    if (target.controllerNodeId === graph.colony?.controllerNodeId || claimMineIds.has(target.controllerNodeId)) {
      continue;
    }
    const targetCtrl = graph.nodes[target.controllerNodeId];
    const owned = Boolean(targetCtrl?.controller?.my ?? targetCtrl?.owned);
    const walk = walkTo(graph, target.controllerNodeId);
    if (owned) {
      const ttd = targetCtrl?.controller?.ticksToDowngrade;
      if (ttd === undefined || !needsClaimRefresh(ttd, walk)) continue;
    }
    claimMineIds.add(target.controllerNodeId);
    claimMinePlan.push({ ...target, walk });
  }
  if (resBody) {
    for (const cNode of graph.controllerNodes) {
      if (cNode.owned || cNode.controller?.my || claimMineIds.has(cNode.id)) continue;
      const nSrc = sourcesByCtrl.get(cNode.id) ?? 0;
      if (nSrc <= 0 || (cNode.sealed && !cNode.wall)) continue;
      const wSteps = walkTo(graph, cNode.id);
      const rScore = scoreReserve(resBody, wSteps, nSrc);
      if (rScore.ok && cNode.wall) {
        shutControllers.set(cNode.id, { walk: wSteps, gainEt: rScore.value ?? 0 });
      } else if (rScore.ok) {
        reserveDecision.set(cNode.id, { body: resBody, score: rScore, walkSteps: wSteps, ctrl: cNode });
      }
    }
  }

  const storageFree = storage?.store?.getFreeCapacity?.(RESOURCE_ENERGY) ?? 0;
  const activePriorSpawnBillEt =
    hasLiveInflow || bankRestarts
      ? (prior?.ops ?? []).reduce((sum, op) => (op.kind === "spawn" ? sum + op.score.energyEt : sum), 0)
      : 0;
  const dueShortfallEt =
    Math.max(0, dueBill(graph) - energyAvailable - (spawnNode.bufferedEnergy ?? 0)) / REPLACE_HORIZON;
  const relaysToCtrl = new Set(
    (prior?.ops ?? [])
      .filter((o): o is OpOf<"link"> => o.kind === "link" && o.inputs.toNodeId === ctrlNode.id)
      .map(o => o.inputs.supply.at)
  );
  const priorSite = prior?.ops.find(
    (o): o is OpOf<"build"> =>
      o.kind === "build" && (o.inputs.site.room === roomName || o.inputs.site.structureType !== STRUCTURE_SPAWN)
  )?.inputs.site;
  const priorSiteBuilt = Boolean(
    priorSite &&
      (priorSite.room === roomName
        ? priorSite.structureType === STRUCTURE_ROAD
          ? graph.roadPositions.has(priorSite.x * 50 + priorSite.y)
          : priorSite.structureType === STRUCTURE_CONTAINER
          ? graph.containerPositions.has(priorSite.x * 50 + priorSite.y)
          : graph.occupiedPositions.has(priorSite.x * 50 + priorSite.y)
        : typeof Game !== "undefined" &&
          Game.rooms?.[priorSite.room]
            ?.lookForAt(LOOK_STRUCTURES, priorSite.x, priorSite.y)
            .some(st => st.structureType === priorSite.structureType))
  );
  const justFinishedExt =
    Boolean(priorSite && priorSite.room === roomName && graph.obstaclePositions.has(priorSite.x * 50 + priorSite.y)) &&
    (graph.built.extension ?? 0) < (CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION]?.[rcl] ?? 0);
  const hasPendingExt =
    !storage && rcl >= 2 && (graph.built.extension ?? 0) < (CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION]?.[rcl] ?? 0);
  const buildingSites =
    graph.openSites.length > 0 ||
    justFinishedExt ||
    hasPendingExt ||
    (priorSiteBuilt && !storage && priorSite?.structureType !== STRUCTURE_ROAD);
  const r6HeavySite =
    justFinishedExt ||
    (priorSiteBuilt && !storage && priorSite?.structureType !== STRUCTURE_ROAD) ||
    graph.openSites.some(
      s =>
        s.structureType !== STRUCTURE_ROAD &&
        s.structureType !== STRUCTURE_CONTAINER &&
        !(Boolean(storage) && s.structureType === STRUCTURE_TOWER)
    );
  let totalMinedEt = 0;
  let spawnDeliveredEt = 0;
  let directCtrlEt = 0;
  let totalBodyEnergyEt = 0;
  let usedUpDemandEt = bankedForUp;
  // Reservers that bank time work 1/claims ticks in steady state regardless of how many are wanted
  // this tick; normalize them to steady duty cycle so reserve renewals don't whip steady directCtrlTarget.
  const priorReserveDeltaEt = (prior?.ops ?? []).reduce((delta, op) => {
    if (op.kind !== "spawn" || !op.inputs.forId?.startsWith("reserve:")) return delta;
    const claim = op.inputs.body.claim ?? 0;
    if (claim <= 0) return delta;
    const steadyEt =
      op.score.energyEt > 0
        ? op.score.energyEt / claim
        : opsBodyCost(op.inputs.body) / Math.max(1, CLAIM_LIFE - op.inputs.walk) / claim;
    return delta + (steadyEt - op.score.energyEt);
  }, 0);
  const steadyPriorSpawnBillEt = Math.max(0, activePriorSpawnBillEt + priorReserveDeltaEt);

  // --- The room being settled: a claimer, then builders fed by the source beside its spawn. ---
  const { colony } = graph;
  if (graph.shed) {
    ops.push(makeOp("unclaim", graph.roomName, graph.shed, { priority: 250, replaceLead: 0 }));
    chains.push(`shed: unclaim ${graph.shed.room}`);
  }
  /** Whether the controller is walled in. Hires the breaker, if one pays. */
  const breaksFirst = (ctrl: WorldNode | undefined, walk: number, gainEt: number, priority: number): boolean => {
    if (!ctrl?.sealed) return false;
    shutControllers.delete(ctrl.id);
    const breach =
      ctrl.wall &&
      planBreach(graph, spawnNode, ctrl, ctrl.wall, { atLeast: CONTROLLER_BREAKER, walk, gainEt, priority });
    if (breach) {
      ops.push(...breach.ops);
      spawnUsed += breach.ops[0].score.spawnPartsEt;
      totalBodyEnergyEt += breach.ops[0].score.energyEt;
      chains.push(breach.note);
    }
    return true;
  };
  const claimWaits = (id: string, walk: number, priority: number): boolean => {
    const sources = graph.sourceNodes.filter(s => s.controllerNodeId === id).length;
    return breaksFirst(graph.nodes[id], walk, claimGainEt(sources), priority);
  };
  const founding = colony?.owned ? colonySite(graph) : null;
  const colonyWalk = colony ? walkTo(graph, colony.controllerNodeId) : 0;
  if (colony && !colony.owned && !claimWaits(colony.controllerNodeId, colonyWalk, 385)) {
    ops.push(
      ...makeCrewedOp(
        "claim",
        graph.roomName,
        {
          spawnNodeId: spawnNode.id,
          controllerNodeId: colony.controllerNodeId,
          body: { work: 0, carry: 0, move: 1, claim: 1 },
          count: 1,
          walk: colonyWalk
        },
        { priority: 385, replaceLead: 0 }
      )
    );
    chains.push(`claim(${colony.room})`);
  }
  for (const target of claimMinePlan) {
    if (claimWaits(target.controllerNodeId, target.walk, 381)) continue;
    const job = `claim:${target.controllerNodeId}`;
    const { body, count, replaceLead } = claimShift(
      graph,
      { ...target, job, gainEt: claimGainEt(target.sources) },
      budget
    );
    ops.push(
      ...makeCrewedOp(
        "claim",
        graph.roomName,
        {
          spawnNodeId: spawnNode.id,
          controllerNodeId: target.controllerNodeId,
          body,
          count,
          walk: target.walk
        },
        { priority: 381, replaceLead }
      )
    );
    chains.push(`claimMine(${target.room})`);
  }
  const reachOfSite = (s: WorldNode): number =>
    founding ? Math.max(1, Math.max(Math.abs(founding.x - s.x), Math.abs(founding.y - s.y))) : Infinity;
  const feeders = founding
    ? graph.sourceNodes
        .filter(s => s.room === founding.room && !s.sealed)
        .sort((a, b) => reachOfSite(a) - reachOfSite(b))
        .slice(0, SETTLE_SOURCES)
    : [];
  for (const src of feeders) {
    const walk = walkTo(graph, src.id);
    const mBody = mobileMinerBody(budget);
    const mScore = mBody && scoreMine(mBody, scoreSpawn(mBody, walk).arrivalTtl ?? 0, SOURCE_RATE);
    const dist = reachOfSite(src);
    const bBody = builderBodyFor(budget, dist, SOURCE_RATE, walk);
    if (!founding || !mBody || !mScore?.ok || !bBody) continue;
    const lead = (body: BodyShape): number => (scoreSpawn(body, walk).deliveryTicks ?? 0) + 10;
    const [miners, mine] = makeCrewedOp(
      "mine",
      graph.roomName,
      {
        spawnNodeId: spawnNode.id,
        sourceNodeId: src.id,
        body: mBody,
        count: Math.min(src.spots, Math.ceil(SOURCE_RATE / mScore.outputEt)),
        walk,
        sourceRate: SOURCE_RATE
      },
      { priority: 385, replaceLead: lead(mBody) }
    );
    const each = scoreBuild(bBody, dist, scoreSpawn(bBody, walk).arrivalTtl ?? 0, SOURCE_RATE).outputEt;
    const [hands, build] = makeCrewedOp(
      "build",
      graph.roomName,
      {
        spawnNodeId: spawnNode.id,
        supply: flowOf(mine.score, "energy"),
        site: founding,
        body: bBody,
        count: Math.min(MAX_BUILDERS, Math.ceil(SOURCE_RATE / Math.max(each, 0.1))),
        walk,
        dist
      },
      { priority: 225, replaceLead: lead(bBody) }
    );
    ops.push(miners, mine, hands, build);
    spawnUsed += miners.score.spawnPartsEt + hands.score.spawnPartsEt;
    totalBodyEnergyEt += miners.score.energyEt + hands.score.energyEt;
    totalMinedEt += rateOf(mine.score, "energy");
    chains.push(
      `settle(${founding.room}): ${build.target}xB(${bBody.work}W${bBody.carry}C) ~${rateOf(
        build.score,
        "progress"
      ).toFixed(1)} p/t`
    );
  }

  /** What the remotes give for their share of the spawn: a nearer one may take it from a farther one. */
  const remoteChains: { walk: number; spawn: number; netEt: number }[] = [];
  let turnedAwayWorth = 0;
  const declined = new Set<string>();
  const noteTurnedAway = (netEt: number, spawnPartsEt: number): void => {
    if (netEt > 0 && spawnPartsEt > 0) {
      const worth = netEt / (spawnPartsEt * SPAWN_TICKS_PER_PART);
      if (worth > turnedAwayWorth) turnedAwayWorth = worth;
    }
  };
  const measureTurnedAway = (
    src: WorldNode,
    walkSteps: number,
    sourceRate: number,
    huntShare: number,
    resExtraSpawn: number,
    resPlan: { score: { consumes: { energyEt: number } } } | undefined,
    srcCtrl: WorldNode | undefined
  ): void => {
    if (spawnTickWorth !== 0 || !boostCtx) return;
    const probe = evalSourceChain(src, spawnNode, walkSteps, spawnCapPartsEt, true, sourceRate);
    if (!probe) return;
    const lossEt = src.room !== roomName ? probe.leg.outputEt * REMOTE_LOSS : 0;
    const claimEt = resPlan && srcCtrl ? resPlan.score.consumes.energyEt / (sourcesByCtrl.get(srcCtrl.id) ?? 1) : 0;
    const netEt = probe.leg.outputEt - probe.totalBodyCost - huntShare - lossEt - claimEt;
    noteTurnedAway(netEt, probe.totalSpawn + resExtraSpawn);
  };
  // --- Evaluate & fund source chains across ALL world sources equally! ---
  for (let sIdx = 0; sIdx < orderedSources.length; sIdx++) {
    const seen = orderedSources[sIdx];
    if (feeders.includes(seen) || (seen.sealed && !seen.wall)) continue;
    // A sealed source is priced as it will be with one wall gone.
    const src = seen.sealed ? { ...seen, spots: 1 } : seen;
    const dist = Math.max(1, edgeDist(graph, src.id, spawnNode.id));
    const walkSteps = walkTo(graph, src.id);
    const srcCtrl = src.controllerNodeId ? graph.nodes[src.controllerNodeId] : undefined;
    const resPlan = srcCtrl && !srcCtrl.owned ? reserveDecision.get(srcCtrl.id) : undefined;
    const sourceRate =
      srcCtrl?.owned || resPlan || (srcCtrl && claimMineIds.has(srcCtrl.id))
        ? SOURCE_RATE
        : src.sourceCapEt ?? SOURCE_RATE;
    const hunt = hunts.get(src.room);
    const lentHunt = Boolean(
      graph.dens?.[src.room]?.hunterDonor &&
        (graph.rooms[roomName]?.creeps ?? []).some(
          c =>
            !c.spawning &&
            (c.ticksToLive ?? 0) > 0 &&
            c.memory.lendKind === "hunter" &&
            c.memory.lendTo === roomName &&
            c.memory.lendBoosted === true &&
            c.memory.job === `hunt:${src.room}`
        )
    );
    if (graph.dens?.[src.room] && !hunt && !lentHunt) continue;
    const huntShare = hunt ? hunt[0].score.energyEt / Math.max(1, hunt[1].inputs.lairs) : 0;
    const resExtraSpawn =
      (resPlan && srcCtrl && !reserveEmitted.has(srcCtrl.id) ? resPlan.score.consumes.spawnPartsEt : 0) +
      (hunt && !hunted.has(src.room) ? hunt[0].score.spawnPartsEt : 0);
    const wasMining = Boolean(
      prior?.ops.some(o => o.kind === "mine" && !o.retiring && o.inputs.sourceNodeId === src.id)
    );
    const admitSpawnCap = wasMining
      ? Math.min(spawnCount * SPAWN_RATE * 0.985, spawnCapPartsEt + spawnCount * SPAWN_RATE * 0.025)
      : spawnCapPartsEt;
    const maxSpawnLeft = Math.max(0, admitSpawnCap - spawnUsed - reservedUpSpawn() - resExtraSpawn);
    if (maxSpawnLeft <= 0.005) {
      if (sIdx > 0) measureTurnedAway(src, walkSteps, sourceRate, huntShare, resExtraSpawn, resPlan, srcCtrl);
      if (src.room !== roomName) declined.add(src.id);
      continue;
    }

    // Prioritize spawn-feeding until spawn has enough inflow for ALL body costs,
    // active construction, and wave headroom (never starve spawn/build!).
    const r6UnlinkedCtrl = rcl === 6 && !r6HeavySite && Boolean(ctrlNode.link) && !spawnNode.link;
    const priorBillEt = r6UnlinkedCtrl ? steadyPriorSpawnBillEt : activePriorSpawnBillEt;
    const spawnBodyNeedEt = Math.max(totalBodyEnergyEt, Math.max(0, priorBillEt - bankedEt));
    const spawnSurplusEt = r6UnlinkedCtrl && storage ? Math.max(0, spawnDeliveredEt + bankedEt - priorBillEt) : 0;
    const dueGuardEt = r6UnlinkedCtrl && storage ? Math.max(0, dueShortfallEt / 3 - spawnSurplusEt) : dueShortfallEt;
    const reserveForBuild = buildingSites && !r6UnlinkedCtrl;
    const spawnReserveTarget =
      (reserveForBuild
        ? spawnBodyNeedEt + 14
        : Math.max(totalBodyEnergyEt + SPAWN_SLACK_ET, Math.max(0, priorBillEt - bankedEt) + 2)) + dueGuardEt;
    const wasDirectCtrl = Boolean(
      prior?.ops.some(
        o =>
          (isHaulLike(o) || o.kind === "link") &&
          o.inputs.supply.at === src.id &&
          (o.inputs.toNodeId === ctrlNode.id ||
            (o.inputs.toNodeId !== spawnNode.id && relaysToCtrl.has(o.inputs.toNodeId)))
      )
    );
    const priorRelayId = prior?.ops.find(
      (o): o is HaulOp =>
        isHaulLike(o) &&
        o.inputs.supply.at === src.id &&
        o.inputs.toNodeId !== spawnNode.id &&
        relaysToCtrl.has(o.inputs.toNodeId)
    )?.inputs.toNodeId;
    const priorRelayNode = priorRelayId ? graph.nodes[priorRelayId] : undefined;
    const hasRelayCapacity = Boolean(
      priorRelayNode?.link &&
        ctrlNode.link &&
        ctrlLinkInflowEt() + ctrlLinkRelayUsedEt + sourceRate * 0.8 <= ctrlLinkRelayCapEt + 1e-6
    );
    const closerToCtrl = edgeDist(graph, src.id, ctrlNode.id) < edgeDist(graph, src.id, spawnNode.id);
    const lightSite =
      graph.openSites.length > 0 &&
      graph.openSites.every(s => s.structureType === STRUCTURE_ROAD || s.structureType === STRUCTURE_CONTAINER);
    const directCtrlTarget =
      wasDirectCtrl && (!reserveForBuild || ((!storage || lightSite) && closerToCtrl))
        ? reserveForBuild
          ? spawnBodyNeedEt + 8
          : r6UnlinkedCtrl
          ? Math.max(totalBodyEnergyEt + 6 + dueGuardEt * 0.5, Math.max(0, priorBillEt - bankedEt - 2))
          : Math.max(totalBodyEnergyEt + 6 + dueShortfallEt, Math.max(0, priorBillEt - bankedEt))
        : spawnReserveTarget;
    const remUpCap = Math.max(0, rclUpgradeCap - usedUpDemandEt);
    const steadyDrainEt = spawnReserveTarget + Math.max(0, rclUpgradeCap - bankedForUp - directCtrlEt);
    const bankCapEt = stockFlow(storageFree, wasMining ? BANK_KEEP_FREE : BANK_NEW_FREE);
    if (rcl === 8 && !yieldToClimbing && sIdx > 0 && spawnDeliveredEt >= steadyDrainEt + bankCapEt) {
      continue;
    }

    const spawnNeedLeftEt = Math.max(0, spawnReserveTarget - spawnDeliveredEt);
    const ctrlBridgeCapEt = Math.max(
      0,
      rclUpgradeCap - directCtrlEt - Math.max(0, spawnDeliveredEt - spawnReserveTarget)
    );
    const viaSpawn = evalSourceChain(
      src,
      spawnNode,
      walkSteps,
      maxSpawnLeft,
      true,
      sourceRate,
      spawnNeedLeftEt,
      ctrlBridgeCapEt
    );
    const hasLinkToCtrl = Boolean(src.link && ctrlNode.link && !spawnNode.link && budget >= 600);
    const rcl8CtrlFull = rcl === 8 && (spawnCanFeedCtrlLink || directCtrlEt + sourceRate * 0.97 > rclUpgradeCap);
    const hasLaterDirectSource = orderedSources
      .slice(sIdx + 1)
      .some(
        s =>
          !s.link &&
          !prior?.ops.some(
            o =>
              isHaulLike(o) &&
              o.inputs.supply.at === s.id &&
              o.inputs.toNodeId !== spawnNode.id &&
              relaysToCtrl.has(o.inputs.toNodeId)
          )
      );
    const ctrlTargetHyst = wasDirectCtrl && !r6UnlinkedCtrl ? -2 : 0;
    const netEtHyst = wasDirectCtrl ? -0.15 : 0.01;
    const viaDirectCtrlTarget = sIdx > 0 && spawnDeliveredEt > directCtrlTarget + ctrlTargetHyst;
    const viaLinkToCtrl =
      hasLinkToCtrl &&
      (spawnDeliveredEt + bankedEt > spawnBodyNeedEt || orderedSources.slice(sIdx + 1).some(s => !s.link));
    const viaPinnedRelay =
      rcl === 6 &&
      sIdx > 0 &&
      hasRelayCapacity &&
      (spawnDeliveredEt + bankedEt > spawnBodyNeedEt ||
        (hasLaterDirectSource && spawnDeliveredEt + bankedEt > totalBodyEnergyEt));
    const allowDirectCtrl =
      !bankInReach && !rcl8CtrlFull && !yieldToClimbing && (viaDirectCtrlTarget || viaLinkToCtrl || viaPinnedRelay);
    const viaCore = Boolean(src.link) && spawnCanFeedCtrlLink;
    const allowSrcCtrlLink = ctrlLinkInflowEt() + ctrlLinkRelayUsedEt + sourceRate <= ctrlLinkSharedCapEt + 1e-6;
    const rawViaCtrl =
      allowDirectCtrl && (!viaCore || allowSrcCtrlLink)
        ? evalSourceChain(src, ctrlNode, walkSteps, maxSpawnLeft, allowSrcCtrlLink, sourceRate)
        : null;
    const bareCtrlLink = Boolean(ctrlNode.link && (ctrlNode.stores?.length ?? 0) === 0 && spawnCanFeedCtrlLink);
    const viaCtrl =
      rawViaCtrl &&
      (viaDirectCtrlTarget || viaLinkToCtrl || Boolean(rawViaCtrl.leg.relay)) &&
      !(bareCtrlLink && (rawViaCtrl.leg.kind === "haul" || rawViaCtrl.leg.kind === "roadHaul") && !rawViaCtrl.leg.relay)
        ? rawViaCtrl
        : null;

    const chosen =
      viaCtrl &&
      (!viaSpawn || viaCtrl.netEt > viaSpawn.netEt + netEtHyst || (viaPinnedRelay && Boolean(viaCtrl.leg.relay)))
        ? { chain: viaCtrl, dest: ctrlNode }
        : viaSpawn
        ? { chain: viaSpawn, dest: spawnNode }
        : null;

    // Compete against a single fused workman!
    const wBody = workmanBody(budget);
    const wSpawn = wBody ? scoreSpawn(wBody, walkSteps) : null;
    const wScore = wBody && wSpawn ? scoreWork(wBody, dist, wSpawn.arrivalTtl ?? 0) : null;
    const lossEt = chosen && src.room !== roomName ? chosen.chain.leg.outputEt * REMOTE_LOSS : 0;
    const claimEt = resPlan && srcCtrl ? resPlan.score.consumes.energyEt / (sourcesByCtrl.get(srcCtrl.id) ?? 1) : 0;
    const specializedWins =
      chosen !== null &&
      chosen.chain.leg.outputEt - chosen.chain.totalBodyCost - claimEt > Math.max(huntShare, lossEt) &&
      (!wScore ||
        (chosen.chain.leg.outputEt - chosen.chain.totalBodyCost) / Math.max(chosen.chain.totalSpawn, 0.01) >=
          wScore.value / Math.max(wScore.consumes.spawnPartsEt, 0.01));

    if (chosen && specializedWins) {
      const { chain, dest } = chosen;
      const netForUp = Math.max(0, chain.leg.outputEt - chain.totalBodyCost);
      const upFlowEt = Math.min(netForUp, remUpCap);
      const afterBodyNeedEt = Math.max(
        0,
        spawnDeliveredEt + chain.leg.outputEt - Math.max(totalBodyEnergyEt + chain.totalBodyCost, priorBillEt)
      );
      const bridgeFlowEt =
        dest.id === spawnNode.id && spawnDeliveredEt > totalBodyEnergyEt ? Math.min(upFlowEt, afterBodyNeedEt) : 0;
      const extraUpSpawn = upFlowEt * upSpawnPerEt + bridgeFlowEt * bridgeSpawnPerEt;
      if (sIdx > 0 && spawnUsed + reservedUpSpawn() + resExtraSpawn + chain.totalSpawn + extraUpSpawn > admitSpawnCap) {
        noteTurnedAway(
          chain.leg.outputEt - chain.totalBodyCost - huntShare - lossEt - claimEt,
          chain.totalSpawn + resExtraSpawn + extraUpSpawn
        );
        if (src.room !== roomName) declined.add(src.id);
        continue;
      }

      if (src.wall) {
        const shutCtrl = srcCtrl && shutControllers.get(srcCtrl.id);
        const ctrlBreakable = Boolean(
          shutCtrl &&
            srcCtrl?.wall &&
            breakerBody(energyCapacityAvailable, CONTROLLER_BREAKER, {
              hits: srcCtrl.wall.hits,
              walk: shutCtrl.walk,
              gainEt: shutCtrl.gainEt,
              horizon: BREACH_HORIZON
            })
        );
        const fullBody = ctrlBreakable ? minerBody(budget, SOURCE_RATE, walkSteps) : null;
        const atLeast = fullBody
          ? {
              ...chain.mineBody,
              work: Math.max(chain.mineBody.work, fullBody.work),
              move: Math.max(chain.mineBody.move, fullBody.move)
            }
          : chain.mineBody;
        const breach = planBreach(graph, spawnNode, src, src.wall, {
          atLeast,
          walk: walkSteps,
          gainEt: chain.leg.outputEt - chain.totalBodyCost - huntShare - claimEt,
          priority: 500 - sIdx * 10
        });
        if (breach) {
          ops.push(...breach.ops);
          spawnUsed += breach.ops[0].score.spawnPartsEt;
          totalBodyEnergyEt += breach.ops[0].score.energyEt;
          chains.push(breach.note);
        }
        continue;
      }

      const shut = srcCtrl && shutControllers.get(srcCtrl.id);
      if (shut) breaksFirst(srcCtrl, shut.walk, shut.gainEt, 380);

      // Emit the shared reserve op for this source's unowned controller (if winning!).
      if (resPlan && srcCtrl && !reserveEmitted.has(srcCtrl.id)) {
        reserveEmitted.add(srcCtrl.id);
        const remTicks = srcCtrl.reservedUntil ? Math.max(0, srcCtrl.reservedUntil - graph.tick) : 0;
        const targetRes = remTicks > RESERVE_CUSHION ? 0 : 1;
        ops.push(
          ...makeCrewedOp(
            "reserve",
            roomName,
            {
              spawnNodeId: spawnNode.id,
              controllerNodeId: srcCtrl.id,
              body: resPlan.body,
              count: targetRes,
              walk: resPlan.walkSteps,
              sources: sourcesByCtrl.get(srcCtrl.id) ?? 0
            },
            {
              priority: 380,
              replaceLead: (resPlan.score.arrivalTtl ? 600 - resPlan.score.arrivalTtl : resPlan.walkSteps) + 15
            }
          )
        );
        spawnUsed += resPlan.score.consumes.spawnPartsEt;
        totalBodyEnergyEt += resPlan.score.consumes.energyEt;
        chains.push(
          `reserve(${srcCtrl.room}): ${resPlan.body.claim ?? 1}C bank=${Math.max(0, remTicks)}t target=${targetRes} (+${
            resPlan.score.outputEt
          } e/t for ${resPlan.score.consumes.energyEt.toFixed(1)} e/t)`
        );
      }

      if (hunt && !hunted.has(src.room)) {
        hunted.add(src.room);
        ops.push(...hunt);
        spawnUsed += hunt[0].score.spawnPartsEt;
        totalBodyEnergyEt += hunt[0].score.energyEt;
        const { attack, heal } = hunt[0].inputs.body;
        chains.push(`hunt(${src.room}): ${attack ?? 0}A${heal ?? 0}H @ d=${hunt[0].inputs.walk}`);
      }

      const handFed = chain.leg.kind === "hand";
      const [miners, mine] = makeCrewedOp(
        "mine",
        roomName,
        {
          spawnNodeId: spawnNode.id,
          sourceNodeId: src.id,
          body: chain.mineBody,
          count: chain.minersWanted,
          walk: handFed && chain.mineBody.move === 0 ? 0 : walkSteps,
          sourceRate,
          ...(handFed ? { handTo: spawnNode.id } : {}),
          ...(handFed && chain.mineBody.move === 0 ? { posts: src.posts } : {}),
          ...(chain.mineBoost ? { boost: chain.mineBoost } : {})
        },
        {
          priority: 500 - sIdx * 10,
          replaceLead:
            (chain.mSpawn.deliveryTicks ?? 0) +
            (budget >= 550 ? (handFed && chain.mineBody.move === 0 && (src.posts?.length ?? 0) <= 1 ? 2 : 35) : 10) +
            boostMineralsOf(chain.mineBoost).length * BOOST_STAGE_LEAD
        }
      );
      ops.push(miners, mine);
      const minedFlow = chain.mineBoost ? flow("energy", src.id, chain.minedRate) : flowOf(mine.score, "energy");

      const srcTag = src.room === roomName ? `src${sIdx}` : `src${sIdx}@${src.room}`;
      if (chain.leg.kind === "link") {
        pushLink(minedFlow, dest.id, chain.leg.linkRange ?? 1, 450 - sIdx * 10);
        chains.push(
          `${srcTag}(WIRE): 1xM(${chain.mineBody.work}W${chain.mineBody.carry}C) -> link(r=${String(
            chain.leg.linkRange
          )})->${dest.kind} => ${chain.leg.outputEt.toFixed(1)} e/t net ${(
            chain.leg.outputEt - chain.totalBodyCost
          ).toFixed(1)}`
        );
      } else if (chain.leg.kind === "hand") {
        chains.push(
          `${srcTag}: ${chain.minersWanted}xM(${chain.mineBody.work}W) at the spawn => ${chain.leg.outputEt.toFixed(
            1
          )} e/t net ${chain.netEt.toFixed(1)}`
        );
      } else {
        const legKind = chain.leg.kind;
        pushHaul(
          legKind,
          {
            supply: flow(
              "energy",
              src.id,
              (chain.mineBoost ? chain.minedRate : rateOf(mine.score, "energy")) + lootAt(src)
            ),
            toNodeId: chain.leg.toId,
            body: chain.leg.body,
            count: chain.leg.count,
            walk: chain.leg.walk,
            dist: chain.leg.dist,
            ...(chain.leg.boost ? { boost: chain.leg.boost } : {})
          },
          chain.leg.tiles,
          400 - sIdx * 10,
          chain.leg.deliveryTicks,
          chain.leg.swampTiles
        );
        const legTag =
          legKind === "roadHaul"
            ? `${chain.leg.count}xRH(${chain.leg.body.carry}C:${chain.leg.body.move}M`
            : `${chain.leg.count}xH(${chain.leg.body.carry}C`;
        const destTag = chain.leg.relay ? `relay(${chain.leg.relay.x},${chain.leg.relay.y})->${dest.kind}` : dest.kind;
        chains.push(
          `${srcTag}: ${chain.minersWanted}xM(${chain.mineBody.work}W) -> ${legTag} @ d=${edgeDist(
            graph,
            src.id,
            chain.leg.toId
          ).toFixed(0)})->${destTag} => ${chain.leg.outputEt.toFixed(1)} e/t net ${(
            chain.leg.outputEt - chain.totalBodyCost
          ).toFixed(1)}`
        );
        if (chain.leg.relay && chain.leg.relayFlowEt) {
          const prev = relayFlow.get(chain.leg.relay.id);
          if (prev) prev.flowEt += chain.leg.relayFlowEt;
          else relayFlow.set(chain.leg.relay.id, { relay: chain.leg.relay, dest, flowEt: chain.leg.relayFlowEt });
          if (dest.id === ctrlNode.id) ctrlLinkRelayUsedEt += chain.leg.relayFlowEt;
          const saved = Math.max(
            0,
            Math.round(edgeDist(graph, src.id, dest.id) - edgeDist(graph, src.id, chain.leg.relay.id))
          );
          chains.push(
            `relay(${src.room}): ${src.id.slice(-4)} -> relay(${chain.leg.relay.x},${chain.leg.relay.y}) -> ${
              dest.kind
            } (saved ${saved}t/leg)`
          );
        }
      }

      if (src.room !== roomName) {
        const landsEt = chain.leg.outputEt * (1 - REMOTE_LOSS) - chain.totalBodyCost - claimEt;
        remoteChains.push({ walk: walkSteps, spawn: chain.totalSpawn + extraUpSpawn, netEt: Math.max(0, landsEt) });
      }
      spawnUsed += chain.totalSpawn;
      upSpawnReserve += extraUpSpawn;
      usedUpDemandEt += upFlowEt;
      totalMinedEt += chain.minedRate;
      if (dest.id === ctrlNode.id) directCtrlEt += chain.leg.outputEt;
      else spawnDeliveredEt += chain.leg.outputEt;
      totalBodyEnergyEt += chain.totalBodyCost;
      continue;
    }

    if (!chosen && sIdx > 0) {
      measureTurnedAway(src, walkSteps, sourceRate, huntShare, resExtraSpawn, resPlan, srcCtrl);
    }
    if (!chosen && src.room !== roomName && maxSpawnLeft < admitSpawnCap) {
      const probe = evalSourceChain(src, spawnNode, walkSteps, admitSpawnCap, true, sourceRate);
      if (
        probe &&
        probe.leg.outputEt - probe.totalBodyCost - claimEt > Math.max(huntShare, probe.leg.outputEt * REMOTE_LOSS)
      ) {
        declined.add(src.id);
      }
    }

    if (src.sealed) continue;

    // If specialized didn't fit or didn't beat work, fall back to workmen on this source
    // (still respecting reservedUpSpawn so we never steal spawn from upgraders!).
    if (src.room === roomName && wBody && wSpawn && wScore && wScore.ok) {
      const wanted = Math.min(2, src.spots);
      const needParts = wanted * wScore.consumes.spawnPartsEt;
      const workNetEt = wanted * Math.max(0, wScore.outputEt - wScore.consumes.energyEt);
      const workUpParts = rcl !== 1 ? Math.min(remUpCap, workNetEt) * upSpawnPerEt : 0;
      if (spawnUsed + reservedUpSpawn() + resExtraSpawn + needParts + workUpParts <= spawnCapPartsEt) {
        pushWork(
          { sourceNodeId: src.id, body: wBody, count: wanted, walk: walkSteps, dist, feedSpawn: rcl !== 1 },
          { priority: 300 - sIdx * 10, replaceLead: (wSpawn.deliveryTicks ?? 0) + 10 }
        );
        spawnUsed += needParts;
        totalMinedEt += wanted * wScore.outputEt;
        chains.push(
          `src${sIdx}: ${wanted}xWork(${wBody.work}W${wBody.carry}C) => ${(wanted * wScore.outputEt).toFixed(1)} e/t`
        );
      }
    }
  }

  if (spawnTickWorth === 0 && turnedAwayWorth > 0 && boostCtx) {
    return planRoomPass(graph, prior, turnedAwayWorth);
  }

  // --- Remotes Invaders still hold: a reserver wears the reservation down if the sources pay for it. ---
  let laterSpawn = 0;
  const heldRemoteCoreRooms = new Set<string>();
  const clearHeldCoreRooms = new Set<string>();
  for (const held of graph.heldRemotes ?? []) {
    if (graph.cores?.[held.room] && !held.sourceNodeIds.some(srcId => graph.miningRoomOf[srcId] === roomName)) {
      heldRemoteCoreRooms.add(held.room);
    }
  }
  const heldWalk = (held: HeldRemote): number =>
    Math.min(...held.sourceNodeIds.map(id => (graph.nodes[id] ? walkTo(graph, id) : Infinity)));
  const nearestFirst = [...(graph.heldRemotes ?? [])].sort((a, b) => heldWalk(a) - heldWalk(b));
  for (const held of resBody ? nearestFirst : []) {
    const id = held.controllerNodeId;
    if (!graph.nodes[id] || claimMineIds.has(id) || reserveEmitted.has(id)) continue;
    const walk = walkTo(graph, id);
    const core = graph.cores?.[held.room];
    const reserving = scoreReserve(resBody!, walk, held.sourceNodeIds.length);
    if (!reserving.ok) continue;
    let gainEt = -reserving.consumes.energyEt;
    let minersSpawn = reserving.consumes.spawnPartsEt;
    for (const srcId of held.sourceNodeIds) {
      const src = graph.nodes[srcId];
      if (!src || src.sealed) continue;
      const srcWalk = walkTo(graph, srcId);
      const farther = remoteChains.filter(c => c.walk > srcWalk);
      const fartherSpawn = farther.reduce((sum, c) => sum + c.spawn, 0);
      const unusedSpawn = spawnCapPartsEt - spawnUsed - reservedUpSpawn() - laterSpawn - minersSpawn;
      const spawnLeft = unusedSpawn + fartherSpawn;
      const chain = spawnLeft > 0.005 && evalSourceChain(src, spawnNode, srcWalk, spawnLeft, false, SOURCE_RATE);
      if (!chain) continue;
      const taken = Math.max(0, chain.totalSpawn - Math.max(0, unusedSpawn));
      const lostEt = taken > 0 ? (taken * farther.reduce((sum, c) => sum + c.netEt, 0)) / fartherSpawn : 0;
      const netEt = chain.leg.outputEt * (1 - REMOTE_LOSS) - chain.totalBodyCost - lostEt;
      if (netEt <= 0) continue;
      gainEt += netEt;
      minersSpawn += chain.totalSpawn;
    }
    if (gainEt <= 0) continue;
    if (core) {
      if (!heldRemoteCoreRooms.has(held.room)) continue;
      const buster = coreBusterBody(budget);
      const busterWalk = heldWalk(held);
      const workTicks = CREEP_LIFE - busterWalk;
      if (
        !buster ||
        !Number.isFinite(busterWalk) ||
        workTicks <= 0 ||
        graph.raids[held.room] ||
        graph.cutOff?.[held.room]
      ) {
        continue;
      }
      const killTicks = Math.ceil(core.hits / (buster.attack * ATTACK_HIT));
      const busters = Math.ceil(killTicks / workTicks);
      const busterCost = busters * opsBodyCost(buster);
      if (gainEt * BREACH_HORIZON <= busterCost) continue;
      clearHeldCoreRooms.add(held.room);
      laterSpawn += minersSpawn;
      chains.push(`clearHeldCore(${held.room}): ${buster.attack}A for +${gainEt.toFixed(1)} e/t`);
      continue;
    }
    const ctrlSpots = Math.max(1, graph.nodes[id].spots ?? 1);
    const claimSpawnLeft = Math.max(0, spawnCapPartsEt - spawnUsed - reservedUpSpawn() - laterSpawn);
    const { body, count, replaceLead } = claimShift(
      graph,
      { job: `reserve:${id}`, controllerNodeId: id, walk, gainEt, maxSpots: ctrlSpots, spawnLeft: claimSpawnLeft },
      budget
    );
    if (count === 0) continue;
    const [hire, wear] = makeCrewedOp(
      "reserve",
      roomName,
      { spawnNodeId: spawnNode.id, controllerNodeId: id, body, count, walk, sources: held.sourceNodeIds.length },
      { priority: 380, replaceLead }
    );
    ops.push(hire, wear);
    spawnUsed += hire.score.spawnPartsEt;
    totalBodyEnergyEt += hire.score.energyEt;
    laterSpawn += minersSpawn;
    chains.push(
      `unreserve(${held.room}): ${count > 1 ? `${count}x` : ""}${body.claim ?? 1}C for +${gainEt.toFixed(1)} e/t`
    );
  }

  // --- Mid-path link relays ("link abuse"): redirect converging cross-room haulers
  //     into a standing free-standing relay link near the home border exit, then
  //     teleport straight to ctrlNode.link (or spawnNode.link) in one hop! ---
  for (const { relay, dest, flowEt } of relayFlow.values()) {
    if (!relay.link || !dest.link) continue;
    const linkRange = linkRangeOf(relay.link, dest.link);
    const lScore = scoreLink(flowEt, linkRange);
    if (lScore.ok && lScore.outputEt > 0) {
      pushLink(flow("energy", relay.id, flowEt), dest.id, linkRange, 440);
    }
  }

  // If any link terminates at spawnNode.link, OR if spawnNode.link can feed ctrlNode.link
  // from storage/container, hire one compact hub keeper (reusing haul!) to drain incoming
  // links by default and feed controllerLink on demand.
  const spawnLinkInEt = ops.reduce(
    (s, o) => (o.kind === "link" && o.inputs.toNodeId === spawnNode.id ? s + o.inputs.supply.rate : s),
    0
  );
  const spawnLinkOutEt = spawnCanFeedCtrlLink && !yieldToClimbing ? Math.min(rclUpgradeCap, ctrlLinkSharedCapEt) : 0;
  const spawnLinkFlowEt = spawnLinkInEt + spawnLinkOutEt;
  if (spawnLinkInEt > 0 || spawnCanFeedCtrlLink) {
    // A post next to spawn, core link and bank gets a teller: no MOVE, born onto
    // the post, and small enough to buy from spawn regen alone. It fills only the
    // spawn; extensions need their own filler.
    const tBody = spawnNode.post
      ? tellerBody(spawnLinkInEt, tellerBudget)
      : spawnCanFeedCtrlLink && budget >= 600
      ? { work: 0, carry: 8, move: 4 }
      : spawnCanFeedCtrlLink && budget >= 300
      ? { work: 0, carry: 4, move: 2 }
      : haulerBodyFor(SOURCE_RATE, 2, Math.min(budget, 400), false, false);
    if (tBody) {
      const tSpawn = scoreSpawn(tBody, spawnNode.post ? 0 : 1);
      const tFlow = Math.max(SOURCE_RATE, spawnLinkFlowEt);
      const tScore = scoreHaul(tBody, 2, tSpawn.arrivalTtl ?? 0, tFlow);
      ops.push(
        ...makeCrewedOp(
          "haul",
          roomName,
          {
            spawnNodeId: spawnNode.id,
            supply: flow("energy", spawnNode.id, tFlow),
            toNodeId: spawnNode.id,
            body: tBody,
            count: 1,
            walk: spawnNode.post ? 0 : 1,
            ...(spawnNode.post ? { posts: [spawnNode.post] } : {}),
            dist: 2
          },
          // The successor cannot leave the spawn until the post is free.
          { priority: 460, replaceLead: (tSpawn.deliveryTicks ?? 0) + (spawnNode.post ? 2 : 10) }
        )
      );
      spawnUsed += tScore.consumes.spawnPartsEt;
      totalBodyEnergyEt += tScore.consumes.energyEt;
      chains.push(`${spawnNode.post ? "teller" : "tender"}: 1xH(${tBody.carry}C) spawn.link <-> bank`);
    }
  }

  // --- Extension filler: worth hiring once the first five extensions stand and energy reaches the bank ---
  const feedsBank = bankedEt > 0 || ops.some(o => toNodeOf(o) === spawnNode.id);
  if (
    fBody &&
    fSpawn &&
    (hasLiveInflow || mined || bankRestarts) &&
    feedsBank &&
    (graph.built.extension ?? 0) >= FILLER_MIN_EXTENSIONS
  ) {
    const fScore = scoreHaul(fBody, FILLER_TRIP, fSpawn.arrivalTtl ?? 0, Math.max(1, totalBodyEnergyEt));
    ops.push(
      ...makeCrewedOp(
        "fill",
        roomName,
        {
          spawnNodeId: spawnNode.id,
          supply: flow("energy", spawnNode.id, Math.max(1, totalBodyEnergyEt)),
          body: fBody,
          count: fCount,
          walk: 1,
          dist: FILLER_TRIP
        },
        { priority: 480, replaceLead: (fSpawn.deliveryTicks ?? 0) + 10 }
      )
    );
    spawnUsed += fScore.consumes.spawnPartsEt * fCount;
    totalBodyEnergyEt += fScore.consumes.energyEt * fCount;
    chains.push(`filler: ${fCount}xF(${fBody.carry}C) bank -> sacs`);
  }

  // --- Capital formation: the build op takes the best-paying site. The sink
  // worth more claims the surplus first; a new site is proposed after the
  // upgrade sink, priced against the hauls it adds. ---
  let spawnResidualEt = Math.max(0, spawnDeliveredEt + bankedEt - totalBodyEnergyEt);
  const handFedNow = ops.some(
    op => op.kind === "mine" && op.inputs.handTo && countOpStaff(graph.rooms[graph.roomName].creeps, op.id, 0) > 0
  );
  const hasStaffedSource =
    handFedNow ||
    ops.some(
      op =>
        isHaulLike(op) &&
        op.priority >= 300 &&
        (countOpStaff(creeps, op.id, op.replaceLead) > 0 ||
          countOpStaff(creeps, `${op.kind === "haul" ? "roadHaul" : "haul"}${routeOf(op.id)}`, op.replaceLead) > 0)
    );

  // Count actually staffed energy delivery to spawn and directly to ctrl so we
  // never over-spawn idle sinks during ramp-up.
  let staffedSpawnDeliveredEt = bankedEt;
  let staffedDirectCtrlEt = 0;
  let liveSpawnDeliveredEt = bankedEt;
  let liveDirectCtrlEt = 0;
  const staffed = staffedInflow(graph, ops);
  const liveInflow = staffedInflow(graph, ops, true);
  for (const op of ops) {
    if (toNodeOf(op) === spawnNode.id && fromNodeOf(op) !== spawnNode.id) {
      staffedSpawnDeliveredEt += staffed.get(op.id) ?? 0;
      liveSpawnDeliveredEt += liveInflow.get(op.id) ?? 0;
    } else if (toNodeOf(op) === ctrlNode.id) {
      staffedDirectCtrlEt += staffed.get(op.id) ?? 0;
      liveDirectCtrlEt += liveInflow.get(op.id) ?? 0;
    }
  }

  /** What the next building adds when the one standing is nearly done, so its crew is not let go in between. */
  const nextInLine = (site: Site, leftEt: number, residualEt: number): number => {
    const standing = graph.openSites.find(
      s => s.pos.roomName === site.room && s.pos.x === site.x && s.pos.y === site.y && !site.tiles
    );
    if (!standing || leftEt >= residualEt * BUILD_SITE_WINDOW) return 0;
    if (storage && !isBatchBuild(standing.structureType)) return 0;
    const at = standing.pos.x * 50 + standing.pos.y;
    const container = standing.structureType === STRUCTURE_CONTAINER;
    const lab = standing.structureType === STRUCTURE_LAB && standing.pos.roomName === roomName;
    const afterStanding: NodeGraph = {
      ...graph,
      openSites: graph.openSites.filter(s => s.id !== standing.id),
      built: { ...graph.built, [standing.structureType]: (graph.built[standing.structureType] ?? 0) + 1 },
      occupiedPositions: new Set([...graph.occupiedPositions, at]),
      containerPositions: container ? new Set([...graph.containerPositions, at]) : graph.containerPositions,
      labPositions: lab ? [...(graph.labPositions ?? []), { x: standing.pos.x, y: standing.pos.y }] : graph.labPositions
    };
    const next = bestSite({ graph: afterStanding, placement: computeRoomPlacement(graph), ops, budget });
    if (!next || next.structureType === STRUCTURE_ROAD) return 0;
    if (storage && !isBatchBuild(next.structureType)) return 0;
    return Math.min(site.cost - leftEt, next.cost);
  };

  /** One way to feed a site: the crew it takes, and what it builds beyond that crew's own cost. */
  const feedFrom = (
    site: Site,
    from: WorldNode,
    residualEt: number,
    tap?: HaulOp,
    availEt = tap ? tap.inputs.supply.rate : Infinity,
    queued = 0
  ) => {
    const left = workLeft(graph, site, from);
    const { dist } = left;
    const energy = left.energy + queued;
    const paceEt = left.paceEt + queued / BUILD_SITE_WINDOW;
    const walk = from.kind === "source" ? from.edges[spawnNode.id]?.dist ?? 50 : dist;
    const rawNeedEt = Math.min(residualEt, paceEt, availEt);
    const rawBody = builderBodyFor(budget, dist, rawNeedEt, walk);
    if (!rawBody) return null;
    const { needEt, body } =
      site.structureType === STRUCTURE_ROAD
        ? capRoadNeed(budget, dist, walk, energy, rawNeedEt, rawBody)
        : { needEt: rawNeedEt, body: rawBody };
    const spawn = scoreSpawn(body, walk);
    const score = scoreBuild(body, dist, spawn.arrivalTtl ?? 0, needEt);
    const count = Math.min(MAX_BUILDERS, Math.ceil(needEt / Math.max(score.outputEt, 0.1)));
    const netEt = Math.min(needEt, count * score.outputEt) - count * (score.outputEt - score.value);
    return { from, tap, dist, walk, energy, availEt, needEt, body, spawn, score, netEt };
  };

  /** The place a site is best built from: the core, or a source whose miner's energy still waits for a hauler. */
  const buildSupply = (site: Site, residualEt: number): ReturnType<typeof feedFrom> => {
    const tapOf = (id: string): HaulOp | undefined =>
      ops.find((op): op is HaulOp => isHaulLike(op) && op.inputs.supply.at === id);
    if (site.room !== roomName) {
      // A remote site is built from the source beside it, not hauled out to from home.
      const beside = graph.nodes[site.forNodeId];
      const tap = beside ? tapOf(beside.id) : undefined;
      return beside && beside !== spawnNode && tap ? feedFrom(site, beside, residualEt, tap) : null;
    }
    const distToSpawn = workLeft(graph, site, spawnNode).dist;
    const distToCtrl = workLeft(graph, site, ctrlNode).dist;
    const useCtrlSupply = distToCtrl < distToSpawn && (ctrlNode.bufferedEnergy >= 100 || directCtrlEt > 5);
    const feeds = [feedFrom(site, useCtrlSupply ? ctrlNode : spawnNode, useCtrlSupply ? residualEt : spawnResidualEt)];
    for (const src of site.room === roomName ? graph.sourceNodes : []) {
      const tap = src.room === roomName ? tapOf(src.id) : undefined;
      if (!tap || countOpStaff(creeps, `mine:${src.id}`, 0) === 0) continue;
      const spareEt = spawnDeliveredEt + bankedEt - totalBodyEnergyEt - SPAWN_SLACK_ET;
      const rate = tap.inputs.supply.rate;
      const availEt = landsAt(graph, ops, tap.inputs.toNodeId) === spawnNode.id ? Math.min(rate, spareEt) : rate;
      if (availEt > 0) feeds.push(feedFrom(site, src, residualEt, tap, availEt));
    }
    const before = prior?.ops.find(op => op.kind === "build" && op.inputs.site.id === site.id);
    const kept = before?.kind === "build" ? before.inputs.supply.at : undefined;
    const begun = site.tiles ? undefined : feeds.find(f => f?.from.id === kept);
    if (begun) return begun;
    const worth = (f: NonNullable<ReturnType<typeof feedFrom>>): number =>
      f.netEt * (f.from.id === kept ? SUPPLY_STICKS : 1);
    return feeds.reduce((best, f) => (f && (!best || worth(f) > worth(best) + 1e-6) ? f : best), null);
  };

  let upgradePlanned = false;
  const upReserveFor = (energyEt: number): number => {
    if (upSpawnReserve <= 0) return 0;
    const demand = Math.min(rclUpgradeCap, Math.max(0, energyEt));
    return usedUpDemandEt > 0 ? upSpawnReserve * Math.min(1, demand / usedUpDemandEt) : upSpawnReserve;
  };

  const planBuild = (chosenSite?: Site | null): void => {
    const residualEnergyEt = Math.max(0, spawnResidualEt + directCtrlEt);
    if (rcl >= 2 && hasStaffedSource && residualEnergyEt > 0.5) {
      const site =
        chosenSite !== undefined
          ? chosenSite
          : nextSite({ graph, placement: computeRoomPlacement(graph), ops, budget }, prior);

      if (site) {
        const fed = buildSupply(site, residualEnergyEt);
        const fromRes = fed && fed.from === spawnNode ? spawnResidualEt : residualEnergyEt;
        const queued = fed && fed.from.kind !== "source" ? nextInLine(site, fed.energy, fromRes) : 0;
        const supply = queued > 0 ? feedFrom(site, fed!.from, fromRes, undefined, undefined, queued) : fed;
        if (supply) {
          const { from: buildFromNode, tap, dist: siteDist, walk, energy: remProg, availEt } = supply;
          const { needEt, body: bBody, spawn: bSpawn, score: bScore } = supply;
          const replaceLead = (bSpawn.deliveryTicks ?? 0) + 10;
          const alive = creeps.filter(c => c.memory.job === `build:${site.id}` && isAlive(c, replaceLead));
          const reusable =
            alive.length > 0 || site.tiles
              ? alive
              : creeps.filter(c => Boolean(c.memory.job?.startsWith("build:")) && isAlive(c, replaceLead));
          const rateFor = (c: Creep, most: number): number =>
            c.spawning ? bScore.outputEt : scoreBuild(creepBody(c), siteDist, bSpawn.arrivalTtl ?? 0, most).outputEt;
          // A route shrinks as it is paved; the crew hired for the whole of it sees it through.
          const hired = site.tiles ? alive.reduce((sum, c) => sum + rateFor(c, Infinity), 0) : 0;
          const covered = hired > 0 && hired >= needEt * CREW_COVERS;
          const buildEnergyEt = covered
            ? Math.min(buildFromNode === spawnNode ? spawnResidualEt : residualEnergyEt, availEt, hired)
            : needEt;
          const buildDrawCap =
            buildFromNode.kind === "source"
              ? 0
              : buildFromNode === spawnNode
              ? Math.min(buildEnergyEt, spawnResidualEt)
              : buildEnergyEt;
          const heldForUp = upgradePlanned ? 0 : upReserveFor(residualEnergyEt - buildDrawCap);
          // A standing site is finished fast: builders enough to burn the whole
          // surplus, but never more than the work left gives each a full load.
          const capexRcl8 = rcl === 8 && site.structureType !== STRUCTURE_SPAWN;
          const capexSpawnLimit = capexRcl8
            ? Math.max(0, maxPhysSpawn() - heldForUp)
            : Math.max(maxPhysSpawn(), spawnCount * SPAWN_RATE * 0.5);
          let sizedBody = bBody;
          let sizedScore = bScore;
          if (capexRcl8 && sizedScore.consumes.spawnPartsEt > capexSpawnLimit && capexSpawnLimit > 0) {
            const baseRate = sizedScore.outputEt;
            for (const scale of [0.85, 0.7, 0.55, 0.4, 0.25, 0.1, 0.05]) {
              const cand = builderBodyFor(budget, siteDist, baseRate * scale, walk);
              if (!cand) break;
              const cs = scoreSpawn(cand, walk);
              const cb = scoreBuild(cand, siteDist, cs.arrivalTtl ?? 0, buildEnergyEt);
              if (cb.ok && cb.consumes.spawnPartsEt <= capexSpawnLimit) {
                sizedBody = cand;
                sizedScore = cb;
                break;
              }
            }
          }
          const byRate = Math.ceil(
            (buildEnergyEt / Math.max(sizedScore.outputEt, 0.1)) * (site.tiles ? CREW_COVERS : 1)
          );
          const bySite = Math.ceil(remProg / (sizedBody.carry * CARRY_CAP));
          const bySpawn = Math.floor(capexSpawnLimit / Math.max(sizedScore.consumes.spawnPartsEt, 0.001));
          const staffedFrac =
            buildFromNode === ctrlNode
              ? Math.min(1, liveDirectCtrlEt / Math.max(1, directCtrlEt))
              : Math.min(1, liveSpawnDeliveredEt / Math.max(1, spawnDeliveredEt + bankedEt));
          const staffedBuildEt = buildFromNode.kind === "source" ? buildEnergyEt : buildEnergyEt * staffedFrac;
          const byStaffed = Math.max(
            1,
            (!storage && staffedFrac < 0.9 ? Math.round : Math.ceil)(
              staffedBuildEt / Math.max(sizedScore.outputEt, 0.1)
            )
          );
          const minNode = graph.mineralNode;
          const isMineralSite =
            Boolean(minNode) &&
            (site.forNodeId === minNode!.id ||
              (site.room === minNode!.room &&
                (site.structureType === "extractor" ||
                  (site.structureType === STRUCTURE_CONTAINER && cheb(site, minNode!) <= 1))));
          const maxBuilders =
            isMineralSite || site.structureType === STRUCTURE_ROAD || (storage && !isBatchBuild(site.structureType))
              ? 1
              : MAX_BUILDERS;
          const bTarget = covered
            ? Math.min(alive.length, maxBuilders)
            : Math.max(1, Math.min(maxBuilders, byRate, byStaffed, bySite, bySpawn));
          let buildBoost: BoostInputLocal | undefined;
          let emitBody = sizedBody;
          let emitTarget = bTarget;
          let emitScore = sizedScore;
          if (
            boostCtx &&
            !covered &&
            sizedScore.ok &&
            buildEnergyEt >= 5 &&
            remProg >= BUILD_BOOST_MIN_ENERGY &&
            remProg / Math.max(1, buildEnergyEt) >= BUILD_BOOST_MIN_TICKS
          ) {
            const plainBill = bTarget * (sizedScore.consumes.energyEt - Math.min(buildEnergyEt, sizedScore.outputEt));
            const plainOut = Math.min(buildEnergyEt, bTarget * sizedScore.outputEt);
            let bestGain = 0;
            for (const build of BUILD_BOOSTS) {
              const profile: BoostProfile = { build };
              const candBody = builderBodyFor(budget, siteDist, buildEnergyEt, walk, profile);
              if (!candBody || !hasBoostParts(boostCtx, build, candBody.work)) continue;
              const cs = scoreSpawn(candBody, walk);
              const cb = scoreBuild(candBody, siteDist, cs.arrivalTtl ?? 0, buildEnergyEt, { mineral: build });
              if (!cb.ok || cb.outputEt <= 0) continue;
              const buildMult = boostMult("build", build);
              const candTarget = Math.max(
                1,
                Math.min(maxBuilders, Math.ceil(buildEnergyEt / Math.max(cb.outputEt / buildMult, 0.1)))
              );
              const totalWork = candTarget * candBody.work;
              if (!hasBoostParts(boostCtx, build, totalWork)) continue;
              const candEnergyUsed = Math.min(buildEnergyEt, candTarget * (cb.outputEt / buildMult));
              const candBill = (candTarget * opsBodyCost(candBody)) / Math.max(1, cs.arrivalTtl ?? 1);
              const extraOut = (buildMult - 1) * candEnergyUsed + (candEnergyUsed - plainOut);
              const priced = priceBoost(
                boostCtx,
                [{ mineral: build, parts: totalWork }],
                Math.max(0, plainBill),
                candBill,
                extraOut,
                cs.arrivalTtl ?? 0,
                bTarget * sizedScore.consumes.spawnPartsEt,
                candTarget * cb.consumes.spawnPartsEt
              );
              if (!priced.worthwhile || priced.netGainEt <= bestGain + 1e-6) continue;
              if (candTarget * cb.consumes.spawnPartsEt > capexSpawnLimit) continue;
              bestGain = priced.netGainEt;
              emitBody = candBody;
              emitTarget = candTarget;
              emitScore = cb;
              buildBoost = { minerals: [build], labNodeId: boostCtx.labNodeId };
            }
          }
          if (
            emitScore.ok &&
            (covered || emitTarget * emitScore.consumes.spawnPartsEt <= capexSpawnLimit || buildBoost)
          ) {
            const crew = reusable.slice(0, emitTarget);
            const crewEt = crew.reduce(
              (sum, c) => sum + rateFor(c, buildEnergyEt),
              (emitTarget - crew.length) * emitScore.outputEt
            );
            ops.push(
              ...makeCrewedOp(
                "build",
                roomName,
                {
                  spawnNodeId: spawnNode.id,
                  supply: flow("energy", buildFromNode.id, buildEnergyEt),
                  site,
                  body: emitBody,
                  count: emitTarget,
                  walk,
                  dist: siteDist,
                  ...(buildBoost ? { boost: buildBoost } : {})
                },
                { priority: site.structureType === STRUCTURE_ROAD ? 190 : 220, replaceLead }
              )
            );
            spawnUsed += emitTarget * emitScore.consumes.spawnPartsEt;
            const draw = Math.min(crewEt, buildEnergyEt);
            if (tap) {
              const { priority, replaceLead: lead, heartbeat, inputs, kind } = tap;
              const rest = { ...inputs, supply: flow("energy", buildFromNode.id, inputs.supply.rate - buildEnergyEt) };
              ops[ops.indexOf(tap)] = makeOp(kind, roomName, rest as Inputs[typeof kind], {
                priority,
                replaceLead: lead,
                heartbeat
              }) as HaulOp;
            }
            const pays = tap ? landsAt(graph, ops, tap.inputs.toNodeId) : buildFromNode.id;
            const fromDirect = pays === ctrlNode.id ? Math.min(directCtrlEt, draw) : 0;
            directCtrlEt -= fromDirect;
            spawnResidualEt = Math.max(0, spawnResidualEt - (draw - fromDirect));
            chains.push(
              `site: ${site.structureType}@(${site.x},${site.y}) cost ${site.cost} gain ${site.gainEt.toFixed(
                2
              )} e/t (${site.why})`
            );
            chains.push(
              `build: ${emitTarget}xB(${emitBody.work}W${emitBody.carry}C) -> ${site.structureType}@(${site.x},${
                site.y
              }) ~${(emitTarget * emitScore.outputEt).toFixed(1)} p/t`
            );
          }
        }
      }
    }
  };
  // --- Road repair: an urgent road is kept before anything is built, the rest
  // waits for building to finish. ---
  const hasRepairer = creeps.some(c => c.memory.job === `repair:${roomName}`);
  const urgentRepair = graph.damagedRoads.some(r =>
    r.structureType === STRUCTURE_CONTAINER
      ? r.hits < r.hitsMax * (hasRepairer ? 0.25 : 0.15)
      : r.hits < r.hitsMax * (hasRepairer ? 0.5 : 0.3)
  );
  const planRepair = (): void => {
    const residualEnergyEt = Math.max(0, spawnResidualEt + directCtrlEt);
    const urgent = urgentRepair;
    if (hasStaffedSource && residualEnergyEt > 0.5 && graph.damagedRoads.length > 0) {
      const worst = graph.damagedRoads[0];
      const hasActiveBuild = ops.some(o => o.kind === "build");
      const hasRemoteDamage = graph.damagedRoads.some(r => r.pos.roomName !== roomName);
      const decayHitsEt = hasRemoteDamage
        ? undefined
        : (graph.roadPositions.size * ROAD_DECAY_AMOUNT) / ROAD_DECAY_TIME +
          (graph.containerPositions.size * CONTAINER_DECAY) / CONTAINER_DECAY_TIME_OWNED;
      const rBody = repairerBody(budget, decayHitsEt);
      if ((!hasActiveBuild || urgent) && rBody) {
        const rDist = Math.max(1, roomsRange(worst.pos, spawnNode));
        const rSpawn = scoreSpawn(rBody, rDist);
        const rScore = scoreRepair(rBody, rDist, rSpawn.arrivalTtl ?? 0, residualEnergyEt);
        const repairSpawnLimit = Math.max(
          0,
          maxPhysSpawn() - (upgradePlanned ? 0 : upReserveFor(residualEnergyEt - rScore.outputEt))
        );
        if (rScore.ok && rScore.consumes.spawnPartsEt <= repairSpawnLimit) {
          ops.push(
            ...makeCrewedOp(
              "repair",
              roomName,
              {
                spawnNodeId: spawnNode.id,
                supply: flow("energy", spawnNode.id, residualEnergyEt),
                body: rBody,
                count: 1,
                walk: rDist,
                dist: rDist
              },
              { priority: urgent ? 230 : 120, replaceLead: urgent ? (rSpawn.deliveryTicks ?? 0) + 10 : 0 }
            )
          );
          spawnUsed += rScore.consumes.spawnPartsEt;
          spawnResidualEt = Math.max(0, spawnResidualEt - rScore.outputEt);
          chains.push(
            `repair: 1xR(${rBody.work}W${rBody.carry}C) ${graph.damagedRoads.length} roads (worst ${Math.round(
              (worst.hits / worst.hitsMax) * 100
            )}%)`
          );
        }
      }
    }
  };
  if (urgentRepair) planRepair();
  const hasSpawnSite = graph.openSites.some(s => s.structureType === STRUCTURE_SPAWN);
  const upgradeFirstRcl8 =
    rcl === 8 && !yieldToClimbing && Boolean(storage) && bankedEt >= rclUpgradeCap && !hasSpawnSite;
  const buildFirst =
    graph.openSites.length > 0 && SINK_WORTH.build > SINK_WORTH.upgrade && !downgrading && !upgradeFirstRcl8;

  // --- Terminal sink: bridge spawnResidualEt -> ctrlNode AND combine with directCtrlEt! ---
  const ctrlDist = Math.max(1, edgeDist(graph, spawnNode.id, ctrlNode.id));
  const uBody: BodyShape | null = upgradeSizingProfile
    ? upgraderBody(budget, 15, ctrlWalk, upgradeSizingProfile)
    : upgraderBody(budget, 15, ctrlWalk);
  const ctrlUpgradeSpots = (parked = false, hauled = false, overflow = false): number => {
    let terrain: RoomTerrain | undefined;
    try {
      terrain = typeof Game !== "undefined" ? Game.map?.getRoomTerrain(ctrlNode.room) : undefined;
    } catch {
      return Infinity;
    }
    if (!terrain) return Infinity;
    const hasStores = Boolean(ctrlNode.stores?.length);
    const anchors: { x: number; y: number }[] = [];
    if (parked) {
      if (ctrlNode.link && (!hauled || hasStores)) anchors.push(ctrlNode.link.pos);
      if (ctrlNode.stores) {
        for (const s of ctrlNode.stores) anchors.push(s.pos);
      }
      if (anchors.length === 0 && !hauled && bankInReach && spawnHasStore) anchors.push(bankAt);
    }
    const storeAnchors = overflow && ctrlNode.stores ? ctrlNode.stores : [];
    let spots = 0;
    for (let dx = -3; dx <= 3; dx++) {
      for (let dy = -3; dy <= 3; dy++) {
        if (dx === 0 && dy === 0) continue;
        const x = ctrlNode.x + dx;
        const y = ctrlNode.y + dy;
        if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
        if (terrain.get(x, y) === 1) continue;
        if (graph.obstaclePositions.has(x * 50 + y)) continue;
        if (
          anchors.length > 0 &&
          !anchors.some(a => Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= 1) &&
          !storeAnchors.some(s => Math.max(Math.abs(x - s.pos.x), Math.abs(y - s.pos.y)) <= 2)
        ) {
          continue;
        }
        spots++;
      }
    }
    return Math.max(1, spots - (anchors.length > 0 && hauled ? 1 : 0));
  };
  const upSpots = ctrlUpgradeSpots();
  let expectedCpEt = 0;
  let upgradeSpawnDrawEt = 0;
  const upgradeBoostRef: { value?: { mineral: ResourceConstant; labNodeId: string } } = {};

  /** The pile at the controller is supply: it covers a horizon of what is burnt there. */
  const covers = (horizon: number, burn: number): boolean =>
    ctrlNode.bufferedEnergy > 0 && ctrlNode.bufferedEnergy >= burn * horizon;

  const mineralActive = (): boolean => ops.some(op => op.kind === "mineMineral" && op.target > 0 && !op.retiring);

  const parkedUpBodyEt = (availAtCtrl: number, partsLeft: number, linkOnly: boolean): number => {
    if (!uBody) return 0;
    const uSpawn = scoreSpawn(uBody, ctrlWalk);
    const single = scoreUpgrade(uBody, 0, uSpawn.arrivalTtl ?? 0, 100);
    if (!single.ok || single.cpEt <= 0) return 0;
    const spots = ctrlUpgradeSpots(true, !linkOnly);
    const upCap = Math.max(
      1,
      Math.min(spots, Math.floor(Math.max(0, partsLeft) / Math.max(single.consumes.spawnPartsEt, 0.001)))
    );
    const upPlan = planUpgraders(availAtCtrl, budget, 0, ctrlWalk, upCap, linkOnly);
    if (upPlan) return upPlan.count * (upPlan.each.consumes.energyEt - upPlan.each.cpEt);
    const upWanted = Math.max(1, Math.min(Math.ceil(availAtCtrl / single.cpEt), upCap));
    return upWanted * (single.consumes.energyEt - single.cpEt);
  };

  const planUpgrade = (): void => {
    upgradePlanned = true;
    if (yieldToClimbing || !uBody || (spawnResidualEt <= 0.5 && directCtrlEt <= 0.5)) return;
    const upFloor = upReserveFor(spawnResidualEt + directCtrlEt);
    const physLeft = Math.max(maxPhysSpawn(), upFloor);
    const spareSpawn = rcl === 8 ? physLeft : Math.max(0, spawnCapPartsEt - spawnUsed);
    const maxUpgraders = (spare: number, single: { consumes: { spawnPartsEt: number } }, spots = upSpots): number =>
      Math.max(1, Math.min(spots, Math.floor(Math.max(0, spare) / Math.max(single.consumes.spawnPartsEt, 0.001))));

    const uSpawnDirect = scoreSpawn(uBody, ctrlWalk);
    const singleDirect = scoreUpgrade(uBody, ctrlDist, uSpawnDirect.arrivalTtl ?? 0, 100);
    const singleParked = scoreUpgrade(uBody, 0, uSpawnDirect.arrivalTtl ?? 0, 100);

    // Evaluate bridging spawnResidualEt -> ctrlNode via haul(spawn->ctrl).
    // (When directCtrlEt > 0, upgraders MUST stay parked at ctrlNode!)
    let bridgeHaulLeg: ScoredLeg | null = null;
    let bridgeTopUp: ScoredLeg | null = null;
    let bridgeNet = -Infinity;
    const existingCtrlLinkInEt = ctrlLinkInflowEt();
    const ctrlLinkTotalCapEt = existingCtrlLinkInEt > 0 ? ctrlLinkSharedCapEt : ctrlLinkMaxDrainEt;
    const spawnLinkRemEt = Math.max(0, ctrlLinkTotalCapEt - existingCtrlLinkInEt);
    const ctrlHasHaulIn = ops.some(op => isHaulLike(op) && op.inputs.toNodeId === ctrlNode.id);
    const ctrlLinkEmpty = Boolean(ctrlNode.link) && ctrlNode.bufferedEnergy <= 0 && !ctrlHasHaulIn && bankedEt <= 0;
    const ctrlSpotsFor = (availAtCtrl: number, hauled: boolean, linkFed: boolean): number => {
      const innerSpots = ctrlUpgradeSpots(true, hauled);
      if (!linkFed && hauled && bankedEt > 0 && innerSpots > 1 && availAtCtrl > innerSpots * singleParked.cpEt) {
        return ctrlUpgradeSpots(true, hauled, true);
      }
      return innerSpots;
    };
    const bridgeReserveEt =
      mineralActive() && !bankInReach && spawnResidualEt > 0.5 && singleParked.ok && singleParked.cpEt > 0
        ? parkedUpBodyEt(Math.min(rclUpgradeCap, directCtrlEt + spawnResidualEt), spareSpawn, false)
        : 0;
    const bridgeBudgetEt = Math.max(0, spawnResidualEt - bridgeReserveEt);
    if (!bankInReach && bridgeBudgetEt > 0.5 && singleParked.ok && singleParked.cpEt > 0) {
      const allowBridgeLink = spawnCanFeedCtrlLink && spawnLinkRemEt > 0.5;
      const upPartsPerCp = singleParked.consumes.spawnPartsEt / Math.max(singleParked.cpEt, 0.1);
      const netAtCtrl = (outputEt: number, bodyCostEt: number, spawnPartsEt: number, linkOnly: boolean): number => {
        const availAtCtrl = Math.min(rclUpgradeCap, directCtrlEt + Math.max(0, outputEt - bodyCostEt));
        const linkFed = Boolean(ctrlNode.link) && (existingCtrlLinkInEt > 0 || linkOnly);
        const upCap = maxUpgraders(
          spareSpawn - spawnPartsEt,
          singleParked,
          ctrlSpotsFor(availAtCtrl, !linkOnly, linkFed)
        );
        const upPlan = planUpgraders(availAtCtrl, budget, 0, ctrlWalk, upCap, linkOnly);
        if (upPlan) return upPlan.net;
        const upWanted = Math.max(1, Math.min(Math.ceil(availAtCtrl / singleParked.cpEt), upCap));
        const upCost = singleParked.consumes.energyEt - singleParked.cpEt;
        return Math.min(availAtCtrl, upWanted * singleParked.cpEt) - upWanted * upCost;
      };
      const bridgeCands: { leg: ScoredLeg; top: ScoredLeg | null; net: number }[] = [];
      const pushCand = (leg: ScoredLeg, top: ScoredLeg | null): void => {
        const linkOnly =
          ctrlLinkEmpty && leg.kind === "link" && !top && (existingCtrlLinkInEt > 0 || directCtrlEt <= 0.5);
        const cpuPrice = uBody.work === 15 ? CPU_PRICE : 0;
        const bridgeCpu = leg.cpuPerTick + (top?.cpuPerTick ?? 0);
        bridgeCands.push({
          leg,
          top,
          net:
            netAtCtrl(
              leg.outputEt + (top?.outputEt ?? 0),
              top ? top.bodyCostEt : leg.bodyCostEt,
              top ? top.spawnPartsEt : leg.spawnPartsEt,
              linkOnly
            ) -
            cpuPrice * bridgeCpu
        });
      };
      const bridgeLegs = (flowEt: number, allowLink: boolean): ScoredLeg[] =>
        scoreEnergyLegs(spawnNode, ctrlNode, flowEt, spareSpawn, allowLink, 0);
      const legFor = (kind: ScoredLeg["kind"], flowEt: number, allowLink: boolean): ScoredLeg | undefined =>
        bridgeLegs(flowEt, allowLink).find(l => l.kind === kind);
      // Carry no more than the spawn can staff at both ends of the bridge.
      const sized = (sample: ScoredLeg, flowEt: number, partsLeft: number): number => {
        const linkOnlySample =
          ctrlLinkEmpty && sample.kind === "link" && (existingCtrlLinkInEt > 0 || directCtrlEt <= 0.5);
        const linkFedSample = Boolean(ctrlNode.link) && (existingCtrlLinkInEt > 0 || sample.kind === "link");
        const spots = ctrlSpotsFor(Math.min(rclUpgradeCap, directCtrlEt + flowEt), !linkOnlySample, linkFedSample);
        const upCap = maxUpgraders(partsLeft, singleParked, spots);
        const upCapRate =
          uBody.work === 15 && (upCap === 1 || budget >= 5000 || linkOnlySample)
            ? uBody.work * UPGRADE_POWER
            : singleParked.cpEt;
        return Math.min(
          flowEt,
          Math.max(SOURCE_RATE, partsLeft / (sample.spawnPartsEt / sample.outputEt + upPartsPerCp)),
          Math.max(1, (rclUpgradeCap - directCtrlEt) / (sample.kind === "link" ? 0.97 : 1)),
          Math.max(1, (upCap * upCapRate - directCtrlEt) / (sample.kind === "link" ? 0.97 : 1))
        );
      };
      for (const sample of bridgeLegs(Math.min(bridgeBudgetEt, SOURCE_RATE), allowBridgeLink)) {
        const targetFlow = sized(sample, bridgeBudgetEt, spareSpawn);
        const leg = legFor(
          sample.kind,
          sample.kind === "link" ? Math.min(targetFlow, spawnLinkRemEt) : targetFlow,
          allowBridgeLink
        );
        if (!leg) continue;
        pushCand(leg, null);
        if (leg.kind !== "link") continue;
        const sent = Math.min(leg.flow, LINK_CAPACITY / Math.max(1, leg.linkRange ?? 1), spawnLinkRemEt);
        const left = Math.min(bridgeBudgetEt - sent, rclUpgradeCap - directCtrlEt - leg.outputEt);
        if (left <= 0.5) continue;
        for (const topSample of bridgeLegs(Math.min(left, SOURCE_RATE), false)) {
          const top = legFor(
            topSample.kind,
            sized(topSample, left, Math.max(0, spareSpawn - leg.outputEt * upPartsPerCp)),
            false
          );
          if (!top) continue;
          pushCand(leg, top);
          if (top.count > 1) {
            const trim = legFor(topSample.kind, Math.min(left, (top.count - 1) * top.eachOutputEt), false);
            if (trim) pushCand(leg, trim);
          }
        }
      }
      for (const { leg, top, net } of bridgeCands) {
        const wire = leg.kind === "link" && !top;
        const parts = leg.spawnPartsEt + (top?.spawnPartsEt ?? 0);
        const held = (bridgeHaulLeg?.spawnPartsEt ?? 0) + (bridgeTopUp?.spawnPartsEt ?? 0);
        const margin = wire ? 0.01 : bridgeHaulLeg?.kind === "link" && leg.kind !== "link" ? 0.5 : 0.05;
        const beats =
          !bridgeHaulLeg ||
          net > bridgeNet + margin ||
          (wire &&
            !bridgeTopUp &&
            net >= bridgeNet - 0.5 &&
            leg.cpuPerTick < bridgeHaulLeg.cpuPerTick &&
            parts <= held) ||
          (wire && Math.abs(net - bridgeNet) <= 0.01 && leg.cpuPerTick < bridgeHaulLeg.cpuPerTick) ||
          (Math.abs(net - bridgeNet) <= 0.1 && parts < held - 0.0005);
        if (beats) {
          bridgeHaulLeg = leg;
          bridgeTopUp = top;
          bridgeNet = net;
        }
      }
    }

    // Compare against direct-walk upgraders ONLY when nothing is delivered directly to ctrl.
    let directNet = -Infinity;
    let direct: ReturnType<typeof planUpgraders> = null;
    if (directCtrlEt <= 0.5 && singleDirect.ok && singleDirect.cpEt > 0) {
      const cappedRes = Math.min(rclUpgradeCap, spawnResidualEt);
      const bridgeHauled = bridgeHaulLeg !== null && (bridgeHaulLeg.kind !== "link" || Boolean(bridgeTopUp));
      const bridgeLinkFed =
        Boolean(ctrlNode.link) && (existingCtrlLinkInEt > 0 || (bridgeHaulLeg?.kind === "link" && !bridgeTopUp));
      const directSpots =
        bridgeHaulLeg !== null && (ctrlNode.stores?.length || ctrlNode.link)
          ? ctrlSpotsFor(cappedRes, bridgeHauled, bridgeLinkFed)
          : upSpots;
      const best = planUpgraders(
        cappedRes,
        budget,
        ctrlDist,
        ctrlWalk,
        maxUpgraders(spareSpawn, singleDirect, directSpots)
      );
      if (best) {
        direct = best;
        directNet = best.net;
      }
    }

    // A haul straight into the controller buys nobody while the pile there covers it.
    const burnNow = sinkBurn(graph, ops);
    const coveredSrcIds = new Set<string>();
    for (const [at, op] of ops.entries()) {
      if (!isHaulLike(op) || op.inputs.toNodeId !== ctrlNode.id || op.inputs.supply.at === spawnNode.id) continue;
      if (!covers(haulHorizon(op.inputs.crew.body, op.inputs.dist), burnNow)) continue;
      const living = countOpStaff(creeps, op.id, op.replaceLead);
      if (living >= op.target) continue;
      if (living === 0) coveredSrcIds.add(op.inputs.supply.at);
      replaceOp(
        ops,
        at,
        op.id,
        rehireHaul(op, roomName, {
          count: living,
          tiles: op.kind === "roadHaul" ? op.inputs.tiles : 0,
          swampTiles: op.kind === "roadHaul" ? op.inputs.swampTiles : undefined
        })
      );
    }
    for (const srcId of coveredSrcIds) {
      if (ops.some(o => isHaulLike(o) && fromNodeOf(o) === srcId && o.target > 0)) continue;
      if (ops.some(o => o.kind === "link" && o.inputs.supply.at === srcId)) continue;
      const mineAt = ops.findIndex(o => o.kind === "mine" && o.inputs.sourceNodeId === srcId);
      if (mineAt < 0) continue;
      const mineOp = ops[mineAt] as OpOf<"mine">;
      if (mineOp.inputs.handTo) continue;
      const living = countOpStaff(creeps, mineOp.id, mineOp.replaceLead);
      if (living >= mineOp.target) continue;
      const oldSpawn = ops.find(o => o.id === `spawn:${mineOp.id}`) as OpOf<"spawn"> | undefined;
      const { crew, ...mineInputs } = mineOp.inputs;
      const pair = makeCrewedOp(
        "mine",
        roomName,
        {
          ...mineInputs,
          body: crew.body,
          count: living,
          walk: crew.walk,
          spawnNodeId: crew.spawnNodeId,
          ...(oldSpawn?.inputs.posts ? { posts: oldSpawn.inputs.posts } : {})
        },
        { priority: mineOp.priority, replaceLead: mineOp.replaceLead }
      );
      if (oldSpawn) {
        spawnUsed -= oldSpawn.score.spawnPartsEt - pair[0].score.spawnPartsEt;
        totalBodyEnergyEt -= oldSpawn.score.energyEt - pair[0].score.energyEt;
      }
      totalMinedEt -= rateOf(mineOp.score, "energy") - rateOf(pair[1].score, "energy");
      replaceOp(ops, mineAt, mineOp.id, pair);
    }

    const emitUpgrade = (
      supplyAt: string,
      supplyRate: number,
      body: BodyShape,
      count: number,
      dist: number,
      eachCap: number,
      each: { cpEt: number; consumes: { spawnPartsEt: number; energyEt: number } },
      maxSpawn: number,
      label: string
    ): void => {
      const buildBurst = ops.reduce(
        (sum, op) => (op.kind === "spawn" && op.inputs.forId.startsWith("build:") ? sum + op.score.spawnPartsEt : sum),
        0
      );
      const fitCount =
        count * each.consumes.spawnPartsEt <= maxSpawn
          ? count
          : maxSpawn + buildBurst >= each.consumes.spawnPartsEt
          ? Math.max(1, Math.floor(maxSpawn / Math.max(each.consumes.spawnPartsEt, 0.001)))
          : 0;
      if (fitCount <= 0) return;
      const cpRate = Math.min(supplyRate, fitCount * each.cpEt);
      const uSpawnLoad = fitCount * each.consumes.spawnPartsEt;
      const boost = upgradeBoostRef.value;
      const emitBody =
        boost?.mineral === "GH" && body.work > 1 && body.work % 2 === 1
          ? upgraderBody(budget, body.work, ctrlWalk, { upgrade: "GH" }) ?? body
          : body;
      const leadTicks = scoreSpawn(emitBody, Math.max(ctrlWalk, maxWalkTo(graph, ctrlNode.id))).deliveryTicks ?? 0;
      ops.push(
        ...makeCrewedOp(
          "upgrade",
          roomName,
          {
            spawnNodeId: spawnNode.id,
            supply: flow("energy", supplyAt, supplyRate),
            controllerNodeId: ctrlNode.id,
            body: emitBody,
            count: fitCount,
            walk: ctrlWalk,
            dist,
            eachCap,
            ...(boost ? { boost } : {})
          },
          { priority: 100, replaceLead: leadTicks + 10 }
        )
      );
      spawnUsed += uSpawnLoad;
      expectedCpEt = cpRate;
      chains.push(`${label} => ${cpRate.toFixed(1)} cp/t`);
    };

    const useBridge = bridgeHaulLeg !== null && (directCtrlEt > 0.5 || bridgeNet > directNet);

    if ((useBridge || directCtrlEt > 0.5) && singleParked.ok && singleParked.cpEt > 0) {
      let bridgedEt = 0;
      let usedByBridgeSpawn = 0;
      let bridgeSpawnDrawEt = 0;
      if (useBridge && bridgeHaulLeg) {
        const haulLeg: ScoredLeg | null = bridgeHaulLeg.kind === "link" ? bridgeTopUp : bridgeHaulLeg;
        const maxBridgeEt = Math.min(bridgeBudgetEt, Math.max(0, rclUpgradeCap - directCtrlEt));
        let haulResidualEt = maxBridgeEt;
        let wireSentEt = 0;
        let haulDrawEt = 0;
        if (bridgeHaulLeg.kind === "link") {
          const sent = bridgeTopUp
            ? Math.min(bridgeHaulLeg.flow, LINK_CAPACITY / Math.max(1, bridgeHaulLeg.linkRange ?? 1), spawnLinkRemEt)
            : Math.min(bridgeHaulLeg.flow, spawnLinkRemEt);
          pushLink(flow("energy", spawnNode.id, sent), ctrlNode.id, bridgeHaulLeg.linkRange ?? 1, 200);
          bridgedEt = bridgeHaulLeg.outputEt;
          wireSentEt = sent;
          haulResidualEt = Math.max(0, Math.min(bridgeBudgetEt - sent, rclUpgradeCap - directCtrlEt - bridgedEt));
          chains.push(
            `bridge(WIRE): link(r=${String(bridgeHaulLeg.linkRange)}) -> ctrl => ${bridgedEt.toFixed(1)} e/t`
          );
        }
        if (haulLeg) {
          const wiredEt = bridgedEt;
          const chKind = haulLeg.kind === "roadHaul" ? "roadHaul" : "haul";
          const perHauler = haulLeg.outputEt / haulLeg.count;
          const staffedHaulEt = Math.max(0, staffedSpawnDeliveredEt - wireSentEt);
          const maxChByStaffed = Math.ceil(Math.max(staffedHaulEt, perHauler) / Math.max(perHauler, 0.1));
          const chTarget = Math.max(1, Math.min(haulLeg.count, maxChByStaffed));
          const each = haulRate(haulLeg.body.carry, haulLeg.dist);
          const chOut = Math.min(haulResidualEt, chTarget * perHauler);
          const chSpawn = chTarget * (haulLeg.spawnPartsEt / haulLeg.count);
          if (chSpawn <= physLeft) {
            const burn = sinkBurn(graph, ops);
            const covered = covers(haulHorizon(haulLeg.body, haulLeg.dist), Math.max(0, burn - wiredEt));
            const topNeed =
              haulLeg === bridgeTopUp && ctrlNode.link
                ? Math.max(burn > 0 ? 1 : 0, burn - staffedDirectCtrlEt - wiredEt)
                : burn - staffedDirectCtrlEt - wiredEt;
            const bought = covered ? 0 : Math.min(chTarget, Math.ceil(Math.max(0, topNeed) / each));
            if (bought > 0) {
              pushHaul(
                chKind,
                {
                  supply: flow("energy", spawnNode.id, haulResidualEt),
                  toNodeId: ctrlNode.id,
                  body: haulLeg.body,
                  count: bought,
                  walk: haulLeg.walk,
                  dist: haulLeg.dist,
                  ...(haulLeg.boost ? { boost: haulLeg.boost } : {})
                },
                haulLeg.tiles,
                200,
                haulLeg.deliveryTicks,
                haulLeg.swampTiles
              );
            }
            bridgedEt = wiredEt + Math.max(0, chOut - chTarget * (haulLeg.bodyCostEt / haulLeg.count));
            haulDrawEt = chOut;
            usedByBridgeSpawn = chSpawn;
            spawnUsed += chSpawn * (bought / chTarget);
            chains.push(
              `bridge: ${bought}/${chTarget}xH(${haulLeg.body.carry}C @ d=${ctrlDist.toFixed(
                0
              )}) -> ctrl => ${chOut.toFixed(1)} e/t`
            );
          }
        }
        bridgeSpawnDrawEt = wireSentEt + haulDrawEt;
      }

      const combinedCtrlEt = Math.min(rclUpgradeCap, directCtrlEt + bridgedEt);
      const staffedCtrlTotalEt = Math.min(
        rclUpgradeCap,
        staffedDirectCtrlEt +
          (useBridge && bridgeHaulLeg ? Math.max(0, Math.min(staffedSpawnDeliveredEt, bridgedEt)) : 0)
      );
      const bridgeIsLinkOnly = !useBridge || (bridgeHaulLeg?.kind === "link" && !bridgeTopUp);
      const ctrlLinkOnly = ctrlLinkEmpty && bridgeIsLinkOnly && ctrlLinkInflowEt() > 0;
      const ctrlHauled =
        (useBridge && bridgeHaulLeg?.kind !== "link") ||
        Boolean(bridgeTopUp) ||
        ctrlHasHaulIn ||
        (directCtrlEt > 0.5 && !ctrlNode.link);
      const ctrlLinkFed =
        Boolean(ctrlNode.link) &&
        (existingCtrlLinkInEt > 0 || (useBridge && bridgeHaulLeg?.kind === "link" && !bridgeTopUp));
      const parkedSpots = ctrlSpotsFor(combinedCtrlEt, ctrlHauled, ctrlLinkFed);
      const upCap = maxUpgraders(spareSpawn - usedByBridgeSpawn, singleParked, parkedSpots);
      const best = planUpgraders(combinedCtrlEt, budget, 0, ctrlWalk, upCap, ctrlLinkOnly);
      const fitBody = best?.body ?? uBody;
      const fit = best?.each ?? singleParked;
      const upMaxByStaffed = Math.max(1, Math.ceil(Math.max(staffedCtrlTotalEt, fit.cpEt) / fit.cpEt));
      const upTarget = Math.min(best?.count ?? 1, upMaxByStaffed, parkedSpots);
      emitUpgrade(
        ctrlNode.id,
        combinedCtrlEt,
        fitBody,
        upTarget,
        0,
        best ? combinedCtrlEt / best.count : 100,
        fit,
        Math.max(0, physLeft - usedByBridgeSpawn),
        `sink(parked): ${upTarget}xU(${fitBody.work}W${fitBody.carry}C @ ctrl)`
      );
      if (expectedCpEt > 0) upgradeSpawnDrawEt = Math.min(spawnResidualEt, bridgeSpawnDrawEt);
    } else if (direct) {
      const { body: dBody, each } = direct;
      const cappedRes = Math.min(rclUpgradeCap, spawnResidualEt);
      const maxByStaffed = Math.ceil(Math.max(staffedSpawnDeliveredEt, each.cpEt) / each.cpEt);
      const wanted = Math.max(1, Math.min(direct.count, maxByStaffed, upSpots));
      emitUpgrade(
        spawnNode.id,
        cappedRes,
        dBody,
        wanted,
        ctrlDist,
        cappedRes / direct.count,
        each,
        physLeft,
        `sink: ${wanted}xU(${dBody.work}W${dBody.carry}C @ d=${ctrlDist.toFixed(0)})`
      );
      upgradeSpawnDrawEt = expectedCpEt;
    }
  };

  const burnable = (): number => Math.min(rclUpgradeCap, spawnResidualEt + directCtrlEt);

  const boostsHeld: Record<string, number> = {};
  for (const good of ALL_BOOSTS) boostsHeld[good] = oreStock(good);
  const boostDemand = (): BoostDemand => {
    let builderWork = 0;
    let minerSources = 0;
    let minerSourceRate = SOURCE_RATE;
    let haulerCarry = 0;
    let haulerMove = 0;
    let roadedCount = 0;
    let haulCount = 0;
    let hunterAttack = 0;
    let hunterGainEt = 0;
    let hunterHeal = 0;
    let hunterHealGainEt = 0;
    const countedHuntRooms = new Set<string>();
    for (const op of ops) {
      if (op.retiring) continue;
      if (op.kind === "mine") {
        minerSources += Math.max(1, op.target);
        if (op.inputs.sourceRate > minerSourceRate) minerSourceRate = op.inputs.sourceRate;
      } else if (isHaulLike(op) && op.inputs.dist >= HAUL_BOOST_MIN_DIST) {
        const count = Math.max(0, op.target);
        if (count > 0) {
          haulerCarry += count * op.body.carry;
          haulerMove += count * op.body.move;
          haulCount += count;
          if (op.kind === "roadHaul") roadedCount += count;
        }
      } else if (op.kind === "hunt") {
        countedHuntRooms.add(op.inputs.room);
        hunterAttack += Math.max(0, op.target) * (op.body.attack ?? 0);
        const den = graph.dens?.[op.inputs.room];
        if (den && den.sources > 0 && !hunterBody(budget, den.sources, den.lap)) {
          hunterGainEt += op.inputs.lairs * KEEPER_SOURCE_RATE;
        }
        if (den && den.sources > 0 && op.inputs.lairs >= 4) {
          const lap = Math.max(den.mineralLap ?? 0, den.lap + 40);
          const plain = hunterBody(budget, op.inputs.lairs, lap);
          if (plain && (plain.heal ?? 0) > 0) {
            const walkLap = Math.max(lap, 1.1 * lap);
            const plainKeep = Math.min(1, SOURCE_REGEN_TICKS / huntCycleTicks(plain, {}, op.inputs.lairs, walkLap));
            const loKeep = Math.min(
              1,
              SOURCE_REGEN_TICKS / huntCycleTicks(plain, { heal: "LO" }, op.inputs.lairs, walkLap)
            );
            if (plainKeep < 1 && loKeep > plainKeep) {
              hunterHeal += Math.max(1, op.target) * (plain.heal ?? 0);
              hunterHealGainEt += den.sources * KEEPER_SOURCE_RATE * (loKeep - plainKeep);
            }
          }
        }
      } else if (op.kind === "build") {
        builderWork += Math.max(0, op.target) * op.body.work;
      }
    }
    for (const [skRoom, den] of Object.entries(graph.dens ?? {})) {
      if (countedHuntRooms.has(skRoom) || den.sources <= 0 || hunterBody(budget, den.sources, den.lap)) continue;
      const cand = ATTACK_BOOSTS.map(a => hunterBody(budget, den.sources, den.lap, { attack: a })).find(Boolean);
      if (cand?.attack) {
        countedHuntRooms.add(skRoom);
        hunterAttack += cand.attack;
        hunterGainEt += den.sources * KEEPER_SOURCE_RATE;
      }
    }
    if (labCount >= 3 && terminalNode?.terminal) {
      const world = typeof Memory !== "undefined" ? Memory.opsWorld : undefined;
      for (const skNeed of huntBoostNeeds(roomName)) {
        if (countedHuntRooms.has(skNeed.room) || skNeed.options.length === 0) continue;
        const opt = skNeed.options.find(o => o.resource === "UH") ?? skNeed.options[0];
        const parts = Math.ceil(opt.amount / (2 * BOOST_MINERAL_PER_PART));
        const srcCount = world
          ? Object.values(world).filter(o => o.kind === "source" && o.room === skNeed.room).length
          : 3;
        if (parts > 0 && srcCount > 0) {
          countedHuntRooms.add(skNeed.room);
          hunterAttack += parts;
          hunterGainEt += srcCount * KEEPER_SOURCE_RATE;
        }
      }
    }
    const siteEnergy = graph.openSites.reduce(
      (sum, s) => (s.structureType === STRUCTURE_ROAD ? sum : sum + Math.max(0, s.progressTotal - s.progress)),
      0
    );
    if (builderWork === 0 && siteEnergy >= BUILD_BOOST_MIN_ENERGY) {
      const priorBuild = prior?.ops.find((o): o is OpOf<"build"> => o.kind === "build" && !o.retiring);
      if (priorBuild) builderWork = Math.max(0, priorBuild.target) * priorBuild.body.work;
    }
    const includeBuilder = builderWork > 0 && siteEnergy >= BUILD_BOOST_MIN_ENERGY;
    const builderDuty = includeBuilder
      ? Math.min(1, siteEnergy / Math.max(1, builderWork * BUILD_POWER * BOOST_CYCLE))
      : 0;
    const upgraderWork = burnable();
    const ghFirst =
      labCount < 6 &&
      spawnTickWorth === 0 &&
      upgraderWork >= 5 &&
      !UPGRADE_BOOSTS.some(r => (boostsHeld[r] ?? 0) >= BOOST_MINERAL_PER_PART * (uBody?.work ?? 14));
    return {
      upgraderWork,
      ...(includeBuilder ? { builderWork, builderDuty } : {}),
      ...(!ghFirst && minerSources > 0 ? { minerSources, minerSourceRate } : {}),
      ...(!ghFirst && haulerCarry > 0 ? { haulerCarry } : {}),
      ...(!ghFirst && haulerMove > 0 ? { haulerMove } : {}),
      ...(!ghFirst && haulCount > 0 && roadedCount * 2 > haulCount ? { haulerRoaded: true } : {}),
      ...(hunterAttack > 0 ? { hunterAttack, hunterGainEt } : {}),
      ...(hunterHeal > 0 ? { hunterHeal, hunterHealGainEt } : {}),
      ...(spawnTickWorth > 0 ? { spawnTickWorth } : {})
    };
  };
  const roomBoostDemand = labNode ? boostDemand() : {};
  const ownUses = labNode ? roleBoostUses(roomBoostDemand, boostsHeld) : {};
  const tender = labNode && labTenderBody(budget, labCount);
  const tenderHire = labNode && tender && scoreSpawn(tender, walkTo(graph, labNode.id));
  const labState = (() => {
    if (!labNode || !tender || !tenderHire) return null;
    const crew = graph.rooms[roomName].creeps.filter(c => c.memory.job === `react:${labNode.id}`);
    const world = labWorld(labNode, crew);
    if (!world) return null;
    const held = totalStock(world);
    const owned = { ...held };
    for (const good of Object.keys(storage?.store ?? {}) as ResourceConstant[]) {
      owned[good] = (owned[good] || 0) + (storage?.store[good] ?? 0);
    }
    const before = prior?.ops.find((op): op is OpOf<"react"> => op.kind === "react" && !op.retiring);
    const { energyEt } = scoreReact(tender, tenderHire.arrivalTtl ?? 0, 1).consumes;
    const hire = crew.length > 0 ? 0 : opsBodyCost(tender);
    const target = before?.inputs.goal?.target;
    const localMineralCover = (() => {
      const minNode = graph.mineralNode;
      const ore = minNode?.mineral;
      if (!minNode?.extractor || !ore || ore.mineralAmount <= 0 || !storage || !hasStaffedSource) return null;
      const activeOp = prior?.ops.find(
        (op): op is OpOf<"mineMineral"> =>
          op.kind === "mineMineral" && !op.retiring && op.inputs.mineralNodeId === minNode.id
      );
      let rate = activeOp?.inputs.mineralRate ?? 0;
      if (rate <= 0) {
        const desk = terminalNode && minNode.edges[terminalNode.id] ? terminalNode : null;
        const deskFree = desk?.terminal?.store.getFreeCapacity() ?? 0;
        const to = desk && deskFree >= MINERAL_ROOM ? desk : spawnNode;
        const room = to === desk ? deskFree : storageFree;
        const dist = edgeDist(graph, minNode.id, to.id) + 1;
        const started = ore.mineralAmount < (MINERAL_DENSITY[ore.density] ?? 0);
        if (room < MINERAL_ROOM || !Number.isFinite(dist) || (oreStock(ore.mineralType) >= ORE_CAP && !started)) {
          return null;
        }
        const walk = walkTo(graph, minNode.id);
        const worth = Math.max(effectiveWorth(ore.mineralType, market), usualWorth(ore.mineralType, market), 1);
        const minerCrew = mineralCrewOf(1, budget, dist, walk, worth, ore.mineralAmount);
        rate = minerCrew?.rate ?? 0;
      }
      const cover = Math.min(Math.floor(ore.mineralAmount), Math.floor(rate * BOOST_CYCLE));
      return cover > 0 ? { resource: ore.mineralType, amount: cover } : null;
    })();
    const shopOwned = localMineralCover
      ? { ...owned, [localMineralCover.resource]: (owned[localMineralCover.resource] || 0) + localMineralCover.amount }
      : owned;
    const planned =
      market && hasStaffedSource ? bestBoostPlan(labCount, roomBoostDemand, boostsHeld, shopOwned, market) : null;
    const shopped = planned?.best
      ? { target: planned.best.target, list: planned.best.list }
      : market && hasStaffedSource
      ? shopForBoost(labCount, ownUses, shopOwned, market)
      : null;
    const best = planned?.best;
    /** Energy a tick that buys the raw goods the labs can use up. */
    const rawsEt = best
      ? (Math.min(best.units, (best.units * BOOST_CYCLE) / best.labTicks) / BOOST_CYCLE) *
        (planned!.uses[best.target].worth - best.list.gain)
      : 0;
    const wants = { ...shopped?.list.needs, ...ownUses };
    const choice = chooseGoal(labCount, held, owned, energyEt, hire, market, target, wants);
    return {
      labCount,
      held,
      owned,
      shopOwned,
      localMineralCover,
      energyEt,
      hire,
      target,
      choice,
      reserved: wants,
      shopped,
      rawsEt
    };
  })();
  const shopping = labState?.shopped?.list ?? null;
  /** What our own creeps want, and the raw goods it is made of. */
  const reserved = labState?.reserved ?? {};
  const labChoice = labState?.choice ?? null;
  const computeBoostState = (skipBuildBoostIds?: Set<string>) => {
    if (!labNode || !terminalNode || labCount < 1 || !labState) return null;
    const goal = labState.choice?.goal;
    const inWork = (r: string): number => inWorkFor(goal, labState.owned, r);
    const labs = labNode.labs ?? [];
    const labEnergy = labs.reduce((s, l) => s + (l.store[RESOURCE_ENERGY] ?? 0), 0);
    const deskEnergy = terminalNode.terminal?.store[RESOURCE_ENERGY] ?? 0;
    const totalEnergy = labEnergy + deskEnergy + (storage?.store[RESOURCE_ENERGY] ?? 0);
    const upgradeJobId = `upgrade:${ctrlNode.id}`;
    const eligibleUpWork = graph.rooms[roomName].creeps
      .filter(
        c =>
          c.memory.job === upgradeJobId &&
          (c.spawning || (c.ticksToLive ?? 0) > BOOST_MIN_TTL + boostWalkLoss(c, labNode))
      )
      .map(c => {
        const w = unboostedPartsOf(c, WORK);
        const active = c.spawning ? c.body.filter(p => p.type === WORK).length : c.getActiveBodyparts(WORK);
        return w >= Math.min(active, 2) ? w : 0;
      })
      .filter(w => w > 0);
    const needUpWork =
      eligibleUpWork.length > 0 && uBody ? Math.min(uBody.work, Math.min(...eligibleUpWork)) : uBody?.work ?? 0;
    const upgradeMineral =
      uBody && needUpWork > 0 && totalEnergy >= BOOST_ENERGY_PER_PART * needUpWork
        ? UPGRADE_BOOSTS.find(r => (labState.owned[r] ?? 0) - inWork(r) >= BOOST_MINERAL_PER_PART * needUpWork)
        : undefined;
    const boostJobs = new Map<string, { id: string; minerals: ResourceConstant[]; priority: number }>();
    const addJob = (id: string, boost: BoostInputLocal | undefined, priority: number): void => {
      const minerals = boostMineralsOf(boost);
      if (minerals.length === 0 || boostJobs.has(id)) return;
      boostJobs.set(id, { id, minerals, priority });
    };
    const unboostedBuilds = new Set<string>(skipBuildBoostIds);
    for (const op of ops) {
      if (op.retiring || op.kind === "react") continue;
      const opBoost = (op.inputs as { boost?: BoostInputLocal }).boost;
      if (op.kind === "build" && !opBoost) unboostedBuilds.add(op.id);
      if (opBoost) addJob(op.id, opBoost, op.priority);
    }
    if (upgradeMineral) addJob(`upgrade:${ctrlNode.id}`, { mineral: upgradeMineral }, 100);
    for (const op of prior?.ops ?? []) {
      if (op.retiring) continue;
      if (
        op.kind !== "build" &&
        !(isHaulLike(op) && op.inputs.toNodeId === ctrlNode.id && op.inputs.supply.at === spawnNode.id)
      ) {
        continue;
      }
      if (op.kind === "build" && unboostedBuilds.has(op.id)) continue;
      const opBoost = (op.inputs as { boost?: BoostInputLocal }).boost;
      if (opBoost) addJob(op.id, opBoost, op.priority);
    }
    const candidates: {
      creep: Creep;
      job: { id: string; minerals: ResourceConstant[]; priority: number };
      mineral: ResourceConstant;
      parts: number;
    }[] = [];
    for (const creep of graph.rooms[roomName].creeps) {
      const job = creep.memory.job ? boostJobs.get(creep.memory.job) : undefined;
      if (!job || (!creep.spawning && (creep.ticksToLive ?? 0) <= BOOST_MIN_TTL + boostWalkLoss(creep, labNode))) {
        continue;
      }
      const next = nextBoostForCreep(creep, job.minerals);
      if (!next) continue;
      if (next.mineral === "GH" && next.parts < 2) continue;
      if ((labState.owned[next.mineral] ?? 0) - inWork(next.mineral) < BOOST_MINERAL_PER_PART * next.parts) continue;
      if (totalEnergy < BOOST_ENERGY_PER_PART * next.parts) continue;
      candidates.push({ creep, job, mineral: next.mineral, parts: next.parts });
    }
    if (candidates.length === 0) {
      for (const creep of graph.rooms[roomName].creeps) {
        const { lendFrom, lendTo, lendBoosted, lendCompound, lendCompounds } = creep.memory;
        if (lendFrom !== roomName || !lendTo || lendBoosted) continue;
        const compounds = lendCompounds?.length ? lendCompounds : lendCompound ? [lendCompound] : [];
        if (compounds.length === 0) continue;
        if (!creep.spawning && (creep.ticksToLive ?? 0) <= BOOST_MIN_TTL) continue;
        const next = nextBoostForCreep(creep, compounds);
        if (!next) continue;
        if ((labState.owned[next.mineral] ?? 0) - inWork(next.mineral) < BOOST_MINERAL_PER_PART * next.parts) continue;
        if (totalEnergy < BOOST_ENERGY_PER_PART * next.parts) continue;
        candidates.push({
          creep,
          job: { id: creep.memory.job ?? `lend:${lendTo}`, minerals: compounds, priority: -1 },
          mineral: next.mineral,
          parts: next.parts
        });
      }
    }
    candidates.sort(
      (a, b) =>
        Number(a.creep.spawning) - Number(b.creep.spawning) ||
        Number(waitsAtLab(b.creep, labNode)) - Number(waitsAtLab(a.creep, labNode)) ||
        b.job.priority - a.job.priority ||
        (b.creep.ticksToLive ?? 0) - (a.creep.ticksToLive ?? 0)
    );
    const picked = candidates[0];
    if (!upgradeMineral && !picked && boostJobs.size === 0) return null;
    const isLentPicked = Boolean(picked?.creep.memory.lendTo);
    const mixedSizes =
      isLentPicked || (picked ? candidates.some(c => c.mineral === picked.mineral && c.parts !== picked.parts) : false);
    const request: BoostRequest | undefined = picked
      ? {
          mineral: picked.mineral,
          ...(mixedSizes && !picked.creep.spawning ? { creepId: picked.creep.id } : {}),
          parts: picked.parts
        }
      : undefined;
    const mineral = request?.mineral ?? upgradeMineral;
    const parts = request?.parts ?? (upgradeMineral && uBody ? uBody.work : 0);
    const storageMinerals: ResourceConstant[] = [];
    const checkStorageMineral = (res: ResourceConstant, needParts: number): void => {
      if (needParts <= 0 || storageMinerals.includes(res)) return;
      const heldInLabs = labs.reduce((s, l) => s + (l.mineralType === res ? l.store[res] ?? 0 : 0), 0);
      const deskMineral = terminalNode.terminal?.store[res] ?? 0;
      const storageMineral = storage?.store[res] ?? 0;
      if (storageMineral > 0 && deskMineral + heldInLabs < BOOST_MINERAL_PER_PART * needParts) {
        storageMinerals.push(res);
      }
    };
    if (mineral) checkStorageMineral(mineral, parts);
    for (const c of candidates) {
      checkStorageMineral(c.mineral, c.parts);
      for (const m of c.job.minerals) {
        if (m === c.mineral) continue;
        const part = boostPartTypeOf(m);
        const needParts = part ? unboostedPartsOf(c.creep, part) : 0;
        if (needParts > 0 && (labState.owned[m] ?? 0) - inWork(m) >= BOOST_MINERAL_PER_PART * needParts) {
          checkStorageMineral(m, needParts);
        }
      }
    }
    const energyAtBoost = mineral
      ? labs.reduce((most, l) => (l.mineralType === mineral ? Math.max(most, l.store[RESOURCE_ENERGY] ?? 0) : most), 0)
      : 0;
    const energyShort = parts > 0 ? Math.max(0, BOOST_ENERGY_PER_PART * parts - (deskEnergy + energyAtBoost)) : 0;
    let keepTender = false;
    const hasTender = graph.rooms[roomName].creeps.some(c => c.memory.job === `react:${labNode.id}`);
    if (!request && hasTender && boostJobs.size > 0 && totalEnergy >= BOOST_ENERGY_PER_PART) {
      for (const job of boostJobs.values()) {
        if (job.minerals.some(m => (labState.owned[m] ?? 0) - inWork(m) >= BOOST_MINERAL_PER_PART)) {
          keepTender = true;
          break;
        }
      }
    }
    return {
      mineral: upgradeMineral,
      labNodeId: labNode.id,
      request,
      keepTender,
      storageMineral: storageMinerals[0],
      storageMinerals,
      storageEnergy: energyShort > 0 ? Math.min(BOOST_MAX_HAUL_ENERGY, BOOST_ENERGY_PER_PART * parts) : 0
    };
  };
  const boostState = computeBoostState();
  upgradeBoostRef.value = boostState?.mineral
    ? { mineral: boostState.mineral, labNodeId: boostState.labNodeId }
    : undefined;
  const storageLabChoice =
    labState &&
    storage &&
    (Object.keys(storage.store) as ResourceConstant[]).some(r => r !== RESOURCE_ENERGY && (storage.store[r] ?? 0) > 0)
      ? chooseGoal(
          labState.labCount,
          labState.owned,
          labState.owned,
          labState.energyEt,
          labState.hire,
          market,
          labState.target,
          reserved
        )
      : null;

  const skipSale = (good: ResourceConstant): boolean =>
    !market ||
    good === RESOURCE_ENERGY ||
    (resaleWorth(good, market) === 0 && (isThin(good, market) || usualWorth(good, market) === 0));

  /** Some bid beats keeping it, once the terminal has the energy to ship. */
  const wouldSell = (good: ResourceConstant): boolean => {
    if (!market || skipSale(good)) return false;
    const stock = oreStock(good);
    return bestSale(good, market, stock, stock, SHIPPING_FUEL, labChoice?.inUse[good], reserved[good]) !== null;
  };

  const ENERGY_OFFER_TRANCHE = 10000;
  const MINERAL_OFFER_TRANCHE = 5000;

  const planSale = (): void => {
    const desk = terminalNode?.terminal;
    if (!terminalNode || !desk || !market) return;
    const credits = market.credits ?? 0;
    const energyCredit = 1 / (energyBidNet(market.bids("energy")) || market.usual("energy") || 1);
    const spare = (desk.store[RESOURCE_ENERGY] ?? 0) - BOOST_FUEL;
    let soldResource: string | null = null;

    const hasOpenEnergyOffer =
      market.myOrders?.some(
        o =>
          o.type === ORDER_SELL &&
          o.resourceType === RESOURCE_ENERGY &&
          o.roomName === roomName &&
          o.remainingAmount > 0
      ) ?? false;
    if (spare <= 0 && hasOpenEnergyOffer) {
      ops.push(
        makeOp(
          "offer",
          roomName,
          {
            terminalNodeId: terminalNode.id,
            resource: RESOURCE_ENERGY,
            price: 0,
            amount: 0,
            rate: 0,
            planned: graph.tick
          },
          { priority: 50, replaceLead: 0 }
        )
      );
    }

    if (shopping && shopping.short > 0) {
      const paying = energySale(shopping, market, spare);
      if (paying && paying.amount >= MIN_LOT) {
        ops.push(
          makeOp(
            "sell",
            roomName,
            {
              terminalNodeId: terminalNode.id,
              resource: RESOURCE_ENERGY,
              orderId: paying.order,
              price: paying.price,
              amount: paying.amount,
              leave: desk.store[RESOURCE_ENERGY] - Math.ceil(paying.amount * (1 + paying.ship)),
              shipEach: paying.ship
            },
            { priority: 50, replaceLead: 0 }
          )
        );
        chains.push(`sell: ${paying.amount} energy @ ${paying.price} for credits`);
        soldResource = RESOURCE_ENERGY;
      } else {
        const eBids = market.bids("energy");
        const eAsks = market.asks?.("energy") ?? [];
        const eTakeBid = energyBidNet(eBids);
        const eOffer = offerPrice("energy", eBids, eAsks, market.usual("energy"), energyCredit, 0);
        const eTranche = Math.floor(Math.min(spare, ENERGY_OFFER_TRANCHE, Math.ceil(shopping.short / (eOffer || 1))));
        const eFee = eOffer !== null ? Math.ceil(eTranche * eOffer * MARKET_CUT) : Infinity;
        if (eOffer !== null && eTranche >= MIN_LOT && eOffer * (1 - MARKET_CUT) > eTakeBid && credits >= eFee) {
          ops.push(
            makeOp(
              "offer",
              roomName,
              {
                terminalNodeId: terminalNode.id,
                resource: RESOURCE_ENERGY,
                price: eOffer,
                amount: eTranche,
                rate: eTranche / BOOST_CYCLE,
                planned: graph.tick
              },
              { priority: 50, replaceLead: 0 }
            )
          );
          chains.push(`offer: ${eTranche} energy @ ${eOffer} for credits`);
        }
      }
    }

    const credit = creditWorth(market);
    const activeBids = new Set(shopping?.bids.map(b => b.resource) ?? []);
    const labReserve = labCount >= 3 ? BATCH : 0;
    for (const ore of Object.keys(desk.store) as ResourceConstant[]) {
      if (skipSale(ore)) continue;
      const inUse = labChoice?.inUse[ore];
      const stock = oreStock(ore);
      const atDesk = desk.store[ore];
      const own = reserved[ore];
      const isRawBoost = RAW_BOOST_MINERALS.has(ore);
      const reserveUnits = Math.max(own?.amount ?? 0, isRawBoost ? labReserve : 0);
      const sale = bestSale(ore, market, stock, atDesk, desk.store[RESOURCE_ENERGY], inUse, own);
      const asks = market.asks?.(ore) ?? [];
      const offerFloor = Math.max(own?.amount ?? 0, labReserve, MINERAL_OFFER_TRANCHE);
      const neededForLabs =
        activeBids.has(ore) ||
        (own !== undefined && stock <= offerFloor) ||
        ((inUse ?? 0) > 0 && stock <= offerFloor) ||
        (isRawBoost && labReserve > 0 && stock <= labReserve);
      if (asks.length > 0 && credit !== null && credits > 0 && !neededForLabs && !isThin(ore, market)) {
        const marketUsual = usualWorth(ore, market);
        const keepFloor = Math.max(holdWorth(marketUsual, stock), own && stock <= own.amount ? own.worth : 0);
        const offerKeep = Math.max(reserveUnits, (inUse ?? 0) > 0 ? offerFloor : 0);
        const keepUnits = offerKeep > 0 ? Math.ceil(Math.max(0, offerKeep - (stock - atDesk))) : 0;
        const surplus = Math.max(0, atDesk - keepUnits);
        const rawTranche = Math.floor(Math.min(surplus, MINERAL_OFFER_TRANCHE));
        const patientP = keepFloor > 0 ? thousandths(keepFloor / credit / (1 - MARKET_CUT)) : null;
        const offerP = offerPrice(ore, market.bids(ore), asks, market.usual(ore), credit, keepFloor) ?? patientP;
        const maxAfford = offerP !== null && offerP > 0 ? Math.floor(credits / (offerP * MARKET_CUT)) : 0;
        const tranche = Math.min(rawTranche, maxAfford);
        const fee = offerP !== null ? Math.ceil(tranche * offerP * MARKET_CUT) : Infinity;
        if (
          offerP !== null &&
          tranche >= MIN_LOT &&
          credits >= fee &&
          (!sale || offerP * credit * (1 - MARKET_CUT) > sale.net)
        ) {
          ops.push(
            makeOp(
              "offer",
              roomName,
              {
                terminalNodeId: terminalNode.id,
                resource: ore,
                price: offerP,
                amount: tranche,
                rate: tranche / BOOST_CYCLE,
                planned: graph.tick
              },
              { priority: 50, replaceLead: 0 }
            )
          );
          chains.push(`offer: ${tranche} ${ore} @ ${offerP}`);
          continue;
        }
      }
      if (
        !sale ||
        soldResource !== null ||
        activeBids.has(ore) ||
        (isRawBoost && labReserve > 0 && stock <= labReserve) ||
        (neededForLabs && sale.net <= Math.max(inUse ?? 0, own?.worth ?? 0))
      )
        continue;
      const { bid, amount, leave, net } = sale;
      ops.push(
        makeOp(
          "sell",
          roomName,
          {
            terminalNodeId: terminalNode.id,
            resource: ore,
            orderId: bid.id,
            price: bid.price,
            amount,
            leave,
            shipEach: shipShare(bid.range)
          },
          { priority: 50, replaceLead: 0 }
        )
      );
      chains.push(`sell: ${amount} ${ore} @ ${bid.price} => ${net.toFixed(2)} e each`);
      soldResource = ore;
    }
  };
  planSale();

  const planBuy = (): RawOfferBuy | null => {
    const desk = terminalNode?.terminal;
    if (!terminalNode || !desk || !market || !shopping || !labState?.shopped) return null;
    if (ops.some(o => o.kind === "sell")) return null;
    const deskEnergy = desk.store[RESOURCE_ENERGY] ?? 0;
    const spareEnergy = Math.max(0, deskEnergy - BOOST_FUEL);
    const bankCanSupply = Boolean(storage && bankSpare(graph) > bankReserve(graph));
    const maxShipFuel = bankCanSupply ? Math.max(spareEnergy, ENERGY_LOT) : spareEnergy;
    const offer = bestRawOfferBuy(
      shopping,
      labState.shopped.target,
      market,
      labState.shopOwned,
      maxShipFuel,
      r => RAW_BOOST_MINERALS.has(r),
      BATCH
    );
    if (!offer) return null;
    ops.push(
      makeOp(
        "buy",
        roomName,
        {
          terminalNodeId: terminalNode.id,
          resource: offer.resource,
          orderId: offer.orderId,
          price: offer.price,
          amount: offer.amount,
          shipEach: offer.shipEach,
          leaveEnergy: BOOST_FUEL
        },
        { priority: 50, replaceLead: 0 }
      )
    );
    chains.push(
      `buy: ${offer.amount} ${offer.resource} @ ${offer.price} (${offer.reason}) => ${offer.unitCost.toFixed(2)} e each`
    );
    return offer;
  };
  const plannedBuy = planBuy();

  /** Standing orders for the ingredients of our own boost. */
  const planBids = (): void => {
    if (!terminalNode || !shopping) return;
    for (const { resource, price, amount } of shopping.bids) {
      const bought = plannedBuy && plannedBuy.resource === resource ? plannedBuy.amount : 0;
      const bidAmount = Math.floor(amount - bought);
      if (bidAmount < MIN_LOT) continue;
      const rate = shopping.needs[resource].amount / BOOST_CYCLE;
      ops.push(
        makeOp(
          "bid",
          roomName,
          { terminalNodeId: terminalNode.id, resource, price, amount: bidAmount, rate, planned: graph.tick },
          { priority: 50, replaceLead: 0 }
        )
      );
      chains.push(`bid: ${bidAmount} ${resource} @ ${price} for ${String(labState?.shopped?.target)}`);
    }
  };
  planBids();

  /** The energy upgrading can still use, and the spawn time its bodies take. */
  const burning = (): { energyEt: number; parts: number } | null => {
    if (!uBody) return null;
    const burn = scoreUpgrade(uBody, 0, scoreSpawn(uBody, ctrlWalk).arrivalTtl ?? 0, 100);
    const energyEt = burnable();
    const share = burn.cpEt > 0 ? energyEt / burn.cpEt : 0;
    return { energyEt: energyEt + share * burn.consumes.energyEt, parts: share * burn.consumes.spawnPartsEt };
  };

  /** What this costs is energy left over, and spawn time that burning the rest does not need. */
  const leavesBurners = (energyEt: number, spawnPartsEt: number): boolean => {
    const burn = burning();
    return burn !== null && energyEt <= spawnResidualEt && spawnUsed + burn.parts + spawnPartsEt <= spawnCapPartsEt;
  };

  /** Reacting turns minerals into compounds worth more, for the price of a tender. */
  const planReact = (): void => {
    if (!labNode || !tender || !tenderHire || !hasStaffedSource) return;
    if (!labChoice && !boostState?.request && !boostState?.keepTender) return;
    let goal = labChoice?.goal ?? null;
    if (goal && labState && boostState?.mineral === undefined) {
      const recipe = recipeOf(goal.target);
      const haveTarget = labState.owned[goal.target] ?? 0;
      const needOne = BOOST_MINERAL_PER_PART * (uBody?.work ?? 0);
      if (
        recipe &&
        haveTarget < needOne &&
        UPGRADE_BOOSTS.includes(goal.target as ResourceConstant) &&
        !UPGRADE_BOOSTS.some(r => (labState.owned[r] ?? 0) >= needOne)
      ) {
        const ready = Math.min(labState.owned[recipe[0]] ?? 0, labState.owned[recipe[1]] ?? 0);
        const flushBatch = Math.ceil((needOne - haveTarget) / 5) * 5;
        if (ready >= flushBatch && flushBatch >= 150 && flushBatch < goal.batch) {
          goal = { target: goal.target, batch: flushBatch };
        }
      }
    }
    const reactEt = labChoice?.reactEt ?? 0;
    const walk = walkTo(graph, labNode.id);
    const { energyEt, spawnPartsEt } = scoreReact(tender, tenderHire.arrivalTtl ?? 0, Math.max(reactEt, 1)).consumes;
    const own = goal !== null && (ownUses[goal.target]?.amount ?? 0) > (labState?.owned[goal.target] ?? 0);
    const fits = own
      ? energyEt <= spawnResidualEt && spawnUsed + spawnPartsEt <= spawnCapPartsEt
      : leavesBurners(energyEt, spawnPartsEt);
    if (!fits) return;
    const boost = boostState?.request;
    ops.push(
      ...makeCrewedOp(
        "react",
        roomName,
        {
          spawnNodeId: spawnNode.id,
          labNodeId: labNode.id,
          body: tender,
          count: 1,
          walk,
          goal,
          rate: reactEt,
          ...(own ? { own } : {}),
          ...(boost ? { boost } : {})
        },
        { priority: 80, replaceLead: (tenderHire.deliveryTicks ?? 0) + RELIEF_OVERLAP }
      )
    );
    spawnUsed += spawnPartsEt;
    spawnResidualEt -= energyEt;
    chains.push(
      labChoice
        ? `react: ${labCount} labs ${labChoice.goal.batch} ${labChoice.goal.target} => ${labChoice.gainEt.toFixed(
            2
          )} e/t`
        : boost
        ? `react: boost ${boost.mineral} x${boost.parts}`
        : `react: standby (${labCount} labs)`
    );
  };
  planReact();

  const planMineralFor = (node: WorldNode, isSk: boolean): void => {
    const ore = node.mineral;
    if (!node.extractor || !ore || !storage || !hasStaffedSource) return;
    const den = isSk ? graph.dens?.[node.room] : undefined;
    const hunt = isSk ? hunts.get(node.room) : undefined;
    if (isSk && den && (!hunt || hunt[1].inputs.lairs <= den.sources)) return;
    if (isSk && den && den.sources > 0 && !hunted.has(node.room)) return;
    const desk = terminalNode && node.edges[terminalNode.id] ? terminalNode : null;
    const deskFree = desk?.terminal?.store.getFreeCapacity() ?? 0;
    const to = desk && deskFree >= MINERAL_ROOM ? desk : spawnNode;
    const room = to === desk ? deskFree : storageFree;
    const stock = oreStock(ore.mineralType);
    const started = !isSk && ore.mineralAmount < (MINERAL_DENSITY[ore.density] ?? 0);
    const dist = edgeDist(graph, node.id, to.id) + 1;
    const walk = walkTo(graph, node.id);
    if (!Number.isFinite(dist)) return;
    const ownMineralNeed =
      !isSk &&
      labState?.localMineralCover?.resource === ore.mineralType &&
      labState.shopped?.list.needs[ore.mineralType]
        ? labState.shopped.list.needs[ore.mineralType]
        : undefined;
    const ownTargetUnits =
      ownMineralNeed && labState?.shopped
        ? Math.max(1, (ownUses[labState.shopped.target]?.amount ?? 0) - (labState.owned[labState.shopped.target] || 0))
        : 0;
    const ownPerUnit = ownMineralNeed && ownTargetUnits > 0 ? ownMineralNeed.amount / ownTargetUnits : 0;
    const ownMineralWorth =
      ownMineralNeed && stock < ownMineralNeed.amount && labState?.shopped && ownPerUnit > 0
        ? ownMineralNeed.worth + labState.shopped.list.gain / ownPerUnit
        : 0;
    const worth = Math.max(
      labChoice?.inUse[ore.mineralType] ?? 0,
      ownMineralWorth,
      effectiveWorth(ore.mineralType, market)
    );
    const goods = [ore.mineralType, ...(Object.keys(terminalNode?.terminal?.store ?? {}) as ResourceConstant[])];
    const fuel = to === desk && goods.some(wouldSell) ? SHIPPING_FUEL : 0;
    const pushHauler = (hauler: BodyShape, supply: Flow<"mineral">, count: number): void => {
      const lead = (scoreSpawn(hauler, walk).deliveryTicks ?? 0) + 10;
      ops.push(
        ...makeCrewedOp(
          "haulMineral",
          roomName,
          { spawnNodeId: spawnNode.id, supply, toNodeId: to.id, body: hauler, count, walk, dist, fuel },
          { priority: 75, replaceLead: lead }
        )
      );
    };

    const costOf = ({ miner, hauler, miners, haulers, rate }: MineralCrew): { energyEt: number; parts: number } => {
      const dug = scoreMineMineral(miner, scoreSpawn(miner, walk).arrivalTtl ?? 0, ore.mineralAmount, worth).consumes;
      const hauled = scoreHaulMineral(hauler, dist, scoreSpawn(hauler, walk).arrivalTtl ?? 0, rate, worth).consumes;
      return {
        energyEt: miners * dug.energyEt + haulers * hauled.energyEt,
        parts: miners * dug.spawnPartsEt + haulers * hauled.spawnPartsEt
      };
    };
    const crewOf = (miners: number): MineralCrew | null =>
      mineralCrewOf(miners, budget, dist, walk, worth, ore.mineralAmount);

    const emitHunt = isSk && den && den.sources === 0 && hunt && !hunted.has(node.room) ? hunt : undefined;
    const extraHuntEt = emitHunt ? emitHunt[0].score.energyEt : 0;
    const extraHuntParts = emitHunt ? emitHunt[0].score.spawnPartsEt : 0;
    const noMarket = !market || creditWorth(market) === null;
    const skAllowed =
      !isSk ||
      !noMarket ||
      (labChoice?.inUse[ore.mineralType] ?? 0) > 0 ||
      hasNoMarketLabNeed(graph, labCount, ore.mineralType, stock);
    const stockCap = isSk && noMarket ? NOMARKET_CATALYST_CAP : ORE_CAP;
    const capStock = uncommittedOreStock(ore.mineralType);

    let crew = skAllowed && (capStock < stockCap || started) && room >= MINERAL_ROOM ? crewOf(1) : null;
    let cost = crew && costOf(crew);
    if (
      crew &&
      cost &&
      (!isSk || crew.rate * worth > cost.energyEt + extraHuntEt) &&
      cost.energyEt + extraHuntEt <= spawnResidualEt &&
      spawnUsed + cost.parts + extraHuntParts <= spawnCapPartsEt
    ) {
      const burn = burning();
      const most = burn && !yieldToClimbing ? Math.min(MAX_MINERAL_MINERS, node.spots) : 1;
      for (let count = 2; burn && count <= most; count++) {
        const more = crewOf(count);
        const dearer = more && costOf(more);
        if (!more || !dearer) break;
        const spareEt = spawnResidualEt + directCtrlEt - burn.energyEt - extraHuntEt;
        if (dearer.energyEt > spareEt || spawnUsed + burn.parts + dearer.parts + extraHuntParts > spawnCapPartsEt)
          break;
        crew = more;
        cost = dearer;
      }
      if (emitHunt) {
        ops.push(...emitHunt);
        hunted.add(node.room);
        spawnUsed += extraHuntParts;
        spawnResidualEt -= extraHuntEt;
      }
      const { miner, miners, haulers, hauler: carrier, rate } = crew;
      const [minerHire, mine] = makeCrewedOp(
        "mineMineral",
        roomName,
        { spawnNodeId: spawnNode.id, mineralNodeId: node.id, mineralRate: rate, body: miner, count: miners, walk },
        { priority: 80, replaceLead: (scoreSpawn(miner, walk).deliveryTicks ?? 0) + 10 }
      );
      ops.push(minerHire, mine);
      pushHauler(carrier, flowOf(mine.score, "mineral"), haulers);
      spawnUsed += cost.parts;
      spawnResidualEt -= cost.energyEt;
      chains.push(
        `mineral(${ore.mineralType}): ${miners}xMM(${miner.work}W${miner.move}M) -> ${haulers}xMH(${
          carrier.carry
        }C) => ${rate.toFixed(2)} u/t`
      );
      return;
    }

    const buffered = node.bufferedMineral ?? 0;
    const hauling = creeps.some(c => c.memory.job?.startsWith(`haulMineral:${node.id}->`));
    if (!hauling || room <= 0) return;
    const last = haulerBodyFor(Math.max(1, buffered / CREEP_LIFE), dist, budget, false);
    if (last) pushHauler(last, flow("mineral", node.id, buffered / CREEP_LIFE), 0);
  };
  if (graph.mineralNode) planMineralFor(graph.mineralNode, false);
  const remoteMineralWorth = (node: WorldNode): number => {
    const type = node.mineral?.mineralType;
    return type ? Math.max(labChoice?.inUse[type] ?? 0, effectiveWorth(type, market)) : 0;
  };
  const orderedRemotes = (graph.remoteMinerals ?? [])
    .slice()
    .sort((a, b) => remoteMineralWorth(b) - remoteMineralWorth(a));
  for (const remote of orderedRemotes) planMineralFor(remote, true);

  const termPrimeFuel = bankSpare(graph) - bankReserve(graph) >= TERM_PRIME_MIN_BANK ? TERM_PRIME_FUEL : 0;
  const planMinHaul = (): void => {
    const desk = terminalNode?.terminal;
    if (!terminalNode || !desk || !storage || !hasStaffedSource) return;
    const hauler = ops.find(
      (o): o is OpOf<"haulMineral"> => o.kind === "haulMineral" && o.target > 0 && o.inputs.toNodeId === terminalNode.id
    );
    const hauledOre = hauler ? graph.nodes[hauler.inputs.supply.at]?.mineral?.mineralType : undefined;
    const labUses =
      storageLabChoice && labState
        ? planRecipe(storageLabChoice.goal.target, storageLabChoice.goal.batch, labState.owned)?.uses ?? {}
        : {};
    const wantedGoods = (Object.keys(storage.store) as ResourceConstant[]).filter(
      r =>
        r !== RESOURCE_ENERGY &&
        (storage.store[r] ?? 0) > 0 &&
        r !== hauledOre &&
        (wouldSell(r) || (labUses[r] ?? 0) > 0)
    );
    const sellFuel =
      !hauler && [...wantedGoods, ...(Object.keys(desk.store) as ResourceConstant[])].some(wouldSell)
        ? SHIPPING_FUEL
        : 0;
    for (const mineral of boostState?.storageMinerals ?? []) {
      if (!wantedGoods.includes(mineral)) wantedGoods.push(mineral);
    }
    const boostFuel = boostState?.storageEnergy ? Math.max(sellFuel, boostState.storageEnergy) : sellFuel;
    const hasEnergySell = ops.some(o => o.kind === "sell" && o.inputs.resource === RESOURCE_ENERGY);
    const hasEnergyOffer = ops.some(
      o => o.kind === "offer" && o.inputs.resource === RESOURCE_ENERGY && o.inputs.amount > 0
    );
    const deskEnergy = desk.store[RESOURCE_ENERGY] ?? 0;
    const paying =
      hasEnergySell ||
      (!hasEnergyOffer &&
        deskEnergy < BOOST_FUEL + 2 * MIN_LOT &&
        shopping !== null &&
        market !== undefined &&
        energySale(shopping, market, ENERGY_LOT) !== null);
    const wasMinHaul = prior?.ops.some(o => o.id === `minHaul:${terminalNode.id}` && !o.retiring) ?? false;
    const needPrime = termPrimeFuel > 0 && deskEnergy < (wasMinHaul ? termPrimeFuel - FUEL_LOAD : TERM_PRIME_FLOOR);
    const energySellOp = ops.find((o): o is OpOf<"sell"> => o.kind === "sell" && o.inputs.resource === RESOURCE_ENERGY);
    const saleFuel = energySellOp
      ? BOOST_FUEL + Math.min(ENERGY_LOT, Math.ceil(energySellOp.inputs.amount * (1 + energySellOp.inputs.shipEach)))
      : paying
      ? BOOST_FUEL + ENERGY_LOT
      : 0;
    const buyOp = ops.find((o): o is OpOf<"buy"> => o.kind === "buy");
    const buyShipFuel =
      buyOp && buyOp.inputs.shipEach > 0
        ? BOOST_FUEL + Math.min(ENERGY_LOT, Math.ceil(buyOp.inputs.amount * buyOp.inputs.shipEach))
        : 0;
    const fuel = Math.max(boostFuel, termPrimeFuel, saleFuel, buyShipFuel);
    if (
      wantedGoods.length === 0 &&
      !needPrime &&
      !(boostFuel > 0 && deskEnergy < boostFuel) &&
      !(buyShipFuel > 0 && deskEnergy < buyShipFuel) &&
      !(paying && deskEnergy < fuel)
    )
      return;
    const dist = Math.max(1, edgeDist(graph, spawnNode.id, terminalNode.id));
    if (!Number.isFinite(dist)) return;
    const walk = walkTo(graph, spawnNode.id);
    const urgentPrime =
      needPrime && deskEnergy < DEFAULT_ENERGY_RESERVE && (storage.store[RESOURCE_ENERGY] ?? 0) >= TERM_PRIME_MIN_BANK;
    let body = haulerBodyFor(SOURCE_RATE, dist, Math.min(budget, 8 * (PART_COST.carry + PART_COST.move)), false);
    if (!body) return;
    let hire = scoreSpawn(body, walk);
    let score = scoreMinHaul(body, dist, hire.arrivalTtl ?? 0, Infinity);
    if (!score.ok || !leavesBurners(score.consumes.energyEt, score.consumes.spawnPartsEt)) {
      if (!urgentPrime) return;
      body = { work: 0, carry: 2, move: 2 };
      hire = scoreSpawn(body, walk);
      score = scoreMinHaul(body, dist, hire.arrivalTtl ?? 0, Infinity);
      if (!score.ok) return;
    }
    const { energyEt, spawnPartsEt } = score.consumes;
    ops.push(
      ...makeCrewedOp(
        "minHaul",
        roomName,
        {
          spawnNodeId: spawnNode.id,
          terminalNodeId: terminalNode.id,
          body,
          count: 1,
          walk,
          dist,
          resources: wantedGoods,
          fuel,
          broke: paying && Boolean(shopping?.broke)
        },
        { priority: urgentPrime ? 110 : 65, replaceLead: 0 }
      )
    );
    spawnUsed += spawnPartsEt;
    spawnResidualEt -= energyEt;
    if (paying) spawnResidualEt = Math.max(0, spawnResidualEt - (labState?.rawsEt ?? 0));
    chains.push(`minHaul: ${body.carry}C @ d=${dist.toFixed(0)} [${wantedGoods.join(",")}] fuel=${fuel}`);
  };
  planMinHaul();

  const myStoredTotal = spawnNode.bufferedEnergy + (terminalNode?.terminal?.store[RESOURCE_ENERGY] ?? 0);
  const dripStaysByRoom = new Map<string, number>();
  let dripReserveEt = 0;
  if (!downgrading && !yieldToClimbing && storage && !pooling && rcl < 8) {
    const myProg = levelProgressOf(roomName, rcl);
    const myFrac = myProg?.frac ?? 0;
    const donorFloor = Math.max(energyCapacityAvailable * 3, DRIP_DONOR_FLOOR);
    const spareEt = stockFlow(bankSpare(graph), donorFloor);
    if (spareEt > 0 && myStoredTotal > donorFloor) {
      const seen = new Set<string>();
      const estBurnEt = Math.max(
        0,
        totalBodyEnergyEt + Math.max(0, spawnResidualEt) * (1 - DRIP_SHARE) - spawnDeliveredEt
      );
      const checkDrip = (
        r: string,
        theirStored: number,
        inflowEt: number | undefined,
        dist: number | undefined,
        range: number | undefined
      ): void => {
        if (seen.has(r) || r === roomName) return;
        const theirs = levelOf(r);
        if (theirs >= 8 || theirs > rcl) return;
        if (myStoredTotal < Math.max(theirStored * 2, theirStored + DRIP_MIN_GAP)) return;
        const theirProg = levelProgressOf(r, theirs);
        if (!theirProg) return;
        if (theirs === rcl && theirProg.frac <= myFrac) return;
        const wanted = Math.min(SEND_STOCK, upgradeCap(theirs) * CREEP_LIFE_TIME);
        const wantEt = stockFlow(wanted, theirStored);
        if (wantEt - (inflowEt ?? 0) < DRIP_MIN_ET) return;
        const stays = Math.min(graph.leavesIn ?? HORIZON, theirProg.rem / Math.max(1, wantEt));
        const lossEst =
          range !== undefined
            ? shipShare(range)
            : dist !== undefined
            ? (4 * dist) / Math.max(1, CREEP_LIFE_TIME - dist)
            : 1;
        if (lossEst >= 0.5) return;
        if (stockFlow(bankSpare(graph), keepStock(estBurnEt, lossEst, stays)) < DRIP_MIN_ET) return;
        seen.add(r);
        dripStaysByRoom.set(r, stays);
      };
      if (terminalNode?.terminal) {
        for (const t of graph.terminalTargets ?? []) {
          const theirBank = (graph.banks ?? []).find(b => b.room === t.room);
          const theirStored = storedOf(t.room, theirBank) + t.bufferedEnergy;
          const range =
            typeof Game !== "undefined" && Game.map?.getRoomLinearDistance
              ? Game.map.getRoomLinearDistance(roomName, t.room)
              : 1;
          checkDrip(t.room, theirStored, t.inflowEt, undefined, range);
        }
      }
      for (const b of graph.banks ?? []) {
        const dist = spawnNode.edges[b.id]?.dist;
        if (dist === undefined) continue;
        const theirTermEnergy = (graph.terminalTargets ?? []).find(t => t.room === b.room)?.bufferedEnergy ?? 0;
        checkDrip(b.room, b.bufferedEnergy + theirTermEnergy, b.inflowEt, dist, undefined);
      }
      if (dripStaysByRoom.size > 0) {
        const rawDrip = spareEt * DRIP_SHARE;
        dripReserveEt = rawDrip >= DRIP_MIN_ET ? Math.min(rawDrip, Math.max(0, spawnResidualEt - 1)) : 0;
      }
    }
  }
  if (dripReserveEt > 0) spawnResidualEt = Math.max(0, spawnResidualEt - dripReserveEt);

  const demandAidByRoom = new Map<string, number>();
  const demandAidCostByRoom = new Map<string, number>();
  const demandAidNetByRoom = new Map<string, number>();
  let demandAidTotalEt = 0;
  let demandAvailEt = Math.min(Math.max(0, spawnResidualEt - 1), Math.max(0, spawnDeliveredEt - totalBodyEnergyEt - 1));
  if (!downgrading && !yieldToClimbing && rcl < 8 && (spawnNode.inflowEt ?? 0) <= 0 && demandAvailEt > 1) {
    const uSpawnLocal = uBody ? scoreSpawn(uBody, ctrlWalk) : null;
    const singleLocal = uBody && uSpawnLocal ? scoreUpgrade(uBody, 0, uSpawnLocal.arrivalTtl ?? 0, 100) : null;
    const baseUpgradeVal =
      singleLocal?.ok && singleLocal.consumes.energyEt > 0 ? singleLocal.cpEt / singleLocal.consumes.energyEt : 0.91;
    const labMineral = labNode?.labPlan?.boostMineral;
    const boostWork = BOOSTS.work as Record<string, { upgradeController?: number }>;
    const labMult = ownLabs && labMineral ? boostWork[labMineral]?.upgradeController ?? 1 : 1;
    const myRoomFacts = graph.rooms[roomName];
    const openMilestoneBuildProgress = graph.openSites.reduce(
      (sum, s) =>
        s.structureType === STRUCTURE_TERMINAL ||
        s.structureType === STRUCTURE_LAB ||
        s.structureType === STRUCTURE_SPAWN ||
        s.structureType === STRUCTURE_STORAGE ||
        s.structureType === STRUCTURE_LINK ||
        s.structureType === STRUCTURE_TOWER
          ? sum + Math.max(0, (s.progressTotal ?? 0) - (s.progress ?? 0))
          : sum,
      0
    );
    const neighborSet = new Set<string>();
    for (const b of graph.banks ?? []) if (levelOf(b.room) < 8) neighborSet.add(b.room);
    for (const t of graph.terminalTargets ?? []) if (levelOf(t.room) < 8) neighborSet.add(t.room);
    const myUpgradeValueEt = Math.max(
      baseUpgradeVal * labMult,
      roomOwnEnergyValue({
        rcl,
        labs: labNode?.labs?.length ?? 0,
        links: graph.built[STRUCTURE_LINK] ?? 0,
        hasStorage: Boolean(storage),
        hasTerminal: Boolean(terminalNode?.terminal),
        spawns: spawnNode.spawns?.length ?? 1,
        rclProgress: myRoomFacts?.rclProgress,
        rclProgressTotal: myRoomFacts?.rclProgressTotal,
        storedEnergy: myStoredTotal,
        openMilestoneBuildProgress,
        climbingNeighbors: neighborSet.size,
        ownEnergyEt: spawnDeliveredEt,
        market: graph.market,
        baseValue: baseUpgradeVal
      })
    );
    const bestByRoom = new Map<
      string,
      { room: string; capEt: number; inflowEt: number; loss: number; netScore: number }
    >();
    const offerDemand = (
      r: string,
      demand: { valuePerEnergy: number; capEt: number } | undefined,
      inflowEt: number | undefined,
      loss: number
    ): void => {
      if (!demand || r === roomName || dripStaysByRoom.has(r)) return;
      const roomNeed = Math.max(0, demand.capEt - (inflowEt ?? 0));
      if (roomNeed < 1) return;
      if (!(loss >= 0 && loss < 1)) return;
      const netScore = demand.valuePerEnergy / (1 + loss) - myUpgradeValueEt;
      if (netScore <= 1e-6) return;
      const prev = bestByRoom.get(r);
      if (
        !prev ||
        netScore > prev.netScore + 1e-9 ||
        (Math.abs(netScore - prev.netScore) <= 1e-9 && loss < prev.loss)
      ) {
        bestByRoom.set(r, { room: r, capEt: roomNeed, inflowEt: inflowEt ?? 0, loss, netScore });
      }
    };
    if (terminalNode?.terminal) {
      for (const t of graph.terminalTargets ?? []) {
        if ((t.terminal?.store?.getFreeCapacity?.(RESOURCE_ENERGY) ?? Infinity) < MIN_LOT) continue;
        const range =
          typeof Game !== "undefined" && Game.map?.getRoomLinearDistance
            ? Game.map.getRoomLinearDistance(roomName, t.room)
            : 1;
        offerDemand(t.room, t.energyDemand, t.inflowEt, shipShare(range));
      }
    }
    for (const b of graph.banks ?? []) {
      if (!b.energyDemand) continue;
      const dist = spawnNode.edges[b.id]?.dist;
      if (dist === undefined) continue;
      const wantProbe = Math.min(Math.max(1, b.energyDemand.capEt - (b.inflowEt ?? 0)), Math.max(1, demandAvailEt));
      const qBody = haulerBodyFor(wantProbe, dist, budget);
      if (!qBody) continue;
      const qHire = scoreSpawn(qBody, dist);
      const qEach = scoreHaul(qBody, dist, qHire.arrivalTtl ?? 0, wantProbe);
      if (!qEach.ok || qEach.outputEt <= 0) continue;
      offerDemand(b.room, b.energyDemand, b.inflowEt, qEach.consumes.energyEt / qEach.outputEt);
    }
    const rankedDemand = Array.from(bestByRoom.values()).sort(
      (a, b) => b.netScore - a.netScore || a.loss - b.loss || (a.room < b.room ? -1 : a.room > b.room ? 1 : 0)
    );
    for (const cand of rankedDemand) {
      const sendEt = Math.min(cand.capEt, demandAvailEt / (1 + cand.loss));
      if (sendEt < 1) continue;
      const costEt = sendEt * (1 + cand.loss);
      demandAidByRoom.set(cand.room, sendEt);
      demandAidCostByRoom.set(cand.room, costEt);
      demandAidNetByRoom.set(cand.room, cand.netScore);
      demandAidTotalEt += costEt;
      demandAvailEt = Math.max(0, demandAvailEt - costEt);
      spawnResidualEt = Math.max(0, spawnResidualEt - costEt);
    }
  }

  if (buildFirst) {
    planBuild();
    planUpgrade();
  } else {
    const snapOps = ops.slice();
    const snapChains = chains.slice();
    const snapSpawnUsed = spawnUsed;
    const snapSpawnRes = spawnResidualEt;
    const snapDirectCtrl = directCtrlEt;
    const snapTotalBodyEnergyEt = totalBodyEnergyEt;
    const snapTotalMinedEt = totalMinedEt;
    planUpgrade();
    if (
      !downgrading &&
      !upgradeFirstRcl8 &&
      priorSiteBuilt &&
      (!storage || justFinishedExt || Boolean(priorSite && isBatchBuild(priorSite.structureType))) &&
      SINK_WORTH.build > SINK_WORTH.upgrade
    ) {
      const proposed =
        rcl >= 2 && hasStaffedSource && Math.max(0, spawnResidualEt + directCtrlEt) > 0.5
          ? bestSite({ graph, placement: computeRoomPlacement(graph), ops, budget })
          : null;
      if (proposed) {
        ops.length = 0;
        ops.push(...snapOps);
        chains.length = 0;
        chains.push(...snapChains);
        spawnUsed = snapSpawnUsed;
        spawnResidualEt = snapSpawnRes;
        directCtrlEt = snapDirectCtrl;
        totalBodyEnergyEt = snapTotalBodyEnergyEt;
        totalMinedEt = snapTotalMinedEt;
        expectedCpEt = 0;
        upgradePlanned = false;
        planBuild(proposed);
        planUpgrade();
      }
    } else {
      if (downgrading) spawnResidualEt = Math.max(0, spawnResidualEt - expectedCpEt);
      else if (upgradeFirstRcl8) spawnResidualEt = Math.max(0, spawnResidualEt - upgradeSpawnDrawEt);
      planBuild();
    }
  }
  const droppedBuildBoosts = new Set<string>();
  for (const op of prior?.ops ?? []) {
    if (op.retiring || op.kind !== "build" || !op.inputs.boost) continue;
    const cur = ops.find(o => !o.retiring && o.kind === "build" && o.id === op.id);
    if (cur && cur.kind === "build" && !cur.inputs.boost) droppedBuildBoosts.add(op.id);
  }
  if (droppedBuildBoosts.size > 0) {
    const nextBoostState = computeBoostState(droppedBuildBoosts);
    const reactIdx = ops.findIndex(o => o.kind === "react" && !o.retiring);
    if (reactIdx >= 0 && labNode && tender && tenderHire) {
      const reactOp = ops[reactIdx] as OpOf<"react">;
      const reactChainIdx = chains.findIndex(c => c.startsWith("react: "));
      if (!labChoice && !nextBoostState?.request && !nextBoostState?.keepTender) {
        const reactSpawnIdx = ops.findIndex(o => o.kind === "spawn" && o.inputs.forId === reactOp.id);
        const reactCost = scoreReact(tender, tenderHire.arrivalTtl ?? 0, Math.max(reactOp.inputs.rate, 1)).consumes;
        spawnUsed = Math.max(0, spawnUsed - reactCost.spawnPartsEt);
        spawnResidualEt += reactCost.energyEt;
        if (reactSpawnIdx > reactIdx) {
          ops.splice(reactSpawnIdx, 1);
          ops.splice(reactIdx, 1);
        } else {
          ops.splice(reactIdx, 1);
          if (reactSpawnIdx >= 0) ops.splice(reactSpawnIdx, 1);
        }
        if (reactChainIdx >= 0) chains.splice(reactChainIdx, 1);
      } else {
        const nextInputs = { ...reactOp.inputs };
        if (nextBoostState?.request) nextInputs.boost = nextBoostState.request;
        else delete nextInputs.boost;
        ops[reactIdx] = makeOp("react", roomName, nextInputs, {
          priority: reactOp.priority,
          replaceLead: reactOp.replaceLead
        });
        if (!labChoice && reactChainIdx >= 0) {
          chains[reactChainIdx] = nextBoostState?.request
            ? `react: boost ${nextBoostState.request.mineral} x${nextBoostState.request.parts}`
            : `react: standby (${labCount} labs)`;
        }
      }
    }
  }
  if (spawnNode.post) {
    const tellerIdx = ops.findIndex(
      o => o.kind === "haul" && o.inputs.supply.at === spawnNode.id && o.inputs.toNodeId === spawnNode.id
    );
    if (tellerIdx >= 0) {
      const tellerOp = ops[tellerIdx] as OpOf<"haul">;
      const tellerSpawnIdx = ops.findIndex(o => o.kind === "spawn" && o.inputs.forId === tellerOp.id);
      const spawnLinkOutActualEt = ops.reduce(
        (s, o) => (o.kind === "link" && o.inputs.supply.at === spawnNode.id ? s + o.inputs.supply.rate : s),
        0
      );
      const hubFlowEt = spawnLinkInEt + spawnLinkOutActualEt;
      const nextBody = tellerBody(hubFlowEt, tellerBudget);
      if (nextBody && tellerSpawnIdx >= 0 && nextBody.carry !== tellerOp.inputs.crew.body.carry) {
        const oldSpawn = ops[tellerSpawnIdx] as OpOf<"spawn">;
        const nextSpawn = scoreSpawn(nextBody, 0);
        const [newSpawn, newTeller] = makeCrewedOp(
          "haul",
          roomName,
          {
            spawnNodeId: spawnNode.id,
            supply: tellerOp.inputs.supply,
            toNodeId: spawnNode.id,
            body: nextBody,
            count: 1,
            walk: 0,
            posts: [spawnNode.post],
            dist: 2
          },
          { priority: tellerOp.priority, replaceLead: (nextSpawn.deliveryTicks ?? 0) + 2 }
        );
        ops[tellerSpawnIdx] = newSpawn;
        ops[tellerIdx] = newTeller;
        spawnUsed += newSpawn.score.spawnPartsEt - oldSpawn.score.spawnPartsEt;
        totalBodyEnergyEt += newSpawn.score.energyEt - oldSpawn.score.energyEt;
        const chainIdx = chains.findIndex(c => c.startsWith("teller: "));
        if (chainIdx >= 0) chains[chainIdx] = `teller: 1xH(${nextBody.carry}C) spawn.link <-> bank`;
      }
    }
  }
  if (!urgentRepair) planRepair();

  /** Stored energy that would wait here longer than the trip costs goes to a neighbour short of what it can burn. */
  const planSend = (): void => {
    const workEt = ops.reduce(
      (n, o) =>
        (o.kind === "build" || o.kind === "repair") && o.inputs.supply.at === spawnNode.id
          ? n + rateOf(o.score, o.kind === "build" ? "progress" : "upkeep")
          : o.kind === "tower"
          ? n + (rateOf(o.score, "upkeep") * REPAIR_POWER * TOWER_ENERGY_COST) / towerMend(0)
          : n,
      0
    );
    const drawEt = (sinksEt: number): number => Math.max(0, totalBodyEnergyEt + sinksEt - spawnDeliveredEt);
    const liveSurplusEt = yieldToClimbing ? Math.max(0, spawnDeliveredEt - totalBodyEnergyEt - workEt) : 0;
    const liveAidEt =
      !yieldToClimbing && demandAidTotalEt > 0
        ? Math.min(demandAidTotalEt, Math.max(0, spawnDeliveredEt - totalBodyEnergyEt - expectedCpEt - workEt))
        : 0;
    let liveLeft = liveSurplusEt + liveAidEt;
    let idle =
      bankedEt +
      (yieldToClimbing ? spawnDeliveredEt - totalBodyEnergyEt - workEt : liveAidEt - drawEt(expectedCpEt + workEt));
    const burnEt = drawEt(Math.min(rclUpgradeCap, expectedCpEt + workEt));
    const desk = terminalNode?.terminal;
    const termDist = terminalNode
      ? storage
        ? cheb(storage.pos, terminalNode) <= 2
          ? 1
          : spawnNode.edges[terminalNode.id]?.dist ?? cheb(storage.pos, terminalNode) - 1
        : spawnNode.edges[terminalNode.id]?.dist
      : undefined;
    const termLoadBody = (capEt: number, dist: number): BodyShape | null => {
      const body = haulerBodyFor(capEt, dist, budget, false);
      if (!body) return null;
      if (budget >= 2 * (PART_COST.carry + PART_COST.move)) {
        return { work: 0, carry: Math.max(2, body.carry), move: Math.max(2, body.move) };
      }
      return body;
    };
    const termLoadBodyEt = (capEt: number): number => {
      if (termDist === undefined || capEt <= 0) return 0;
      const dist = Math.max(1, termDist);
      const body = termLoadBody(capEt, dist);
      const hire = body ? scoreSpawn(body, dist) : null;
      const each = body && hire ? scoreHaul(body, dist, hire.arrivalTtl ?? 0, capEt) : null;
      return each?.ok ? each.consumes.energyEt : 0;
    };
    const hasSale =
      ops.some(o => o.kind === "sell" || o.kind === "buy") ||
      Boolean(desk && (Object.keys(desk.store) as ResourceConstant[]).some(wouldSell));
    const termFuel = hasSale ? SHIPPING_FUEL : 0;
    const sentByTerm = new Set<string>();
    let sendingTerm = false;
    let termTargetFull = false;
    let termLoadEt = 0;
    let termLoadNeed = 0;

    const myStored = spawnNode.bufferedEnergy + (desk?.store[RESOURCE_ENERGY] ?? 0);
    const sendCapFor = (toRoom: string, loss: number): number => {
      const fullStock = stockFlow(bankSpare(graph), keepStock(burnEt, loss, graph.leavesIn));
      const dripStays = dripStaysByRoom.get(toRoom);
      const dripStock =
        dripStays !== undefined
          ? Math.min(dripReserveEt, stockFlow(bankSpare(graph), keepStock(burnEt, loss, dripStays)))
          : 0;
      const demandCap = demandAidCostByRoom.get(toRoom) ?? 0;
      return Math.min(idle, Math.max(demandCap, liveSurplusEt + Math.max(fullStock, dripStock)));
    };
    if (terminalNode && desk) {
      const haveEnergy = desk.store[RESOURCE_ENERGY] ?? 0;
      const ranked = (graph.terminalTargets ?? [])
        .filter(target => !pooling || target === focusTerm)
        .map(target => {
          const theirs = levelOf(target.room);
          if (rcl === 8 && theirs >= 8) {
            return { target, theirBank: undefined, mostEt: 0, range: 0, loss: 1, effEt: 0, demandNet: 0 };
          }
          const demandAid = demandAidByRoom.get(target.room) ?? 0;
          const theirBank = (graph.banks ?? []).find(b => b.room === target.room);
          const theirStored = storedOf(target.room, theirBank) + target.bufferedEnergy;
          if (
            !yieldToClimbing &&
            demandAid <= 0 &&
            (theirs > rcl || (theirs === rcl && myStored < theirStored + 5000))
          ) {
            return { target, theirBank: undefined, mostEt: 0, range: 0, loss: 1, effEt: 0, demandNet: 0 };
          }
          const wanted = Math.min(SEND_STOCK, upgradeCap(theirs) * CREEP_LIFE_TIME);
          const wantEt =
            demandAid > 0
              ? demandAid + (target.inflowEt ?? 0)
              : Math.max(stockFlow(wanted, theirStored), pooling ? FOCUS_WANT_ET : 0);
          const range =
            typeof Game !== "undefined" && Game.map?.getRoomLinearDistance
              ? Game.map.getRoomLinearDistance(roomName, target.room)
              : 1;
          const loss = shipShare(range);
          const needEt = wantEt - (target.inflowEt ?? 0);
          const cap = sendCapFor(target.room, loss);
          const loaderEt = termLoadBodyEt(Math.min(needEt, cap));
          const mostEt = Math.min(Math.max(0, idle - loaderEt) / (1 + loss), needEt);
          const sendCap = Math.max(0, cap - loaderEt) / (1 + loss);
          const effEt = Math.min(mostEt, sendCap);
          return {
            target,
            theirBank,
            mostEt,
            range,
            loss,
            effEt,
            demandNet: demandAidNetByRoom.get(target.room) ?? 0
          };
        })
        .filter(c => c.mostEt >= 1)
        .sort((a, b) => b.demandNet - a.demandNet || b.effEt - a.effEt || a.loss - b.loss);

      for (const { target, theirBank, mostEt, range, loss } of ranked) {
        const landDist = theirBank ? spawnNode.edges[theirBank.id]?.dist : undefined;
        if (landDist !== undefined) {
          const hBody = haulerBodyFor(mostEt, landDist, budget);
          const hScore = hBody ? scoreHaul(hBody, landDist, scoreSpawn(hBody, landDist).arrivalTtl ?? 0, mostEt) : null;
          if (hScore?.ok && loss >= hScore.consumes.energyEt / hScore.outputEt) continue;
        }
        const cap = sendCapFor(target.room, loss);
        const flowEt = Math.min(mostEt, Math.max(0, cap - termLoadBodyEt(Math.min(mostEt, cap))) / (1 + loss));
        if (flowEt < 1) continue;
        const targetFree = target.terminal?.store?.getFreeCapacity?.(RESOURCE_ENERGY) ?? 0;
        if (targetFree < MIN_LOT) {
          sentByTerm.add(target.room);
          termTargetFull = true;
          continue;
        }
        const asked = Math.min(Math.max(MIN_LOT, Math.floor(flowEt * TERMINAL_COOLDOWN)), targetFree);
        const cost =
          typeof Game !== "undefined" && Game.market?.calcTransactionCost
            ? Game.market.calcTransactionCost(asked, roomName, target.room)
            : Math.ceil(asked * loss);
        const full = Math.min(fullLot(asked, range), targetFree);
        const amount = haveEnergy >= full + cost ? full : asked;
        ops.push(
          makeOp(
            "send",
            roomName,
            { terminalNodeId: terminalNode.id, toRoom: target.room, amount, cost, range },
            { priority: 70, replaceLead: 0 }
          )
        );
        sentByTerm.add(target.room);
        sendingTerm = true;
        termLoadEt = flowEt * (1 + loss);
        termLoadNeed = amount + cost + termFuel;
        liveLeft = Math.max(0, liveLeft - termLoadEt);
        idle -= termLoadEt;
        chains.push(`send: terminal -> ${target.room} ${amount}+${cost} /${TERMINAL_COOLDOWN}t (r=${range})`);
        break;
      }

      const termFree = desk.store.getFreeCapacity?.(RESOURCE_ENERGY) ?? 0;
      if (
        sendingTerm &&
        termDist !== undefined &&
        termFree >= MIN_LOT &&
        (liveSurplusEt > 0 || liveAidEt > 0 || bankSpare(graph) > 0)
      ) {
        const termLoadId = `haul:${spawnNode.id}->${terminalNode.id}`;
        const wasLoadingTerm = prior?.ops.some(o => o.id === termLoadId && !o.retiring) ?? false;
        const targetBuffer = Math.min(
          termFree + haveEnergy,
          Math.max(termLoadNeed * 3, Math.ceil(termLoadEt * 50), 2000)
        );
        const stopBuffer = Math.min(termFree + haveEnergy, targetBuffer + 1000);
        if (haveEnergy < (wasLoadingTerm ? stopBuffer : targetBuffer)) {
          const dist = Math.max(1, termDist);
          const body = termLoadBody(termLoadEt, dist);
          const hire = body ? scoreSpawn(body, dist) : null;
          const each = body && hire ? scoreHaul(body, dist, hire.arrivalTtl ?? 0, termLoadEt) : null;
          const spare = Math.max(0, spawnCapPartsEt - spawnUsed);
          const count =
            each && each.ok
              ? Math.min(Math.ceil(termLoadEt / each.outputEt), Math.floor(spare / each.consumes.spawnPartsEt))
              : 0;
          if (body && hire && each?.ok && count >= 1) {
            ops.push(
              ...makeCrewedOp(
                "haul",
                roomName,
                {
                  spawnNodeId: spawnNode.id,
                  supply: flow("energy", spawnNode.id, termLoadEt),
                  toNodeId: terminalNode.id,
                  body,
                  count,
                  walk: 1,
                  dist
                },
                { priority: 70, replaceLead: (hire.deliveryTicks ?? 0) + 10 }
              )
            );
            const termBodyEt = count * each.consumes.energyEt;
            spawnUsed += count * each.consumes.spawnPartsEt;
            totalBodyEnergyEt += termBodyEt;
            liveLeft = Math.max(0, liveLeft - termBodyEt);
            idle -= termBodyEt;
            chains.push(
              `term-load: ${count}xH(${body.carry}C) bank -> terminal @ d=${dist} ${termLoadEt.toFixed(1)} e/t`
            );
          }
        }
      } else if (!sendingTerm && !termTargetFull && termDist !== undefined && storage && storageFree >= MIN_LOT) {
        const hasGoods = (Object.keys(desk.store) as ResourceConstant[]).some(
          r => r !== RESOURCE_ENERGY && (desk.store[r] ?? 0) > 0
        );
        const unloadReserve =
          hasGoods ||
          hasSale ||
          (yieldToClimbing && bankSpare(graph) > 0) ||
          ops.some(o => o.kind === "mineMineral" || (o.kind === "minHaul" && o.inputs.fuel > 0))
            ? Math.max(termFuel, termPrimeFuel, 5000, ...ops.map(o => (o.kind === "minHaul" ? o.inputs.fuel : 0)))
            : Math.max(termFuel, termPrimeFuel);
        const excess = haveEnergy - unloadReserve;
        const unloadMin = hasSale ? SHIPPING_FUEL : MIN_LOT;
        if (excess >= unloadMin) {
          const dist = Math.max(1, termDist);
          const rawUnloadEt = Math.min(150, Math.max(1, excess / 50));
          const inflowFloor = dist <= 1 ? (spawnNode.inflowEt ?? 0) * 1.15 : 0;
          const baseUnloadEt = Math.min(150, Math.max(rawUnloadEt, inflowFloor));
          const baseBody = termLoadBody(baseUnloadEt, dist);
          const baseHire = baseBody ? scoreSpawn(baseBody, dist) : null;
          const termUnloadId = `haul:${terminalNode.id}->${spawnNode.id}`;
          const baseLead = (baseHire?.deliveryTicks ?? 0) + 10;
          const liveCarry =
            dist <= 1
              ? creeps.reduce(
                  (max, c) =>
                    c.memory.job === termUnloadId && isAlive(c, baseLead)
                      ? Math.max(
                          max,
                          c.spawning
                            ? Math.min(
                                c.body.filter(p => p.type === CARRY).length,
                                c.body.filter(p => p.type === MOVE).length
                              )
                            : Math.min(c.getActiveBodyparts(CARRY), c.getActiveBodyparts(MOVE))
                        )
                      : max,
                  0
                )
              : 0;
          const holdLive =
            dist <= 1 &&
            liveCarry >= 2 &&
            baseBody !== null &&
            baseBody.carry > liveCarry &&
            rawUnloadEt <= haulRate(liveCarry, dist) * 1.15;
          const unloadEt = holdLive ? Math.min(baseUnloadEt, haulRate(liveCarry, dist)) : baseUnloadEt;
          const body = holdLive ? { work: 0, carry: liveCarry, move: liveCarry } : baseBody;
          const hire = holdLive && body ? scoreSpawn(body, dist) : baseHire;
          const each = body && hire ? scoreHaul(body, dist, hire.arrivalTtl ?? 0, unloadEt) : null;
          const spare = Math.max(0, spawnCapPartsEt - spawnUsed);
          const count =
            each && each.ok
              ? Math.min(Math.ceil(unloadEt / each.outputEt), Math.floor(spare / each.consumes.spawnPartsEt))
              : 0;
          if (body && hire && each?.ok && count >= 1) {
            ops.push(
              ...makeCrewedOp(
                "haul",
                roomName,
                {
                  spawnNodeId: spawnNode.id,
                  supply: flow("energy", terminalNode.id, unloadEt),
                  toNodeId: spawnNode.id,
                  body,
                  count,
                  walk: 1,
                  dist,
                  ...(unloadReserve > 0 ? { leave: unloadReserve } : {})
                },
                { priority: 75, replaceLead: (hire.deliveryTicks ?? 0) + 10 }
              )
            );
            const unloadBodyEt = count * each.consumes.energyEt;
            spawnUsed += count * each.consumes.spawnPartsEt;
            totalBodyEnergyEt += unloadBodyEt;
            liveLeft = Math.max(0, liveLeft - unloadBodyEt);
            idle -= unloadBodyEt;
            chains.push(
              `term-unload: ${count}xH(${body.carry}C) terminal -> bank @ d=${dist} ${unloadEt.toFixed(1)} e/t`
            );
          }
        }
      }
    }

    const rankedBanks = [...(graph.banks ?? [])].sort(
      (a, b) =>
        (demandAidNetByRoom.get(b.room) ?? 0) - (demandAidNetByRoom.get(a.room) ?? 0) ||
        (a.room < b.room ? -1 : a.room > b.room ? 1 : 0)
    );
    for (const bank of rankedBanks) {
      if (sentByTerm.has(bank.room)) continue;
      const theirs = levelOf(bank.room);
      if (rcl === 8 && theirs >= 8) continue;
      if (pooling && bank !== focusBank) continue;
      const demandAid = demandAidByRoom.get(bank.room) ?? 0;
      const theirTermEnergy = (graph.terminalTargets ?? []).find(t => t.room === bank.room)?.bufferedEnergy ?? 0;
      const theirStored = bank.bufferedEnergy + theirTermEnergy;
      if (!yieldToClimbing && demandAid <= 0 && (theirs > rcl || (theirs === rcl && myStored < theirStored + 5000)))
        continue;
      const wanted = Math.min(SEND_STOCK, upgradeCap(theirs) * CREEP_LIFE_TIME);
      const dist = spawnNode.edges[bank.id]?.dist;
      if (dist === undefined) continue;
      const targetFloat =
        theirs <= 2
          ? Math.min(PILE_FLOAT, Math.max(3000, 2 * dist * 30))
          : Math.min(PILE_FLOAT, Math.max(6000, 2 * dist * 60));
      const wantEt =
        demandAid > 0
          ? demandAid + (bank.inflowEt ?? 0)
          : Math.min(
              stockFlow(wanted, theirStored),
              bank.kind === "bank" ? Infinity : Math.max(0, targetFloat - bank.bufferedEnergy) / (2 * dist)
            );
      const needEt = wantEt - (bank.inflowEt ?? 0);
      const mostEt = Math.min(idle, needEt);
      if (mostEt < 1) continue;
      const quoteBody = haulerBodyFor(mostEt, dist, budget);
      if (!quoteBody) continue;
      const quoteHire = scoreSpawn(quoteBody, dist);
      const quoteEach = scoreHaul(quoteBody, dist, quoteHire.arrivalTtl ?? 0, mostEt);
      if (!quoteEach.ok) continue;
      const loss = quoteEach.consumes.energyEt / quoteEach.outputEt;
      const flowEt = Math.min(needEt, sendCapFor(bank.room, loss) / (1 + loss));
      if (flowEt < 1) continue;
      const fleet = haulerFleetFor(flowEt, dist, budget);
      const body = fleet?.body ?? quoteBody;
      const hire = fleet ? scoreSpawn(body, dist) : quoteHire;
      const each = fleet ? scoreHaul(body, dist, hire.arrivalTtl ?? 0, flowEt) : quoteEach;
      if (!each.ok) continue;
      const spare = Math.max(0, spawnCapPartsEt - spawnUsed);
      const wantCount = fleet ? fleet.count : Math.ceil(flowEt / each.outputEt);
      const count = Math.min(wantCount, Math.floor(spare / each.consumes.spawnPartsEt));
      if (count < 1) continue;
      const bodyCostEt = count * each.consumes.energyEt;
      const eachLoss = each.consumes.energyEt / each.outputEt;
      const sendLimit = sendCapFor(bank.room, eachLoss);
      const sent = Math.min(flowEt, count * each.outputEt, Math.max(0, sendLimit - bodyCostEt));
      if (sent < 1) continue;
      ops.push(
        ...makeCrewedOp(
          "haul",
          roomName,
          {
            spawnNodeId: spawnNode.id,
            supply: flow("energy", spawnNode.id, sent),
            toNodeId: bank.id,
            body,
            count,
            walk: 1,
            dist
          },
          { priority: 70, replaceLead: (hire.deliveryTicks ?? 0) + 10 }
        )
      );
      spawnUsed += count * each.consumes.spawnPartsEt;
      totalBodyEnergyEt += bodyCostEt;
      liveLeft = Math.max(0, liveLeft - sent - bodyCostEt);
      idle -= sent + bodyCostEt;
      chains.push(`send: ${count}xH(${body.carry}C) bank -> ${bank.room} @ d=${dist} ${sent.toFixed(1)} e/t`);
    }
  };
  const fillOp = ops.find((o): o is OpOf<"fill"> => o.kind === "fill");
  const fillSpawnOp = fillOp
    ? ops.find((o): o is OpOf<"spawn"> => o.kind === "spawn" && o.inputs.forId === fillOp.id)
    : undefined;
  if (
    fBody &&
    fillOp &&
    fillSpawnOp &&
    fillOp.target > 1 &&
    spawnCount === 1 &&
    graph.openSites.length === 0 &&
    spawnUsed <= 0.48 * spawnCapPartsEt
  ) {
    const deficitOps = ops.reduce(
      (sum, o) =>
        o.kind === "spawn" || o.kind === "fill" || BODILESS.includes(o.kind) || o.retiring
          ? sum
          : sum + (countOpStaff(creeps, o.id, 0) < o.target ? 1 : 0),
      0
    );
    if (deficitOps <= 1) {
      const nonFillEt = ops.reduce(
        (sum, o) => (o.kind === "spawn" && o !== fillSpawnOp ? sum + o.score.energyEt : sum),
        0
      );
      const fillDemandEt = 2.5 * nonFillEt + (yieldToClimbing ? 8 : 0);
      const steadyFCount = fillerCount(fBody, energyCapacityAvailable, spawnCount, extCap, FILLER_TRIP, fillDemandEt);
      if (steadyFCount >= 1 && steadyFCount < fillOp.target) {
        let steadyFBody = fBody;
        let [newSpawn, newFill] = makeCrewedOp(
          "fill",
          roomName,
          {
            spawnNodeId: fillSpawnOp.inputs.spawnNodeId,
            supply: fillOp.inputs.supply,
            body: fBody,
            count: steadyFCount,
            walk: fillSpawnOp.inputs.walk,
            dist: fillOp.inputs.dist
          },
          { priority: fillOp.priority, replaceLead: fillOp.replaceLead }
        );
        if (steadyFCount === 1) {
          for (let units = 4; units < fBody.carry; units++) {
            const cand: BodyShape = { work: 0, carry: units, move: units };
            if (fillerCount(cand, energyCapacityAvailable, spawnCount, extCap, FILLER_TRIP, fillDemandEt) !== 1) {
              continue;
            }
            const candSpawn = scoreSpawn(cand, fillSpawnOp.inputs.walk);
            const [candSpawnOp, candFillOp] = makeCrewedOp(
              "fill",
              roomName,
              {
                spawnNodeId: fillSpawnOp.inputs.spawnNodeId,
                supply: fillOp.inputs.supply,
                body: cand,
                count: 1,
                walk: fillSpawnOp.inputs.walk,
                dist: fillOp.inputs.dist
              },
              { priority: fillOp.priority, replaceLead: (candSpawn.deliveryTicks ?? 0) + 10 }
            );
            if (candSpawnOp.score.energyEt < newSpawn.score.energyEt) {
              steadyFBody = cand;
              newSpawn = candSpawnOp;
              newFill = candFillOp;
              break;
            }
          }
        }
        ops[ops.indexOf(fillSpawnOp)] = newSpawn;
        ops[ops.indexOf(fillOp)] = newFill;
        spawnUsed += newSpawn.score.spawnPartsEt - fillSpawnOp.score.spawnPartsEt;
        totalBodyEnergyEt += newSpawn.score.energyEt - fillSpawnOp.score.energyEt;
        const chainIdx = chains.findIndex(c => c.startsWith("filler: "));
        if (chainIdx >= 0) chains[chainIdx] = `filler: ${steadyFCount}xF(${steadyFBody.carry}C) bank -> sacs`;
      }
    }
  }
  const defenceChains = planDefence(graph, spawnNode, ops, heldRemoteCoreRooms, clearHeldCoreRooms);
  planSend();

  ops.push(...carriedWorkers(graph, ops));
  chains.push(...defenceChains, ...planScout(graph, spawnNode, ops), ...planVoyage(graph, spawnNode, ops));
  const scavenging = planScavenge(graph, spawnNode, ops, budget, spawnCapPartsEt - spawnUsed);
  spawnUsed += scavenging.spawnPartsEt;
  chains.push(...scavenging.notes);

  for (const rn of graph.relayNodes) {
    if (!rn.link || (rn.link.store?.[RESOURCE_ENERGY] ?? 0) <= 0) continue;
    if (ops.some(o => o.kind === "link" && o.inputs.supply.at === rn.id)) continue;
    const priorDest = prior?.ops.find((o): o is OpOf<"link"> => o.kind === "link" && o.inputs.supply.at === rn.id)
      ?.inputs.toNodeId;
    const dest =
      (priorDest && graph.nodes[priorDest]?.link ? graph.nodes[priorDest] : null) ??
      (ctrlNode.link ? ctrlNode : spawnNode.link ? spawnNode : null);
    if (!dest?.link) continue;
    ops.push({
      ...makeOp(
        "link",
        roomName,
        { supply: flow("energy", rn.id, 0.1), toNodeId: dest.id, range: linkRangeOf(rn.link, dest.link) },
        { priority: 440, replaceLead: 0 }
      ),
      retiring: true
    });
  }

  // Add any cp from fallback work ops.
  for (const op of ops) {
    if (op.kind === "work") expectedCpEt += rateOf(op.score, "control");
  }

  const expectedCpuPerTick = ops.reduce((s, o) => s + o.score.cpuPerBody * o.target, 0);

  const declinedSources = declined.size > 0 ? [...declined].sort() : undefined;

  return {
    tick: graph.tick,
    room: roomName,
    colony: graph.colony?.room,
    voyage: voyageKey(graph.voyage),
    ops,
    chains,
    expectedCpEt,
    expectedMinedEt: totalMinedEt,
    expectedSpawnLoad: spawnUsed,
    expectedCpuPerTick,
    ...(declinedSources ? { declinedSources } : {})
  };
}

/** From a source to the first spawn of a new room. */
const PIONEER_HAUL = 8;

/** A claimer, or enough workmen to dig out the sources of the room claimed, less those already sent. */
function planVoyage(graph: NodeGraph, spawnNode: WorldNode, ops: Op[]): string[] {
  const { voyage } = graph;
  if (!voyage) return [];
  const { to, trade, walk, gone } = voyage;
  const settler = workmanBody(graph.rooms[graph.roomName].energyCapacityAvailable);
  const body = trade === "claim" ? { work: 0, carry: 0, move: 1, claim: 1 } : settler;
  if (!body) return [];
  const wanted =
    trade === "claim" ? 1 : voyage.spots.reduce((sum, spots) => sum + workmenPerSource(body, PIONEER_HAUL, spots), 0);
  // The next builder arrives before the last one dies, even when that falls just after a plan.
  const lead = trade === "claim" ? 0 : (scoreSpawn(body, walk).deliveryTicks ?? 0) + PLAN_INTERVAL;
  const count = Math.max(0, wanted - gone.filter(left => left > lead).length);
  if (count === 0 && !crewOn(graph, crossId(trade, to))) return [];
  ops.push(
    ...makeCrewedOp(
      "cross",
      graph.roomName,
      { spawnNodeId: spawnNode.id, to, trade, body, count, walk },
      { priority: 385, replaceLead: 0 }
    )
  );
  return [`cross(${count} to ${trade} beyond ${to})`];
}

/** One scout while a room in reach needs a look. A living one keeps its job until it dies. */
function planScout(graph: NodeGraph, spawnNode: WorldNode, ops: Op[]): string[] {
  const wanted = graph.unseen.length > 0;
  if (!wanted && !crewOn(graph, `scout:${graph.roomName}`)) return [];
  ops.push(
    ...makeCrewedOp(
      "scout",
      graph.roomName,
      {
        spawnNodeId: spawnNode.id,
        homeNodeId: spawnNode.id,
        body: { work: 0, carry: 0, move: 1 },
        count: wanted ? 1 : 0,
        walk: 0
      },
      { priority: 390, replaceLead: 0 }
    )
  );
  return wanted ? [`scout(${graph.unseen.length} rooms)`] : [];
}

/** Haulers for energy that lies unused, the nearest first. When it no longer pays for a new one, whoever is on it stays
 * until it is gone. */
function planScavenge(
  graph: NodeGraph,
  spawnNode: WorldNode,
  ops: Op[],
  budget: number,
  spareParts: number
): { notes: string[]; spawnPartsEt: number } {
  const notes: string[] = [];
  let spawnPartsEt = 0;
  const { creeps } = graph.rooms[graph.roomName];
  for (const [room, find] of Object.entries(graph.spoils ?? {}).sort(([, a], [, b]) => a.dist - b.dist)) {
    const { dist, energy, refillEt } = find;
    const living = creeps.filter(c => c.memory.job === `scavenge:${room}`);
    const paying = scavengeCrew(find, budget);
    const parts = paying ? scoreSpawn(paying.body, dist).consumes.spawnPartsEt * paying.count : 0;
    const crew = paying && spawnPartsEt + parts <= spareParts ? paying : null;
    if (!crew && living.length === 0) continue;
    const { body, count, rate } = crew ?? {
      body: creepBody(living[0]),
      count: living.filter(c => !c.memory.recycle).length,
      rate: energy / CREEP_LIFE + refillEt
    };
    const [hire, op] = makeCrewedOp(
      "scavenge",
      graph.roomName,
      {
        spawnNodeId: spawnNode.id,
        room,
        supply: flow("energy", find.node.id, rate),
        toNodeId: spawnNode.id,
        dist,
        body,
        count,
        walk: dist
      },
      { priority: 380, replaceLead: roundTripOf(dist) }
    );
    ops.push(hire, crew ? op : { ...op, retiring: true });
    if (!crew) continue;
    spawnPartsEt += parts;
    notes.push(
      `scavenge(${room}): ${energy.toFixed(0)} +${refillEt.toFixed(1)}/t, ${count}x${body.carry}C @ d=${dist}`
    );
  }
  return { notes, spawnPartsEt };
}

/** The guards that would beat the raid on a home without a tower. */
function homeGuards({ rooms, roomName, raids, towers }: NodeGraph): ReturnType<typeof guardCrew> {
  const raid: Raid | undefined = raids[roomName];
  if (!raid?.npc || towers.length > 0) return null;
  return guardCrew(rooms[roomName].energyCapacityAvailable, raid, GUARDS_FOR_HOME);
}

/** Invaders give up at once in an owned room with nobody in it, so a raid no guard can be sent to beat is left alone. */
export function mustLeaveHome(graph: NodeGraph): boolean {
  const { roomName, raids, towers } = graph;
  if (graph.safe || towers.length > 0 || !raids[roomName]?.npc) return false;
  const guards = homeGuards(graph);
  if (!guards) return true;
  return !crewOn(graph, `guard:${roomName}`) && opsBodyCost(guards.body) > graph.rooms[roomName].energyAvailable;
}

/** Towers shoot at home. Elsewhere, and at home before the first tower, invaders are met by guards. */
function planDefence(
  graph: NodeGraph,
  spawnNode: WorldNode,
  ops: Op[],
  heldRemoteCoreRooms: Set<string>,
  clearHeldCoreRooms: Set<string>
): string[] {
  const { roomName, raids, towers } = graph;
  const notes: string[] = [];
  if (towers.length > 0) {
    ops.push(
      makeOp(
        "tower",
        roomName,
        { room: roomName, count: towers.length, raided: Boolean(raids[roomName]), decay: graph.towerCare?.decay ?? 0 },
        { priority: 600, replaceLead: 0 }
      )
    );
  }
  const guarded = graph.rooms[roomName].creeps
    .map(c => c.memory.job ?? "")
    .filter(job => job.startsWith("guard:"))
    .map(job => job.slice(6));
  for (const room of new Set([...Object.keys(raids), ...guarded])) {
    const raid: Raid | undefined = raids[room];
    const walks = graph.sourceNodes.filter(s => s.room === room).map(s => walkTo(graph, s.id));
    const walk = room === roomName || walks.length === 0 ? 0 : Math.min(...walks);
    const away = raid?.npc ? guardCrew(graph.rooms[roomName].energyCapacityAvailable, raid, GUARDS_FOR_REMOTE) : null;
    const crew = room === roomName ? homeGuards(graph) : away;
    const inTime = crew && raid.until - graph.tick > (scoreSpawn(crew.body, walk).deliveryTicks ?? 0) + 50;
    if (!inTime && !crewOn(graph, `guard:${room}`)) continue;
    const body = crew?.body ?? { work: 0, carry: 0, move: 1, ranged: 1 };
    ops.push(
      ...makeCrewedOp(
        "guard",
        roomName,
        { spawnNodeId: spawnNode.id, room, body, count: inTime ? crew.count : 0, walk },
        { priority: 600, replaceLead: 0 }
      )
    );
    if (inTime) notes.push(`guard(${room}): ${crew.count}x${crew.body.ranged}R`);
  }
  const coreRooms = graph.rooms[roomName].creeps
    .map(c => c.memory.job ?? "")
    .filter(job => job.startsWith("clearCore:"))
    .map(job => job.slice(10));
  for (const room of new Set([...Object.keys(graph.cores ?? {}), ...coreRooms])) {
    const core = graph.cores?.[room];
    const active = Boolean(core && !raids[room] && (!heldRemoteCoreRooms.has(room) || clearHeldCoreRooms.has(room)));
    const body = coreBusterBody(graph.rooms[roomName].energyCapacityAvailable);
    if ((!active || !body) && !crewOn(graph, `clearCore:${room}`)) continue;
    const useBody = body ?? { work: 0, carry: 0, move: 1, attack: 1 };
    const walks = graph.sourceNodes.filter(s => s.room === room).map(s => walkTo(graph, s.id));
    const walk = room === roomName || walks.length === 0 ? 0 : Math.min(...walks);
    ops.push(
      ...makeCrewedOp(
        "clearCore",
        roomName,
        {
          spawnNodeId: spawnNode.id,
          room,
          x: core?.x ?? 25,
          y: core?.y ?? 25,
          body: useBody,
          count: active && body ? 1 : 0,
          walk
        },
        { priority: 500, replaceLead: 0 }
      )
    );
    if (active && body) notes.push(`clearCore(${room}): ${body.attack}A`);
  }
  return notes;
}

function simulateParallelClaim(
  held: number,
  walk: number,
  crew: { start: number; end: number; claims: number }[],
  claim: number,
  slots: number,
  maxWaves = 20
): { opensIn: number; added: number; reliefNeeded: boolean } {
  const workTicks = CLAIM_LIFE - walk;
  const spawnT = 2 * claim * SPAWN_TICKS_PER_PART;
  const active = crew.filter(c => c.end > c.start && c.claims > 0).map(c => ({ ...c }));
  let spawnClock = 0;
  let added = 0;
  let reliefNeeded = false;
  const scheduleOne = (earliestStart: number): void => {
    const start = Math.max(spawnClock + spawnT + walk, earliestStart);
    spawnClock = Math.max(spawnClock, start - walk - spawnT) + spawnT;
    active.push({ start, end: start + workTicks, claims: claim });
    added++;
  };
  while (active.length < slots && added < maxWaves) scheduleOne(0);
  let rem = held;
  let t = 0;
  let waves = 0;
  while (rem > 0 && waves < maxWaves) {
    let nextT = Infinity;
    let rate = 1;
    for (const c of active) {
      if (c.start > t && c.start < nextT) nextT = c.start;
      if (c.end > t && c.end < nextT) nextT = c.end;
      if (c.start <= t && c.end > t) rate += c.claims;
    }
    if (!Number.isFinite(nextT)) return { opensIn: t + Math.ceil(rem / rate), added, reliefNeeded };
    const drop = (nextT - t) * rate;
    if (drop >= rem) return { opensIn: t + Math.ceil(rem / rate), added, reliefNeeded };
    rem -= drop;
    t = nextT;
    let endedCount = 0;
    for (let i = active.length - 1; i >= 0; i--) {
      if (active[i].end <= t) {
        active.splice(i, 1);
        endedCount++;
      }
    }
    if (endedCount > 0 && active.length < slots) {
      if (crew.length > 0) reliefNeeded = true;
      while (active.length < slots && waves < maxWaves) {
        scheduleOne(t);
        waves++;
      }
    }
  }
  return { opensIn: t + rem, added, reliefNeeded };
}

function claimShift(
  graph: NodeGraph,
  {
    job,
    controllerNodeId,
    walk,
    gainEt,
    maxSpots = 1,
    spawnLeft = Infinity
  }: { job: string; controllerNodeId: string; walk: number; gainEt: number; maxSpots?: number; spawnLeft?: number },
  budget: number
): { body: OpsBodyShape; count: number; replaceLead: number } {
  const held0 = Math.max(0, (graph.nodes[controllerNodeId]?.heldUntil ?? 0) - graph.tick);
  const lifeOf = (c: Creep): number => c.ticksToLive ?? CLAIM_LIFE;
  const crew = graph.rooms[graph.roomName].creeps
    .filter(c => c.memory.job === job)
    .sort((a, b) => lifeOf(a) - lifeOf(b));
  const isRelief = crew.length > 0;
  if (maxSpots > 1 && held0 > 0 && CLAIM_LIFE - walk > 0) {
    const pairCost = opsBodyCost({ work: 0, carry: 0, move: 1, claim: 1 });
    const most = Math.min(Math.floor(budget / pairCost), 25);
    const intervals = crew.map(c => ({
      start: c.memory.arrived ? 0 : walk,
      end: lifeOf(c),
      claims: c.spawning ? c.body.filter(p => p.type === CLAIM).length : c.getActiveBodyparts(CLAIM)
    }));
    const workTicks = Math.max(1, CLAIM_LIFE - walk);
    const slotsCap = Math.max(1, maxSpots);
    let best: { body: OpsBodyShape; count: number; replaceLead: number; worth: number } | null = null;
    if (!isRelief) {
      best = {
        body: { work: 0, carry: 0, move: 1, claim: 1 },
        count: 0,
        replaceLead: 0,
        worth: -gainEt * held0
      };
    }
    for (let claim = 1; claim <= most; claim++) {
      const singlePartsEt = (2 * claim) / workTicks;
      const candBody: OpsBodyShape = { work: 0, carry: 0, move: claim, claim };
      for (let slots = 1; slots <= slotsCap; slots++) {
        if (slots > 1 && slots * singlePartsEt > Math.max(singlePartsEt, spawnLeft)) break;
        const sim = simulateParallelClaim(held0, walk, intervals, claim, slots);
        const worth = -gainEt * sim.opensIn - sim.added * claim * pairCost;
        if (best && worth <= best.worth) continue;
        const count = slots;
        const replaceLead =
          crew.length >= count && sim.reliefNeeded ? (scoreSpawn(candBody, walk).deliveryTicks ?? 0) + 10 : 0;
        best = { body: candBody, count, replaceLead, worth };
      }
    }
    if (best) return { body: best.body, count: best.count, replaceLead: best.replaceLead };
  }
  let held = held0;
  let clock = 0;
  for (const c of crew) {
    const from = Math.max(clock, c.memory.arrived ? 0 : walk);
    const works = Math.max(0, lifeOf(c) - from);
    const claims = c.spawning ? c.body.filter(p => p.type === CLAIM).length : c.getActiveBodyparts(CLAIM);
    held -= from - clock + works * (claims + 1);
    clock = from + works;
  }
  const plan = held >= 0 ? claimerFor(budget, { held: isRelief ? held + walk : held, walk, gainEt }) : null;
  if (!plan) return { body: { work: 0, carry: 0, move: 1, claim: 1 }, count: 1, replaceLead: 0 };
  const { body, waits } = plan;
  return {
    body,
    count: waits && !isRelief ? 0 : 1,
    replaceLead: isRelief && !waits ? (scoreSpawn(body, walk).deliveryTicks ?? 0) + 10 : 0
  };
}

/** A breaker for the wall in front of a source or a controller, when what it opens nets more than the breaking costs. */
function planBreach(
  graph: NodeGraph,
  spawnNode: WorldNode,
  shut: WorldNode,
  wall: Wall,
  open: { atLeast: BodyShape; walk: number; gainEt: number; priority: number }
): { ops: [OpOf<"spawn">, OpOf<"breach">]; note: string } | null {
  const { hits, x, y } = wall;
  const { atLeast, walk, gainEt, priority } = open;
  const plan = breakerBody(graph.rooms[graph.roomName].energyCapacityAvailable, atLeast, {
    hits,
    walk,
    gainEt,
    horizon: BREACH_HORIZON
  });
  if (!plan) return null;
  const { body, worth, opensIn, lives } = plan;
  const lead = lives > 1 ? scoreSpawn(body, walk).deliveryTicks ?? 0 : 0;
  return {
    ops: makeCrewedOp(
      "breach",
      graph.roomName,
      { spawnNodeId: spawnNode.id, nodeId: shut.id, wall: { x, y }, hits, body, count: 1, walk },
      { priority, replaceLead: lead }
    ),
    note: `breach(${shut.room} ${x},${y}): ${hits} hits, ${body.work}W, open in ${opensIn}t, worth ${worth.toFixed(0)}`
  };
}

/** The hunter that opens each keeper room, by room. */
function planHunts(
  graph: NodeGraph,
  spawnNode: WorldNode,
  boostCtx: RoomBoostCtx | null = null,
  market?: Market,
  oreStock?: (ore: ResourceConstant) => number,
  capOreStock?: (ore: ResourceConstant) => number
): Map<string, [OpOf<"spawn">, OpOf<"hunt">]> {
  const hunts = new Map<string, [OpOf<"spawn">, OpOf<"hunt">]>();
  const budget = graph.rooms[graph.roomName].energyCapacityAvailable;
  const liveBoostedHunterOf = (room: string, attack: AttackBoost, replaceLead: number): boolean =>
    graph.rooms[graph.roomName].creeps.some(
      c =>
        !c.spawning &&
        (c.ticksToLive ?? 0) > replaceLead &&
        c.memory.job === `hunt:${room}` &&
        c.body.some(p => p.type === ATTACK && p.boost === attack)
    );
  const pickHunter = (
    room: string,
    lairs: number,
    lap: number,
    walk: number
  ): {
    body: NonNullable<ReturnType<typeof hunterBody>>;
    boost?: BoostInputLocal;
    energyEt: number;
    holdReplace?: boolean;
  } | null => {
    const plainBody = hunterBody(budget, lairs, lap);
    const walkLap = Math.max(lap, 1.1 * lap);
    const plainKeep =
      plainBody && lairs >= 4 ? Math.min(1, SOURCE_REGEN_TICKS / huntCycleTicks(plainBody, {}, lairs, walkLap)) : 1;
    let body = plainBody;
    let boost: BoostInputLocal | undefined;
    let holdReplace = false;
    if (boostCtx) {
      const plainBill = plainBody
        ? opsBodyCost(plainBody) / Math.max(1, scoreSpawn(plainBody, walk).arrivalTtl ?? 1)
        : 0;
      const availAttack = ATTACK_BOOSTS.filter(
        m => (boostCtx.owned[m] ?? 0) >= BOOST_MINERAL_PER_PART || (!plainBody && liveBoostedHunterOf(room, m, 0))
      );
      const availHeal = HEAL_BOOSTS.filter(m => (boostCtx.owned[m] ?? 0) >= BOOST_MINERAL_PER_PART);
      const availMove = MOVE_BOOSTS.filter(m => (boostCtx.owned[m] ?? 0) >= BOOST_MINERAL_PER_PART);
      const profiles: BoostProfile[] = [];
      for (const attack of availAttack) profiles.push({ attack });
      for (const heal of availHeal) profiles.push({ heal });
      for (const move of availMove) profiles.push({ move });
      for (const attack of availAttack) {
        for (const heal of availHeal) profiles.push({ attack, heal });
        for (const move of availMove) profiles.push({ attack, move });
      }
      for (const heal of availHeal) {
        for (const move of availMove) profiles.push({ heal, move });
      }
      for (const attack of availAttack) {
        for (const heal of availHeal) {
          for (const move of availMove) profiles.push({ attack, heal, move });
        }
      }
      const plainSpawnParts = plainBody ? scoreSpawn(plainBody, walk).consumes.spawnPartsEt : 0;
      let bestGain = 0;
      for (const profile of profiles) {
        const candidates: NonNullable<ReturnType<typeof hunterBody>>[] = [];
        const sized = hunterBody(budget, lairs, lap, profile);
        if (sized) candidates.push(sized);
        if (plainBody && plainKeep < 1 && !profile.move && (profile.attack || profile.heal)) {
          candidates.push(plainBody);
        }
        for (const candBody of candidates) {
          const doses = boostDosesFor(candBody, profile);
          const candSpawn = scoreSpawn(candBody, walk);
          const candTtl = candSpawn.arrivalTtl ?? 0;
          if (candTtl <= 0) continue;
          const hasAllParts = doses.length > 0 && doses.every(d => hasBoostParts(boostCtx, d.mineral, d.parts));
          const liveCovered = Boolean(!plainBody && profile.attack && liveBoostedHunterOf(room, profile.attack, 0));
          if (
            doses.length === 0 ||
            (!hasAllParts &&
              !doses.every(
                d => hasBoostParts(boostCtx, d.mineral, d.parts) || (d.mineral === profile.attack && liveCovered)
              ))
          )
            continue;
          const candBill = opsBodyCost(candBody) / candTtl;
          const extraOut = plainBody
            ? plainKeep < 1 && !profile.move && candBody === plainBody
              ? (graph.dens?.[room]?.sources ?? 0) *
                KEEPER_SOURCE_RATE *
                Math.max(
                  0,
                  Math.min(1, SOURCE_REGEN_TICKS / huntCycleTicks(candBody, profile, lairs, walkLap)) - plainKeep
                )
              : 0
            : lairs * KEEPER_SOURCE_RATE;
          const priced = priceBoost(
            boostCtx,
            doses,
            plainBill,
            candBill,
            extraOut,
            candTtl,
            plainSpawnParts,
            candSpawn.consumes.spawnPartsEt
          );
          if (!priced.worthwhile || priced.netGainEt <= bestGain + 1e-6) continue;
          bestGain = priced.netGainEt;
          body = candBody;
          boost = { minerals: boostProfileMinerals(profile), labNodeId: boostCtx.labNodeId };
          holdReplace = !hasAllParts && liveCovered;
        }
      }
    }
    if (!body && !plainBody) {
      for (const attack of ATTACK_BOOSTS) {
        const candBody = hunterBody(budget, lairs, lap, { attack });
        if (!candBody) continue;
        if (liveBoostedHunterOf(room, attack, 0)) {
          body = candBody;
          boost = { minerals: [attack], labNodeId: boostCtx?.labNodeId };
          holdReplace = true;
          break;
        }
      }
    }
    if (!body) return null;
    const ttl = Math.max(1, scoreSpawn(body, walk).arrivalTtl ?? 1);
    return { body, boost, energyEt: opsBodyCost(body) / ttl, ...(holdReplace ? { holdReplace } : {}) };
  };
  const skMineralPays = (room: string, extraHuntEt: number): boolean => {
    const noMarket = !market || creditWorth(market) === null;
    const labCount = graph.labNode?.labs?.length ?? 0;
    const mins = (graph.remoteMinerals ?? []).filter(
      n => n.room === room && n.extractor && n.mineral && n.mineral.mineralAmount > 0
    );
    if (mins.length === 0 || !graph.hasStorage) return false;
    for (const node of mins) {
      const ore = node.mineral!;
      const stock = oreStock ? oreStock(ore.mineralType) : 0;
      const capStock = capOreStock ? capOreStock(ore.mineralType) : stock;
      if (noMarket && !hasNoMarketLabNeed(graph, labCount, ore.mineralType, stock)) continue;
      if (capStock >= (noMarket ? NOMARKET_CATALYST_CAP : ORE_CAP)) continue;
      const to = graph.terminalNode && node.edges[graph.terminalNode.id] ? graph.terminalNode : spawnNode;
      const dist = edgeDist(graph, node.id, to.id) + 1;
      const walk = walkTo(graph, node.id);
      if (!Number.isFinite(dist)) continue;
      const worth = effectiveWorth(ore.mineralType, market);
      const crew = mineralCrewOf(1, budget, dist, walk, worth, ore.mineralAmount);
      if (!crew) continue;
      const minerCost = scoreMineMineral(
        crew.miner,
        scoreSpawn(crew.miner, walk).arrivalTtl ?? 0,
        ore.mineralAmount,
        worth
      ).consumes.energyEt;
      const haulerCost = scoreHaulMineral(
        crew.hauler,
        dist,
        scoreSpawn(crew.hauler, walk).arrivalTtl ?? 0,
        crew.rate,
        worth
      ).consumes.energyEt;
      if (crew.rate * worth > minerCost + haulerCost + extraHuntEt) return true;
    }
    return false;
  };
  for (const [room, den] of Object.entries(graph.dens ?? {})) {
    if (den.hunterDonor) continue;
    const base = pickHunter(room, den.sources, den.lap, den.walk);
    let chosen = base;
    let lairs = den.sources;
    const minLairs = den.mineralLairs ?? [];
    if (minLairs.length > 0) {
      const totalLairs = den.sources + minLairs.length;
      const fullLap = den.sources > 0 ? Math.max(den.mineralLap ?? 0, den.lap + 40) : 1;
      const full = pickHunter(room, totalLairs, fullLap, den.walk);
      if (full) {
        const extraEt = base ? Math.max(0, full.energyEt - base.energyEt) : full.energyEt;
        const baseOut =
          base && den.sources > 0 && !base.boost
            ? keeperOutShare(base.body, den.sources, (1.1 * den.lap) / den.sources)
            : 0;
        const fullOut =
          den.sources > 0 && !full.boost ? keeperOutShare(full.body, totalLairs, (1.1 * fullLap) / totalLairs) : 0;
        const extraOutEt =
          base && !base.boost && !full.boost ? den.sources * KEEPER_SOURCE_RATE * Math.max(0, fullOut - baseOut) : 0;
        if (skMineralPays(room, extraEt + extraOutEt)) {
          chosen = full;
          lairs = totalLairs;
        }
      }
    }
    if (!chosen) continue;
    const { body, boost, holdReplace } = chosen;
    const lead = scoreSpawn(body, den.walk).deliveryTicks ?? 0;
    hunts.set(
      room,
      makeCrewedOp(
        "hunt",
        graph.roomName,
        {
          spawnNodeId: spawnNode.id,
          room,
          lairs,
          body,
          count: 1,
          walk: den.walk,
          ...(boost ? { boost } : {})
        },
        { priority: 380, replaceLead: holdReplace ? 0 : lead + HUNTER_LEAD }
      )
    );
  }
  return hunts;
}

/** Pick the single next spawn order using one headcount and chain-first priority:
 *   1. Heartbeat (emergency recovery)
 *   2. First body (have === 0) of each op in priority order so a complete
 *      mine -> haul -> upgrade chain turns on immediately instead of buying
 *      6 miners with 0 haulers waiting on +1 e/t spawn regen.
 *   3. Remaining bodies in priority order (mines, then hauls, then upgraders). */
/** The choice and what it was made from, so a run log can say why. */
export interface SpawnPick {
  op: Op | null;
  ready: boolean;
  rule: string;
  queue: { id: string; have: number; target: number; cost: number }[];
  savings: number;
}

const QUEUE_SHOWN = 6;

function spawnPick(
  op: Op | null,
  ready: boolean,
  rule: string,
  list: { op: Op; have: number }[],
  savings: number
): SpawnPick {
  const len = list.length < QUEUE_SHOWN ? list.length : QUEUE_SHOWN;
  const queue = new Array<{ id: string; have: number; target: number; cost: number }>(len);
  for (let i = 0; i < len; i++) {
    const x = list[i];
    queue[i] = { id: x.op.id, have: x.have, target: x.op.target, cost: opsBodyCost(x.op.body) };
  }
  return { op, ready, rule, queue, savings };
}

/** Pick an idle spawn for `hire`, preferring spawns not adjacent to a post tile when the job has no posts. */
export function chooseSpawn(
  able: StructureSpawn[],
  hire: Pick<OpOf<"spawn">["inputs"], "at" | "posts">,
  walks: Record<string, Record<string, number>>,
  postTiles: readonly { x: number; y: number }[]
): StructureSpawn {
  const isPostJob = (hire.posts?.length ?? 0) > 0;
  const nonPost = !isPostJob && postTiles.length > 0 ? able.filter(s => postTiles.every(p => cheb(s.pos, p) > 1)) : [];
  const pool = nonPost.length > 0 ? nonPost : able;
  const steps = (s: StructureSpawn) => walks[s.name]?.[hire.at] ?? Infinity;
  return pool.reduce((best, s) => (steps(s) < steps(best) ? s : best));
}

/** Who works at what, and which jobs still want hands. */
function headcount(graph: NodeGraph, plan: OpPlan, hired?: Map<string, number>) {
  const { creeps } = graph.rooms[graph.roomName];
  const ops = plan.ops;
  const nodes = graph.nodes;
  const byJob = new Map<string, Creep[]>();
  const haulFromSource = new Set<string>();
  for (const c of creeps) {
    const job = c.memory.job;
    if (!job) continue;
    let list = byJob.get(job);
    if (!list) {
      list = [];
      byJob.set(job, list);
    }
    list.push(c);
    if (isAlive(c, 0) && isHaulJob(job)) {
      const arrow = job.indexOf("->");
      if (arrow > 0) haulFromSource.add(job.slice(job.indexOf(":") + 1, arrow));
    }
  }
  const jobCreeps = (id: string): Creep[] => byJob.get(id) ?? EMPTY_CREEPS;
  const upgradeJobStaff = (op: OpOf<"upgrade">, lead: number): number => {
    const unit = Math.max(1, op.body.work);
    const jc = jobCreeps(op.id);
    let work = 0;
    let whole = 0;
    let pooled = 0;
    for (const c of jc) {
      if (!isAlive(c, lead)) continue;
      const w = c.getActiveBodyparts(WORK);
      work += w;
      const share = c.spawning ? 1 : Math.min(1, w / unit);
      if (share >= 0.75) whole++;
      else pooled += share;
    }
    return Math.max(Math.round(work / unit), whole + Math.floor(pooled + 1e-9));
  };
  const haulSaturated = (op: HaulOp, lead: number): boolean => {
    const dist = op.inputs.dist;
    const need = rateOf(op.score, "energy");
    if (op.target < 1 || !(dist > 0) || !(need > 0)) return false;
    const jc = jobCreeps(op.id);
    let liveCount = 0;
    let hasOther = false;
    let liveCarry = 0;
    const opCarry = op.body.carry;
    const isHaul = op.kind === "haul";
    for (const c of jc) {
      const spawning = c.spawning;
      if (!spawning && (c.ticksToLive ?? 0) <= lead) continue;
      let parts: number;
      let move: number;
      if (spawning) {
        let cParts = 0;
        let mParts = 0;
        const body = c.body;
        if (body) {
          for (const part of body) {
            if (part.type === CARRY) cParts++;
            else if (part.type === MOVE) mParts++;
          }
        }
        parts = cParts || opCarry;
        move = cParts > 0 ? mParts : op.body.move;
      } else {
        parts = c.getActiveBodyparts(CARRY);
        move = c.getActiveBodyparts(MOVE);
      }
      if (parts <= 0 || move <= 0) continue;
      liveCount++;
      if (parts !== opCarry) hasOther = true;
      const pace = isHaul && parts > move ? Math.ceil(parts / move) : 1;
      liveCarry += (parts * 2) / (pace + 1);
    }
    if (!hasOther || (op.target === 1 && liveCount < 2)) return false;
    liveCarry += (hired?.get(op.id) ?? 0) * opCarry;
    return liveCarry > 0 && haulRate(liveCarry, dist) >= need - 1e-6;
  };
  const isSmallBuild = (op: OpOf<"build">): boolean => isSmallBuildOp(graph.openSites, op);
  const mineJobStaff = (jc: Creep[], op: OpOf<"mine">, lead: number): number => {
    const body = op.body;
    const bWork = body.work;
    const bCarry = bWork < SOURCE_SATURATION_WORK ? 0 : body.carry;
    const bClaim = body.claim;
    const sourceRate = op.inputs.sourceRate;
    let work = 0;
    let whole = 0;
    let pooled = 0;
    for (const c of jc) {
      const spawning = c.spawning;
      if (!spawning && (c.ticksToLive ?? 0) <= lead) continue;
      const cw = c.getActiveBodyparts(WORK);
      work += cw;
      let share = 1;
      if (!spawning) {
        if (bWork) {
          const s = cw / bWork;
          if (s <= 0) share = 0;
          else if (s < share) share = s;
        }
        if (share > 0 && bCarry) {
          const s = c.getActiveBodyparts(CARRY) / bCarry;
          if (s <= 0) share = 0;
          else if (s < share) share = s;
        }
        if (share > 0 && bClaim) {
          const s = c.getActiveBodyparts(CLAIM) / bClaim;
          if (s <= 0) share = 0;
          else if (s < share) share = s;
        }
      }
      if (share >= 0.75) whole++;
      else pooled += share;
    }
    if (work * HARVEST_POWER >= sourceRate) return op.target;
    return whole + Math.floor(pooled + 1e-9) + (hired?.get(op.id) ?? 0);
  };
  const staffOf = (op: Op, lead: number): number => {
    const jc = jobCreeps(op.id);
    return op.kind === "upgrade"
      ? upgradeJobStaff(op, lead) + (hired?.get(op.id) ?? 0)
      : op.kind === "mine"
      ? mineJobStaff(jc, op, lead)
      : isHaulLike(op) && haulSaturated(op, lead)
      ? op.target
      : (op.kind === "build"
          ? buildDesignStaff(graph.openSites, jc, op, lead)
          : op.kind === "fill" || isHaulLike(op)
          ? jobDesignStaff(jc, op, lead)
          : mixedStaff(jc, op, lead)) + (hired?.get(op.id) ?? 0);
  };
  const mineBySource = new Map<string, OpOf<"mine">>();
  const minesByCtrl = new Map<string, OpOf<"mine">[]>();
  let settlingBuilds: Set<string> = EMPTY_STRINGS;
  let settlers: Set<string> | undefined;
  const colonyRoom = graph.colony?.room;
  const spawnNode = graph.spawnNode;
  const ctrlNode = graph.controllerNode;
  const spawnId = spawnNode?.id;
  const ctrlId = ctrlNode?.id;
  const checkBuildersFirst =
    spawnNode !== undefined && (ctrlNode?.controller?.ticksToDowngrade ?? Infinity) >= DOWNGRADE_GUARD;
  let buildersFirst = false;
  let ctrlFedApart = false;
  for (const op of ops) {
    if (op.kind === "mine") {
      const srcId = op.inputs.sourceNodeId;
      if (!mineBySource.has(srcId)) mineBySource.set(srcId, op);
      const cid = nodes[srcId]?.controllerNodeId;
      if (cid) {
        let list = minesByCtrl.get(cid);
        if (!list) {
          list = [];
          minesByCtrl.set(cid, list);
        }
        list.push(op);
      }
    }
    if (
      checkBuildersFirst &&
      !buildersFirst &&
      op.kind === "build" &&
      op.inputs.supply?.at === spawnId &&
      op.inputs.site?.structureType !== STRUCTURE_ROAD
    ) {
      buildersFirst = true;
    }
    if (!ctrlFedApart && toNodeOf(op) === ctrlId && fromNodeOf(op) !== spawnId) {
      ctrlFedApart = true;
    }
  }
  if (colonyRoom) {
    for (const op of ops) {
      if (op.kind === "build" && op.inputs.site.room === colonyRoom) {
        if (settlingBuilds === EMPTY_STRINGS) settlingBuilds = new Set<string>();
        settlingBuilds.add(op.id);
        const miner = mineBySource.get(op.inputs.supply?.at ?? "");
        if (miner) {
          if (!settlers) settlers = new Set<string>();
          settlers.add(miner.id);
        }
      }
    }
  }
  const reserveRemTicks = (op: Op): number => {
    if (op.kind !== "reserve") return 0;
    const ctrl = nodes[op.inputs.controllerNodeId];
    return ctrl?.reservedUntil ? Math.max(0, ctrl.reservedUntil - (graph.tick ?? 0)) : 0;
  };
  const crewOf = (id: string): number => countJobStaff(jobCreeps(id), 0) + (hired?.get(id) ?? 0);
  const claimPartsOf = (c: Creep, fallback: number): number =>
    c.spawning
      ? c.body?.reduce((sum, p) => sum + (p.type === CLAIM ? 1 : 0), 0) || fallback
      : c.getActiveBodyparts(CLAIM);
  const reserveLiveClaims = (op: Op): number => {
    if (op.kind !== "reserve") return 0;
    const bodyClaim = op.body.claim ?? 0;
    let total = (hired?.get(op.id) ?? 0) * bodyClaim;
    for (const c of jobCreeps(op.id)) {
      if (isAlive(c, 0)) total += claimPartsOf(c, bodyClaim);
    }
    return total;
  };
  const reserveNetGain = (op: Op): number => {
    if (op.kind !== "reserve") return 0;
    const claim = reserveLiveClaims(op) + (op.body.claim ?? 0);
    if (claim <= 0) return 0;
    const walk = op.inputs.crew?.walk ?? Math.max(0, op.replaceLead - 15);
    return (claim - 1) * Math.max(0, CLAIM_LIFE - walk);
  };
  const isCushionedReserve = (op: Op): boolean => op.kind === "reserve" && reserveRemTicks(op) > RESERVE_CUSHION;
  const minersOf = (op: Op): Op | undefined =>
    op.kind === "build" ? mineBySource.get(op.inputs.supply?.at ?? "") : undefined;
  const unfedBuild = (op: Op): boolean => {
    const miners = minersOf(op);
    return miners !== undefined && crewOf(miners.id) === 0;
  };
  const settlingMinerStaffed = (op: Op): boolean => {
    const miner = minersOf(op);
    return miner !== undefined && crewOf(miner.id) > 0;
  };
  const settles = (op: Op): boolean =>
    (op.kind === "claim" && op.inputs.controllerNodeId === graph.colony?.controllerNodeId) ||
    (op.kind === "breach" && op.inputs.nodeId === graph.colony?.controllerNodeId) ||
    op.kind === "cross" ||
    Boolean(settlers?.has(op.id)) ||
    settlingBuilds.has(op.id);
  const isCtrlHaul = (op: Op): boolean => isHaulLike(op) && op.priority === 200;
  const waitingForMiner = (op: Op): boolean => {
    if (!isHaulLike(op) || isCtrlHaul(op)) return false;
    const srcId = op.inputs.supply.at;
    const src = nodes[srcId];
    if (!src || src.kind !== "source" || src.room === graph.roomName || (src.bufferedEnergy ?? 0) > 0) return false;
    const miners = jobCreeps(`mine:${srcId}`);
    let hasMiner = false;
    for (const c of miners) {
      if (isAlive(c, 0)) {
        hasMiner = true;
        break;
      }
    }
    if (!hasMiner) return false;
    const mineOp = mineBySource.get(srcId);
    const walk = mineOp?.inputs.crew?.walk ?? walkTo(graph, srcId);
    if (!Number.isFinite(walk)) return false;
    const hWalk = op.inputs.crew?.walk ?? walk;
    for (const h of jobCreeps(op.id)) {
      if (!h.spawning && ((h.store?.energy ?? 0) > 0 || (h.ticksToLive ?? CREEP_LIFE) < CREEP_LIFE - hWalk)) {
        return false;
      }
    }
    const srcEdge = spawnNode?.edges?.[srcId];
    const roaded = Boolean(srcEdge?.roaded);
    let soonest = Infinity;
    for (const c of miners) {
      if (!isAlive(c, 0)) continue;
      if (!c.spawning && c.room?.name === src.room && c.pos && cheb(c.pos, src) <= 2) return false;
      const body = c.spawning && mineOp ? mineOp.body : creepBody(c);
      const pace = roaded ? Math.max(1, Math.ceil(body.work / Math.max(1, body.move * 2))) : walkPace(body);
      const spawnLeft = c.spawning
        ? (c.body?.length ?? (mineOp ? opsPartCount(mineOp.body) : 0)) * SPAWN_TICKS_PER_PART
        : 0;
      const age = c.spawning ? 0 : Math.max(0, CREEP_LIFE - (c.ticksToLive ?? CREEP_LIFE));
      const byAge = Math.max(0, edgeWalkTicks(body, walk, srcEdge) - age);
      const byPos = !c.spawning && c.pos && c.room?.name ? roomsRange(c.pos, src) * pace : 0;
      const eta = spawnLeft + (c.room?.name === src.room && c.pos ? byPos : Math.max(byAge, byPos));
      if (eta < soonest) soonest = eta;
    }
    const hEta = scoreSpawn(op.body, hWalk).deliveryTicks ?? 0;
    return soonest > hEta;
  };
  const idleReservation = (op: Op): boolean => {
    if (op.kind !== "reserve") return false;
    const mines = minesByCtrl.get(op.inputs.controllerNodeId);
    if (!mines || mines.length === 0) return false;
    const rem = reserveRemTicks(op);
    const activeLow = rem > 0 && rem <= RESERVE_CUSHION;
    for (const m of mines) {
      if (countJobStaff(jobCreeps(m.id), 0) + (hired?.get(m.id) ?? 0) === 0) continue;
      if (haulFromSource.has(m.inputs.sourceNodeId) || activeLow) return false;
      let waitingHaul = false;
      for (const h of ops) {
        if (isHaulLike(h) && !isCtrlHaul(h) && h.inputs.supply.at === m.inputs.sourceNodeId && waitingForMiner(h)) {
          waitingHaul = true;
          break;
        }
      }
      if (!waitingHaul) return false;
    }
    return true;
  };
  const sinkWaitsForBuild = (op: Op): boolean =>
    buildersFirst &&
    ((op.kind === "upgrade" && !ctrlFedApart) || isCtrlHaul(op)) &&
    (spawnNode?.bufferedEnergy ?? 0) < opsBodyCost(op.body);
  const hasCriticalRoad = hasCriticalRoadOf(graph.damagedRoads);
  let hasRaids = false;
  const raids = graph.raids;
  if (raids) {
    for (const k in raids) {
      if (raids[k]) {
        hasRaids = true;
        break;
      }
    }
  }
  let hasCutOff = false;
  const cutOff = graph.cutOff;
  if (cutOff) {
    for (const k in cutOff) {
      if (cutOff[k]) {
        hasCutOff = true;
        break;
      }
    }
  }
  const staffed: Op[] = [];
  const understaffed: { op: Op; have: number }[] = [];
  for (const op of ops) {
    if (
      op.retiring ||
      BODILESS_SET.has(op.kind) ||
      (hasRaids && raidedRoom(graph, op)) ||
      (hasCutOff && isCutOff(graph, op)) ||
      (hasRaids && op.kind === "hunt" && op.inputs.room !== graph.roomName && raids[op.inputs.room]) ||
      idleReservation(op) ||
      unfedBuild(op) ||
      waitingForMiner(op) ||
      sinkWaitsForBuild(op) ||
      (op.kind === "repair" && !hasCriticalRoad)
    ) {
      continue;
    }
    staffed.push(op);
    const have = staffOf(op, op.replaceLead);
    if (have < op.target) understaffed.push({ op, have });
  }
  return {
    byJob,
    haulFromSource,
    jobCreeps,
    upgradeJobStaff,
    staffOf,
    idleReservation,
    reserveRemTicks,
    reserveNetGain,
    isCushionedReserve,
    crewOf,
    settlingBuilds,
    settlingMinerStaffed,
    settles,
    isCtrlHaul,
    isSmallBuild,
    sinkWaitsForBuild,
    spawnNode,
    ctrlNode,
    ctrlFedApart,
    staffed,
    understaffed,
    minesByCtrl
  };
}

/** A room this tick: its plan, and who has no work in it. */
export interface Home {
  graph: NodeGraph;
  plan: OpPlan;
  idle: Creep[];
}

type Station = Pick<WorldNode, "id" | "room" | "x" | "y">;

export interface Adoption {
  creep: Creep;
  op: Op;
  from: Home;
  to: Home;
  worth: number;
}

/** What `c` saves on a new body by taking `op`, `dist` away: nothing when it cannot do the job, dies on the way or
 * carries ore. */
export function adoptionWorth(graph: NodeGraph, op: Op, c: Creep, dist: number): number {
  const fresh = "crew" in op.inputs ? op.inputs.crew.arrivalTtl : 0;
  const carried = c.store.getUsedCapacity();
  if (fresh <= 0 || !canDo(graph, op, c) || carried > c.store[RESOURCE_ENERGY]) return 0;
  if (isHaulLike(op) && c.getActiveBodyparts(WORK) > 0) return 0;
  if (op.kind === "mine" && !(op.body.carry > 0) && c.getActiveBodyparts(CARRY) > 0) return 0;
  const colon = c.memory.job?.indexOf(":") ?? -1;
  if (colon > 0 && c.memory.job) {
    const group = (kind: string): string => (["haul", "roadHaul", "scavenge"].includes(kind) ? "haul" : kind);
    if (group(c.memory.job.slice(0, colon)) !== group(op.kind)) return 0;
  }
  const load = Math.ceil(carried / CARRY_CAP);
  const heavy = c.body.filter(p => p.type !== MOVE && p.type !== CARRY).length;
  const walk = loadedTripTicks(heavy, load, c.getActiveBodyparts(MOVE), dist, false);
  return Math.max(0, (opsBodyCost(op.body) * bodyShare(c, op) * ((c.ticksToLive ?? 0) - walk)) / fresh);
}

/** The idle creep and the open job in another of our rooms that save the most on a new body. A creep's own room has
 * had its pick. */
export function bestAdoption(
  homes: Home[],
  distOf: (graph: NodeGraph, station: Station, c: Creep) => number
): Adoption | undefined {
  let best: Adoption | undefined;
  for (const to of homes) {
    const offers = homes.filter(from => from !== to && from.idle.length > 0);
    if (offers.length === 0) continue;
    for (const { op } of headcount(to.graph, to.plan).understaffed) {
      if (isHaulLike(op) && !haulSupplied(to.graph, op.inputs.supply.at, j => j.memory.job)) continue;
      const hire = to.plan.ops.find((o): o is OpOf<"spawn"> => o.kind === "spawn" && o.inputs.forId === op.id);
      const station =
        op.kind === "build"
          ? op.inputs.site
          : op.kind === "scavenge"
          ? to.graph.spoils?.[op.inputs.room]?.node
          : to.graph.nodes[hire?.inputs.at ?? ""];
      if (!station) continue;
      for (const from of offers) {
        for (const creep of from.idle) {
          if (adoptionWorth(to.graph, op, creep, 0) <= (best?.worth ?? 0)) continue;
          const worth = adoptionWorth(to.graph, op, creep, distOf(to.graph, station, creep));
          if (worth > (best?.worth ?? 0)) best = { creep, op, from, to, worth };
        }
      }
    }
  }
  return best;
}

function hasCriticalRoadOf(roads?: NodeGraph["damagedRoads"]): boolean {
  if (!roads) return false;
  for (const r of roads) {
    if (r.hits < r.hitsMax * 0.5) return true;
  }
  return false;
}

const linkEnergyOf = (n?: WorldNode | null): number =>
  n?.link?.store?.[RESOURCE_ENERGY] ?? (n?.link?.store as { energy?: number } | undefined)?.energy ?? 0;

export function pickSpawn(graph: NodeGraph, plan: OpPlan, hired?: Map<string, number>): SpawnPick | null {
  return computePickSpawn(graph, plan, hired);
}

function computePickSpawn(graph: NodeGraph, plan: OpPlan, hired?: Map<string, number>): SpawnPick | null {
  const { energyAvailable, energyCapacityAvailable } = graph.rooms[graph.roomName];
  const {
    byJob,
    haulFromSource,
    jobCreeps,
    upgradeJobStaff,
    staffOf,
    idleReservation,
    reserveRemTicks,
    reserveNetGain,
    isCushionedReserve,
    crewOf,
    settlingBuilds,
    settlingMinerStaffed,
    settles,
    isCtrlHaul,
    isSmallBuild,
    sinkWaitsForBuild,
    spawnNode,
    ctrlNode,
    ctrlFedApart,
    staffed,
    understaffed,
    minesByCtrl
  } = headcount(graph, plan, hired);
  const isSpawnFeed = (op: Op): boolean =>
    isHaulLike(op) &&
    op.inputs.toNodeId === graph.spawnNode?.id &&
    op.inputs.supply.at !== graph.spawnNode?.id &&
    !isCtrlHaul(op);
  const isPrimaryFeedMine = (op: Op): boolean => op.kind === "mine" && op.priority === 500;
  const isPrimaryFeedHaul = (op: Op): boolean =>
    (isSpawnFeed(op) && op.priority === 400) ||
    (isHaulLike(op) && op.inputs.supply.at === graph.spawnNode?.id && op.inputs.toNodeId === graph.spawnNode?.id);

  const incomplete: { op: Op; have: number }[] = [];
  let boostTender: { op: Op; have: number } | undefined;
  let filler: { op: Op; have: number } | undefined;
  let guardOp: { op: Op; have: number } | undefined;
  let clearCoreOp: { op: Op; have: number } | undefined;
  const primaryIncomplete: { op: Op; have: number }[] = [];
  for (const x of understaffed) {
    const op = x.op;
    if (op.kind === "react") {
      if (!boostTender && (op.inputs.boost || op.inputs.own) && x.have === 0) boostTender = x;
      continue;
    }
    incomplete.push(x);
    if (!filler && op.kind === "fill") filler = x;
    if (!guardOp && op.kind === "guard") guardOp = x;
    if (!clearCoreOp && op.kind === "clearCore") clearCoreOp = x;
    if (isPrimaryFeedMine(op) || isPrimaryFeedHaul(op)) primaryIncomplete.push(x);
  }
  const ownTender = boostTender?.op.kind === "react" && boostTender.op.inputs.own;
  const waiting = understaffed[0];
  if (incomplete.length === 0 && waiting && !ownTender) {
    const cost = opsBodyCost(waiting.op.body);
    // A tender goes into a gap: nobody else comes due before its spawn is free and all it left empty is refilled.
    const refill = (cost - bankSpare(graph)) / Math.max(1, plan.expectedMinedEt);
    const gap = Math.max(opsPartCount(waiting.op.body) * SPAWN_TICKS_PER_PART, refill);
    const freeSpawns = Math.max(1, graph.spawnNode?.spawns?.filter(s => !s.spawning).length ?? 1);
    const siteFinishesInGap = (op: Op): boolean => {
      if (op.kind !== "build" || op.inputs.supply?.at !== spawnNode?.id) return false;
      const site = op.inputs.site;
      if (!site || site.structureType === STRUCTURE_ROAD) return false;
      const open = graph.openSites?.find(
        s =>
          s.pos.roomName === site.room &&
          s.pos.x === site.x &&
          s.pos.y === site.y &&
          s.structureType === site.structureType
      );
      const rem = open ? Math.max(0, open.progressTotal - open.progress) : site.cost ?? Infinity;
      if (rem <= 0) return true;
      const work = jobCreeps(op.id).reduce((sum, c) => sum + (c.spawning ? 0 : c.getActiveBodyparts(WORK)), 0);
      return work > 0 && rem <= work * BUILD_POWER * gap;
    };
    const buildClearsInGap = plan.ops.some(op => !op.retiring && siteFinishesInGap(op));
    const dueDeficit = staffed.reduce(
      (sum, op) => sum + (op === waiting.op ? 0 : Math.max(0, op.target - staffOf(op, op.replaceLead + gap))),
      0
    );
    const hiddenDue = buildClearsInGap
      ? plan.ops.reduce(
          (sum, op) =>
            !op.retiring && !BODILESS_SET.has(op.kind) && sinkWaitsForBuild(op)
              ? sum + Math.max(0, op.target - staffOf(op, op.replaceLead + gap))
              : sum,
          0
        )
      : 0;
    const totalDue = dueDeficit + hiddenDue;
    const smallBuildTurns = plan.ops.some(
      op => !op.retiring && op.kind === "build" && isSmallBuild(op) && siteFinishesInGap(op)
    );
    const calm = !smallBuildTurns && (refill > 0 ? totalDue === 0 : totalDue < freeSpawns);
    return spawnPick(calm ? waiting.op : null, calm && cost <= energyAvailable, "gap", understaffed, 0);
  }

  // Heartbeat always wins unconditionally.
  const hb = incomplete.find(x => x.op.heartbeat);
  if (hb && opsBodyCost(hb.op.body) <= energyAvailable) return spawnPick(hb.op, true, "heartbeat", [hb], 0);

  const idleBridge = ({ op, have }: { op: Op; have: number }): boolean =>
    isCtrlHaul(op) && have > 0 && (graph.nodes[fromNodeOf(op) ?? ""]?.bufferedEnergy ?? 0) < op.body.carry * CARRY_CAP;
  const idleUpgrade = ({ op, have }: { op: Op; have: number }): boolean =>
    op.kind === "upgrade" &&
    have > 0 &&
    !ctrlFedApart &&
    (ctrlNode?.controller?.ticksToDowngrade ?? Infinity) >= DOWNGRADE_GUARD &&
    (ctrlNode?.bufferedEnergy ?? 0) < opsBodyCost(op.body) &&
    (spawnNode?.bufferedEnergy ?? 0) < opsBodyCost(op.body) / 2;

  const minesIn = (room: string): Op[] =>
    plan.ops.filter(m => m.kind === "mine" && graph.nodes[m.inputs.sourceNodeId]?.room === room);
  // Chain index derived directly from priority (0 for src0, 1 for src1, ...).
  const chainIdxOf = (op: Op): number => {
    if (op.kind === "hunt") {
      // Just ahead of all that works in the room it opens.
      const room = op.inputs.room;
      let best = 999;
      for (const m of plan.ops) {
        if (m.kind === "mine" && graph.nodes[m.inputs.sourceNodeId]?.room === room) {
          const ci = chainIdxOf(m);
          if (ci < best) best = ci;
        }
      }
      return best - 0.5;
    }
    if (op.kind === "mine" || op.kind === "breach") return Math.max(0, Math.round((500 - op.priority) / 10));
    if (isHaulLike(op) && !isCtrlHaul(op) && op.inputs.supply.at !== op.inputs.toNodeId) {
      return Math.max(0, Math.round((400 - op.priority) / 10));
    }
    return 999;
  };

  // A missing filler comes right after the first miner and hauler, and before them when the bank can feed it.
  if (filler && filler.have === 0 && (bankFlow(graph) > 0 || !primaryIncomplete.some(x => x.have === 0))) {
    const cost = opsBodyCost(filler.op.body);
    if (cost <= energyAvailable) return spawnPick(filler.op, true, "filler", [filler], 0);
    if (cost <= energyCapacityAvailable) return spawnPick(filler.op, false, "filler", [filler], 0);
  }
  const guard = guardOp ?? clearCoreOp;
  if (
    guard &&
    ((guard.op.kind === "guard" && graph.raids[graph.roomName]) || !primaryIncomplete.some(x => x.have === 0))
  ) {
    const ready = opsBodyCost(guard.op.body) <= graph.rooms[graph.roomName].energyAvailable;
    return spawnPick(guard.op, ready, guard.op.kind, [guard], 0);
  }
  const kindRank = (op: Op): number => {
    if (op.heartbeat) return 0;
    if (op.kind === "mine" || op.kind === "breach") return 1;
    if (op.kind === "reserve" || op.kind === "claim" || op.kind === "cross" || op.kind === "scout") return 2;
    if (op.kind === "build" || op.kind === "repair") return 4;
    if (isCtrlHaul(op)) return 5;
    if (isHaulLike(op) || op.kind === "scavenge") return 3;
    return op.kind === "upgrade" ? 6 : 7;
  };

  // Compute how many haulers match the CURRENT live miners for a source chain
  // (avoids buying 10 haulers for 1 lone 2W miner on far sources like W21N9!).
  const mineBeforeHaul = (mine: { have: number }, haul: { have: number }, mf: number, hf: number): number =>
    mine.have === 0 ? -1 : haul.have === 0 ? 1 : mf <= hf + 0.05 ? -1 : 1;
  const pairedOrder = (a: { op: Op; have: number }, b: { op: Op; have: number }): number => {
    const aSrc = chainIdxOf(a.op);
    const bSrc = chainIdxOf(b.op);
    if (aSrc !== bSrc) return aSrc - bSrc;
    // Within one source chain, ensure at least 1 miner before any hauler, then
    // keep hauls matched to active miner fraction (ceil(mineFrac * haulTarget)).
    const af = a.have / a.op.target;
    const bf = b.have / b.op.target;
    if (a.op.kind === "mine" && isHaulLike(b.op)) return mineBeforeHaul(a, b, af, bf);
    if (b.op.kind === "mine" && isHaulLike(a.op)) return -mineBeforeHaul(b, a, bf, af);
    return kindRank(a.op) - kindRank(b.op);
  };

  // Measure currently staffed energy inflow (from hauls/links) vs outflow (upgrade + build)
  // so we turn mined energy into CP and extensions instead of opening 10 more sources while
  // energy decays on the ground!
  const bankedEt = bankFlow(graph);
  let staffedInEt = bankedEt;
  let staffedOutEt = 0;
  let staffedBridgeEt = 0;
  let staffedSpawnInEt = bankedEt;
  let staffedDirectCtrlEt = 0;
  let staffedUpEt = 0;
  const inflow = staffedInflow(graph, plan.ops, false, byJob);
  // Energy into a relay is counted once, on the wire that carries it on.
  const relayNodes = graph.relayNodes;
  const relayLen = relayNodes.length;
  const isRelay = (id: string): boolean => {
    if (relayLen === 0) return false;
    if (relayLen === 1) return relayNodes[0].id === id;
    for (let j = 0; j < relayLen; j++) {
      if (relayNodes[j].id === id) return true;
    }
    return false;
  };
  const ops = plan.ops;
  const spawnId = graph.spawnNode?.id;
  const ctrlId = graph.controllerNode?.id;
  for (const op of ops) {
    const rate = inflow.get(op.id) ?? 0;
    if (op.kind === "upgrade" || op.kind === "build") {
      const have =
        op.kind === "upgrade" ? upgradeJobStaff(op, op.replaceLead) : countJobStaff(jobCreeps(op.id), op.replaceLead);
      const full = rateOf(op.score, op.kind === "upgrade" ? "control" : "progress");
      const out = Math.min(full, (have * full) / Math.max(1, op.target));
      staffedOutEt += out;
      if (op.kind === "upgrade") staffedUpEt += out;
    } else if (isCtrlHaul(op)) {
      staffedBridgeEt += rate;
    } else {
      const to = toNodeOf(op);
      if (fromNodeOf(op) !== to && !isRelay(to ?? "")) {
        staffedInEt += rate;
        if (to === spawnId) staffedSpawnInEt += rate;
        if (to === ctrlId) staffedDirectCtrlEt += rate;
      }
    }
  }
  const needMoreBridge = staffedSpawnInEt > 8 && staffedBridgeEt < Math.max(0, staffedSpawnInEt - 8) * 0.85;
  const needMoreSink = staffedInEt > 8 && staffedOutEt < Math.max(0, staffedInEt - 8) * 0.75;
  const needDirectCtrlUp = staffedDirectCtrlEt > staffedUpEt + 6;
  let ctrlFeedCount = 0;
  let maxCtrlFeed = 0;
  if (ctrlNode?.link && relayLen > 0) {
    const targetCtrlId = ctrlNode.id;
    for (const o of ops) {
      if (o.kind === "link" && o.inputs.toNodeId === targetCtrlId && isRelay(o.inputs.supply.at)) {
        ctrlFeedCount++;
        const e = linkEnergyOf(graph.nodes[o.inputs.supply.at]);
        if (e > maxCtrlFeed) maxCtrlFeed = e;
      }
    }
  }
  const ctrlBackedUp =
    Boolean(ctrlNode?.link) &&
    ctrlFeedCount > 0 &&
    ((linkEnergyOf(ctrlNode) >= 400 && maxCtrlFeed >= 600) || maxCtrlFeed >= 700);
  const upIncomplete: { op: Op; have: number }[] = [];
  let hasUrgentUp = false;
  if (ctrlBackedUp) {
    for (const x of incomplete) {
      if (x.op.kind === "upgrade" && !idleUpgrade(x)) {
        const s0 = staffOf(x.op, 0);
        if (s0 <= x.op.target) {
          upIncomplete.push(x);
          if (s0 < x.op.target) hasUrgentUp = true;
        }
      }
    }
  } else {
    for (const x of incomplete) {
      if (x.op.kind === "upgrade" && !idleUpgrade(x) && staffOf(x.op, 0) <= x.op.target) {
        upIncomplete.push(x);
      }
    }
  }
  const upBackpressure = ctrlBackedUp && upIncomplete.length > 0;
  const upUrgent = upBackpressure && hasUrgentUp;
  const intoBackedUpRelay = (op: Op): boolean =>
    relayLen > 0 &&
    isHaulLike(op) &&
    isRelay(op.inputs.toNodeId) &&
    linkEnergyOf(graph.nodes[op.inputs.toNodeId]) >= 600;
  const intoCtrlNow = (op: Op): boolean => isHaulLike(op) && op.inputs.toNodeId === ctrlNode?.id;

  const producing = (op: Op): boolean =>
    op.kind === "mine" || op.kind === "hunt" || op.kind === "fill" || (isHaulLike(op) && !isCtrlHaul(op));
  const sourceHasSupport = (srcId: string): boolean => {
    const node = graph.nodes[srcId];
    if (!node) return false;
    if (haulFromSource.has(srcId)) return true;
    const sc = node.controllerNodeId ? graph.nodes[node.controllerNodeId] : undefined;
    if (
      !sc ||
      sc.owned ||
      !((sc.reservedUntil ?? 0) > graph.tick || countJobStaff(jobCreeps(`reserve:${sc.id}`), 0) > 0)
    ) {
      return false;
    }
    const mines = minesByCtrl.get(sc.id);
    if (!mines) return true;
    for (const m of mines) {
      if (countJobStaff(jobCreeps(m.id), 0) > 0) return false;
    }
    return true;
  };
  const settleRank = (x: { op: Op; have: number }): number => {
    if (!settles(x.op)) return 3;
    if (settlingBuilds.has(x.op.id)) return x.have === 0 && settlingMinerStaffed(x.op) ? 0 : 2;
    return x.op.kind === "mine" ? 1 : 0;
  };
  const nonPrimaryHomeSourceHaul = (op: Op): boolean =>
    isHaulLike(op) &&
    !isPrimaryFeedHaul(op) &&
    !isCtrlHaul(op) &&
    graph.nodes[op.inputs.supply.at]?.kind === "source" &&
    graph.nodes[op.inputs.supply.at]?.room === graph.roomName;
  const urgentSettle =
    (bankedEt > 0 || (graph.spawnNode?.bufferedEnergy ?? 0) > 0) &&
    primaryIncomplete.length === 0 &&
    incomplete.some(x => x.have === 0 && settleRank(x) <= 1);
  // Keep what produces producing: a working miner nobody hauls for is mining onto
  // the ground, and a producing body about to expire is replaced before any new sink.
  const unhauled = incomplete.filter(x => {
    if (
      upBackpressure &&
      (intoBackedUpRelay(x.op) ||
        (intoCtrlNow(x.op) && staffOf(x.op, 0) > 0) ||
        (upUrgent && x.op.kind !== "fill" && (x.op.kind !== "mine" || staffOf(x.op, 80) > 0) && staffOf(x.op, 0) > 0))
    ) {
      return false;
    }
    if (urgentSettle && x.have === 0 && staffOf(x.op, 0) === 0 && nonPrimaryHomeSourceHaul(x.op)) {
      return false;
    }
    return (
      (x.have === 0 &&
        isHaulLike(x.op) &&
        graph.nodes[x.op.inputs.supply.at]?.kind === "source" &&
        countJobStaff(jobCreeps(`mine:${x.op.inputs.supply.at}`), 0) > 0) ||
      (x.have === 0 && x.op.kind === "mine" && sourceHasSupport(x.op.inputs.sourceNodeId)) ||
      (x.have === 0 && x.op.kind === "hunt" && minesIn(x.op.inputs.room).some(m => crewOf(m.id) > 0)) ||
      (producing(x.op) && staffOf(x.op, 0) > x.have)
    );
  });

  // Without them a whole room or a 4,000 source stands still, where one hauler of several only slows it.
  const keystone = (op: Op): number =>
    op.kind === "hunt" ? 2 : op.kind === "mine" && op.inputs.sourceRate > SOURCE_RATE ? 1 : 0;

  const missingBridge =
    (graph.spawnNode?.bufferedEnergy ?? 0) > 0
      ? incomplete.find(
          x =>
            isCtrlHaul(x.op) &&
            x.have === 0 &&
            !idleBridge(x) &&
            (graph.spawnNode?.bufferedEnergy ?? 0) >= x.op.body.carry * CARRY_CAP
        )
      : undefined;
  const onlyExtraHaulReplacements =
    missingBridge !== undefined &&
    unhauled.length > 0 &&
    unhauled.every(x => isHaulLike(x.op) && !isCtrlHaul(x.op) && x.have >= 1 && x.op.inputs.supply.at !== spawnId);

  let rule = "expand";
  let pickList = incomplete;
  if (primaryIncomplete.length > 0) {
    // 1. Saturate src0 -> spawn completely first (snowball engine!).
    rule = "first-source-chain";
    pickList = primaryIncomplete.sort(pairedOrder);
  } else if (onlyExtraHaulReplacements && missingBridge) {
    rule = "bridge-before-extra-haul";
    pickList = [missingBridge, ...unhauled.sort((a, b) => keystone(b.op) - keystone(a.op) || pairedOrder(a, b))];
  } else if (unhauled.length > 0) {
    rule = "keep-producers-alive";
    pickList = unhauled.sort((a, b) => keystone(b.op) - keystone(a.op) || pairedOrder(a, b));
  } else if (upBackpressure && !urgentSettle) {
    rule = "upgraders-for-direct-drop";
    pickList = upIncomplete;
  } else {
    // 2. Keep active build + bridge + first upgrader + active reserve ops alive.
    const surplus = (graph.spawnNode?.bufferedEnergy ?? 0) > 0 || !incomplete.some(x => producing(x.op));
    const buildingSpawn = incomplete.some(
      x =>
        x.op.kind === "build" &&
        x.op.inputs.site?.structureType === STRUCTURE_SPAWN &&
        x.op.inputs.site.room === graph.roomName
    );
    const hasDeadHomeMine =
      energyCapacityAvailable >= 550 &&
      !buildingSpawn &&
      incomplete.some(
        x => x.op.kind === "mine" && x.have === 0 && graph.nodes[x.op.inputs.sourceNodeId]?.room === graph.roomName
      );
    const mustHave = incomplete.filter(
      x =>
        (x.have === 0 || settlingBuilds.has(x.op.id)) &&
        (surplus ||
          (x.op.kind === "reserve" && !isCushionedReserve(x.op)) ||
          x.op.kind === "claim" ||
          x.op.kind === "scout" ||
          settles(x.op)) &&
        (settles(x.op) ||
          x.op.kind === "claim" ||
          x.op.kind === "scout" ||
          (x.op.kind === "build" && !hasDeadHomeMine) ||
          x.op.kind === "repair" ||
          isCtrlHaul(x.op) ||
          x.op.kind === "upgrade" ||
          (x.op.kind === "reserve" && !isCushionedReserve(x.op)))
    );
    const urgentReserveDiff = (a: Op, b: Op): number => {
      if (a.kind !== "reserve" || b.kind !== "reserve") return 0;
      const ra = reserveRemTicks(a);
      const rb = reserveRemTicks(b);
      return ra < RESERVE_URGENT || rb < RESERVE_URGENT ? ra - rb : 0;
    };
    if (mustHave.length > 0) {
      rule = "one-of-each-sink";
      pickList = mustHave.sort(
        (a, b) =>
          settleRank(a) - settleRank(b) ||
          kindRank(a.op) - kindRank(b.op) ||
          urgentReserveDiff(a.op, b.op) ||
          b.op.priority - a.op.priority
      );
    } else if (filler) {
      rule = "filler";
      pickList = [filler];
    } else {
      const needDeadMine =
        energyCapacityAvailable >= 550 &&
        !buildingSpawn &&
        bankedEt === 0 &&
        staffedInEt < plan.expectedMinedEt - 1 &&
        incomplete.some(x => x.op.kind === "mine" && x.have === 0);
      // 3. Match upgraders to energy already arriving DIRECTLY at ctrlNode,
      //    and keep active build ops staffed fast (never trickled!) ahead of extra sinks.
      const buildIncomplete =
        !needDeadMine && !hasDeadHomeMine ? incomplete.filter(x => x.op.kind === "build" && surplus) : [];
      const directUpIncomplete = needDirectCtrlUp ? incomplete.filter(x => x.op.kind === "upgrade") : [];
      if (directUpIncomplete.length > 0) {
        rule = "upgraders-for-direct-drop";
        pickList = directUpIncomplete;
      } else if (buildIncomplete.length > 0) {
        rule = "build";
        pickList = buildIncomplete;
      } else {
        const sinkIncomplete = !needDeadMine
          ? incomplete.filter(
              x =>
                (needMoreBridge && isCtrlHaul(x.op) && !idleBridge(x)) ||
                (needMoreSink && x.op.kind === "upgrade" && !idleUpgrade(x))
            )
          : [];
        if (sinkIncomplete.length > 0 && surplus) {
          // 4. Scale bridge / upgrade to absorb energy already arriving BEFORE opening more sources!
          rule = "more-sink";
          pickList = sinkIncomplete.sort((a, b) => kindRank(a.op) - kindRank(b.op));
        } else {
          // 5. Expand outward ONE complete source chain at a time (src1, src2, ..., srcN),
          //    then scale remaining bridge/upgrade!
          const tierOf = (op: Op): number => {
            const ci = chainIdxOf(op);
            if (ci < 999) return ci;
            const k = op.kind;
            if (k === "fill") return 1;
            if (k === "reserve") return isCushionedReserve(op) ? 1300 : 50;
            if (k === "claim" || k === "cross" || k === "scout" || k === "scavenge") return 50;
            if (isCtrlHaul(op)) return 1000;
            if (k === "upgrade") return 1100;
            return 1200;
          };
          pickList = incomplete.sort((a, b) => {
            const ta = tierOf(a.op);
            const tb = tierOf(b.op);
            if (ta !== tb) return ta - tb;
            if (ta === 50) {
              const diff = urgentReserveDiff(a.op, b.op);
              if (diff !== 0) return diff;
              if (b.op.priority !== a.op.priority) return b.op.priority - a.op.priority;
            }
            if (ta < 999) return pairedOrder(a, b);
            if (ta === 1300) {
              const diff = reserveRemTicks(a.op) - reserveRemTicks(b.op);
              if (diff !== 0) return diff;
            }
            return b.op.priority - a.op.priority;
          });
        }
      }
    }
  }

  const huntBoostMineral = boostTender?.op.kind === "react" ? boostTender.op.inputs.boost?.mineral : undefined;
  const huntBoostPart = huntBoostMineral ? boostPartType(huntBoostMineral) : null;
  const huntWaitingBoost = Boolean(
    huntBoostPart &&
      graph.rooms[graph.roomName].creeps.some(
        c => !c.spawning && c.memory.job?.startsWith("hunt:") && c.body.some(p => p.type === huntBoostPart && !p.boost)
      )
  );
  const topOp = pickList[0]?.op;
  const protectTop = Boolean(
    topOp &&
      (topOp.heartbeat ||
        topOp.kind === "fill" ||
        topOp.kind === "guard" ||
        topOp.kind === "clearCore" ||
        isPrimaryFeedMine(topOp) ||
        isPrimaryFeedHaul(topOp))
  );
  if (
    boostTender &&
    (pickList.length === 0 || pickList[0].op.kind === "upgrade" || (huntWaitingBoost && !protectTop))
  ) {
    rule =
      huntWaitingBoost && pickList[0]?.op.kind !== "upgrade" ? "tender-for-waiting-hunter" : "tender-before-upgraders";
    pickList = [boostTender];
  }

  const underSet = understaffed.length > 0 ? new Set<Op>() : undefined;
  if (underSet) {
    for (const x of understaffed) underSet.add(x.op);
  }
  let reserve = 0;
  for (const op of staffed) {
    if (!producing(op)) continue;
    const cost = opsBodyCost(op.body);
    if (cost <= reserve) continue;
    if (
      upBackpressure &&
      (intoBackedUpRelay(op) ||
        (intoCtrlNow(op) && staffOf(op, 0) > 0) ||
        (upUrgent && op.kind !== "fill" && (op.kind !== "mine" || staffOf(op, 80) > 0) && staffOf(op, 0) > 0))
    ) {
      continue;
    }
    if (underSet?.has(op)) continue;
    if (staffOf(op, op.replaceLead + REPLACE_HORIZON) < op.target) reserve = cost;
  }
  // With one spawn, nothing else may still be in it when the core crew needs replacing.
  const spawns = spawnNode?.spawns;
  const spawnCount = spawns ? spawns.length : 0;
  const singleSpawn = spawnCount <= 1;
  let onlyPostSpawnIdle = false;
  if (!singleSpawn && spawns && spawnNode?.post) {
    const postTile = spawnNode.post;
    let postCount = 0;
    let postSpawn: StructureSpawn | undefined;
    let idleCount = 0;
    let idleSpawn: StructureSpawn | undefined;
    for (const s of spawns) {
      if (s.pos && cheb(s.pos, postTile) <= 1) {
        postCount++;
        postSpawn = s;
      }
      if (!s.spawning) {
        idleCount++;
        idleSpawn = s;
      }
    }
    onlyPostSpawnIdle = postCount === 1 && idleCount === 1 && idleSpawn === postSpawn;
  }
  const needVital = singleSpawn || onlyPostSpawnIdle;
  let vital: Op[] | undefined;
  if (needVital) {
    const spawnNodeId = spawnNode?.id;
    for (const op of staffed) {
      const isCore = singleSpawn && (op.kind === "fill" || isPrimaryFeedMine(op) || isPrimaryFeedHaul(op));
      const isTeller =
        op.kind === "haul" &&
        op.inputs.supply.at === spawnNodeId &&
        op.inputs.toNodeId === spawnNodeId &&
        op.body.move === 0;
      if (isCore || isTeller) {
        if (!vital) vital = [];
        vital.push(op);
      }
    }
  }
  const imminentVital = (op: Op): { op: Op; slack: number } | null => {
    if (!vital || op.heartbeat || vital.includes(op)) return null;
    const ticks = opsPartCount(op.body) * SPAWN_TICKS_PER_PART;
    let best: { op: Op; slack: number } | null = null;
    for (const v of vital) {
      if (staffOf(v, v.replaceLead) < 1 || staffOf(v, v.replaceLead + ticks) >= 1) continue;
      let slack = Infinity;
      for (const c of jobCreeps(v.id)) {
        if (!c.spawning && (c.ticksToLive ?? 0) > v.replaceLead) {
          slack = Math.min(slack, (c.ticksToLive ?? 0) - v.replaceLead);
        }
      }
      if (!best || slack < best.slack) best = { op: v, slack };
    }
    return best;
  };
  let earlyVital: { op: Op; slack: number } | null = null;
  let waitingForEnergy = false;
  for (const x of pickList) {
    const { op } = x;
    if (idleBridge(x) || idleUpgrade(x)) continue;
    const blocker = imminentVital(op);
    if (blocker) {
      if (blocker.op.body.move > 0 && (!earlyVital || blocker.slack < earlyVital.slack)) earlyVital = blocker;
      continue;
    }
    if (isCushionedReserve(op) && waitingForEnergy) continue;
    const cost = opsBodyCost(op.body);
    // Never hold back more than the room can store on top of this body.
    const held = Math.max(0, Math.min(reserve, energyCapacityAvailable - cost));
    if (cost <= energyAvailable - (producing(op) || op.heartbeat ? 0 : held))
      return spawnPick(op, true, rule, pickList, reserve);
    const waits = producing(op) || op.heartbeat || op.kind === "mineMineral" || op.kind === "breach";
    if (waits && cost <= energyCapacityAvailable) return spawnPick(op, false, rule, pickList, reserve);
    if (!isCushionedReserve(op) && cost <= energyCapacityAvailable) waitingForEnergy = true;
  }
  if (earlyVital && (!waitingForEnergy || energyAvailable >= energyCapacityAvailable)) {
    return spawnPick(
      earlyVital.op,
      opsBodyCost(earlyVital.op.body) <= energyAvailable,
      "vital-early",
      pickList,
      reserve
    );
  }
  if (!waitingForEnergy && energyAvailable >= energyCapacityAvailable) {
    const earlyResCap = graph.rooms[graph.roomName]?.rcl === 7 ? RESERVE_EARLY_RCL7_CAP : RESERVE_CAP;
    const earlyResCandidates = plan.ops
      .filter(
        op =>
          op.kind === "reserve" &&
          !op.retiring &&
          !idleReservation(op) &&
          crewOf(op.id) < (graph.nodes[op.inputs.controllerNodeId]?.spots ?? 1) &&
          reserveRemTicks(op) + reserveNetGain(op) <= earlyResCap &&
          opsBodyCost(op.body) <= energyAvailable - reserve
      )
      .sort((a, b) => reserveRemTicks(a) - reserveRemTicks(b) || b.priority - a.priority);
    for (const op of earlyResCandidates) {
      const blocker = imminentVital(op);
      if (!blocker) return spawnPick(op, true, "reserve-early", [{ op, have: 0 }], reserve);
      if (blocker.op.body.move > 0 && opsBodyCost(blocker.op.body) <= energyAvailable) {
        return spawnPick(blocker.op, true, "vital-early", [{ op, have: 0 }], reserve);
      }
    }
  }
  return incomplete.length === 0 ? null : spawnPick(null, false, rule, pickList, reserve);
}

export function nextSpawnOrder(graph: NodeGraph, plan: OpPlan, hired?: Map<string, number>): Op | null {
  const pick = pickSpawn(graph, plan, hired);
  return pick?.ready ? pick.op : null;
}

const shortfallFeedIds: string[] = [];

/** The load each hauler still loading for the spawn should leave with, so a
 * spawn held back by energy is paid as soon as possible: the shortfall split over them. */
export function spawnShortfall(graph: NodeGraph, plan: OpPlan): number {
  const spawnId = graph.spawnNode?.id;
  if (!spawnId) return 0;
  const { creeps, energyAvailable, energyCapacityAvailable } = graph.rooms[graph.roomName];
  const ops = plan.ops;
  let feedCount = 0;
  let allAffordable = energyAvailable >= energyCapacityAvailable;
  for (const op of ops) {
    if (isHaulLike(op) && op.inputs.toNodeId === spawnId) {
      shortfallFeedIds[feedCount++] = op.id;
    }
    if (allAffordable && !op.retiring && !BODILESS_SET.has(op.kind) && opsBodyCost(op.body) > energyAvailable) {
      allAffordable = false;
    }
  }
  if (feedCount === 0 || allAffordable) return 0;
  let loading = 0;
  for (const c of creeps) {
    if (c.spawning || c.memory.d) continue;
    const job = c.memory.job;
    if (!job) continue;
    if (feedCount === 1) {
      if (job === shortfallFeedIds[0]) loading++;
    } else {
      for (let j = 0; j < feedCount; j++) {
        if (job === shortfallFeedIds[j]) {
          loading++;
          break;
        }
      }
    }
  }
  if (loading === 0) return 0;
  const pick = pickSpawn(graph, plan);
  if (!pick?.op || pick.ready) return 0;
  return Math.ceil((opsBodyCost(pick.op.body) - energyAvailable) / loading);
}

/** With a mineral crew planned, the bank feeds no upgraders while the next hire waits for its price, or while the
 * terminal is short of energy and the bank could not spare the creep that brings it a load. */
export function savesEnergy(graph: NodeGraph, plan: OpPlan): boolean {
  const ops = plan.ops;
  let hasMineral = false;
  for (const op of ops) {
    const k = op.kind;
    if (k === "mineMineral" || k === "react" || k === "minHaul") {
      hasMineral = true;
      break;
    }
  }
  if (!hasMineral) return false;
  const room = graph.rooms[graph.roomName];
  let allAffordable = room.energyAvailable >= room.energyCapacityAvailable;
  if (allAffordable) {
    for (const op of ops) {
      if (!op.retiring && !BODILESS_SET.has(op.kind) && opsBodyCost(op.body) > room.energyAvailable) {
        allAffordable = false;
        break;
      }
    }
  }
  if (!allAffordable) {
    const pick = pickSpawn(graph, plan);
    if (pick?.op && !pick.ready) return true;
  }
  const desk = graph.terminalNode?.terminal;
  if (!desk) return false;
  const { creeps } = room;
  for (const op of ops) {
    if (op.kind !== "minHaul" || op.retiring || countOpStaff(creeps, op.id, 0) === 0) continue;
    const load = Math.min(op.inputs.fuel - (desk.store[RESOURCE_ENERGY] ?? 0), op.body.carry * CARRY_CAP);
    const spare = bankSpare(graph) - bankReserve(graph);
    if (load > 0 && spare < load) return true;
  }
  return false;
}

export function describeOpPlan(plan: OpPlan): string {
  const spawnPct = (plan.expectedSpawnLoad / SPAWN_RATE) * 100;
  return (
    `[ops] t${plan.tick} ${plan.room} plan ${plan.expectedCpEt.toFixed(2)} cp/t | ` +
    `mine ${plan.expectedMinedEt.toFixed(2)} e/t | spawn ${spawnPct.toFixed(0)}% | ` +
    `cpu ~${plan.expectedCpuPerTick.toFixed(2)} | ${plan.chains.join(" ; ")}`
  );
}

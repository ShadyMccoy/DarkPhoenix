import { BoostRequest, FIRE, Goods, LabGoal, LabWorld, Spot, planLabs } from "../labs";
import {
  INTENT_CPU,
  bodyAmort,
  crewed,
  invalidScore,
  isObstacle,
  markArrived,
  near,
  nowCpu,
  roadMoveOpts
} from "./shared";
import type { OpScore, WorldNode } from "../types";
import { Report, amount } from "../flow";
import { cachedMoveTo, exitEdgeOf, moveToward } from "./move";
import type { BodyShape } from "../../sizing";
import { CREEP_LIFE } from "../../primitives";
import type { CreepOpType } from "../contract";

const OPTS_REUSE_5: MoveToOpts = { reusePath: 5 };
export const BOOST_MIN_TTL = 450;

const BOOST_MIN_TTL_BY_MINERAL: Partial<Record<ResourceConstant, number>> = {
  GH: 450,
  GH2O: 450,
  XGH2O: 450,
  UO: 450,
  UHO2: 450,
  XUHO2: 450,
  KH: 450,
  KH2O: 450,
  XKH2O: 450,
  ZO: 450,
  ZHO2: 450,
  XZHO2: 450,
  UH: 450,
  UH2O: 450,
  XUH2O: 450,
  LH: 450,
  LH2O: 450,
  XLH2O: 450
};

export interface BoostSpec {
  mineral?: ResourceConstant;
  minerals?: ResourceConstant[];
  labNode?: WorldNode;
}

export function boostMinTtl(mineral?: ResourceConstant): number {
  if (mineral && BOOST_MIN_TTL_BY_MINERAL[mineral] !== undefined) return BOOST_MIN_TTL_BY_MINERAL[mineral]!;
  return BOOST_MIN_TTL;
}

export function boostWalkLoss(creep: Creep, labPos: Spot & { room?: string; roomName?: string }): number {
  if (!creep.body?.length || !creep.pos) return 0;
  const labRoom = labPos.roomName ?? labPos.room;
  if (creep.pos.roomName && labRoom && creep.pos.roomName !== labRoom) return 0;
  let heavy = 0;
  let activeCarry = 0;
  let effMove = 0;
  const moveBoosts =
    typeof BOOSTS !== "undefined"
      ? (BOOSTS as Record<string, Record<string, Record<string, number>>>)[MOVE]
      : undefined;
  const body = creep.body;
  const spawning = creep.spawning;
  for (const part of body) {
    if (!spawning && part.hits <= 0) continue;
    if (part.type === MOVE) {
      effMove += part.boost ? moveBoosts?.[part.boost]?.fatigue ?? 1 : 1;
    } else if (part.type === CARRY) {
      activeCarry += 1;
    } else {
      heavy += 1;
    }
  }
  const used = typeof creep.store?.getUsedCapacity === "function" ? creep.store.getUsedCapacity() ?? 0 : 0;
  heavy += Math.min(activeCarry, Math.ceil(used / 50));
  const pace = Math.max(1, Math.ceil(heavy / Math.max(1, effMove)));
  const dist = Math.max(Math.abs(creep.pos.x - labPos.x), Math.abs(creep.pos.y - labPos.y));
  return (creep.memory?.arrived ? 2 : 1) * dist * pace;
}

export function unboostedParts(creep: Creep, part: BodyPartConstant): number {
  const body = creep.body;
  if (!body?.length) return 0;
  const spawning = creep.spawning;
  let count = 0;
  for (const p of body) {
    if (p.type === part && (spawning || p.hits > 0) && !p.boost) count++;
  }
  return count;
}

export function unboostedWorkParts(creep: Creep): number {
  return unboostedParts(creep, WORK);
}

const TENDER_CPU = 2 * INTENT_CPU + 0.1;

export function scoreReact(body: BodyShape, arrivalTtl: number, rate: number): OpScore {
  if (arrivalTtl <= 0 || body.carry <= 0) return invalidScore("no arrival ttl or CARRY");
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  return {
    ok: rate > 0,
    outputEt: rate,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick: TENDER_CPU + (INTENT_CPU * rate) / FIRE },
    value: rate,
    note: `${body.carry}C serves labs at ${rate.toFixed(2)}/t`
  };
}

let cachedBoostsRef: unknown = null;
let cachedBoostParts: Record<string, BodyPartConstant> = Object.create(null) as Record<string, BodyPartConstant>;

export function boostPartType(mineral: ResourceConstant): BodyPartConstant | null {
  if (typeof BOOSTS === "undefined") return null;
  if (BOOSTS !== cachedBoostsRef) {
    const map = Object.create(null) as Record<string, BodyPartConstant>;
    const table = BOOSTS as Record<string, Record<string, Record<string, number>>>;
    for (const part of Object.keys(table)) {
      const byMineral = table[part];
      if (!byMineral) continue;
      for (const m of Object.keys(byMineral)) {
        if (map[m] === undefined) map[m] = part as BodyPartConstant;
      }
    }
    cachedBoostsRef = BOOSTS;
    cachedBoostParts = map;
  }
  return cachedBoostParts[mineral] ?? null;
}

export function boostMinerals(boost?: {
  mineral?: ResourceConstant;
  minerals?: ResourceConstant[];
}): ResourceConstant[] {
  if (!boost) return [];
  if (boost.minerals?.length) return boost.minerals;
  return boost.mineral ? [boost.mineral] : [];
}

export function nextBoostMineral(
  creep: Creep,
  boost?: { mineral?: ResourceConstant; minerals?: ResourceConstant[] }
): ResourceConstant | null {
  if (!boost) return null;
  for (const mineral of boostMinerals(boost)) {
    const part = boostPartType(mineral);
    if (!part) continue;
    if (!creep.spawning && (creep.ticksToLive ?? 0) <= boostMinTtl(mineral)) continue;
    if (unboostedParts(creep, part) > 0) return mineral;
  }
  return null;
}

function matchesBoostRequest(creep: Creep, request: BoostRequest): boolean {
  if (creep.spawning || request.parts <= 0) return false;
  if (creep.ticksToLive !== undefined && creep.ticksToLive <= boostMinTtl(request.mineral)) return false;
  if (request.creepId && creep.id !== request.creepId) return false;
  const part = boostPartType(request.mineral);
  if (!part) return false;
  return unboostedParts(creep, part) >= request.parts;
}

export function tryBoostCreep(
  lab: StructureLab,
  creep: Creep,
  mineral: ResourceConstant,
  parts: number
): ScreepsReturnCode | null {
  if (parts <= 0) return null;
  if (lab.mineralType && lab.mineralType !== mineral) return null;
  const energy = lab.store[RESOURCE_ENERGY] ?? 0;
  const held = lab.store[mineral] ?? 0;
  if (energy < LAB_BOOST_ENERGY * parts || held < LAB_BOOST_MINERAL * parts) return null;
  return lab.boostCreep(creep, parts);
}

const steps = (a: Spot, b: Spot): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

const hasSpot = (spots: Spot[], x: number, y: number): boolean => {
  for (const s of spots) {
    if (s.x === x && s.y === y) return true;
  }
  return false;
};

const isAt = (creep: Creep, spots: Spot[]): boolean => hasSpot(spots, creep.pos.x, creep.pos.y);

function openTilesBeside({ pos, room }: StructureLab, posts: Spot[]): Spot[] {
  if (typeof room?.lookForAt !== "function" || typeof room.getTerrain !== "function") return [];
  const terrain = room.getTerrain();
  const tiles: Spot[] = [];
  for (let x = pos.x - 1; x <= pos.x + 1; x++) {
    for (let y = pos.y - 1; y <= pos.y + 1; y++) {
      if (terrain.get(x, y) === TERRAIN_MASK_WALL || hasSpot(posts, x, y)) continue;
      const structures = room.lookForAt(LOOK_STRUCTURES, x, y);
      let blocked = false;
      for (const s of structures) {
        if (isObstacle(s.structureType)) {
          blocked = true;
          break;
        }
      }
      if (!blocked) tiles.push({ x, y });
    }
  }
  return tiles;
}

const HOLD_RANGE = 3;
export const waitsAtLab = (creep: Creep, labNode: Spot): boolean => steps(creep.pos, labNode) <= HOLD_RANGE;

export interface Turn {
  /** The lab is being filled for this creep. */
  next: boolean;
  ready: boolean;
}

/**
 * True once in reach of the lab. Whoever is next may trade places with one who waits there, and may step on the
 * tender's posts, once the lab is ready, when it has no other tile.
 */
export function moveToBoostLab(
  creep: Creep,
  boostLab: StructureLab,
  posts: Spot[] = [],
  { next, ready }: Turn = { next: true, ready: true }
): boolean {
  const { x, y, roomName } = boostLab.pos;
  if (roomName && creep.room?.name !== roomName) {
    moveToward(creep, { x, y, room: roomName }, 1);
    return false;
  }
  const inTheWay = isAt(creep, posts);
  const beside = near(creep, boostLab);
  if (beside && !inTheWay) return true;
  const tiles = posts.length > 0 ? openTilesBeside(boostLab, posts) : [];
  let bestEmpty: Spot | undefined;
  let bestEmptyDist = Infinity;
  let bestTile: Spot | undefined;
  let bestTileDist = Infinity;
  const cpos = creep.pos;
  const cid = creep.id;
  for (const t of tiles) {
    const dist = Math.max(Math.abs(cpos.x - t.x), Math.abs(cpos.y - t.y));
    if (dist < bestTileDist) {
      bestTileDist = dist;
      bestTile = t;
    }
    if (dist < bestEmptyDist) {
      const occupants = boostLab.room.lookForAt(LOOK_CREEPS, t.x, t.y);
      let isEmpty = true;
      for (const c of occupants) {
        if (c.id !== cid) {
          isEmpty = false;
          break;
        }
      }
      if (isEmpty) {
        bestEmptyDist = dist;
        bestEmpty = t;
      }
    }
  }
  const spot = bestEmpty ?? (next ? bestTile : undefined);
  if (spot) {
    if (
      creep.memory &&
      Object.prototype.hasOwnProperty.call(creep.memory, "_move") &&
      typeof RoomPosition !== "undefined"
    ) {
      cachedMoveTo(creep, new RoomPosition(spot.x, spot.y, boostLab.pos.roomName), roadMoveOpts(creep, 5));
    } else {
      creep.moveTo(spot.x, spot.y, roadMoveOpts(creep, 5));
    }
  } else if (posts.length === 0 || (tiles.length === 0 && next && ready)) {
    if (beside) return true;
    if (
      creep.memory &&
      Object.prototype.hasOwnProperty.call(creep.memory, "_move") &&
      typeof RoomPosition !== "undefined"
    ) {
      cachedMoveTo(creep, boostLab.pos, roadMoveOpts(creep, 5));
    } else {
      creep.moveTo(boostLab, roadMoveOpts(creep, 5));
    }
  } else if (steps(creep.pos, boostLab.pos) > HOLD_RANGE) {
    if (
      creep.memory &&
      Object.prototype.hasOwnProperty.call(creep.memory, "_move") &&
      typeof RoomPosition !== "undefined"
    ) {
      cachedMoveTo(creep, boostLab.pos, { ...roadMoveOpts(creep, 5), range: HOLD_RANGE });
    } else {
      creep.moveTo(boostLab, { ...roadMoveOpts(creep, 5), range: HOLD_RANGE });
    }
  }
  return false;
}

export function stepBoost(
  creep: Creep,
  boost: BoostSpec | undefined,
  labs: StructureLab[] | undefined,
  posts: Spot[] = [],
  turn?: Turn
): boolean {
  if (!boost || creep.spawning || !labs?.length) return false;
  const mineral = nextBoostMineral(creep, boost);
  if (!mineral) return false;
  const part = boostPartType(mineral);
  if (!part) return false;
  const unboosted = unboostedParts(creep, part);
  if (unboosted <= 0) return false;
  const needMineral = LAB_BOOST_MINERAL * unboosted;
  const needEnergy = LAB_BOOST_ENERGY * unboosted;
  const findReady = (): StructureLab | undefined => {
    for (const l of labs) {
      if (
        l.mineralType === mineral &&
        (l.store[mineral] ?? 0) >= needMineral &&
        (l.store[RESOURCE_ENERGY] ?? 0) >= needEnergy
      ) {
        return l;
      }
    }
    return undefined;
  };
  if (boost.labNode) {
    const plan = boost.labNode.labPlan;
    let planned: StructureLab | undefined;
    if (plan?.boostLab) {
      for (const l of labs) {
        if (l.id === plan.boostLab) {
          planned = l;
          break;
        }
      }
    }
    if (!planned) return false;
    const queue = plan?.boostMineral === mineral && !creep.memory?.lendTo ? plan.boostQueue : undefined;
    if (queue && !queue.includes(creep.id)) return false;
    if (plan?.boostFor && plan.boostFor !== creep.id && creep.memory.arrived) return false;
    if (planned.mineralType && planned.mineralType !== mineral && (planned.store[planned.mineralType] ?? 0) > 0) {
      const alt = findReady();
      if (!alt) return false;
      if ((creep.ticksToLive ?? 0) <= boostMinTtl(mineral) + boostWalkLoss(creep, alt.pos)) return false;
      moveToBoostLab(creep, alt, posts, turn ?? { next: false, ready: true });
      return true;
    }
    if ((creep.ticksToLive ?? 0) <= boostMinTtl(mineral) + boostWalkLoss(creep, planned.pos)) return false;
    if (!plan?.boostReady) {
      const term = boost.labNode.terminal;
      let inLabs = 0;
      let energyInLabs = 0;
      for (const l of labs) {
        if (l.mineralType === mineral) inLabs += l.store[mineral] ?? 0;
        energyInLabs += l.store[RESOURCE_ENERGY] ?? 0;
      }
      if (
        inLabs + (term?.store[mineral] ?? 0) < needMineral ||
        energyInLabs + (term?.store[RESOURCE_ENERGY] ?? 0) < needEnergy
      ) {
        return false;
      }
    }
    moveToBoostLab(
      creep,
      planned,
      posts,
      turn ?? { next: plan?.boostFor === creep.id, ready: Boolean(plan?.boostReady) }
    );
    return true;
  }
  let lab = findReady();
  if (!lab && turn && !turn.ready) {
    for (const l of labs) {
      if (l.mineralType === mineral && (l.store[mineral] ?? 0) > 0) {
        lab = l;
        break;
      }
    }
  }
  if (!lab) return false;
  if ((creep.ticksToLive ?? 0) <= boostMinTtl(mineral) + boostWalkLoss(creep, lab.pos)) return false;
  moveToBoostLab(creep, lab, posts, turn ?? { next: true, ready: true });
  return true;
}

export function labWorld(node: WorldNode, tenders: Creep[], boostRequest?: BoostRequest): LabWorld | null {
  const { terminal, labs, posts } = node;
  if (!terminal || !labs || !posts) return null;
  const goods = (store: StoreDefinition): Goods => ({ ...(store as unknown as Goods) });
  const labEntries: LabWorld["labs"] = [];
  for (const l of labs) {
    const mineral = l.mineralType ?? null;
    labEntries.push({
      id: l.id,
      x: l.pos.x,
      y: l.pos.y,
      mineral,
      amount: mineral ? l.store[mineral] ?? 0 : 0,
      cooldown: l.cooldown,
      energy: l.store[RESOURCE_ENERGY] ?? 0
    });
  }
  const tenderEntries: LabWorld["tenders"] = [];
  for (const c of tenders) {
    if (c.spawning) continue;
    tenderEntries.push({
      id: c.id,
      x: c.pos.x,
      y: c.pos.y,
      ttl: c.ticksToLive ?? CREEP_LIFE,
      capacity: c.store.getCapacity(),
      store: goods(c.store)
    });
  }
  return {
    labs: labEntries,
    terminal: { id: terminal.id, x: terminal.pos.x, y: terminal.pos.y, store: goods(terminal.store) },
    tenders: tenderEntries,
    posts,
    ...(boostRequest ? { boostRequest } : {})
  };
}

function boostQueue(node: WorldNode, { mineral, creepId }: BoostRequest, pool: Creep[]): string[] {
  const part = boostPartType(mineral);
  if (!part) return [];
  const labs = node.labs;
  let inLabs = 0;
  if (labs) {
    for (const l of labs) {
      if (l.mineralType === mineral) inLabs += l.store[mineral] ?? 0;
    }
  }
  let left = inLabs + (node.terminal?.store[mineral] ?? 0);
  const minTtl = boostMinTtl(mineral);
  const waiting: { id: string; prio: number; ttl: number; parts: number }[] = [];
  for (const c of pool) {
    if (c.spawning) continue;
    const ttl = c.ticksToLive ?? CREEP_LIFE;
    if (ttl <= minTtl + boostWalkLoss(c, node)) continue;
    const parts = unboostedParts(c, part);
    if (parts <= 0) continue;
    const prio = c.id === creepId ? 2 : waitsAtLab(c, node) ? 1 : 0;
    waiting.push({ id: c.id, prio, ttl, parts });
  }
  if (waiting.length === 0) return [];
  if (waiting.length > 1) {
    waiting.sort((a, b) => b.prio - a.prio || b.ttl - a.ttl);
  }
  const queue: string[] = [];
  for (const entry of waiting) {
    left -= LAB_BOOST_MINERAL * entry.parts;
    if (left < 0) break;
    queue.push(entry.id);
  }
  return queue;
}

export function prepareLabs(
  node: WorldNode,
  goal: LabGoal | null,
  tenders: Creep[],
  boostRequest?: BoostRequest,
  boostCandidates?: Creep[],
  boostWaiting?: Creep[]
): void {
  const world = labWorld(node, tenders, boostRequest);
  const labs = node.labs;
  if (!world || !labs) return;
  let making: string | null = null;
  for (const c of tenders) {
    const m = c.memory.make;
    if (m) {
      making = m;
      break;
    }
  }
  const plan = planLabs(world, goal, making);
  const nextMake = plan.make ?? undefined;
  for (const c of tenders) c.memory.make = nextMake;
  const byId = new Map<string, StructureLab>();
  for (const l of labs) {
    byId.set(l.id as string, l);
  }
  const reactions = plan.reactions;
  let writeIdx = 0;
  for (const r of reactions) {
    const target = byId.get(r.lab);
    const a = byId.get(r.from[0]);
    const b = byId.get(r.from[1]);
    if (target && a && b && target.runReaction(a, b) === OK) {
      reactions[writeIdx++] = r;
    }
  }
  reactions.length = writeIdx;
  const boostLab = boostRequest && plan.boostLab ? byId.get(plan.boostLab) : undefined;
  if (boostRequest && boostLab) {
    const pool = boostCandidates ?? (boostLab.room?.find ? boostLab.room.find(FIND_MY_CREEPS) : tenders);
    const boostRoomName = boostLab.pos.roomName;
    const bx = boostLab.pos.x;
    const by = boostLab.pos.y;
    let next: Creep | undefined;
    let bestDist = Infinity;
    for (const c of pool) {
      if (boostRoomName && c.room?.name && c.room.name !== boostRoomName) continue;
      if (!matchesBoostRequest(c, boostRequest)) continue;
      const dist = Math.max(Math.abs(c.pos.x - bx), Math.abs(c.pos.y - by));
      if (dist < bestDist) {
        bestDist = dist;
        next = c;
      }
    }
    plan.boostMineral = boostRequest.mineral;
    plan.boostQueue = boostQueue(node, boostRequest, boostWaiting ?? pool);
    if (next) {
      plan.boostFor = next.id;
      if (plan.boostReady && near(next, boostLab)) {
        tryBoostCreep(boostLab, next, boostRequest.mineral, boostRequest.parts);
      }
    }
  }
  node.labPlan = plan;
}

function findLabOrTerminal(
  labs: StructureLab[],
  terminal: StructureTerminal,
  id: string
): StructureLab | StructureTerminal {
  for (const l of labs) {
    if (l.id === id) return l;
  }
  return terminal;
}

export function runTending(node: WorldNode, creep: Creep, crew: Creep[]): Report<"compound"> | null {
  const c0 = nowCpu();
  const { labPlan, terminal, labs } = node;
  if (!labPlan || !terminal || !labs) return null;
  let deliveredTtl: number | undefined;
  if (creep.room && node.room && creep.room.name !== node.room) {
    moveToward(creep, node, 1);
  } else {
    const orders = labPlan.orders;
    let order: (typeof orders)[number] | undefined;
    for (const o of orders) {
      if (o.tender === creep.id) {
        order = o;
        break;
      }
    }
    if (order) {
      const { withdraw: w, transfer: t, goTo } = order;
      if (w) creep.withdraw(findLabOrTerminal(labs, terminal, w.target), w.resource as ResourceConstant, w.amount);
      if (t) {
        let target: Creep | StructureLab | StructureTerminal | undefined;
        for (const c of crew) {
          if (c.id === t.target) {
            target = c;
            break;
          }
        }
        creep.transfer(target ?? findLabOrTerminal(labs, terminal, t.target), t.resource as ResourceConstant, t.amount);
      }
      if (goTo) {
        if (
          creep.memory &&
          Object.prototype.hasOwnProperty.call(creep.memory, "_move") &&
          typeof RoomPosition !== "undefined"
        ) {
          cachedMoveTo(creep, new RoomPosition(goTo.x, goTo.y, creep.room.name), OPTS_REUSE_5);
        } else {
          creep.moveTo(goTo.x, goTo.y);
        }
      }
      if (order.retire) creep.memory.recycle = true;
    }
    if (!order?.goTo && !order?.retire && creep.room && node.room && exitEdgeOf(creep.pos)) {
      moveToward(creep, node, 0, { reusePath: 4, maxRooms: 1 });
    }
    const posts = node.posts;
    const posted = posts ? hasSpot(posts, creep.pos.x, creep.pos.y) : false;
    deliveredTtl = posted ? markArrived(creep) : undefined;
  }
  const made = labPlan.reactions.length * FIRE;
  labPlan.reactions = [];
  return { gave: [amount("compound", node.id, made)], cpu: nowCpu() - c0, deliveredTtl };
}

export function pinnedBoostStale(
  cachedTick: number,
  now: number,
  ops: readonly { kind: string; inputs: unknown }[],
  creeps: readonly Creep[]
): boolean {
  if (cachedTick >= now) return false;
  for (const op of ops) {
    if (op.kind !== "react") continue;
    const boost = (op.inputs as { boost?: BoostRequest }).boost;
    if (!boost?.creepId) continue;
    const part = boostPartType(boost.mineral);
    if (!part) continue;
    let creep: Creep | undefined;
    for (const c of creeps) {
      if (c.id === boost.creepId) {
        creep = c;
        break;
      }
    }
    if (!creep) return true;
    if (!creep.spawning && (creep.ticksToLive ?? 0) <= boostMinTtl(boost.mineral)) return true;
    if (unboostedParts(creep, part) < boost.parts) return true;
  }
  return false;
}

/**
 * True when an eligible (spawning or alive) creep belongs to a boosted op and needs a boost
 * that the cached `react` op isn't already preparing (and the room has stock for it), so the
 * labs start loading as soon as the creep begins spawning instead of waiting for the next replan.
 */
export function boostDemandNeedsReplan(
  cachedTick: number,
  now: number,
  ops: readonly { id: string; kind: string; retiring?: boolean; inputs: unknown }[],
  creeps: readonly Creep[],
  labNode: WorldNode | null | undefined,
  storage?: StructureStorage | null
): boolean {
  if (cachedTick >= now || !labNode || !labNode.terminal || !labNode.labs?.length) return false;
  const boostJobs = new Map<string, ResourceConstant[]>();
  let hasReact = false;
  let reactBoost: BoostRequest | undefined;
  for (const op of ops) {
    if (op.retiring) continue;
    if (op.kind === "react") {
      hasReact = true;
      reactBoost = (op.inputs as { boost?: BoostRequest }).boost;
      continue;
    }
    const boost = (op.inputs as { boost?: { mineral?: ResourceConstant; minerals?: ResourceConstant[] } }).boost;
    const minerals = boostMinerals(boost);
    if (minerals.length > 0) boostJobs.set(op.id, minerals);
  }
  if (boostJobs.size === 0) return false;

  const terminal = labNode.terminal;
  const labs = labNode.labs;
  let totalEnergy = (terminal.store[RESOURCE_ENERGY] ?? 0) + (storage?.store[RESOURCE_ENERGY] ?? 0);
  for (const l of labs) totalEnergy += l.store[RESOURCE_ENERGY] ?? 0;

  const haveMineral = (mineral: ResourceConstant): number => {
    let total = (terminal.store[mineral] ?? 0) + (storage?.store[mineral] ?? 0);
    for (const l of labs) {
      if (l.mineralType === mineral) total += l.store[mineral] ?? 0;
    }
    return total;
  };

  let activeRequestStillNeeded = false;
  let needsOtherBoost = false;
  for (const creep of creeps) {
    const minerals = creep.memory.job ? boostJobs.get(creep.memory.job) : undefined;
    if (!minerals) continue;
    const next = nextBoostMineral(creep, { minerals });
    if (!next) continue;
    if (!creep.spawning && (creep.ticksToLive ?? 0) <= boostMinTtl(next) + boostWalkLoss(creep, labNode)) continue;
    const part = boostPartType(next);
    const parts = part ? unboostedParts(creep, part) : 0;
    if (parts <= 0) continue;
    if (next === "GH" && parts < 2) continue;
    if (haveMineral(next) < LAB_BOOST_MINERAL * parts || totalEnergy < LAB_BOOST_ENERGY * parts) continue;
    if (!hasReact || !reactBoost) return true;
    if (
      reactBoost.mineral === next &&
      (reactBoost.creepId ? reactBoost.creepId === creep.id : reactBoost.parts >= parts)
    ) {
      activeRequestStillNeeded = true;
    } else {
      needsOtherBoost = true;
    }
  }
  if (hasReact && reactBoost && !activeRequestStillNeeded && needsOtherBoost) return true;
  return false;
}

export function findLentBoost(
  creeps: readonly Creep[],
  roomName: string
): { creep: Creep; request: BoostRequest } | null {
  let bestCreep: Creep | undefined;
  let bestMineral: ResourceConstant | undefined;
  let bestParts = 0;
  let bestSpawning = 2;
  let bestTtl = -1;
  for (const creep of creeps) {
    const { lendFrom, lendTo, lendBoosted, lendCompound } = creep.memory;
    if (lendFrom !== roomName || !lendTo || lendBoosted || !lendCompound) continue;
    const part = boostPartType(lendCompound);
    if (!part) continue;
    const spawning = creep.spawning ? 1 : 0;
    const ttl = creep.ticksToLive ?? 0;
    if (!spawning && ttl <= boostMinTtl(lendCompound)) continue;
    const parts = unboostedParts(creep, part);
    if (parts <= 0) continue;
    if (spawning < bestSpawning || (spawning === bestSpawning && ttl > bestTtl)) {
      bestCreep = creep;
      bestMineral = lendCompound;
      bestParts = parts;
      bestSpawning = spawning;
      bestTtl = ttl;
    }
  }
  if (!bestCreep || !bestMineral) return null;
  return {
    creep: bestCreep,
    request: {
      mineral: bestMineral,
      ...(bestCreep.spawning ? {} : { creepId: bestCreep.id }),
      parts: bestParts
    }
  };
}

function jobPrefix(job: string | undefined): string | undefined {
  if (!job) return undefined;
  const idx = job.indexOf(":");
  return idx === -1 ? job : job.slice(0, idx);
}

export const reactOp: CreepOpType<"react"> = {
  actor: "creep",
  traits: { domain: "mineral", carriesOre: true },
  station: i => i.labNodeId,
  id: i => `react:${i.labNodeId}`,
  score: i => crewed("compound", i.labNodeId, i.crew, ttl => scoreReact(i.crew.body, ttl, i.rate), i.rate),
  prepare: ({ graph }, i) => {
    const node = graph.nodes[i.labNodeId];
    if (!node) return;
    const allCreeps = graph.rooms[graph.roomName].creeps;
    const jobId = `react:${i.labNodeId}`;
    const crew: Creep[] = [];
    for (const c of allCreeps) {
      if (c.memory.job === jobId) crew.push(c);
    }
    const boost = i.boost;
    if (!boost) {
      const lent = findLentBoost(allCreeps, graph.roomName);
      prepareLabs(node, i.goal, crew, lent?.request, lent ? [lent.creep] : undefined);
      return;
    }
    const part = boostPartType(boost.mineral);
    const minTtl = boostMinTtl(boost.mineral);
    const upgradeJob = graph.controllerNode ? `upgrade:${graph.controllerNode.id}` : "";
    const workEffects =
      part === WORK && typeof BOOSTS !== "undefined"
        ? (BOOSTS as Record<string, Record<string, Record<string, number>>>)[WORK]?.[boost.mineral]
        : undefined;
    const matchMode = workEffects?.upgradeController ? 1 : workEffects?.harvest ? 2 : workEffects?.build ? 3 : 0;
    const matchesJob = (job: string | undefined): boolean => {
      if (matchMode === 1) return job === upgradeJob;
      if (matchMode === 2) return Boolean(job?.startsWith("mine:"));
      if (matchMode === 3) return Boolean(job?.startsWith("build:"));
      return !job?.startsWith("react:") && !job?.startsWith("fill:");
    };
    const eligible = (c: Creep, minParts: number): boolean =>
      part !== null &&
      (c.spawning || (c.ticksToLive ?? 0) > minTtl + boostWalkLoss(c, node)) &&
      unboostedParts(c, part) >= minParts;
    const pinnedId = boost.creepId;
    let pinned: Creep | undefined;
    const candidates: Creep[] = [];
    if (pinnedId) {
      for (const c of allCreeps) {
        if (c.id === pinnedId) {
          pinned = c;
          candidates.push(c);
          break;
        }
      }
    } else {
      for (const c of allCreeps) {
        if (matchesJob(c.memory.job)) candidates.push(c);
      }
    }
    const pinnedJobKind = jobPrefix(pinned?.memory.job);
    const fallbackMinParts = pinnedJobKind ? (boost.mineral === "GH" ? 2 : 1) : boost.parts;
    let active = false;
    for (const c of candidates) {
      if (eligible(c, boost.parts)) {
        active = true;
        break;
      }
    }
    const waiting: Creep[] = [];
    for (const c of allCreeps) {
      const job = c.memory.job;
      const matched = matchesJob(job);
      let isFallback = false;
      if (c.id !== pinnedId && matched) {
        isFallback = pinnedJobKind
          ? jobPrefix(job) === pinnedJobKind
          : !job?.startsWith("react:") && !job?.startsWith("fill:");
      }
      if (pinnedId && !active && isFallback && eligible(c, fallbackMinParts)) {
        active = true;
      }
      if (job !== jobId) {
        const isCand = pinnedId ? c === pinned : matched;
        if (isCand || isFallback) waiting.push(c);
      }
    }
    if (active) {
      prepareLabs(node, i.goal, crew, boost, candidates, waiting);
      return;
    }
    const lentBoost = findLentBoost(allCreeps, graph.roomName);
    prepareLabs(node, i.goal, crew, lentBoost?.request, lentBoost ? [lentBoost.creep] : undefined);
  },
  run: ({ graph }, i, creep) => {
    const node = graph.nodes[i.labNodeId];
    return node ? runTending(node, creep, graph.rooms[graph.roomName].creeps) : null;
  }
};

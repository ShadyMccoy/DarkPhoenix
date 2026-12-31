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
import { exitEdgeOf, moveToward } from "./move";
import type { BodyShape } from "../../sizing";
import { CREEP_LIFE } from "../../primitives";
import type { CreepOpType } from "../contract";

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
  for (const part of creep.body) {
    if (!creep.spawning && part.hits <= 0) continue;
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
  if (!creep.body?.length) return 0;
  return creep.body.filter(p => p.type === part && (creep.spawning || p.hits > 0) && !p.boost).length;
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

export function boostPartType(mineral: ResourceConstant): BodyPartConstant | null {
  if (typeof BOOSTS === "undefined") return null;
  const table = BOOSTS as Record<string, Record<string, Record<string, number>>>;
  for (const part of Object.keys(table)) {
    if (table[part]?.[mineral]) return part as BodyPartConstant;
  }
  return null;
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

const isAt = (creep: Creep, spots: Spot[]): boolean => spots.some(s => s.x === creep.pos.x && s.y === creep.pos.y);

function openTilesBeside({ pos, room }: StructureLab, posts: Spot[]): Spot[] {
  if (typeof room?.lookForAt !== "function" || typeof room.getTerrain !== "function") return [];
  const terrain = room.getTerrain();
  const tiles: Spot[] = [];
  for (let x = pos.x - 1; x <= pos.x + 1; x++) {
    for (let y = pos.y - 1; y <= pos.y + 1; y++) {
      if (terrain.get(x, y) === TERRAIN_MASK_WALL || posts.some(p => p.x === x && p.y === y)) continue;
      if (!room.lookForAt(LOOK_STRUCTURES, x, y).some(s => isObstacle(s.structureType))) tiles.push({ x, y });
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
  const nearestOf = (some: Spot[]): Spot | undefined =>
    [...some].sort((a, b) => steps(creep.pos, a) - steps(creep.pos, b))[0];
  const empty = tiles.filter(t => boostLab.room.lookForAt(LOOK_CREEPS, t.x, t.y).every(c => c.id === creep.id));
  const spot = nearestOf(empty) ?? (next ? nearestOf(tiles) : undefined);
  if (spot) creep.moveTo(spot.x, spot.y, roadMoveOpts(creep, 5));
  else if (posts.length === 0 || (tiles.length === 0 && next && ready)) {
    if (beside) return true;
    creep.moveTo(boostLab, roadMoveOpts(creep, 5));
  } else if (steps(creep.pos, boostLab.pos) > HOLD_RANGE) {
    creep.moveTo(boostLab, { ...roadMoveOpts(creep, 5), range: HOLD_RANGE });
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
  const isReady = (l: StructureLab): boolean =>
    l.mineralType === mineral &&
    (l.store[mineral] ?? 0) >= LAB_BOOST_MINERAL * unboosted &&
    (l.store[RESOURCE_ENERGY] ?? 0) >= LAB_BOOST_ENERGY * unboosted;
  if (boost.labNode) {
    const plan = boost.labNode.labPlan;
    const planned = plan?.boostLab ? labs.find(l => l.id === plan.boostLab) : undefined;
    if (!planned) return false;
    const queue = plan?.boostMineral === mineral && !creep.memory?.lendTo ? plan.boostQueue : undefined;
    if (queue && !queue.includes(creep.id)) return false;
    if (plan?.boostFor && plan.boostFor !== creep.id && creep.memory.arrived) return false;
    if (planned.mineralType && planned.mineralType !== mineral && (planned.store[planned.mineralType] ?? 0) > 0) {
      const alt = labs.find(isReady);
      if (!alt) return false;
      if ((creep.ticksToLive ?? 0) <= boostMinTtl(mineral) + boostWalkLoss(creep, alt.pos)) return false;
      moveToBoostLab(creep, alt, posts, turn ?? { next: false, ready: true });
      return true;
    }
    if ((creep.ticksToLive ?? 0) <= boostMinTtl(mineral) + boostWalkLoss(creep, planned.pos)) return false;
    if (!plan?.boostReady) {
      const term = boost.labNode.terminal;
      const inLabs = labs.reduce((sum, l) => sum + (l.mineralType === mineral ? l.store[mineral] ?? 0 : 0), 0);
      const energyInLabs = labs.reduce((sum, l) => sum + (l.store[RESOURCE_ENERGY] ?? 0), 0);
      if (
        inLabs + (term?.store[mineral] ?? 0) < LAB_BOOST_MINERAL * unboosted ||
        energyInLabs + (term?.store[RESOURCE_ENERGY] ?? 0) < LAB_BOOST_ENERGY * unboosted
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
  const lab =
    labs.find(isReady) ??
    (turn && !turn.ready ? labs.find(l => l.mineralType === mineral && (l.store[mineral] ?? 0) > 0) : undefined);
  if (!lab) return false;
  if ((creep.ticksToLive ?? 0) <= boostMinTtl(mineral) + boostWalkLoss(creep, lab.pos)) return false;
  moveToBoostLab(creep, lab, posts, turn ?? { next: true, ready: true });
  return true;
}

export function labWorld(node: WorldNode, tenders: Creep[], boostRequest?: BoostRequest): LabWorld | null {
  const { terminal, labs, posts } = node;
  if (!terminal || !labs || !posts) return null;
  const goods = (store: StoreDefinition): Goods => ({ ...(store as unknown as Goods) });
  return {
    labs: labs.map(l => ({
      id: l.id,
      x: l.pos.x,
      y: l.pos.y,
      mineral: l.mineralType ?? null,
      amount: l.mineralType ? l.store[l.mineralType] ?? 0 : 0,
      cooldown: l.cooldown,
      energy: l.store[RESOURCE_ENERGY] ?? 0
    })),
    terminal: { id: terminal.id, x: terminal.pos.x, y: terminal.pos.y, store: goods(terminal.store) },
    tenders: tenders
      .filter(c => !c.spawning)
      .map(c => ({
        id: c.id,
        x: c.pos.x,
        y: c.pos.y,
        ttl: c.ticksToLive ?? CREEP_LIFE,
        capacity: c.store.getCapacity(),
        store: goods(c.store)
      })),
    posts,
    ...(boostRequest ? { boostRequest } : {})
  };
}

/** The creeps the stock has a dose for: those at the labs already, then those with most of their life ahead. */
function boostQueue(node: WorldNode, { mineral, creepId }: BoostRequest, pool: Creep[]): string[] {
  const part = boostPartType(mineral);
  if (!part) return [];
  const inLabs = (node.labs ?? []).reduce((sum, l) => sum + (l.mineralType === mineral ? l.store[mineral] ?? 0 : 0), 0);
  let left = inLabs + (node.terminal?.store[mineral] ?? 0);
  const first = (c: Creep): number => (c.id === creepId ? 2 : waitsAtLab(c, node) ? 1 : 0);
  const ttl = (c: Creep): number => c.ticksToLive ?? CREEP_LIFE;
  const queue: string[] = [];
  const waiting = pool
    .filter(c => !c.spawning && ttl(c) > boostMinTtl(mineral) + boostWalkLoss(c, node) && unboostedParts(c, part) > 0)
    .sort((a, b) => first(b) - first(a) || ttl(b) - ttl(a));
  for (const c of waiting) {
    left -= LAB_BOOST_MINERAL * unboostedParts(c, part);
    if (left < 0) break;
    queue.push(c.id);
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
  if (!world || !node.labs) return;
  const making = tenders.find(c => c.memory.make)?.memory.make ?? null;
  const plan = planLabs(world, goal, making);
  for (const c of tenders) c.memory.make = plan.make ?? undefined;
  const byId = new Map(node.labs.map(l => [l.id as string, l]));
  plan.reactions = plan.reactions.filter(({ lab, from }) => {
    const target = byId.get(lab);
    const a = byId.get(from[0]);
    const b = byId.get(from[1]);
    return Boolean(target && a && b && target.runReaction(a, b) === OK);
  });
  const boostLab = boostRequest && plan.boostLab ? byId.get(plan.boostLab) : undefined;
  if (boostRequest && boostLab) {
    const pool = boostCandidates ?? (boostLab.room?.find ? boostLab.room.find(FIND_MY_CREEPS) : tenders);
    const next = pool
      .filter(
        c =>
          (!boostLab.pos.roomName || !c.room?.name || c.room.name === boostLab.pos.roomName) &&
          matchesBoostRequest(c, boostRequest)
      )
      .sort((a, b) => steps(a.pos, boostLab.pos) - steps(b.pos, boostLab.pos))[0];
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

export function runTending(node: WorldNode, creep: Creep, crew: Creep[]): Report<"compound"> | null {
  const c0 = nowCpu();
  const { labPlan, terminal, labs } = node;
  if (!labPlan || !terminal || !labs) return null;
  let deliveredTtl: number | undefined;
  if (creep.room && node.room && creep.room.name !== node.room) {
    moveToward(creep, node, 1);
  } else {
    const at = (id: string): StructureLab | StructureTerminal => labs.find(l => l.id === id) ?? terminal;
    const taker = (id: string): Creep | StructureLab | StructureTerminal => crew.find(c => c.id === id) ?? at(id);
    const order = labPlan.orders.find(o => o.tender === creep.id);
    if (order) {
      const { withdraw: w, transfer: t, goTo } = order;
      if (w) creep.withdraw(at(w.target), w.resource as ResourceConstant, w.amount);
      if (t) creep.transfer(taker(t.target), t.resource as ResourceConstant, t.amount);
      if (goTo) creep.moveTo(goTo.x, goTo.y);
      if (order.retire) creep.memory.recycle = true;
    }
    if (!order?.goTo && !order?.retire && creep.room && node.room && exitEdgeOf(creep.pos)) {
      moveToward(creep, node, 0, { reusePath: 4, maxRooms: 1 });
    }
    const posted = (node.posts ?? []).some(p => p.x === creep.pos.x && p.y === creep.pos.y);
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
    const creep = creeps.find(c => c.id === boost.creepId);
    if (!creep) return true;
    if (!creep.spawning && (creep.ticksToLive ?? 0) <= boostMinTtl(boost.mineral)) return true;
    if (unboostedParts(creep, part) < boost.parts) return true;
  }
  return false;
}

export function findLentBoost(
  creeps: readonly Creep[],
  roomName: string
): { creep: Creep; request: BoostRequest } | null {
  const eligible: { creep: Creep; mineral: ResourceConstant; parts: number }[] = [];
  for (const creep of creeps) {
    const { lendFrom, lendTo, lendBoosted, lendCompound } = creep.memory;
    if (lendFrom !== roomName || !lendTo || lendBoosted || !lendCompound) continue;
    const part = boostPartType(lendCompound);
    if (!part) continue;
    if (!creep.spawning && (creep.ticksToLive ?? 0) <= boostMinTtl(lendCompound)) continue;
    const parts = unboostedParts(creep, part);
    if (parts <= 0) continue;
    eligible.push({ creep, mineral: lendCompound, parts });
  }
  if (eligible.length === 0) return null;
  eligible.sort(
    (a, b) =>
      Number(a.creep.spawning) - Number(b.creep.spawning) || (b.creep.ticksToLive ?? 0) - (a.creep.ticksToLive ?? 0)
  );
  const pick = eligible[0];
  return {
    creep: pick.creep,
    request: {
      mineral: pick.mineral,
      ...(pick.creep.spawning ? {} : { creepId: pick.creep.id }),
      parts: pick.parts
    }
  };
}

export const reactOp: CreepOpType<"react"> = {
  actor: "creep",
  traits: { domain: "mineral", carriesOre: true },
  station: i => i.labNodeId,
  id: i => `react:${i.labNodeId}`,
  score: i => crewed("compound", i.labNodeId, i.crew, ttl => scoreReact(i.crew.body, ttl, i.rate), i.rate),
  prepare: ({ graph }, i) => {
    const node = graph.nodes[i.labNodeId];
    const allCreeps = graph.rooms[graph.roomName].creeps;
    const crew = allCreeps.filter(c => c.memory.job === `react:${i.labNodeId}`);
    if (!node) return;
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
    const jobMatch = (c: Creep): boolean => {
      if (workEffects?.upgradeController) return c.memory.job === upgradeJob;
      if (workEffects?.harvest) return Boolean(c.memory.job?.startsWith("mine:"));
      if (workEffects?.build) return Boolean(c.memory.job?.startsWith("build:"));
      return !c.memory.job?.startsWith("react:") && !c.memory.job?.startsWith("fill:");
    };
    const eligible = (c: Creep, minParts: number): boolean =>
      part !== null &&
      (c.spawning || (c.ticksToLive ?? 0) > minTtl + boostWalkLoss(c, node)) &&
      unboostedParts(c, part) >= minParts;
    const pinned = boost.creepId ? allCreeps.find(c => c.id === boost.creepId) : undefined;
    const candidates = boost.creepId ? (pinned ? [pinned] : []) : allCreeps.filter(jobMatch);
    const pinnedJobKind = pinned?.memory.job?.split(":")[0];
    const fallbackMatch = (c: Creep): boolean => {
      if (c.id === boost.creepId || !jobMatch(c)) return false;
      if (pinnedJobKind) return c.memory.job?.split(":")[0] === pinnedJobKind;
      return !c.memory.job?.startsWith("react:") && !c.memory.job?.startsWith("fill:");
    };
    const active =
      candidates.some(c => eligible(c, boost.parts)) ||
      (Boolean(boost.creepId) &&
        allCreeps.some(
          c => fallbackMatch(c) && eligible(c, pinnedJobKind ? (boost.mineral === "GH" ? 2 : 1) : boost.parts)
        ));
    const waiting = allCreeps.filter(c => !crew.includes(c) && (candidates.includes(c) || fallbackMatch(c)));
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

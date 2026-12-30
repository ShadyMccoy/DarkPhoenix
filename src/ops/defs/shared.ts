import { CREEP_LIFE, FIGHT_PART_COST, SPAWN_TICKS_PER_PART, bodyCost, partCount, walkPace } from "../../primitives";
import type { Crew, Score } from "../contract";
import { Flow, Good, flow } from "../flow";
import type { OpScore, OpsBodyShape, WorldNode } from "../types";
import type { BodyShape } from "../../sizing";

export const PLAN_INTERVAL = 25;
export const DEAL_CPU = 0.2;
export const INTENT_CPU = 0.2;
export const RELAY_SHOT_MIN = 600;
export const CLAIM_LIFE = 600;

export const STEPS: Record<string, DirectionConstant> = {
  "0,-1": 1,
  "1,-1": 2,
  "1,0": 3,
  "1,1": 4,
  "0,1": 5,
  "-1,1": 6,
  "-1,0": 7,
  "-1,-1": 8
};

export function nowCpu(): number {
  return Game.cpu.getUsed();
}

export function range(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

export function nodeRange(creep: Creep, target: { x: number; y: number; room: string }): number {
  if (creep.room.name !== target.room) return Infinity;
  return range(creep.pos.x, creep.pos.y, target.x, target.y);
}

export function near(creep: Creep, target: { pos: { x: number; y: number; roomName?: string } }, dist = 1): boolean {
  return (
    (!target.pos.roomName || creep.room.name === target.pos.roomName) &&
    range(creep.pos.x, creep.pos.y, target.pos.x, target.pos.y) <= dist
  );
}

export function isObstacle(t: string): boolean {
  return (OBSTACLE_OBJECT_TYPES as string[]).includes(t);
}

export function nearest<T extends { pos: { x: number; y: number } }>(
  creep: Creep,
  items: T[]
): { item: T; dist: number } | undefined {
  let best: T | undefined;
  let bestD = Infinity;
  for (const item of items) {
    const d = range(creep.pos.x, creep.pos.y, item.pos.x, item.pos.y);
    if (d < bestD) {
      best = item;
      bestD = d;
    }
  }
  return best ? { item: best, dist: bestD } : undefined;
}

export const isMineJob = (job: string | undefined): boolean =>
  Boolean(job?.startsWith("mine:") || job?.startsWith("mineMineral:"));

export function isStationaryCreep(c: Creep): boolean {
  return (
    !c.my ||
    c.fatigue > 0 ||
    c.getActiveBodyparts(MOVE) === 0 ||
    (Boolean(c.memory.arrived) && (isMineJob(c.memory.job) || Boolean(c.memory.job?.startsWith("upgrade:"))))
  );
}

export const storageOf = (node: WorldNode): StructureStorage | undefined =>
  node.stores?.find((s): s is StructureStorage => s.structureType === STRUCTURE_STORAGE);

export function bodyAmort(body: BodyShape, arrivalTtl: number): { energyEt: number; spawnPartsEt: number } {
  return {
    energyEt: bodyCost(body) / arrivalTtl,
    spawnPartsEt: partCount(body) / arrivalTtl
  };
}

export function roadMoveOpts(creep: Creep, reusePath: number, expectedEnergy?: number): MoveToOpts {
  const energy = expectedEnergy ?? creep.store[RESOURCE_ENERGY] ?? 0;
  const used = Math.ceil(energy / 50);
  const work = creep.getActiveBodyparts(WORK);
  const move = creep.getActiveBodyparts(MOVE);
  if (work + used > move) {
    return { reusePath, plainCost: 5, swampCost: 25 };
  }
  if (used === 0 && move > 0 && work * 5 <= move) {
    return { reusePath, ignoreRoads: true, plainCost: 2, swampCost: 2 };
  }
  return { reusePath };
}

export function markArrived(creep: Creep): number | undefined {
  if (creep.memory.arrived) return undefined;
  creep.memory.arrived = true;
  return creep.ticksToLive ?? 0;
}

export const haulPath = (i: { supply: { at: string }; toNodeId: string }): string => `${i.supply.at}->${i.toNodeId}`;

export const boostOf = (p: BodyPartDefinition): Record<string, number> =>
  p.boost && typeof BOOSTS !== "undefined"
    ? (BOOSTS as Record<string, Record<string, Record<string, number>>>)[p.type]?.[p.boost] ?? {}
    : {};

export function opsPartCount(body: OpsBodyShape): number {
  return partCount(body) + (body.claim ?? 0) + (body.ranged ?? 0) + (body.attack ?? 0) + (body.heal ?? 0);
}

export function opsBodyCost(body: OpsBodyShape): number {
  return (
    bodyCost(body) +
    (body.claim ?? 0) * 600 +
    (body.ranged ?? 0) * 150 +
    (body.attack ?? 0) * FIGHT_PART_COST.attack +
    (body.heal ?? 0) * FIGHT_PART_COST.heal
  );
}

export function invalidScore(note: string): OpScore {
  return {
    ok: false,
    outputEt: 0,
    cpEt: 0,
    consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: 0 },
    value: 0,
    note
  };
}

export function scoreSpawn(body: OpsBodyShape, walkDist: number): OpScore {
  const parts = opsPartCount(body);
  const life = (body.claim ?? 0) > 0 ? CLAIM_LIFE : CREEP_LIFE;
  const buildTicks = parts * SPAWN_TICKS_PER_PART;
  const walkTicks = walkDist * walkPace(body);
  const arrivalTtl = Math.max(0, life - walkTicks);
  const deliveryTicks = buildTicks + walkTicks;
  const spawnPartsEt = arrivalTtl > 0 ? parts / arrivalTtl : Infinity;
  return {
    ok: arrivalTtl > 0,
    outputEt: arrivalTtl > 0 ? 1 / arrivalTtl : 0,
    arrivalTtl,
    deliveryTicks,
    cpEt: 0,
    consumes: {
      energyEt: 0,
      spawnPartsEt,
      cpuPerTick: 0.02
    },
    value: arrivalTtl / life,
    note: `build ${buildTicks}t + walk ${walkTicks}t => ttl ${arrivalTtl}`
  };
}

export const crewTake = (hands: Crew): Flow<"crew"> => flow("crew", hands.at, hands.rate);

export function crewed<G extends Exclude<Good, "crew">>(
  good: G,
  at: string,
  hands: Crew,
  each: (ttl: number) => OpScore,
  cap = Infinity,
  supply?: { good: Good; at: string }
): Score<G> {
  const one = each(hands.arrivalTtl);
  const rate = Math.min(cap, hands.rate * one.outputEt);
  const crewFlow = crewTake(hands);
  return {
    gives: [flow(good, at, rate)] as unknown as Score<G>["gives"],
    takes: supply ? [flow(supply.good, supply.at, rate), crewFlow] : [crewFlow],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: one.consumes.cpuPerTick
  };
}

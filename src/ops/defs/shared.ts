import { CREEP_LIFE, FIGHT_PART_COST, SPAWN_TICKS_PER_PART, bodyCost, partCount, walkPace } from "../../primitives";
import type { Crew, Score } from "../contract";
import { Flow, Good, flow } from "../flow";
import type { OpScore, OpsBodyShape } from "../types";

export const PLAN_INTERVAL = 25;
export const DEAL_CPU = 0.2;
export const INTENT_CPU = 0.2;
export const RELAY_SHOT_MIN = 600;
export const CLAIM_LIFE = 600;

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

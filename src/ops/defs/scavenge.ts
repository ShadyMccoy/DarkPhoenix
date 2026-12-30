import type { NodeGraph, Spoils } from "../types";
import { crewed, opsBodyCost } from "./shared";
import { runHauling, scoreHaul } from "./haul";
import type { BodyShape } from "../../sizing";
import { CREEP_LIFE } from "../../primitives";
import type { CreepOpType } from "../contract";
import type { Report } from "../flow";
import { haulerBodyFor } from "../../sizing";
import { moveToward } from "./move";

/** How soon the find should be home, the quickest first: others are after it too. */
const WITHIN = [500, 1000, CREEP_LIFE];
const MOST_HAULERS = 3;
/** A crew must bring this many times its price: the energy may be gone when it gets there. */
const PAYBACK = 2;
/** Less than this over its price is not worth a place in the spawn. */
const LEAST_GAIN = 500;
const TTL_SPARE = 20;
const LEAST_LOAD = 50;

/** The least life a hauler needs to set out once more. */
export const roundTripOf = (dist: number): number => 2 * dist + TTL_SPARE;

type Find = Pick<Spoils, "energy" | "refillEt" | "dist">;

/** The crew that fetches a find soonest and still pays well, or null when none does. */
export function scavengeCrew(
  { energy, refillEt, dist }: Find,
  budget: number
): { body: BodyShape; count: number; rate: number } | null {
  const life = CREEP_LIFE - dist;
  const trips = Math.floor(life / (2 * Math.max(dist, 1)));
  if (trips < 1) return null;
  for (const ticks of WITHIN) {
    const rate = energy / ticks + refillEt;
    for (let count = 1; count <= MOST_HAULERS; count++) {
      const body = haulerBodyFor(rate / count, dist, budget);
      if (!body) return null;
      const carries = count * body.carry * CARRY_CAPACITY;
      if (count < MOST_HAULERS && carries / (2 * dist) < rate) continue;
      const brings = Math.min(energy + refillEt * life, trips * carries);
      const price = count * opsBodyCost(body);
      if (brings >= PAYBACK * price && brings - price >= LEAST_GAIN) return { body, count, rate };
      break;
    }
  }
  return null;
}

export function runScavenging(graph: NodeGraph, room: string, dist: number, creep: Creep): Report<"energy"> | null {
  const home = graph.spawnNode;
  if (!home) return null;
  const spoils = graph.spoils?.[room];
  const { memory, store } = creep;
  const carried = store[RESOURCE_ENERGY];
  const ttl = creep.ticksToLive ?? CREEP_LIFE;
  if (carried > 0 && !memory.d) {
    const lies =
      creep.room.name !== room ||
      Boolean(spoils?.node.piles?.some(p => p.amount >= LEAST_LOAD)) ||
      Boolean(spoils?.node.stores?.some(s => s.store[RESOURCE_ENERGY] >= LEAST_LOAD));
    const waits = Boolean(spoils?.refillEt) && carried < store.getCapacity(RESOURCE_ENERGY) / 2;
    if (!spoils || ttl <= dist + TTL_SPARE || (!lies && !waits)) memory.d = true;
  }
  if (!spoils && carried === 0) {
    if (creep.room.name !== home.room || creep.pos.getRangeTo(home.x, home.y) > 4) moveToward(creep, home, 4);
    return { gave: [], cpu: 0, idle: true };
  }
  return runHauling(spoils?.node ?? { ...home, id: `spoils:${room}`, room }, home, creep, dist, roundTripOf(dist));
}

export const scavengeOp: CreepOpType<"scavenge"> = {
  actor: "creep",
  traits: { domain: "logistics", casual: true },
  station: i => i.supply.at,
  id: i => `scavenge:${i.room}`,
  score: i =>
    crewed("energy", i.toNodeId, i.crew, ttl => scoreHaul(i.crew.body, i.dist, ttl, Infinity), i.supply.rate, i.supply),
  run: ({ graph }, i, creep) => runScavenging(graph, i.room, i.dist, creep)
};

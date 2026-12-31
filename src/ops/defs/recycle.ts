import { Amount, Report, amount, flow } from "../flow";
import { BANK_KEEP_FREE, CLAIM_LIFE, INTENT_CPU, PLAN_INTERVAL, near, nowCpu, storageOf } from "./shared";
import { CREEP_LIFE, FIGHT_PART_COST, PART_COST, loadedTripTicks } from "../../primitives";
import type { Inputs, RunContext, StructureOpType } from "../contract";
import { CPU_PRICE } from "../upgradeScore";
import type { WorldNode } from "../types";
import { moveToward } from "./move";
import { roomsRange } from "../paths";

/** Ticks without work before a creep is given up on: two planning rounds (owner 2026-12-30). */
export const IDLE_LIMIT = 2 * PLAN_INTERVAL;
/** A hauler's route closes and opens again as piles drain and fill. In six saved worlds half of those left waiting were
 * wanted again, most of them within 375 ticks; hardly any did much work after a longer wait. */
export const HAULER_IDLE_LIMIT = 400;
/** The most energy the game gives back for one part. */
const PART_REFUND_CAP = 125;

const PRICE: Record<BodyPartConstant, number> = {
  ...PART_COST,
  ...FIGHT_PART_COST,
  ranged_attack: 150,
  claim: 600,
  tough: 10
};

export function givenUpOn(c: Creep, tick: number): boolean {
  const { idleSince, job, recycle, lendTo } = c.memory;
  if (c.spawning || recycle || lendTo || idleSince === undefined) return false;
  const kind = job?.split(":")[0];
  return tick - idleSince >= (kind === "haul" || kind === "roadHaul" ? HAULER_IDLE_LIMIT : IDLE_LIMIT);
}

/** What a spawn gives back for a creep: its price for the share of its life that is left. */
export function refundOf(body: { type: BodyPartConstant }[], ttl: number): number {
  const life = body.some(p => p.type === "claim") ? CLAIM_LIFE : CREEP_LIFE;
  const share = Math.max(0, ttl) / life;
  return Math.floor(body.reduce((sum, p) => sum + Math.min(PART_REFUND_CAP, PRICE[p.type] * share), 0));
}

export function walkTicks(c: Creep, dist: number): number {
  if (c.getActiveBodyparts(MOVE) === 0) return Infinity;
  const heavy = c.body.filter(p => p.type !== MOVE && p.type !== CARRY).length;
  const load = Math.ceil(c.store.getUsedCapacity() / 50);
  return loadedTripTicks(heavy, load, c.getActiveBodyparts(MOVE), dist, false);
}

/** Energy won by recycling `c`, `dist` steps from the spawn: what it still gives on arrival, less the CPU of the walk. */
export function recycleWorth(c: Creep, dist: number): number {
  const refund = refundOf(c.body, (c.ticksToLive ?? 0) - walkTicks(c, dist));
  return refund > 0 ? refund - CPU_PRICE * INTENT_CPU * (dist + 1) : 0;
}

/** The energy a creep gives back would find no room. */
export function isFull(storage: StructureStorage | undefined): boolean {
  return storage !== undefined && storage.store.getFreeCapacity(RESOURCE_ENERGY) < BANK_KEEP_FREE;
}

/** For a creep that asks: the spawn, unless its corpse gives as much where it stands. */
export function fateOf(c: Creep, dist: number): "recycle" | "suicide" {
  return recycleWorth(c, dist) > CREEP_CORPSE_RATE * refundOf(c.body, c.ticksToLive ?? 0) ? "recycle" : "suicide";
}

/** The plan has its replacement ready for the tick it would have died. Until that one is there, a room short of a creep
 * would hire in a panic. */
function isRelieved(c: Creep, creeps: Creep[], wanted: number): boolean {
  const { job } = c.memory;
  return creeps.filter(x => x !== c && x.memory.job === job && !x.memory.recycle).length >= wanted;
}

type Desk = Pick<WorldNode, "room" | "x" | "y"> & { at: string; spawn: StructureSpawn; storage?: StructureStorage };

/** The spawn of the room it stands in, or else the one at home. */
function deskFor(c: Creep, home: Desk): Desk {
  if (c.room.name === home.room) return home;
  const spawn = c.room.find(FIND_MY_SPAWNS)[0];
  if (!spawn) return home;
  const { name: room, storage } = c.room;
  return { room, x: spawn.pos.x, y: spawn.pos.y, at: `spawn:${room}`, spawn, storage };
}

const idIn = (room: string): string => `recycle:${room}`;

export function runRecycling({ graph, wanted }: RunContext, i: Inputs["recycle"]): Report<"energy"> {
  const c0 = nowCpu();
  const hub = graph.nodes[i.spawnNodeId];
  const first = hub?.spawns?.[0];
  const gave: Amount<"energy">[] = [];
  const done = (): Report<"energy"> => ({ gave, cpu: nowCpu() - c0 });
  if (!hub || !first) return done();
  const home: Desk = { room: hub.room, x: hub.x, y: hub.y, at: hub.id, spawn: first, storage: storageOf(hub) };
  const taking = new Set<string>();
  const own = idIn(graph.roomName);
  const send = (c: Creep, desk: Desk): void => {
    if (!near(c, desk.spawn)) moveToward(c, desk, 1);
    else if (!taking.has(desk.at) && desk.spawn.recycleCreep(c) === OK) {
      taking.add(desk.at);
      c.memory.job = own;
      gave.push(amount("energy", desk.at, refundOf(c.body, c.ticksToLive ?? 0) + c.store[RESOURCE_ENERGY]));
    }
  };
  const named = new Set(i.creeps.map(c => c.name));
  const { creeps } = graph.rooms[graph.roomName];
  for (const c of creeps) {
    if (
      c.memory.recycle &&
      !c.spawning &&
      c.room.name === deskFor(c, home).room &&
      isRelieved(c, creeps, wanted?.get(c.memory.job ?? "") ?? 0)
    ) {
      c.memory = { job: own, opRoom: graph.roomName };
    }
    if (c.memory.job === own) {
      const desk = deskFor(c, home);
      const fate = isFull(desk.storage) ? "suicide" : fateOf(c, roomsRange(c.pos, desk) - 1);
      if (fate === "recycle") send(c, desk);
      else c.suicide();
    } else if (named.has(c.name) && givenUpOn(c, Game.time)) send(c, home);
  }
  return done();
}

/** The one place where creeps end: those no job wants, and those that ask (`memory.recycle`). */
export const recycleOp: StructureOpType<"recycle"> = {
  actor: "structure",
  traits: { domain: "meta" },
  id: (_, room) => idIn(room),
  score: i => ({
    gives: [
      flow(
        "energy",
        i.spawnNodeId,
        i.creeps.reduce((sum, c) => (c.walk < PLAN_INTERVAL ? sum + c.refund : sum), 0) / PLAN_INTERVAL
      )
    ],
    energyEt: 0,
    spawnPartsEt: 0,
    cpuPerBody: INTENT_CPU * i.creeps.length
  }),
  run: runRecycling
};

import {
  CLAIM_LIFE,
  CREEP_LIFE,
  FIGHT_PART_COST,
  SPAWN_TICKS_PER_PART,
  bodyCost,
  partCount,
  walkPace
} from "../../primitives";

export { CLAIM_LIFE };
export const INVADER = "Invader";
import type { Crew, Score } from "../contract";
import { Flow, Good, flow } from "../flow";
import type { OpScore, OpsBodyShape, Refill, WorldNode } from "../types";
import { exitEdgeOf, moveToward } from "./move";
import type { BodyShape } from "../../sizing";

export const PLAN_INTERVAL = 25;
/** Room a storage keeps free. */
export const BANK_KEEP_FREE = 10000;
export const DEAL_CPU = 0.2;
export const INTENT_CPU = 0.2;
export const RELAY_SHOT_MIN = 600;
export const CONTROLLER_SIGN = "96";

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

export function needsControllerSign(creep: Creep, ctrl: StructureController | undefined): ctrl is StructureController {
  if (!ctrl) return false;
  const me = creep.owner?.username;
  if (me && ctrl.sign?.username === me) return false;
  if (!me && ctrl.sign?.text === CONTROLLER_SIGN) return false;
  return true;
}

export function signIfOther(creep: Creep, ctrl: StructureController | undefined): boolean {
  if (!needsControllerSign(creep, ctrl) || typeof creep.signController !== "function") return false;
  return creep.signController(ctrl, CONTROLLER_SIGN) === OK;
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

const ORPHAN_PILE_MIN = 100;
const DEFAULT_REUSE_5: MoveToOpts = { reusePath: 5 };

let harvestTick = -1;
const harvested = new Map<string, number>();

let withdrawTick = -1;
const withdrawn = new Map<string, number>();

function storeDrawn(st: { id: string }): number {
  if (withdrawTick !== Game.time) {
    withdrawTick = Game.time;
    withdrawn.clear();
  }
  return withdrawn.get(st.id) ?? 0;
}

function recordWithdraw(st: { id: string }, amount: number): void {
  if (withdrawTick !== Game.time) {
    withdrawTick = Game.time;
    withdrawn.clear();
  }
  withdrawn.set(st.id, (withdrawn.get(st.id) ?? 0) + amount);
}

function storeEnergyLeft(st: { id: string; store: { [RESOURCE_ENERGY]: number } }): number {
  return Math.max(0, st.store[RESOURCE_ENERGY] - storeDrawn(st));
}

export function biggestPile(
  piles: Resource<RESOURCE_ENERGY>[] | undefined,
  keep: (p: Resource<RESOURCE_ENERGY>) => boolean
): Resource<RESOURCE_ENERGY> | null {
  if (!piles || piles.length === 0) return null;
  let best: Resource<RESOURCE_ENERGY> | null = null;
  for (const p of piles) {
    if (keep(p) && (!best || p.amount > best.amount)) best = p;
  }
  return best;
}

function hasMinerAt(room: Room | undefined, pos: RoomPosition): boolean {
  if (!room) return false;
  return room.lookForAt(LOOK_CREEPS, pos.x, pos.y).some(c => c.my && c.memory.job?.startsWith("mine:"));
}

function orphanSourcePile(
  node: WorldNode,
  minAmount: number,
  keep: (p: Resource<RESOURCE_ENERGY>) => boolean = () => true
): Resource<RESOURCE_ENERGY> | null {
  if (node.kind !== "source" || !node.piles || node.piles.length < 2) return null;
  const room = node.source?.room ?? node.piles[0]?.room;
  const anyManned = node.piles.some(p => p.amount > 0 && hasMinerAt(room, p.pos));
  const anchor = anyManned ? null : biggestPile(node.piles, p => p.amount > 0);
  return biggestPile(node.piles, p => p.amount >= minAmount && p !== anchor && !hasMinerAt(room, p.pos) && keep(p));
}

export function moveToPos(
  creep: Creep,
  target: { pos: RoomPosition },
  stopRange: number,
  opts: MoveToOpts | number = 5
): void {
  const moveOpts = typeof opts === "number" ? { reusePath: opts } : opts;
  if (creep.room.name !== target.pos.roomName) {
    moveToward(creep, { x: target.pos.x, y: target.pos.y, room: target.pos.roomName }, stopRange, moveOpts);
    return;
  }
  creep.moveTo(target, moveOpts);
}

export function moveOrPickup(creep: Creep, pile: Resource<RESOURCE_ENERGY>, opts: MoveToOpts | number = 5): number {
  if (creep.room.name !== pile.pos.roomName || !near(creep, pile)) {
    moveToPos(creep, pile, 1, opts);
    return 0;
  }
  return creep.pickup(pile) === OK ? Math.min(creep.store.getFreeCapacity(RESOURCE_ENERGY), pile.amount) : 0;
}

export function moveOrWithdraw(
  creep: Creep,
  target: StructureLink | StructureContainer | StructureStorage | StructureTerminal,
  opts: MoveToOpts | number,
  maxDraw = Infinity
): number {
  if (creep.room.name !== target.pos.roomName || !near(creep, target)) {
    moveToPos(creep, target, 1, opts);
    return 0;
  }
  const want = Math.min(creep.store.getFreeCapacity(RESOURCE_ENERGY), storeEnergyLeft(target), maxDraw);
  if (want <= 0) return 0;
  const rc = Number.isFinite(maxDraw)
    ? creep.withdraw(target, RESOURCE_ENERGY, want)
    : creep.withdraw(target, RESOURCE_ENERGY);
  if (rc === OK) {
    recordWithdraw(target, want);
    return want;
  }
  return 0;
}

export function moveOrTransfer(
  creep: Creep,
  target: Refill | StructureLink | StructureContainer | StructureStorage | StructureTerminal,
  carried: number,
  opts: MoveToOpts,
  mode: "before" | "check" | "after" = "before"
): number {
  if (creep.room.name !== target.pos.roomName || !near(creep, target)) {
    moveToPos(creep, target, 1, opts);
    return 0;
  }
  if (mode === "after") {
    return creep.transfer(target, RESOURCE_ENERGY) === OK
      ? Math.min(carried, target.store.getFreeCapacity(RESOURCE_ENERGY))
      : 0;
  }
  const free = target.store.getFreeCapacity(RESOURCE_ENERGY);
  if (mode === "check" && free <= 0) return 0;
  return creep.transfer(target, RESOURCE_ENERGY) === OK ? Math.min(carried, free) : 0;
}

export function syncDelivery(creep: Creep): void {
  if (creep.memory.d && creep.store[RESOURCE_ENERGY] === 0) creep.memory.d = false;
  if (!creep.memory.d && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) creep.memory.d = true;
}

export function claimHarvest(src: Source, want: number): number {
  if (harvestTick !== Game.time) {
    harvestTick = Game.time;
    harvested.clear();
  }
  const taken = harvested.get(src.id) ?? 0;
  const got = Math.max(0, Math.min(want, src.energy - taken));
  harvested.set(src.id, taken + got);
  return got;
}

export function storeRingFull(room: Room, st: Structure): boolean {
  const terrain = Game.map.getRoomTerrain(room.name);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = st.pos.x + dx;
      const y = st.pos.y + dy;
      if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (room.lookForAt(LOOK_STRUCTURES, x, y).some(s => isObstacle(s.structureType))) continue;
      if (room.lookForAt(LOOK_CREEPS, x, y).length === 0) return false;
    }
  }
  return true;
}

export function linkUnderstaffed(link: StructureLink, self: Creep, inflowEt?: number): boolean {
  if (!link.room?.lookForAtArea) return true;
  const needWork = Math.max(30, Math.ceil((inflowEt ?? 30) * 1.15));
  const { x, y } = link.pos;
  const entries = link.room.lookForAtArea(
    LOOK_CREEPS,
    Math.max(0, y - 1),
    Math.max(0, x - 1),
    Math.min(49, y + 1),
    Math.min(49, x + 1),
    true
  );
  let work = 0;
  for (const e of entries) {
    const c = e.creep;
    if (c.id !== self.id && c.my && c.memory.job === self.memory.job) {
      work += c.getActiveBodyparts(WORK);
      if (work >= needWork) return false;
    }
  }
  return !storeRingFull(link.room, link);
}

function pileReachable(creep: Creep, p: Resource<RESOURCE_ENERGY>): boolean {
  if (creep.room.name !== p.pos.roomName) return true;
  if (near(creep, p)) return true;
  const room = creep.room;
  const terrain = Game.map.getRoomTerrain(room.name);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = p.pos.x + dx;
      const y = p.pos.y + dy;
      if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (room.lookForAt(LOOK_STRUCTURES, x, y).some(s => isObstacle(s.structureType))) continue;
      if (room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).some(cs => isObstacle(cs.structureType))) continue;
      if (room.lookForAt(LOOK_CREEPS, x, y).some(c => c.id !== creep.id)) continue;
      return true;
    }
  }
  return false;
}

function preferStoreAtCtrl(creep: Creep, node: WorldNode, threshold: number, besideLink: boolean): boolean {
  if (node.kind !== "controller" || besideLink || !node.link || near(creep, node.link)) return false;
  return Boolean(
    node.stores?.some(
      s =>
        s.store[RESOURCE_ENERGY] >= threshold &&
        (near(creep, s) || !linkUnderstaffed(node.link!, creep, node.linkInflowEt))
    )
  );
}

function shouldUseLink(creep: Creep, node: WorldNode, threshold: number, linkEnergy: number): boolean {
  if (
    node.kind === "spawn" &&
    !(node.linkInflowEt && node.linkInflowEt > 0) &&
    Boolean(node.stores?.some(s => s.store[RESOURCE_ENERGY] >= threshold))
  ) {
    return false;
  }
  const besideLink =
    linkEnergy >= Math.max(1, threshold) &&
    ((Boolean(node.linkFed) && near(creep, node.link!)) ||
      (node.kind === "controller" &&
        creep.getActiveBodyparts(WORK) > 0 &&
        near(creep, node.link!) &&
        !node.piles?.some(p => p.amount >= threshold && near(creep, p))) ||
      (Boolean(node.linkWired) &&
        node.link!.store.getFreeCapacity(RESOURCE_ENERGY) < RELAY_SHOT_MIN &&
        (near(creep, node.link!) || linkUnderstaffed(node.link!, creep, node.linkInflowEt))));
  if (
    node.kind === "controller" &&
    !besideLink &&
    Boolean(node.piles?.some(p => p.amount >= threshold && pileReachable(creep, p)))
  ) {
    return false;
  }
  return !preferStoreAtCtrl(creep, node, threshold, besideLink);
}

export function takeEnergyAt(
  creep: Creep,
  node: WorldNode,
  minAmount = 1,
  opts?: MoveToOpts,
  maxDraw = Infinity
): { found: boolean; took: number } {
  if (maxDraw <= 0) return { found: false, took: 0 };
  const capped = Number.isFinite(maxDraw);
  const moveOpts = opts ?? DEFAULT_REUSE_5;
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const threshold = Math.min(minAmount, free);
  if (node.kind !== "source" && !node.post && node.link) {
    const linkEnergy = storeEnergyLeft(node.link);
    if (linkEnergy > 0 && shouldUseLink(creep, node, threshold, linkEnergy)) {
      return { found: true, took: moveOrWithdraw(creep, node.link, moveOpts, maxDraw) };
    }
  }
  const piles = node.piles;
  const stores = node.stores;
  if (creep.room.name === node.room) {
    const adjMin = Math.min(free, creep.store[RESOURCE_ENERGY] > 0 ? 15 : 20);
    const adjOrphan = orphanSourcePile(node, adjMin, p => near(creep, p) && (!capped || p.amount <= maxDraw));
    if (adjOrphan) {
      return { found: true, took: creep.pickup(adjOrphan) === OK ? Math.min(free, adjOrphan.amount) : 0 };
    }
    const adjPile = biggestPile(piles, p => p.amount >= adjMin && near(creep, p) && (!capped || p.amount <= maxDraw));
    if (adjPile) {
      return { found: true, took: creep.pickup(adjPile) === OK ? Math.min(free, adjPile.amount) : 0 };
    }
    if (stores && stores.length > 0) {
      for (const st of stores) {
        const avail = storeEnergyLeft(st);
        if (avail > 0 && avail >= threshold && near(creep, st)) {
          const want = Math.min(free, avail, maxDraw);
          const rc = capped ? creep.withdraw(st, RESOURCE_ENERGY, want) : creep.withdraw(st, RESOURCE_ENERGY);
          if (rc === OK) {
            recordWithdraw(st, want);
            return { found: true, took: want };
          }
          return { found: true, took: 0 };
        }
      }
    }
  }
  const orphan = orphanSourcePile(
    node,
    Math.min(free, Math.max(threshold, ORPHAN_PILE_MIN)),
    p => (!capped || p.amount <= maxDraw) && pileReachable(creep, p)
  );
  if (orphan) {
    return { found: true, took: moveOrPickup(creep, orphan, moveOpts) };
  }
  const bigPile = biggestPile(
    piles,
    p => p.amount >= threshold && (!capped || p.amount <= maxDraw) && pileReachable(creep, p)
  );
  if (bigPile) {
    return { found: true, took: moveOrPickup(creep, bigPile, moveOpts) };
  }
  if (stores && stores.length > 0) {
    for (const st of stores) {
      const avail = storeEnergyLeft(st);
      if (avail > 0 && avail >= threshold) {
        return { found: true, took: moveOrWithdraw(creep, st, moveOpts, maxDraw) };
      }
    }
  }
  const best = biggestPile(piles, p => p.amount > 0 && (!capped || p.amount <= maxDraw) && pileReachable(creep, p));
  if (best) {
    const waitMin = Math.min(threshold, 40);
    if (best.amount < waitMin) {
      if (creep.room.name !== best.pos.roomName || !near(creep, best)) moveToPos(creep, best, 1, moveOpts);
      return { found: true, took: 0 };
    }
    return { found: true, took: moveOrPickup(creep, best, moveOpts) };
  }
  return { found: false, took: 0 };
}

export function pickupTargetAt(
  creep: Creep,
  node: WorldNode,
  minAmount: number,
  expectedFree: number
): StructureLink | StructureContainer | StructureStorage | StructureTerminal | Resource<RESOURCE_ENERGY> | null {
  const threshold = Math.min(minAmount, expectedFree);
  if (node.kind !== "source" && !node.post && node.link) {
    const linkEnergy = node.link.store[RESOURCE_ENERGY];
    if (linkEnergy > 0 && shouldUseLink(creep, node, threshold, linkEnergy)) {
      return node.link;
    }
  }
  const piles = node.piles;
  const stores = node.stores;
  const orphan = orphanSourcePile(node, Math.min(expectedFree, Math.max(threshold, ORPHAN_PILE_MIN)), p =>
    pileReachable(creep, p)
  );
  if (orphan) return orphan;
  const bigPile = biggestPile(piles, p => p.amount >= threshold && pileReachable(creep, p));
  if (bigPile) return bigPile;
  if (stores && stores.length > 0) {
    for (const st of stores) {
      if (st.store[RESOURCE_ENERGY] >= threshold) return st;
    }
  }
  return biggestPile(piles, p => p.amount > 0 && pileReachable(creep, p));
}

export function moveToSupply(creep: Creep, node: WorldNode, minAmount: number, cap: number): void {
  if (creep.room.name !== node.room) {
    moveToward(creep, node, 2, roadMoveOpts(creep, 10, 0));
    return;
  }
  const target = pickupTargetAt(creep, node, minAmount, cap);
  if (target) {
    if (!near(creep, target)) creep.moveTo(target, roadMoveOpts(creep, 5, 0));
  } else {
    moveToward(creep, node, 2, roadMoveOpts(creep, 10, 0));
  }
}

export function adjacentEnergySource(
  creep: Creep,
  node: WorldNode,
  minAmount: number,
  free: number
): {
  target: StructureLink | StructureContainer | StructureStorage | StructureTerminal | Resource<RESOURCE_ENERGY>;
  draw: number;
} | null {
  if (free <= 0 || creep.room.name !== node.room) return null;
  if (
    node.kind !== "source" &&
    !node.post &&
    node.link &&
    node.link.store[RESOURCE_ENERGY] > 0 &&
    near(creep, node.link)
  ) {
    return { target: node.link, draw: Math.min(free, node.link.store[RESOURCE_ENERGY]) };
  }
  const adjMin = Math.min(free, creep.store[RESOURCE_ENERGY] > 0 ? 15 : 20);
  const adjPile = biggestPile(node.piles, p => p.amount >= adjMin && near(creep, p));
  if (adjPile) return { target: adjPile, draw: Math.min(free, adjPile.amount) };
  const threshold = Math.min(minAmount, free);
  const adjStore = node.stores?.find(s => s.store[RESOURCE_ENERGY] >= threshold && near(creep, s));
  if (adjStore) return { target: adjStore, draw: Math.min(free, adjStore.store[RESOURCE_ENERGY]) };
  return null;
}

export function refillNeed(node: WorldNode): number {
  return node.refills?.reduce((s, r) => s + r.store.getFreeCapacity(RESOURCE_ENERGY), 0) ?? 0;
}

export const heldForBodies = (node: WorldNode): number => refillNeed(node) + (node.reserve ?? 0);

export function stepOffExit(creep: Creep, target: { x: number; y: number; room: string }, opts: MoveToOpts): void {
  if (exitEdgeOf(creep.pos)) moveToward(creep, target, 0, { ...opts, maxRooms: 1 });
}

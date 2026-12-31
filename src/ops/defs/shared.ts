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
import { cachedMoveTo, exitEdgeOf, moveToward } from "./move";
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

let obstacleTypes: Set<string> | undefined;

function obstacleTypeSet(): Set<string> {
  if (!obstacleTypes) obstacleTypes = new Set<string>(OBSTACLE_OBJECT_TYPES as string[]);
  return obstacleTypes;
}

export function range(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  const adx = dx < 0 ? -dx : dx;
  const ady = dy < 0 ? -dy : dy;
  return adx > ady ? adx : ady;
}

export function nodeRange(creep: Creep, target: { x: number; y: number; room: string }): number {
  if (creep.room.name !== target.room) return Infinity;
  const cp = creep.pos;
  const dx = cp.x - target.x;
  const dy = cp.y - target.y;
  const adx = dx < 0 ? -dx : dx;
  const ady = dy < 0 ? -dy : dy;
  return adx > ady ? adx : ady;
}

export function near(creep: Creep, target: { pos: { x: number; y: number; roomName?: string } }, dist = 1): boolean {
  const tp = target.pos;
  if (tp.roomName && creep.room.name !== tp.roomName) return false;
  const cp = creep.pos;
  const dx = cp.x - tp.x;
  if ((dx < 0 ? -dx : dx) > dist) return false;
  const dy = cp.y - tp.y;
  return (dy < 0 ? -dy : dy) <= dist;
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
  return obstacleTypeSet().has(t);
}

export function nearest<T extends { pos: { x: number; y: number } }>(
  creep: Creep,
  items: T[]
): { item: T; dist: number } | undefined {
  let best: T | undefined;
  let bestD = Infinity;
  const cx = creep.pos.x;
  const cy = creep.pos.y;
  for (const item of items) {
    const p = item.pos;
    const dx = cx - p.x;
    const dy = cy - p.y;
    const adx = dx < 0 ? -dx : dx;
    const ady = dy < 0 ? -dy : dy;
    const d = adx > ady ? adx : ady;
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
  if (!c.my || c.fatigue > 0 || c.getActiveBodyparts(MOVE) === 0) return true;
  if (!c.memory.arrived) return false;
  const job = c.memory.job;
  return Boolean(job && (job.startsWith("mine:") || job.startsWith("mineMineral:") || job.startsWith("upgrade:")));
}

export const storageOf = (node: WorldNode): StructureStorage | undefined =>
  node.stores?.find((s): s is StructureStorage => s.structureType === STRUCTURE_STORAGE);

export function bodyAmort(body: BodyShape, arrivalTtl: number): { energyEt: number; spawnPartsEt: number } {
  return {
    energyEt: bodyCost(body) / arrivalTtl,
    spawnPartsEt: partCount(body) / arrivalTtl
  };
}

const REUSE_OPTS_CACHE = new Map<number, MoveToOpts>();
const ROAD_HEAVY_CACHE = new Map<number, MoveToOpts>();
const ROAD_FAST_CACHE = new Map<number, MoveToOpts>();

function cachedReuseOpts(reusePath: number): MoveToOpts {
  let o = REUSE_OPTS_CACHE.get(reusePath);
  if (!o) {
    o = { reusePath };
    REUSE_OPTS_CACHE.set(reusePath, o);
  }
  return o;
}

export function roadMoveOpts(creep: Creep, reusePath: number, expectedEnergy?: number): MoveToOpts {
  const energy = expectedEnergy ?? creep.store[RESOURCE_ENERGY] ?? 0;
  const used = Math.ceil(energy / 50);
  const work = creep.getActiveBodyparts(WORK);
  const move = creep.getActiveBodyparts(MOVE);
  if (work + used > move) {
    let o = ROAD_HEAVY_CACHE.get(reusePath);
    if (!o) {
      o = { reusePath, plainCost: 5, swampCost: 25 };
      ROAD_HEAVY_CACHE.set(reusePath, o);
    }
    return o;
  }
  if (used === 0 && move > 0 && work * 5 <= move) {
    let o = ROAD_FAST_CACHE.get(reusePath);
    if (!o) {
      o = { reusePath, ignoreRoads: true, plainCost: 2, swampCost: 2 };
      ROAD_FAST_CACHE.set(reusePath, o);
    }
    return o;
  }
  return cachedReuseOpts(reusePath);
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
  for (const c of room.lookForAt(LOOK_CREEPS, pos.x, pos.y)) {
    if (c.my && c.memory.job?.startsWith("mine:")) return true;
  }
  return false;
}

function getMinedFlag(
  piles: Resource<RESOURCE_ENERGY>[],
  room: Room | undefined,
  idx: number,
  mined: number[]
): boolean {
  let flag = mined[idx];
  if (flag === undefined || flag === 0) {
    flag = hasMinerAt(room, piles[idx].pos) ? 1 : -1;
    mined[idx] = flag;
  }
  return flag === 1;
}

function pickAnchorIdx(piles: Resource<RESOURCE_ENERGY>[], room: Room | undefined, mined: number[]): number {
  let bestIdx = -1;
  let bestAmt = -1;
  for (let i = 0; i < piles.length; i++) {
    const amt = piles[i].amount;
    if (amt > 0) {
      if (getMinedFlag(piles, room, i, mined)) return -1;
      if (amt > bestAmt) {
        bestAmt = amt;
        bestIdx = i;
      }
    }
  }
  return bestIdx;
}

function moveToObject(creep: Creep, target: { pos: RoomPosition }, opts: MoveToOpts): void {
  // eslint-disable-next-line no-underscore-dangle
  if (creep.memory?._move) {
    cachedMoveTo(creep, target.pos, opts);
    return;
  }
  creep.moveTo(target, opts);
}

export function moveToPos(
  creep: Creep,
  target: { pos: RoomPosition },
  stopRange: number,
  opts: MoveToOpts | number = 5
): void {
  const moveOpts = typeof opts === "number" ? (opts === 5 ? DEFAULT_REUSE_5 : cachedReuseOpts(opts)) : opts;
  const tp = target.pos;
  if (creep.room.name !== tp.roomName) {
    moveToward(creep, { x: tp.x, y: tp.y, room: tp.roomName }, stopRange, moveOpts);
    return;
  }
  moveToObject(creep, target, moveOpts);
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
  const want = Math.min(creep.store.getFreeCapacity(RESOURCE_ENERGY), target.store[RESOURCE_ENERGY], maxDraw);
  if (want <= 0) return 0;
  const rc = Number.isFinite(maxDraw)
    ? creep.withdraw(target, RESOURCE_ENERGY, want)
    : creep.withdraw(target, RESOURCE_ENERGY);
  return rc === OK ? want : 0;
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

function hasObstacleStructure(room: Room, x: number, y: number): boolean {
  const obstacles = obstacleTypeSet();
  for (const s of room.lookForAt(LOOK_STRUCTURES, x, y)) {
    if (obstacles.has(s.structureType)) return true;
  }
  return false;
}

function hasObstacleSite(room: Room, x: number, y: number): boolean {
  const obstacles = obstacleTypeSet();
  for (const cs of room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y)) {
    if (obstacles.has(cs.structureType)) return true;
  }
  return false;
}

function hasOtherCreep(room: Room, x: number, y: number, selfId: Id<Creep>): boolean {
  for (const c of room.lookForAt(LOOK_CREEPS, x, y)) {
    if (c.id !== selfId) return true;
  }
  return false;
}

export function storeRingFull(room: Room, st: Structure): boolean {
  const terrain = Game.map.getRoomTerrain(room.name);
  const sx = st.pos.x;
  const sy = st.pos.y;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = sx + dx;
      const y = sy + dy;
      if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (hasObstacleStructure(room, x, y)) continue;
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
  const pp = p.pos;
  const room = creep.room;
  if (room.name !== pp.roomName) return true;
  const cp = creep.pos;
  const dx0 = cp.x - pp.x;
  const dy0 = cp.y - pp.y;
  if ((dx0 < 0 ? -dx0 : dx0) <= 1 && (dy0 < 0 ? -dy0 : dy0) <= 1) return true;
  const terrain = Game.map.getRoomTerrain(room.name);
  const px = pp.x;
  const py = pp.y;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = px + dx;
      const y = py + dy;
      if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (hasObstacleStructure(room, x, y)) continue;
      if (hasObstacleSite(room, x, y)) continue;
      if (hasOtherCreep(room, x, y, creep.id)) continue;
      return true;
    }
  }
  return false;
}

function isReachableCached(creep: Creep, piles: Resource<RESOURCE_ENERGY>[], idx: number, reach: number[]): boolean {
  let flag = reach[idx];
  if (flag === undefined || flag === 0) {
    flag = pileReachable(creep, piles[idx]) ? 1 : -1;
    reach[idx] = flag;
  }
  return flag === 1;
}

function biggestReachablePile(
  creep: Creep,
  piles: Resource<RESOURCE_ENERGY>[] | undefined,
  minAmount: number,
  strictPositive: boolean,
  capped: boolean,
  maxDraw: number,
  reach: number[]
): Resource<RESOURCE_ENERGY> | null {
  if (!piles || piles.length === 0) return null;
  const n = piles.length;
  for (;;) {
    let bestIdx = -1;
    let bestAmt = -1;
    for (let i = 0; i < n; i++) {
      if (reach[i] === -1) continue;
      const p = piles[i];
      const amt = p.amount;
      if (strictPositive ? amt <= 0 : amt < minAmount) continue;
      if (capped && amt > maxDraw) continue;
      if (amt > bestAmt) {
        bestAmt = amt;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) return null;
    if (isReachableCached(creep, piles, bestIdx, reach)) return piles[bestIdx];
  }
}

function biggestReachableOrphan(
  creep: Creep,
  node: WorldNode,
  minAmount: number,
  capped: boolean,
  maxDraw: number,
  mined: number[],
  reach: number[]
): Resource<RESOURCE_ENERGY> | null {
  const piles = node.piles;
  if (node.kind !== "source" || !piles || piles.length < 2) return null;
  const room = node.source?.room ?? piles[0]?.room;
  const anchorIdx = pickAnchorIdx(piles, room, mined);
  const n = piles.length;
  for (;;) {
    let bestIdx = -1;
    let bestAmt = -1;
    for (let i = 0; i < n; i++) {
      if (i === anchorIdx || reach[i] === -1) continue;
      const amt = piles[i].amount;
      if (amt < minAmount) continue;
      if (capped && amt > maxDraw) continue;
      if (getMinedFlag(piles, room, i, mined)) continue;
      if (amt > bestAmt) {
        bestAmt = amt;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) return null;
    if (isReachableCached(creep, piles, bestIdx, reach)) return piles[bestIdx];
  }
}

function biggestAdjacentOrphan(
  creep: Creep,
  node: WorldNode,
  minAmount: number,
  capped: boolean,
  maxDraw: number,
  mined: number[]
): Resource<RESOURCE_ENERGY> | null {
  const piles = node.piles;
  if (node.kind !== "source" || !piles || piles.length < 2) return null;
  const room = node.source?.room ?? piles[0]?.room;
  const anchorIdx = pickAnchorIdx(piles, room, mined);
  let best: Resource<RESOURCE_ENERGY> | null = null;
  let bestAmt = -1;
  for (let i = 0; i < piles.length; i++) {
    if (i === anchorIdx) continue;
    const p = piles[i];
    const amt = p.amount;
    if (amt < minAmount) continue;
    if (capped && amt > maxDraw) continue;
    if (!near(creep, p)) continue;
    if (getMinedFlag(piles, room, i, mined)) continue;
    if (amt > bestAmt) {
      bestAmt = amt;
      best = p;
    }
  }
  return best;
}

function hasStoreWithEnergy(stores: WorldNode["stores"], threshold: number): boolean {
  if (!stores) return false;
  for (const s of stores) {
    if (s.store[RESOURCE_ENERGY] >= threshold) return true;
  }
  return false;
}

function preferStoreAtCtrl(creep: Creep, node: WorldNode, threshold: number, besideLink: boolean): boolean {
  if (node.kind !== "controller" || besideLink || !node.link || near(creep, node.link)) return false;
  const stores = node.stores;
  if (!stores) return false;
  const link = node.link;
  for (const s of stores) {
    if (
      s.store[RESOURCE_ENERGY] >= threshold &&
      (near(creep, s) || !linkUnderstaffed(link, creep, node.linkInflowEt))
    ) {
      return true;
    }
  }
  return false;
}

function shouldUseLink(creep: Creep, node: WorldNode, threshold: number, linkEnergy: number): boolean {
  if (
    node.kind === "spawn" &&
    !(node.linkInflowEt && node.linkInflowEt > 0) &&
    hasStoreWithEnergy(node.stores, threshold)
  ) {
    return false;
  }
  const link = node.link!;
  const piles = node.piles;
  let hasAdjPile = false;
  if (node.kind === "controller" && piles) {
    for (const p of piles) {
      if (p.amount >= threshold && near(creep, p)) {
        hasAdjPile = true;
        break;
      }
    }
  }
  const besideLink =
    linkEnergy >= Math.max(1, threshold) &&
    ((Boolean(node.linkFed) && near(creep, link)) ||
      (node.kind === "controller" && creep.getActiveBodyparts(WORK) > 0 && near(creep, link) && !hasAdjPile) ||
      (Boolean(node.linkWired) &&
        link.store.getFreeCapacity(RESOURCE_ENERGY) < RELAY_SHOT_MIN &&
        (near(creep, link) || linkUnderstaffed(link, creep, node.linkInflowEt))));
  if (node.kind === "controller" && !besideLink && piles) {
    for (const p of piles) {
      if (p.amount >= threshold && pileReachable(creep, p)) return false;
    }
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
    const linkEnergy = node.link.store[RESOURCE_ENERGY];
    if (linkEnergy > 0 && shouldUseLink(creep, node, threshold, linkEnergy)) {
      return { found: true, took: moveOrWithdraw(creep, node.link, moveOpts, maxDraw) };
    }
  }
  const piles = node.piles;
  const stores = node.stores;
  const mined: number[] = piles && piles.length >= 2 && node.kind === "source" ? new Array<number>(piles.length) : [];
  if (creep.room.name === node.room) {
    const adjMin = Math.min(free, creep.store[RESOURCE_ENERGY] > 0 ? 15 : 20);
    const adjOrphan = biggestAdjacentOrphan(creep, node, adjMin, capped, maxDraw, mined);
    if (adjOrphan) {
      return { found: true, took: creep.pickup(adjOrphan) === OK ? Math.min(free, adjOrphan.amount) : 0 };
    }
    if (piles && piles.length > 0) {
      let adjPile: Resource<RESOURCE_ENERGY> | null = null;
      let adjAmt = -1;
      for (const p of piles) {
        const amt = p.amount;
        if (amt >= adjMin && (!capped || amt <= maxDraw) && amt > adjAmt && near(creep, p)) {
          adjAmt = amt;
          adjPile = p;
        }
      }
      if (adjPile) {
        return { found: true, took: creep.pickup(adjPile) === OK ? Math.min(free, adjPile.amount) : 0 };
      }
    }
    if (stores && stores.length > 0) {
      for (const st of stores) {
        const avail = st.store[RESOURCE_ENERGY];
        if (avail >= threshold && near(creep, st)) {
          const want = Math.min(free, avail, maxDraw);
          const rc = capped ? creep.withdraw(st, RESOURCE_ENERGY, want) : creep.withdraw(st, RESOURCE_ENERGY);
          return { found: true, took: rc === OK ? want : 0 };
        }
      }
    }
  }
  const reach: number[] = piles && piles.length > 0 ? new Array<number>(piles.length) : [];
  const orphan = biggestReachableOrphan(
    creep,
    node,
    Math.min(free, Math.max(threshold, ORPHAN_PILE_MIN)),
    capped,
    maxDraw,
    mined,
    reach
  );
  if (orphan) {
    return { found: true, took: moveOrPickup(creep, orphan, moveOpts) };
  }
  const bigPile = biggestReachablePile(creep, piles, threshold, false, capped, maxDraw, reach);
  if (bigPile) {
    return { found: true, took: moveOrPickup(creep, bigPile, moveOpts) };
  }
  if (stores && stores.length > 0) {
    for (const st of stores) {
      if (st.store[RESOURCE_ENERGY] >= threshold) {
        return { found: true, took: moveOrWithdraw(creep, st, moveOpts, maxDraw) };
      }
    }
  }
  const best = biggestReachablePile(creep, piles, 0, true, capped, maxDraw, reach);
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
  const mined: number[] = piles && piles.length >= 2 && node.kind === "source" ? new Array<number>(piles.length) : [];
  const reach: number[] = piles && piles.length > 0 ? new Array<number>(piles.length) : [];
  const orphan = biggestReachableOrphan(
    creep,
    node,
    Math.min(expectedFree, Math.max(threshold, ORPHAN_PILE_MIN)),
    false,
    Infinity,
    mined,
    reach
  );
  if (orphan) return orphan;
  const bigPile = biggestReachablePile(creep, piles, threshold, false, false, Infinity, reach);
  if (bigPile) return bigPile;
  if (stores && stores.length > 0) {
    for (const st of stores) {
      if (st.store[RESOURCE_ENERGY] >= threshold) return st;
    }
  }
  return biggestReachablePile(creep, piles, 0, true, false, Infinity, reach);
}

export function moveToSupply(creep: Creep, node: WorldNode, minAmount: number, cap: number): void {
  if (creep.room.name !== node.room) {
    moveToward(creep, node, 2, roadMoveOpts(creep, 10, 0));
    return;
  }
  const target = pickupTargetAt(creep, node, minAmount, cap);
  if (target) {
    if (!near(creep, target)) moveToObject(creep, target, roadMoveOpts(creep, 5, 0));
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
  if (node.kind !== "source" && !node.post && node.link) {
    const linkEnergy = node.link.store[RESOURCE_ENERGY];
    if (linkEnergy > 0 && near(creep, node.link)) {
      return { target: node.link, draw: Math.min(free, linkEnergy) };
    }
  }
  const piles = node.piles;
  if (piles && piles.length > 0) {
    const adjMin = Math.min(free, creep.store[RESOURCE_ENERGY] > 0 ? 15 : 20);
    let adjPile: Resource<RESOURCE_ENERGY> | null = null;
    let adjAmt = -1;
    for (const p of piles) {
      const amt = p.amount;
      if (amt >= adjMin && amt > adjAmt && near(creep, p)) {
        adjAmt = amt;
        adjPile = p;
      }
    }
    if (adjPile) return { target: adjPile, draw: Math.min(free, adjPile.amount) };
  }
  const stores = node.stores;
  if (stores && stores.length > 0) {
    const threshold = Math.min(minAmount, free);
    for (const s of stores) {
      const avail = s.store[RESOURCE_ENERGY];
      if (avail >= threshold && near(creep, s)) {
        return { target: s, draw: Math.min(free, avail) };
      }
    }
  }
  return null;
}

export function refillNeed(node: WorldNode): number {
  const refills = node.refills;
  if (!refills || refills.length === 0) return 0;
  let total = 0;
  for (const r of refills) {
    total += r.store.getFreeCapacity(RESOURCE_ENERGY);
  }
  return total;
}

export const heldForBodies = (node: WorldNode): number => refillNeed(node) + (node.reserve ?? 0);

export function stepOffExit(creep: Creep, target: { x: number; y: number; room: string }, opts: MoveToOpts): void {
  if (exitEdgeOf(creep.pos)) moveToward(creep, target, 0, { ...opts, maxRooms: 1 });
}

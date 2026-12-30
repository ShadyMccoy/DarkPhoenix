/**
 * src/ops/ops.ts — the Operations (docs/OPS_VISION.md).
 *
 * Every op implements the same 3-part face:
 *   1. score(inputs)           — pure hypothetical projection (chains together!)
 *   2. run(inputs)             — literally receives node & creep handles directly
 *   3. reconcile(pred, actual) — per-op variance (output, TTL, CPU)
 *
 * Zero Game.* lookups inside the creep runners: everything enters via the
 * node arguments handed in by the loop.
 */
import {
  ATTACK_HIT,
  BUILD_POWER,
  CREEP_LIFE,
  DISMANTLE_ENERGY,
  DISMANTLE_HITS,
  EXTRACTOR_PERIOD,
  FIGHT_PART_COST,
  FighterShape,
  HARVEST_MINERAL_POWER,
  HARVEST_POWER,
  KEEPER_HITS,
  ROAD_UPKEEP_ET_PER_TILE,
  ROAD_WEAR_ET_PER_PART,
  SOURCE_RATE,
  SOURCE_REGEN_TICKS,
  SPAWN_TICKS_PER_PART,
  UPGRADE_POWER,
  bodyCost,
  bodyList,
  buildRate,
  fitToHunt,
  haulRate,
  keeperDuel,
  nextLair,
  partCount,
  walkPace,
  workmanCycleRate
} from "../primitives";
import "./ambient";
import { BodyShape } from "../sizing";
export { planUpgraders, scoreUpgrade } from "./upgradeScore";
import { Sac } from "./sacs";
import { Amount, Report, amount } from "./flow";
import type { Inputs, OpOf } from "./contract";
import { BoostRequest, FIRE, Goods, LabGoal, LabWorld, planLabs } from "./labs";
import { Den, OpScore, OpsBodyShape, Refill, WorldNode } from "./types";
import { Worn, mendWithTower, towerReach } from "./upkeep";
import { MIN_LOT } from "./worth";
import { doorsOf, isClosed, isGuarded, limitKey, roomXY } from "./paths";
import { doorToward, hopsBetween } from "./rooms";
import { gateTo } from "./shards";
import { KEEPER_REACH, perilIn } from "./perils";

export const INTENT_CPU = 0.2;
const CLAIM_LIFE = 600;
const RELAY_SHOT_MIN = 600;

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

export function opsBodyList(body: OpsBodyShape): BodyPartConstant[] {
  // A healer keeps one MOVE behind its ATTACK, so that a wounded one can still walk.
  const kept = body.heal ? 1 : 0;
  const out = bodyList({ ...body, move: body.move - kept }) as BodyPartConstant[];
  const claims = body.claim ?? 0;
  for (let i = 0; i < claims; i++) out.push(CLAIM);
  for (let i = 0; i < (body.ranged ?? 0); i++) out.push(RANGED_ATTACK);
  for (let i = 0; i < (body.attack ?? 0); i++) out.push(ATTACK);
  for (let i = 0; i < kept; i++) out.push(MOVE);
  for (let i = 0; i < (body.heal ?? 0); i++) out.push(HEAL);
  return out;
}

function range(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

function near(creep: Creep, target: { pos: { x: number; y: number; roomName?: string } }, dist = 1): boolean {
  return (
    (!target.pos.roomName || creep.room.name === target.pos.roomName) &&
    range(creep.pos.x, creep.pos.y, target.pos.x, target.pos.y) <= dist
  );
}

/** Cross-room-safe Chebyshev range: Infinity if creep and target are in different rooms! */
function nodeRange(creep: Creep, target: { x: number; y: number; room: string }): number {
  if (creep.room.name !== target.room) return Infinity;
  return range(creep.pos.x, creep.pos.y, target.x, target.y);
}

function isObstacle(t: string): boolean {
  return (OBSTACLE_OBJECT_TYPES as string[]).includes(t);
}

function nearest<T extends { pos: { x: number; y: number } }>(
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

function biggestPile(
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

const ORPHAN_PILE_MIN = 100;

function hasMinerAt(room: Room | undefined, pos: RoomPosition): boolean {
  if (!room) return false;
  return room.lookForAt(LOOK_CREEPS, pos.x, pos.y).some(c => c.my && c.memory.job?.startsWith("mine:"));
}

const isMineJob = (job: string | undefined): boolean =>
  Boolean(job?.startsWith("mine:") || job?.startsWith("mineMineral:"));

/** Close enough that whoever sits at the source should make way. */
const hasMinerNear = (source: Source): boolean =>
  source.room.find(FIND_MY_CREEPS).some(c => isMineJob(c.memory.job) && near(c, source, 3));

/** At a source with split ground piles, prefer clearing an unmanned secondary pile before biggestPile ignores it. */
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

function moveToPos(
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

function moveOrPickup(creep: Creep, pile: Resource<RESOURCE_ENERGY>, opts: MoveToOpts | number = 5): number {
  if (creep.room.name !== pile.pos.roomName || !near(creep, pile)) {
    moveToPos(creep, pile, 1, opts);
    return 0;
  }
  return creep.pickup(pile) === OK ? Math.min(creep.store.getFreeCapacity(RESOURCE_ENERGY), pile.amount) : 0;
}

function moveOrWithdraw(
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

function moveOrTransfer(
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

function markArrived(creep: Creep): number | undefined {
  if (creep.memory.arrived) return undefined;
  creep.memory.arrived = true;
  return creep.ticksToLive ?? 0;
}

function syncDelivery(creep: Creep): void {
  if (creep.memory.d && creep.store[RESOURCE_ENERGY] === 0) creep.memory.d = false;
  if (!creep.memory.d && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) creep.memory.d = true;
}

function invalidScore(note: string): OpScore {
  return {
    ok: false,
    outputEt: 0,
    cpEt: 0,
    consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: 0 },
    value: 0,
    note
  };
}

function bodyAmort(body: BodyShape, arrivalTtl: number): { energyEt: number; spawnPartsEt: number } {
  return {
    energyEt: bodyCost(body) / arrivalTtl,
    spawnPartsEt: partCount(body) / arrivalTtl
  };
}

function nowCpu(): number {
  return Game.cpu.getUsed();
}

let harvestTick = -1;
const harvested = new Map<string, number>();

/** Claim this tick's share of a source, so two harvesters never report the same energy. */
function claimHarvest(src: Source, want: number): number {
  if (harvestTick !== Game.time) {
    harvestTick = Game.time;
    harvested.clear();
  }
  const taken = harvested.get(src.id) ?? 0;
  const got = Math.max(0, Math.min(want, src.energy - taken));
  harvested.set(src.id, taken + got);
  return got;
}

const routeCache = new Map<string, ExitConstant[]>();
let routedPast = "";
let raidTick = -1;
let raidStamp = "";
let activeRaids = new Set<string>();

function raidsNow(): Set<string> {
  if (raidTick === Game.time) return activeRaids;
  raidTick = Game.time;
  const rooms = typeof Memory !== "undefined" ? Memory.opsRooms : undefined;
  const next = new Set<string>();
  if (rooms) {
    for (const [name, info] of Object.entries(rooms)) {
      if ((info?.raid?.until ?? 0) > Game.time) next.add(name);
    }
  }
  activeRaids = next;
  raidStamp = next.size > 0 ? [...next].sort().join(",") : "";
  return activeRaids;
}

function raidersIn(room: string): Creep[] {
  const live = Game.rooms[room];
  if (!live) return [];
  return live.find(FIND_HOSTILE_CREEPS).filter(c => {
    const owner = c.owner.username;
    if (owner === "Source Keeper") return false;
    if (owner !== "Invader" && Memory.opsFoes?.[owner] === undefined) return false;
    return [ATTACK, RANGED_ATTACK, HEAL].some(p => c.getActiveBodyparts(p) > 0);
  });
}

const liveRaidIn = (room: string): boolean => raidersIn(room).length > 0;

function roomRaided(room: string): boolean {
  return raidsNow().has(room) || liveRaidIn(room);
}

function routeCacheKey(): string {
  raidsNow();
  return `${limitKey()}#${raidStamp}`;
}

function stepOffBorder(creep: Creep, opts: MoveToOpts): void {
  const { x, y, roomName: room } = creep.pos;
  if (Math.min(x, y, 49 - x, 49 - y) >= 4) return;
  const spawn = creep.room.find(FIND_MY_SPAWNS)[0];
  const anchor = spawn ? { x: spawn.pos.x, y: spawn.pos.y } : { x: 25, y: 25 };
  creep.moveTo(new RoomPosition(anchor.x, anchor.y, room), { ...opts, range: spawn ? 3 : 20, maxRooms: 1 });
}

function roomManhattan(a: string, b: string): number {
  const pa = roomXY(a);
  const pb = roomXY(b);
  return Math.abs(pa.rx - pb.rx) + Math.abs(pa.ry - pb.ry);
}

function nextExitsToward(fromRoom: string, toRoom: string, allowRaids = false): ExitConstant[] {
  const stamp = routeCacheKey();
  if (routedPast !== stamp) {
    routedPast = stamp;
    routeCache.clear();
  }
  const raids = allowRaids ? undefined : raidsNow();
  const key = `${allowRaids ? "g:" : ""}${fromRoom}->${toRoom}`;
  const cached = routeCache.get(key);
  if (cached !== undefined) return cached;
  const barred = (name: string): boolean =>
    (isClosed(name) || isGuarded(name) || Boolean(raids?.has(name))) && name !== toRoom;
  const routeCallback = (name: string): number => (barred(name) ? Infinity : 1);
  const route = Game.map.findRoute(fromRoom, toRoom, { routeCallback });
  if (!Array.isArray(route) || route.length === 0) {
    routeCache.set(key, []);
    return [];
  }
  const minHops = route.length;
  if (minHops === 1) {
    const single = [route[0].exit];
    routeCache.set(key, single);
    return single;
  }
  const exits = typeof Game.map.describeExits === "function" ? Game.map.describeExits(fromRoom) : null;
  if (!exits) {
    const single = [route[0].exit];
    routeCache.set(key, single);
    return single;
  }
  const out: ExitConstant[] = [];
  for (const [dirKey, nextRoom] of Object.entries(exits)) {
    const dir = Number(dirKey) as ExitConstant;
    if (!nextRoom) continue;
    if (dir === route[0].exit) {
      out.push(dir);
      continue;
    }
    if (barred(nextRoom)) continue;
    if (roomManhattan(nextRoom, toRoom) > minHops - 1) continue;
    if (minHops === 2) {
      const nextExits = Game.map.describeExits(nextRoom);
      if (nextExits && Object.values(nextExits).includes(toRoom)) out.push(dir);
      continue;
    }
    const sub = Game.map.findRoute(nextRoom, toRoom, { routeCallback });
    if (Array.isArray(sub) && sub.length === minHops - 1) out.push(dir);
  }
  if (out.length === 0) out.push(route[0].exit);
  routeCache.set(key, out);
  return out;
}

function roadMoveOpts(creep: Creep, reusePath: number, expectedEnergy?: number): MoveToOpts {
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

function bestExitCandidate(
  creep: Creep,
  exitDir: ExitConstant,
  target: { x: number; y: number; room: string }
): { pos: RoomPosition; total: number; there: number } | null {
  const exits = creep.room.find(exitDir);
  if (exits.length === 0) return null;
  const from = roomXY(creep.room.name);
  const to = roomXY(target.room);
  const destX = (to.rx - from.rx) * 50 + target.x;
  const destY = (to.ry - from.ry) * 50 + target.y;
  let best = exits[0];
  let bestTotal = Infinity;
  let bestThere = Infinity;
  for (const e of exits) {
    const ex = e.x === 0 && exitDir === FIND_EXIT_LEFT ? -1 : e.x === 49 && exitDir === FIND_EXIT_RIGHT ? 50 : e.x;
    const ey = e.y === 0 && exitDir === FIND_EXIT_TOP ? -1 : e.y === 49 && exitDir === FIND_EXIT_BOTTOM ? 50 : e.y;
    const dHere = range(creep.pos.x, creep.pos.y, e.x, e.y);
    const dThere = range(ex, ey, destX, destY);
    const total = dHere + dThere;
    if (total < bestTotal || (total === bestTotal && dThere < bestThere)) {
      best = e;
      bestTotal = total;
      bestThere = dThere;
    }
  }
  return { pos: best, total: bestTotal, there: bestThere };
}

function exitEdgeOf(pos: { x: number; y: number }): { exit: ExitConstant; dir: DirectionConstant } | null {
  if (pos.y === 0) return { exit: FIND_EXIT_TOP, dir: TOP };
  if (pos.y === 49) return { exit: FIND_EXIT_BOTTOM, dir: BOTTOM };
  if (pos.x === 0) return { exit: FIND_EXIT_LEFT, dir: LEFT };
  if (pos.x === 49) return { exit: FIND_EXIT_RIGHT, dir: RIGHT };
  return null;
}

function stepOffExit(creep: Creep, target: { x: number; y: number; room: string }, opts: MoveToOpts): void {
  if (exitEdgeOf(creep.pos)) moveToward(creep, target, 0, { ...opts, maxRooms: 1 });
}

/** Tiles looked at for a way past keeper rooms. The game's own 2000 ends short of the way round, in the nearest dead end. */
const WAY_ROUND_OPS = 20000;

/** Move helper using only the creep + target node position (cross-room safe!). */
function moveToward(
  creep: Creep,
  target: { x: number; y: number; room: string },
  stopRange: number,
  opts: MoveToOpts = { reusePath: 10 }
): boolean {
  if (nodeRange(creep, target) <= stopRange) return true;
  const { x, y, roomName: room } = creep.pos;
  const job = creep.memory.job ?? "";
  const allowRaids = job.startsWith("guard:") || job.startsWith("scout:");
  if (!allowRaids && room !== target.room && target.room !== creep.memory.opRoom && roomRaided(target.room)) {
    stepOffBorder(creep, opts);
    return false;
  }
  if (doorToward({ room, x, y }, target.room)) {
    creep.moveTo(new RoomPosition(target.x, target.y, target.room), opts);
    return false;
  }
  const besideKeepers = Boolean(perilIn(creep.room.name) ?? perilIn(target.room));
  if (besideKeepers && roomManhattan(creep.room.name, target.room) === 1) {
    // Keeper rooms are mazes: the exit nearest in a straight line may be a long way round.
    if (creep.moveTo(new RoomPosition(target.x, target.y, target.room), { ...opts, maxRooms: 2 }) !== ERR_NO_PATH)
      return false;
  }
  if (creep.room.name !== target.room) {
    // Among keepers the way is chosen tile by tile, not exit by exit.
    const guardedHere = isGuarded(creep.room.name);
    const exitDirs = guardedHere ? [] : nextExitsToward(creep.room.name, target.room, allowRaids);
    if (exitDirs.length === 0) {
      if (
        !allowRaids &&
        !guardedHere &&
        raidsNow().size > 0 &&
        nextExitsToward(creep.room.name, target.room, true).length > 0
      ) {
        stepOffBorder(creep, opts);
        return false;
      }
      creep.moveTo(new RoomPosition(target.x, target.y, target.room), {
        ...opts,
        range: stopRange,
        reusePath: 50,
        maxOps: WAY_ROUND_OPS
      });
      return false;
    }
    const candidates: { pos: RoomPosition; total: number; there: number }[] = [];
    for (const dir of exitDirs) {
      const c = bestExitCandidate(creep, dir, target);
      if (c) candidates.push(c);
    }
    candidates.sort((a, b) => a.total - b.total || a.there - b.there);
    const edge = exitEdgeOf(creep.pos);
    const localOpts = opts.maxRooms !== undefined ? opts : { ...opts, maxRooms: 1 };
    for (const c of candidates) {
      if (edge && exitEdgeOf(c.pos)?.exit === edge.exit) {
        creep.move(edge.dir);
        return false;
      }
      if (creep.moveTo(c.pos, localOpts) !== ERR_NO_PATH) return false;
    }
    if (!allowRaids && raidsNow().size > 0 && nextExitsToward(creep.room.name, target.room, true).length > 0) {
      stepOffBorder(creep, opts);
      return false;
    }
  }
  const pos = new RoomPosition(target.x, target.y, target.room);
  creep.moveTo(pos, opts);
  return false;
}

/** True when friendly creeps sharing this job beside `link` lack enough WORK to keep a relay draining. */
function linkUnderstaffed(link: StructureLink, self: Creep, inflowEt?: number): boolean {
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

/** Pick the best energy source at a node (stores first, else dropped piles).
 * Batching piles until `minAmount` (or creep freeCapacity) avoids the Screeps
 * `ceil(amount/1000)` decay trap: picking up 4e/tick loses 25% instantly AND
 * wastes 15x more intent CPU than grabbing 50e+ chunks. */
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

function takeEnergyAt(
  creep: Creep,
  node: WorldNode,
  minAmount = 1,
  opts?: MoveToOpts,
  maxDraw = Infinity
): { found: boolean; took: number } {
  if (maxDraw <= 0) return { found: false, took: 0 };
  const capped = Number.isFinite(maxDraw);
  const fits = (p: Resource<RESOURCE_ENERGY>): boolean => !capped || p.amount <= maxDraw;
  const reachable = (p: Resource<RESOURCE_ENERGY>): boolean => fits(p) && pileReachable(creep, p);
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const threshold = Math.min(minAmount, free);
  const besideLink =
    node.link !== undefined &&
    !node.post &&
    node.link.store[RESOURCE_ENERGY] >= Math.max(1, threshold) &&
    ((Boolean(node.linkFed) && near(creep, node.link)) ||
      (node.kind === "controller" &&
        creep.getActiveBodyparts(WORK) > 0 &&
        near(creep, node.link) &&
        !node.piles?.some(p => p.amount >= threshold && near(creep, p))) ||
      (Boolean(node.linkWired) &&
        node.link.store.getFreeCapacity(RESOURCE_ENERGY) < RELAY_SHOT_MIN &&
        (near(creep, node.link) || linkUnderstaffed(node.link, creep, node.linkInflowEt))));
  const pileRotsAtController =
    node.kind === "controller" &&
    !besideLink &&
    Boolean(node.piles?.some(p => p.amount >= threshold && pileReachable(creep, p)));
  // Where a teller post exists the core link is the teller's; walkers use the bank.
  if (
    !pileRotsAtController &&
    node.kind !== "source" &&
    !node.post &&
    node.link &&
    node.link.store[RESOURCE_ENERGY] > 0
  ) {
    return { found: true, took: moveOrWithdraw(creep, node.link, opts ?? 5, maxDraw) };
  }
  const piles = capped ? node.piles?.filter(fits) : node.piles;
  const stores = node.stores;
  if (creep.room.name === node.room) {
    const adjMin = Math.min(free, creep.store[RESOURCE_ENERGY] > 0 ? 15 : 20);
    const adjOrphan = orphanSourcePile(node, adjMin, p => near(creep, p) && fits(p));
    if (adjOrphan) {
      return { found: true, took: creep.pickup(adjOrphan) === OK ? Math.min(free, adjOrphan.amount) : 0 };
    }
    const adjPile = biggestPile(piles, p => p.amount >= adjMin && near(creep, p));
    if (adjPile) {
      return { found: true, took: creep.pickup(adjPile) === OK ? Math.min(free, adjPile.amount) : 0 };
    }
    if (stores && stores.length > 0) {
      for (const st of stores) {
        if (st.store[RESOURCE_ENERGY] >= threshold && near(creep, st)) {
          const want = Math.min(free, st.store[RESOURCE_ENERGY], maxDraw);
          const rc = capped ? creep.withdraw(st, RESOURCE_ENERGY, want) : creep.withdraw(st, RESOURCE_ENERGY);
          return { found: true, took: rc === OK ? want : 0 };
        }
      }
    }
  }
  const orphan = orphanSourcePile(node, Math.min(free, Math.max(threshold, ORPHAN_PILE_MIN)), reachable);
  if (orphan) {
    return { found: true, took: moveOrPickup(creep, orphan, opts ?? 5) };
  }
  const bigPile = biggestPile(piles, p => p.amount >= threshold && pileReachable(creep, p));
  if (bigPile) {
    return { found: true, took: moveOrPickup(creep, bigPile, opts ?? 5) };
  }
  if (stores && stores.length > 0) {
    for (const st of stores) {
      if (st.store[RESOURCE_ENERGY] >= threshold) {
        return { found: true, took: moveOrWithdraw(creep, st, opts ?? 5, maxDraw) };
      }
    }
  }
  const best = biggestPile(piles, p => p.amount > 0 && pileReachable(creep, p));
  if (best) {
    const waitMin = Math.min(threshold, 40);
    if (best.amount < waitMin) {
      if (creep.room.name !== best.pos.roomName || !near(creep, best)) moveToPos(creep, best, 1, opts ?? 5);
      return { found: true, took: 0 };
    }
    return { found: true, took: moveOrPickup(creep, best, opts ?? 5) };
  }
  return { found: false, took: 0 };
}

function pickupTargetAt(
  creep: Creep,
  node: WorldNode,
  minAmount: number,
  expectedFree: number
): StructureLink | StructureContainer | StructureStorage | StructureTerminal | Resource<RESOURCE_ENERGY> | null {
  const threshold = Math.min(minAmount, expectedFree);
  const besideLink =
    node.link !== undefined &&
    !node.post &&
    node.link.store[RESOURCE_ENERGY] >= Math.max(1, threshold) &&
    ((Boolean(node.linkFed) && near(creep, node.link)) ||
      (node.kind === "controller" &&
        creep.getActiveBodyparts(WORK) > 0 &&
        near(creep, node.link) &&
        !node.piles?.some(p => p.amount >= threshold && near(creep, p))) ||
      (Boolean(node.linkWired) &&
        node.link.store.getFreeCapacity(RESOURCE_ENERGY) < RELAY_SHOT_MIN &&
        (near(creep, node.link) || linkUnderstaffed(node.link, creep, node.linkInflowEt))));
  const pileRotsAtController =
    node.kind === "controller" &&
    !besideLink &&
    Boolean(node.piles?.some(p => p.amount >= threshold && pileReachable(creep, p)));
  if (
    !pileRotsAtController &&
    node.kind !== "source" &&
    !node.post &&
    node.link &&
    node.link.store[RESOURCE_ENERGY] > 0
  ) {
    return node.link;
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

function moveToSupply(creep: Creep, node: WorldNode, minAmount: number, cap: number): void {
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

function adjacentEnergySource(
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

function storeRingFull(room: Room, st: Structure): boolean {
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

function isStationaryCreep(c: Creep): boolean {
  return (
    !c.my ||
    c.fatigue > 0 ||
    c.getActiveBodyparts(MOVE) === 0 ||
    (Boolean(c.memory.arrived) && (isMineJob(c.memory.job) || Boolean(c.memory.job?.startsWith("upgrade:"))))
  );
}

function chokedByStationary(creep: Creep, anchor: { x: number; y: number }): boolean {
  if (range(creep.pos.x, creep.pos.y, anchor.x, anchor.y) !== 2) return false;
  const terrain = Game.map.getRoomTerrain(creep.room.name);
  let walkable = 0;
  let bridges = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = anchor.x + dx;
      const y = anchor.y + dy;
      if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (creep.room.lookForAt(LOOK_STRUCTURES, x, y).some(s => isObstacle(s.structureType))) continue;
      walkable++;
      if (range(creep.pos.x, creep.pos.y, x, y) !== 1) continue;
      bridges++;
      const occ = creep.room.lookForAt(LOOK_CREEPS, x, y)[0];
      if (!occ || occ.id === creep.id || !isStationaryCreep(occ)) return false;
    }
  }
  return walkable <= 2 && bridges > 0;
}

function controllerDropSpot(
  room: Room,
  toNode: WorldNode,
  creep: Creep
): { x: number; y: number; room: string } | null {
  const terrain = Game.map.getRoomTerrain(room.name);
  const anchorStore = toNode.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
  const anchor = anchorStore?.pos ?? toNode.link?.pos ?? { x: toNode.x, y: toNode.y };
  const outerOnly = Boolean(anchorStore && storeRingFull(room, anchorStore));
  let best: { x: number; y: number } | null = null;
  let bestAnchorDist = Infinity;
  let bestCtrlDist = Infinity;
  let bestCenterDist = Infinity;
  for (let x = Math.max(1, toNode.x - 2); x <= Math.min(48, toNode.x + 2); x++) {
    for (let y = Math.max(1, toNode.y - 2); y <= Math.min(48, toNode.y + 2); y++) {
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      const dAnchor = range(x, y, anchor.x, anchor.y);
      if (outerOnly && dAnchor <= 1) continue;
      if (room.lookForAt(LOOK_STRUCTURES, x, y).some(s => isObstacle(s.structureType))) continue;
      const occupant = room.lookForAt(LOOK_CREEPS, x, y)[0];
      if (occupant && occupant.id !== creep.id && isStationaryCreep(occupant)) continue;
      const dCtrl = range(x, y, toNode.x, toNode.y);
      const dCenter = Math.abs(x - 25) + Math.abs(y - 25);
      if (
        dAnchor < bestAnchorDist ||
        (dAnchor === bestAnchorDist && dCtrl < bestCtrlDist) ||
        (dAnchor === bestAnchorDist && dCtrl === bestCtrlDist && dCenter < bestCenterDist) ||
        (dAnchor === bestAnchorDist &&
          dCtrl === bestCtrlDist &&
          dCenter === bestCenterDist &&
          (!best || x < best.x || (x === best.x && y < best.y)))
      ) {
        best = { x, y };
        bestAnchorDist = dAnchor;
        bestCtrlDist = dCtrl;
        bestCenterDist = dCenter;
      }
    }
  }
  return best ? { x: best.x, y: best.y, room: room.name } : null;
}

const storageOf = (node: WorldNode): StructureStorage | undefined =>
  node.stores?.find((s): s is StructureStorage => s.structureType === STRUCTURE_STORAGE);

function hubTermLoadStorage(fromNode: WorldNode, toNode: WorldNode, creep: Creep): StructureStorage | undefined {
  if (fromNode.kind !== "spawn" || toNode.kind !== "terminal" || fromNode.room !== toNode.room) return undefined;
  const storage = storageOf(fromNode);
  if (!storage || range(storage.pos.x, storage.pos.y, toNode.x, toNode.y) > 2) return undefined;
  const room = creep.room.name === fromNode.room ? creep.room : undefined;
  if (!room?.find) return undefined;
  const hasSourceHaul = room.find(FIND_MY_CREEPS).some(c => {
    const job = c.memory?.job ?? "";
    return (job.startsWith("haul:src:") || job.startsWith("roadHaul:src:")) && job.endsWith(`->${fromNode.id}`);
  });
  return hasSourceHaul ? storage : undefined;
}

/** Energy the spawn and extensions could still take. */
function refillNeed(node: WorldNode): number {
  return node.refills?.reduce((s, r) => s + r.store.getFreeCapacity(RESOURCE_ENERGY), 0) ?? 0;
}

/** Energy at the spawn node that upgrading may not take. Builders may dip into the reserve: what they build pays back too. */
const heldForBodies = (node: WorldNode): number => refillNeed(node) + (node.reserve ?? 0);

// =========================================================================
// 1. creepSpawning — owns delivery! Pays walk distance in arrival TTL.
// =========================================================================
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

/** Directions a body may be born in, or null when it cannot be born now. Without MOVE only a free post will do; the rest keep off the posts. */
export function birthDirections(
  spawn: StructureSpawn,
  hire: OpOf<"spawn">["inputs"],
  reserved: { x: number; y: number }[]
): DirectionConstant[] | undefined | null {
  const beside = (tiles: { x: number; y: number }[]) =>
    tiles.filter(t => range(spawn.pos.x, spawn.pos.y, t.x, t.y) === 1);
  const toward = (t: { x: number; y: number }): DirectionConstant => spawn.pos.getDirectionTo(t.x, t.y);
  if (hire.body.move === 0) {
    const buildTicks = opsPartCount(hire.body) * SPAWN_TICKS_PER_PART;
    const stays = (c: Creep): boolean => c.getActiveBodyparts(MOVE) === 0 && (c.ticksToLive ?? 0) > buildTicks + 2;
    const free = beside(hire.posts ?? []).filter(t => !spawn.room.lookForAt(LOOK_CREEPS, t.x, t.y).some(stays));
    return free.length > 0 ? free.map(toward) : null;
  }
  const kept = beside(reserved).map(toward);
  const open = ([1, 2, 3, 4, 5, 6, 7, 8] as DirectionConstant[]).filter(d => !kept.includes(d));
  return kept.length > 0 && open.length > 0 ? open : undefined;
}

export function runCreepSpawning(
  spawn: StructureSpawn,
  op: OpOf<"spawn">,
  tick: number,
  reserved: { x: number; y: number }[] = []
): { spawned: boolean; name?: string; cpu: number } {
  const c0 = nowCpu();
  if (spawn.spawning) return { spawned: false, cpu: nowCpu() - c0 };
  const directions = birthDirections(spawn, op.inputs, reserved);
  if (directions === null) return { spawned: false, cpu: nowCpu() - c0 };
  const name = `${op.inputs.forId.split(":")[0]}_${tick}_${spawn.name}`;
  const parts = opsBodyList(op.inputs.body);
  const rc = spawn.spawnCreep(parts, name, {
    ...(directions ? { directions } : {}),
    memory: {
      job: op.inputs.forId,
      opRoom: op.room,
      spawnedAt: tick,
      arrived: false
    }
  });
  return { spawned: rc === OK, name: rc === OK ? name : undefined, cpu: nowCpu() - c0 };
}

// =========================================================================
// 2. sourceMining — static miner at sourceNode -> energyAt(sourceNode)
// =========================================================================
export function scoreMine(body: BodyShape, arrivalTtl: number, maxRate = SOURCE_RATE): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0) return invalidScore("no arrival ttl or WORK");
  const gross = Math.min(body.work * HARVEST_POWER, maxRate);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  // Static miner spends ~1 harvest intent/tick (0.2 CPU) + tiny overhead
  const cpuPerTick = INTENT_CPU + 0.05;
  return {
    ok: gross > energyEt,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: gross - energyEt,
    note: `${body.work}W yields ${gross.toFixed(1)} e/t (body ${energyEt.toFixed(2)} e/t @ ttl ${arrivalTtl})`
  };
}

/** One miner emptying several sources each refill: it saves the intents of the miners it stands in for. */
export function scoreMineRound(body: BodyShape, arrivalTtl: number, energy: number, lap: number): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0) return invalidScore("no arrival ttl or WORK");
  const busy = energy / (body.work * HARVEST_POWER) + lap;
  const gross = energy / Math.max(SOURCE_REGEN_TICKS, busy);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  return {
    ok: gross > energyEt,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick: INTENT_CPU * Math.min(1, busy / SOURCE_REGEN_TICKS) + 0.05 },
    value: gross - energyEt,
    note: `${body.work}W empties ${energy} on a ${lap}-tick lap (${gross.toFixed(1)} e/t)`
  };
}

/** Who beside a full miner can take its load, so it never lies on the ground: a spawn or extension with room,
 * a hauler loading here, else the one crew mate that drops for all (a pile loses 1 e/t however small it is). */
function besideMiner(creep: Creep, crew: Creep[], refills: Refill[]) {
  const refill = refills.find(r => near(creep, r) && r.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
  if (refill) return refill;
  const loading = /^(haul|roadHaul):(src|spawn):/;
  const close = crew.filter(c => c !== creep && near(creep, c) && c.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
  const hauler = close.find(c => loading.test(c.memory.job ?? "") && !c.memory.d && !c.memory.retired);
  if (hauler) return hauler;
  return close.find(
    c => c.memory.job === creep.memory.job && c.memory.arrived && c.getActiveBodyparts(CARRY) > 0 && c.name < creep.name
  );
}

export function runSourceMining(
  sourceNode: WorldNode,
  creep: Creep,
  crew: Creep[] = [],
  refills: Refill[] = [],
  handTo = sourceNode.id
): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", handTo, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  const src = sourceNode.source;
  if (!src || creep.room.name !== sourceNode.room) {
    moveToward(creep, sourceNode, 1);
    return done();
  }
  if (src) {
    // If a link stands at this source and this miner has CARRY, transfer full
    // cargo straight into the link (zero tender creep, zero ground decay!).
    const link = sourceNode.link;
    const workParts = creep.getActiveBodyparts(WORK);
    const strongerBeside = (spot: (c: Creep) => boolean): Creep | undefined => {
      const job = creep.memory.job;
      if (!job || creep.fatigue > 0 || creep.getActiveBodyparts(MOVE) === 0) return undefined;
      const { x, y } = creep.pos;
      const entries = creep.room.lookForAtArea(
        LOOK_CREEPS,
        Math.max(0, y - 1),
        Math.max(0, x - 1),
        Math.min(49, y + 1),
        Math.min(49, x + 1),
        true
      );
      for (const e of entries) {
        const other = e.creep;
        if (
          other.id !== creep.id &&
          other.my &&
          !other.spawning &&
          other.memory.job === job &&
          other.fatigue === 0 &&
          other.getActiveBodyparts(MOVE) > 0 &&
          !spot(other) &&
          other.getActiveBodyparts(WORK) > workParts
        ) {
          return other;
        }
      }
      return undefined;
    };
    const yieldTo = (other: Creep): Report<"energy"> => {
      delete creep.memory.arrived;
      creep.move(creep.pos.getDirectionTo(other));
      return done();
    };
    if (link && creep.getActiveBodyparts(CARRY) > 0) {
      const atSrc = near(creep, src);
      const atLink = near(creep, link);
      if (atSrc && atLink) {
        const replacement = strongerBeside(c => near(c, src) && near(c, link));
        if (replacement) return yieldTo(replacement);
        deliveredTtl = markArrived(creep);
        // Screeps executes transfer BEFORE harvest with no conflict: batch until
        // the next harvest would overflow CARRY so we get 100% harvest uptime
        // (10.0 e/t instead of 8.33 e/t!) at only 1 transfer intent per 5 ticks.
        const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
        if (free <= workParts * HARVEST_POWER && link.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
          creep.transfer(link, RESOURCE_ENERGY);
        }
        if (src.energy > 0 && creep.harvest(src) === OK) {
          output = claimHarvest(src, workParts * HARVEST_POWER);
        } else if (src.energy === 0 && free > 0 && link.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
          const pile = sourceNode.piles?.find(p => p.amount > 0 && near(creep, p));
          if (pile) {
            creep.pickup(pile);
          } else {
            const cont = sourceNode.stores?.find(
              st => st.structureType === STRUCTURE_CONTAINER && st.store[RESOURCE_ENERGY] > 0 && near(creep, st)
            );
            if (cont) creep.withdraw(cont, RESOURCE_ENERGY);
          }
        }
        return done();
      }
      if (creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0 && link.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
        if (!atLink) creep.moveTo(link, { reusePath: 5 });
        else creep.transfer(link, RESOURCE_ENERGY);
        return done();
      }
      // Walk to a walkable tile adjacent to BOTH source and link.
      const terrain = Game.map.getRoomTerrain(sourceNode.room);
      let bestX = -1;
      let bestY = -1;
      let bestD = Infinity;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const tx = src.pos.x + dx;
          const ty = src.pos.y + dy;
          if (tx <= 0 || tx >= 49 || ty <= 0 || ty >= 49) continue;
          if (terrain.get(tx, ty) === TERRAIN_MASK_WALL) continue;
          if (
            creep.room.lookForAt(LOOK_STRUCTURES, tx, ty).some(st => isObstacle(st.structureType)) ||
            creep.room.lookForAt(LOOK_CONSTRUCTION_SITES, tx, ty).some(cs => isObstacle(cs.structureType))
          ) {
            continue;
          }
          if (range(tx, ty, link.pos.x, link.pos.y) <= 1 && range(tx, ty, src.pos.x, src.pos.y) <= 1) {
            const d = range(creep.pos.x, creep.pos.y, tx, ty);
            if (d < bestD) {
              bestD = d;
              bestX = tx;
              bestY = ty;
            }
          }
        }
      }
      if (bestX >= 0) {
        creep.moveTo(new RoomPosition(bestX, bestY, sourceNode.room), { reusePath: 10 });
        return done();
      }
    }
    // Container parking: stand directly on an adjacent container so energy drops
    // into it with zero ground decay! (2nd/3rd miners with CARRY transfer into it!)
    const park = sourceNode.stores?.find(
      st => st.structureType === STRUCTURE_CONTAINER && range(st.pos.x, st.pos.y, src.pos.x, src.pos.y) <= 1
    );
    if (park) {
      if (creep.pos.x === park.pos.x && creep.pos.y === park.pos.y) {
        const replacement = strongerBeside(c => c.pos.x === park.pos.x && c.pos.y === park.pos.y);
        if (replacement) return yieldTo(replacement);
      } else if (creep.getActiveBodyparts(CARRY) === 0) {
        const occ = creep.room.lookForAt(LOOK_CREEPS, park.pos.x, park.pos.y)[0];
        if (occ && occ.my && occ.memory.job === creep.memory.job && occ.getActiveBodyparts(WORK) > workParts) {
          return done();
        }
        creep.moveTo(park, { reusePath: 10 });
        if (near(creep, src) && src.energy > 0) {
          if (creep.harvest(src) === OK) output = claimHarvest(src, workParts * HARVEST_POWER);
        }
        return done();
      }
    }
    // Bare-source pile consolidation: step onto an unoccupied mainPile tile instead of creating a 2nd pile.
    if (!park && !link && creep.getActiveBodyparts(MOVE) > 0) {
      if (near(creep, src)) {
        const replacement = strongerBeside(c => near(c, src));
        if (replacement) return yieldTo(replacement);
      }
      const mainPile = biggestPile(
        sourceNode.piles,
        p => p.amount > 0 && range(p.pos.x, p.pos.y, src.pos.x, src.pos.y) <= 1
      );
      const herePile = sourceNode.piles?.find(p => p.amount > 0 && p.pos.x === creep.pos.x && p.pos.y === creep.pos.y);
      if (mainPile && (!herePile || mainPile.amount > herePile.amount)) {
        const tx = mainPile.pos.x;
        const ty = mainPile.pos.y;
        const blocked =
          tx <= 0 ||
          tx >= 49 ||
          ty <= 0 ||
          ty >= 49 ||
          Game.map.getRoomTerrain(sourceNode.room).get(tx, ty) === TERRAIN_MASK_WALL ||
          creep.room.lookForAt(LOOK_CREEPS, tx, ty).length > 0 ||
          creep.room
            .lookForAt(LOOK_STRUCTURES, tx, ty)
            .some(
              st =>
                isObstacle(st.structureType) ||
                (st.structureType === STRUCTURE_RAMPART &&
                  !(st as StructureRampart).my &&
                  !(st as StructureRampart).isPublic)
            ) ||
          creep.room.lookForAt(LOOK_CONSTRUCTION_SITES, tx, ty).some(cs => isObstacle(cs.structureType));
        if (!blocked) {
          if (creep.fatigue === 0) creep.moveTo(mainPile, { reusePath: 5 });
          if (near(creep, src)) {
            deliveredTtl = markArrived(creep);
            if (creep.getActiveBodyparts(CARRY) > 0 && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
              const taker = besideMiner(creep, crew, refills);
              if (taker) creep.transfer(taker, RESOURCE_ENERGY);
            }
            if (src.energy > 0 && creep.harvest(src) === OK) {
              output = claimHarvest(src, workParts * HARVEST_POWER);
            }
          }
          return done();
        }
      }
    }
    if (!near(creep, src)) {
      moveToward(creep, sourceNode, 1);
    } else {
      deliveredTtl = markArrived(creep);
      // If this miner has CARRY (no link): transfer to adjacent container or taker
      // before harvesting; otherwise chunk-drop when workParts < 5, or let harvest
      // auto-overflow full CARRY to ground at zero extra intent CPU (keeping 50e in CARRY).
      const carryParts = creep.getActiveBodyparts(CARRY);
      if (carryParts > 0) {
        const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
        const nearFull = free <= workParts * HARVEST_POWER;
        const carried = creep.store[RESOURCE_ENERGY];
        if (carryParts > 1 && carried > 0) {
          if (park && park.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && near(creep, park)) {
            if (nearFull) creep.transfer(park, RESOURCE_ENERGY);
          } else {
            const taker = besideMiner(creep, crew, refills);
            if (taker) {
              const takerFree = taker.store.getFreeCapacity(RESOURCE_ENERGY);
              const takerTtl = "ticksToLive" in taker ? taker.ticksToLive ?? CREEP_LIFE_TIME : CREEP_LIFE_TIME;
              const dying = (creep.ticksToLive ?? CREEP_LIFE_TIME) <= 2;
              if (nearFull || carried >= takerFree || dying || takerTtl <= 150) {
                creep.transfer(taker, RESOURCE_ENERGY);
              }
            } else if (nearFull && workParts < 5) {
              creep.drop(RESOURCE_ENERGY);
            }
          }
        } else if (nearFull) {
          if (park && park.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && near(creep, park)) {
            creep.transfer(park, RESOURCE_ENERGY);
          } else {
            const taker = besideMiner(creep, crew, refills);
            if (taker) creep.transfer(taker, RESOURCE_ENERGY);
            else if (workParts < 5) creep.drop(RESOURCE_ENERGY);
          }
        }
      }
      if (src.energy > 0) {
        const rc = creep.harvest(src);
        if (rc === OK) {
          output = claimHarvest(src, workParts * HARVEST_POWER);
        }
      }
    }
  }
  return done();
}

// =========================================================================
// 3. hauling — moves energy fromNode -> toNode (spawn refills first!)
// =========================================================================
export function scoreHaul(body: BodyShape, dist: number, arrivalTtl: number, maxFlow: number): OpScore {
  if (arrivalTtl <= 0 || body.carry <= 0) return invalidScore("no arrival ttl or CARRY");
  const gross = Math.min(haulRate(body.carry, Math.max(dist, 1)), maxFlow);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  // Hauler issues ~1 move intent almost every tick
  const cpuPerTick = INTENT_CPU + 0.05;
  return {
    ok: gross > energyEt,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: gross - energyEt,
    note: `${body.carry}C @ d=${dist} yields ${gross.toFixed(1)} e/t (body ${energyEt.toFixed(2)} e/t)`
  };
}

const ROAD_SWAMP_RATIO = 5;

/** Road-haul op: 2C:1M bodies over a paved corridor (TRANSPORT_NETWORK.md §4.1).
 * Own requirements: edge must be roaded, body must keep <= 2 non-MOVE parts per MOVE.
 * Own costs: amortized body + road wear (0.001 e/t/part) + plain decay upkeep (0.001 e/t/tile).
 * Wins on spawn parts (-25%) and CPU on plains, and 3x on energy across swamps. */
export function scoreRoadHaul(
  body: BodyShape,
  dist: number,
  arrivalTtl: number,
  maxFlow: number,
  roaded: boolean,
  tileCount: number,
  swampTiles = 0,
  upkeepCount = 1
): OpScore {
  if (!roaded) return invalidScore("requires paved road corridor");
  if (arrivalTtl <= 0 || body.carry <= 0 || body.move <= 0 || body.work + body.carry > body.move * 2) {
    return invalidScore("needs arrival ttl and <=2:1 CARRY:MOVE roaded ratio");
  }
  const gross = Math.min(haulRate(body.carry, Math.max(dist, 1)), maxFlow);
  const parts = partCount(body);
  const tiles = Math.max(0, tileCount);
  const swamps = Math.min(tiles, Math.max(0, swampTiles));
  const weightedTiles = tiles + swamps * (ROAD_SWAMP_RATIO - 1);
  const wearScale = tiles > 0 ? weightedTiles / tiles : 1;
  const wearEt = parts * ROAD_WEAR_ET_PER_PART * wearScale;
  const share = upkeepCount > 0 ? 1 / upkeepCount : 1;
  const decayUpkeepEt = weightedTiles * ROAD_UPKEEP_ET_PER_TILE * share;
  const energyEt = bodyCost(body) / arrivalTtl + wearEt + decayUpkeepEt;
  const spawnPartsEt = parts / arrivalTtl;
  const cpuPerTick = INTENT_CPU + 0.05;
  return {
    ok: gross > energyEt,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: gross - energyEt,
    note: `roadHaul ${body.carry}C:${body.move}M @ d=${dist} yields ${gross.toFixed(
      1
    )} e/t (body+wear ${energyEt.toFixed(2)} e/t)`
  };
}

export function runHauling(
  fromNode: WorldNode,
  toNode: WorldNode,
  creep: Creep,
  tripTicks = 0,
  roundTripTicks = tripTicks,
  leave = 0
): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  let refilled = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", toNode.id, output), amount("energy", fromNode.id, refilled)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  // A live filler serves the spawn and extensions; haulers only feed its bank.
  const toRefills = toNode.filler ? undefined : toNode.refills;
  const needsUrgentRefill = Boolean(toRefills && toRefills.length > 0);
  const fromRefillNeed = fromNode.kind === "spawn" ? heldForBodies(fromNode) : 0;
  const fromHasSurplus = fromNode.bufferedEnergy > fromRefillNeed;
  const localTender = creep.room.name === fromNode.room && fromRefillNeed > 0 && !fromHasSurplus && !fromNode.filler;
  const ttl = creep.ticksToLive ?? CREEP_LIFE_TIME;
  const atFrom =
    creep.room.name === fromNode.room &&
    (nodeRange(creep, fromNode) <= 2 || Boolean(fromNode.stores?.some(s => near(creep, s, 1))));
  const lastTrip = tripTicks > 0 && ttl <= tripTicks;
  const noRoundTrip = !localTender && !atFrom && roundTripTicks > 0 && ttl <= roundTripTicks;
  const canStartReturn = !(roundTripTicks > 0 && ttl <= roundTripTicks);
  if (carried === 0 && (lastTrip || noRoundTrip)) {
    const wasRetired = Boolean(creep.memory.retired);
    creep.memory.retired = true;
    if (wasRetired && !localTender && toNode.kind !== "relay") {
      const richHub =
        ((storageOf(toNode)?.store[RESOURCE_ENERGY] ?? 0) >= 10000 &&
          (Game.rooms[toNode.room]?.controller?.level ?? 0) === 8) ||
        ((storageOf(fromNode)?.store[RESOURCE_ENERGY] ?? 0) >= 10000 &&
          (Game.rooms[fromNode.room]?.controller?.level ?? 0) === 8);
      if (richHub) {
        creep.suicide();
        return done();
      }
    }
  } else if (creep.memory.retired && carried === 0 && !lastTrip && !noRoundTrip) delete creep.memory.retired;

  if (creep.memory.d && carried === 0) creep.memory.d = false;
  if (!creep.memory.d && !(localTender && lastTrip)) {
    if (creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) creep.memory.d = true;
    if ((toNode.short ?? 0) > 0 && carried >= toNode.short!) creep.memory.d = true;
  }

  const linkFree = toNode.link?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
  const bareCtrlLinkDeposit =
    fromNode.kind !== "spawn" && (toNode.stores?.length ?? 0) === 0 && linkFree >= Math.min(carried, 200);
  const depositLink =
    toNode.kind === "relay" ||
    (toNode.kind === "controller" && ((!toNode.linkFed && linkFree > 0) || bareCtrlLinkDeposit))
      ? toNode.link
      : undefined;
  // Otherwise deposit into a store at toNode if available; a filler draws only from the bank.
  const stores =
    toNode.filler && (toNode.bank || storageOf(toNode))
      ? toNode.stores?.filter(
          s => s.structureType === STRUCTURE_STORAGE || (s.pos.x === toNode.bank?.x && s.pos.y === toNode.bank?.y)
        )
      : toNode.stores;
  const bank = toNode.bank;
  const ctrlCont =
    toNode.kind === "controller" && (toNode.linkFed || fromNode.kind === "source")
      ? stores?.find(s => s.structureType === STRUCTURE_CONTAINER)
      : undefined;
  const ctrlMinFree = (qty: number): number => ((creep.ticksToLive ?? CREEP_LIFE_TIME) <= 5 ? 1 : Math.min(qty, 200));
  const hubTermStorage = hubTermLoadStorage(fromNode, toNode, creep);
  const supplyNode = hubTermStorage
    ? {
        ...fromNode,
        stores: [hubTermStorage],
        piles: fromNode.piles?.filter(p => range(p.pos.x, p.pos.y, hubTermStorage.pos.x, hubTermStorage.pos.y) <= 1)
      }
    : fromNode;
  const waitAtHub = (): void => {
    if (!hubTermStorage || creep.room.name !== fromNode.room) {
      moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10));
      return;
    }
    if (!near(creep, hubTermStorage)) {
      moveToPos(creep, hubTermStorage, 1, roadMoveOpts(creep, 10));
    } else if (range(creep.pos.x, creep.pos.y, toNode.x, toNode.y) > 1) {
      moveToward(creep, toNode, 1, roadMoveOpts(creep, 10));
    }
  };

  const moveToReturn = (): void => {
    if (creep.room.name !== fromNode.room) {
      moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10, 0));
      return;
    }
    if (fromRefillNeed > 0 && !fromHasSurplus && fromNode.filler) {
      if (hubTermStorage) waitAtHub();
      else moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10, 0));
      return;
    }
    if (hubTermStorage) {
      const target = pickupTargetAt(creep, supplyNode, fromRefillNeed > 0 && !fromHasSurplus ? 1 : 50, cap);
      if (target) {
        if (!near(creep, target)) creep.moveTo(target, roadMoveOpts(creep, 5, 0));
      } else {
        waitAtHub();
      }
      return;
    }
    moveToSupply(creep, fromNode, fromRefillNeed > 0 && !fromHasSurplus ? 1 : 50, cap);
  };

  const relayScavengePile =
    toNode.kind === "relay" &&
    depositLink !== undefined &&
    linkFree > 0 &&
    (Game.rooms[toNode.room]?.controller?.level ?? 0) >= 7 &&
    creep.room.name === toNode.room &&
    nodeRange(creep, toNode) <= 2 &&
    !lastTrip &&
    !noRoundTrip
      ? biggestPile(toNode.piles, p => p.amount >= 20 && range(p.pos.x, p.pos.y, toNode.x, toNode.y) <= 2)
      : null;

  const finishDeliveryReturn = (): void => {
    if (canStartReturn && relayScavengePile) {
      stepOffExit(creep, toNode, { reusePath: 4 });
      return;
    }
    if (canStartReturn) moveToReturn();
    else {
      creep.memory.retired = true;
      stepOffExit(creep, toNode, { reusePath: 4 });
    }
  };

  const moveToDelivery = (expectedEnergy: number, skipRefills = false): void => {
    if (creep.room.name !== toNode.room) {
      moveToward(creep, toNode, 2, roadMoveOpts(creep, 10, expectedEnergy));
      return;
    }
    if (!skipRefills && toRefills && toRefills.length > 0) {
      if (toRefills.some(r => near(creep, r))) return;
      const reachable = creep.pos.findClosestByPath(toRefills);
      if (reachable) {
        creep.moveTo(reachable, roadMoveOpts(creep, 4, expectedEnergy));
        return;
      }
    }
    if (depositLink) {
      if (!near(creep, depositLink)) creep.moveTo(depositLink, roadMoveOpts(creep, 8, expectedEnergy));
      return;
    }
    let deliveryRingFull = false;
    if (stores && stores.length > 0) {
      const minFree = ctrlCont
        ? ctrlMinFree(expectedEnergy)
        : toNode.kind === "controller"
        ? Math.min(expectedEnergy, 600)
        : 1;
      const st = stores.find(s => s.store.getFreeCapacity(RESOURCE_ENERGY) >= minFree);
      const ringCandidate =
        toNode.kind === "controller"
          ? stores.find(
              s =>
                (s.store.getFreeCapacity(RESOURCE_ENERGY) > 0 || (s === ctrlCont && !st)) &&
                !near(creep, s) &&
                near(creep, s, 2)
            )
          : undefined;
      deliveryRingFull = ringCandidate !== undefined && storeRingFull(creep.room, ringCandidate);
      if (st && !deliveryRingFull) {
        if (!near(creep, st)) creep.moveTo(st, roadMoveOpts(creep, 8, expectedEnergy));
        return;
      }
      if (ctrlCont && !deliveryRingFull) {
        if (!near(creep, ctrlCont)) creep.moveTo(ctrlCont, roadMoveOpts(creep, 8, expectedEnergy));
        return;
      }
    }
    if (bank && bank.room === creep.room.name) {
      const dist = range(creep.pos.x, creep.pos.y, bank.x, bank.y);
      const blocker = !toNode.filler && dist === 1 ? creep.room.lookForAt(LOOK_CREEPS, bank.x, bank.y)[0] : undefined;
      const blocked =
        blocker !== undefined &&
        (!blocker.my ||
          blocker.fatigue > 0 ||
          blocker.getActiveBodyparts(MOVE) === 0 ||
          (Boolean(blocker.memory.arrived) && isMineJob(blocker.memory.job)));
      if (dist > 0 && !blocked) {
        moveToward(creep, bank, 0, roadMoveOpts(creep, 10, expectedEnergy));
      }
      return;
    }
    if (toNode.kind === "controller") {
      const anchorStore = toNode.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
      if (
        !deliveryRingFull &&
        anchorStore &&
        anchorStore.store.getFreeCapacity(RESOURCE_ENERGY) === 0 &&
        chokedByStationary(creep, anchorStore.pos)
      ) {
        stepOffExit(creep, toNode, { reusePath: 4 });
        return;
      }
      const hasAnchor = Boolean(anchorStore || toNode.link);
      const existingPile = toNode.piles?.find(p => {
        if (p.amount <= 0 || range(p.pos.x, p.pos.y, toNode.x, toNode.y) > 2) return false;
        if (deliveryRingFull && anchorStore && range(p.pos.x, p.pos.y, anchorStore.pos.x, anchorStore.pos.y) < 2) {
          return false;
        }
        const occ = creep.room.lookForAt(LOOK_CREEPS, p.pos.x, p.pos.y)[0];
        return !occ || occ.id === creep.id || !isStationaryCreep(occ);
      });
      const target = deliveryRingFull
        ? existingPile
          ? { x: existingPile.pos.x, y: existingPile.pos.y, room: creep.room.name }
          : null
        : hasAnchor
        ? controllerDropSpot(creep.room, toNode, creep)
        : existingPile
        ? { x: existingPile.pos.x, y: existingPile.pos.y, room: creep.room.name }
        : null;
      if (target) {
        if (nodeRange(creep, target) > 0) moveToward(creep, target, 0, roadMoveOpts(creep, 10, expectedEnergy));
        return;
      }
    }
    if (nodeRange(creep, toNode) > 2) {
      moveToward(creep, toNode, 2, roadMoveOpts(creep, 10, expectedEnergy));
    }
  };

  if (!creep.memory.d && !localTender && lastTrip) {
    if (carried > 0) {
      creep.memory.d = true;
    } else if (atFrom) {
      moveToward(creep, toNode, 3, roadMoveOpts(creep, 10));
      return done();
    }
  }
  if (!creep.memory.d) {
    if (carried === 0 && relayScavengePile) {
      if (!near(creep, relayScavengePile)) creep.moveTo(relayScavengePile, roadMoveOpts(creep, 5));
      else if (creep.pickup(relayScavengePile) === OK) creep.memory.d = true;
      return done();
    }
    if (creep.room.name !== fromNode.room) {
      moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10));
      return done();
    }
    // Heartbeat rule: protect waiting spawn/extension refill capacity FIRST,
    // without freezing surplus energy sitting on the ground at spawnNode!
    if (fromRefillNeed > 0 && !fromHasSurplus) {
      if (fromNode.filler) {
        // The bank is the filler's until the extensions are full.
        if (carried >= 50 && (fromNode.room === toNode.room || needsUrgentRefill)) creep.memory.d = true;
        else waitAtHub();
      } else if (carried > 0 && fromNode.refills && fromNode.refills.length > 0) {
        const target = nearest(creep, fromNode.refills)!.item;
        refilled = moveOrTransfer(creep, target, carried, roadMoveOpts(creep, 8));
        if (refilled > 0) {
          const left = carried - refilled;
          if (left === 0) {
            if (!lastTrip) moveToReturn();
          } else {
            const rest = fromNode.refills.filter(r => r !== target);
            if (rest.length > 0 && !rest.some(r => near(creep, r))) {
              creep.moveTo(nearest(creep, rest)!.item, roadMoveOpts(creep, 8, left));
            }
          }
        }
      } else {
        // Actively grab energy sitting at spawnNode to tender the spawn faster!
        const res = takeEnergyAt(creep, fromNode, 1, roadMoveOpts(creep, 5));
        if (!res.found) {
          moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10));
        } else if (res.took > 0) {
          const expected = Math.min(cap, carried + res.took);
          if (
            !(localTender && lastTrip) &&
            (expected >= cap || ((toNode.short ?? 0) > 0 && expected >= toNode.short!))
          ) {
            moveToDelivery(expected);
          } else if (fromNode.refills && fromNode.refills.length > 0) {
            const best = nearest(creep, fromNode.refills)!.item;
            if (!near(creep, best)) creep.moveTo(best, roadMoveOpts(creep, 8, expected));
          }
        }
      }
      return done();
    }
    if (
      fromNode.kind === "spawn" &&
      toNode.kind === "controller" &&
      toNode.linkFed &&
      ctrlCont &&
      ctrlCont.store.getFreeCapacity(RESOURCE_ENERGY) < Math.min(cap, 600)
    ) {
      if (nodeRange(creep, fromNode) > 2) moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10));
      else stepOffExit(creep, fromNode, { reusePath: 4 });
      return done();
    }
    const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
    if ((fromNode.owed ?? 0) > 0) {
      if (fromNode.bufferedEnergy < fromNode.owed! + free) {
        moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10));
        return done();
      }
      if (nodeRange(creep, fromNode) <= 2) fromNode.bufferedEnergy -= free;
    }
    const maxDraw =
      fromNode.kind === "spawn" && fromRefillNeed > 0
        ? Math.max(0, fromNode.bufferedEnergy - fromRefillNeed)
        : fromNode.kind === "terminal" && leave > 0
        ? Math.max(0, fromNode.bufferedEnergy - leave)
        : Infinity;
    const { found, took } = takeEnergyAt(creep, supplyNode, 50, roadMoveOpts(creep, 5), maxDraw);
    if (found && took > 0 && Number.isFinite(maxDraw)) {
      fromNode.bufferedEnergy = Math.max(0, fromNode.bufferedEnergy - took);
    }
    if (!found) {
      if ((needsUrgentRefill || (fromNode.kind === "spawn" && fromNode.room === toNode.room)) && carried >= 50) {
        creep.memory.d = true;
      } else {
        const carryMiner =
          fromNode.kind === "source" &&
          fromNode.source &&
          creep.room.name === fromNode.room &&
          nodeRange(creep, fromNode) <= 4
            ? creep.room
                .lookForAtArea(
                  LOOK_CREEPS,
                  Math.max(0, fromNode.y - 1),
                  Math.max(0, fromNode.x - 1),
                  Math.min(49, fromNode.y + 1),
                  Math.min(49, fromNode.x + 1),
                  true
                )
                .map(e => e.creep)
                .find(c => c.my && c.memory.job === `mine:${fromNode.id}` && c.getActiveBodyparts(CARRY) > 1)
            : undefined;
        if (carryMiner) {
          if (!near(creep, carryMiner)) creep.moveTo(carryMiner, roadMoveOpts(creep, 10));
        } else {
          waitAtHub();
        }
      }
    } else {
      if (!creep.memory.arrived && nodeRange(creep, fromNode) <= 2) {
        deliveredTtl = markArrived(creep);
      }
      if (took > 0) {
        const expected = Math.min(cap, carried + took);
        const willDepart = expected >= cap || ((toNode.short ?? 0) > 0 && expected >= toNode.short!) || lastTrip;
        if (willDepart) moveToDelivery(expected);
      }
    }
    return done();
  }

  if (creep.room.name !== toNode.room) {
    moveToward(creep, toNode, 2, roadMoveOpts(creep, 10));
    return done();
  }

  // Heartbeat rule: at the spawn/hub node, ALWAYS refill spawn/extensions first.
  const refills = toRefills;
  if (refills && refills.length > 0) {
    const adj = refills.find(r => near(creep, r));
    if (adj) {
      const free = adj.store.getFreeCapacity(RESOURCE_ENERGY);
      const rc = creep.transfer(adj, RESOURCE_ENERGY);
      if (rc === OK) {
        output = Math.min(carried, free);
        const left = carried - output;
        if (left === 0) {
          finishDeliveryReturn();
        } else {
          const rest = refills.filter(r => r !== adj);
          if (rest.length > 0) {
            if (!rest.some(r => near(creep, r))) {
              const next = creep.pos.findClosestByPath(rest);
              if (next) creep.moveTo(next, roadMoveOpts(creep, 4, left));
              else moveToDelivery(left, true);
            }
          } else {
            moveToDelivery(left, true);
          }
        }
      }
      return done();
    }
    const reachable = creep.pos.findClosestByPath(refills);
    if (reachable) {
      creep.moveTo(reachable, roadMoveOpts(creep, 4));
      return done();
    }
    // All refills unreachable right now: fall through to stores/storage instead of deadlocking!
  }

  if (depositLink) {
    if (toNode.kind === "controller" && near(creep, depositLink) && linkExpectingShot(depositLink)) {
      stepOffExit(creep, toNode, { reusePath: 4 });
      return done();
    }
    output = moveOrTransfer(creep, depositLink, carried, roadMoveOpts(creep, 8), "check");
    if (output > 0 && carried - output === 0) finishDeliveryReturn();
    return done();
  }

  let ringFull = false;
  if (stores && stores.length > 0) {
    const minFree = ctrlCont ? ctrlMinFree(carried) : toNode.kind === "controller" ? Math.min(carried, 600) : 1;
    const st = stores.find(s => s.store.getFreeCapacity(RESOURCE_ENERGY) >= minFree);
    const ringCandidate =
      toNode.kind === "controller"
        ? stores.find(
            s =>
              (s.store.getFreeCapacity(RESOURCE_ENERGY) > 0 || (s === ctrlCont && !st)) &&
              !near(creep, s) &&
              near(creep, s, 2)
          )
        : undefined;
    ringFull = ringCandidate !== undefined && storeRingFull(creep.room, ringCandidate);
    if (st && !ringFull) {
      output = moveOrTransfer(creep, st, carried, roadMoveOpts(creep, 8));
      if (output > 0 && carried - output === 0) finishDeliveryReturn();
      return done();
    }
    if (ctrlCont && !ringFull) {
      if (!near(creep, ctrlCont)) creep.moveTo(ctrlCont, roadMoveOpts(creep, 8));
      return done();
    }
  }

  if (bank && bank.room === creep.room.name) {
    const dist = range(creep.pos.x, creep.pos.y, bank.x, bank.y);
    const blocker = !toNode.filler && dist === 1 ? creep.room.lookForAt(LOOK_CREEPS, bank.x, bank.y)[0] : undefined;
    const blocked =
      blocker !== undefined &&
      (!blocker.my ||
        blocker.fatigue > 0 ||
        blocker.getActiveBodyparts(MOVE) === 0 ||
        (Boolean(blocker.memory.arrived) && isMineJob(blocker.memory.job)));
    if (dist > 0 && !blocked) {
      moveToward(creep, bank, 0, roadMoveOpts(creep, 10));
    } else if (creep.drop(RESOURCE_ENERGY) === OK) {
      output = carried;
      finishDeliveryReturn();
    }
    return done();
  }

  if (toNode.kind === "controller") {
    const anchorStore = toNode.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
    if (
      !ringFull &&
      anchorStore &&
      anchorStore.store.getFreeCapacity(RESOURCE_ENERGY) === 0 &&
      chokedByStationary(creep, anchorStore.pos)
    ) {
      stepOffExit(creep, toNode, { reusePath: 4 });
      return done();
    }
    const hasAnchor = Boolean(anchorStore || toNode.link);
    const existingPile = toNode.piles?.find(p => {
      if (p.amount <= 0 || range(p.pos.x, p.pos.y, toNode.x, toNode.y) > 2) return false;
      if (ringFull && anchorStore && range(p.pos.x, p.pos.y, anchorStore.pos.x, anchorStore.pos.y) < 2) return false;
      const occ = creep.room.lookForAt(LOOK_CREEPS, p.pos.x, p.pos.y)[0];
      return !occ || occ.id === creep.id || !isStationaryCreep(occ);
    });
    const target = ringFull
      ? existingPile
        ? { x: existingPile.pos.x, y: existingPile.pos.y, room: creep.room.name }
        : null
      : hasAnchor
      ? controllerDropSpot(creep.room, toNode, creep)
      : existingPile
      ? { x: existingPile.pos.x, y: existingPile.pos.y, room: creep.room.name }
      : null;
    if (target) {
      if (nodeRange(creep, target) > 0) {
        moveToward(creep, target, 0, roadMoveOpts(creep, 10));
      } else if (creep.drop(RESOURCE_ENERGY) === OK) {
        output = carried;
        finishDeliveryReturn();
      }
      return done();
    }
  }

  // No empty refill, store or bank: drop right beside toNode.
  if (nodeRange(creep, toNode) > 2) {
    moveToward(creep, toNode, 2, roadMoveOpts(creep, 10));
  } else {
    const rc = creep.drop(RESOURCE_ENERGY);
    if (rc === OK) {
      output = carried;
      finishDeliveryReturn();
    }
  }
  return done();
}

// =========================================================================
// 4. upgrading — consumes energy at supplyNode -> CP at controllerNode
// =========================================================================
function hasAdjacentUpgradeEnergy(creep: Creep, node: WorldNode): boolean {
  if (creep.room.name !== node.room) return false;
  if (
    node.kind !== "source" &&
    !node.post &&
    node.link &&
    node.link.store[RESOURCE_ENERGY] > 0 &&
    near(creep, node.link)
  ) {
    return true;
  }
  if (node.piles?.some(p => p.amount > 0 && near(creep, p))) return true;
  if (node.stores?.some(s => s.store[RESOURCE_ENERGY] > 0 && near(creep, s))) return true;
  return false;
}

function needsRelayLinkDrain(creep: Creep, node: WorldNode): boolean {
  const link = node.link;
  if (!link || creep.room.name !== node.room || near(creep, link)) return false;
  return (
    node.kind === "controller" &&
    !node.post &&
    Boolean(node.linkWired) &&
    link.store[RESOURCE_ENERGY] > 0 &&
    link.store.getFreeCapacity(RESOURCE_ENERGY) < RELAY_SHOT_MIN &&
    linkUnderstaffed(link, creep, node.linkInflowEt)
  );
}

function upgraderParkSpot(creep: Creep, controllerNode: WorldNode): { x: number; y: number; room: string } | null {
  const ctrl = controllerNode.controller;
  if (!ctrl || creep.room.name !== controllerNode.room) return null;
  const free = Math.max(1, creep.store.getFreeCapacity(RESOURCE_ENERGY));
  const anchors: { x: number; y: number }[] = [];
  const seen = new Set<number>();
  const pushAnchor = (pos: { x: number; y: number } | undefined): void => {
    if (!pos || range(pos.x, pos.y, ctrl.pos.x, ctrl.pos.y) > 4) return;
    const k = pos.x * 50 + pos.y;
    if (seen.has(k)) return;
    seen.add(k);
    anchors.push(pos);
  };

  pushAnchor(pickupTargetAt(creep, controllerNode, 1, free)?.pos);
  if (!controllerNode.post && controllerNode.link && controllerNode.link.store[RESOURCE_ENERGY] > 0) {
    pushAnchor(controllerNode.link.pos);
  }
  for (const st of controllerNode.stores ?? []) {
    if (st.store[RESOURCE_ENERGY] > 0) pushAnchor(st.pos);
  }
  for (const p of controllerNode.piles ?? []) {
    if (p.amount > 0) pushAnchor(p.pos);
  }

  const linkFirst =
    !controllerNode.post &&
    controllerNode.link &&
    (Boolean(controllerNode.linkFed) || Boolean(controllerNode.linkWired) || !controllerNode.stores?.length);
  if (linkFirst) pushAnchor(controllerNode.link?.pos);
  for (const st of controllerNode.stores ?? []) pushAnchor(st.pos);
  if (!linkFirst && !controllerNode.post) pushAnchor(controllerNode.link?.pos);

  if (anchors.length === 0) return null;

  const room = creep.room;
  const terrain = Game.map.getRoomTerrain(room.name);
  const validTile = (x: number, y: number): { ok: boolean; score: number } => {
    if (x <= 0 || x >= 49 || y <= 0 || y >= 49) return { ok: false, score: -Infinity };
    if (range(x, y, ctrl.pos.x, ctrl.pos.y) > 3) return { ok: false, score: -Infinity };
    const t = terrain.get(x, y);
    if (t === TERRAIN_MASK_WALL) return { ok: false, score: -Infinity };
    const structs = room.lookForAt(LOOK_STRUCTURES, x, y);
    if (structs.some(s => isObstacle(s.structureType))) return { ok: false, score: -Infinity };
    if (room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).some(cs => isObstacle(cs.structureType))) {
      return { ok: false, score: -Infinity };
    }
    const occ = room.lookForAt(LOOK_CREEPS, x, y)[0];
    if (
      occ &&
      occ.id !== creep.id &&
      (!occ.my || occ.spawning || occ.getActiveBodyparts(MOVE) === 0 || occ.getActiveBodyparts(WORK) > 0)
    ) {
      return { ok: false, score: -Infinity };
    }
    const hasRoad = structs.some(s => s.structureType === STRUCTURE_ROAD);
    const hasContainer = structs.some(s => s.structureType === STRUCTURE_CONTAINER);
    let score = -range(creep.pos.x, creep.pos.y, x, y);
    if (t === TERRAIN_MASK_SWAMP && !hasRoad) score -= 30;
    else if (hasRoad) score -= 4;
    if (hasContainer) score -= 6;
    return { ok: true, score };
  };

  for (const anchor of anchors) {
    const anchorDist = range(anchor.x, anchor.y, ctrl.pos.x, ctrl.pos.y);
    if (anchorDist <= 2) return null;
    if (range(creep.pos.x, creep.pos.y, anchor.x, anchor.y) <= 1 && validTile(creep.pos.x, creep.pos.y).ok) {
      return { x: creep.pos.x, y: creep.pos.y, room: room.name };
    }
    let best: { x: number; y: number } | null = null;
    let bestScore = -Infinity;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const x = anchor.x + dx;
        const y = anchor.y + dy;
        const { ok, score } = validTile(x, y);
        if (ok && score > bestScore) {
          bestScore = score;
          best = { x, y };
        }
      }
    }
    if (best) return { x: best.x, y: best.y, room: room.name };
  }
  return null;
}

function comboSupplyStep(
  creep: Creep,
  controllerNode: WorldNode,
  ctrl: StructureController
): { x: number; y: number; room: string } | null {
  const link = controllerNode.link;
  if (!link || creep.room.name !== controllerNode.room) return null;
  const targets: { x: number; y: number }[] = [];
  for (const p of controllerNode.piles ?? []) {
    if (p.amount > 0) targets.push(p.pos);
  }
  for (const st of controllerNode.stores ?? []) {
    if (st.store[RESOURCE_ENERGY] > 0) targets.push(st.pos);
  }
  if (targets.length === 0) return null;
  if (targets.some(pt => range(creep.pos.x, creep.pos.y, pt.x, pt.y) <= 1)) return null;
  const room = creep.room;
  const terrain = Game.map.getRoomTerrain(room.name);
  const scoreComboTile = (x: number, y: number): number | null => {
    if (x <= 0 || x >= 49 || y <= 0 || y >= 49) return null;
    if (range(x, y, ctrl.pos.x, ctrl.pos.y) > 3) return null;
    if (range(x, y, link.pos.x, link.pos.y) > 1) return null;
    if (!targets.some(pt => range(x, y, pt.x, pt.y) <= 1)) return null;
    const tile = terrain.get(x, y);
    if (tile === TERRAIN_MASK_WALL) return null;
    const structs = room.lookForAt(LOOK_STRUCTURES, x, y);
    if (structs.some(s => isObstacle(s.structureType))) return null;
    if (room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).some(cs => isObstacle(cs.structureType))) return null;
    if (room.lookForAt(LOOK_CREEPS, x, y).length > 0) return null;
    let score = 0;
    if (tile === TERRAIN_MASK_SWAMP && !structs.some(s => s.structureType === STRUCTURE_ROAD)) score -= 30;
    else if (structs.some(s => s.structureType === STRUCTURE_ROAD)) score -= 4;
    if (structs.some(s => s.structureType === STRUCTURE_CONTAINER)) score -= 6;
    return score;
  };
  const hasCloserUpgrader = (tx: number, ty: number): boolean => {
    for (let nx = tx - 1; nx <= tx + 1; nx++) {
      for (let ny = ty - 1; ny <= ty + 1; ny++) {
        if (nx === tx && ny === ty) continue;
        if (nx === creep.pos.x && ny === creep.pos.y) continue;
        if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
        if (range(nx, ny, ctrl.pos.x, ctrl.pos.y) > 3) continue;
        if (range(nx, ny, link.pos.x, link.pos.y) > 1) continue;
        if (targets.some(pt => range(nx, ny, pt.x, pt.y) <= 1)) continue;
        const occ = room.lookForAt(LOOK_CREEPS, nx, ny)[0];
        if (
          occ &&
          occ.id !== creep.id &&
          occ.my &&
          !occ.spawning &&
          occ.getActiveBodyparts(WORK) > 0 &&
          occ.getActiveBodyparts(MOVE) > 0
        ) {
          return true;
        }
      }
    }
    return false;
  };
  for (let r = 1; r <= 2; r++) {
    let best: { x: number; y: number } | null = null;
    let bestScore = -Infinity;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = creep.pos.x + dx;
        const y = creep.pos.y + dy;
        const baseScore = scoreComboTile(x, y);
        if (baseScore === null) continue;
        if (r === 2 && hasCloserUpgrader(x, y)) continue;
        const score = r === 2 ? baseScore - Math.abs(dx) - Math.abs(dy) : baseScore;
        if (score > bestScore) {
          bestScore = score;
          best = { x, y };
        }
      }
    }
    if (best) return { x: best.x, y: best.y, room: room.name };
  }
  return null;
}

/** Draws a parked upgrader's next load from the bank when it stands beside it: no hauler has to carry that. */
function drawFromBank(creep: Creep, hub: WorldNode | null, spend: number): boolean {
  const bank = hub && !hub.saving && creep.room.name === hub.room ? storageOf(hub) : undefined;
  if (!hub || !bank || !near(creep, bank)) return false;
  const want = Math.min(creep.store.getFreeCapacity(RESOURCE_ENERGY), bank.store[RESOURCE_ENERGY]);
  if (want <= 0 || hub.bufferedEnergy - heldForBodies(hub) < want) return false;
  if (creep.store[RESOURCE_ENERGY] <= spend && creep.withdraw(bank, RESOURCE_ENERGY) === OK) hub.bufferedEnergy -= want;
  return true;
}

export const boostOf = (p: BodyPartDefinition): Record<string, number> =>
  p.boost && typeof BOOSTS !== "undefined"
    ? (BOOSTS as Record<string, Record<string, Record<string, number>>>)[p.type]?.[p.boost] ?? {}
    : {};

/** Controller points gained for `energy = Math.min(spend, carryEnergy)`, matching engine Math.floor on boosts. */
export function upgradeCp(creep: Creep, spend: number, carryEnergy: number): number {
  const energy = Math.min(spend, carryEnergy);
  if (energy <= 0 || !creep.body?.length) return energy;
  const bonuses: number[] = [];
  for (const p of creep.body) {
    if (p.type === WORK && p.hits > 0) {
      const mult = boostOf(p).upgradeController;
      bonuses.push(mult && mult > 0 ? mult - 1 : 0);
    }
  }
  if (bonuses.every(b => b === 0)) return energy;
  bonuses.sort((a, b) => b - a);
  let bonus = 0;
  for (let i = 0; i < Math.min(energy, bonuses.length); i++) bonus += bonuses[i];
  return Math.floor(energy + bonus);
}

export const BOOST_MIN_TTL = 100;

export function unboostedWorkParts(creep: Creep): number {
  if (!creep.body?.length) return 0;
  return creep.body.filter(p => p.type === WORK && (creep.spawning || p.hits > 0) && !p.boost).length;
}

function boostLabFor(creep: Creep, boost?: { mineral: ResourceConstant; labNode: WorldNode }): StructureLab | null {
  if (!boost || creep.spawning || (creep.ticksToLive ?? 0) <= BOOST_MIN_TTL) return null;
  const labs = boost.labNode.labs;
  if (!labs?.length) return null;
  const unboosted = unboostedWorkParts(creep);
  if (unboosted <= 0) return null;
  const plan = boost.labNode.labPlan;
  const lab = plan?.boostLab ? labs.find(l => l.id === plan.boostLab) : undefined;
  if (!lab) return null;
  if (plan?.boostReady) return lab;
  const term = boost.labNode.terminal;
  const inLabs = labs.reduce((sum, l) => sum + (l.mineralType === boost.mineral ? l.store[boost.mineral] ?? 0 : 0), 0);
  const energyInLabs = labs.reduce((sum, l) => sum + (l.store[RESOURCE_ENERGY] ?? 0), 0);
  if (
    inLabs + (term?.store[boost.mineral] ?? 0) < LAB_BOOST_MINERAL * unboosted ||
    energyInLabs + (term?.store[RESOURCE_ENERGY] ?? 0) < LAB_BOOST_ENERGY * unboosted
  ) {
    return null;
  }
  return lab;
}

export function runUpgrading(
  supplyNode: WorldNode,
  controllerNode: WorldNode,
  creep: Creep,
  hub: WorldNode | null = null,
  boost?: { mineral: ResourceConstant; labNode: WorldNode }
): Report<"control"> {
  const c0 = nowCpu();
  let cp = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"control"> => ({
    gave: [amount("control", controllerNode.id, cp)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const boostLab = boostLabFor(creep, boost);
  if (boostLab) {
    moveToBoostLab(creep, boostLab);
    return done();
  }

  const ctrl = controllerNode.controller;
  const workParts = creep.getActiveBodyparts(WORK);
  const carryEnergy = creep.store[RESOURCE_ENERGY];
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);

  if (ctrl && supplyNode.id === controllerNode.id && near(creep, ctrl, 3)) {
    const spend = Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity);
    if (drawFromBank(creep, hub, spend)) {
      deliveredTtl = markArrived(creep);
      creep.memory.d = true;
      if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) cp = upgradeCp(creep, spend, carryEnergy);
      return done();
    }
  }

  // Fast path: when parked beside a fed supplyNode within range 3 of the controller,
  // Screeps executes withdraw/pickup BEFORE upgradeController on the same tick — so keep
  // upgrading non-stop at 100% WORK utilization instead of losing 20% to pauses!
  const besideSupply = !supplyNode.filler && hasAdjacentUpgradeEnergy(creep, supplyNode);
  if (besideSupply && ctrl && near(creep, ctrl, 3) && !needsRelayLinkDrain(creep, supplyNode)) {
    deliveredTtl = markArrived(creep);
    creep.memory.d = true;
    const spend = Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity);
    // Non-decaying stores/links only need 1x spend headroom; rotting adjacent
    // piles keep 2x so the crew drains decay faster and absorbs pickup races.
    const besidePile = Boolean(supplyNode.piles?.some(p => p.amount > 0 && near(creep, p)));
    const low = carryEnergy <= (besidePile ? spend * 2 : spend);
    if (low) {
      takeEnergyAt(creep, supplyNode, 1);
    }
    if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) {
      cp = upgradeCp(creep, spend, carryEnergy);
    }
    return done();
  }

  // Parked controller supply at range >= 3: walk straight onto an open tile that is BOTH adjacent
  // to the controller supply anchor and within range 3 of the controller (never stopping at range 4).
  const park = supplyNode.id === controllerNode.id && ctrl ? upgraderParkSpot(creep, controllerNode) : null;
  if (ctrl && park) {
    if (creep.pos.x !== park.x || creep.pos.y !== park.y) {
      moveToward(creep, park, 0, roadMoveOpts(creep, 5));
    } else {
      deliveredTtl = markArrived(creep);
    }
    if (near(creep, ctrl, 3)) {
      deliveredTtl = deliveredTtl ?? markArrived(creep);
      if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) {
        cp = upgradeCp(creep, Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity), carryEnergy);
      }
    }
    return done();
  }

  if (supplyNode.id === controllerNode.id && ctrl && near(creep, ctrl, 3)) {
    deliveredTtl = markArrived(creep);
    creep.memory.d = true;
    if (carryEnergy <= workParts * UPGRADE_POWER * 2) {
      const besideFedLink =
        !supplyNode.filler &&
        !supplyNode.post &&
        supplyNode.link !== undefined &&
        Boolean(supplyNode.linkFed) &&
        near(creep, supplyNode.link);
      if (besideFedLink) {
        const combo = comboSupplyStep(creep, controllerNode, ctrl);
        if (combo) moveToward(creep, combo, 0, roadMoveOpts(creep, 5));
      } else if (!takeEnergyAt(creep, supplyNode, 1).found && carryEnergy === 0 && hub && !hub.saving) {
        const bank = creep.room.name === hub.room ? storageOf(hub) : undefined;
        const want = bank ? Math.min(free, bank.store[RESOURCE_ENERGY]) : 0;
        if (
          bank &&
          want > 0 &&
          range(bank.pos.x, bank.pos.y, ctrl.pos.x, ctrl.pos.y) <= 4 &&
          hub.bufferedEnergy - heldForBodies(hub) >= want
        ) {
          const took = moveOrWithdraw(creep, bank, roadMoveOpts(creep, 5));
          if (took > 0) hub.bufferedEnergy -= took;
        }
      }
    }
    if (carryEnergy > 0 && creep.upgradeController(ctrl) === OK) {
      cp = upgradeCp(creep, Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity), carryEnergy);
    }
    return done();
  }

  if (creep.memory.d && carryEnergy === 0) creep.memory.d = false;
  if (!creep.memory.d && (free === 0 || (carryEnergy > 0 && ctrl !== undefined && near(creep, ctrl, 3)))) {
    creep.memory.d = true;
  }

  if (!creep.memory.d) {
    const reserved = Boolean(supplyNode.filler && heldForBodies(supplyNode) >= supplyNode.bufferedEnergy);
    if (reserved || !takeEnergyAt(creep, supplyNode, 25).found) {
      if (carryEnergy > 0) creep.memory.d = true;
      else moveToward(creep, supplyNode, 2);
    }
    if (!creep.memory.d) return done();
  }

  if (ctrl) {
    if (!near(creep, ctrl, 3)) {
      moveToward(creep, controllerNode, 3);
    } else {
      deliveredTtl = markArrived(creep);
      const rc = creep.upgradeController(ctrl);
      if (rc === OK) {
        cp = upgradeCp(creep, Math.min(workParts * UPGRADE_POWER, ctrl.level === 8 ? 15 : Infinity), carryEnergy);
      }
    }
  }
  return done();
}

// =========================================================================
// 5. work — fused generalist (competes directly with specialized chain!)
// =========================================================================
export function scoreWork(body: BodyShape, distToBank: number, arrivalTtl: number): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0 || body.carry <= 0) return invalidScore("no ttl or WORK/CARRY");
  const rate = workmanCycleRate(body, Math.max(distToBank, 1)) * (arrivalTtl / CREEP_LIFE);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  return {
    ok: rate > energyEt,
    outputEt: rate,
    arrivalTtl,
    cpEt: Math.max(0, rate - energyEt),
    consumes: { energyEt, spawnPartsEt, cpuPerTick: INTENT_CPU + 0.05 },
    value: rate - energyEt,
    note: `workman ${body.work}W${body.carry}C @ d=${distToBank} => ${rate.toFixed(2)} e/t`
  };
}

export function runWork(
  sourceNode: WorldNode,
  spawnNode: WorldNode,
  controllerNode: WorldNode,
  creep: Creep
): Report<"energy" | "control"> {
  const c0 = nowCpu();
  let output = 0;
  let cp = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy" | "control"> => ({
    gave: [amount("energy", sourceNode.id, output), amount("control", controllerNode.id, cp)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const workParts = creep.getActiveBodyparts(WORK);
  const refills = spawnNode.refills;
  const hasRefills = Boolean(refills && refills.length > 0);
  const ctrl = controllerNode.controller;

  const tryUpgrade = (energy: number): number => {
    if (!ctrl || energy <= 0 || !near(creep, ctrl, 3)) return energy;
    if (creep.upgradeController(ctrl) === OK) {
      cp = Math.min(workParts * UPGRADE_POWER, energy, ctrl.level === 8 ? 15 : Infinity);
      return Math.max(0, energy - cp);
    }
    return energy;
  };
  const stepToDelivery = (expectedEnergy: number): void => {
    if (hasRefills) {
      if (creep.room.name !== spawnNode.room) {
        moveToward(creep, spawnNode, 1, roadMoveOpts(creep, 10, expectedEnergy));
      } else {
        const best = nearest(creep, refills!)!.item;
        if (!near(creep, best)) creep.moveTo(best, roadMoveOpts(creep, 10, expectedEnergy));
      }
      return;
    }
    if (ctrl && !near(creep, ctrl, 3)) {
      moveToward(creep, controllerNode, 3, roadMoveOpts(creep, 10, expectedEnergy));
    }
  };
  const stepToHarvest = (expectedEnergy: number): void => {
    const need = Math.max(1, cap - expectedEnergy);
    const bigPile = sourceNode.piles?.find(p => p.amount >= need);
    if (bigPile && creep.room.name === sourceNode.room) {
      if (!near(creep, bigPile)) creep.moveTo(bigPile, roadMoveOpts(creep, 10, expectedEnergy));
      return;
    }
    if (sourceNode.source && !near(creep, sourceNode.source)) {
      moveToward(creep, sourceNode, 1, roadMoveOpts(creep, 10, expectedEnergy));
    }
  };

  syncDelivery(creep);

  if (!creep.memory.d) {
    const piles = sourceNode.piles;
    if (piles && piles.length > 0) {
      const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
      const bigPile = piles.find(p => p.amount >= free);
      if (bigPile) {
        const took = moveOrPickup(creep, bigPile, roadMoveOpts(creep, 10, carried));
        if (took > 0) {
          const expected = Math.min(cap, carried + took);
          if (expected >= cap) {
            if (!hasRefills && ctrl && near(creep, ctrl, 3)) tryUpgrade(expected);
            else stepToDelivery(expected);
          } else if (sourceNode.source && near(creep, sourceNode.source)) {
            deliveredTtl = markArrived(creep);
            if (creep.harvest(sourceNode.source) === OK) {
              output = claimHarvest(sourceNode.source, workParts * HARVEST_POWER);
              const afterHarvest = Math.min(cap, expected + output);
              if (afterHarvest >= cap) stepToDelivery(afterHarvest);
            }
          } else {
            stepToHarvest(expected);
          }
        }
        return done();
      }
    }
    const src = sourceNode.source;
    if (src) {
      if (!near(creep, src)) {
        moveToward(creep, sourceNode, 1, roadMoveOpts(creep, 10, carried));
      } else {
        deliveredTtl = markArrived(creep);
        if (creep.harvest(src) === OK) {
          output = claimHarvest(src, workParts * HARVEST_POWER);
          const expected = Math.min(cap, carried + output);
          if (expected >= cap) {
            if (!hasRefills && ctrl && near(creep, ctrl, 3)) tryUpgrade(expected);
            else stepToDelivery(expected);
          }
        }
      }
    }
    return done();
  }

  if (hasRefills) {
    const { item: best, dist: bestD } = nearest(creep, refills!)!;
    if (creep.room.name !== spawnNode.room) {
      moveToward(creep, spawnNode, 1, roadMoveOpts(creep, 10, carried));
    } else if (bestD > 1) {
      creep.moveTo(best, roadMoveOpts(creep, 10, carried));
    } else if (creep.transfer(best, RESOURCE_ENERGY) === OK) {
      const transferred = Math.min(carried, best.store.getFreeCapacity(RESOURCE_ENERGY));
      const left = Math.max(0, carried - transferred);
      if (left === 0) {
        stepToHarvest(0);
      } else {
        const rest = refills!.filter(r => r !== best);
        if (rest.length > 0) {
          if (!rest.some(r => near(creep, r))) {
            creep.moveTo(nearest(creep, rest)!.item, roadMoveOpts(creep, 10, left));
          }
        } else if (ctrl) {
          if (near(creep, ctrl, 3)) {
            if (tryUpgrade(left) === 0) stepToHarvest(0);
          } else {
            moveToward(creep, controllerNode, 3, roadMoveOpts(creep, 10, left));
          }
        }
      }
    }
    return done();
  }

  if (ctrl) {
    if (!near(creep, ctrl, 3)) {
      moveToward(creep, controllerNode, 3, roadMoveOpts(creep, 10, carried));
    } else if (tryUpgrade(carried) === 0 && cp > 0) {
      stepToHarvest(0);
    }
  }
  return done();
}

// =========================================================================
// 6. build — turns energy at supplyNode into a standing structure!
// =========================================================================
export function scoreBuild(body: BodyShape, supplyDist: number, arrivalTtl: number, maxEnergyEt: number): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0 || body.carry <= 0) return invalidScore("no ttl or WORK/CARRY");
  const sustained = buildRate(body, supplyDist) * (arrivalTtl / CREEP_LIFE);
  const rate = Math.min(sustained, maxEnergyEt);
  const { energyEt: bodyEnergyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  return {
    ok: rate > 0,
    outputEt: rate,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt: rate + bodyEnergyEt, spawnPartsEt, cpuPerTick: INTENT_CPU + 0.05 },
    value: rate - bodyEnergyEt,
    note: `build ${body.work}W${body.carry}C @ d=${supplyDist} => ${rate.toFixed(1)} prog/t`
  };
}

export function runBuilding(
  supplyNode: WorldNode,
  site: ConstructionSite,
  at: string,
  creep: Creep
): Report<"progress"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"progress"> => ({
    gave: [amount("progress", at, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const workParts = creep.getActiveBodyparts(WORK);
  const inSiteRoom = creep.room.name === site.pos.roomName;
  const atSite = inSiteRoom && near(creep, site, 3);
  const siteBlocked =
    inSiteRoom &&
    isObstacle(site.structureType) &&
    creep.room.lookForAt(LOOK_CREEPS, site.pos.x, site.pos.y).length > 0;
  const buildRemaining = Math.max(0, site.progressTotal - site.progress);
  const supplyLowForSpawn = (draw: number): boolean => {
    const need = supplyNode.kind === "spawn" ? refillNeed(supplyNode) : 0;
    return need > 0 && (supplyNode.bufferedEnergy <= need || (draw > 0 && supplyNode.bufferedEnergy - draw < need));
  };
  const tryBuild = (avail: number): number => {
    if (!atSite || avail <= 0) return avail;
    deliveredTtl = markArrived(creep);
    if (siteBlocked) return avail;
    if (creep.build(site) === OK) {
      output = Math.min(workParts * BUILD_POWER, avail, buildRemaining);
      return Math.max(0, avail - output);
    }
    return avail;
  };
  const stepToSite = (expectedEnergy: number): void => {
    if (!atSite) moveToPos(creep, site, 3, roadMoveOpts(creep, 8, expectedEnergy));
  };
  const stepToSupply = (): void => {
    moveToSupply(creep, supplyNode, 25, cap);
  };

  syncDelivery(creep);

  if (!creep.memory.d) {
    if (creep.room.name !== supplyNode.room) {
      moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
      return done();
    }
    const freeCap = creep.store.getFreeCapacity(RESOURCE_ENERGY);
    const adj = adjacentEnergySource(creep, supplyNode, 25, freeCap);
    const draw = adj?.draw ?? 0;
    if (supplyLowForSpawn(draw)) {
      if (carried >= cap * 0.75) {
        creep.memory.d = true;
      } else {
        moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
        return done();
      }
    }
    if (!creep.memory.d) {
      const { found, took } = takeEnergyAt(creep, supplyNode, 25, roadMoveOpts(creep, 5, carried));
      if (found && draw > 0) supplyNode.bufferedEnergy = Math.max(0, supplyNode.bufferedEnergy - draw);
      const { source } = supplyNode;
      if (!found && source && !hasMinerNear(source)) {
        if (!near(creep, source)) moveToward(creep, supplyNode, 1, roadMoveOpts(creep, 10, carried));
        else if (creep.harvest(source) === OK) {
          const expected = carried + claimHarvest(source, workParts * HARVEST_POWER);
          if (expected >= cap) stepToSite(cap);
        }
      } else if (!found) {
        moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
      } else if (took > 0) {
        const expected = Math.min(cap, carried + took);
        if (expected >= cap) stepToSite(expected);
      }
      return done();
    }
  }

  if (!atSite) {
    stepToSite(carried);
    return done();
  }
  if (tryBuild(carried) === 0 && !siteBlocked && output > 0) stepToSupply();
  return done();
}

export function runUnload(
  target: Refill | StructureContainer | StructureStorage | StructureTerminal,
  creep: Creep
): number {
  const carried = creep.store[RESOURCE_ENERGY];
  if (carried <= 0) return 0;
  return moveOrTransfer(creep, target, carried, roadMoveOpts(creep, 8, carried), "check");
}

// =========================================================================
// 6b. repair — maintains standing roads before they decay away!
// =========================================================================
export function scoreRepair(body: BodyShape, supplyDist: number, arrivalTtl: number, maxEnergyEt: number): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0 || body.carry <= 0) return invalidScore("no ttl or WORK/CARRY");
  const cap = body.carry * 50;
  // REPAIR_POWER = 100 hits/tick, REPAIR_COST = 0.01 energy/hit => 1 energy/tick/WORK.
  const burnTicks = cap / Math.max(1, body.work);
  const loadedTicksPerTile = body.move > 0 ? Math.max(1, Math.ceil((body.work + body.carry) / body.move)) : 99;
  const emptyTicksPerTile = body.move > 0 ? Math.max(1, Math.ceil(body.work / body.move)) : 99;
  const cycle = burnTicks + Math.max(supplyDist, 0) * (loadedTicksPerTile + emptyTicksPerTile) + 1;
  const sustained = (cap / cycle) * (arrivalTtl / CREEP_LIFE);
  const rate = Math.min(sustained, maxEnergyEt);
  const { energyEt: bodyEnergyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  return {
    ok: rate > 0,
    outputEt: rate,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt: rate + bodyEnergyEt, spawnPartsEt, cpuPerTick: INTENT_CPU + 0.05 },
    value: rate - bodyEnergyEt,
    note: `repair ${body.work}W${body.carry}C @ d=${supplyDist} => ${rate.toFixed(1)} e/t`
  };
}

/** Ticks of work a worn container must hold before its repairer draws from it. */
const LARDER_TICKS = 10;

export function runRepair(
  supplyNode: WorldNode,
  target: StructureRoad | StructureContainer,
  creep: Creep
): Report<"upkeep"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"upkeep"> => ({
    gave: [amount("upkeep", supplyNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const workParts = creep.getActiveBodyparts(WORK);
  const targetPos = { x: target.pos.x, y: target.pos.y, room: target.pos.roomName };
  const atTarget = nodeRange(creep, targetPos) <= 3;
  const repairNeedEnergy = Math.ceil(Math.max(0, target.hitsMax - target.hits) / REPAIR_POWER);
  const tryRepair = (avail: number): number => {
    if (!atTarget || avail <= 0 || repairNeedEnergy <= 0) return avail;
    deliveredTtl = markArrived(creep);
    if (creep.repair(target) === OK) {
      output = Math.min(avail, workParts, repairNeedEnergy);
      return Math.max(0, avail - output);
    }
    return avail;
  };
  const larder =
    target.structureType === STRUCTURE_CONTAINER &&
    target.store[RESOURCE_ENERGY] >= Math.min(cap - carried, workParts * LARDER_TICKS) &&
    creep.room.name === targetPos.room &&
    nodeRange(creep, targetPos) <= nodeRange(creep, supplyNode)
      ? target
      : undefined;
  const stepToSupply = (): void => {
    if (larder) moveToward(creep, targetPos, 1, roadMoveOpts(creep, 5, 0));
    else moveToSupply(creep, supplyNode, 50, cap);
  };

  syncDelivery(creep);

  if (larder && carried <= workParts * 2) {
    const drawn =
      moveToward(creep, targetPos, 1, roadMoveOpts(creep, 5, carried)) &&
      creep.withdraw(larder, RESOURCE_ENERGY) === OK;
    tryRepair(drawn ? Math.min(cap, carried + larder.store[RESOURCE_ENERGY]) : carried);
    return done();
  }

  if (!creep.memory.d) {
    if (creep.room.name !== supplyNode.room) {
      moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
      return done();
    }
    const { found, took } = takeEnergyAt(creep, supplyNode, 50, roadMoveOpts(creep, 5, carried));
    if (!found) {
      if (carried > 0) creep.memory.d = true;
      else moveToward(creep, supplyNode, 2, roadMoveOpts(creep, 10, carried));
    } else if (took > 0) {
      const expected = Math.min(cap, carried + took);
      if (atTarget) {
        if (tryRepair(expected) === 0 && output > 0) stepToSupply();
      } else if (expected >= cap) {
        moveToward(creep, targetPos, 3, roadMoveOpts(creep, 8, expected));
      }
    }
    return done();
  }

  if (!moveToward(creep, targetPos, 3, roadMoveOpts(creep, 8, carried))) {
    return done();
  }
  let energy = carried;
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  if (free > 0 && carried <= workParts * 2 && repairNeedEnergy > carried) {
    const adj = adjacentEnergySource(creep, supplyNode, 1, free);
    if (adj) {
      const rc = "amount" in adj.target ? creep.pickup(adj.target) : creep.withdraw(adj.target, RESOURCE_ENERGY);
      if (rc === OK) {
        supplyNode.bufferedEnergy = Math.max(0, supplyNode.bufferedEnergy - adj.draw);
        energy = Math.min(cap, carried + adj.draw);
      }
    }
  }
  if (tryRepair(energy) === 0 && output > 0) stepToSupply();
  return done();
}

// =========================================================================
// 7. link — teleports energy between two standing links (0.97x output!)
// =========================================================================
export function scoreLink(flowEt: number, linkRange: number): OpScore {
  const r = Math.max(linkRange, 1);
  const capEt = 800 / r;
  const sent = Math.min(flowEt, capEt);
  // Real 3% Screeps transfer loss lives RIGHT on the output (zero shadow fee ledger!).
  const netOut = sent * 0.97;
  const cpuPerTick = INTENT_CPU / r + 0.01;
  return {
    ok: sent > 0,
    outputEt: netOut,
    cpEt: 0,
    consumes: { energyEt: sent - netOut, spawnPartsEt: 0, cpuPerTick },
    value: netOut,
    note: `link r=${r} cap=${capEt.toFixed(1)} e/t => ${netOut.toFixed(2)} e/t (3% loss)`
  };
}

let linkShotTick = -1;
const linkShotTargets = new Set<string>();
let linkInflowTick = -1;
const linkAddedEnergy = new Map<string, number>();

function noteLinkInflow(link: StructureLink | undefined, delta: number): void {
  if (!link?.id || delta <= 0 || typeof Game === "undefined" || Game.time === undefined) return;
  if (linkInflowTick !== Game.time) {
    linkInflowTick = Game.time;
    linkAddedEnergy.clear();
  }
  linkAddedEnergy.set(link.id, (linkAddedEnergy.get(link.id) ?? 0) + delta);
}

function linkCanFire(fromNode: WorldNode, toNode: WorldNode): number {
  const from = fromNode.link;
  const to = toNode.link;
  if (!from || !to || from.cooldown !== 0) return 0;
  const have = from.store[RESOURCE_ENERGY];
  const cap = from.store.getCapacity(RESOURCE_ENERGY) || 800;
  const pending =
    to.id && typeof Game !== "undefined" && linkInflowTick === Game.time ? linkAddedEnergy.get(to.id) ?? 0 : 0;
  const free = Math.max(0, to.store.getFreeCapacity(RESOURCE_ENERGY) - pending);
  // Electron-shell discipline: wait for a FULL 800e volley so every cooldown
  // and 0.2-CPU intent delivers max energy (776 net e / intent = 3,880 e/CPU!).
  // One source volley lands 776e in the core link. That counts as full there:
  // with an empty bank nothing would ever top up the last 24.
  const coreReady = fromNode.kind === "spawn" && have >= cap - Math.ceil(cap * 0.03) && free >= cap / 2;
  const minFree = fromNode.kind === "relay" ? RELAY_SHOT_MIN : 1;
  const relayReady = fromNode.kind === "relay" && have >= RELAY_SHOT_MIN;
  const fitsController =
    toNode.kind === "controller" &&
    have >= cap / 2 &&
    ((to.store[RESOURCE_ENERGY] === 0 && pending === 0) || (fromNode.kind !== "relay" && have <= free));
  if (
    free >= minFree &&
    (coreReady ||
      (have >= cap && (toNode.kind !== "controller" || free >= 400)) ||
      relayReady ||
      fitsController ||
      (free < cap && have >= free && free >= 400))
  ) {
    return Math.min(have, free);
  }
  return 0;
}

export function noteIncomingLinkShot(fromNode: WorldNode, toNode: WorldNode): void {
  if (linkShotTick !== Game.time) {
    linkShotTick = Game.time;
    linkShotTargets.clear();
  }
  if (
    (fromNode.kind === "relay" || (fromNode.kind === "spawn" && toNode.kind === "controller")) &&
    toNode.link &&
    linkCanFire(fromNode, toNode) > 0
  ) {
    linkShotTargets.add(toNode.link.id);
  }
}

function linkExpectingShot(link: StructureLink | undefined): boolean {
  return link !== undefined && linkShotTick === Game.time && linkShotTargets.has(link.id);
}

export function runLink(fromNode: WorldNode, toNode: WorldNode): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  const done = (): Report<"energy"> => ({ gave: [amount("energy", toNode.id, output)], cpu: nowCpu() - c0 });
  const sent = linkCanFire(fromNode, toNode);
  if (sent > 0 && fromNode.link!.transferEnergy(toNode.link!, sent) === OK) {
    output = sent - Math.ceil(sent * 0.03);
    noteLinkInflow(toNode.link, sent);
  }
  return done();
}

// =========================================================================
// 8. reserve — reserves an unowned controller node (doubles its sources 5->10 e/t!)
// =========================================================================
export function scoreReserve(body: OpsBodyShape, walkDist: number, numSources: number): OpScore {
  const claims = body.claim ?? 0;
  const arrivalTtl = Math.max(0, CLAIM_LIFE - walkDist);
  if (claims <= 0 || arrivalTtl <= 0 || numSources <= 0) return invalidScore("no CLAIM, no ttl, or no sources");
  const parts = opsPartCount(body);
  const cost = opsBodyCost(body);
  // Each creep with C CLAIM parts arrives with T ticks and banks C*T reservation ticks,
  // sustaining C*T game ticks -> amortized spawn rate = 1 / (C * T)!
  const sustainedTicks = claims * arrivalTtl;
  const energyEt = cost / sustainedTicks;
  const spawnPartsEt = parts / sustainedTicks;
  const upliftEt = numSources * 5; // neutral 5 e/t -> reserved 10 e/t per source
  const cpuPerTick = (INTENT_CPU + 0.05) / claims;
  return {
    ok: upliftEt > energyEt,
    outputEt: upliftEt,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: upliftEt - energyEt,
    note: `${claims}C -> +${upliftEt} e/t (${numSources} src) for ${energyEt.toFixed(2)} e/t`
  };
}

export function runReserve(controllerNode: WorldNode, creep: Creep): Report<"claim"> {
  const c0 = nowCpu();
  let output = 0;
  const done = (ttl?: number): Report<"claim"> => ({
    gave: [amount("claim", controllerNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl: ttl
  });
  const ctrl = controllerNode.controller;
  if (!ctrl || creep.room.name !== controllerNode.room || nodeRange(creep, controllerNode) > 1) {
    moveToward(creep, controllerNode, 1);
    return done();
  }
  const deliveredTtl = markArrived(creep);
  if (ctrl.reservation && ctrl.reservation.username === creep.owner?.username && ctrl.reservation.ticksToEnd >= 4996) {
    return done(deliveredTtl);
  }
  if (creep.reserveController(ctrl) === OK) {
    output = creep.getActiveBodyparts(CLAIM);
  }
  return done(deliveredTtl);
}

// =========================================================================
// 9. claim — takes an unowned controller, once
// =========================================================================
export function scoreClaim(body: OpsBodyShape, walkDist: number): OpScore {
  const born = scoreSpawn(body, walkDist);
  const ok = (body.claim ?? 0) > 0 && born.ok;
  return {
    ...born,
    ok,
    outputEt: ok ? 1 / Math.max(1, born.deliveryTicks ?? 1) : 0,
    consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: INTENT_CPU },
    note: `claim after ${born.deliveryTicks ?? 0}t`
  };
}

export function runClaim(controllerNode: WorldNode, creep: Creep): Report<"room"> {
  const c0 = nowCpu();
  const done = (rooms = 0, deliveredTtl?: number): Report<"room"> => ({
    gave: [amount("room", controllerNode.id, rooms)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  const ctrl = controllerNode.controller;
  if (!ctrl || creep.room.name !== controllerNode.room || nodeRange(creep, controllerNode) > 1) {
    moveToward(creep, controllerNode, 1);
    return done();
  }
  const first = !creep.memory.arrived;
  creep.memory.arrived = true;
  return done(creep.claimController(ctrl) === OK ? 1 : 0, first ? creep.ticksToLive ?? 0 : undefined);
}

export function runUnclaim(ctrl: StructureController | undefined, nodeId = `ctrl:${ctrl?.id ?? ""}`): boolean {
  if (!ctrl?.my || ctrl.unclaim() !== OK) return false;
  const known = Memory.opsWorld?.[nodeId];
  if (known) known.owned = false;
  return true;
}

// =========================================================================
// 11. scout — walks into rooms nobody sees
// =========================================================================
export function runScout(homeId: string, unseen: string[], creep: Creep): Report<"sight"> {
  const c0 = nowCpu();
  const { memory } = creep;
  let seen = 0;
  if (memory.look === creep.room.name) {
    memory.look = undefined;
    memory.arrived = true;
    seen = 1;
  }
  if (!memory.look || !unseen.includes(memory.look)) {
    const hops = (to: string): number => hopsBetween(creep.room.name, gateTo(to)?.room ?? to);
    memory.look = unseen.length > 0 ? unseen.reduce((best, r) => (hops(r) < hops(best) ? r : best)) : undefined;
  }
  const gate = memory.look && gateTo(memory.look);
  if (gate) {
    moveToward(creep, gate, 0);
    return { gave: [amount("sight", homeId, seen)], cpu: nowCpu() - c0 };
  }
  // With nothing left to see, off the exit and out of the way.
  const onDoor = doorsOf(creep.room.name).some(d => d.x === creep.pos.x && d.y === creep.pos.y);
  moveToward(creep, { x: 25, y: 25, room: memory.look ?? creep.room.name }, onDoor ? 0 : 20);
  return { gave: [amount("sight", homeId, seen)], cpu: nowCpu() - c0 };
}

// =========================================================================
// 11b. crossing — to found a room on another shard
// =========================================================================
export function runCrossing(to: string, creep: Creep): Report<"crew"> | null {
  const c0 = nowCpu();
  const gate = gateTo(to);
  if (!gate) return null;
  const through = !creep.memory.arrived && nodeRange(creep, gate) <= 1;
  if (through) creep.memory.arrived = true;
  moveToward(creep, gate, 0);
  return { gave: [amount("crew", to, through ? 1 : 0)], cpu: nowCpu() - c0 };
}

/** On the far side, before there is a spawn: digs at `source` and builds `site` with it. */
export function runPioneer(source: WorldNode, site: ConstructionSite | undefined, creep: Creep): void {
  syncDelivery(creep);
  if (creep.memory.d) {
    if (site) runBuilding(source, site, source.id, creep);
  } else if (!source.source || !near(creep, source.source)) moveToward(creep, source, 1);
  else creep.harvest(source.source);
}

// =========================================================================
// 12. defence — guards and towers
// =========================================================================
const SHOT = 10;

function blockStructures(room: Room, costs: CostMatrix): void {
  const blocks = (s: Structure): boolean => (OBSTACLE_OBJECT_TYPES as string[]).includes(s.structureType);
  for (const s of room.find(FIND_STRUCTURES).filter(blocks)) costs.set(s.pos.x, s.pos.y, 255);
}

function stepAway(creep: Creep, foes: RoomPosition[], gap = 6): void {
  const { room } = creep;
  const { path } = PathFinder.search(
    creep.pos,
    foes.map(pos => ({ pos, range: gap })),
    {
      flee: true,
      maxRooms: 1,
      plainCost: 1,
      swampCost: 5,
      roomCallback: () => {
        const costs = new PathFinder.CostMatrix();
        for (let i = 0; i < 50; i++)
          for (const [x, y] of [
            [0, i],
            [49, i],
            [i, 0],
            [i, 49]
          ])
            costs.set(x, y, 255);
        blockStructures(room, costs);
        for (const c of room.find(FIND_CREEPS)) costs.set(c.pos.x, c.pos.y, 255);
        return costs;
      }
    }
  );
  if (path.length > 0) creep.move(creep.pos.getDirectionTo(path[0]));
}

function waitingForPair(creep: Creep, room: string): boolean {
  const job = creep.memory.job;
  if (!job || !Game.creeps) return false;
  const peers = Object.values(Game.creeps).filter(c => c.memory.job === job && c.name !== creep.name);
  if (peers.length === 0 || peers.some(p => p.room.name === room)) return false;
  if ((creep.ticksToLive ?? 0) <= 200) return false;
  return !peers.every(
    p => !p.spawning && p.room.name === creep.room.name && range(creep.pos.x, creep.pos.y, p.pos.x, p.pos.y) <= 3
  );
}

function rallyForPair(creep: Creep, room: string): void {
  const [dir] = nextExitsToward(creep.room.name, room, true);
  const tiles = dir ? creep.room.find(dir) : [];
  if (tiles.length === 0) return;
  const gate = tiles[Math.floor(tiles.length / 2)];
  moveToward(creep, { x: gate.x, y: gate.y, room: creep.room.name }, 4, { reusePath: 4, maxRooms: 1 });
}

/** Shoots from range 3 and backs off from anything closer. */
export function runGuard(room: string, hostiles: Creep[], creep: Creep): Report<"damage"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  if (creep.room.name !== room) {
    if (waitingForPair(creep, room)) rallyForPair(creep, room);
    else moveToward(creep, { x: 25, y: 25, room }, 20);
  } else {
    if (!creep.memory.arrived) {
      creep.memory.arrived = true;
      deliveredTtl = creep.ticksToLive ?? 0;
    }
    const away = (h: Creep): number => range(creep.pos.x, creep.pos.y, h.pos.x, h.pos.y);
    const foes = hostiles.filter(h => away(h) <= 3).sort((a, b) => a.hits - b.hits);
    if (foes.length > 0) {
      if (creep.rangedAttack(foes[0]) === OK) output = SHOT * creep.getActiveBodyparts(RANGED_ATTACK);
      if (foes.some(h => away(h) < 3))
        stepAway(
          creep,
          foes.map(h => h.pos)
        );
    } else if (hostiles.length > 0) {
      const { x, y } = hostiles.reduce((best, h) => (away(h) < away(best) ? h : best)).pos;
      moveToward(creep, { x, y, room }, 3, { reusePath: 2 });
    } else {
      moveToward(creep, { x: 25, y: 25, room }, 20);
    }
  }
  return { gave: [amount("damage", room, output)], cpu: nowCpu() - c0, deliveredTtl };
}

export function runCoreBuster(room: string, at: { x: number; y: number }, creep: Creep): Report<"damage"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  if (creep.room.name !== room) {
    moveToward(creep, { x: at.x, y: at.y, room }, 1);
  } else {
    if (!creep.memory.arrived) {
      creep.memory.arrived = true;
      deliveredTtl = creep.ticksToLive ?? 0;
    }
    const core = creep.room
      .find(FIND_HOSTILE_STRUCTURES)
      .find(s => s.structureType === STRUCTURE_INVADER_CORE && ((s as StructureInvaderCore).level ?? 0) === 0);
    if (core) {
      if (range(creep.pos.x, creep.pos.y, core.pos.x, core.pos.y) <= 1) {
        if (creep.attack(core) === OK) output = ATTACK_HIT * creep.getActiveBodyparts(ATTACK);
      } else {
        moveToward(creep, { x: core.pos.x, y: core.pos.y, room }, 1, { reusePath: 4, maxRooms: 1 });
      }
    } else {
      moveToward(creep, { x: at.x, y: at.y, room }, 2, { reusePath: 4, maxRooms: 1 });
    }
  }
  return { gave: [amount("damage", room, output)], cpu: nowCpu() - c0, deliveredTtl };
}

/** Energy that lands beside a breaker each tick; the game rounds it down for each creep. */
export const salvageOf = (hits: number): number => Math.floor(hits * DISMANTLE_ENERGY);

export function scoreBreach(body: BodyShape): OpScore {
  const outputEt = body.work * DISMANTLE_HITS;
  return {
    ok: outputEt > 0,
    outputEt,
    cpEt: 0,
    consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: INTENT_CPU },
    value: outputEt,
    note: `${body.work}W breaks ${outputEt} hits a tick`
  };
}

export function runBreach(node: WorldNode, at: { x: number; y: number }, creep: Creep): Report<"damage" | "energy"> {
  const c0 = nowCpu();
  let hits = 0;
  let deliveredTtl: number | undefined;
  if (nodeRange(creep, { ...at, room: node.room }) > 1) {
    moveToward(creep, { ...at, room: node.room }, 1);
  } else {
    deliveredTtl = markArrived(creep);
    const wall = creep.room.lookForAt(LOOK_STRUCTURES, at.x, at.y).find(s => s.structureType === STRUCTURE_WALL);
    if (wall && creep.dismantle(wall) === OK) {
      hits = Math.min(wall.hits, creep.getActiveBodyparts(WORK) * DISMANTLE_HITS);
    }
  }
  return {
    gave: [amount("damage", node.id, hits), amount("energy", node.id, salvageOf(hits))],
    cpu: nowCpu() - c0,
    deliveredTtl
  };
}

/** Damage a tick that kills every keeper of `lairs` lairs as it comes out, one each every 300 ticks. */
export function scoreHunt(lairs: number): OpScore {
  const outputEt = (lairs * KEEPER_HITS) / SOURCE_REGEN_TICKS;
  return {
    ok: lairs > 0,
    outputEt,
    cpEt: 0,
    consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: 2 * INTENT_CPU },
    value: outputEt,
    note: `${lairs} lairs`
  };
}

function fighterOf(creep: Creep): FighterShape {
  const parts = (type: BodyPartConstant): number => creep.body.filter(p => p.type === type).length;
  return { work: 0, carry: 0, move: parts(MOVE), attack: parts(ATTACK), heal: parts(HEAL) };
}

/**
 * Takes on the nearest keeper once fit, and sees it through while it can win. It mends on the way there, out of reach of
 * them all. With no keeper out it waits beside the lair that is due next.
 */
const keeperOf = (den: Den, lair: StructureKeeperLair): Creep | undefined =>
  den.keepers.find(k => k.name === `Keeper${lair.id}`);

const dueIn = (den: Den, lair: StructureKeeperLair): number => (keeperOf(den, lair) ? 0 : lair.ticksToSpawn ?? 0);

/** The lair a hunter goes to, kept until its keeper is dead, whoever killed it: the next is then due later than this one was. */
function lairToHunt(den: Den, creep: Creep, body: FighterShape): StructureKeeperLair | undefined {
  const { lairs, hops } = den;
  const { memory } = creep;
  const bound = lairs.find(l => l.id === memory.lair);
  if (lairs.length === 0 || (bound && Game.time + dueIn(den, bound) <= Math.max(Game.time, memory.lairDue ?? 0))) {
    return bound;
  }
  const at = bound ?? creep.pos.findClosestByPath(lairs, { range: 1 }) ?? lairs[0];
  const due = lairs.map(l => dueIn(den, l));
  const next = nextLair(due, hops[lairs.indexOf(at)], hops, keeperDuel(body).ticks);
  memory.lair = lairs[next].id;
  memory.lairDue = Game.time + due[next];
  return lairs[next];
}

export function runHunting(room: string, den: Den | undefined, creep: Creep): Report<"damage"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const wounded = creep.hits < creep.hitsMax;
  if (roomRaided(room)) {
    if (wounded) creep.heal(creep);
    creep.memory.arrived = false;
    const homeRoom = creep.memory.opRoom;
    const spawn = homeRoom && homeRoom !== room ? Game.rooms[homeRoom]?.find(FIND_MY_SPAWNS)[0] : undefined;
    const retreat =
      homeRoom && homeRoom !== room
        ? spawn
          ? { x: spawn.pos.x, y: spawn.pos.y, room: homeRoom }
          : { x: 25, y: 25, room: homeRoom }
        : undefined;
    if (creep.room.name === room) {
      if (retreat) {
        moveToward(creep, retreat, 3);
      } else {
        const exit = creep.pos.findClosestByRange(FIND_EXIT);
        if (exit) creep.moveTo(exit, { maxRooms: 2 });
      }
    } else if (
      retreat &&
      (creep.room.name !== retreat.room || Math.min(creep.pos.x, creep.pos.y, 49 - creep.pos.x, 49 - creep.pos.y) < 4)
    ) {
      moveToward(creep, retreat, 3);
    }
    return { gave: [amount("damage", room, 0)], cpu: nowCpu() - c0 };
  }
  if (creep.room.name !== room || !den) {
    if (wounded) creep.heal(creep);
    moveToward(creep, { x: 25, y: 25, room }, 20);
  } else {
    if (!creep.memory.arrived) {
      creep.memory.arrived = true;
      deliveredTtl = creep.ticksToLive ?? 0;
    }
    const away = (o: { pos: RoomPosition }): number => range(creep.pos.x, creep.pos.y, o.pos.x, o.pos.y);
    const closer = (best: Creep | undefined, k: Creep): Creep => (best && away(best) <= away(k) ? best : k);
    const guards = new Set(den.lairs.map(l => `Keeper${l.id}`));
    const prey = den.keepers.filter(k => guards.has(k.name)).reduce(closer, undefined);
    const body = fighterOf(creep);
    const hurt = creep.hitsMax - creep.hits;
    const fit = fitToHunt(body, hurt);
    const engaged =
      prey &&
      away(prey) <= 3 &&
      keeperDuel(body, { hurt, foe: prey.hits, gap: Math.max(0, away(prey) - 1) }).lost < Infinity;
    if (prey && engaged && away(prey) <= 1) {
      const blow = ATTACK_HIT * creep.getActiveBodyparts(ATTACK);
      const strikes = prey.getActiveBodyparts(ATTACK) > 0 ? 2 : 1;
      if (creep.attack(prey) === OK) output = Math.min(prey.hits, strikes * blow);
      creep.memory.lair = den.lairs.find(l => keeperOf(den, l) === prey)?.id;
      creep.memory.lairDue = Game.time;
      creep.move(creep.pos.getDirectionTo(prey));
    } else {
      if (wounded) creep.heal(creep);
      const reach = den.keepers.filter(k => away(k) <= 3);
      if (!engaged && !fit && reach.length > 0) {
        stepAway(
          creep,
          reach.map(k => k.pos)
        );
      } else {
        const close = prey && away(prey) <= 4 ? prey : undefined;
        const lair = close ? undefined : lairToHunt(den, creep, body);
        const next = close ?? (lair && keeperOf(den, lair)) ?? lair;
        const gap = close && !engaged && !fit ? 4 : 1;
        if (next) moveToward(creep, { x: next.pos.x, y: next.pos.y, room }, gap, { reusePath: 3, maxRooms: 1 });
      }
    }
  }
  return { gave: [amount("damage", room, output)], cpu: nowCpu() - c0, deliveredTtl };
}

/** Out of the reach of the keepers of this room, healing nothing and doing no work. */
export function runFromKeepers(creep: Creep): void {
  const peril = perilIn(creep.room.name);
  if (peril) stepAway(creep, peril.from, KEEPER_REACH + 1);
}

/** From here on a raider's nearness makes a tile dearer, up to this much beside it. */
const RAIDER_BERTH = 6;
const RAIDER_COST = 60;

/** Off to the nearest room without a raid, round the raiders, to wait there clear of the border. */
export function runEvacuation(creep: Creep): void {
  const { room, pos } = creep;
  creep.memory.arrived = false;
  if (!roomRaided(room.name)) {
    if (Math.min(pos.x, pos.y, 49 - pos.x, 49 - pos.y) < 4) stepOffBorder(creep, { reusePath: 0 });
    return;
  }
  const shut = (name: string): boolean => isClosed(name) || isGuarded(name) || roomRaided(name);
  const ways = Object.entries(Game.map.describeExits(room.name) ?? {});
  const open = ways.filter(([, name]) => name && !shut(name));
  const exits = open.reduce<RoomPosition[]>((all, [dir]) => all.concat(room.find(Number(dir) as ExitConstant)), []);
  const foes = raidersIn(room.name).map(c => c.pos);
  const { path } = PathFinder.search(
    pos,
    (exits.length > 0 ? exits : room.find(FIND_EXIT)).map(exit => ({ pos: exit, range: 0 })),
    {
      maxRooms: 1,
      plainCost: 2,
      swampCost: 10,
      roomCallback: () => {
        const costs = new PathFinder.CostMatrix();
        const terrain = room.getTerrain();
        for (const foe of foes)
          for (let x = Math.max(0, foe.x - RAIDER_BERTH); x <= Math.min(49, foe.x + RAIDER_BERTH); x++)
            for (let y = Math.max(0, foe.y - RAIDER_BERTH); y <= Math.min(49, foe.y + RAIDER_BERTH); y++) {
              if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
              const cost = Math.ceil((RAIDER_COST * (RAIDER_BERTH + 1 - range(x, y, foe.x, foe.y))) / RAIDER_BERTH);
              costs.set(x, y, Math.max(costs.get(x, y), cost));
            }
        blockStructures(room, costs);
        return costs;
      }
    }
  );
  if (path.length > 0) creep.move(pos.getDirectionTo(path[0]));
}

/** Out of a raided room, and off its border. */
export function runRetreat(home: WorldNode, raided: string, creep: Creep): void {
  const { x, y } = creep.pos;
  creep.memory.arrived = false;
  if (creep.room.name === raided || Math.min(x, y, 49 - x, 49 - y) < 4) moveToward(creep, home, 3);
}

/** Damage of one tower shot at a distance. */
export function towerPower(dist: number): number {
  return Math.floor(TOWER_POWER_ATTACK * towerReach(dist));
}

/** Ticks without a new low in a raid's hits, all told, before the towers aim another way. */
export const STALL = 12;
interface Fight {
  seen: number;
  least: number;
  since: number;
  began: number;
  scan: boolean;
}
const fights = new Map<string, Fight>();

function followFight(room: string, hostiles: Creep[]): Fight {
  const now = Game.time;
  const hits = hostiles.reduce((n, h) => n + h.hits, 0);
  let fight = fights.get(room);
  if (!fight || now - fight.seen > 1) fight = { seen: now, least: Infinity, since: now, began: now, scan: true };
  if (hits < fight.least) Object.assign(fight, { least: hits, since: now });
  else if (now - fight.since >= STALL) Object.assign(fight, { least: hits, since: now, began: now, scan: !fight.scan });
  fight.seen = now;
  fights.set(room, fight);
  return fight;
}

/** All at the hostile they hurt most, unless it is healed faster than that. */
function focusFire(towers: StructureTower[], hostiles: Creep[]): Creep[] {
  const hurt = (h: Creep): number => {
    const dealt = towers.reduce((n, t) => n + towerPower(range(t.pos.x, t.pos.y, h.pos.x, h.pos.y)), 0);
    const healed = hostiles
      .filter(o => range(o.pos.x, o.pos.y, h.pos.x, h.pos.y) <= 1)
      .reduce((n, o) => n + HEAL_POWER * o.getActiveBodyparts(HEAL), 0);
    return dealt - healed;
  };
  return hostiles
    .map(h => ({ h, worth: hurt(h) }))
    .filter(t => t.worth > 0)
    .sort((a, b) => b.worth - a.worth || a.h.hits - b.h.hits)
    .slice(0, 1)
    .map(t => t.h);
}

const healsOf = (h: Creep): number =>
  h.body.reduce((n, p) => n + (p.type === HEAL && p.hits > 0 ? HEAL_POWER * (boostOf(p).heal ?? 1) : 0), 0);

function healedNow(hostiles: Creep[]): Map<string, number> {
  const got = new Map<string, number>();
  for (const h of hostiles) {
    const inReach = hostiles
      .map(c => ({ c, away: range(h.pos.x, h.pos.y, c.pos.x, c.pos.y) }))
      .filter(x => x.away <= 3);
    const heal = healsOf(h);
    if (inReach.length === 0 || heal === 0) continue;
    const patient = inReach.reduce((best, x) => (x.c.hitsMax - x.c.hits > best.c.hitsMax - best.c.hits ? x : best));
    const amt = patient.away <= 1 ? heal : Math.floor(heal / 3);
    got.set(patient.c.id, (got.get(patient.c.id) ?? 0) + amt);
  }
  return got;
}

function splitFire(towers: StructureTower[], hostiles: Creep[]): Creep[] {
  const healed = healedNow(hostiles);
  const dmg = (h: Creep): number =>
    towers.reduce((n, t) => n + towerPower(range(t.pos.x, t.pos.y, h.pos.x, h.pos.y)), 0);
  const open = hostiles
    .filter(h => (healed.get(h.id) ?? 0) === 0)
    .sort((a, b) => a.hits - b.hits || (a.id < b.id ? -1 : 1));
  if (open.length > 0) return open;
  return [...hostiles]
    .sort((a, b) => dmg(b) - (healed.get(b.id) ?? 0) - (dmg(a) - (healed.get(a.id) ?? 0)))
    .slice(0, 1);
}

/** Hits a creep loses to `dealt`: boosted TOUGH lets only a part of it through. */
function hitsLost(h: Creep, dealt: number): number {
  let left = dealt;
  let lost = 0;
  for (const p of h.body) {
    const share = p.type === TOUGH ? boostOf(p).damage ?? 1 : 1;
    const bite = Math.min(p.hits, left * share);
    lost += bite;
    left -= bite / share;
  }
  return lost;
}

/** Each healer covers one target a tick, so each tick has that many targets fewer, down to one. */
function scanWidths(targets: number, healers: number): number[] {
  return targets <= 1 ? [1] : [targets, ...scanWidths(targets - healers, healers)];
}

/** Those worst off, whom the healers passed over, ever fewer of them. */
function scanFire(towers: StructureTower[], hostiles: Creep[], healers: number, beat: number): Creep[] {
  const widths = scanWidths(Math.min(towers.length, hostiles.length), healers);
  return hostiles
    .map(h => ({
      h,
      hurt: h.hitsMax - h.hits,
      lost: hitsLost(
        h,
        towers.reduce((n, t) => n + towerPower(range(t.pos.x, t.pos.y, h.pos.x, h.pos.y)), 0)
      )
    }))
    .sort((a, b) => b.hurt - a.hurt || b.lost - a.lost)
    .slice(0, widths[beat % widths.length])
    .map(t => t.h);
}

/** An invader healer with nobody hurt and no fighter to follow gives up, so once alone they are left to it. */
const givesUp = (hostiles: Creep[], healers: number): boolean =>
  healers === hostiles.length && hostiles.every(h => h.owner.username === "Invader");

/** A raid that heals more than the towers do from afar is scanned. All other fire is focused, and so is a stalled scan. */
export function runTowers(
  room: string,
  towers: StructureTower[],
  hostiles: Creep[],
  worn: Worn[] = []
): Report<"damage" | "upkeep"> {
  const c0 = nowCpu();
  let output = 0;
  const mended = hostiles.length === 0 ? mendWithTower(worn, towers) : 0;
  const loaded = towers.filter(t => t.store[RESOURCE_ENERGY] >= TOWER_ENERGY_COST);
  const healers = hostiles.filter(h => h.getActiveBodyparts(HEAL) > 0).length;
  if (loaded.length > 0 && hostiles.length > 0 && !givesUp(hostiles, healers)) {
    const fight = followFight(room, hostiles);
    const healing = hostiles.reduce((n, h) => n + healsOf(h), 0);
    const scans = healers > 0 && healing >= loaded.length * towerPower(TOWER_FALLOFF_RANGE);
    const targets =
      scans && fight.scan
        ? loaded.length === 1 ||
          (healers === 1 &&
            !hostiles.some(
              h =>
                hitsLost(
                  h,
                  loaded.reduce((n, t) => n + towerPower(range(t.pos.x, t.pos.y, h.pos.x, h.pos.y)), 0)
                ) > healing
            ))
          ? splitFire(loaded, hostiles)
          : scanFire(loaded, hostiles, healers, Game.time - fight.began)
        : focusFire(loaded, hostiles);
    loaded.forEach((t, i) => {
      const target = targets[i % targets.length];
      if (target && t.attack(target) === OK) {
        output += towerPower(range(t.pos.x, t.pos.y, target.pos.x, target.pos.y));
      }
    });
  }
  return {
    gave: [amount("damage", room, output), amount("upkeep", room, mended / REPAIR_POWER)],
    cpu: nowCpu() - c0
  };
}

// =========================================================================
// Hub/storage link keeper — parked at spawn/storage with a paired hub link:
//   1. Refills spawn/extensions FIRST (heartbeat safety).
//   2. Feeds spawn.link from storage/container when controllerLink needs energy
//      (so link:spawn->ctrl replaces the bridge hauler!).
//   3. Drains spawn.link into storage/container by default so incoming links never block.
// =========================================================================
export function runHubKeeper(hubNode: WorldNode, ctrlNode: WorldNode | undefined, creep: Creep): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", hubNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  if (creep.room.name !== hubNode.room) {
    moveToward(creep, hubNode, 2);
    return done();
  }
  if (!creep.memory.arrived && nodeRange(creep, hubNode) <= 2) {
    deliveredTtl = markArrived(creep);
  }

  const carried = creep.store[RESOURCE_ENERGY];
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const link = hubNode.link;
  const store =
    hubNode.stores?.find(s => s.structureType === STRUCTURE_STORAGE) ??
    hubNode.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
  // A live filler owns the extensions.
  const refills = hubNode.filler ? hubNode.refills?.filter(r => r.structureType === STRUCTURE_SPAWN) : hubNode.refills;

  // 1. Always keep spawn & extensions topped off.
  if (refills && refills.length > 0) {
    if (carried > 0) {
      output = moveOrTransfer(creep, nearest(creep, refills)!.item, carried, { reusePath: 4 }, "after");
    } else if (!takeEnergyAt(creep, hubNode, 1).found) {
      moveToward(creep, hubNode, 1);
    }
    return done();
  }

  const ctrlLinkNeeds = Boolean(link && ctrlNode?.link && ctrlNode.link.store.getFreeCapacity(RESOURCE_ENERGY) >= 400);

  const holdAtHub = (): void => {
    if (nodeRange(creep, hubNode) > 2) moveToward(creep, hubNode, 2, { reusePath: 4 });
    else stepOffExit(creep, hubNode, { reusePath: 4 });
  };

  // 2. Demand mode: feed hub link from storage/container to shoot to controllerLink.
  //    Do NOT fall through to drain mode when link is full — wait for runLink to fire!
  // With a filler alive the bank keeps what the extensions still need.
  const reserved = hubNode.filler ? heldForBodies(hubNode) : 0;
  if (ctrlLinkNeeds && link && store && store.store[RESOURCE_ENERGY] > reserved) {
    if (link.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
      holdAtHub();
      return done();
    }
    if (carried > 0) {
      output = moveOrTransfer(creep, link, carried, { reusePath: 4 }, "after");
    } else if (store.store[RESOURCE_ENERGY] > 0) {
      moveOrWithdraw(creep, store, 4);
    } else {
      holdAtHub();
    }
    return done();
  }

  // 3. Default drain mode: keep hub link empty into storage/container so incoming links never block.
  if (link && store) {
    if (carried > 0) {
      output = moveOrTransfer(creep, store, carried, { reusePath: 4 }, "after");
    } else if (link.store[RESOURCE_ENERGY] > 0 && free > 0) {
      moveOrWithdraw(creep, link, 4);
    } else {
      holdAtHub();
    }
    return done();
  }

  return runHauling(hubNode, hubNode, creep);
}

// =========================================================================
// 9. fill — the extension filler. Fixed circuit: bank -> out along a sac -> back.
// ==================================================================}

// =========================================================================
// 10. teller
const STEPS: Record<string, DirectionConstant> = {
  "0,-1": 1,
  "1,-1": 2,
  "1,0": 3,
  "1,1": 4,
  "0,1": 5,
  "-1,1": 6,
  "-1,0": 7,
  "-1,-1": 8
};

function tileBlocked(room: Room, x: number, y: number, blocked: Set<number>): boolean {
  if (blocked.has(x * 50 + y)) return true;
  return room
    .lookForAt(LOOK_CREEPS, x, y)
    .some(c => c.my && (c.getActiveBodyparts(MOVE) === 0 || (Boolean(c.memory.arrived) && isMineJob(c.memory.job))));
}

/** The sac whose path leads home from here, if every tile of the way is open. */
function openLaneHome(creep: Creep, sacs: Sac[], blocked: Set<number>): Sac | undefined {
  return sacs.find(s => {
    const here = s.path.findIndex(t => t.x === creep.pos.x && t.y === creep.pos.y);
    return here > 0 && s.path.slice(0, here).every(t => !tileBlocked(creep.room, t.x, t.y, blocked));
  });
}

/** One step along the sac path toward `path[goal]`; pathfinds only when off it. */
function followPath(
  creep: Creep,
  sac: Sac,
  goal: number,
  blocked: Set<number>,
  room: string,
  fallback?: { x: number; y: number; room: string }
): void {
  const here = sac.path.findIndex(t => t.x === creep.pos.x && t.y === creep.pos.y);
  if (here === goal) return;
  if (here >= 0) {
    const next = sac.path[here + Math.sign(goal - here)];
    if (!tileBlocked(creep.room, next.x, next.y, blocked)) {
      creep.move(STEPS[`${next.x - creep.pos.x},${next.y - creep.pos.y}`]);
      return;
    }
  }
  if (fallback) {
    moveToward(creep, fallback, 1, { reusePath: 5 });
    return;
  }
  // Off the circuit: rejoin it at the bank end.
  const isObstacleAt = (t: { x: number; y: number }): boolean =>
    blocked.has(t.x * 50 + t.y) ||
    creep.room.lookForAt(LOOK_STRUCTURES, t.x, t.y).some(s => isObstacle(s.structureType));
  let join = here < 0 ? 0 : goal;
  if (here < 0) {
    const step = goal >= join ? 1 : -1;
    while (join !== goal && isObstacleAt(sac.path[join])) join += step;
  }
  if (isObstacleAt(sac.path[join])) return;
  creep.moveTo(new RoomPosition(sac.path[join].x, sac.path[join].y, room), { reusePath: 5 });
}

interface FillerPeer {
  x: number;
  y: number;
  energy: number;
  slot?: number;
  toSpawn?: boolean;
  /** Still taking energy on, not yet bringing it out. */
  loading?: boolean;
  hasRoom?: boolean;
}

/** Head for the next refill: the spawn, then sac by sac from the mouth out, then strays. */
function walkToRefill(
  creep: Creep,
  hub: WorldNode,
  sacs: Sac[],
  blocked: Set<number>,
  needy: Refill[],
  slot: number,
  peers: FillerPeer[]
): void {
  const hasExt = needy.some(r => r.structureType === STRUCTURE_EXTENSION);
  const spawn = needy.find(
    r => r.structureType === STRUCTURE_SPAWN && (!hasExt || r.store.getFreeCapacity(RESOURCE_ENERGY) >= 50)
  );
  if (spawn) {
    const spawnDist = (x: number, y: number, toSpawn: boolean): number => {
      if (!toSpawn) {
        for (const s of sacs) {
          const idx = s.path.findIndex(t => t.x === x && t.y === y);
          if (idx > 0) return idx + range(s.path[0].x, s.path[0].y, spawn.pos.x, spawn.pos.y);
        }
      }
      return range(x, y, spawn.pos.x, spawn.pos.y);
    };
    const myCommitted = Boolean(creep.memory.toSpawn);
    const myD = spawnDist(creep.pos.x, creep.pos.y, myCommitted);
    const peerCloser = peers.some(p => {
      if (p.energy <= 0) return false;
      const peerCommitted = Boolean(p.toSpawn);
      const pd = spawnDist(p.x, p.y, peerCommitted);
      if (pd !== myD) return pd < myD;
      if (peerCommitted !== myCommitted) return peerCommitted;
      return (p.slot ?? Infinity) < slot;
    });
    if (!peerCloser) {
      // Out on a spine, come back down it first. Once the leg to the spawn has
      // started it is kept, or a route over another sac's path would flip it back.
      const out = creep.memory.toSpawn ? undefined : openLaneHome(creep, sacs, blocked);
      if (out) followPath(creep, out, 0, blocked, hub.room, { x: spawn.pos.x, y: spawn.pos.y, room: hub.room });
      else {
        creep.memory.toSpawn = true;
        creep.moveTo(spawn, { reusePath: 5 });
      }
      return;
    }
  }
  creep.memory.toSpawn = false;
  const byTile = new Map(needy.map(r => [r.pos.x * 50 + r.pos.y, r]));
  const peerBusyAt = (t: { x: number; y: number }): boolean =>
    peers.some(p => p.energy > 0 && range(p.x, p.y, t.x, t.y) <= 1);
  let unreachable: Set<Refill> | undefined;
  const tryMoveRefill = (target: Refill): boolean => {
    if (typeof creep.pos.findPathTo !== "function") {
      return creep.moveTo(target, { range: 1, maxRooms: 1, reusePath: 1 }) !== ERR_NO_PATH;
    }
    const path = creep.pos.findPathTo(target, { range: 1, maxRooms: 1 });
    if (path.length === 0) return false;
    const end = path[path.length - 1];
    if (range(end.x, end.y, target.pos.x, target.pos.y) > 1) return false;
    return creep.moveTo(target, { range: 1, maxRooms: 1, reusePath: 1 }) !== ERR_NO_PATH;
  };
  for (const allowBusy of [false, true]) {
    for (let k = 0; k < sacs.length; k++) {
      const sac = sacs[(k + slot) % sacs.length];
      for (const t of sac.extensions) {
        const ext = byTile.get(t.x * 50 + t.y);
        if (!ext || unreachable?.has(ext) || (!allowBusy && peerBusyAt(t))) continue;
        const goal = sac.path.findIndex(p => range(p.x, p.y, t.x, t.y) <= 1);
        const open = goal >= 0 && sac.path.slice(0, goal + 1).every(p => !tileBlocked(creep.room, p.x, p.y, blocked));
        if (open) {
          followPath(creep, sac, goal, blocked, hub.room);
          return;
        }
        if (tryMoveRefill(ext)) return;
        if (!unreachable) unreachable = new Set();
        unreachable.add(ext);
      }
    }
  }
  const candidates = unreachable ? needy.filter(r => !unreachable!.has(r)) : needy;
  if (candidates.length === 0) return;
  const activePeers = peers.filter(p => p.energy > 0);
  const unclaimed =
    activePeers.length > 0
      ? candidates.filter(r => {
          const myD = range(creep.pos.x, creep.pos.y, r.pos.x, r.pos.y);
          return !activePeers.some(p => range(p.x, p.y, r.pos.x, r.pos.y) < myD);
        })
      : candidates;
  const best = nearest(creep, unclaimed)?.item ?? nearest(creep, candidates)?.item ?? candidates[0];
  if (!tryMoveRefill(best)) {
    const restUnclaimed = unclaimed.filter(r => r !== best);
    const restAll = candidates.filter(r => r !== best);
    const reachable =
      (restUnclaimed.length > 0 ? creep.pos.findClosestByPath(restUnclaimed) : null) ??
      (restAll.length > 0 ? creep.pos.findClosestByPath(restAll) : null);
    if (reachable) creep.moveTo(reachable, { reusePath: 5 });
  }
}

/** What the filler draws on: the storage, else the bank tile. While a storage
 * site blocks that tile there is no bank, and it takes what lies by the spawn. */
function fillerSupply(hub: WorldNode, creep: Creep) {
  const bank = hub.bank;
  const storage = storageOf(hub);
  const onBank = (p: { pos: RoomPosition }): boolean => !bank || (p.pos.x === bank.x && p.pos.y === bank.y);
  const closest = <T extends { pos: RoomPosition }>(items: T[]): T | undefined =>
    items.sort((a, b) => creep.pos.getRangeTo(a.pos) - creep.pos.getRangeTo(b.pos))[0];
  const bankPile = storage ? undefined : closest((hub.piles ?? []).filter(p => onBank(p) && p.amount > 0));
  const bankStore =
    storage && storage.store[RESOURCE_ENERGY] > 0
      ? storage
      : closest((hub.stores ?? []).filter(s => onBank(s) && s.store[RESOURCE_ENERGY] > 0));
  const fallbackPile =
    !storage && !bankPile && !bankStore ? closest((hub.piles ?? []).filter(p => p.amount > 0)) : undefined;
  const fallbackStore =
    !storage && !bankPile && !bankStore && !fallbackPile
      ? closest((hub.stores ?? []).filter(s => s.store[RESOURCE_ENERGY] > 0))
      : undefined;
  const pile = bankPile ?? fallbackPile;
  const store = bankStore ?? fallbackStore;
  const at: { x: number; y: number } =
    storage?.pos ?? fallbackPile?.pos ?? fallbackStore?.pos ?? bank ?? pile?.pos ?? store?.pos ?? hub;
  return { pile, store, at };
}

export function runFilling(
  hub: WorldNode,
  sacs: Sac[],
  blocked: Set<number>,
  creep: Creep,
  slot = 0,
  peers: FillerPeer[] = []
): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", hub.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  if (creep.room.name !== hub.room) {
    moveToward(creep, hub, 2);
    return done();
  }
  const { pile, store, at } = fillerSupply(hub, creep);

  const carried = creep.store[RESOURCE_ENERGY];
  const cap = creep.store.getCapacity(RESOURCE_ENERGY);
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const needy = hub.refills ?? [];
  const need = refillNeed(hub);
  const minLoad = Math.min(cap, Math.max(50, Math.ceil(cap / 2)));
  const urgentSpawn = needy.some(
    r => r.structureType === STRUCTURE_SPAWN && r.store.getFreeCapacity(RESOURCE_ENERGY) >= 50
  );

  if (carried === 0) creep.memory.d = false;
  if (
    free === 0 ||
    (need > 0 && (carried >= need || (!pile && !store && (carried >= minLoad || (urgentSpawn && carried >= 50)))))
  ) {
    creep.memory.d = true;
  }

  const atBank = range(creep.pos.x, creep.pos.y, at.x, at.y) <= 1;
  if (atBank) deliveredTtl = markArrived(creep);

  /** Another filler still loads from a bank with too little for both: take a free tile there or stay, or the two trade places for good. */
  const waitForBank = (): boolean => {
    const scarce = (pile?.amount ?? 0) + (store?.store[RESOURCE_ENERGY] ?? 0) < cap;
    const taken = peers.some(
      p =>
        p.hasRoom &&
        (needy.length === 0 || p.loading) &&
        range(p.x, p.y, at.x, at.y) <= 1 &&
        range(p.x, p.y, creep.pos.x, creep.pos.y) <= 1
    );
    if (!scarce || !taken) return false;
    const terrain = creep.room.getTerrain();
    for (let x = at.x - 1; x <= at.x + 1; x++) {
      for (let y = at.y - 1; y <= at.y + 1; y++) {
        if (range(x, y, creep.pos.x, creep.pos.y) > 1 || terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
        if (blocked.has(x * 50 + y) || creep.room.lookForAt(LOOK_CREEPS, x, y).length > 0) continue;
        creep.move(creep.pos.getDirectionTo(x, y));
        return true;
      }
    }
    return true;
  };

  const goHome = (): void => {
    if (atBank || waitForBank()) return;
    const homeTarget = { x: at.x, y: at.y, room: hub.room };
    const sac = openLaneHome(creep, sacs, blocked);
    if (sac) followPath(creep, sac, 0, blocked, hub.room, homeTarget);
    else moveToward(creep, homeTarget, 1);
  };

  const ttl = creep.ticksToLive ?? CREEP_LIFE_TIME;
  let retireEmpty = ttl <= 2;
  let flushDepositAfterTransfer: { pos: RoomPosition } | undefined;
  if (ttl <= 54) {
    const storage = storageOf(hub);
    const bankPos = hub.bank;
    const deposit =
      storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0
        ? storage
        : hub.stores?.find(
            s =>
              (!bankPos || (s.pos.x === bankPos.x && s.pos.y === bankPos.y)) &&
              s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
          );
    const depositPos = deposit?.pos ?? at;
    const distToDeposit = range(creep.pos.x, creep.pos.y, depositPos.x, depositPos.y);
    const idleThreshold = Math.max(10, distToDeposit + 4);
    const hasAdjNeedy = needy.some(r => near(creep, r));
    const minNeedyDist = needy.reduce(
      (min, r) => Math.min(min, range(creep.pos.x, creep.pos.y, r.pos.x, r.pos.y)),
      Infinity
    );
    const noNeedyReachable = needy.length > 0 && minNeedyDist > Math.max(1, ttl - 1);
    const lowTtlForLoad = needy.length > 0 && ttl <= distToDeposit + Math.max(0, minNeedyDist - 1) * 2 + 2;
    const mustReturn = Boolean(deposit) && carried > 0 && ttl <= distToDeposit + 4;
    retireEmpty =
      ttl <= 2 ||
      (needy.length === 0 && ttl <= idleThreshold) ||
      (carried === 0 && (noNeedyReachable || lowTtlForLoad));
    const flushToDeposit =
      Boolean(deposit) &&
      carried > 0 &&
      ((needy.length === 0 && ttl <= idleThreshold) || noNeedyReachable || (mustReturn && !hasAdjNeedy));
    if (mustReturn && hasAdjNeedy) flushDepositAfterTransfer = deposit;
    if (flushToDeposit) {
      creep.memory.toSpawn = false;
      creep.memory.d = false;
      if (near(creep, deposit!)) creep.transfer(deposit!, RESOURCE_ENERGY);
      else if (!atBank && range(deposit!.pos.x, deposit!.pos.y, at.x, at.y) <= 1) goHome();
      else moveToward(creep, { x: deposit!.pos.x, y: deposit!.pos.y, room: hub.room }, 1);
      return done();
    }
    if (ttl <= 2 && carried > 0 && deposit && near(creep, deposit)) {
      const adj = needy.find(r => near(creep, r));
      const adjFree = adj?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
      if (
        (ttl <= 1 && adjFree < carried) ||
        (ttl === 2 && needy.every(r => range(creep.pos.x, creep.pos.y, r.pos.x, r.pos.y) > ttl))
      ) {
        creep.memory.toSpawn = false;
        creep.transfer(deposit, RESOURCE_ENERGY);
        return done();
      }
    }
  }
  if (retireEmpty && carried === 0) {
    creep.memory.retired = true;
    creep.memory.toSpawn = false;
    stepOffExit(creep, hub, { reusePath: 4 });
    return done();
  }

  // Loading; an idle filler also tops up here unless retiring.
  if (!retireEmpty && (!creep.memory.d || (needy.length === 0 && free > 0 && (pile || store)))) {
    creep.memory.toSpawn = false;
    let took = 0;
    let depleted = false;
    if (!atBank) goHome();
    else if (pile && near(creep, pile)) {
      if (creep.pickup(pile) === OK) {
        took = Math.min(free, pile.amount);
        depleted = pile.amount <= free && !store;
      }
    } else if (store && near(creep, store)) {
      if (creep.withdraw(store, RESOURCE_ENERGY) === OK) {
        took = Math.min(free, store.store[RESOURCE_ENERGY]);
        depleted = store.store[RESOURCE_ENERGY] <= free && !pile;
      }
    } else {
      stepOffExit(creep, hub, { reusePath: 4 });
    }
    if (took > 0 && needy.length > 0 && !needy.some(r => near(creep, r))) {
      const expected = Math.min(cap, carried + took);
      const willDepart =
        expected >= cap || expected >= need || (depleted && (expected >= minLoad || (urgentSpawn && expected >= 50)));
      if (willDepart) walkToRefill(creep, hub, sacs, blocked, needy, slot, peers);
    }
    return done();
  }

  const adjacent = needy.find(r => near(creep, r));
  let left = carried;
  let rest = needy;
  if (adjacent && creep.transfer(adjacent, RESOURCE_ENERGY) === OK) {
    output = Math.min(carried, adjacent.store.getFreeCapacity(RESOURCE_ENERGY));
    left -= output;
    rest = needy.filter(r => r !== adjacent);
  }

  // Transfer and move share a tick: step on as soon as nothing else is in reach.
  if (left === 0) goHome();
  else if (rest.length === 0) {
    creep.memory.toSpawn = false;
    const home = sacs[0];
    if (home && !adjacent) {
      const mTile = home.path[home.mouth];
      const terrain = creep.room.getTerrain();
      const isRoad = (x: number, y: number): boolean =>
        creep.room.lookForAt(LOOK_STRUCTURES, x, y).some(s => s.structureType === STRUCTURE_ROAD) ||
        creep.room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).some(s => s.structureType === STRUCTURE_ROAD);
      const canPark = (x: number, y: number): boolean =>
        x >= 1 &&
        x <= 48 &&
        y >= 1 &&
        y <= 48 &&
        terrain.get(x, y) !== TERRAIN_MASK_WALL &&
        !blocked.has(x * 50 + y) &&
        !isRoad(x, y);
      const occ = (x: number, y: number): boolean =>
        creep.room.lookForAt(LOOK_CREEPS, x, y).some(c => c.id !== creep.id);
      const nearMouth = (x: number, y: number): boolean => Boolean(mTile && range(x, y, mTile.x, mTile.y) <= 1);
      const nearBank = (x: number, y: number): boolean => range(x, y, at.x, at.y) <= 1;
      const pickPark = (
        anchors: { x: number; y: number }[],
        preferFirst: boolean
      ): { x: number; y: number } | undefined => {
        let best: { x: number; y: number; score: number } | undefined;
        for (let ai = 0; ai < anchors.length; ai++) {
          const anchor = anchors[ai];
          const prio = preferFirst && ai === 0 ? 0 : preferFirst ? 100 : 0;
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              const x = anchor.x + dx;
              const y = anchor.y + dy;
              if (!canPark(x, y) || occ(x, y)) continue;
              const d = range(creep.pos.x, creep.pos.y, x, y);
              const sw = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 10 : 0;
              const score = prio + d * 2 + sw;
              if (!best || score < best.score) best = { x, y, score };
            }
          }
        }
        return best;
      };

      let moved = false;
      if (mTile && canPark(mTile.x, mTile.y)) {
        if (creep.pos.x !== mTile.x || creep.pos.y !== mTile.y) {
          if (!occ(mTile.x, mTile.y)) {
            followPath(creep, home, home.mouth, blocked, hub.room);
            moved = true;
          } else if (!(canPark(creep.pos.x, creep.pos.y) && nearMouth(creep.pos.x, creep.pos.y))) {
            const park = pickPark([mTile, at], true);
            if (park) {
              moveToward(creep, { x: park.x, y: park.y, room: hub.room }, 0, { reusePath: 3 });
              moved = true;
            }
          }
        }
      } else if (
        !(
          canPark(creep.pos.x, creep.pos.y) &&
          (nearMouth(creep.pos.x, creep.pos.y) || nearBank(creep.pos.x, creep.pos.y))
        )
      ) {
        const park = pickPark(mTile ? [mTile, at] : [at], false);
        if (park) {
          moveToward(creep, { x: park.x, y: park.y, room: hub.room }, 0, { reusePath: 3 });
          moved = true;
        } else if (
          mTile &&
          (creep.pos.x !== mTile.x || creep.pos.y !== mTile.y) &&
          !(occ(mTile.x, mTile.y) && nearMouth(creep.pos.x, creep.pos.y))
        ) {
          followPath(creep, home, home.mouth, blocked, hub.room);
          moved = true;
        }
      }
      if (!moved) stepOffExit(creep, hub, { reusePath: 4 });
    } else {
      stepOffExit(creep, hub, { reusePath: 4 });
    }
  } else if (flushDepositAfterTransfer && !near(creep, flushDepositAfterTransfer)) {
    creep.memory.toSpawn = false;
    if (!atBank && range(flushDepositAfterTransfer.pos.x, flushDepositAfterTransfer.pos.y, at.x, at.y) <= 1) goHome();
    else
      moveToward(creep, { x: flushDepositAfterTransfer.pos.x, y: flushDepositAfterTransfer.pos.y, room: hub.room }, 1);
  } else if (!rest.some(r => near(creep, r))) {
    walkToRefill(creep, hub, sacs, blocked, rest, slot, peers);
  }
  return done();
}

// =========================================================================
// 10. teller
// Teller: stands on the core post for life (no MOVE). Fills the spawn, loads
// the core link from the bank while the controller link is low, and otherwise
// empties the core link into the bank.
// =========================================================================
export function runTeller(hubNode: WorldNode, ctrlNode: WorldNode | undefined, creep: Creep): Report<"energy"> {
  const c0 = nowCpu();
  let output = 0;
  const deliveredTtl = markArrived(creep);
  const done = (): Report<"energy"> => ({
    gave: [amount("energy", hubNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });
  const link = hubNode.link && near(creep, hubNode.link) ? hubNode.link : undefined;
  const bank =
    hubNode.stores?.find(s => s.structureType === STRUCTURE_STORAGE && near(creep, s)) ??
    hubNode.stores?.find(s => near(creep, s));
  const spawn = hubNode.refills?.find(r => r.structureType === STRUCTURE_SPAWN && near(creep, r));
  const ctrlFree = ctrlNode?.link?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
  const hasInboundLinks = (hubNode.linkInflowEt ?? 0) > 0;
  const linkReady = !hasInboundLinks || (link?.cooldown ?? 0) <= 1;
  const ctrlTakes = Boolean(link && ctrlNode?.link && ctrlNode.linkFed && ctrlFree >= 400 && linkReady);
  const carried = creep.store[RESOURCE_ENERGY];
  const reserve = hubNode.filler ? heldForBodies(hubNode) : 0;
  const spare = (bank?.store[RESOURCE_ENERGY] ?? 0) - reserve;
  const aboveReserve = !hubNode.filler || reserve === 0 || (carried > 0 ? spare >= 0 : spare > 0);
  const feed = ctrlTakes && !hubNode.saving && aboveReserve;
  const linkHas = (link?.store[RESOURCE_ENERGY] ?? 0) > 0;
  const bankHas = (bank?.store[RESOURCE_ENERGY] ?? 0) > 0;
  const ttl = creep.ticksToLive ?? CREEP_LIFE_TIME;
  if (ttl <= 2 && carried === 0) creep.memory.retired = true;

  if (carried > 0) {
    const preferred = spawn ?? (feed ? link : bank);
    const prefFree = preferred?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
    const bankFree = bank?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
    const flushToBank =
      preferred !== bank &&
      Boolean(bank) &&
      bankFree > 0 &&
      ((ttl <= 1 && prefFree < carried) || (ttl === 2 && prefFree === 0));
    const to = flushToBank ? bank : preferred;
    const free = to?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
    if (to && free > 0 && creep.transfer(to, RESOURCE_ENERGY) === OK) {
      output = Math.min(carried, free);
      if (to === link) noteLinkInflow(link, output);
    }
  } else if (ttl > 2) {
    let from: StructureLink | StructureContainer | StructureStorage | StructureTerminal | undefined;
    let want: number | undefined;
    if (spawn) from = linkHas && (!feed || !bankHas) ? link : bankHas ? bank : undefined;
    else if (feed) {
      const linkFree = link!.store.getFreeCapacity(RESOURCE_ENERGY);
      if (bankHas && linkFree > 0) {
        const avail = reserve > 0 ? spare : Infinity;
        if (hasInboundLinks && creep.store.getCapacity(RESOURCE_ENERGY) >= 800) {
          const need = Math.min(
            creep.store.getFreeCapacity(RESOURCE_ENERGY),
            linkFree,
            avail,
            Math.max(400, ctrlFree + 30) - (link!.store[RESOURCE_ENERGY] ?? 0)
          );
          if (need > 0) {
            from = bank;
            want = need;
          }
        } else {
          from = bank;
          if (Number.isFinite(avail)) want = Math.min(creep.store.getFreeCapacity(RESOURCE_ENERGY), avail);
        }
      }
    } else if (linkHas && (!ctrlTakes || hubNode.saving || spare < 0)) from = link;
    if (from) creep.withdraw(from, RESOURCE_ENERGY, want);
  }
  return done();
}

export function scoreMineMineral(body: BodyShape, arrivalTtl: number, mineralAmount = Infinity): OpScore {
  if (arrivalTtl <= 0 || body.work <= 0 || mineralAmount <= 0) return invalidScore("no ttl, WORK, or mineral");
  const gross = (body.work * HARVEST_MINERAL_POWER) / EXTRACTOR_PERIOD;
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  const cpuPerTick = INTENT_CPU / EXTRACTOR_PERIOD + 0.02;
  return {
    ok: gross > 0,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: gross * 1.5 - energyEt,
    note: `${body.work}W mineral yields ${gross.toFixed(2)} u/t (body ${energyEt.toFixed(2)} e/t @ ttl ${arrivalTtl})`
  };
}

const mineralStepTile = new Map<string, { pos: number; tick: number }>();

function stepMineralTo(creep: Creep, target: { x: number; y: number; roomName: string }, opts: MoveToOpts): void {
  if (creep.fatigue > 0) return;
  const here = creep.pos.x * 50 + creep.pos.y;
  const prev = mineralStepTile.get(creep.name);
  if (prev && prev.pos === here && Game.time - prev.tick <= 2 && creep.room.name === target.roomName) {
    const terrain = Game.map.getRoomTerrain(creep.room.name);
    const curD = range(creep.pos.x, creep.pos.y, target.x, target.y);
    let bestDir: DirectionConstant | undefined;
    let bestD = Infinity;
    for (const [k, dir] of Object.entries(STEPS)) {
      const [dx, dy] = k.split(",").map(Number);
      const nx = creep.pos.x + dx;
      const ny = creep.pos.y + dy;
      if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
      if (terrain.get(nx, ny) === TERRAIN_MASK_WALL) continue;
      if (creep.room.lookForAt(LOOK_STRUCTURES, nx, ny).some(s => isObstacle(s.structureType))) continue;
      if (creep.room.lookForAt(LOOK_CREEPS, nx, ny).length > 0) continue;
      const d = range(nx, ny, target.x, target.y);
      if (d <= curD + 1 && d < bestD) {
        bestD = d;
        bestDir = dir;
      }
    }
    if (bestDir !== undefined) {
      mineralStepTile.set(creep.name, { pos: here, tick: Game.time });
      creep.move(bestDir);
      return;
    }
  }
  mineralStepTile.set(creep.name, { pos: here, tick: Game.time });
  creep.moveTo(new RoomPosition(target.x, target.y, target.roomName), opts);
}

export function runMineralMining(mineralNode: WorldNode, creep: Creep): Report<"mineral"> {
  const c0 = nowCpu();
  let output = 0;
  const done = (ttl?: number): Report<"mineral"> => ({
    gave: [amount("mineral", mineralNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl: ttl
  });
  const mineral = mineralNode.mineral;
  const extractor = mineralNode.extractor;
  if (!mineral || !extractor || creep.room.name !== mineralNode.room) {
    moveToward(creep, mineralNode, 1);
    return done();
  }
  const workParts = creep.getActiveBodyparts(WORK);
  const parks = (mineralNode.stores ?? []).filter(
    st => st.structureType === STRUCTURE_CONTAINER && range(st.pos.x, st.pos.y, mineral.pos.x, mineral.pos.y) <= 1
  );
  const standsOn = (c: Creep, st: { pos: RoomPosition }): boolean => c.pos.x === st.pos.x && c.pos.y === st.pos.y;
  const park =
    parks.find(st => standsOn(creep, st)) ??
    parks.find(st => !creep.room.lookForAt(LOOK_CREEPS, st.pos.x, st.pos.y).some(c => isStationaryCreep(c)));
  const canHarvest = (): boolean => {
    if (mineral.mineralAmount <= 0 || extractor.cooldown > 0) return false;
    if (park) return park.store.getFreeCapacity() > 0;
    return (mineralNode.bufferedMineral ?? 0) < 1000;
  };
  if (park && creep.getActiveBodyparts(CARRY) === 0 && !standsOn(creep, park)) {
    stepMineralTo(creep, park.pos, { reusePath: 10 });
    if (near(creep, mineral) && canHarvest() && creep.harvest(mineral) === OK) {
      output = Math.min(mineral.mineralAmount, workParts * HARVEST_MINERAL_POWER);
    }
    return done();
  }
  if (!near(creep, mineral)) {
    stepMineralTo(creep, mineral.pos, { reusePath: 10 });
    return done();
  }
  mineralStepTile.delete(creep.name);
  const arrivalTtl = markArrived(creep);
  if (canHarvest() && creep.harvest(mineral) === OK) {
    output = Math.min(mineral.mineralAmount, workParts * HARVEST_MINERAL_POWER);
  }
  return done(arrivalTtl);
}

export function scoreHaulMineral(body: BodyShape, dist: number, arrivalTtl: number, maxFlow: number): OpScore {
  if (arrivalTtl <= 0 || body.carry <= 0) return invalidScore("no arrival ttl or CARRY");
  const capacityRate = haulRate(body.carry, Math.max(dist, 1));
  const gross = Math.min(capacityRate, maxFlow);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  const cpuPerTick = INTENT_CPU * Math.min(1, gross / Math.max(capacityRate, 0.01)) + 0.02;
  return {
    ok: gross > 0,
    outputEt: gross,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick },
    value: gross * 1.5 - energyEt,
    note: `${body.carry}C @ d=${dist} yields ${gross.toFixed(2)} u/t (body ${energyEt.toFixed(2)} e/t)`
  };
}

/** A smaller load of shipping energy is not worth the walk. */
const FUEL_LOAD = 50;

export interface FuelErrand {
  hub: WorldNode;
  fuel: number;
  /** Energy in the storage the spawn and extensions do not need for a full load. */
  spare: number;
}

/** Shipping energy the terminal lacks and the storage can spare. */
const fuelMissing = (desk: StructureTerminal, { fuel, spare }: FuelErrand): number =>
  Math.min(fuel - desk.store[RESOURCE_ENERGY], spare);

/** What the hauler, empty at the terminal, fetches from the storage before its next load of ore: energy to ship with, or
 * ore left there while the mineral has no full load waiting. */
function errandFor(creep: Creep, from: WorldNode, desk: StructureTerminal, errand: FuelErrand): void {
  const ore = from.mineralType;
  if (fuelMissing(desk, errand) >= FUEL_LOAD) creep.memory.fetch = RESOURCE_ENERGY;
  else if (
    ore &&
    (storageOf(errand.hub)?.store[ore] ?? 0) > 0 &&
    (from.bufferedMineral ?? 0) < creep.store.getCapacity()
  )
    creep.memory.fetch = ore;
}

/** True while the hauler is on its errand. */
function runErrand(creep: Creep, desk: StructureTerminal, errand: FuelErrand): boolean {
  const wanted = creep.memory.fetch;
  const bank = storageOf(errand.hub);
  if (!wanted) return false;
  const cargo = (Object.keys(creep.store) as ResourceConstant[]).find(r => creep.store[r] > 0);
  if (cargo) {
    if (!near(creep, desk)) creep.moveTo(desk, { reusePath: 10 });
    else if (creep.transfer(desk, cargo) === OK) delete creep.memory.fetch;
    return true;
  }
  const most = wanted === RESOURCE_ENERGY ? fuelMissing(desk, errand) : Infinity;
  const load = Math.min(creep.store.getFreeCapacity(), bank?.store[wanted] ?? 0, most);
  if (!bank || load < 1) {
    delete creep.memory.fetch;
    return false;
  }
  if (!near(creep, bank)) creep.moveTo(bank, { reusePath: 10 });
  else creep.withdraw(bank, wanted, load);
  return true;
}

export function runMineralHauling(
  fromNode: WorldNode,
  toNode: WorldNode,
  creep: Creep,
  tripTicks = 0,
  errand?: FuelErrand | null
): Report<"mineral"> {
  const c0 = nowCpu();
  let output = 0;
  const done = (arrivedAt?: number): Report<"mineral"> => ({
    gave: [amount("mineral", toNode.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl: arrivedAt
  });
  const mineralType = fromNode.mineralType;
  if (!mineralType) return done();

  const carried = creep.store[mineralType] ?? 0;
  const used = creep.store.getUsedCapacity();
  const free = creep.store.getFreeCapacity();
  const ttl = creep.ticksToLive ?? CREEP_LIFE_TIME;
  const lastTrip = tripTicks > 0 && ttl <= tripTicks;
  if (lastTrip && used === 0) {
    const wasRetired = Boolean(creep.memory.retired);
    creep.memory.retired = true;
    const richHub =
      (storageOf(toNode)?.store[RESOURCE_ENERGY] ?? 0) >= 10000 &&
      (Game.rooms[toNode.room]?.controller?.level ?? 0) === 8;
    if (wasRetired && richHub) {
      creep.suicide();
      return done();
    }
  }

  const desk = toNode.terminal;
  if (desk && errand) {
    if (used === 0 && !lastTrip && !creep.memory.fetch && near(creep, desk)) errandFor(creep, fromNode, desk, errand);
    if (runErrand(creep, desk, errand)) return done();
  }

  if (creep.memory.d && used === 0) creep.memory.d = false;
  if (!creep.memory.d) {
    if (
      free === 0 ||
      (used > 0 && (lastTrip || ((fromNode.mineralAmount ?? 0) <= 0 && (fromNode.bufferedMineral ?? 0) === 0)))
    ) {
      creep.memory.d = true;
    }
  }

  const dropDest = (): StructureStorage | StructureTerminal | undefined => {
    const storage = storageOf(toNode);
    const term = toNode.terminal;
    if (storage && (storage.store.getFreeCapacity() ?? 0) >= Math.max(2000, used)) return storage;
    if (term && (term.store.getFreeCapacity() ?? 0) >= Math.max(1, used)) return term;
    if (storage && (storage.store.getFreeCapacity() ?? 0) > 0) return storage;
    if (term && (term.store.getFreeCapacity() ?? 0) > 0) return term;
    return undefined;
  };

  if (!creep.memory.d) {
    if (creep.room.name !== fromNode.room) {
      moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10, 0));
      return done();
    }
    const arrivalTtl = !creep.memory.arrived && nodeRange(creep, fromNode) <= 2 ? markArrived(creep) : undefined;
    const piles = (fromNode.mineralPiles ?? []).filter(p => p.resourceType === mineralType && p.amount > 0);
    const adjPile = piles.find(p => near(creep, p));
    const stores = (fromNode.stores ?? [])
      .filter(s => (s.store[mineralType] ?? 0) > 0)
      .sort((a, b) => (b.store[mineralType] ?? 0) - (a.store[mineralType] ?? 0));
    const adjStore = stores.find(s => near(creep, s));
    const minTake = (fromNode.mineralAmount ?? 0) <= 0 ? 1 : Math.min(free, 40);
    let took = 0;
    if (adjPile) {
      if (creep.pickup(adjPile) === OK) took = Math.min(free, adjPile.amount);
    } else if (adjStore && (adjStore.store[mineralType] ?? 0) >= minTake) {
      if (creep.withdraw(adjStore, mineralType) === OK) {
        took = Math.min(free, adjStore.store[mineralType] ?? 0);
      }
    } else if (piles.length > 0) {
      stepMineralTo(creep, nearest(creep, piles)!.item.pos, roadMoveOpts(creep, 5, 0));
    } else if (stores.length > 0 && (stores[0].store[mineralType] ?? 0) >= minTake) {
      stepMineralTo(creep, stores[0].pos, roadMoveOpts(creep, 5, 0));
    } else {
      const container = fromNode.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
      const anchorPos = container ? { x: container.pos.x, y: container.pos.y, room: fromNode.room } : fromNode;
      if (nodeRange(creep, anchorPos) > 1) {
        stepMineralTo(creep, { x: anchorPos.x, y: anchorPos.y, roomName: fromNode.room }, roadMoveOpts(creep, 10, 0));
      }
    }
    if (took > 0) {
      const expected = used + took;
      if (expected >= creep.store.getCapacity() || lastTrip) {
        const targetDest = dropDest();
        if (targetDest && !near(creep, targetDest)) {
          stepMineralTo(creep, targetDest.pos, roadMoveOpts(creep, 8, expected));
        }
      }
    }
    return done(arrivalTtl);
  }

  const dest = dropDest();
  if (!dest) return done();
  if (creep.room.name !== dest.pos.roomName || !near(creep, dest)) {
    stepMineralTo(creep, dest.pos, roadMoveOpts(creep, 8, used));
    return done();
  }
  mineralStepTile.delete(creep.name);
  const res = carried > 0 ? mineralType : (Object.keys(creep.store)[0] as ResourceConstant | undefined);
  if (res && creep.transfer(dest, res) === OK) {
    const sent = Math.min(creep.store[res] ?? 0, dest.store.getFreeCapacity(res) ?? dest.store.getFreeCapacity() ?? 0);
    if (res === mineralType) output = sent;
    if (used - sent === 0 && !lastTrip && desk && errand) errandFor(creep, fromNode, desk, errand);
    if (used - sent === 0 && !lastTrip && !creep.memory.fetch)
      moveToward(creep, fromNode, 2, roadMoveOpts(creep, 10, 0));
  }
  return done();
}

const HOMEWARD_SPARE = 10;

export function scoreMinHaul(body: BodyShape, dist: number, arrivalTtl: number, total: number): OpScore {
  if (arrivalTtl <= 0 || body.carry <= 0 || body.move <= 0) return invalidScore("no arrival ttl, CARRY, or MOVE");
  const step = Math.max(dist, 1);
  const load = body.carry * 50;
  const capacityRate = haulRate(body.carry, step);
  const rate = Math.min(capacityRate, Math.max(0, total) / arrivalTtl);
  const { energyEt, spawnPartsEt } = bodyAmort(body, arrivalTtl);
  const walkingIntents = (2 * step * rate) / load;
  return {
    ok: rate > 0,
    outputEt: rate,
    arrivalTtl,
    cpEt: 0,
    consumes: { energyEt, spawnPartsEt, cpuPerTick: INTENT_CPU * walkingIntents + 0.02 },
    value: rate,
    note: `${body.carry}C @ d=${dist} hauls ${rate.toFixed(2)}/t`
  };
}

export interface MinHaulPlaces {
  hub: WorldNode;
  to: WorldNode;
  dist: number;
  resources: ResourceConstant[];
  fuel: number;
  spare: number;
}

export function runMinHaul(
  { hub, to, dist, resources, fuel, spare }: MinHaulPlaces,
  creep: Creep
): Report<"mineral"> | null {
  const c0 = nowCpu();
  const bank = storageOf(hub);
  const desk = to.terminal;
  if (!bank || !desk) return null;
  let output = 0;
  let deliveredTtl: number | undefined;
  const done = (): Report<"mineral"> => ({
    gave: [amount("mineral", to.id, output)],
    cpu: nowCpu() - c0,
    deliveredTtl
  });

  const cargo = (Object.keys(creep.store) as ResourceConstant[]).find(r => (creep.store[r] ?? 0) > 0);
  if (cargo) {
    if (!near(creep, desk)) creep.moveTo(desk, { reusePath: 10 });
    else {
      deliveredTtl = markArrived(creep);
      const sent = Math.min(
        creep.store[cargo] ?? 0,
        desk.store.getFreeCapacity(cargo) ?? desk.store.getFreeCapacity() ?? 0
      );
      if (creep.transfer(desk, cargo) === OK && cargo !== RESOURCE_ENERGY) output = sent;
    }
    return done();
  }

  const work = creep.getActiveBodyparts(WORK);
  const carry = creep.getActiveBodyparts(CARRY);
  const move = Math.max(1, creep.getActiveBodyparts(MOVE));
  const pace = Math.ceil((work + carry) / move);
  if ((creep.ticksToLive ?? 0) <= dist * pace + HOMEWARD_SPARE) return done();

  const free = creep.store.getFreeCapacity();
  if (free <= 0) return done();

  for (const r of resources) {
    const have = bank.store[r] ?? 0;
    const deskFree = desk.store.getFreeCapacity(r) ?? 0;
    if (have > 0 && deskFree > 0) {
      if (!near(creep, bank)) creep.moveTo(bank, { reusePath: 10 });
      else creep.withdraw(bank, r, Math.min(free, have, deskFree));
      return done();
    }
  }

  const deskEnergy = desk.store[RESOURCE_ENERGY] ?? 0;
  const missing = fuel - deskEnergy;
  if (deskEnergy < fuel && Math.min(missing, spare) >= FUEL_LOAD) {
    const draw = Math.min(free, missing, spare, bank.store[RESOURCE_ENERGY] ?? 0);
    if (draw > 0) {
      if (!near(creep, bank)) creep.moveTo(bank, { reusePath: 10 });
      else creep.withdraw(bank, RESOURCE_ENERGY, draw);
    }
  }
  return done();
}

// =========================================================================
// 11. reacting — the labs fire on a plan, and a tender carries between them and the terminal
// =========================================================================
/** Two moves of goods a tick, and what planning the labs takes. */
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

function boostPartType(mineral: ResourceConstant): BodyPartConstant | null {
  if (typeof BOOSTS === "undefined") return null;
  const table = BOOSTS as Record<string, Record<string, Record<string, number>>>;
  for (const part of Object.keys(table)) {
    if (table[part]?.[mineral]) return part as BodyPartConstant;
  }
  return null;
}

function matchesBoostRequest(creep: Creep, request: BoostRequest): boolean {
  if (creep.spawning || request.parts <= 0) return false;
  if (request.creepId && creep.id !== request.creepId) return false;
  const part = boostPartType(request.mineral);
  if (!part) return false;
  const unboosted = creep.body?.length ? creep.body.filter(p => p.type === part && p.hits > 0 && !p.boost).length : 0;
  return unboosted >= request.parts;
}

/** Pre-checks full energy and mineral thresholds before calling lab.boostCreep (engine returns OK on partial boosts). */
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

/** Steps a creep toward `boostLab` until adjacent (range 1). Returns true once already beside the lab. */
export function moveToBoostLab(creep: Creep, boostLab: StructureLab): boolean {
  const sameRoom = !boostLab.pos.roomName || creep.room?.name === boostLab.pos.roomName;
  if (sameRoom && near(creep, boostLab)) return true;
  if (!sameRoom) {
    moveToward(creep, { x: boostLab.pos.x, y: boostLab.pos.y, room: boostLab.pos.roomName }, 1);
  } else {
    creep.moveTo(boostLab, roadMoveOpts(creep, 5));
  }
  return false;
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

/** Plans the tick for labs and tenders together, and fires the labs that are ready. */
export function prepareLabs(
  node: WorldNode,
  goal: LabGoal | null,
  tenders: Creep[],
  boostRequest?: BoostRequest,
  boostCandidates?: Creep[]
): void {
  const world = labWorld(node, tenders, boostRequest);
  if (!world || !node.labs) return;
  const making = tenders.find(c => c.memory.make)?.memory.make ?? null;
  const plan = planLabs(world, goal, making);
  for (const c of tenders) c.memory.make = plan.make ?? undefined;
  const byId = new Map(node.labs.map(l => [l.id as string, l]));
  plan.reactions = plan.reactions.filter(({ lab, from }) => {
    const [a, b] = from.map(id => byId.get(id)!);
    return byId.get(lab)!.runReaction(a, b) === OK;
  });
  if (boostRequest && plan.boostReady && plan.boostLab) {
    const boostLab = byId.get(plan.boostLab);
    if (boostLab) {
      const pool = boostCandidates ?? (boostLab.room?.find ? boostLab.room.find(FIND_MY_CREEPS) : tenders);
      const target = pool.find(
        c =>
          (!boostLab.pos.roomName || !c.room?.name || c.room.name === boostLab.pos.roomName) &&
          near(c, boostLab) &&
          matchesBoostRequest(c, boostRequest)
      );
      if (target) tryBoostCreep(boostLab, target, boostRequest.mineral, boostRequest.parts);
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
      if (order.retire) creep.suicide();
    }
    if (!order?.goTo && !order?.retire && creep.room && node.room) {
      stepOffExit(creep, node, { reusePath: 4 });
    }
    const posted = (node.posts ?? []).some(p => p.x === creep.pos.x && p.y === creep.pos.y);
    deliveredTtl = posted ? markArrived(creep) : undefined;
  }
  const made = labPlan.reactions.length * FIRE;
  labPlan.reactions = [];
  return { gave: [amount("compound", node.id, made)], cpu: nowCpu() - c0, deliveredTtl };
}

// =========================================================================
// 13. selling — the terminal serves a standing buy order
// =========================================================================
export function runSelling(
  node: WorldNode,
  sale: Inputs["sell"],
  market: typeof Game.market
): Report<"credits"> | null {
  const c0 = nowCpu();
  const desk = node.terminal;
  if (!desk) return null;
  let output = 0;
  const order = desk.cooldown ? null : market.getOrderById(sale.orderId);
  if (order && order.price >= sale.price) {
    const resource = sale.resource as ResourceConstant;
    const spare = desk.store[resource] - sale.leave;
    const ships =
      resource === RESOURCE_ENERGY
        ? spare / (1 + sale.shipEach)
        : sale.shipEach > 0
        ? desk.store[RESOURCE_ENERGY] / sale.shipEach
        : Infinity;
    const lot = Math.floor(Math.min(order.amount, spare, ships));
    if (lot >= MIN_LOT && market.deal(order.id, lot, node.room) === OK) output = lot * order.price;
  }
  return { gave: [amount("credits", node.id, output)], cpu: nowCpu() - c0 };
}

/** A lower price is worth following only past this: lowering returns no fee, and raising again costs one. */
const LOWER_BY = 0.05;

/** Keeps one buy order standing for the good, and reports what the last tick's sellers brought. */
export function runBidding(
  node: WorldNode,
  bid: Inputs["bid"],
  market: typeof Game.market,
  tick: number
): Report<"mineral"> | null {
  const c0 = nowCpu();
  if (!node.terminal) return null;
  const { price, amount: wanted } = bid;
  const resourceType = bid.resource as MarketResourceConstant;
  const bought = market.incomingTransactions
    .filter(t => t.time === tick - 1 && t.order && t.to === node.room && t.resourceType === resourceType)
    .reduce((sum, t) => sum + t.amount, 0);
  if (tick === bid.planned) {
    const order = Object.values(market.orders).find(
      o => o.type === ORDER_BUY && o.resourceType === resourceType && o.roomName === node.room
    );
    if (!order) market.createOrder({ type: ORDER_BUY, resourceType, price, totalAmount: wanted, roomName: node.room });
    else {
      if (price > order.price || price < order.price * (1 - LOWER_BY)) market.changeOrderPrice(order.id, price);
      if (wanted - order.remainingAmount >= MIN_LOT) market.extendOrder(order.id, wanted - order.remainingAmount);
    }
  }
  return { gave: [amount("mineral", node.id, bought)], cpu: nowCpu() - c0 };
}

export function runSending(node: WorldNode, req: Inputs["send"]): Report<"energy"> | null {
  const c0 = nowCpu();
  const desk = node.terminal;
  if (!desk) return null;
  let output = 0;
  const have = desk.store[RESOURCE_ENERGY] ?? 0;
  if (!desk.cooldown && req.amount > 0 && have >= req.amount + req.cost) {
    if (desk.send(RESOURCE_ENERGY, req.amount, req.toRoom) === OK) output = req.amount;
  }
  return { gave: [amount("energy", req.toRoom, output)], cpu: nowCpu() - c0 };
}

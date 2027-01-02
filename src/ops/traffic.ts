/**
 * src/ops/traffic.ts — lets creeps trade places.
 *
 * A creep orders only its own move, so a standing creep in a narrow passage
 * blocks it. The engine moves two creeps through each other when both are
 * ordered to, so: paths treat creeps as merely a bit expensive, every move is
 * recorded, and after all creeps have acted each blocker that has no move of
 * its own is ordered into the tile its mover is leaving. A hauler outranks a
 * working creep and moves it even off its own move: workers swapping among
 * themselves otherwise win that tile every tick and never let it through.
 *
 * The engine gives a contested tile to the creep with the longest queue behind
 * it, so a ring of loaded and empty haulers in a narrow pass can freeze for
 * good. A loaded hauler that has stood still for STUCK_TICKS moves an empty one back.
 *
 * From an exit tile the cheapest way into the same room may lead back out and in by a drier exit. The engine cuts a
 * path where it leaves the room, so that one is empty and the border throws the creep to and fro. It then takes the
 * way that stays inside, if there is one.
 */

import { GUARDED_COST, eachGuardedTile, hasDoors, isClosed, isGuarded } from "./paths";
import { inPeril, perilIn } from "./perils";
import { cachedMoveTo } from "./defs/move";
import { doorToward } from "./rooms";

const MOVE_PATH_CACHE_PRUNE_LIMIT = 512;
const movePathCache = new Map<string, unknown>();
let inCachedMoveTo = false;

export function clearMoveCache(name: string): void {
  movePathCache.delete(name);
}

export function stashMoveMemory(name: string, mem: CreepMemory): void {
  // eslint-disable-next-line no-underscore-dangle
  const raw = mem._move;
  if (raw !== undefined) {
    if (!movePathCache.has(name)) movePathCache.set(name, raw);
    // eslint-disable-next-line no-underscore-dangle
    delete mem._move;
  }
}

function flushMoveMemory(creep: Creep, clear = false): void {
  const mem = creep.memory;
  if (!mem) return;
  // eslint-disable-next-line no-underscore-dangle
  const raw = mem._move;
  if (clear || raw === undefined) movePathCache.delete(creep.name);
  else movePathCache.set(creep.name, raw);
  // eslint-disable-next-line no-underscore-dangle
  if (raw !== undefined) delete mem._move;
}

/** Path cost of a tile with a creep on it (plain is 2, swamp 10). */
const CREEP_COST = 4;
const HEAVY_WORKER_COST = 24;
/** High enough to walk round a keeper, and no wall to a creep whose goal lies there. */
const PERIL_COST = 100;
/** A plain tile costs 2 here and 1 in a priced walk. */
const GUARDED_TILE_COST = 2 * GUARDED_COST;
const WALL = 1;
const WORK_RANGE = {
  harvest: 1,
  upgradeController: 3,
  build: 3,
  repair: 3,
  withdraw: 1,
  pickup: 1,
  transfer: 1
} as const;
const DIRECTIONS: Record<number, [number, number]> = {
  1: [0, -1],
  2: [1, -1],
  3: [1, 0],
  4: [1, 1],
  5: [0, 1],
  6: [-1, 1],
  7: [-1, 0],
  8: [-1, -1]
};

const labPosts = new Map<string, { x: number; y: number }[]>();
/** Everyone but the tender walks round the tiles it works from. */
export const keepForTender = (roomName: string, posts: { x: number; y: number }[]): void => {
  labPosts.set(roomName, posts);
};

const intents = new Map<string, DirectionConstant>();
const working = new Map<string, { pos: RoomPosition; range: number }[]>();
const phalanxNames = new Set<string>();

export const markPhalanxCreep = (name: string): void => {
  phalanxNames.add(name);
};

export const isPhalanxCreep = (name: string): boolean => phalanxNames.size > 0 && phalanxNames.has(name);

export const clearPhalanxCreeps = (): void => {
  if (phalanxNames.size > 0) phalanxNames.clear();
};

let stuck = new Map<string, { room: string; x: number; y: number; ticks: number; dir: DirectionConstant }>();
let hasHeldUp = false;
const STUCK_TICKS = 2;
/** Shorter waits are normal in a crowd: serving them out of turn costs more than it saves. */
const HELD_UP_TICKS = 20;

interface RoomCostStamp {
  xs: number[];
  ys: number[];
  costs: number[];
  ids: (string | undefined)[];
  birthXs: number[];
  birthYs: number[];
}

const EMPTY_NUMS: number[] = [];

let cacheTick = -1;
let birthBuilt = false;
let birthByRoom: Map<string, number[]> | undefined;
const moveCache = new Map<string, number>();
const workCache = new Map<string, number>();
const roomStampCache = new Map<string, RoomCostStamp>();
const exitsCache = new Map<string, Partial<Record<ExitKey, string>> | null>();
const roadTileCache = new Map<string, Map<number, boolean>>();
const nearBusyTileCache = new Map<string, Map<number, boolean>>();
const occupantByRoom = new Map<string, Map<number, Creep>>();
const usedOccupantRooms: Map<number, Creep>[] = [];
const tuckClaimedByRoom = new Map<string, Set<number>>();
const usedClaimedRooms: Set<number>[] = [];

function resetCaches(tick: number): void {
  cacheTick = tick;
  birthBuilt = false;
  birthByRoom = undefined;
  moveCache.clear();
  workCache.clear();
  roomStampCache.clear();
  exitsCache.clear();
  roadTileCache.clear();
  nearBusyTileCache.clear();
}

function syncTick(): void {
  const now = typeof Game !== "undefined" && typeof Game.time === "number" ? Game.time : -1;
  if (now !== -1 && now === cacheTick) return;
  resetCaches(now);
}

function getBirthByRoom(): Map<string, number[]> | undefined {
  syncTick();
  if (birthBuilt) return birthByRoom;
  birthBuilt = true;
  const spawns = Game.spawns;
  if (!spawns) return undefined;
  for (const name in spawns) {
    const s = spawns[name];
    const spawning = s.spawning;
    if (!spawning || !spawning.directions) continue;
    const baby = Game.creeps?.[spawning.name];
    if (!baby || baby.getActiveBodyparts?.(MOVE) !== 0) continue;
    const roomName = s.pos.roomName;
    const sx = s.pos.x;
    const sy = s.pos.y;
    let list = birthByRoom?.get(roomName);
    if (!list) {
      if (!birthByRoom) birthByRoom = new Map();
      list = [];
      birthByRoom.set(roomName, list);
    }
    for (const d of spawning.directions) {
      const offset = DIRECTIONS[d];
      if (offset) list.push((sx + offset[0]) * 50 + (sy + offset[1]));
    }
  }
  return birthByRoom;
}

function movePartsOf(c: Creep): number {
  const key = c.name;
  if (!key) return typeof c.getActiveBodyparts === "function" ? c.getActiveBodyparts(MOVE) : -1;
  const cached = moveCache.get(key);
  if (cached !== undefined) return cached;
  const val = typeof c.getActiveBodyparts === "function" ? c.getActiveBodyparts(MOVE) : -1;
  moveCache.set(key, val);
  return val;
}

function workPartsOf(c: Creep): number {
  const key = c.name;
  if (!key) return c.getActiveBodyparts(WORK);
  const cached = workCache.get(key);
  if (cached !== undefined) return cached;
  const val = c.getActiveBodyparts(WORK);
  workCache.set(key, val);
  return val;
}

const jobOf = (c: Creep): string => c.memory.job ?? "";
const isMiner = (c: Creep): boolean => {
  const j = jobOf(c);
  return j.startsWith("mine:") || j.startsWith("mineMineral:");
};
const anchored = (c: Creep): boolean =>
  !c.my || isPhalanxCreep(c.name) || (isMiner(c) && Boolean(c.memory.arrived)) || movePartsOf(c) === 0;
const heavyWorker = (c: Creep): boolean => workPartsOf(c) > movePartsOf(c);
const hauler = (c: Creep): boolean => workPartsOf(c) === 0;
const tender = (c: Creep): boolean => jobOf(c).startsWith("react:");
const hunter = (c: Creep): boolean => jobOf(c).startsWith("hunt:");

/** From safety into a keeper's reach: everyone but the hunter waits instead. */
function walksIntoPeril(c: Creep, direction: DirectionConstant): boolean {
  if (hunter(c) || isPhalanxCreep(c.name)) return false;
  const pos = c.pos;
  const roomName = pos.roomName;
  const off = DIRECTIONS[direction];
  return inPeril(roomName, pos.x + off[0], pos.y + off[1]) && !inPeril(roomName, pos.x, pos.y);
}

function getRoomCostStamp(roomName: string, room: Room): RoomCostStamp {
  let stamp = roomStampCache.get(roomName);
  if (stamp) return stamp;
  const creeps = room.find(FIND_CREEPS);
  const len = creeps.length;
  const xs = new Array<number>(len);
  const ys = new Array<number>(len);
  const costs = new Array<number>(len);
  const ids = new Array<string | undefined>(len);
  for (let i = 0; i < len; i++) {
    const other = creeps[i];
    const opos = other.pos;
    xs[i] = opos.x;
    ys[i] = opos.y;
    ids[i] = other.id;
    costs[i] = !other.my || anchored(other) ? 255 : heavyWorker(other) ? HEAVY_WORKER_COST : CREEP_COST;
  }
  const bmap = birthBuilt ? birthByRoom : getBirthByRoom();
  const blist = bmap?.get(roomName);
  let birthXs = EMPTY_NUMS;
  let birthYs = EMPTY_NUMS;
  if (blist && blist.length > 0) {
    const blen = blist.length;
    birthXs = new Array<number>(blen);
    birthYs = new Array<number>(blen);
    for (let i = 0; i < blen; i++) {
      const packed = blist[i];
      const by = packed % 50;
      birthXs[i] = (packed - by) / 50;
      birthYs[i] = by;
    }
  }
  stamp = { xs, ys, costs, ids, birthXs, birthYs };
  roomStampCache.set(roomName, stamp);
  return stamp;
}

function isBirthTile(roomName: string, x: number, y: number): boolean {
  const map = getBirthByRoom();
  if (!map) return false;
  const list = map.get(roomName);
  if (!list) return false;
  const packed = x * 50 + y;
  for (const entry of list) {
    if (entry === packed) return true;
  }
  return false;
}

function walksIntoBirth(c: Creep, direction: DirectionConstant): boolean {
  const map = getBirthByRoom();
  if (!map) return false;
  const pos = c.pos;
  const list = map.get(pos.roomName);
  if (!list) return false;
  const offset = DIRECTIONS[direction];
  if (!offset) return false;
  const packed = (pos.x + offset[0]) * 50 + (pos.y + offset[1]);
  for (const entry of list) {
    if (entry === packed) return true;
  }
  return false;
}
const LOADS_AT_SOURCE = /^(haul:src|roadHaul:src|haulMineral):/;
const waitsForLoad = (c: Creep): boolean =>
  LOADS_AT_SOURCE.test(jobOf(c)) && !c.memory.d && c.store.getUsedCapacity() === 0;

const isSupply = (s: Structure): boolean =>
  s.structureType === STRUCTURE_STORAGE ||
  s.structureType === STRUCTURE_CONTAINER ||
  s.structureType === STRUCTURE_LINK;

function keepsSupply(blocker: Creep, x: number, y: number): boolean {
  const room = Game.rooms?.[blocker.pos.roomName];
  if (!room || typeof room.lookForAtArea !== "function") return true;
  const { x: bx, y: by } = blocker.pos;
  const top = Math.max(0, by - 1);
  const left = Math.max(0, bx - 1);
  const bottom = Math.min(49, by + 1);
  const right = Math.min(49, bx + 1);
  const near = (pos: RoomPosition): boolean => Math.max(Math.abs(pos.x - x), Math.abs(pos.y - y)) <= 1;
  if (
    typeof LOOK_STRUCTURES !== "undefined" &&
    !room
      .lookForAtArea(LOOK_STRUCTURES, top, left, bottom, right, true)
      .every(e => !isSupply(e.structure) || near(e.structure.pos))
  ) {
    return false;
  }
  if (
    typeof LOOK_RESOURCES !== "undefined" &&
    !room
      .lookForAtArea(LOOK_RESOURCES, top, left, bottom, right, true)
      .every(e => e.resource.resourceType !== RESOURCE_ENERGY || e.resource.amount <= 0 || near(e.resource.pos))
  ) {
    return false;
  }
  return true;
}

const MAX_TUCK_DEPTH = 4;
const ALL_DIRS: DirectionConstant[] = [1, 2, 3, 4, 5, 6, 7, 8];
interface TuckStep {
  creep: Creep;
  dir: DirectionConstant;
  tx: number;
  ty: number;
}

const isPassable = (s: Structure): boolean =>
  (typeof STRUCTURE_ROAD !== "undefined" && s.structureType === STRUCTURE_ROAD) ||
  (typeof STRUCTURE_CONTAINER !== "undefined" && s.structureType === STRUCTURE_CONTAINER) ||
  (typeof STRUCTURE_RAMPART !== "undefined" &&
    s.structureType === STRUCTURE_RAMPART &&
    (Boolean((s as StructureRampart).my) || Boolean((s as StructureRampart).isPublic)));

let busyBuildingSet: Set<StructureConstant> | undefined;
function getBusyBuildingSet(): Set<StructureConstant> {
  if (busyBuildingSet) return busyBuildingSet;
  const s = new Set<StructureConstant>();
  if (typeof STRUCTURE_SPAWN !== "undefined") s.add(STRUCTURE_SPAWN);
  if (typeof STRUCTURE_STORAGE !== "undefined") s.add(STRUCTURE_STORAGE);
  if (typeof STRUCTURE_TERMINAL !== "undefined") s.add(STRUCTURE_TERMINAL);
  if (typeof STRUCTURE_LINK !== "undefined") s.add(STRUCTURE_LINK);
  if (typeof STRUCTURE_LAB !== "undefined") s.add(STRUCTURE_LAB);
  if (typeof STRUCTURE_FACTORY !== "undefined") s.add(STRUCTURE_FACTORY);
  if (typeof STRUCTURE_POWER_SPAWN !== "undefined") s.add(STRUCTURE_POWER_SPAWN);
  if (typeof STRUCTURE_NUKER !== "undefined") s.add(STRUCTURE_NUKER);
  if (typeof STRUCTURE_EXTRACTOR !== "undefined") s.add(STRUCTURE_EXTRACTOR);
  busyBuildingSet = s;
  return s;
}

const isRoadAt = (room: Room, x: number, y: number, preloaded?: Structure[]): boolean => {
  if (typeof STRUCTURE_ROAD === "undefined") return false;
  const packed = x * 50 + y;
  const rName = room.name;
  let rMap = roadTileCache.get(rName);
  if (rMap) {
    const cached = rMap.get(packed);
    if (cached !== undefined) return cached;
  }
  let found = false;
  if (preloaded !== undefined) {
    for (const s of preloaded) {
      if (s.structureType === STRUCTURE_ROAD) {
        found = true;
        break;
      }
    }
  } else if (typeof LOOK_STRUCTURES !== "undefined") {
    for (const s of room.lookForAt(LOOK_STRUCTURES, x, y)) {
      if (s.structureType === STRUCTURE_ROAD) {
        found = true;
        break;
      }
    }
  }
  if (!found && typeof LOOK_CONSTRUCTION_SITES !== "undefined") {
    for (const s of room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y)) {
      if (s.structureType === STRUCTURE_ROAD) {
        found = true;
        break;
      }
    }
  }
  if (!rMap) {
    rMap = new Map();
    roadTileCache.set(rName, rMap);
  }
  rMap.set(packed, found);
  return found;
};

function isReservedPost(roomName: string, x: number, y: number): boolean {
  if (isBirthTile(roomName, x, y)) return true;
  const posts = labPosts.get(roomName);
  if (!posts) return false;
  for (const p of posts) {
    if (p.x === x && p.y === y) return true;
  }
  return false;
}

function isNearBusyBuilding(room: Room, x: number, y: number): boolean {
  if (typeof LOOK_STRUCTURES === "undefined" || typeof room.lookForAtArea !== "function") return false;
  const packed = x * 50 + y;
  const rName = room.name;
  let rMap = nearBusyTileCache.get(rName);
  if (rMap) {
    const cached = rMap.get(packed);
    if (cached !== undefined) return cached;
  }
  const top = y > 0 ? y - 1 : 0;
  const left = x > 0 ? x - 1 : 0;
  const bottom = y < 49 ? y + 1 : 49;
  const right = x < 49 ? x + 1 : 49;
  const found = room.lookForAtArea(LOOK_STRUCTURES, top, left, bottom, right, true);
  let res = false;
  if (found.length > 0) {
    const busy = getBusyBuildingSet();
    for (const e of found) {
      if (busy.has(e.structure.structureType)) {
        res = true;
        break;
      }
    }
  }
  if (!rMap) {
    rMap = new Map();
    nearBusyTileCache.set(rName, rMap);
  }
  rMap.set(packed, res);
  return res;
}

const isBusyTile = (room: Room, x: number, y: number): boolean =>
  isReservedPost(room.name, x, y) || isRoadAt(room, x, y) || isNearBusyBuilding(room, x, y);

const isEmptyPureCarry = (c: Creep): boolean => {
  if (c.store.getUsedCapacity() > 0) return false;
  if (typeof CARRY === "undefined" || typeof MOVE === "undefined") return hauler(c);
  return Array.isArray(c.body) ? c.body.every(p => p.type === CARRY || p.type === MOVE) : hauler(c);
};

function canSwap(blocker: Creep, x: number, y: number, allowDisplace = false): boolean {
  if (!blocker.my || blocker.spawning || blocker.fatigue > 0 || anchored(blocker)) return false;
  if (allowDisplace) return true;
  const inRange = (working.get(blocker.name) ?? []).every(
    w => Math.max(Math.abs(w.pos.x - x), Math.abs(w.pos.y - y)) <= w.range
  );
  return inRange && (!heavyWorker(blocker) || keepsSupply(blocker, x, y));
}

function findTuckChain(
  mover: Creep,
  blocker: Creep,
  occupant: Map<number, Creep> | undefined,
  claimed: Set<number> | undefined,
  tucked: Set<string>
): TuckStep[] | undefined {
  const mpos = mover.pos;
  const roomName = mpos.roomName;
  const room = Game.rooms?.[roomName];
  if (!room || typeof Game.map?.getRoomTerrain !== "function" || typeof room.lookForAt !== "function") {
    return undefined;
  }
  const terrain = Game.map.getRoomTerrain(roomName);
  const canTuck = (c: Creep): boolean =>
    c.my &&
    !c.spawning &&
    c.fatigue === 0 &&
    !anchored(c) &&
    !isMiner(c) &&
    heavyWorker(c) &&
    !intents.has(c.name) &&
    !tucked.has(c.name);
  const isOpen = (x: number, y: number, fromX: number, fromY: number): boolean =>
    x > 0 &&
    x < 49 &&
    y > 0 &&
    y < 49 &&
    terrain.get(x, y) !== WALL &&
    !isBirthTile(roomName, x, y) &&
    (!inPeril(roomName, x, y) || inPeril(roomName, fromX, fromY)) &&
    (typeof LOOK_STRUCTURES === "undefined" || room.lookForAt(LOOK_STRUCTURES, x, y).every(isPassable));
  const score = (x: number, y: number): [number, number] => {
    const dx = x - mpos.x;
    const dy = y - mpos.y;
    return [Math.max(Math.abs(dx), Math.abs(dy)), dx * dx + dy * dy];
  };
  const moverKey = mpos.x * 50 + mpos.y;
  const visited = new Set<string>([blocker.name]);
  const bfs: { creep: Creep; steps: TuckStep[] }[] = [{ creep: blocker, steps: [] }];
  while (bfs.length > 0) {
    const node = bfs.shift()!;
    if (node.steps.length >= MAX_TUCK_DEPTH) continue;
    const cur = node.creep;
    const cpos = cur.pos;
    const empty: { step: TuckStep; sc: [number, number] }[] = [];
    const nextNodes: { creep: Creep; steps: TuckStep[] }[] = [];
    for (const d of ALL_DIRS) {
      const [dx, dy] = DIRECTIONS[d];
      const nx = cpos.x + dx;
      const ny = cpos.y + dy;
      const tk = nx * 50 + ny;
      if (tk === moverKey || claimed?.has(tk)) continue;
      if (!isOpen(nx, ny, cpos.x, cpos.y)) continue;
      if (!canSwap(cur, nx, ny, false)) continue;
      const steps = [...node.steps, { creep: cur, dir: d, tx: nx, ty: ny }];
      const occ = occupant?.get(tk);
      if (!occ) {
        empty.push({ step: steps[steps.length - 1], sc: score(nx, ny) });
      } else if (canTuck(occ) && !visited.has(occ.name)) {
        visited.add(occ.name);
        nextNodes.push({ creep: occ, steps });
      }
    }
    if (empty.length > 0) {
      empty.sort((a, b) => b.sc[0] - a.sc[0] || b.sc[1] - a.sc[1]);
      return [...node.steps, empty[0].step];
    }
    for (const next of nextNodes) bfs.push(next);
  }
  return undefined;
}

type WorkVerb = keyof typeof WORK_RANGE;
type MoveFn = (this: Creep, target: DirectionConstant | Creep) => ScreepsReturnCode;
type WorkFn = (this: Creep, target: { pos: RoomPosition }, ...rest: unknown[]) => ScreepsReturnCode;
type MoveToFn = (
  this: Creep,
  a: number | RoomPosition | { pos: RoomPosition },
  b?: number | MoveToOpts,
  c?: MoveToOpts
) => ScreepsReturnCode;

const onBorder = ({ x, y }: RoomPosition): boolean => x === 0 || x === 49 || y === 0 || y === 49;

let shutMatrix: CostMatrix | undefined;

/** A room no path may enter: every border tile is blocked. */
function shut(): CostMatrix {
  if (shutMatrix) return shutMatrix;
  shutMatrix = new PathFinder.CostMatrix();
  for (let i = 0; i < 50; i++) {
    for (const [x, y] of [
      [0, i],
      [49, i],
      [i, 0],
      [i, 49]
    ])
      shutMatrix.set(x, y, 255);
  }
  return shutMatrix;
}

export function installTraffic(): void {
  resetCaches(-1);
  movePathCache.clear();
  inCachedMoveTo = false;
  hasHeldUp = false;
  const proto = Creep.prototype as unknown as {
    move: MoveFn;
    moveTo: MoveToFn;
  } & Record<WorkVerb, WorkFn>;
  const move = proto.move;
  proto.move = function (this: Creep, target: DirectionConstant | Creep): ScreepsReturnCode {
    if (typeof target === "number" && walksIntoPeril(this, target)) return OK;
    if (typeof target === "number" && walksIntoBirth(this, target)) {
      movePathCache.delete(this.name);
      if (this.memory) {
        // eslint-disable-next-line no-underscore-dangle
        delete this.memory._move;
      }
      return OK;
    }
    const rc = move.call(this, target);
    if (rc === OK && typeof target === "number") intents.set(this.name, target);
    return rc;
  };

  for (const [verb, range] of Object.entries(WORK_RANGE) as [WorkVerb, number][]) {
    const act = proto[verb];
    proto[verb] = function (this: Creep, target: { pos: RoomPosition }, ...rest: unknown[]): ScreepsReturnCode {
      const rc = act.call(this, target, ...rest);
      if (rc === OK) {
        const list = working.get(this.name);
        if (list) list.push({ pos: target.pos, range });
        else working.set(this.name, [{ pos: target.pos, range }]);
      }
      return rc;
    };
  }

  const moveTo = proto.moveTo;
  const runNativeMoveTo = (
    creep: Creep,
    a: number | RoomPosition | { pos: RoomPosition },
    b: number | MoveToOpts | undefined,
    byXY: boolean,
    goal: RoomPosition | { pos: RoomPosition },
    goalPos: RoomPosition,
    goalRoom: string,
    hereRoom: string,
    pos: RoomPosition,
    opts: MoveToOpts
  ): ScreepsReturnCode => {
    opts.ignoreCreeps = true;
    opts.costCallback = (roomName: string, matrix: CostMatrix) => {
      syncTick();
      const room = Game.rooms[roomName];
      const guarded = isGuarded(roomName);
      const closed = isClosed(roomName);
      if (closed && roomName !== hereRoom && roomName !== goalRoom) return shut();
      let terrain: RoomTerrain | undefined;
      const terrainOf = (): RoomTerrain => {
        if (!terrain) terrain = Game.map.getRoomTerrain(roomName);
        return terrain;
      };
      if (guarded) {
        const t = terrainOf();
        eachGuardedTile(roomName, (x, y) => {
          if (t.get(x, y) === WALL || matrix.get(x, y) >= GUARDED_TILE_COST) return;
          matrix.set(x, y, GUARDED_TILE_COST);
        });
      }
      if (room) {
        const wait = hasHeldUp ? stuck.get(creep.name) : undefined;
        const off =
          wait && wait.ticks >= HELD_UP_TICKS && wait.room === roomName && wait.x === pos.x && wait.y === pos.y
            ? DIRECTIONS[wait.dir]
            : undefined;
        const bx = off ? wait!.x + off[0] : -1;
        const by = off ? wait!.y + off[1] : -1;
        const stamp = getRoomCostStamp(roomName, room);
        const xs = stamp.xs;
        const ys = stamp.ys;
        const costs = stamp.costs;
        const ids = stamp.ids;
        const myId = creep.id;
        const n = xs.length;
        if (bx === -1) {
          for (let i = 0; i < n; i++) {
            if (ids[i] === myId) continue;
            matrix.set(xs[i], ys[i], costs[i]);
          }
        } else {
          for (let i = 0; i < n; i++) {
            if (ids[i] === myId) continue;
            const x = xs[i];
            const y = ys[i];
            const base = costs[i];
            matrix.set(x, y, base < 255 && x === bx && y === by ? HEAVY_WORKER_COST : base);
          }
        }
        const birthXs = stamp.birthXs;
        const birthYs = stamp.birthYs;
        const bn = birthXs.length;
        if (bn > 0) {
          for (let i = 0; i < bn; i++) {
            matrix.set(birthXs[i], birthYs[i], 255);
          }
        }
        if (!tender(creep)) {
          const posts = labPosts.get(roomName);
          if (posts) {
            for (const p of posts) {
              const cur = matrix.get(p.x, p.y);
              if (cur < PERIL_COST) matrix.set(p.x, p.y, PERIL_COST);
            }
          }
        }
        if (!hunter(creep)) {
          const tiles = perilIn(roomName)?.tiles;
          if (tiles) {
            for (const tile of tiles) {
              const y = tile % 50;
              const x = (tile - y) / 50;
              if (matrix.get(x, y) < PERIL_COST) matrix.set(x, y, PERIL_COST);
            }
          }
        }
      }
      let exits = exitsCache.get(roomName);
      if (exits === undefined) {
        exits = typeof Game.map.describeExits === "function" ? Game.map.describeExits(roomName) : null;
        exitsCache.set(roomName, exits);
      }
      if (exits) {
        const nTop = exits["1"];
        if (nTop && nTop !== goalRoom) {
          const penalty = isClosed(nTop) ? 255 : isGuarded(nTop) ? GUARDED_TILE_COST : 0;
          if (penalty) {
            const t = terrainOf();
            for (let i = 0; i < 50; i++) {
              if (t.get(i, 0) === WALL || matrix.get(i, 0) >= penalty) continue;
              matrix.set(i, 0, penalty);
            }
          }
        }
        const nRight = exits["3"];
        if (nRight && nRight !== goalRoom) {
          const penalty = isClosed(nRight) ? 255 : isGuarded(nRight) ? GUARDED_TILE_COST : 0;
          if (penalty) {
            const t = terrainOf();
            for (let i = 0; i < 50; i++) {
              if (t.get(49, i) === WALL || matrix.get(49, i) >= penalty) continue;
              matrix.set(49, i, penalty);
            }
          }
        }
        const nBottom = exits["5"];
        if (nBottom && nBottom !== goalRoom) {
          const penalty = isClosed(nBottom) ? 255 : isGuarded(nBottom) ? GUARDED_TILE_COST : 0;
          if (penalty) {
            const t = terrainOf();
            for (let i = 0; i < 50; i++) {
              if (t.get(i, 49) === WALL || matrix.get(i, 49) >= penalty) continue;
              matrix.set(i, 49, penalty);
            }
          }
        }
        const nLeft = exits["7"];
        if (nLeft && nLeft !== goalRoom) {
          const penalty = isClosed(nLeft) ? 255 : isGuarded(nLeft) ? GUARDED_TILE_COST : 0;
          if (penalty) {
            const t = terrainOf();
            for (let i = 0; i < 50; i++) {
              if (t.get(0, i) === WALL || matrix.get(0, i) >= penalty) continue;
              matrix.set(0, i, penalty);
            }
          }
        }
      }
      return matrix;
    };
    const rc = byXY ? moveTo.call(creep, a, b, opts) : moveTo.call(creep, goal, opts);
    if (rc !== ERR_NO_PATH || goalRoom !== hereRoom || opts.maxRooms === 1 || !onBorder(pos)) return rc;
    const end = byXY
      ? new RoomPosition(a as number, b as number, hereRoom)
      : new RoomPosition(goalPos.x, goalPos.y, hereRoom);
    const inside = Object.assign({}, opts, { maxRooms: 1 });
    const last = pos.findPathTo(end, inside).pop();
    if (!last || Math.max(Math.abs(last.x - end.x), Math.abs(last.y - end.y)) > (opts.range ?? 0)) return rc;
    if (creep.memory) {
      // eslint-disable-next-line no-underscore-dangle
      delete creep.memory._move;
    }
    return moveTo.call(creep, end, inside);
  };
  proto.moveTo = function (
    this: Creep,
    a: number | RoomPosition | { pos: RoomPosition },
    b?: number | MoveToOpts,
    c?: MoveToOpts
  ): ScreepsReturnCode {
    const pos = this.pos;
    const hereRoom = pos.roomName;
    const byXY = typeof a === "number";
    const target = byXY ? pos : (a as RoomPosition | { pos: RoomPosition });
    const targetPos = byXY ? pos : "pos" in target ? target.pos : target;
    const targetRoom = targetPos.roomName;
    const door =
      hereRoom === targetRoom || !hasDoors()
        ? undefined
        : doorToward({ room: hereRoom, x: pos.x, y: pos.y }, targetRoom);
    const goal = door ? new RoomPosition(door.x, door.y, door.room) : target;
    const goalPos = door ? (goal as RoomPosition) : targetPos;
    const goalRoom = goalPos.roomName;
    const rawOpts = (byXY ? c : b) as MoveToOpts | undefined;
    const opts: MoveToOpts = rawOpts ? Object.assign({}, rawOpts) : {};
    if (door) {
      opts.range = 0;
      opts.maxRooms = undefined;
    } else if (goalRoom === hereRoom && opts.maxRooms === undefined) {
      opts.maxRooms = 1;
    }
    if (inCachedMoveTo) {
      return runNativeMoveTo(this, a, b, byXY, goal, goalPos, goalRoom, hereRoom, pos, opts);
    }
    const mem = this.memory;
    const destX = byXY ? (a as number) : goalPos.x;
    const destY = byXY ? (b as number) : goalPos.y;
    const arrived =
      goalRoom === hereRoom && Math.max(Math.abs(pos.x - destX), Math.abs(pos.y - destY)) <= (opts.range ?? 0);
    // eslint-disable-next-line no-underscore-dangle
    const cached = mem ? movePathCache.get(this.name) ?? mem._move : undefined;
    if (mem) {
      // eslint-disable-next-line no-underscore-dangle
      if (cached !== undefined) mem._move = cached;
      // eslint-disable-next-line no-underscore-dangle
      else if (mem._move !== undefined) delete mem._move;
    }
    let clearCache = false;
    try {
      let rc: ScreepsReturnCode;
      if (
        mem &&
        !byXY &&
        cached !== undefined &&
        !opts.visualizePathStyle &&
        (opts.reusePath === undefined || opts.reusePath > 0)
      ) {
        inCachedMoveTo = true;
        try {
          rc = cachedMoveTo(this, goalPos, opts);
        } finally {
          inCachedMoveTo = false;
        }
      } else {
        rc = runNativeMoveTo(this, a, b, byXY, goal, goalPos, goalRoom, hereRoom, pos, opts);
      }
      clearCache = rc === ERR_NO_PATH || (rc === OK && arrived);
      return rc;
    } finally {
      flushMoveMemory(this, clearCache);
    }
  };
}

/** Call before any creep acts. */
export function beginTraffic(): void {
  resetCaches(typeof Game !== "undefined" && typeof Game.time === "number" ? Game.time : -1);
  if (movePathCache.size > MOVE_PATH_CACHE_PRUNE_LIMIT && typeof Game !== "undefined" && Game.creeps) {
    const gameCreeps = Game.creeps;
    for (const name of movePathCache.keys()) {
      if (!gameCreeps[name]) movePathCache.delete(name);
    }
  }
  hasHeldUp = false;
  const still = new Map<string, { room: string; x: number; y: number; ticks: number; dir: DirectionConstant }>();
  for (const [name, dir] of intents.entries()) {
    const c = Game.creeps[name];
    if (!c || c.fatigue > 0) continue;
    const was = stuck.get(name);
    const pos = c.pos;
    const same = was !== undefined && was.room === pos.roomName && was.x === pos.x && was.y === pos.y;
    const ticks = same ? was!.ticks + 1 : 0;
    if (ticks >= HELD_UP_TICKS) hasHeldUp = true;
    still.set(name, { room: pos.roomName, x: pos.x, y: pos.y, ticks, dir });
  }
  stuck = still;
  intents.clear();
  working.clear();
  clearPhalanxCreeps();
}

function buildClaimedByRoom(): void {
  for (const s of usedClaimedRooms) s.clear();
  usedClaimedRooms.length = 0;
  for (const [name, dir] of intents.entries()) {
    const c = Game.creeps[name];
    const off = DIRECTIONS[dir];
    if (!c || !off || c.fatigue > 0) continue;
    const pos = c.pos;
    const rn = pos.roomName;
    let set = tuckClaimedByRoom.get(rn);
    if (!set) {
      set = new Set<number>();
      tuckClaimedByRoom.set(rn, set);
    }
    if (set.size === 0) usedClaimedRooms.push(set);
    set.add((pos.x + off[0]) * 50 + (pos.y + off[1]));
  }
}

/** Call after every creep has acted. */
export function resolveTraffic(): void {
  if (intents.size === 0) return;
  for (const m of usedOccupantRooms) m.clear();
  usedOccupantRooms.length = 0;
  const creeps = Game.creeps;
  for (const name in creeps) {
    const c = creeps[name];
    const pos = c.pos;
    const rn = pos.roomName;
    let map = occupantByRoom.get(rn);
    if (!map) {
      map = new Map<number, Creep>();
      occupantByRoom.set(rn, map);
    }
    if (map.size === 0) usedOccupantRooms.push(map);
    map.set(pos.x * 50 + pos.y, c);
  }

  let claimedBuilt = false;
  let tucked: Set<string> | undefined;

  // Blockers ordered here join the queue, so a whole column shuffles forward.
  const queue = [...intents.keys()];
  if (hasHeldUp) {
    // Whoever is held up for good asks first: a blocker makes one move a tick, and two creeps trading places use it up.
    const waited = (name: string): number => {
      const ticks = stuck.get(name)?.ticks ?? 0;
      return ticks >= HELD_UP_TICKS ? ticks : 0;
    };
    queue.sort((a, b) => waited(b) - waited(a));
  }
  for (const name of queue) {
    if (tucked?.has(name)) continue;
    const mover = creeps[name];
    const direction = intents.get(name);
    if (!mover || !direction || mover.fatigue > 0) continue;
    const off = DIRECTIONS[direction];
    const mpos = mover.pos;
    const mr = mpos.roomName;
    const roomOcc = occupantByRoom.get(mr);
    if (!roomOcc) continue;
    const blocker = roomOcc.get((mpos.x + off[0]) * 50 + (mpos.y + off[1]));
    if (!blocker || tucked?.has(blocker.name)) continue;
    const held = (stuck.get(mover.name)?.ticks ?? 0) >= STUCK_TICKS;
    const passesEmpty = held && Boolean(mover.memory.d) && !blocker.memory.d && blocker.store.getUsedCapacity() === 0;
    const pushes =
      hauler(mover) && !tender(mover)
        ? hauler(blocker)
          ? passesEmpty
          : !isMiner(blocker)
        : held && isMiner(mover) && waitsForLoad(blocker);
    if (isBirthTile(mr, mpos.x, mpos.y)) continue;
    if (!canSwap(blocker, mpos.x, mpos.y, pushes)) continue;
    if (intents.has(blocker.name) && !pushes) continue;
    if (pushes && heavyWorker(blocker) && !intents.has(blocker.name) && !canSwap(blocker, mpos.x, mpos.y, false)) {
      if (!claimedBuilt) {
        buildClaimedByRoom();
        claimedBuilt = true;
      }
      if (!tucked) tucked = new Set<string>();
      const roomClaimed = tuckClaimedByRoom.get(mr);
      const chain = findTuckChain(mover, blocker, roomOcc, roomClaimed, tucked);
      if (chain) {
        let ok = true;
        for (let i = chain.length - 1; i >= 0; i--) {
          const step = chain[i];
          if (step.creep.move(step.dir) !== OK) {
            ok = false;
            break;
          }
          tucked.add(step.creep.name);
          if (roomClaimed) roomClaimed.add(step.tx * 50 + step.ty);
        }
        if (ok) continue;
      }
    }
    const back = (((direction + 3) % 8) + 1) as DirectionConstant;
    if (blocker.move(back) === OK) queue.push(blocker.name);
  }
}

const SWAMP = 2;

/**
 * If an idle or waiting creep is standing on a road, reserved post, or beside a spawn or key building,
 * step it onto the best open neighbour. Empty pure-CARRY creeps prefer swamp over plain since they pay no fatigue.
 */
export function stepOffBusyTile(creep: Creep): boolean {
  syncTick();
  if (!creep.my || creep.spawning || creep.fatigue > 0 || anchored(creep)) return false;
  if (intents.has(creep.name) || working.has(creep.name) || heavyWorker(creep)) return false;
  const { roomName, x, y } = creep.pos;
  const room = Game.rooms?.[roomName];
  if (!room || typeof Game.map?.getRoomTerrain !== "function" || typeof room.lookForAt !== "function") return false;
  if (!isBusyTile(room, x, y)) return false;

  const terrain = Game.map.getRoomTerrain(roomName);
  const emptyCarry = isEmptyPureCarry(creep);
  let best: { dir: DirectionConstant; score: number } | undefined;

  for (const dir of ALL_DIRS) {
    const [dx, dy] = DIRECTIONS[dir];
    const nx = x + dx;
    const ny = y + dy;
    if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
    const tile = terrain.get(nx, ny);
    if (tile === WALL) continue;
    if (isReservedPost(roomName, nx, ny)) continue;
    if (inPeril(roomName, nx, ny) && !inPeril(roomName, x, y)) continue;
    let structs: Structure[] | undefined;
    if (typeof LOOK_STRUCTURES !== "undefined") {
      structs = room.lookForAt(LOOK_STRUCTURES, nx, ny);
      if (!structs.every(isPassable)) continue;
    }
    if (typeof LOOK_CREEPS !== "undefined" && room.lookForAt(LOOK_CREEPS, nx, ny).length > 0) continue;

    const road = isRoadAt(room, nx, ny, structs);
    const nearBldg = isNearBusyBuilding(room, nx, ny);
    const bucket = !road && !nearBldg ? 0 : !road ? 100 : 200;
    const swamp = tile === SWAMP;
    const terrainCost = emptyCarry ? (swamp ? 0 : 1) : swamp ? 10 : 0;
    const score = bucket + terrainCost;
    if (!best || score < best.score) best = { dir, score };
  }

  if (!best) return false;
  return creep.move(best.dir) === OK;
}

export function yieldCivilianTile(
  room: Room,
  x: number,
  y: number,
  forbiddenTiles: ReadonlySet<number>,
  vacatedTiles?: ReadonlySet<number>
): boolean {
  syncTick();
  if (typeof LOOK_CREEPS === "undefined" || typeof room.lookForAt !== "function") return true;
  const found = room.lookForAt(LOOK_CREEPS, x, y);
  if (found.length === 0) return true;
  const civ = found[0];
  if (!civ.my || civ.spawning || civ.fatigue > 0 || anchored(civ)) return false;
  if (typeof Game.map?.getRoomTerrain !== "function") return false;
  const terrain = Game.map.getRoomTerrain(room.name);
  let fallbackVacated: DirectionConstant | undefined;
  for (const dir of ALL_DIRS) {
    const [dx, dy] = DIRECTIONS[dir];
    const nx = x + dx;
    const ny = y + dy;
    if (nx <= 0 || nx >= 49 || ny <= 0 || ny >= 49) continue;
    if (terrain.get(nx, ny) === WALL) continue;
    const packed = ny * 50 + nx;
    if (forbiddenTiles.has(packed)) continue;
    if (isBirthTile(room.name, nx, ny)) continue;
    if (typeof LOOK_STRUCTURES !== "undefined" && !room.lookForAt(LOOK_STRUCTURES, nx, ny).every(isPassable)) continue;
    const occ = room.lookForAt(LOOK_CREEPS, nx, ny);
    if (occ.length === 0) {
      return civ.move(dir) === OK;
    }
    if (!fallbackVacated && vacatedTiles?.has(packed)) {
      fallbackVacated = dir;
    }
  }
  if (fallbackVacated !== undefined) return civ.move(fallbackVacated) === OK;
  return false;
}

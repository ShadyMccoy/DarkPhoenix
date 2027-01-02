import {
  GUARDED_COST,
  eachGuardedTile,
  hasDoors,
  isClosed,
  isGuarded,
  isGuardedTile,
  limitKey,
  roomXY
} from "../paths";
import { doorToward } from "../rooms";
import { perilIn } from "../perils";

interface GuardedRouteStep {
  exit: ExitConstant;
  room: string;
  nextExit?: ExitConstant;
  afterRoom?: string;
}

const routeCacheBlock = new Map<string, Map<string, ExitConstant[]>>();
const routeCacheAllow = new Map<string, Map<string, ExitConstant[]>>();
const guardedRouteCacheBlock = new Map<string, Map<string, GuardedRouteStep | null>>();
const guardedRouteCacheAllow = new Map<string, Map<string, GuardedRouteStep | null>>();
const STATUS_CACHE_EPOCH = 5000;
let routedLimitKey = "";
let routedRaidStamp = "";
let routedMap: unknown = null;
let routedEpoch = -1;
let routedInit = false;
let raidTick = -1;
let raidMemory: unknown = null;
let raidStamp = "";
let activeRaids = new Set<string>();
let terrainMapRef: unknown = null;
const exitCache = new WeakMap<Room, { tick: number; exits: Map<ExitConstant, RoomPosition[]> }>();
const liveRaidCache = new WeakMap<Room, { tick: number; foes: unknown; raided: boolean }>();
const midExitCache = new Map<string, Int16Array>();
const midQueryCache = new Map<string, Int16Array | null>();
const guardedMidCache = new Map<string, Int16Array | null>();
let guardedMidLimitKey = "";
const terrainExitCache = new Map<string, (RoomPosition[] | undefined)[]>();
let terrainExitCount = 0;
let lastExitTotal = 0;
let lastExitThere = 0;

function syncTerrainCaches(): void {
  const curMap = typeof Game !== "undefined" ? Game.map : null;
  if (terrainMapRef !== curMap) {
    terrainMapRef = curMap;
    terrainExitCache.clear();
    terrainExitCount = 0;
    midExitCache.clear();
    midQueryCache.clear();
    guardedMidCache.clear();
    guardedMidLimitKey = "";
  }
}

function syncRouteCaches(): void {
  raidsNow();
  const lk = limitKey();
  const curMap = typeof Game !== "undefined" ? Game.map : null;
  const epoch = Math.floor(
    (typeof Game !== "undefined" && typeof Game.time === "number" ? Game.time : 0) / STATUS_CACHE_EPOCH
  );
  if (
    !routedInit ||
    routedLimitKey !== lk ||
    routedRaidStamp !== raidStamp ||
    routedMap !== curMap ||
    routedEpoch !== epoch
  ) {
    routedInit = true;
    routedLimitKey = lk;
    routedRaidStamp = raidStamp;
    routedMap = curMap;
    routedEpoch = epoch;
    routeCacheBlock.clear();
    routeCacheAllow.clear();
    guardedRouteCacheBlock.clear();
    guardedRouteCacheAllow.clear();
  }
}

function raidsNow(tick = Game.time): Set<string> {
  const rooms = typeof Memory !== "undefined" ? Memory.opsRooms : undefined;
  if (raidTick === tick && raidMemory === rooms) return activeRaids;
  raidTick = tick;
  raidMemory = rooms;
  const next = new Set<string>();
  if (rooms) {
    for (const name in rooms) {
      const info = rooms[name];
      if ((info?.raid?.until ?? 0) > tick) next.add(name);
    }
  }
  activeRaids = next;
  raidStamp = next.size > 0 ? [...next].sort().join(",") : "";
  return activeRaids;
}

export function activeRaidStamp(): string {
  raidsNow();
  return raidStamp;
}

function isRaider(c: Creep, foes: Record<string, unknown> | undefined): boolean {
  const owner = c.owner.username;
  if (owner === "Source Keeper") return false;
  if (owner !== "Invader" && foes?.[owner] === undefined) return false;
  return c.getActiveBodyparts(ATTACK) > 0 || c.getActiveBodyparts(RANGED_ATTACK) > 0 || c.getActiveBodyparts(HEAL) > 0;
}

export function raidersIn(room: string): Creep[] {
  const live = Game.rooms[room];
  if (!live) return [];
  const hostiles = live.find(FIND_HOSTILE_CREEPS);
  if (hostiles.length === 0) return [];
  const foes = typeof Memory !== "undefined" ? Memory.opsFoes : undefined;
  const out: Creep[] = [];
  for (const c of hostiles) {
    if (isRaider(c, foes)) out.push(c);
  }
  return out;
}

function liveRaidIn(room: string, tick = Game.time): boolean {
  const live = Game.rooms[room];
  if (!live) return false;
  const foes = typeof Memory !== "undefined" ? Memory.opsFoes : undefined;
  const hit = liveRaidCache.get(live);
  if (hit && hit.tick === tick && hit.foes === foes) return hit.raided;
  const hostiles = live.find(FIND_HOSTILE_CREEPS);
  let raided = false;
  for (const c of hostiles) {
    if (isRaider(c, foes)) {
      raided = true;
      break;
    }
  }
  if (hit) {
    hit.tick = tick;
    hit.foes = foes;
    hit.raided = raided;
  } else {
    liveRaidCache.set(live, { tick, foes, raided });
  }
  return raided;
}

export function roomRaided(room: string): boolean {
  const tick = Game.time;
  return (raidTick === tick ? activeRaids : raidsNow(tick)).has(room) || liveRaidIn(room, tick);
}

function roomExitsByName(roomName: string, exitDir: ExitConstant, room?: Room): RoomPosition[] {
  syncTerrainCaches();
  if (typeof Game.map?.getRoomTerrain === "function") {
    let byDir = terrainExitCache.get(roomName);
    if (byDir !== undefined) {
      const cached = byDir[exitDir];
      if (cached !== undefined) return cached;
    }
    let terrain: RoomTerrain | undefined;
    try {
      terrain = Game.map.getRoomTerrain(roomName);
    } catch {
      terrain = undefined;
    }
    if (terrain) {
      const out: RoomPosition[] = [];
      for (let i = 0; i < 50; i++) {
        const x = exitDir === FIND_EXIT_LEFT ? 0 : exitDir === FIND_EXIT_RIGHT ? 49 : i;
        const y = exitDir === FIND_EXIT_TOP ? 0 : exitDir === FIND_EXIT_BOTTOM ? 49 : i;
        if (terrain.get(x, y) % 2 !== TERRAIN_MASK_WALL) out.push(cachedPos(x, y, roomName));
      }
      if (terrainExitCount >= 512) {
        terrainExitCache.clear();
        terrainExitCount = 0;
        byDir = undefined;
      }
      if (byDir === undefined) {
        byDir = new Array<RoomPosition[] | undefined>(8);
        terrainExitCache.set(roomName, byDir);
      }
      byDir[exitDir] = out;
      terrainExitCount++;
      return out;
    }
  }
  const liveRoom = room ?? Game.rooms?.[roomName];
  if (!liveRoom) return [];
  const tick = Game.time;
  let entry = exitCache.get(liveRoom);
  if (!entry) {
    entry = { tick, exits: new Map() };
    exitCache.set(liveRoom, entry);
  } else if (entry.tick !== tick) {
    entry.tick = tick;
    entry.exits.clear();
  }
  let exits = entry.exits.get(exitDir);
  if (exits === undefined) {
    exits = liveRoom.find(exitDir);
    entry.exits.set(exitDir, exits);
  }
  return exits;
}

const STEP_DX = [0, 0, 1, 1, 1, 0, -1, -1, -1];
const STEP_DY = [0, -1, -1, 0, 1, 1, 1, 0, -1];

interface StepCacheEntry {
  rawPath: string;
  time: number;
  destX: number;
  destY: number;
  destRoom: string;
  room: string;
  xs: number[];
  ys: number[];
  dirs: DirectionConstant[];
  hint: number;
  minIdx: number;
  lastX: number;
  lastY: number;
  lastTick: number;
  stallTicks: number;
}

const stepCache = new Map<string, StepCacheEntry>();
let stepCacheCreeps: unknown = null;
let stepCacheMemory: unknown = null;
let stepCachePruneTick = -1;

function parseMovePath(raw: string): { xs: number[]; ys: number[]; dirs: DirectionConstant[] } | null {
  const len = raw.length;
  if (len < 5) return null;
  const c0 = raw.charCodeAt(0) - 48;
  const c1 = raw.charCodeAt(1) - 48;
  const c2 = raw.charCodeAt(2) - 48;
  const c3 = raw.charCodeAt(3) - 48;
  if (c0 < 0 || c0 > 9 || c1 < 0 || c1 > 9 || c2 < 0 || c2 > 9 || c3 < 0 || c3 > 9) return null;
  let x = c0 * 10 + c1;
  let y = c2 * 10 + c3;
  const count = len - 4;
  const xs = new Array<number>(count);
  const ys = new Array<number>(count);
  const dirs = new Array<DirectionConstant>(count);
  for (let i = 0; i < count; i++) {
    const dir = raw.charCodeAt(4 + i) - 48;
    if (dir < 1 || dir > 8) return null;
    if (i > 0) {
      x += STEP_DX[dir];
      y += STEP_DY[dir];
    }
    xs[i] = x;
    ys[i] = y;
    dirs[i] = dir as DirectionConstant;
  }
  return { xs, ys, dirs };
}

function pruneStepCache(tick: number): void {
  if (stepCachePruneTick === tick || stepCache.size <= 512) return;
  stepCachePruneTick = tick;
  const creeps = Game.creeps;
  for (const name of stepCache.keys()) {
    if (!creeps[name]) stepCache.delete(name);
  }
  if (stepCache.size > 1024) stepCache.clear();
}

interface RawMove {
  path?: string;
  time?: number;
  room?: string;
  dest?: { x: number; y: number; room: string };
}

export function cachedMoveTo(creep: Creep, target: RoomPosition, opts: MoveToOpts): ScreepsReturnCode {
  if (opts.visualizePathStyle || !creep.memory) return creep.moveTo(target, opts);
  const reusePath = opts.reusePath === undefined ? 5 : Math.floor(Number(opts.reusePath));
  if (!(reusePath > 0)) return creep.moveTo(target, opts);
  if (stepCacheCreeps !== Game.creeps || stepCacheMemory !== Memory) {
    stepCache.clear();
    stepCacheCreeps = Game.creeps;
    stepCacheMemory = Memory;
  }
  const tick = Game.time;
  pruneStepCache(tick);
  // eslint-disable-next-line no-underscore-dangle
  const rawMove = creep.memory._move as RawMove | undefined;
  const pos = creep.pos;
  const px = pos.x;
  const py = pos.y;
  const roomName = pos.roomName;
  const destX = target.x;
  const destY = target.y;
  const destRoom = target.roomName;
  if (px === destX && py === destY && roomName === destRoom) return OK;
  if (
    !rawMove ||
    typeof rawMove.path !== "string" ||
    rawMove.path.length < 5 ||
    typeof rawMove.time !== "number" ||
    rawMove.room !== roomName ||
    !rawMove.dest ||
    rawMove.dest.room !== destRoom ||
    rawMove.dest.x !== destX ||
    rawMove.dest.y !== destY ||
    tick > rawMove.time + reusePath
  ) {
    stepCache.delete(creep.name);
    return creep.moveTo(target, opts);
  }
  const name = creep.name;
  let entry = stepCache.get(name);
  if (
    !entry ||
    entry.rawPath !== rawMove.path ||
    entry.time !== rawMove.time ||
    entry.room !== roomName ||
    entry.destX !== destX ||
    entry.destY !== destY ||
    entry.destRoom !== destRoom
  ) {
    const parsed = parseMovePath(rawMove.path);
    if (!parsed) {
      stepCache.delete(name);
      return creep.moveTo(target, opts);
    }
    entry = {
      rawPath: rawMove.path,
      time: rawMove.time,
      destX,
      destY,
      destRoom,
      room: roomName,
      xs: parsed.xs,
      ys: parsed.ys,
      dirs: parsed.dirs,
      hint: -1,
      minIdx: -1,
      lastX: -1,
      lastY: -1,
      lastTick: -2,
      stallTicks: 0
    };
    stepCache.set(name, entry);
  }
  if (entry.lastTick === tick - 1 && entry.lastX === px && entry.lastY === py && creep.fatigue === 0) {
    entry.stallTicks++;
  } else if (entry.lastTick !== tick) {
    entry.stallTicks = 0;
  }
  entry.lastX = px;
  entry.lastY = py;
  entry.lastTick = tick;
  if (entry.stallTicks >= 2) {
    stepCache.delete(name);
    return creep.moveTo(target, opts);
  }
  const { xs, ys, dirs } = entry;
  const len = xs.length;
  const minIdx = entry.minIdx;
  let idx = -2;
  const h = entry.hint;
  if (h >= minIdx && h >= 0 && h < len && xs[h] === px && ys[h] === py) idx = h;
  else if (h + 1 >= minIdx && h + 1 >= 0 && h + 1 < len && xs[h + 1] === px && ys[h + 1] === py) idx = h + 1;
  else {
    const start = minIdx > 0 ? minIdx : 0;
    for (let i = start; i < len; i++) {
      if (xs[i] === px && ys[i] === py) {
        idx = i;
        break;
      }
    }
  }
  if (idx === -2 && minIdx === -1) {
    const originX = xs[0] - STEP_DX[dirs[0]];
    const originY = ys[0] - STEP_DY[dirs[0]];
    if (originX === px && originY === py) idx = -1;
  }
  if (idx === -2 || idx + 1 >= len) {
    stepCache.delete(name);
    return creep.moveTo(target, opts);
  }
  const dir = dirs[idx + 1];
  if (idx >= 0) {
    const nx = xs[idx + 1];
    const ny = ys[idx + 1];
    const trimmed = (nx > 9 ? `${nx}` : `0${nx}`) + (ny > 9 ? `${ny}` : `0${ny}`) + rawMove.path.slice(4 + idx + 1);
    rawMove.path = trimmed;
    entry.rawPath = trimmed;
    xs.splice(0, idx + 1);
    ys.splice(0, idx + 1);
    dirs.splice(0, idx + 1);
    entry.hint = -1;
    entry.minIdx = -1;
  } else {
    entry.hint = idx;
  }
  const rc = creep.move(dir);
  if (rc !== OK && rc !== ERR_TIRED) {
    stepCache.delete(name);
    return creep.moveTo(target, opts);
  }
  return rc;
}

const targetPosCache = new Map<string, Map<number, RoomPosition>>();
let targetPosRooms = 0;
let targetPosCtor: unknown = null;

function cachedPos(x: number, y: number, roomName: string): RoomPosition {
  if (typeof RoomPosition === "undefined") return { x, y, roomName } as RoomPosition;
  if (targetPosCtor !== RoomPosition) {
    targetPosCache.clear();
    targetPosRooms = 0;
    targetPosCtor = RoomPosition;
  }
  let byTile = targetPosCache.get(roomName);
  if (!byTile) {
    if (targetPosRooms >= 512) {
      targetPosCache.clear();
      targetPosRooms = 0;
    }
    byTile = new Map<number, RoomPosition>();
    targetPosCache.set(roomName, byTile);
    targetPosRooms++;
  }
  const key = x * 50 + y;
  let pos = byTile.get(key);
  if (!pos) {
    pos = new RoomPosition(x, y, roomName);
    byTile.set(key, pos);
  }
  return pos;
}

const localOptsCache = new WeakMap<MoveToOpts, MoveToOpts>();
const maxRooms2OptsCache = new WeakMap<MoveToOpts, MoveToOpts>();
const wayRoundOptsCache = new WeakMap<MoveToOpts, (MoveToOpts | undefined)[]>();
const borderOptsCache3 = new WeakMap<MoveToOpts, MoveToOpts>();
const borderOptsCache20 = new WeakMap<MoveToOpts, MoveToOpts>();
const spawnAnchorCache = new Map<string, { x: number; y: number; hasSpawn: boolean; room: Room }>();
let spawnAnchorTick = -1;

function optsWithMaxRooms(opts: MoveToOpts, maxRooms: 1 | 2): MoveToOpts {
  const cache = maxRooms === 1 ? localOptsCache : maxRooms2OptsCache;
  let cached = cache.get(opts);
  if (!cached) {
    cached = { ...opts, maxRooms };
    cache.set(opts, cached);
  }
  return cached;
}

const WAY_ROUND_OPS = 20000;

function optsWithWayRound(opts: MoveToOpts, stopRange: number): MoveToOpts {
  if (stopRange < 0 || stopRange >= 16) {
    return { ...opts, range: stopRange, reusePath: 50, maxOps: WAY_ROUND_OPS };
  }
  let list = wayRoundOptsCache.get(opts);
  if (!list) {
    list = new Array<MoveToOpts | undefined>(16);
    wayRoundOptsCache.set(opts, list);
  }
  let cached = list[stopRange];
  if (!cached) {
    cached = { ...opts, range: stopRange, reusePath: 50, maxOps: WAY_ROUND_OPS };
    list[stopRange] = cached;
  }
  return cached;
}

export function stepOffBorder(creep: Creep, opts: MoveToOpts): void {
  const { x, y, roomName: room } = creep.pos;
  if (Math.min(x, y, 49 - x, 49 - y) >= 4) return;
  const tick = Game.time;
  if (spawnAnchorTick !== tick) {
    spawnAnchorCache.clear();
    spawnAnchorTick = tick;
  }
  let anchor = spawnAnchorCache.get(room);
  if (!anchor || anchor.room !== creep.room) {
    const spawn = creep.room.find(FIND_MY_SPAWNS)[0];
    anchor = spawn
      ? { x: spawn.pos.x, y: spawn.pos.y, hasSpawn: true, room: creep.room }
      : { x: 25, y: 25, hasSpawn: false, room: creep.room };
    spawnAnchorCache.set(room, anchor);
  }
  const cache = anchor.hasSpawn ? borderOptsCache3 : borderOptsCache20;
  let borderOpts = cache.get(opts);
  if (!borderOpts) {
    borderOpts = { ...opts, range: anchor.hasSpawn ? 3 : 20, maxRooms: 1 };
    cache.set(opts, borderOpts);
  }
  cachedMoveTo(creep, cachedPos(anchor.x, anchor.y, room), borderOpts);
}

function roomManhattan(a: string, b: string): number {
  const pa = roomXY(a);
  const pb = roomXY(b);
  return Math.abs(pa.rx - pb.rx) + Math.abs(pa.ry - pb.ry);
}

export function nextExitsToward(fromRoom: string, toRoom: string, allowRaids = false): ExitConstant[] {
  syncRouteCaches();
  const cache = allowRaids ? routeCacheAllow : routeCacheBlock;
  let inner = cache.get(fromRoom);
  if (inner !== undefined) {
    const cached = inner.get(toRoom);
    if (cached !== undefined) return cached;
  } else {
    inner = new Map<string, ExitConstant[]>();
    cache.set(fromRoom, inner);
  }
  const homeStatus =
    typeof Game.map?.getRoomStatus === "function" ? Game.map.getRoomStatus(fromRoom)?.status : undefined;
  if (homeStatus !== undefined && Game.map.getRoomStatus(toRoom)?.status !== homeStatus) {
    const empty: ExitConstant[] = [];
    inner.set(toRoom, empty);
    return empty;
  }
  const raids = allowRaids ? undefined : activeRaids;
  const barred = (name: string): boolean =>
    (homeStatus !== undefined && Game.map.getRoomStatus(name)?.status !== homeStatus) ||
    ((isClosed(name) || isGuarded(name) || Boolean(raids?.has(name))) && name !== toRoom);
  const routeCallback = (name: string): number => (barred(name) ? Infinity : 1);
  const route = Game.map.findRoute(fromRoom, toRoom, { routeCallback });
  if (!Array.isArray(route) || route.length === 0) {
    const empty: ExitConstant[] = [];
    inner.set(toRoom, empty);
    return empty;
  }
  const minHops = route.length;
  if (minHops === 1) {
    const single = [route[0].exit];
    inner.set(toRoom, single);
    return single;
  }
  const exits = typeof Game.map.describeExits === "function" ? Game.map.describeExits(fromRoom) : null;
  if (!exits) {
    const single = [route[0].exit];
    inner.set(toRoom, single);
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
  inner.set(toRoom, out);
  return out;
}

function nextRouteThroughGuarded(fromRoom: string, toRoom: string, allowRaids: boolean): GuardedRouteStep | null {
  syncRouteCaches();
  const cache = allowRaids ? guardedRouteCacheAllow : guardedRouteCacheBlock;
  let inner = cache.get(fromRoom);
  if (inner !== undefined) {
    const cached = inner.get(toRoom);
    if (cached !== undefined) return cached;
  } else {
    inner = new Map<string, GuardedRouteStep | null>();
    cache.set(fromRoom, inner);
  }
  const homeStatus =
    typeof Game.map?.getRoomStatus === "function" ? Game.map.getRoomStatus(fromRoom)?.status : undefined;
  if (homeStatus !== undefined && Game.map.getRoomStatus(toRoom)?.status !== homeStatus) {
    inner.set(toRoom, null);
    return null;
  }
  const raids = allowRaids ? undefined : activeRaids;
  const barred = (name: string): boolean =>
    (homeStatus !== undefined && Game.map.getRoomStatus(name)?.status !== homeStatus) ||
    ((isClosed(name) || Boolean(raids?.has(name))) && name !== toRoom);
  const routeCallback = (name: string): number =>
    barred(name) ? Infinity : isGuarded(name) && name !== toRoom ? 10 : 1;
  const route = Game.map.findRoute(fromRoom, toRoom, { routeCallback });
  if (!Array.isArray(route) || route.length === 0) {
    inner.set(toRoom, null);
    return null;
  }
  const step: GuardedRouteStep = {
    exit: route[0].exit,
    room: route[0].room,
    nextExit: route[1]?.exit,
    afterRoom: route[1]?.room
  };
  inner.set(toRoom, step);
  return step;
}

/** Every way there goes through a raid: nobody but guards and scouts sets out. */
export const wayRaided = (from: string, to: string): boolean =>
  from !== to &&
  raidsNow().size > 0 &&
  nextExitsToward(from, to).length === 0 &&
  nextExitsToward(from, to, true).length > 0;

function oppositeExit(exit: ExitConstant): ExitConstant {
  if (exit === FIND_EXIT_TOP) return FIND_EXIT_BOTTOM;
  if (exit === FIND_EXIT_BOTTOM) return FIND_EXIT_TOP;
  if (exit === FIND_EXIT_LEFT) return FIND_EXIT_RIGHT;
  return FIND_EXIT_LEFT;
}

function midExitDistances(
  fromRoom: string,
  exitDir: ExitConstant,
  targetRoom: string,
  targetX: number,
  targetY: number
): Int16Array | null {
  if (typeof Game.map.describeExits !== "function" || typeof Game.map.getRoomTerrain !== "function") return null;
  syncTerrainCaches();
  const qKey = `${fromRoom}:${exitDir}:${targetRoom}:${targetX},${targetY}`;
  const qCached = midQueryCache.get(qKey);
  if (qCached !== undefined) return qCached;
  const storeQuery = (val: Int16Array | null): Int16Array | null => {
    if (midQueryCache.size >= 256) midQueryCache.clear();
    midQueryCache.set(qKey, val);
    return val;
  };
  const fromExits = Game.map.describeExits(fromRoom);
  const midRoom = fromExits?.[exitDir];
  if (!midRoom) return storeQuery(null);
  const midExits = Game.map.describeExits(midRoom);
  if (!midExits) return storeQuery(null);
  let targetDir: ExitConstant | 0 = 0;
  for (const k in midExits) {
    if (midExits[k as unknown as ExitKey] === targetRoom) {
      targetDir = Number(k) as ExitConstant;
      break;
    }
  }
  if (targetDir === 0) return storeQuery(null);
  const entryDir = oppositeExit(exitDir);
  const key = `${midRoom}:${entryDir}:${targetDir}:${targetX},${targetY}`;
  const cached = midExitCache.get(key);
  if (cached !== undefined) return storeQuery(cached);
  let terrain: RoomTerrain;
  try {
    terrain = Game.map.getRoomTerrain(midRoom);
  } catch {
    return null;
  }
  const raw = typeof terrain.getRawBuffer === "function" ? terrain.getRawBuffer() : undefined;
  const dist = new Int16Array(2500);
  dist.fill(-1);
  const buckets: number[][] = [];
  let minD = Infinity;
  let maxD = -1;
  const push = (idx: number, d: number): void => {
    const prev = dist[idx];
    if (prev !== -1 && prev <= d) return;
    dist[idx] = d;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
    const b = buckets[d];
    if (b) b.push(idx);
    else buckets[d] = [idx];
  };
  for (let i = 0; i < 50; i++) {
    const sx = targetDir === FIND_EXIT_LEFT ? 0 : targetDir === FIND_EXIT_RIGHT ? 49 : i;
    const sy = targetDir === FIND_EXIT_TOP ? 0 : targetDir === FIND_EXIT_BOTTOM ? 49 : i;
    const idx = sy * 50 + sx;
    if (raw ? raw[idx] % 2 === TERRAIN_MASK_WALL : terrain.get(sx, sy) % 2 === TERRAIN_MASK_WALL) {
      dist[idx] = -2;
      continue;
    }
    const lx = targetDir === FIND_EXIT_LEFT ? 49 : targetDir === FIND_EXIT_RIGHT ? 0 : sx;
    const ly = targetDir === FIND_EXIT_TOP ? 49 : targetDir === FIND_EXIT_BOTTOM ? 0 : sy;
    const dx = lx > targetX ? lx - targetX : targetX - lx;
    const dy = ly > targetY ? ly - targetY : targetY - ly;
    push(idx, (dx > dy ? dx : dy) + 1);
  }
  if (maxD < 0) return storeQuery(null);
  for (let d = minD; d <= maxD; d++) {
    const b = buckets[d];
    if (!b) continue;
    const nd = d + 1;
    for (const idx of b) {
      if (dist[idx] !== d) continue;
      const x = idx % 50;
      const y = (idx - x) / 50;
      const xMin = x > 0 ? x - 1 : 0;
      const xMax = x < 49 ? x + 1 : 49;
      const yMin = y > 0 ? y - 1 : 0;
      const yMax = y < 49 ? y + 1 : 49;
      for (let ny = yMin; ny <= yMax; ny++) {
        const row = ny * 50;
        for (let nx = xMin; nx <= xMax; nx++) {
          const ni = row + nx;
          if (ni === idx) continue;
          const prev = dist[ni];
          if (prev !== -1 && prev <= nd) continue;
          if (raw ? raw[ni] % 2 === TERRAIN_MASK_WALL : terrain.get(nx, ny) % 2 === TERRAIN_MASK_WALL) {
            dist[ni] = -2;
            continue;
          }
          dist[ni] = nd;
          if (nd > maxD) maxD = nd;
          const nb = buckets[nd];
          if (nb) nb.push(ni);
          else buckets[nd] = [ni];
        }
      }
    }
  }
  const out = new Int16Array(50);
  for (let i = 0; i < 50; i++) {
    const ex = entryDir === FIND_EXIT_LEFT ? 0 : entryDir === FIND_EXIT_RIGHT ? 49 : i;
    const ey = entryDir === FIND_EXIT_TOP ? 0 : entryDir === FIND_EXIT_BOTTOM ? 49 : i;
    const v = dist[ey * 50 + ex];
    out[i] = v < 0 ? -1 : v;
  }
  if (midExitCache.size >= 128) midExitCache.clear();
  midExitCache.set(key, out);
  return storeQuery(out);
}

const GUARDED_EXIT_PENALTY = 1000;

function guardedMidExitDistances(
  midRoom: string,
  entryDir: ExitConstant,
  targetExitDir: ExitConstant,
  afterRoom?: string
): Int16Array | null {
  if (typeof Game.map?.getRoomTerrain !== "function") return null;
  syncTerrainCaches();
  const lk = limitKey();
  if (guardedMidLimitKey !== lk) {
    guardedMidLimitKey = lk;
    guardedMidCache.clear();
  }
  const key = `${midRoom}:${entryDir}:${targetExitDir}:${afterRoom ?? ""}`;
  const cached = guardedMidCache.get(key);
  if (cached !== undefined) return cached;
  let terrain: RoomTerrain;
  try {
    terrain = Game.map.getRoomTerrain(midRoom);
  } catch {
    return null;
  }
  const raw = typeof terrain.getRawBuffer === "function" ? terrain.getRawBuffer() : undefined;
  const stepCost = new Uint8Array(2500);
  for (let y = 0; y < 50; y++) {
    const row = y * 50;
    for (let x = 0; x < 50; x++) {
      const idx = row + x;
      const mask = raw ? raw[idx] : terrain.get(x, y);
      stepCost[idx] = mask % 2 === TERRAIN_MASK_WALL ? 0 : mask === TERRAIN_MASK_SWAMP ? 5 : 1;
    }
  }
  eachGuardedTile(midRoom, (x, y) => {
    const idx = y * 50 + x;
    if (stepCost[idx] > 0) stepCost[idx] = GUARDED_COST;
  });
  const dist = new Int32Array(2500);
  dist.fill(-1);
  const heapIdx: number[] = [];
  const heapDist: number[] = [];
  const push = (idx: number, d: number): void => {
    const prev = dist[idx];
    if (prev !== -1 && prev <= d) return;
    dist[idx] = d;
    let i = heapIdx.length;
    heapIdx.push(idx);
    heapDist.push(d);
    while (i > 0) {
      const p = Math.floor((i - 1) / 2);
      if (heapDist[p] <= d) break;
      heapIdx[i] = heapIdx[p];
      heapDist[i] = heapDist[p];
      i = p;
    }
    heapIdx[i] = idx;
    heapDist[i] = d;
  };
  const afterGuarded = afterRoom !== undefined && isGuarded(afterRoom);
  for (let i = 0; i < 50; i++) {
    const sx = targetExitDir === FIND_EXIT_LEFT ? 0 : targetExitDir === FIND_EXIT_RIGHT ? 49 : i;
    const sy = targetExitDir === FIND_EXIT_TOP ? 0 : targetExitDir === FIND_EXIT_BOTTOM ? 49 : i;
    const idx = sy * 50 + sx;
    const sc = stepCost[idx];
    if (sc === 0) continue;
    let cost = sc;
    if (afterGuarded) {
      const lx = targetExitDir === FIND_EXIT_LEFT ? 49 : targetExitDir === FIND_EXIT_RIGHT ? 0 : sx;
      const ly = targetExitDir === FIND_EXIT_TOP ? 49 : targetExitDir === FIND_EXIT_BOTTOM ? 0 : sy;
      if (isGuardedTile(afterRoom!, lx, ly)) cost += GUARDED_COST;
    }
    push(idx, cost);
  }
  if (heapIdx.length === 0) {
    if (guardedMidCache.size >= 128) guardedMidCache.clear();
    guardedMidCache.set(key, null);
    return null;
  }
  while (heapIdx.length > 0) {
    const idx = heapIdx[0];
    const d = heapDist[0];
    const lastIdx = heapIdx.pop()!;
    const lastD = heapDist.pop()!;
    if (heapIdx.length > 0) {
      const len = heapIdx.length;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let best = i;
        let bestD = lastD;
        if (l < len && heapDist[l] < bestD) {
          best = l;
          bestD = heapDist[l];
        }
        if (r < len && heapDist[r] < bestD) {
          best = r;
        }
        if (best === i) break;
        heapIdx[i] = heapIdx[best];
        heapDist[i] = heapDist[best];
        i = best;
      }
      heapIdx[i] = lastIdx;
      heapDist[i] = lastD;
    }
    if (d !== dist[idx]) continue;
    const x = idx % 50;
    const y = (idx - x) / 50;
    const xMin = x > 0 ? x - 1 : 0;
    const xMax = x < 49 ? x + 1 : 49;
    const yMin = y > 0 ? y - 1 : 0;
    const yMax = y < 49 ? y + 1 : 49;
    for (let ny = yMin; ny <= yMax; ny++) {
      const row = ny * 50;
      for (let nx = xMin; nx <= xMax; nx++) {
        const ni = row + nx;
        if (ni === idx) continue;
        const sc = stepCost[ni];
        if (sc === 0) continue;
        const nd = d + sc;
        const prev = dist[ni];
        if (prev === -1 || nd < prev) push(ni, nd);
      }
    }
  }
  const out = new Int16Array(50);
  for (let i = 0; i < 50; i++) {
    const ex = entryDir === FIND_EXIT_LEFT ? 0 : entryDir === FIND_EXIT_RIGHT ? 49 : i;
    const ey = entryDir === FIND_EXIT_TOP ? 0 : entryDir === FIND_EXIT_BOTTOM ? 49 : i;
    const v = dist[ey * 50 + ex];
    out[i] = v < 0 ? -1 : v > 30000 ? 30000 : v;
  }
  if (guardedMidCache.size >= 128) guardedMidCache.clear();
  guardedMidCache.set(key, out);
  return out;
}

function bestExitCandidateByName(
  roomName: string,
  room: Room | undefined,
  cx: number,
  cy: number,
  exitDir: ExitConstant,
  destX: number,
  destY: number,
  midDist?: Int16Array | null,
  nextRoom?: string
): RoomPosition | null {
  const exits = roomExitsByName(roomName, exitDir, room);
  const len = exits.length;
  if (len === 0) return null;
  const adjX = exitDir === FIND_EXIT_LEFT ? 0 : exitDir === FIND_EXIT_RIGHT ? 49 : -1;
  const adjXVal = exitDir === FIND_EXIT_LEFT ? -1 : 50;
  const adjY = exitDir === FIND_EXIT_TOP ? 0 : exitDir === FIND_EXIT_BOTTOM ? 49 : -1;
  const adjYVal = exitDir === FIND_EXIT_TOP ? -1 : 50;
  const horiz = exitDir === FIND_EXIT_LEFT || exitDir === FIND_EXIT_RIGHT;
  const hereGuarded = isGuarded(roomName);
  const nextGuarded = !midDist && nextRoom !== undefined && isGuarded(nextRoom);
  let best: RoomPosition | null = null;
  let bestTotal = Infinity;
  let bestThere = Infinity;
  for (let i = 0; i < len; i++) {
    const e = exits[i];
    const ex0 = e.x;
    const ey0 = e.y;
    let dThere: number;
    if (midDist) {
      const dMid = midDist[horiz ? ey0 : ex0];
      if (dMid < 0) continue;
      dThere = dMid;
    } else {
      const ex = ex0 === adjX ? adjXVal : ex0;
      const ey = ey0 === adjY ? adjYVal : ey0;
      const tx = destX > ex ? destX - ex : ex - destX;
      const ty = destY > ey ? destY - ey : ey - destY;
      dThere = tx > ty ? tx : ty;
    }
    if (hereGuarded && isGuardedTile(roomName, ex0, ey0)) dThere += GUARDED_EXIT_PENALTY;
    if (nextGuarded) {
      const landX = exitDir === FIND_EXIT_LEFT ? 49 : exitDir === FIND_EXIT_RIGHT ? 0 : ex0;
      const landY = exitDir === FIND_EXIT_TOP ? 49 : exitDir === FIND_EXIT_BOTTOM ? 0 : ey0;
      if (isGuardedTile(nextRoom!, landX, landY)) dThere += GUARDED_EXIT_PENALTY;
    }
    const hx = cx > ex0 ? cx - ex0 : ex0 - cx;
    const hy = cy > ey0 ? cy - ey0 : ey0 - cy;
    const dHere = hx > hy ? hx : hy;
    const total = dHere + dThere;
    if (total < bestTotal || (total === bestTotal && dThere < bestThere)) {
      best = e;
      bestTotal = total;
      bestThere = dThere;
    }
  }
  if (best === null) return null;
  lastExitTotal = bestTotal;
  lastExitThere = bestThere;
  return best;
}

function bestExitCandidate(
  room: Room,
  cx: number,
  cy: number,
  exitDir: ExitConstant,
  destX: number,
  destY: number,
  midDist?: Int16Array | null,
  nextRoom?: string
): RoomPosition | null {
  return bestExitCandidateByName(room.name, room, cx, cy, exitDir, destX, destY, midDist, nextRoom);
}

function tryMoveToExit(
  creep: Creep,
  creepRoom: Room,
  roomName: string,
  cx: number,
  cy: number,
  edgeCode: ExitConstant | 0,
  exitDir: ExitConstant,
  cand: RoomPosition,
  destX: number,
  destY: number,
  midDist: Int16Array | null,
  localOpts: MoveToOpts,
  nextRoom?: string
): boolean {
  if (edgeCode !== 0 && exitCodeXY(cand.x, cand.y) === edgeCode) {
    creep.move(exitDirOf(edgeCode));
    return true;
  }
  if (cachedMoveTo(creep, cand, localOpts) !== ERR_NO_PATH) return true;
  const exits = roomExitsByName(roomName, exitDir, creepRoom);
  if (exits.length <= 1) return false;
  const horiz = exitDir === FIND_EXIT_LEFT || exitDir === FIND_EXIT_RIGHT;
  const sorted = exits.slice().sort((a, b) => (horiz ? a.y - b.y : a.x - b.x));
  const spans: RoomPosition[][] = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    const delta = horiz ? cur.y - prev.y : cur.x - prev.x;
    if (delta > 1) spans.push([cur]);
    else spans[spans.length - 1].push(cur);
  }
  if (spans.length <= 1) return false;
  const adjX = exitDir === FIND_EXIT_LEFT ? 0 : exitDir === FIND_EXIT_RIGHT ? 49 : -1;
  const adjXVal = exitDir === FIND_EXIT_LEFT ? -1 : 50;
  const adjY = exitDir === FIND_EXIT_TOP ? 0 : exitDir === FIND_EXIT_BOTTOM ? 49 : -1;
  const adjYVal = exitDir === FIND_EXIT_TOP ? -1 : 50;
  const hereGuarded = isGuarded(roomName);
  const nextGuarded = !midDist && nextRoom !== undefined && isGuarded(nextRoom);
  const alts: { pos: RoomPosition; total: number; there: number }[] = [];
  for (const span of spans) {
    if (span.some(e => e.x === cand.x && e.y === cand.y)) continue;
    let best: RoomPosition | null = null;
    let bestTotal = Infinity;
    let bestThere = Infinity;
    for (const e of span) {
      const ex0 = e.x;
      const ey0 = e.y;
      let dThere: number;
      if (midDist) {
        const dMid = midDist[horiz ? ey0 : ex0];
        if (dMid < 0) continue;
        dThere = dMid;
      } else {
        const ex = ex0 === adjX ? adjXVal : ex0;
        const ey = ey0 === adjY ? adjYVal : ey0;
        const tx = destX > ex ? destX - ex : ex - destX;
        const ty = destY > ey ? destY - ey : ey - destY;
        dThere = tx > ty ? tx : ty;
      }
      if (hereGuarded && isGuardedTile(roomName, ex0, ey0)) dThere += GUARDED_EXIT_PENALTY;
      if (nextGuarded) {
        const landX = exitDir === FIND_EXIT_LEFT ? 49 : exitDir === FIND_EXIT_RIGHT ? 0 : ex0;
        const landY = exitDir === FIND_EXIT_TOP ? 49 : exitDir === FIND_EXIT_BOTTOM ? 0 : ey0;
        if (isGuardedTile(nextRoom!, landX, landY)) dThere += GUARDED_EXIT_PENALTY;
      }
      const hx = cx > ex0 ? cx - ex0 : ex0 - cx;
      const hy = cy > ey0 ? cy - ey0 : ey0 - cy;
      const dHere = hx > hy ? hx : hy;
      const total = dHere + dThere;
      if (total < bestTotal || (total === bestTotal && dThere < bestThere)) {
        best = e;
        bestTotal = total;
        bestThere = dThere;
      }
    }
    if (best !== null) alts.push({ pos: best, total: bestTotal, there: bestThere });
  }
  alts.sort((a, b) => a.total - b.total || a.there - b.there);
  for (const alt of alts) {
    if (cachedMoveTo(creep, alt.pos, localOpts) !== ERR_NO_PATH) return true;
  }
  return false;
}

export function orderedExitTargets(
  roomName: string,
  cx: number,
  cy: number,
  targetRoom: string,
  targetX: number,
  targetY: number,
  exitDirs: ExitConstant[]
): { dir: ExitConstant; x: number; y: number }[] {
  const dirCount = exitDirs.length;
  if (dirCount === 0) return [];
  const from = roomXY(roomName);
  const to = roomXY(targetRoom);
  const destX = (to.rx - from.rx) * 50 + targetX;
  const destY = (to.ry - from.ry) * 50 + targetY;
  const twoHop = Math.abs(to.rx - from.rx) + Math.abs(to.ry - from.ry) === 2;
  const liveRoom = typeof Game !== "undefined" ? Game.rooms?.[roomName] : undefined;
  if (dirCount === 1) {
    const dir = exitDirs[0];
    const cand = bestExitCandidateByName(
      roomName,
      liveRoom,
      cx,
      cy,
      dir,
      destX,
      destY,
      twoHop ? midExitDistances(roomName, dir, targetRoom, targetX, targetY) : null
    );
    return cand ? [{ dir, x: cand.x, y: cand.y }] : [];
  }
  const candidates: { dir: ExitConstant; x: number; y: number; total: number; there: number }[] = [];
  for (let i = 0; i < dirCount; i++) {
    const dir = exitDirs[i];
    const cand = bestExitCandidateByName(
      roomName,
      liveRoom,
      cx,
      cy,
      dir,
      destX,
      destY,
      twoHop ? midExitDistances(roomName, dir, targetRoom, targetX, targetY) : null
    );
    if (cand) candidates.push({ dir, x: cand.x, y: cand.y, total: lastExitTotal, there: lastExitThere });
  }
  candidates.sort((a, b) => a.total - b.total || a.there - b.there);
  return candidates.map(({ dir, x, y }) => ({ dir, x, y }));
}

function exitCodeXY(x: number, y: number): ExitConstant | 0 {
  if (y === 0) return FIND_EXIT_TOP;
  if (y === 49) return FIND_EXIT_BOTTOM;
  if (x === 0) return FIND_EXIT_LEFT;
  if (x === 49) return FIND_EXIT_RIGHT;
  return 0;
}

function exitDirOf(exit: ExitConstant): DirectionConstant {
  if (exit === FIND_EXIT_TOP) return TOP;
  if (exit === FIND_EXIT_BOTTOM) return BOTTOM;
  if (exit === FIND_EXIT_LEFT) return LEFT;
  return RIGHT;
}

export function exitEdgeOf(pos: { x: number; y: number }): { exit: ExitConstant; dir: DirectionConstant } | null {
  const exit = exitCodeXY(pos.x, pos.y);
  return exit === 0 ? null : { exit, dir: exitDirOf(exit) };
}

const DEFAULT_MOVE_OPTS: MoveToOpts = { reusePath: 10 };
const DEFAULT_LOCAL_OPTS: MoveToOpts = { reusePath: 10, maxRooms: 1 };

export function moveToward(
  creep: Creep,
  target: { x: number; y: number; room: string },
  stopRange: number,
  opts: MoveToOpts = DEFAULT_MOVE_OPTS
): boolean {
  const pos = creep.pos;
  const x = pos.x;
  const y = pos.y;
  const roomName = pos.roomName;
  let targetRoom = target.room;
  let targetX = target.x;
  let targetY = target.y;
  let range = stopRange;
  if (roomName === targetRoom) {
    const dx = x > targetX ? x - targetX : targetX - x;
    const dy = y > targetY ? y - targetY : targetY - y;
    if ((dx > dy ? dx : dy) <= range) return true;
    cachedMoveTo(creep, cachedPos(targetX, targetY, targetRoom), opts);
    return false;
  }
  const job = creep.memory.job;
  const allowRaids = job !== undefined && (job.startsWith("guard:") || job.startsWith("scout:"));
  if (!allowRaids && targetRoom !== creep.memory.opRoom && roomRaided(targetRoom)) {
    stepOffBorder(creep, opts);
    return false;
  }
  if (hasDoors()) {
    const door = doorToward({ room: roomName, x, y }, targetRoom);
    if (door) {
      if (door.room === roomName) {
        const doorOpts =
          opts.maxRooms !== undefined
            ? opts
            : opts === DEFAULT_MOVE_OPTS
            ? DEFAULT_LOCAL_OPTS
            : optsWithMaxRooms(opts, 1);
        cachedMoveTo(creep, cachedPos(door.x, door.y, door.room), doorOpts);
        return false;
      }
      targetRoom = door.room;
      targetX = door.x;
      targetY = door.y;
      range = 0;
    }
  }
  if (
    (perilIn(roomName) !== undefined || perilIn(targetRoom) !== undefined) &&
    roomManhattan(roomName, targetRoom) === 1
  ) {
    if (cachedMoveTo(creep, cachedPos(targetX, targetY, targetRoom), optsWithMaxRooms(opts, 2)) !== ERR_NO_PATH)
      return false;
  }
  const guardedHere = isGuarded(roomName);
  const exitDirs = nextExitsToward(roomName, targetRoom, allowRaids);
  const dirCount = exitDirs.length;
  const creepRoom = creep.room;
  const from = roomXY(roomName);
  const to = roomXY(targetRoom);
  const destX = (to.rx - from.rx) * 50 + targetX;
  const destY = (to.ry - from.ry) * 50 + targetY;
  const twoHop = Math.abs(to.rx - from.rx) + Math.abs(to.ry - from.ry) === 2;
  const edgeCode = exitCodeXY(x, y);
  const localOpts =
    opts.maxRooms !== undefined ? opts : opts === DEFAULT_MOVE_OPTS ? DEFAULT_LOCAL_OPTS : optsWithMaxRooms(opts, 1);
  if (dirCount === 0) {
    if (!allowRaids && !guardedHere && wayRaided(roomName, targetRoom)) {
      stepOffBorder(creep, opts);
      return false;
    }
    const guardedStep = nextRouteThroughGuarded(roomName, targetRoom, allowRaids);
    if (guardedStep === null) {
      if (
        !allowRaids &&
        !guardedHere &&
        raidsNow().size > 0 &&
        nextRouteThroughGuarded(roomName, targetRoom, true) !== null
      ) {
        stepOffBorder(creep, opts);
        return false;
      }
      cachedMoveTo(creep, cachedPos(targetX, targetY, targetRoom), optsWithWayRound(opts, range));
      return false;
    }
    const midDist =
      isGuarded(guardedStep.room) && guardedStep.nextExit !== undefined
        ? guardedMidExitDistances(
            guardedStep.room,
            oppositeExit(guardedStep.exit),
            guardedStep.nextExit,
            guardedStep.afterRoom
          )
        : twoHop
        ? midExitDistances(roomName, guardedStep.exit, targetRoom, targetX, targetY)
        : null;
    const cand = bestExitCandidate(creepRoom, x, y, guardedStep.exit, destX, destY, midDist, guardedStep.room);
    if (
      cand !== null &&
      tryMoveToExit(
        creep,
        creepRoom,
        roomName,
        x,
        y,
        edgeCode,
        guardedStep.exit,
        cand,
        destX,
        destY,
        midDist,
        localOpts,
        guardedStep.room
      )
    ) {
      return false;
    }
    if (
      !allowRaids &&
      !guardedHere &&
      raidsNow().size > 0 &&
      nextRouteThroughGuarded(roomName, targetRoom, true) !== null
    ) {
      stepOffBorder(creep, opts);
      return false;
    }
    cachedMoveTo(creep, cachedPos(targetX, targetY, targetRoom), optsWithWayRound(opts, range));
    return false;
  }
  const exitsMap = typeof Game.map?.describeExits === "function" ? Game.map.describeExits(roomName) : null;
  if (dirCount === 1) {
    const d0 = exitDirs[0];
    const next0 = exitsMap?.[d0 as unknown as ExitKey];
    const mid0 = twoHop ? midExitDistances(roomName, d0, targetRoom, targetX, targetY) : null;
    const cand = bestExitCandidate(creepRoom, x, y, d0, destX, destY, mid0, next0);
    if (
      cand !== null &&
      tryMoveToExit(creep, creepRoom, roomName, x, y, edgeCode, d0, cand, destX, destY, mid0, localOpts, next0)
    ) {
      return false;
    }
  } else if (dirCount === 2) {
    const d0 = exitDirs[0];
    const d1 = exitDirs[1];
    const next0 = exitsMap?.[d0 as unknown as ExitKey];
    const next1 = exitsMap?.[d1 as unknown as ExitKey];
    const mid0 = twoHop ? midExitDistances(roomName, d0, targetRoom, targetX, targetY) : null;
    const mid1 = twoHop ? midExitDistances(roomName, d1, targetRoom, targetX, targetY) : null;
    let p0 = bestExitCandidate(creepRoom, x, y, d0, destX, destY, mid0, next0);
    const t0 = lastExitTotal;
    const th0 = lastExitThere;
    let p1 = bestExitCandidate(creepRoom, x, y, d1, destX, destY, mid1, next1);
    let r0 = d0;
    let r1 = d1;
    let m0 = mid0;
    let m1 = mid1;
    let nr0 = next0;
    let nr1 = next1;
    if (p0 !== null && p1 !== null && (lastExitTotal < t0 || (lastExitTotal === t0 && lastExitThere < th0))) {
      const tmp = p0;
      p0 = p1;
      p1 = tmp;
      r0 = d1;
      r1 = d0;
      m0 = mid1;
      m1 = mid0;
      nr0 = next1;
      nr1 = next0;
    }
    if (
      p0 !== null &&
      tryMoveToExit(creep, creepRoom, roomName, x, y, edgeCode, r0, p0, destX, destY, m0, localOpts, nr0)
    ) {
      return false;
    }
    if (
      p1 !== null &&
      tryMoveToExit(creep, creepRoom, roomName, x, y, edgeCode, r1, p1, destX, destY, m1, localOpts, nr1)
    ) {
      return false;
    }
  } else {
    const candidates: {
      dir: ExitConstant;
      pos: RoomPosition;
      mid: Int16Array | null;
      nextRoom?: string;
      total: number;
      there: number;
    }[] = [];
    for (let i = 0; i < dirCount; i++) {
      const dir = exitDirs[i];
      const nextRoom = exitsMap?.[dir as unknown as ExitKey];
      const mid = twoHop ? midExitDistances(roomName, dir, targetRoom, targetX, targetY) : null;
      const cand = bestExitCandidate(creepRoom, x, y, dir, destX, destY, mid, nextRoom);
      if (cand !== null) {
        candidates.push({ dir, pos: cand, mid, nextRoom, total: lastExitTotal, there: lastExitThere });
      }
    }
    candidates.sort((a, b) => a.total - b.total || a.there - b.there);
    for (const c of candidates) {
      if (
        tryMoveToExit(
          creep,
          creepRoom,
          roomName,
          x,
          y,
          edgeCode,
          c.dir,
          c.pos,
          destX,
          destY,
          c.mid,
          localOpts,
          c.nextRoom
        )
      ) {
        return false;
      }
    }
  }
  if (!allowRaids && raidsNow().size > 0 && nextExitsToward(roomName, targetRoom, true).length > 0) {
    stepOffBorder(creep, opts);
    return false;
  }
  cachedMoveTo(creep, cachedPos(targetX, targetY, targetRoom), opts);
  return false;
}

export function blockStructures(room: Room, costs: CostMatrix): void {
  const blocks = (s: Structure): boolean => (OBSTACLE_OBJECT_TYPES as string[]).includes(s.structureType);
  for (const s of room.find(FIND_STRUCTURES).filter(blocks)) costs.set(s.pos.x, s.pos.y, 255);
}

export function stepAway(creep: Creep, foes: RoomPosition[], gap = 6): void {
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

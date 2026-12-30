import { isClosed, isGuarded, limitKey, roomXY } from "../paths";
import { nodeRange, range } from "./shared";
import { doorToward } from "../rooms";
import { perilIn } from "../perils";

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

export function raidersIn(room: string): Creep[] {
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

export function roomRaided(room: string): boolean {
  return raidsNow().has(room) || liveRaidIn(room);
}

function routeCacheKey(): string {
  raidsNow();
  return `${limitKey()}#${raidStamp}`;
}

export function stepOffBorder(creep: Creep, opts: MoveToOpts): void {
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

export function nextExitsToward(fromRoom: string, toRoom: string, allowRaids = false): ExitConstant[] {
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

export function exitEdgeOf(pos: { x: number; y: number }): { exit: ExitConstant; dir: DirectionConstant } | null {
  if (pos.y === 0) return { exit: FIND_EXIT_TOP, dir: TOP };
  if (pos.y === 49) return { exit: FIND_EXIT_BOTTOM, dir: BOTTOM };
  if (pos.x === 0) return { exit: FIND_EXIT_LEFT, dir: LEFT };
  if (pos.x === 49) return { exit: FIND_EXIT_RIGHT, dir: RIGHT };
  return null;
}

const WAY_ROUND_OPS = 20000;

export function moveToward(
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
    if (creep.moveTo(new RoomPosition(target.x, target.y, target.room), { ...opts, maxRooms: 2 }) !== ERR_NO_PATH)
      return false;
  }
  if (creep.room.name !== target.room) {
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

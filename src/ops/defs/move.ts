import { hasDoors, isClosed, isGuarded, limitKey, roomXY } from "../paths";
import { doorToward } from "../rooms";
import { nodeRange } from "./shared";
import { perilIn } from "../perils";

const routeCache = new Map<string, ExitConstant[]>();
let routedLimitKey = "";
let routedRaidStamp = "";
let routedInit = false;
let raidTick = -1;
let raidStamp = "";
let activeRaids = new Set<string>();
const exitCache = new WeakMap<Room, { tick: number; exits: Map<ExitConstant, RoomPosition[]> }>();
const liveRaidCache = new WeakMap<Room, { tick: number; foes: unknown; raided: boolean }>();
let lastExitTotal = 0;
let lastExitThere = 0;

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

function liveRaidIn(room: string): boolean {
  const live = Game.rooms[room];
  if (!live) return false;
  const tick = Game.time;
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
  return raidsNow().has(room) || liveRaidIn(room);
}

function roomExits(room: Room, exitDir: ExitConstant): RoomPosition[] {
  const tick = Game.time;
  let entry = exitCache.get(room);
  if (!entry) {
    entry = { tick, exits: new Map() };
    exitCache.set(room, entry);
  } else if (entry.tick !== tick) {
    entry.tick = tick;
    entry.exits.clear();
  }
  let exits = entry.exits.get(exitDir);
  if (exits === undefined) {
    exits = room.find(exitDir);
    entry.exits.set(exitDir, exits);
  }
  return exits;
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
  raidsNow();
  const lk = limitKey();
  if (!routedInit || routedLimitKey !== lk || routedRaidStamp !== raidStamp) {
    routedInit = true;
    routedLimitKey = lk;
    routedRaidStamp = raidStamp;
    routeCache.clear();
  }
  const raids = allowRaids ? undefined : activeRaids;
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

/** Every way there goes through a raid: nobody but guards and scouts sets out. */
export const wayRaided = (from: string, to: string): boolean =>
  from !== to &&
  raidsNow().size > 0 &&
  nextExitsToward(from, to).length === 0 &&
  nextExitsToward(from, to, true).length > 0;

function bestExitCandidate(
  room: Room,
  cx: number,
  cy: number,
  exitDir: ExitConstant,
  destX: number,
  destY: number
): RoomPosition | null {
  const exits = roomExits(room, exitDir);
  const len = exits.length;
  if (len === 0) return null;
  const adjX = exitDir === FIND_EXIT_LEFT ? 0 : exitDir === FIND_EXIT_RIGHT ? 49 : -1;
  const adjXVal = exitDir === FIND_EXIT_LEFT ? -1 : 50;
  const adjY = exitDir === FIND_EXIT_TOP ? 0 : exitDir === FIND_EXIT_BOTTOM ? 49 : -1;
  const adjYVal = exitDir === FIND_EXIT_TOP ? -1 : 50;
  let best = exits[0];
  let bestTotal = Infinity;
  let bestThere = Infinity;
  for (let i = 0; i < len; i++) {
    const e = exits[i];
    const ex0 = e.x;
    const ey0 = e.y;
    const ex = ex0 === adjX ? adjXVal : ex0;
    const ey = ey0 === adjY ? adjYVal : ey0;
    const hx = cx > ex0 ? cx - ex0 : ex0 - cx;
    const hy = cy > ey0 ? cy - ey0 : ey0 - cy;
    const dHere = hx > hy ? hx : hy;
    const tx = destX > ex ? destX - ex : ex - destX;
    const ty = destY > ey ? destY - ey : ey - destY;
    const dThere = tx > ty ? tx : ty;
    const total = dHere + dThere;
    if (total < bestTotal || (total === bestTotal && dThere < bestThere)) {
      best = e;
      bestTotal = total;
      bestThere = dThere;
    }
  }
  lastExitTotal = bestTotal;
  lastExitThere = bestThere;
  return best;
}

function exitCodeOf(pos: { x: number; y: number }): ExitConstant | 0 {
  if (pos.y === 0) return FIND_EXIT_TOP;
  if (pos.y === 49) return FIND_EXIT_BOTTOM;
  if (pos.x === 0) return FIND_EXIT_LEFT;
  if (pos.x === 49) return FIND_EXIT_RIGHT;
  return 0;
}

function exitDirOf(exit: ExitConstant): DirectionConstant {
  if (exit === FIND_EXIT_TOP) return TOP;
  if (exit === FIND_EXIT_BOTTOM) return BOTTOM;
  if (exit === FIND_EXIT_LEFT) return LEFT;
  return RIGHT;
}

export function exitEdgeOf(pos: { x: number; y: number }): { exit: ExitConstant; dir: DirectionConstant } | null {
  const exit = exitCodeOf(pos);
  return exit === 0 ? null : { exit, dir: exitDirOf(exit) };
}

const WAY_ROUND_OPS = 20000;
const DEFAULT_MOVE_OPTS: MoveToOpts = { reusePath: 10 };
const DEFAULT_LOCAL_OPTS: MoveToOpts = { reusePath: 10, maxRooms: 1 };

export function moveToward(
  creep: Creep,
  target: { x: number; y: number; room: string },
  stopRange: number,
  opts: MoveToOpts = DEFAULT_MOVE_OPTS
): boolean {
  if (nodeRange(creep, target) <= stopRange) return true;
  const { x, y, roomName: room } = creep.pos;
  const targetRoom = target.room;
  const job = creep.memory.job;
  const allowRaids = job !== undefined && (job.startsWith("guard:") || job.startsWith("scout:"));
  if (!allowRaids && room !== targetRoom && targetRoom !== creep.memory.opRoom && roomRaided(targetRoom)) {
    stepOffBorder(creep, opts);
    return false;
  }
  if (room !== targetRoom && hasDoors() && doorToward({ room, x, y }, targetRoom)) {
    creep.moveTo(new RoomPosition(target.x, target.y, targetRoom), opts);
    return false;
  }
  const creepRoom = creep.room;
  const roomName = creepRoom.name;
  if (roomName !== targetRoom) {
    if (
      (perilIn(roomName) !== undefined || perilIn(targetRoom) !== undefined) &&
      roomManhattan(roomName, targetRoom) === 1
    ) {
      if (creep.moveTo(new RoomPosition(target.x, target.y, targetRoom), { ...opts, maxRooms: 2 }) !== ERR_NO_PATH)
        return false;
    }
    const guardedHere = isGuarded(roomName);
    const exitDirs = guardedHere ? [] : nextExitsToward(roomName, targetRoom, allowRaids);
    const dirCount = exitDirs.length;
    if (dirCount === 0) {
      if (!allowRaids && !guardedHere && wayRaided(roomName, targetRoom)) {
        stepOffBorder(creep, opts);
        return false;
      }
      creep.moveTo(new RoomPosition(target.x, target.y, targetRoom), {
        ...opts,
        range: stopRange,
        reusePath: 50,
        maxOps: WAY_ROUND_OPS
      });
      return false;
    }
    const from = roomXY(roomName);
    const to = roomXY(targetRoom);
    const destX = (to.rx - from.rx) * 50 + target.x;
    const destY = (to.ry - from.ry) * 50 + target.y;
    const edgeCode = exitCodeOf(creep.pos);
    const localOpts =
      opts.maxRooms !== undefined ? opts : opts === DEFAULT_MOVE_OPTS ? DEFAULT_LOCAL_OPTS : { ...opts, maxRooms: 1 };
    if (dirCount === 1) {
      const cand = bestExitCandidate(creepRoom, x, y, exitDirs[0], destX, destY);
      if (cand !== null) {
        if (edgeCode !== 0 && exitCodeOf(cand) === edgeCode) {
          creep.move(exitDirOf(edgeCode));
          return false;
        }
        if (creep.moveTo(cand, localOpts) !== ERR_NO_PATH) return false;
      }
    } else if (dirCount === 2) {
      let p0 = bestExitCandidate(creepRoom, x, y, exitDirs[0], destX, destY);
      const t0 = lastExitTotal;
      const th0 = lastExitThere;
      let p1 = bestExitCandidate(creepRoom, x, y, exitDirs[1], destX, destY);
      if (p0 !== null && p1 !== null && (lastExitTotal < t0 || (lastExitTotal === t0 && lastExitThere < th0))) {
        const tmp = p0;
        p0 = p1;
        p1 = tmp;
      }
      if (p0 !== null) {
        if (edgeCode !== 0 && exitCodeOf(p0) === edgeCode) {
          creep.move(exitDirOf(edgeCode));
          return false;
        }
        if (creep.moveTo(p0, localOpts) !== ERR_NO_PATH) return false;
      }
      if (p1 !== null) {
        if (edgeCode !== 0 && exitCodeOf(p1) === edgeCode) {
          creep.move(exitDirOf(edgeCode));
          return false;
        }
        if (creep.moveTo(p1, localOpts) !== ERR_NO_PATH) return false;
      }
    } else {
      const candidates: { pos: RoomPosition; total: number; there: number }[] = [];
      for (let i = 0; i < dirCount; i++) {
        const cand = bestExitCandidate(creepRoom, x, y, exitDirs[i], destX, destY);
        if (cand !== null) candidates.push({ pos: cand, total: lastExitTotal, there: lastExitThere });
      }
      candidates.sort((a, b) => a.total - b.total || a.there - b.there);
      for (const c of candidates) {
        const cand = c.pos;
        if (edgeCode !== 0 && exitCodeOf(cand) === edgeCode) {
          creep.move(exitDirOf(edgeCode));
          return false;
        }
        if (creep.moveTo(cand, localOpts) !== ERR_NO_PATH) return false;
      }
    }
    if (!allowRaids && raidsNow().size > 0 && nextExitsToward(roomName, targetRoom, true).length > 0) {
      stepOffBorder(creep, opts);
      return false;
    }
  }
  const pos = new RoomPosition(target.x, target.y, targetRoom);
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

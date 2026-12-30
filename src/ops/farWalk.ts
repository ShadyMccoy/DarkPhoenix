/** A walk to a room more than three away, searched towards its goal. One can cover 100,000 tiles, so it can stop
 * halfway and go on in the next tick. */
import { isSpent, spend } from "./measured";
import {
  GUARDED_COST,
  Place,
  Route,
  doorsOf,
  eachGuardedTile,
  hasDoors,
  leastWalk,
  limitKey,
  roomAt,
  roomXY,
  roomsApart
} from "./paths";
import { trailOf } from "./rooms";

export const FAR_ROOMS_APART = 3;
const FAR_CLAIM_SPAN = 12;
const FAR_DETOUR = 1;
const FAR_DIRS: readonly [number, number][] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1]
];
const FAR_CARDINALS: readonly [number, number, number][] = [
  [0, -1, 0],
  [1, 0, 1],
  [0, 1, 2],
  [-1, 0, 3]
];

const rawLeastWalk = (
  rx: number,
  ry: number,
  x: number,
  y: number,
  toXY: { rx: number; ry: number },
  to: Place,
  range: number
): number => {
  const along = (rooms: number, tiles: number): number => Math.abs(rooms * 50 + tiles) - Math.abs(rooms);
  return Math.max(0, Math.max(along(rx - toXY.rx, x - to.x), along(ry - toXY.ry, y - to.y)) - range);
};

function bordersOpen(tA: (x: number, y: number) => number, tB: (x: number, y: number) => number, dir: number): boolean {
  if (dir === 0) {
    for (let i = 0; i < 50; i++) if (tA(i, 0) % 2 !== 1 && tB(i, 49) % 2 !== 1) return true;
  } else if (dir === 1) {
    for (let i = 0; i < 50; i++) if (tA(49, i) % 2 !== 1 && tB(0, i) % 2 !== 1) return true;
  } else if (dir === 2) {
    for (let i = 0; i < 50; i++) if (tA(i, 49) % 2 !== 1 && tB(i, 0) % 2 !== 1) return true;
  } else {
    for (let i = 0; i < 50; i++) if (tA(0, i) % 2 !== 1 && tB(49, i) % 2 !== 1) return true;
  }
  return false;
}

function farRoomSet(
  fromRoom: string,
  toRoom: string,
  openAt = -Infinity
): { rooms: Set<string>; hasPortals: boolean } | null {
  if (roomsApart(fromRoom, toRoom) > FAR_CLAIM_SPAN && !hasDoors()) return null;
  const fromT = trailOf(fromRoom);
  const toT = trailOf(toRoom);
  if (!fromT || !toT) return null;
  const a = roomXY(fromRoom);
  const b = roomXY(toRoom);
  const boxes: { minX: number; maxX: number; minY: number; maxY: number }[] = [
    {
      minX: Math.min(a.rx, b.rx) - FAR_DETOUR,
      maxX: Math.max(a.rx, b.rx) + FAR_DETOUR,
      minY: Math.min(a.ry, b.ry) - FAR_DETOUR,
      maxY: Math.max(a.ry, b.ry) + FAR_DETOUR
    }
  ];
  const inBoxes = (rx: number, ry: number): boolean =>
    boxes.some(box => rx >= box.minX && rx <= box.maxX && ry >= box.minY && ry <= box.maxY);
  const boxRoots = new Set<string>();
  const addBox = (room: string): void => {
    if (boxRoots.has(room)) return;
    boxRoots.add(room);
    const { rx, ry } = roomXY(room);
    boxes.push({ minX: rx - FAR_DETOUR, maxX: rx + FAR_DETOUR, minY: ry - FAR_DETOUR, maxY: ry + FAR_DETOUR });
  };
  const reached = new Set<string>([fromRoom]);
  const queue = [fromRoom];
  let hasPortals = false;
  const checkDoors = hasDoors();
  for (const cur of queue) {
    const tCur = trailOf(cur);
    if (!tCur) continue;
    const { rx, ry } = roomXY(cur);
    for (const [dx, dy, dir] of FAR_CARDINALS) {
      const nrx = rx + dx;
      const nry = ry + dy;
      if (!inBoxes(nrx, nry)) continue;
      const next = roomAt(nrx, nry);
      if (reached.has(next)) continue;
      const tNext = trailOf(next);
      if (!tNext || !bordersOpen(tCur, tNext, dir)) continue;
      reached.add(next);
      queue.push(next);
    }
    if (checkDoors) {
      for (const door of doorsOf(cur)) {
        if ((door.closes ?? Infinity) <= openAt) continue;
        hasPortals = true;
        const beyond = door.to.room;
        if (reached.has(beyond) || !trailOf(beyond)) continue;
        addBox(beyond);
        reached.add(beyond);
        queue.push(beyond);
      }
    }
  }
  return reached.has(toRoom) ? { rooms: reached, hasPortals } : null;
}

const farConnCache = new Map<string, boolean>();
let farConnStamp = "";

export function farRoomsConnect(fromRoom: string, toRoom: string, openAt?: number): boolean {
  if (openAt !== undefined) return farRoomSet(fromRoom, toRoom, openAt) !== null;
  const stamp = limitKey();
  if (farConnStamp !== stamp) {
    farConnStamp = stamp;
    farConnCache.clear();
  }
  const key = `${fromRoom}>${toRoom}`;
  const cached = farConnCache.get(key);
  if (cached !== undefined) return cached;
  const ok = farRoomSet(fromRoom, toRoom) !== null;
  farConnCache.set(key, ok);
  return ok;
}

interface FarHeapItem {
  ri: number;
  x: number;
  y: number;
  g: number;
  f: number;
  s: number;
  via: Via;
}

/** The rooms passed so far, the last first. */
interface Via {
  room: string;
  before?: Via;
}

function roomsOf(last: Via): string[] {
  const rooms = new Set<string>();
  for (let via: Via | undefined = last; via; via = via.before) rooms.add(via.room);
  return [...rooms];
}

function farHeapPush(heap: FarHeapItem[], item: FarHeapItem): void {
  let i = heap.length;
  heap.push(item);
  while (i > 0) {
    const p = Math.floor((i - 1) / 2);
    const parent = heap[p];
    if (parent.f < item.f || (parent.f === item.f && parent.g >= item.g)) break;
    heap[i] = parent;
    i = p;
  }
  heap[i] = item;
}

function farHeapPop(heap: FarHeapItem[]): FarHeapItem {
  const top = heap[0];
  const last = heap.pop()!;
  if (heap.length > 0) {
    let i = 0;
    const len = heap.length;
    for (;;) {
      const l = i * 2 + 1;
      const r = l + 1;
      let best = i;
      if (l < len && (heap[l].f < heap[best].f || (heap[l].f === heap[best].f && heap[l].g > heap[best].g))) best = l;
      if (r < len && (heap[r].f < heap[best].f || (heap[r].f === heap[best].f && heap[r].g > heap[best].g))) best = r;
      if (best === i) break;
      heap[i] = heap[best];
      i = best;
    }
    heap[i] = last;
  }
  return top;
}

/** Tiles between two looks at what is left of the tick's share. A tile costs about four of a flood's. */
const STRETCH = 64;
const TILE_WORTH = 4;
const NOWHERE = 0xffff;

interface FarRoom {
  name: string;
  rx: number;
  ry: number;
  cost: Uint8Array;
  best: Uint16Array;
  settled: Uint8Array;
}

class FarWalk {
  private readonly rooms: FarRoom[] = [];
  private readonly roomIds = new Map<string, number>();
  private readonly heap: FarHeapItem[] = [];
  private readonly within: ReturnType<typeof farRoomSet>;

  public constructor(
    from: Place,
    private readonly to: Place,
    private readonly range: number,
    private readonly maxDist: number
  ) {
    this.within = !hasDoors() && leastWalk(from, to, range) > maxDist ? null : farRoomSet(from.room, to.room);
    const start = this.within ? this.load(from.room) : -1;
    if (start >= 0) this.push(start, from.x, from.y, 0, 0, { room: from.room });
  }

  /** Null when no way is short enough, undefined when the tick's share of tiles ran out first. */
  public finish(patient: boolean): Route | null | undefined {
    const { heap, rooms, within, to, range } = this;
    if (!within) return null;
    let walked = 0;
    while (heap.length > 0) {
      if (++walked % STRETCH === 0) {
        spend(STRETCH * TILE_WORTH);
        if (patient && isSpent()) return undefined;
      }
      const cur = farHeapPop(heap);
      const room = rooms[cur.ri];
      const at = cur.y * 50 + cur.x;
      if (room.settled[at]) continue;
      room.settled[at] = 1;
      if (room.name === to.room && Math.max(Math.abs(cur.x - to.x), Math.abs(cur.y - to.y)) <= range) {
        return { dist: cur.g, steps: cur.s, via: roomsOf(cur.via) };
      }
      if (cur.x === 0) this.cross(cur, -1, 0);
      else if (cur.x === 49) this.cross(cur, 1, 0);
      if (cur.y === 0) this.cross(cur, 0, -1);
      else if (cur.y === 49) this.cross(cur, 0, 1);
      if (within.hasPortals) {
        for (const door of doorsOf(room.name)) {
          if (door.x !== cur.x || door.y !== cur.y || (door.closes ?? Infinity) <= Game.time) continue;
          this.enter(door.to, cur);
        }
      }
      for (const [dx, dy] of FAR_DIRS) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
        const cost = room.cost[ny * 50 + nx];
        if (cost > 0) this.push(cur.ri, nx, ny, cur.g + cost, cur.s + 1, cur.via);
      }
    }
    return null;
  }

  private cross(cur: FarHeapItem, dx: number, dy: number): void {
    const { rx, ry } = this.rooms[cur.ri];
    this.enter({ room: roomAt(rx + dx, ry + dy), x: dx ? 49 - cur.x : cur.x, y: dy ? 49 - cur.y : cur.y }, cur);
  }

  private enter({ room, x, y }: Place, cur: FarHeapItem): void {
    if (!this.within!.rooms.has(room)) return;
    const ri = this.load(room);
    if (ri >= 0 && this.rooms[ri].cost[y * 50 + x] > 0) {
      this.push(ri, x, y, cur.g, cur.s, { room, before: cur.via });
    }
  }

  private push(ri: number, x: number, y: number, g: number, s: number, via: Via): void {
    if (g > this.maxDist) return;
    const room = this.rooms[ri];
    const at = y * 50 + x;
    if (room.settled[at] || g >= room.best[at]) return;
    const { to, range } = this;
    const h = this.within!.hasPortals ? 0 : rawLeastWalk(room.rx, room.ry, x, y, roomXY(to.room), to, range);
    if (g + h > this.maxDist) return;
    room.best[at] = g;
    farHeapPush(this.heap, { ri, x, y, g, f: g + h, s, via });
  }

  private load(name: string): number {
    const known = this.roomIds.get(name);
    if (known !== undefined) return known;
    const terrain = trailOf(name);
    if (!terrain) return -1;
    const cost = new Uint8Array(2500);
    for (let y = 0; y < 50; y++) {
      for (let x = 0; x < 50; x++) {
        const mask = terrain(x, y);
        cost[y * 50 + x] = mask % 2 === 1 ? 0 : mask === 2 ? 5 : 1;
      }
    }
    eachGuardedTile(name, (x, y) => {
      if (cost[y * 50 + x]) cost[y * 50 + x] = GUARDED_COST;
    });
    const { rx, ry } = roomXY(name);
    const best = new Uint16Array(2500).fill(NOWHERE);
    this.roomIds.set(name, this.rooms.length);
    return this.rooms.push({ name, rx, ry, cost, best, settled: new Uint8Array(2500) }) - 1;
  }
}

/** Walks under way at one time: more would only hold memory. */
const UNDERWAY = 4;
let underway = new Map<string, FarWalk>();
let underwayPast = "";

export function farTrailWalk(
  from: Place,
  to: Place,
  range: number,
  maxDist: number,
  patient: boolean
): Route | null | undefined {
  if (underwayPast !== limitKey()) {
    underwayPast = limitKey();
    underway = new Map();
  }
  const key = `${from.room}:${from.x},${from.y}>${to.room}:${to.x},${to.y}|${range}|${maxDist}`;
  const walk = underway.get(key) ?? new FarWalk(from, to, range, maxDist);
  underway.delete(key);
  const found = walk.finish(patient);
  if (found === undefined) {
    underway.set(key, walk);
    if (underway.size > UNDERWAY) underway.delete(underway.keys().next().value as string);
  }
  return found;
}

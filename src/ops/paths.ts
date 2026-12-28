/** Walking distance over terrain, through room exits. No walkable path, no answer. */

export interface Place {
  room: string;
  x: number;
  y: number;
}

/** Terrain mask at a tile: 1 wall, 2 swamp, 0 plain. Undefined for a room that cannot be read. */
export type TerrainOf = (room: string) => ((x: number, y: number) => number) | undefined;

const WALL = 1;
const SWAMP = 2;
const SWAMP_COST = 5;
/** Tiles this near a lair, or what its keeper guards, are within the keeper's shot on its way there. */
export const GUARD_RANGE = 5;
/** Plain steps a guarded tile is worth: crossing one guard's ground outlasts a claimer. */
export const GUARDED_COST = 100;
/** Farther apart than this many rooms is not walked. */
const MAX_ROOMS_APART = 3;
/** Rooms around the two ends that a detour may pass through. */
const DETOUR = 1;

const DIRS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1]
];

export function roomXY(name: string): { rx: number; ry: number } {
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name);
  return m
    ? {
        rx: m[1] === "W" ? -Number(m[2]) - 1 : Number(m[2]),
        ry: m[3] === "N" ? -Number(m[4]) - 1 : Number(m[4])
      }
    : { rx: 0, ry: 0 };
}

interface Spot {
  x: number;
  y: number;
}

/** The map puts keepers in the eight rooms round the middle of every ten by ten block. */
export function inKeeperRing(room: string): boolean {
  const m = /^[WE](\d+)[NS](\d+)$/.exec(room);
  const [x, y] = m ? [Number(m[1]) % 10, Number(m[2]) % 10] : [0, 0];
  return Math.max(Math.abs(x - 5), Math.abs(y - 5)) === 1;
}

let closedRooms = new Set<string>();
let guardedRooms = new Map<string, Spot[]>();
let limitStamp = "";

/** Rooms no creep may enter, and the spots keepers hold in rooms a creep may cross. Returns whether
 * anything changed: every walk measured before is then void. */
export function limitRooms(closed: string[], guards: Record<string, Spot[]>): boolean {
  const held = Object.keys(guards)
    .sort()
    .map(room => `${room}:${guards[room].map(g => `${g.x}-${g.y}`).join("+")}`);
  const stamp = `${[...closed].sort().join()}|${held.join()}`;
  if (stamp === limitStamp) return false;
  limitStamp = stamp;
  closedRooms = new Set(closed);
  guardedRooms = new Map(Object.entries(guards));
  return true;
}

export const isClosed = (room: string): boolean => closedRooms.has(room);
export const isGuarded = (room: string): boolean => guardedRooms.has(room);
export const limitKey = (): string => limitStamp;

/** Every tile of a room within its keepers' reach. */
export function eachGuardedTile(room: string, visit: (x: number, y: number) => void): void {
  for (const g of guardedRooms.get(room) ?? []) {
    for (let y = Math.max(0, g.y - GUARD_RANGE); y <= Math.min(49, g.y + GUARD_RANGE); y++) {
      for (let x = Math.max(0, g.x - GUARD_RANGE); x <= Math.min(49, g.x + GUARD_RANGE); x++) visit(x, y);
    }
  }
}

const roomAt = (rx: number, ry: number): string =>
  `${rx < 0 ? `W${-rx - 1}` : `E${rx}`}${ry < 0 ? `N${-ry - 1}` : `S${ry}`}`;

const SPAN = 2 * (MAX_ROOMS_APART + DETOUR) + 1;
const SIDE = SPAN * 50;

/** Every tile in walking order from one place, explored only as far as the walks asked for. */
export class Flood {
  private readonly cost = new Uint8Array(SIDE * SIDE);
  private readonly read = new Uint8Array(SPAN * SPAN);
  private readonly dist = new Uint16Array(SIDE * SIDE).fill(0xffff);
  private readonly steps = new Uint16Array(SIDE * SIDE);
  /** When each tile was settled, from 1. */
  private readonly rank = new Uint32Array(SIDE * SIDE);
  private readonly buckets: number[][];
  private settled = 0;
  private d = 0;
  private i = 0;
  private readonly rx: number;
  private readonly ry: number;

  public constructor(private readonly terrainOf: TerrainOf, from: Place) {
    const { rx, ry } = roomXY(from.room);
    this.rx = rx - MAX_ROOMS_APART - DETOUR;
    this.ry = ry - MAX_ROOMS_APART - DETOUR;
    const start = this.tile(from);
    this.dist[start] = 0;
    this.buckets = [[start]];
  }

  public walk(to: Place, range: number): { dist: number; steps: number } | null {
    const end = this.arrive(to, range);
    return end < 0 ? null : { dist: this.dist[end], steps: this.steps[end] };
  }

  /** The tiles of that walk, without the start and the room borders. */
  public tiles(to: Place, range: number): Place[] | null {
    const end = this.arrive(to, range);
    if (end < 0) return null;
    const out: Place[] = [];
    for (let tile = end; this.rank[tile] > 1; tile = this.before(tile)) {
      const wx = tile % SIDE;
      const wy = Math.floor(tile / SIDE);
      const x = wx % 50;
      const y = wy % 50;
      if (x === 0 || x === 49 || y === 0 || y === 49) continue;
      out.push({ room: roomAt(this.rx + (wx - x) / 50, this.ry + (wy - y) / 50), x, y });
    }
    return out.reverse();
  }

  /** The tile `tile` was reached from: the first settled of those a step away at the right distance. */
  private before(tile: number): number {
    const wx = tile % SIDE;
    const wy = Math.floor(tile / SIDE);
    const x = wx % 50;
    const y = wy % 50;
    let best = -1;
    const consider = (from: number, cost: number): void => {
      if (!this.rank[from] || this.dist[from] + cost !== this.dist[tile]) return;
      if (this.rank[from] < this.rank[tile] && (best < 0 || this.rank[from] < this.rank[best])) best = from;
    };
    if (x === 0 && wx > 0) consider(tile - 1, 0);
    if (x === 49 && wx < SIDE - 1) consider(tile + 1, 0);
    if (y === 0 && wy > 0) consider(tile - SIDE, 0);
    if (y === 49 && wy < SIDE - 1) consider(tile + SIDE, 0);
    for (const [dx, dy] of DIRS) {
      if (x + dx < 0 || x + dx > 49 || y + dy < 0 || y + dy > 49) continue;
      consider(tile + dy * SIDE + dx, this.cost[tile]);
    }
    return best;
  }

  private arrive(to: Place, range: number): number {
    const { rx, ry } = roomXY(to.room);
    const col = rx - this.rx;
    const row = ry - this.ry;
    if (Math.min(col, row) < DETOUR || Math.max(col, row) >= SPAN - DETOUR) return -1;
    const goalX = col * 50 + to.x;
    const goalY = row * 50 + to.y;
    let best = -1;
    for (let y = Math.max(0, goalY - range); y <= Math.min(SIDE - 1, goalY + range); y++) {
      for (let x = Math.max(0, goalX - range); x <= Math.min(SIDE - 1, goalX + range); x++) {
        const tile = y * SIDE + x;
        if (this.rank[tile] && (best < 0 || this.rank[tile] < this.rank[best])) best = tile;
      }
    }
    while (best < 0) {
      const tile = this.settle();
      if (tile < 0) return -1;
      if (Math.abs((tile % SIDE) - goalX) <= range && Math.abs(Math.floor(tile / SIDE) - goalY) <= range) best = tile;
    }
    return best;
  }

  private tile({ room, x, y }: Place): number {
    const { rx, ry } = roomXY(room);
    return ((ry - this.ry) * 50 + y) * SIDE + (rx - this.rx) * 50 + x;
  }

  private load(col: number, row: number): void {
    const at = row * SPAN + col;
    if (this.read[at]) return;
    this.read[at] = 1;
    const room = roomAt(this.rx + col, this.ry + row);
    const terrain = this.terrainOf(room);
    if (!terrain) return;
    for (let y = 0; y < 50; y++) {
      for (let x = 0; x < 50; x++) {
        const mask = terrain(x, y);
        this.cost[(row * 50 + y) * SIDE + col * 50 + x] = mask % 2 === WALL ? 0 : mask === SWAMP ? SWAMP_COST : 1;
      }
    }
    eachGuardedTile(room, (x, y) => {
      const tile = (row * 50 + y) * SIDE + col * 50 + x;
      if (this.cost[tile]) this.cost[tile] = GUARDED_COST;
    });
  }

  private reach(tile: number, d: number, steps: number): void {
    if (d >= this.dist[tile]) return;
    this.dist[tile] = d;
    this.steps[tile] = steps;
    (this.buckets[d] ?? (this.buckets[d] = [])).push(tile);
  }

  /** The next tile in walking order, or -1 when there are none left. */
  private settle(): number {
    for (; this.d < this.buckets.length; this.d++, this.i = 0) {
      const bucket = this.buckets[this.d];
      while (bucket && this.i < bucket.length) {
        const tile = bucket[this.i++];
        if (this.dist[tile] !== this.d || this.rank[tile]) continue;
        this.rank[tile] = ++this.settled;
        this.spread(tile);
        return tile;
      }
      delete this.buckets[this.d];
    }
    return -1;
  }

  private spread(tile: number): void {
    const wx = tile % SIDE;
    const wy = Math.floor(tile / SIDE);
    const x = wx % 50;
    const y = wy % 50;
    const col = (wx - x) / 50;
    const row = (wy - y) / 50;
    const { d } = this;
    const steps = this.steps[tile];
    this.load(col, row);

    // An exit tile and its twin across the border are one place.
    const over = x === 0 ? -1 : x === 49 ? 1 : 0;
    const down = y === 0 ? -1 : y === 49 ? 1 : 0;
    if (over && col + over >= 0 && col + over < SPAN) {
      this.load(col + over, row);
      if (this.cost[tile + over]) this.reach(tile + over, d, steps);
    }
    if (down && row + down >= 0 && row + down < SPAN) {
      this.load(col, row + down);
      if (this.cost[tile + down * SIDE]) this.reach(tile + down * SIDE, d, steps);
    }
    for (const [dx, dy] of DIRS) {
      if (x + dx < 0 || x + dx > 49 || y + dy < 0 || y + dy > 49) continue;
      const next = tile + dy * SIDE + dx;
      const cost = this.cost[next];
      if (cost) this.reach(next, d + cost, steps + 1);
    }
  }
}

/** Whether open exits lead from one room to another. Cheap: it reads only the borders. */
export function roomsConnect(terrainOf: TerrainOf, from: string, to: string): boolean {
  const a = roomXY(from);
  const b = roomXY(to);
  if (Math.max(Math.abs(a.rx - b.rx), Math.abs(a.ry - b.ry)) > MAX_ROOMS_APART) return false;
  if (from === to) return true;
  const minX = Math.min(a.rx, b.rx) - DETOUR;
  const minY = Math.min(a.ry, b.ry) - DETOUR;
  const wide = Math.max(a.rx, b.rx) + DETOUR - minX + 1;
  const tall = Math.max(a.ry, b.ry) + DETOUR - minY + 1;
  const roomCount = wide * tall;
  const rooms: (((x: number, y: number) => number) | undefined)[] = [];
  const roomLoaded = new Uint8Array(roomCount);
  const getRoomTerrain = (key: number): ((x: number, y: number) => number) | undefined => {
    if (!roomLoaded[key]) {
      roomLoaded[key] = 1;
      const col = key % wide;
      const row = (key - col) / wide;
      rooms[key] = terrainOf(roomAt(minX + col, minY + row));
    }
    return rooms[key];
  };

  const fromKey = (a.ry - minY) * wide + (a.rx - minX);
  const toKey = (b.ry - minY) * wide + (b.rx - minX);
  if (!getRoomTerrain(fromKey) || !getRoomTerrain(toKey)) return false;

  const exitOpen = new Int8Array(roomCount * 4).fill(-1);
  const hasAnyExit = new Int8Array(roomCount).fill(-1);
  const loadExits = (key: number): void => {
    if (hasAnyExit[key] !== -1) return;
    const t = getRoomTerrain(key);
    const base = key * 4;
    let n = 0;
    let e = 0;
    let s = 0;
    let w = 0;
    if (t) {
      for (let i = 0; i < 50; i++) {
        if (!n && t(i, 0) % 2 !== WALL) n = 1;
        if (!e && t(49, i) % 2 !== WALL) e = 1;
        if (!s && t(i, 49) % 2 !== WALL) s = 1;
        if (!w && t(0, i) % 2 !== WALL) w = 1;
        if (n && e && s && w) break;
      }
    }
    exitOpen[base] = n;
    exitOpen[base + 1] = e;
    exitOpen[base + 2] = s;
    exitOpen[base + 3] = w;
    hasAnyExit[key] = n || e || s || w;
  };

  const bordersConnect = (keyA: number, keyB: number, dir: number): boolean => {
    loadExits(keyA);
    loadExits(keyB);
    if (!exitOpen[keyA * 4 + dir] || !exitOpen[keyB * 4 + ((dir + 2) % 4)]) return false;
    const tA = getRoomTerrain(keyA);
    const tB = getRoomTerrain(keyB);
    if (!tA || !tB) return false;
    if (dir === 0) {
      for (let i = 0; i < 50; i++) if (tA(i, 0) % 2 !== WALL && tB(i, 49) % 2 !== WALL) return true;
    } else if (dir === 1) {
      for (let i = 0; i < 50; i++) if (tA(49, i) % 2 !== WALL && tB(0, i) % 2 !== WALL) return true;
    } else if (dir === 2) {
      for (let i = 0; i < 50; i++) if (tA(i, 49) % 2 !== WALL && tB(i, 0) % 2 !== WALL) return true;
    } else {
      for (let i = 0; i < 50; i++) if (tA(0, i) % 2 !== WALL && tB(49, i) % 2 !== WALL) return true;
    }
    return false;
  };

  loadExits(fromKey);
  if (!hasAnyExit[fromKey]) return false;
  loadExits(toKey);
  if (!hasAnyExit[toKey]) return false;
  const seen = new Uint8Array(roomCount);
  seen[fromKey] = 1;
  const queue = [fromKey];
  let connected = false;
  for (let qi = 0; qi < queue.length && !connected; qi++) {
    const cur = queue[qi];
    const col = cur % wide;
    const row = (cur - col) / wide;
    loadExits(cur);
    const base = cur * 4;
    const tryStep = (next: number, dir: number): void => {
      if (seen[next] || !bordersConnect(cur, next, dir)) return;
      if (next === toKey) connected = true;
      else {
        seen[next] = 1;
        queue.push(next);
      }
    };
    if (row > 0 && exitOpen[base]) tryStep(cur - wide, 0);
    if (!connected && col + 1 < wide && exitOpen[base + 1]) tryStep(cur + 1, 1);
    if (!connected && row + 1 < tall && exitOpen[base + 2]) tryStep(cur + wide, 2);
    if (!connected && col > 0 && exitOpen[base + 3]) tryStep(cur - 1, 3);
  }
  return connected;
}

export function walkPath(
  terrainOf: TerrainOf,
  from: Place,
  to: Place,
  range: number
): { dist: number; steps: number } | null {
  if (!roomsConnect(terrainOf, from.room, to.room)) return null;
  return new Flood(terrainOf, from).walk(to, range);
}

export function walkTiles(terrainOf: TerrainOf, from: Place, to: Place, range: number): Place[] | null {
  if (!roomsConnect(terrainOf, from.room, to.room)) return null;
  return new Flood(terrainOf, from).tiles(to, range);
}

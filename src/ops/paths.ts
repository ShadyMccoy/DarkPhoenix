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
/** Farther apart than this many rooms is not walked. */
const MAX_ROOMS_APART = 3;
/** Rooms around the two ends that a detour may pass through. */
const DETOUR = 1;

const DIRS = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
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

let closedRooms = new Set<string>();
let closedStamp = "";

/** Rooms no creep may enter. Returns whether the set changed: every walk measured before is then void. */
export function closeRooms(names: string[]): boolean {
  const stamp = [...names].sort().join();
  if (stamp === closedStamp) return false;
  closedStamp = stamp;
  closedRooms = new Set(names);
  return true;
}

export const isClosed = (room: string): boolean => closedRooms.has(room);
export const closedKey = (): string => closedStamp;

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
    const { rx, ry } = roomXY(to.room);
    const col = rx - this.rx;
    const row = ry - this.ry;
    if (Math.min(col, row) < DETOUR || Math.max(col, row) >= SPAN - DETOUR) return null;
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
      if (tile < 0) return null;
      if (Math.abs((tile % SIDE) - goalX) <= range && Math.abs(Math.floor(tile / SIDE) - goalY) <= range) best = tile;
    }
    return { dist: this.dist[best], steps: this.steps[best] };
  }

  private tile({ room, x, y }: Place): number {
    const { rx, ry } = roomXY(room);
    return ((ry - this.ry) * 50 + y) * SIDE + (rx - this.rx) * 50 + x;
  }

  private load(col: number, row: number): void {
    const at = row * SPAN + col;
    if (this.read[at]) return;
    this.read[at] = 1;
    const terrain = this.terrainOf(roomAt(this.rx + col, this.ry + row));
    if (!terrain) return;
    for (let y = 0; y < 50; y++) {
      for (let x = 0; x < 50; x++) {
        const mask = terrain(x, y);
        this.cost[(row * 50 + y) * SIDE + col * 50 + x] = mask % 2 === WALL ? 0 : mask === SWAMP ? SWAMP_COST : 1;
      }
    }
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

export function walkPath(
  terrainOf: TerrainOf,
  from: Place,
  to: Place,
  range: number
): { dist: number; steps: number } | null {
  return new Flood(terrainOf, from).walk(to, range);
}

/** Walking distance over terrain, through room exits. No walkable path, no answer. */
import { isSpent, spend } from "./measured";

export interface Place {
  room: string;
  x: number;
  y: number;
}

/** An exit in the middle of a room: a portal. */
export interface Door extends Place {
  to: Place;
  closes?: number;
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
export const MAX_ROOMS_APART = 3;
/** Rooms around the two ends that a detour may pass through. */
export const DETOUR = 1;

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

interface RoomSpot {
  readonly rx: number;
  readonly ry: number;
  /** Rooms from the middle of its ten by ten block. */
  readonly fromMiddle: number;
}
const roomSpots = new Map<string, RoomSpot>();

function readRoomName(name: string): RoomSpot {
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name);
  if (!m) return { rx: 0, ry: 0, fromMiddle: Infinity };
  const [x, y] = [Number(m[2]), Number(m[4])];
  return {
    rx: m[1] === "W" ? -x - 1 : x,
    ry: m[3] === "N" ? -y - 1 : y,
    fromMiddle: Math.max(Math.abs((x % 10) - 5), Math.abs((y % 10) - 5))
  };
}

export function roomXY(name: string): RoomSpot {
  let spot = roomSpots.get(name);
  if (!spot) roomSpots.set(name, (spot = readRoomName(name)));
  return spot;
}

/** Tiles between two places as the crow flies, across rooms too. */
export function roomsRange(
  a: { x: number; y: number; roomName?: string },
  b: { x: number; y: number; room: string }
): number {
  const pb = roomXY(b.room);
  const pa = a.roomName ? roomXY(a.roomName) : pb;
  return Math.max(Math.abs((pa.rx - pb.rx) * 50 + a.x - b.x), Math.abs((pa.ry - pb.ry) * 50 + a.y - b.y));
}

/** Rooms between two, a diagonal counting once. */
export function roomsApart(a: string, b: string): number {
  const p = roomXY(a);
  const q = roomXY(b);
  return Math.max(Math.abs(p.rx - q.rx), Math.abs(p.ry - q.ry));
}

interface Spot {
  x: number;
  y: number;
}

/** The map puts keepers in the eight rooms round the middle of every ten by ten block. */
export const inKeeperRing = (room: string): boolean => roomXY(room).fromMiddle === 1;

/** The room in the middle of that ring: three rich sources, no keepers, and no way in but past them. */
export const inKeeperCentre = (room: string): boolean => roomXY(room).fromMiddle === 0;

/** A room whose ground got dearer or cheaper has both shut and opened. With `all` any walk may have changed. */
export interface Change {
  shut: string[];
  opened: string[];
  all: boolean;
}

/** All that `limitRooms` ever changed. */
export const limitChanges: Change[] = [];
let closedRooms = new Set<string>();
let guardedRooms = new Map<string, Spot[]>();
let doorsIn = new Map<string, Door[]>();
let openDoors: Door[] = [];
let portalReachLandings: string[][] = [];
const nearDoorsCache = new Map<string, boolean>();
const mayTradeCache = new Map<string, boolean>();
let doorStamp = "";
let limitStamp = "";

export const doorsOf = (room: string): Door[] => doorsIn.get(room) ?? [];

function rebuildPortalReach(): void {
  nearDoorsCache.clear();
  mayTradeCache.clear();
  const len = openDoors.length;
  portalReachLandings = new Array<string[]>(len);
  for (let i = 0; i < len; i++) {
    const startLanding = openDoors[i].to.room;
    const seen = new Set<string>([startLanding]);
    const queue = [startLanding];
    for (const cur of queue) {
      for (let j = 0; j < len; j++) {
        const nextDoor = openDoors[j];
        const beyond = nextDoor.to.room;
        if (!seen.has(beyond) && roomsApart(cur, nextDoor.room) <= MAX_ROOMS_APART) {
          seen.add(beyond);
          queue.push(beyond);
        }
      }
    }
    portalReachLandings[i] = queue;
  }
}

/** Rooms no creep may enter, the spots keepers hold in rooms a creep may cross, and the portals that are open.
 * Returns whether anything changed. */
export function limitRooms(closed: string[], guards: Record<string, Spot[]>, doors: Door[] = []): boolean {
  const spotsOf = (spots?: Spot[]): string => (spots ?? []).map(g => `${g.x}-${g.y}`).join("+");
  const held = Object.keys(guards)
    .sort()
    .map(room => `${room}:${spotsOf(guards[room])}`);
  const ways = doors.map(d => `${d.room}:${d.x}-${d.y}>${d.to.room}:${d.to.x}-${d.to.y}@${d.closes ?? ""}`).sort();
  const stamp = `${[...closed].sort().join()}|${held.join()}|${ways.join()}`;
  if (stamp === limitStamp) return false;
  const now = new Set(closed);
  const reguarded = [...new Set([...guardedRooms.keys(), ...Object.keys(guards)])].filter(
    room => spotsOf(guardedRooms.get(room)) !== spotsOf(guards[room])
  );
  limitChanges.push({
    shut: closed.filter(room => !closedRooms.has(room)).concat(reguarded),
    opened: [...closedRooms].filter(room => !now.has(room)).concat(reguarded),
    all: doorStamp !== ways.join()
  });
  limitStamp = stamp;
  doorStamp = ways.join();
  closedRooms = now;
  guardedRooms = new Map(Object.entries(guards));
  doorsIn = new Map();
  openDoors = [];
  for (const d of doors) {
    if (!closedRooms.has(d.room) && !closedRooms.has(d.to.room)) {
      doorsIn.set(d.room, [...doorsOf(d.room), d]);
      openDoors.push(d);
    }
  }
  rebuildPortalReach();
  return true;
}

export const isClosed = (room: string): boolean => closedRooms.has(room);
export const isGuarded = (room: string): boolean => guardedRooms.has(room);
export const limitKey = (): string => limitStamp;
/** Changes when a portal opens or closes. */
export const doorKey = (): string => doorStamp;
export const hasDoors = (): boolean => doorsIn.size > 0;

/** Whether a Flood sheet centered at `room` can load any open portal. */
export function doorsNear(room: string): boolean {
  if (openDoors.length === 0) return false;
  let cached = nearDoorsCache.get(room);
  if (cached === undefined) {
    cached = false;
    for (const doorRoom of doorsIn.keys()) {
      if (roomsApart(room, doorRoom) <= MAX_ROOMS_APART + DETOUR) {
        cached = true;
        break;
      }
    }
    nearDoorsCache.set(room, cached);
  }
  return cached;
}

/** Upper bound on whether trade (`Flood` / `roomsConnect`) can walk from `fromRoom` to `toRoom`. */
export function mayTradeConnect(fromRoom: string, toRoom: string): boolean {
  if (roomsApart(fromRoom, toRoom) <= MAX_ROOMS_APART) return true;
  if (openDoors.length === 0) return false;
  const key = `${fromRoom}>${toRoom}`;
  let cached = mayTradeCache.get(key);
  if (cached === undefined) {
    cached = false;
    for (let i = 0; i < openDoors.length && !cached; i++) {
      if (roomsApart(fromRoom, openDoors[i].room) > MAX_ROOMS_APART) continue;
      const landings = portalReachLandings[i];
      for (const landing of landings) {
        if (roomsApart(landing, toRoom) <= MAX_ROOMS_APART) {
          cached = true;
          break;
        }
      }
    }
    mayTradeCache.set(key, cached);
  }
  return cached;
}

/** Every tile of a room within its keepers' reach. */
export function eachGuardedTile(room: string, visit: (x: number, y: number) => void): void {
  for (const g of guardedRooms.get(room) ?? []) {
    for (let y = Math.max(0, g.y - GUARD_RANGE); y <= Math.min(49, g.y + GUARD_RANGE); y++) {
      for (let x = Math.max(0, g.x - GUARD_RANGE); x <= Math.min(49, g.x + GUARD_RANGE); x++) visit(x, y);
    }
  }
}

export function isGuardedTile(room: string, x: number, y: number): boolean {
  const spots = guardedRooms.get(room);
  if (!spots) return false;
  for (const g of spots) {
    if (Math.abs(g.x - x) <= GUARD_RANGE && Math.abs(g.y - y) <= GUARD_RANGE) return true;
  }
  return false;
}

function directLeastWalk(a: Place, b: Place, range: number): number {
  const p = roomXY(a.room);
  const q = roomXY(b.room);
  const along = (rooms: number, tiles: number): number => Math.abs(rooms * 50 + tiles) - Math.abs(rooms);
  return Math.max(0, Math.max(along(p.rx - q.rx, a.x - b.x), along(p.ry - q.ry, a.y - b.y)) - range);
}

/** No walk from `a` to within `range` of `b` is shorter. Stepping over a border costs nothing. */
export function leastWalk(a: Place, b: Place, range: number): number {
  if (hasDoors()) return 0;
  return directLeastWalk(a, b, range);
}

/** Admissible lower bound on any walk from `a` to within `range` of `b`, overland or through any open portals. */
export function leastPortalWalk(a: Place, b: Place, range: number): number {
  const direct = directLeastWalk(a, b, range);
  if (openDoors.length === 0 || direct === 0) return direct;
  let toDoor = direct;
  let fromDoor = direct;
  for (const d of openDoors) {
    const enter = directLeastWalk(a, d, 0);
    if (enter < toDoor) toDoor = enter;
    const leave = directLeastWalk(d.to, b, range);
    if (leave < fromDoor) fromDoor = leave;
  }
  return Math.min(direct, toDoor + fromDoor);
}

export const roomAt = (rx: number, ry: number): string =>
  `${rx < 0 ? `W${-rx - 1}` : `E${rx}`}${ry < 0 ? `N${-ry - 1}` : `S${ry}`}`;

/** Tiles between two looks at what is left of the tick's share. */
const STRETCH = 256;
/** No tile yet: the walk goes on when it is asked for again. */
const PAUSED = -2;

export interface Walk {
  dist: number;
  steps: number;
}
/** A walk and the rooms it passes. */
export interface Route extends Walk {
  via: string[];
}

const SPAN = 2 * (MAX_ROOMS_APART + DETOUR) + 1;
const SIDE = SPAN * 50;
const SHEET = SIDE * SIDE;
/** From one tile of a sheet to those of DIRS. */
const STEPS = DIRS.map(([dx, dy]) => dy * SIDE + dx);

/** The square of rooms round one room, by its north-west corner. */
interface Sheet {
  middle: string;
  rx: number;
  ry: number;
}

/**
 * Every tile in walking order from one place, explored only as far as the walks asked for. The rooms round the start
 * are the first sheet; a portal reached that leads off it adds the rooms round its far side as one more sheet below.
 */
export class Flood {
  private sheets: Sheet[] = [];
  private cost!: Uint8Array;
  private read!: Uint8Array;
  private dist!: Uint16Array;
  private steps!: Uint16Array;
  /** When each tile was settled, from 1. */
  private rank!: Uint32Array;
  private buckets: number[][] = [];
  private settled = 0;
  private d = 0;
  private i = 0;
  /** Still set at the start of a walk when the game cut off the last one halfway: a tile may be lost. */
  private isWalking = false;
  private readonly doors = new Map<number, Place>();
  /** The portals that led to a tile. */
  private readonly landings = new Map<number, number[]>();

  /** Keepers in the `tamed` rooms are not reckoned with. */
  public constructor(
    private readonly terrainOf: TerrainOf,
    private readonly from: Place,
    private readonly tamed: string[] = []
  ) {
    this.begin();
  }

  private begin(): void {
    this.sheets = [];
    this.cost = new Uint8Array(0);
    this.read = new Uint8Array(0);
    this.dist = new Uint16Array(0);
    this.steps = new Uint16Array(0);
    this.rank = new Uint32Array(0);
    this.doors.clear();
    this.landings.clear();
    this.settled = this.d = this.i = 0;
    const start = this.tile(this.from, this.addSheet(this.from.room));
    this.dist[start] = 0;
    this.buckets = [[start]];
    this.isWalking = false;
  }

  public walk(to: Place, range: number): Walk | null;
  /** A `patient` walk stops when the tick's share of tiles is spent, and is undefined until then. */
  public walk(to: Place, range: number, patient: boolean): Walk | null | undefined;
  public walk(to: Place, range: number, patient = false): Walk | null | undefined {
    const end = this.arrive(to, range, patient);
    if (end === PAUSED) return undefined;
    return end < 0 ? null : { dist: this.dist[end], steps: this.steps[end] };
  }

  /** That walk with the rooms it passes. */
  public route(to: Place, range: number, patient: boolean): Route | null | undefined {
    const walk = this.walk(to, range, patient);
    if (!walk) return walk;
    const via = new Set<string>();
    for (let tile = this.arrive(to, range, patient); tile >= 0; tile = this.before(tile))
      via.add(this.roomAround(tile));
    return { ...walk, via: [...via] };
  }

  /** The tiles of that walk, without the start and the room borders. */
  public tiles(to: Place, range: number): Place[] | null;
  public tiles(to: Place, range: number, patient: boolean): Place[] | null | undefined;
  public tiles(to: Place, range: number, patient = false): Place[] | null | undefined {
    const end = this.arrive(to, range, patient);
    if (end === PAUSED) return undefined;
    if (end < 0) return null;
    const out: Place[] = [];
    for (let tile = end; this.rank[tile] > 1; tile = this.before(tile)) {
      const x = (tile % SIDE) % 50;
      const y = Math.floor(tile / SIDE) % 50;
      if (x === 0 || x === 49 || y === 0 || y === 49 || this.doors.has(tile)) continue;
      out.push({ room: this.roomAround(tile), x, y });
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
    if (y === 0 && wy % SIDE > 0) consider(tile - SIDE, 0);
    if (y === 49 && wy % SIDE < SIDE - 1) consider(tile + SIDE, 0);
    for (const door of this.landings.get(tile) ?? []) consider(door, 0);
    for (const [dx, dy] of DIRS) {
      if (x + dx < 0 || x + dx > 49 || y + dy < 0 || y + dy > 49) continue;
      consider(tile + dy * SIDE + dx, this.cost[tile]);
    }
    return best;
  }

  private arrive(to: Place, range: number, patient: boolean): number {
    if (this.isWalking) this.begin();
    this.isWalking = true;
    const end = this.walkTo(to, range, patient);
    this.isWalking = false;
    return end;
  }

  private walkTo(to: Place, range: number, patient: boolean): number {
    let goals = this.copiesOf(to);
    if (goals.length === 0 && (!hasDoors() || (this.sheets.length === 1 && !doorsNear(this.sheets[0].middle)))) {
      return -1;
    }
    let best = -1;
    for (const goal of goals) {
      const goalX = goal % SIDE;
      const goalY = Math.floor(goal / SIDE);
      for (let y = goalY - range; y <= goalY + range; y++) {
        for (let x = goalX - range; x <= goalX + range; x++) {
          const tile = y * SIDE + x;
          if (this.rank[tile] && (best < 0 || this.rank[tile] < this.rank[best])) best = tile;
        }
      }
    }
    // Those within range of a goal, counted from the first of them.
    const corner = range * (SIDE + 1);
    const wide = 2 * range;
    let known = this.sheets.length;
    let walked = 0;
    while (best < 0) {
      if (++walked % STRETCH === 0) {
        spend(STRETCH);
        if (patient && isSpent()) return PAUSED;
      }
      const tile = this.settle();
      if (tile < 0) return -1;
      if (this.sheets.length !== known) {
        known = this.sheets.length;
        goals = this.copiesOf(to);
      }
      for (const goal of goals) {
        const at = tile - goal + corner;
        if (at >= 0 && at <= 2 * corner && at % SIDE <= wide) best = tile;
      }
    }
    return best;
  }

  private addSheet(middle: string): number {
    const { rx, ry } = roomXY(middle);
    const sheet = this.sheets.push({
      middle,
      rx: rx - MAX_ROOMS_APART - DETOUR,
      ry: ry - MAX_ROOMS_APART - DETOUR
    });
    const larger = <T extends Uint8Array | Uint16Array | Uint32Array>(was: T, now: T): T => (now.set(was), now);
    this.cost = larger(this.cost, new Uint8Array(sheet * SHEET));
    this.read = larger(this.read, new Uint8Array(sheet * SPAN * SPAN));
    this.dist = larger(this.dist, new Uint16Array(sheet * SHEET).fill(0xffff));
    this.steps = larger(this.steps, new Uint16Array(sheet * SHEET));
    this.rank = larger(this.rank, new Uint32Array(sheet * SHEET));
    return sheet - 1;
  }

  /** The place on every sheet that has its room, short of the rim kept for detours. */
  private copiesOf(place: Place): number[] {
    const { rx, ry } = roomXY(place.room);
    const out: number[] = [];
    this.sheets.forEach((sheet, n) => {
      const col = rx - sheet.rx;
      const row = ry - sheet.ry;
      if (Math.min(col, row) >= DETOUR && Math.max(col, row) < SPAN - DETOUR) out.push(this.tile(place, n));
    });
    return out;
  }

  private tile({ room, x, y }: Place, n: number): number {
    const { rx, ry } = roomXY(room);
    const sheet = this.sheets[n];
    return ((n * SPAN + ry - sheet.ry) * 50 + y) * SIDE + (rx - sheet.rx) * 50 + x;
  }

  private roomOf(col: number, row: number): string {
    const sheet = this.sheets[Math.floor(row / SPAN)];
    return roomAt(sheet.rx + col, sheet.ry + (row % SPAN));
  }

  private roomAround(tile: number): string {
    return this.roomOf(Math.floor((tile % SIDE) / 50), Math.floor(tile / SIDE / 50));
  }

  private load(col: number, row: number): void {
    const at = row * SPAN + col;
    if (this.read[at]) return;
    this.read[at] = 1;
    const room = this.roomOf(col, row);
    const terrain = this.terrainOf(room);
    if (!terrain) return;
    for (let y = 0; y < 50; y++) {
      for (let x = 0; x < 50; x++) {
        const mask = terrain(x, y);
        this.cost[(row * 50 + y) * SIDE + col * 50 + x] = mask % 2 === WALL ? 0 : mask === SWAMP ? SWAMP_COST : 1;
      }
    }
    if (!this.tamed.includes(room)) {
      eachGuardedTile(room, (x, y) => {
        const tile = (row * 50 + y) * SIDE + col * 50 + x;
        if (this.cost[tile]) this.cost[tile] = GUARDED_COST;
      });
    }
    for (const { x, y, to } of doorsOf(room)) this.doors.set((row * 50 + y) * SIDE + col * 50 + x, to);
  }

  /** Out on the far side of a portal, unless a way as short is known already. */
  private pass(door: number, to: Place, d: number, steps: number): void {
    if (this.copiesOf(to).some(copy => this.dist[copy] <= d)) return;
    const known = this.sheets.findIndex(sheet => sheet.middle === to.room);
    const n = known < 0 ? this.addSheet(to.room) : known;
    const tile = this.tile(to, n);
    this.load(MAX_ROOMS_APART + DETOUR, n * SPAN + MAX_ROOMS_APART + DETOUR);
    if (!this.cost[tile]) return;
    this.landings.set(tile, [...(this.landings.get(tile) ?? []), door]);
    this.reach(tile, d, steps);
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
    const { d, cost, dist } = this;
    const steps = this.steps[tile];
    const wx = tile % SIDE;
    const wy = (tile - wx) / SIDE;
    const x = wx % 50;
    const y = wy % 50;
    const isRim = x === 0 || x === 49 || y === 0 || y === 49;
    if (isRim || this.settled === 1) this.crossOver(tile, wx, wy);
    const beyond = this.doors.size > 0 && this.doors.get(tile);
    if (beyond) this.pass(tile, beyond, d, steps);
    if (!isRim && !beyond) {
      for (let k = 0; k < 8; k++) {
        const next = tile + STEPS[k];
        const step = cost[next];
        if (step && d + step < dist[next]) this.reach(next, d + step, steps + 1);
      }
      return;
    }
    for (let k = 0; k < 8; k++) {
      const [dx, dy] = DIRS[k];
      if (x + dx < 0 || x + dx > 49 || y + dy < 0 || y + dy > 49) continue;
      const next = tile + STEPS[k];
      const step = this.cost[next];
      if (step) this.reach(next, d + step, steps + 1);
    }
  }

  /** An exit tile and its twin across the border are one place. */
  private crossOver(tile: number, wx: number, wy: number): void {
    const x = wx % 50;
    const y = wy % 50;
    const col = (wx - x) / 50;
    const row = (wy - y) / 50;
    const steps = this.steps[tile];
    this.load(col, row);
    const over = x === 0 ? -1 : x === 49 ? 1 : 0;
    const down = y === 0 ? -1 : y === 49 ? 1 : 0;
    if (over && col + over >= 0 && col + over < SPAN) {
      this.load(col + over, row);
      if (this.cost[tile + over]) this.reach(tile + over, this.d, steps);
    }
    if (down && (row % SPAN) + down >= 0 && (row % SPAN) + down < SPAN) {
      this.load(col, row + down);
      if (this.cost[tile + down * SIDE]) this.reach(tile + down * SIDE, this.d, steps);
    }
  }
}

/** How many open borders lie between two rooms, or Infinity. Cheap: it reads only the borders. */
function overland(terrainOf: TerrainOf, from: string, to: string): number {
  const a = roomXY(from);
  const b = roomXY(to);
  if (Math.max(Math.abs(a.rx - b.rx), Math.abs(a.ry - b.ry)) > MAX_ROOMS_APART) return Infinity;
  if (from === to) return 0;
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
  if (!getRoomTerrain(fromKey) || !getRoomTerrain(toKey)) return Infinity;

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
  if (!hasAnyExit[fromKey]) return Infinity;
  loadExits(toKey);
  if (!hasAnyExit[toKey]) return Infinity;
  const seen = new Uint8Array(roomCount);
  seen[fromKey] = 1;
  const hops = new Uint8Array(roomCount);
  const queue = [fromKey];
  let connected = false;
  for (const cur of queue) {
    const col = cur % wide;
    const row = (cur - col) / wide;
    loadExits(cur);
    const base = cur * 4;
    const tryStep = (next: number, dir: number): void => {
      if (seen[next] || !bordersConnect(cur, next, dir)) return;
      if (next === toKey) connected = true;
      else {
        seen[next] = 1;
        hops[next] = hops[cur] + 1;
        queue.push(next);
      }
    };
    if (row > 0 && exitOpen[base]) tryStep(cur - wide, 0);
    if (!connected && col + 1 < wide && exitOpen[base + 1]) tryStep(cur + 1, 1);
    if (!connected && row + 1 < tall && exitOpen[base + 2]) tryStep(cur + wide, 2);
    if (!connected && col > 0 && exitOpen[base + 3]) tryStep(cur - 1, 3);
    if (connected) return hops[cur] + 1;
  }
  return Infinity;
}

export interface Trip {
  /** Exits passed, portals among them. */
  hops: number;
  /** The first portal on the way. */
  by?: Door;
}

/** The way through the fewest rooms, over land when a portal saves none. Undefined when there is no short way. */
export function tripBetween(terrainOf: TerrainOf, from: string, to: string, openAt = -Infinity): Trip | undefined {
  const direct = overland(terrainOf, from, to);
  let best: Trip | undefined = direct < Infinity ? { hops: direct } : undefined;
  if (from === to || !hasDoors()) return best;
  const landed = new Map<string, Trip>([[from, { hops: 0 }]]);
  const queue = [from];
  for (const at of queue) {
    const trip = landed.get(at)!;
    for (const [room, doors] of doorsIn) {
      const there = trip.hops + overland(terrainOf, at, room) + 1;
      if (there >= (best?.hops ?? Infinity)) continue;
      for (const door of doors) {
        if ((door.closes ?? Infinity) <= openAt) continue;
        const beyond = door.to.room;
        if (there >= (landed.get(beyond)?.hops ?? Infinity)) continue;
        const next = { hops: there, by: trip.by ?? door };
        landed.set(beyond, next);
        queue.push(beyond);
        const hops = there + overland(terrainOf, beyond, to);
        if (hops < (best?.hops ?? Infinity)) best = { hops, by: next.by };
      }
    }
  }
  return best;
}

/** Whether open exits lead from one room to another. */
export const roomsConnect = (terrainOf: TerrainOf, from: string, to: string): boolean =>
  overland(terrainOf, from, to) < Infinity || (hasDoors() && tripBetween(terrainOf, from, to) !== undefined);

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

let engineMapEpoch = 0;
let lastEngineTick = -1;
let lastEngineShard = "";
let lastEngineMap: unknown = null;

export function mapCacheToken(): unknown {
  if (typeof Game === "undefined" || !Game.map) return null;
  const curMap = Game.map;
  const isEngineRuntime = typeof RawMemory !== "undefined" && typeof RawMemory.get === "function";
  if (!isEngineRuntime) return curMap;
  const shard = Game.shard?.name ?? "";
  const tick = typeof Game.time === "number" ? Game.time : 0;
  if (shard !== lastEngineShard || tick < lastEngineTick || (tick === lastEngineTick && curMap !== lastEngineMap)) {
    engineMapEpoch++;
    lastEngineShard = shard;
  }
  lastEngineTick = tick;
  lastEngineMap = curMap;
  return `engine:${shard}:${engineMapEpoch}`;
}

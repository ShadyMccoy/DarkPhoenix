/**
 * src/ops/nodes.ts — the ONE Game.* reader for the Nodes & Ops bot.
 *
 * Compresses the room into graph nodes (spawn/hub, sources, controller) with
 * real terrain-BFS edge distances (cached per room) and attaches the live game
 * objects directly to each node so ops never have to fish through Game.*.
 */
import {
  CARRY_CAP,
  CREEP_LIFE,
  KEEPER_LOOT,
  KEEPER_SOURCE_ENERGY,
  KEEPER_SOURCE_RATE,
  ROAD_UPKEEP_ET_PER_TILE,
  SOURCE_REGEN_TICKS
} from "../primitives";
import { hunterBody } from "../sizing";
import type { Gate, ObservedNode, ObservedRoom, Portal, Raid } from "./ambient";
import {
  CLAIMER_COST,
  Homestead,
  Land,
  claimMineTargets,
  claimWorth,
  dangerAfter,
  hasRank,
  shedColony,
  sponsorColonies
} from "./colonies";
import {
  Door,
  Flood,
  GUARDED_COST,
  Place,
  TerrainOf,
  doorKey,
  doorsOf,
  eachGuardedTile,
  hasDoors,
  inKeeperCentre,
  inKeeperRing,
  isClosed,
  isGuarded,
  leastWalk,
  limitKey,
  limitRooms,
  roomXY,
  roomsApart,
  roomsConnect,
  tripBetween
} from "./paths";
import { exitsOf, openTerrainOf, safeGetTerrain, trailOf } from "./rooms";
import { Kept, lastMeasured } from "./measured";
import { Base, News, addressOf, crossId, liveShards, newsFrom, roomsElsewhere, worthLooking } from "./shards";
import { KEEPER_REACH, setPerils } from "./perils";
import { builtSpawn, corridorTiles, roadGoal } from "./sites";
import { nearer } from "./stock";
import { findPosts } from "./labs";
import { Bid, Market, median } from "./worth";
import { Colony, Den, NodeEdge, NodeGraph, Refill, Trade, Voyage, WorldNode } from "./types";
import { Worn, deadLinkContainers, leftToCrew, towerCare } from "./upkeep";

interface CachedRoomTopology {
  spots: Record<string, number>;
  edges: Record<string, Record<string, NodeEdge>>;
}

const topologyCache: Kept<CachedRoomTopology> = new Map();

interface RoomScan {
  room: Room;
  terrain: RoomTerrain | undefined;
  allStructures: Structure[];
  myStructures: AnyOwnedStructure[];
  dropped: Resource<RESOURCE_ENERGY>[];
  droppedMinerals: Resource[];
  containers: StructureContainer[];
  storages: StructureStorage[];
  stores: (StructureContainer | StructureStorage)[];
  links: StructureLink[];
  extractors: StructureExtractor[];
  terminal: StructureTerminal | undefined;
  labs: StructureLab[];
  sources: Source[];
  sourcesById: Record<string, Source>;
  minerals: Mineral[];
  controller: StructureController | null;
  hostiles: Creep[];
  activeSpawns?: StructureSpawn[];
  mySites?: ConstructionSite[];
  roadPositions: Set<number>;
  roadSig: string;
  obstaclePositions?: Set<number>;
  obsSig?: string;
  walls?: Structure[];
}

interface TickWorldCache {
  tick: number;
  gameRooms: typeof Game.rooms;
  gameCreeps: typeof Game.creeps;
  memory: Memory;
  worldCache: NonNullable<Memory["opsWorld"]>;
  rooms: Map<string, RoomScan>;
  hostiles: Record<string, Creep[]>;
  realm: Realm;
  /** By the owned room each creep works for. */
  creepsByHome: Map<string, Creep[]>;
  shared?: Shared;
  places: Map<string, Places>;
}

interface Shared {
  controllers: WorldNode[];
  sources: WorldNode[];
}

interface Places {
  topo: CachedRoomTopology;
  spawnNode: WorldNode | null;
  mineralNode: WorldNode | null;
  relayNodes: WorldNode[];
  terminalNode: WorldNode | null;
  labNode: WorldNode | null;
  bankNode: WorldNode | null;
}

const buffered = (piles: Resource[], stores: (StructureContainer | StructureStorage | StructureTerminal)[]): number =>
  piles.reduce((sum, p) => sum + p.amount, 0) + stores.reduce((sum, st) => sum + st.store[RESOURCE_ENERGY], 0);

let tickCache: TickWorldCache | null = null;

function countSpots(terrain: RoomTerrain, x: number, y: number): number {
  let n = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
      if (terrain.get(nx, ny) !== TERRAIN_MASK_WALL) n++;
    }
  }
  return n;
}

const roomFacts = (): Record<string, ObservedRoom> => Memory.opsRooms ?? (Memory.opsRooms = {});

/** Trade keeps out of keeper rooms, seen or not: every load would run past the keepers, and pricing those legs
 * costs whole ticks. */
const terrainOf: TerrainOf = name =>
  roomFacts()[name]?.guards || (inKeeperRing(name) && !roomFacts()[name]?.seen) ? undefined : trailOf(name);

/** The keeper rooms a home could hunt in, and those one hunts in now. */
let denRooms = new Set<string>();
let heldDens = new Set<string>();
/** A keeper room that is not held is priced as if it were, and shut to everyone meanwhile. */
const isOffered = (room: string): boolean => denRooms.has(room) && !heldDens.has(room);

/** The keeper rooms a walk between two rooms may cross. */
function waysThrough(a: string, b: string): string[] {
  const ends = [a, b].filter(r => denRooms.has(r));
  return ends.length > 0 || ![a, b].some(inKeeperCentre) ? ends : [...heldDens].sort();
}

const FLOODS_KEPT = 24;
const floods = new Map<string, Flood>();
const trailFloods = new Map<string, Flood>();

const floodFrom = (from: Place, to: Place): Flood | null => {
  const tamed = waysThrough(from.room, to.room);
  const over: TerrainOf = name => (tamed.includes(name) ? trailOf(name) : terrainOf(name));
  return floodOver(over, floods, from, to, tamed);
};
const trailFloodFrom = (from: Place, to: Place): Flood | null => floodOver(trailOf, trailFloods, from, to);

/** Walks from one place share a flood; only the last few places asked about keep theirs. */
function floodOver(
  over: TerrainOf,
  kept: Map<string, Flood>,
  from: Place,
  to: Place,
  tamed: string[] = []
): Flood | null {
  if (!roomsConnect(over, from.room, to.room)) return null;
  const key = `${from.room}:${from.x},${from.y}|${tamed.join()}`;
  const flood = kept.get(key) ?? new Flood(over, from, tamed);
  kept.delete(key);
  kept.set(key, flood);
  if (kept.size > FLOODS_KEPT) kept.delete(kept.keys().next().value as string);
  return flood;
}

const walkFrom = (from: Place, to: Place, range: number): { dist: number; steps: number } | null =>
  floodFrom(from, to)?.walk(to, range) ?? null;

const trailFrom = (from: Place, to: Place, range: number): number =>
  trailFloodFrom(from, to)?.walk(to, range)?.dist ?? Infinity;

const FAR_ROOMS_APART = 3;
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

const roomAtCoord = (rx: number, ry: number): string =>
  `${rx < 0 ? `W${-rx - 1}` : `E${rx}`}${ry < 0 ? `N${-ry - 1}` : `S${ry}`}`;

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
      const next = roomAtCoord(nrx, nry);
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

function farRoomsConnect(fromRoom: string, toRoom: string, openAt?: number): boolean {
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

function trailConnects(fromRoom: string, toRoom: string): boolean {
  return fromRoom === toRoom || roomsConnect(trailOf, fromRoom, toRoom) || farRoomsConnect(fromRoom, toRoom);
}

interface FarHeapItem {
  id: number;
  ri: number;
  x: number;
  y: number;
  g: number;
  f: number;
  s: number;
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

function farTrailWalk(from: Place, to: Place, range: number, maxDist: number): { dist: number; steps: number } | null {
  if (!hasDoors() && leastWalk(from, to, range) > maxDist) return null;
  const box = farRoomSet(from.room, to.room);
  if (!box) return null;
  const toXY = roomXY(to.room);
  const useHeuristic = !box.hasPortals;
  const roomNames: string[] = [];
  const roomCoords: { rx: number; ry: number }[] = [];
  const roomIds = new Map<string, number>();
  const roomCosts: Uint8Array[] = [];
  const loadRoom = (room: string): number => {
    const existing = roomIds.get(room);
    if (existing !== undefined) return existing;
    const terrain = trailOf(room);
    if (!terrain) return -1;
    const ri = roomNames.length;
    roomNames.push(room);
    roomCoords.push(roomXY(room));
    roomIds.set(room, ri);
    const costs = new Uint8Array(2500);
    for (let y = 0; y < 50; y++) {
      for (let x = 0; x < 50; x++) {
        const mask = terrain(x, y);
        costs[y * 50 + x] = mask % 2 === 1 ? 0 : mask === 2 ? 5 : 1;
      }
    }
    eachGuardedTile(room, (x, y) => {
      const idx = y * 50 + x;
      if (costs[idx]) costs[idx] = GUARDED_COST;
    });
    roomCosts.push(costs);
    return ri;
  };
  const startRi = loadRoom(from.room);
  if (startRi < 0) return null;
  const startCoord = roomCoords[startRi];
  const startId = startRi * 2500 + from.y * 50 + from.x;
  const startH = useHeuristic ? rawLeastWalk(startCoord.rx, startCoord.ry, from.x, from.y, toXY, to, range) : 0;
  if (startH > maxDist) return null;
  const heap: FarHeapItem[] = [];
  const bestG = new Map<number, number>([[startId, 0]]);
  const settled = new Set<number>();
  farHeapPush(heap, { id: startId, ri: startRi, x: from.x, y: from.y, g: 0, f: startH, s: 0 });
  const push = (ri: number, x: number, y: number, g: number, s: number): void => {
    if (g > maxDist) return;
    const id = ri * 2500 + y * 50 + x;
    if (settled.has(id) || g >= (bestG.get(id) ?? Infinity)) return;
    const coord = roomCoords[ri];
    const h = useHeuristic ? rawLeastWalk(coord.rx, coord.ry, x, y, toXY, to, range) : 0;
    const f = g + h;
    if (f > maxDist) return;
    bestG.set(id, g);
    farHeapPush(heap, { id, ri, x, y, g, f, s });
  };
  while (heap.length > 0) {
    const cur = farHeapPop(heap);
    if (cur.f > maxDist) return null;
    if (settled.has(cur.id)) continue;
    settled.add(cur.id);
    const room = roomNames[cur.ri];
    if (room === to.room && Math.max(Math.abs(cur.x - to.x), Math.abs(cur.y - to.y)) <= range) {
      return { dist: cur.g, steps: cur.s };
    }
    const coord = roomCoords[cur.ri];
    const cross = (nx: number, ny: number, dx: number, dy: number): void => {
      const nextRoom = roomAtCoord(coord.rx + dx, coord.ry + dy);
      if (!box.rooms.has(nextRoom)) return;
      const nri = loadRoom(nextRoom);
      if (nri >= 0 && roomCosts[nri][ny * 50 + nx] > 0) push(nri, nx, ny, cur.g, cur.s);
    };
    if (cur.x === 0) cross(49, cur.y, -1, 0);
    else if (cur.x === 49) cross(0, cur.y, 1, 0);
    if (cur.y === 0) cross(cur.x, 49, 0, -1);
    else if (cur.y === 49) cross(cur.x, 0, 0, 1);
    if (box.hasPortals) {
      for (const door of doorsOf(room)) {
        if (door.x !== cur.x || door.y !== cur.y || (door.closes ?? Infinity) <= Game.time) continue;
        if (!box.rooms.has(door.to.room)) continue;
        const nri = loadRoom(door.to.room);
        if (nri >= 0 && roomCosts[nri][door.to.y * 50 + door.to.x] > 0) {
          push(nri, door.to.x, door.to.y, cur.g, cur.s);
        }
      }
    }
    const costs = roomCosts[cur.ri];
    for (const [dx, dy] of FAR_DIRS) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
      const stepCost = costs[ny * 50 + nx];
      if (stepCost > 0) push(cur.ri, nx, ny, cur.g + stepCost, cur.s + 1);
    }
  }
  return null;
}

function claimTrailDist(from: Place, to: Place, range: number): number {
  if (roomsApart(from.room, to.room) <= FAR_ROOMS_APART) return trailFrom(from, to, range);
  return farTrailWalk(from, to, range, CREEP_CLAIM_LIFE_TIME - 1)?.dist ?? Infinity;
}

/** Changes when a room or portal opens or shuts for trade. */
let tradeStamp = "";
/** Changes when a walk of trade between the two may. Taking or giving up a keeper room leaves all others as they were. */
const tradeNow = (a: Place, b: Place): string => `${tradeStamp}|${waysThrough(a.room, b.room).join()}`;

/** How close a creep must get to use a node: a controller is worked from 3 away. */
const reachOf = (kind: string): number => (kind === "controller" ? 3 : 1);

function edgeTo(from: Place, to: Place & { id: string }, range: number): NodeEdge | null {
  const path = walkFrom(from, to, range);
  return path && { to: to.id, ...path };
}

function getTopology(room: Room, anchors: { id: string; x: number; y: number; range: number }[]): CachedRoomTopology {
  const key = `${room.name}|${anchors.map(a => a.id).join(",")}`;
  const corner = { room: room.name, x: 0, y: 0 };
  return lastMeasured(topologyCache, key, tradeStamp, corner, () => measureTopology(room, anchors));
}

function measureTopology(
  room: Room,
  anchors: { id: string; x: number; y: number; range: number }[]
): CachedRoomTopology {
  const terrain = Game.map.getRoomTerrain(room.name);
  const spots: Record<string, number> = {};
  const edges: Record<string, Record<string, NodeEdge>> = {};

  for (const a of anchors) {
    spots[a.id] = countSpots(terrain, a.x, a.y);
    edges[a.id] = {};
  }
  for (const a of anchors) {
    for (const b of anchors) {
      if (a.id === b.id) {
        edges[a.id][b.id] = { to: b.id, dist: 0, steps: 0 };
        continue;
      }
      const here = { room: room.name, x: a.x, y: a.y };
      const edge = edgeTo(here, { id: b.id, room: room.name, x: b.x, y: b.y }, b.range);
      if (edge) edges[a.id][b.id] = edge;
    }
  }

  return { spots, edges };
}

const EMPTY_ITEMS: never[] = [];

function near<T extends { pos: RoomPosition }>(items: T[], x: number, y: number, r: number): T[] {
  if (items.length === 0) return EMPTY_ITEMS;
  const out: T[] = [];
  for (const item of items) {
    if (Math.max(Math.abs(item.pos.x - x), Math.abs(item.pos.y - y)) <= r) {
      out.push(item);
    }
  }
  return out.length === 0 ? EMPTY_ITEMS : out;
}

interface SameRoadGeom {
  obsSig: string;
  roadSig: string;
  tiles: number[];
  swamps: number;
  pavedSwamps: number;
  unpavedPlain: number;
  unpavedSwamps: number;
  edgeSteps: number;
  roaded: boolean;
  roadCoverage: number;
  swampTiles: number;
}

interface RoomRoadTiles {
  room: string;
  tiles: number[];
  swamps: number[];
}

interface CrossRoadGeom {
  rooms: RoomRoadTiles[];
  swamps: number;
  pavedSwamps: number;
  unpavedPlain: number;
  unpavedSwamps: number;
  total: number;
  roadSigs: string[];
  edgeSteps: number;
  roaded: boolean;
  roadCoverage: number;
  swampTiles: number;
}

const roadPathCache = new Map<string, SameRoadGeom>();
const crossRoadGeomCache: Kept<CrossRoadGeom | null> = new Map();

const pathCache: Kept<NodeEdge | null> = new Map();
const trailCache: Kept<NodeEdge | null> = new Map();

/** The edge from `a` to `b`, or null when nothing can walk it. Cached: terrain never changes. The room being
 * settled is walked to by trail. */
function edgeBetween(
  a: Place & { id: string },
  b: Place & { id: string },
  range: number,
  sameRoomTopo: CachedRoomTopology,
  settling?: string
): NodeEdge | null {
  if (a.id === b.id) return { to: b.id, dist: 0, steps: 0 };
  if (a.room === b.room) {
    const known = sameRoomTopo.edges[a.id]?.[b.id];
    if (known) return known;
  }
  const key = `${a.id}@${a.room}:${a.x},${a.y}>${b.id}@${b.room}:${b.x},${b.y}`;
  const onTrail = settling !== undefined && (a.room === settling || b.room === settling);
  const [kept, now] = onTrail ? [trailCache, limitKey()] : [pathCache, tradeNow(a, b)];
  if (!hasDoors() && range === 1 && !a.id.startsWith("ctrl:") && !b.id.startsWith("ctrl:")) {
    const revKey = `${b.id}@${b.room}:${b.x},${b.y}>${a.id}@${a.room}:${a.x},${a.y}`;
    const rev = kept.get(revKey);
    if (rev?.past === now) return rev.value ? { ...rev.value, to: b.id } : null;
  }
  return lastMeasured(kept, key, now, a, () => {
    const path = onTrail
      ? roomsApart(a.room, b.room) <= FAR_ROOMS_APART
        ? trailFloodFrom(a, b)?.walk(b, range)
        : farTrailWalk(a, b, range, CREEP_LIFE_TIME - 1)
      : floodFrom(a, b)?.walk(b, range);
    return path ? { to: b.id, ...path } : null;
  });
}

const NO_TOPOLOGY: CachedRoomTopology = { spots: {}, edges: {} };

/** How far `c` is from where a job is done, or Infinity. */
export function distTo(graph: NodeGraph, station: Place & { id: string }, c: Creep): number {
  const at = { id: "creep", room: c.pos.roomName, x: c.pos.x, y: c.pos.y };
  return edgeBetween(station, at, 1, NO_TOPOLOGY, graph.colony?.room)?.dist ?? Infinity;
}

/** Build the unified world NodeGraph anchored at `room`'s spawn (the ONE Game.* reader).
 *
 * Every source & controller across all visible/previously-observed rooms enters
 * the exact same `sourceNodes` / `controllerNodes` lists — zero "home" vs "remote"
 * split. Cross-room edges use continuous world-tile distance; same-room edges
 * use cached terrain Dijkstra. */
/** A walkable tile next to the spawn that also touches the core link and the bank store. */
function findTellerPost(
  roomName: string,
  spawn: StructureSpawn,
  link: StructureLink | undefined,
  stores: (StructureContainer | StructureStorage)[],
  structures: Structure[]
): { x: number; y: number } | undefined {
  if (!link) return undefined;
  const terrain = Game.map.getRoomTerrain(roomName);
  const touches = (x: number, y: number, p: RoomPosition): boolean =>
    Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) === 1;
  const offsets = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
    [0, -1],
    [-1, 0],
    [1, 0],
    [0, 1]
  ];
  for (const type of [STRUCTURE_STORAGE, STRUCTURE_CONTAINER]) {
    for (const [dx, dy] of offsets) {
      const x = spawn.pos.x + dx;
      const y = spawn.pos.y + dy;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL || !touches(x, y, link.pos)) continue;
      const blocked = structures.some(
        s =>
          s.pos.x === x &&
          s.pos.y === y &&
          s.structureType !== STRUCTURE_CONTAINER &&
          s.structureType !== STRUCTURE_ROAD
      );
      if (!blocked && stores.some(s => s.structureType === type && touches(x, y, s.pos))) return { x, y };
    }
  }
  return undefined;
}

/** Open tiles touching both the spawn and a source. */
function sharedTiles(
  terrain: RoomTerrain,
  spawn: RoomPosition,
  source: { x: number; y: number },
  taken: Set<number>
): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let x = spawn.x - 1; x <= spawn.x + 1; x++) {
    for (let y = spawn.y - 1; y <= spawn.y + 1; y++) {
      if (Math.max(Math.abs(x - source.x), Math.abs(y - source.y)) !== 1) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL || taken.has(x * 50 + y)) continue;
      out.push({ x, y });
    }
  }
  return out;
}

const spawnWalks: Kept<number | null> = new Map();

/** Walking distance from a spawn to a source, or null when no walk reaches it. Cached: terrain never changes. */
function spawnWalk(from: Place, to: Place & { id: string; kind: string }): number | null {
  const key = `${from.room}:${from.x},${from.y}>${to.id}`;
  return lastMeasured(
    spawnWalks,
    key,
    tradeNow(from, to),
    from,
    () => walkFrom(from, to, reachOf(to.kind))?.dist ?? null
  );
}

const spawnTrails: Kept<number> = new Map();

/** The same for a claimer, who may cross keeper rooms: Infinity when no trail reaches it. */
function spawnTrail(from: Place, to: Place & { id: string; kind: string }): number {
  const key = `${from.room}:${from.x},${from.y}>${to.id}`;
  return lastMeasured(spawnTrails, key, limitKey(), from, () => claimTrailDist(from, to, reachOf(to.kind)), Infinity);
}

const isActive = (s: Structure): boolean => typeof s.isActive !== "function" || s.isActive();

const myName = (): string | undefined => Object.values(Game.spawns)[0]?.owner.username;

function scanRoom(r: Room, terrain: RoomTerrain | undefined): RoomScan {
  const allStructures = r.find(FIND_STRUCTURES);
  const myStructures = r.find(FIND_MY_STRUCTURES);
  const allDropped = r.find(FIND_DROPPED_RESOURCES, { filter: d => d.amount > 0 });
  const dropped: Resource<RESOURCE_ENERGY>[] = [];
  const droppedMinerals: Resource[] = [];
  for (const d of allDropped) {
    if (d.resourceType === RESOURCE_ENERGY) dropped.push(d as Resource<RESOURCE_ENERGY>);
    else droppedMinerals.push(d);
  }
  const sources = r.find(FIND_SOURCES);
  const sourcesById: Record<string, Source> = {};
  for (const s of sources) sourcesById[`src:${s.id}`] = s;
  const minerals = typeof FIND_MINERALS !== "undefined" ? r.find(FIND_MINERALS) : [];
  const containers: StructureContainer[] = [];
  const roadPositions = new Set<number>();
  let roadSum = 0;
  let roadSq = 0;
  for (const s of allStructures) {
    if (s.structureType === STRUCTURE_ROAD) {
      const k = s.pos.x * 50 + s.pos.y;
      if (!roadPositions.has(k)) {
        roadPositions.add(k);
        roadSum += k;
        roadSq += (k + 1) * (k + 1);
      }
    } else if (s.structureType === STRUCTURE_CONTAINER) {
      containers.push(s as StructureContainer);
    }
  }
  const storages: StructureStorage[] = [];
  const links: StructureLink[] = [];
  const extractors: StructureExtractor[] = [];
  const labs: StructureLab[] = [];
  let terminal: StructureTerminal | undefined;
  for (const s of myStructures) {
    if (s.structureType === STRUCTURE_STORAGE) storages.push(s as StructureStorage);
    else if (s.structureType === STRUCTURE_LINK && isActive(s)) links.push(s as StructureLink);
    else if (s.structureType === "extractor" && isActive(s)) extractors.push(s as StructureExtractor);
    else if (s.structureType === "terminal" && isActive(s)) terminal = s as StructureTerminal;
    else if (s.structureType === "lab") labs.push(s as StructureLab);
  }
  return {
    room: r,
    terrain,
    allStructures,
    myStructures,
    dropped,
    droppedMinerals,
    containers,
    storages,
    stores: [...storages, ...containers],
    links,
    extractors,
    terminal,
    labs,
    sources,
    sourcesById,
    minerals,
    controller: r.controller ?? null,
    hostiles: hostilesIn(r),
    roadPositions,
    roadSig: `${roadPositions.size}:${roadSum}:${roadSq}`
  };
}

function getRoomObstacles(scan: RoomScan): { obstaclePositions: Set<number>; obsSig: string } {
  if (scan.obstaclePositions && scan.obsSig !== undefined) {
    return { obstaclePositions: scan.obstaclePositions, obsSig: scan.obsSig };
  }
  const obstaclePositions = new Set<number>();
  let obsSum = 0;
  let obsSq = 0;
  for (const s of scan.allStructures) {
    if (
      s.structureType === STRUCTURE_ROAD ||
      s.structureType === STRUCTURE_CONTAINER ||
      s.structureType === STRUCTURE_RAMPART
    ) {
      continue;
    }
    const key = s.pos.x * 50 + s.pos.y;
    if (!obstaclePositions.has(key)) {
      obstaclePositions.add(key);
      obsSum += key;
      obsSq += (key + 1) * (key + 1);
    }
  }
  const obsSig = `${obstaclePositions.size}:${obsSum}:${obsSq}`;
  scan.obstaclePositions = obstaclePositions;
  scan.obsSig = obsSig;
  return { obstaclePositions, obsSig };
}

function getRoomSites(scan: RoomScan): ConstructionSite[] {
  if (!scan.mySites) scan.mySites = scan.room.find(FIND_MY_CONSTRUCTION_SITES);
  return scan.mySites;
}

function isSealed(scan: RoomScan, terrain: RoomTerrain, at: { x: number; y: number }): boolean {
  const walls = wallsRound(scan, at);
  return walls.length > 0 && walls.length >= countSpots(terrain, at.x, at.y);
}

function wallsRound(scan: RoomScan, at: { x: number; y: number }): Structure[] {
  if (!scan.walls) scan.walls = scan.allStructures.filter(s => s.structureType === STRUCTURE_WALL);
  return scan.walls.filter(s => s.pos.inRangeTo(at.x, at.y, 1));
}

const NEIGHBOURS: [number, number][] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1]
];

/** The tiles a creep can walk to from the exits of the room or from a spawn of ours, round all that is built. */
function walkableFromOutside(scan: RoomScan, terrain: RoomTerrain): Set<number> {
  const { obstaclePositions } = getRoomObstacles(scan);
  const free = (x: number, y: number): boolean =>
    x >= 0 &&
    x <= 49 &&
    y >= 0 &&
    y <= 49 &&
    terrain.get(x, y) !== TERRAIN_MASK_WALL &&
    !obstaclePositions.has(x * 50 + y);
  const queue: [number, number][] = [];
  const seen = new Set<number>();
  const visit = (x: number, y: number): void => {
    if (!free(x, y) || seen.has(x * 50 + y)) return;
    seen.add(x * 50 + y);
    queue.push([x, y]);
  };
  for (let i = 0; i < 50; i++) {
    visit(i, 0);
    visit(i, 49);
    visit(0, i);
    visit(49, i);
  }
  for (const s of scan.myStructures) {
    if (s.structureType === STRUCTURE_SPAWN) NEIGHBOURS.forEach(([dx, dy]) => visit(s.pos.x + dx, s.pos.y + dy));
  }
  for (const [x, y] of queue) {
    NEIGHBOURS.forEach(([dx, dy]) => visit(x + dx, y + dy));
  }
  return seen;
}

/** The wall chosen at each sealed source. It stands until something is built or falls in the room. */
const chosenWalls = new Map<string, { sig: string; id?: string }>();

function wallToBreak(scan: RoomScan, terrain: RoomTerrain, srcId: string, walls: Structure[]): Structure | undefined {
  const sig = getRoomObstacles(scan).obsSig;
  let choice = chosenWalls.get(srcId);
  if (choice?.sig !== sig) {
    const outside = walkableFromOutside(scan, terrain);
    // The walls of a novice area have no hits and cannot be broken.
    const [weakest] = walls
      .filter(w => w.hits > 0 && NEIGHBOURS.some(([dx, dy]) => outside.has((w.pos.x + dx) * 50 + w.pos.y + dy)))
      .sort((a, b) => a.hits - b.hits);
    choice = { sig, id: weakest?.id };
    chosenWalls.set(srcId, choice);
  }
  return walls.find(w => w.id === choice?.id);
}

/** Where a source can be dug from, and what to break when that is nowhere. */
function seatsAt(
  scan: RoomScan,
  terrain: RoomTerrain,
  srcId: string,
  at: { x: number; y: number },
  ground = countSpots(terrain, at.x, at.y)
): Pick<ObservedNode, "ground" | "spots" | "sealed" | "wall"> {
  const walls = wallsRound(scan, at);
  const spots = ground - walls.length;
  if (walls.length === 0 || spots > 0) return { ground, spots };
  const wall = wallToBreak(scan, terrain, srcId, walls);
  return {
    ground,
    spots: 0,
    sealed: true,
    ...(wall ? { wall: { x: wall.pos.x, y: wall.pos.y, hits: wall.hits } } : {})
  };
}

function buildTickCache(worldCache: NonNullable<Memory["opsWorld"]>): TickWorldCache {
  const rooms = new Map<string, RoomScan>();
  const hostiles: Record<string, Creep[]> = {};
  const hubs: Place[] = [];
  const me = myName();
  noteFoes();

  for (const rName of Object.keys(Game.rooms)) {
    const r = Game.rooms[rName];
    const terrain = safeGetTerrain(rName);
    const scan = scanRoom(r, terrain);
    rooms.set(rName, scan);
    hostiles[rName] = scan.hostiles;
    lookAt(scan);

    const ctrl = scan.controller;
    const ctrlId = ctrl ? `ctrl:${ctrl.id}` : undefined;
    if (ctrl && ctrlId) {
      const res = ctrl.reservation && ctrl.reservation.ticksToEnd > 0 ? ctrl.reservation : undefined;
      const reservedUntil = res && res.username === me ? Game.time + res.ticksToEnd : undefined;
      const takenUntil = res && res.username !== me ? Game.time + res.ticksToEnd : undefined;
      const existingCtrl = worldCache[ctrlId];
      worldCache[ctrlId] = {
        id: ctrlId,
        kind: "controller",
        room: rName,
        x: ctrl.pos.x,
        y: ctrl.pos.y,
        spots: existingCtrl ? existingCtrl.spots : terrain ? countSpots(terrain, ctrl.pos.x, ctrl.pos.y) : 0,
        owned: Boolean(ctrl.my),
        taken: Boolean((ctrl.owner && !ctrl.my) || (ctrl.reservation && ctrl.reservation.username !== me)),
        reservedUntil,
        takenUntil,
        ...(terrain && isSealed(scan, terrain, ctrl.pos) ? { sealed: true } : {})
      };
      if (ctrl.my) {
        const spawns = r.find(FIND_MY_SPAWNS).filter(isActive);
        scan.activeSpawns = spawns;
        if (spawns.length > 0) {
          hubs.push({ room: rName, x: spawns[0].pos.x, y: spawns[0].pos.y });
        }
      }
    }

    for (const src of scan.sources) {
      const srcId = `src:${src.id}`;
      const existingSrc = worldCache[srcId];
      worldCache[srcId] = {
        id: srcId,
        kind: "source",
        room: rName,
        x: src.pos.x,
        y: src.pos.y,
        ...(terrain ? seatsAt(scan, terrain, srcId, src.pos, existingSrc?.ground) : { spots: existingSrc?.spots ?? 0 }),
        controllerNodeId: ctrlId,
        energyCapacity: src.energyCapacity
      };
    }
  }

  // Before anything is walked.
  const allSources = Object.values(worldCache).filter(o => o.kind === "source");
  const rawHunts = readHunts(allSources, hubs);
  const hunts = pickKeeperRooms(rawHunts, allSources, hubs, undefined, roomFacts(), heldRooms(rawHunts, hubs));
  const held = heldRooms(hunts, hubs);
  shutRooms(hunts, held);
  setPerils(readPerils(held, rooms));
  const realm = readRealm(worldCache, rooms, hubs, hunts);
  const creepsByHome = new Map<string, Creep[]>();
  for (const name of Object.keys(Game.creeps)) {
    const c = Game.creeps[name];
    const home = homeOf(c, realm, worldCache);
    const crew = creepsByHome.get(home);
    if (crew) crew.push(c);
    else creepsByHome.set(home, [c]);
  }

  return {
    tick: Game.time,
    gameRooms: Game.rooms,
    gameCreeps: Game.creeps,
    memory: Memory,
    worldCache,
    rooms,
    hostiles,
    realm,
    creepsByHome,
    places: new Map()
  };
}

/** Which owned room mines each source. A source in an owned room that has a spawn is that room's own.
 * A source in a room being settled is mined by the room settling it.
 * Any other source goes to the owned spawn with the cheapest walk to it (through room exits).
 * A source no owned spawn can walk to, or in a room another player holds, has no owner. Ties go to the lower room name. Every room reads
 * the same owned spawns and sources, so every room's graph reaches the same answer. */
function miningOwners(
  sources: ObservedNode[],
  spawnsAt: Place[],
  offLimits: (s: ObservedNode) => boolean
): Record<string, string> {
  const owners: Record<string, string> = {};
  for (const src of sources) {
    const own = spawnsAt.find(s => s.room === src.room);
    if (own) {
      owners[src.id] = own.room;
      continue;
    }
    if (offLimits(src)) continue;
    let best: { room: string; d: number } | null = null;
    const least = new Map(spawnsAt.map(s => [s, leastWalk(s, src, reachOf(src.kind))]));
    for (const s of [...spawnsAt].sort((a, b) => least.get(a)! - least.get(b)!)) {
      if (best && least.get(s)! > best.d) break;
      const d = spawnWalk(s, src);
      if (d === null) continue;
      if (!best || d < best.d || (d === best.d && s.room < best.room)) best = { room: s.room, d };
    }
    if (best) owners[src.id] = best.room;
  }
  return owners;
}

const KEEPER = "Source Keeper";
const INVADER = "Invader";
/** Strongholds stay; another player's room may be given up. */
const CLOSED_FOR_GOOD = 1e9;
const CLOSED_BY_PLAYER = 20000;
/** Free rooms worth telling another shard about. */
const LANDS_TOLD = 5;
/** How old a look may get. */
const LOOK_AGAIN = 5000;
/** Rooms from home a hunter may be sent. */
const HUNT_REACH = 2;
/** How long a scout may take to a room before it is given up, and until the next one tries. */
const SCOUT_PATIENCE = 500;
const TRY_AGAIN = 2000;

/** How near its lair a keeper looks for the source it will guard. */
const LAIR_REACH = 5;
/** How far from its source a keeper may die. */
const LOOT_REACH = 4;
/** Ticks before a keeper comes out that everyone but the hunter leaves: enough for a miner at half pace. */
const KEEPER_NOTICE = 12;
interface Hunt {
  walk: number;
  lap: number;
  /** Ticks to walk from each source to each other, by their ids. */
  hops: Record<string, Record<string, number>>;
}
const huntWalks = new Map<string, Hunt | null>();

/** Walks to and round `sources` in a keeper room, past the `shut` rooms. Null when there is no way. */
export function huntWalk(from: Place, room: string, sources: ObservedNode[], shut: string[]): Hunt | null {
  const key = `${from.room}:${from.x},${from.y}>${room}|${sources.length}|${shut.join()}|${doorKey()}`;
  const known = huntWalks.get(key);
  if (known !== undefined) return known;
  const inside: TerrainOf = name => (name === room ? openTerrainOf(name) : undefined);
  const ticks = (terrain: TerrainOf, start: Place, ends: ObservedNode[]): number[] => {
    if (ends.length === 0 || !roomsConnect(terrain, start.room, room)) return [];
    const flood = new Flood(terrain, start, [room]);
    return ends.map(s => flood.walk(s, 1)?.dist ?? Infinity);
  };
  const open: TerrainOf = name => (name !== room && shut.includes(name) ? undefined : openTerrainOf(name));
  const walk = Math.min(...ticks(open, from, sources));
  // The round stays in the room. No keeper room has more than three sources, so a lap is every pair of them, and a pair walks it twice.
  const hops: Hunt["hops"] = {};
  for (const s of sources) hops[s.id] = { [s.id]: 0 };
  let pairs = 0;
  sources.forEach((s, i) => {
    const others = sources.slice(i + 1);
    ticks(inside, s, others).forEach((d, j) => {
      hops[s.id][others[j].id] = hops[others[j].id][s.id] = d;
      pairs += d;
    });
  });
  const lap = pairs * (sources.length === 2 ? 2 : 1);
  const hunt = walk + lap < Infinity ? { walk, lap, hops } : null;
  huntWalks.set(key, hunt);
  return hunt;
}

const closedNow = (): string[] => {
  const rooms = roomFacts();
  return Object.keys(rooms).filter(r => (rooms[r].closedUntil ?? 0) > Game.time);
};

/** Rooms a hunter does not cross on its way to another. */
const barredNow = (): string[] => {
  const rooms = roomFacts();
  return [...closedNow(), ...Object.keys(rooms).filter(r => rooms[r].guards)];
};

/** Each keeper room within reach by the owned room nearest to it that can buy its hunter. */
function readHunts(sources: ObservedNode[], hubs: Place[]): Record<string, Hunt & { home: string }> {
  const hunts: Record<string, Hunt & { home: string }> = {};
  const shut = barredNow();
  const rooms = roomFacts();
  for (const room of Object.keys(rooms)) {
    if (!rooms[room].guards || (rooms[room].closedUntil ?? 0) > Game.time) continue;
    const here = sources.filter(s => s.room === room);
    const able = hubs.filter(
      hub =>
        roomsApart(hub.room, room) <= HUNT_REACH &&
        hunterBody(Game.rooms[hub.room].energyCapacityAvailable, here.length, 0)
    );
    for (const hub of able) {
      const hunt = huntWalk(hub, room, here, shut);
      if (!hunt) continue;
      if (!hunts[room] || hunt.walk < hunts[room].walk) hunts[room] = { ...hunt, home: hub.room };
    }
  }
  return hunts;
}

const CENTRE_SOURCES = 3;
const CENTRE_ENTRY_OFFSET = 25;
const RICH_MINER_ET = 950 / CREEP_LIFE;
const HAUL_COST_PER_ET_TILE = (2 * 100) / (CREEP_LIFE * CARRY_CAP);

const richSourceNetEt = (dist: number, guarded: boolean): number => {
  const gross = KEEPER_SOURCE_RATE + (guarded ? KEEPER_LOOT / SOURCE_REGEN_TICKS : 0);
  return Math.max(0, gross * (1 - dist * HAUL_COST_PER_ET_TILE) - RICH_MINER_ET - dist * ROAD_UPKEEP_ET_PER_TILE);
};

const sectorCentre = (room: string): string | undefined => {
  if (!inKeeperRing(room)) return undefined;
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(room);
  if (!m) return undefined;
  const x = Number(m[2]);
  const y = Number(m[4]);
  return `${m[1]}${x - (x % 10) + 5}${m[3]}${y - (y % 10) + 5}`;
};

const isCentreOpen = (room: string, rooms: Record<string, ObservedRoom>): boolean =>
  (rooms[room]?.closedUntil ?? 0) <= Game.time;

export interface KeeperScore {
  room: string;
  home: string;
  walk: number;
  ownEt: number;
  centreEt: number;
  totalEt: number;
  centre?: string;
}

const keeperDistsCache = new Map<string, { own: number[]; centres: Record<string, number[]> }>();

function measureKeeperDists(
  from: Place,
  room: string,
  here: ObservedNode[],
  sources: ObservedNode[],
  shut: string[],
  rooms: Record<string, ObservedRoom>
): { own: number[]; centres: Record<string, number[]> } {
  const centreExits = exitsOf(room)
    .filter(c => inKeeperCentre(c) && isCentreOpen(c, rooms))
    .sort();
  const hereSig = here.map(s => `${s.id}@${s.x},${s.y}`).join(";");
  const centreSig = centreExits
    .map(c =>
      rooms[c]?.seen
        ? `${c}:${sources
            .filter(s => s.room === c)
            .map(s => `${s.id}@${s.x},${s.y}`)
            .join(",")}`
        : `${c}:?`
    )
    .join(";");
  const key = `${from.room}:${from.x},${from.y}|${room}|${shut.join()}|${doorKey()}|${hereSig}|${centreSig}`;
  const cached = keeperDistsCache.get(key);
  if (cached) return cached;
  const open: TerrainOf = name => (name !== room && shut.includes(name) ? undefined : openTerrainOf(name));
  const openShut: TerrainOf = name => (shut.includes(name) ? undefined : openTerrainOf(name));
  const flood = new Flood(open, from, [room]);
  const own = here.map(s => flood.walk(s, 1)?.dist ?? Infinity);
  const centres: Record<string, number[]> = {};
  for (const c of centreExits) {
    if (roomsConnect(openShut, from.room, c) || !roomsConnect(open, from.room, c)) continue;
    if (rooms[c]?.seen) {
      const dists = sources
        .filter(s => s.room === c)
        .map(s => flood.walk(s, 1)?.dist ?? Infinity)
        .filter(Number.isFinite);
      if (dists.length > 0) centres[c] = dists;
    } else {
      const entry = flood.walk({ room: c, x: 25, y: 25 }, 23)?.dist;
      if (entry !== undefined) {
        centres[c] = Array.from({ length: CENTRE_SOURCES }, () => entry + CENTRE_ENTRY_OFFSET);
      }
    }
  }
  const result = { own, centres };
  keeperDistsCache.set(key, result);
  return result;
}

const compareKeeperScore = (a: KeeperScore, b: KeeperScore): number =>
  b.totalEt - a.totalEt || b.ownEt - a.ownEt || a.walk - b.walk || (a.room < b.room ? -1 : a.room > b.room ? 1 : 0);

function rankKeeperRooms(
  hunts: Record<string, Hunt & { home: string }>,
  sources: ObservedNode[],
  hubs: Place[],
  shut: string[],
  rooms: Record<string, ObservedRoom>,
  held: Set<string>
): { scores: Record<string, KeeperScore>; groupOf: Record<string, string> } {
  const hubByRoom = new Map(hubs.map(h => [h.room, h]));
  const otherReachable = new Map<string, Set<string>>();
  for (const other of held) {
    const otherHome = hunts[other]?.home;
    if (!otherHome) continue;
    const otherOpen: TerrainOf = name => (name !== other && shut.includes(name) ? undefined : openTerrainOf(name));
    for (const exit of exitsOf(other)) {
      if (!inKeeperCentre(exit) || !isCentreOpen(exit, rooms) || !roomsConnect(otherOpen, otherHome, exit)) continue;
      for (const home of new Set(Object.values(hunts).map(h => h.home))) {
        if (home === otherHome) continue;
        let set = otherReachable.get(home);
        if (!set) {
          set = new Set();
          otherReachable.set(home, set);
        }
        set.add(exit);
      }
    }
  }
  const list: KeeperScore[] = [];
  const groupOf: Record<string, string> = {};
  for (const [room, hunt] of Object.entries(hunts)) {
    const hub = hubByRoom.get(hunt.home) ?? { room: hunt.home, x: 25, y: 25 };
    const here = sources.filter(s => s.room === room);
    const dists = measureKeeperDists(hub, room, here, sources, shut, rooms);
    const rawOwnEt = dists.own.reduce((sum, d) => (Number.isFinite(d) ? sum + richSourceNetEt(d, true) : sum), 0);
    const budget = Game.rooms[hunt.home]?.energyCapacityAvailable ?? 0;
    const body = budget > 0 ? hunterBody(budget, here.length, hunt.lap) : null;
    const hunterEt = body ? (body.move * 50 + body.attack * 80 + body.heal * 250) / CREEP_LIFE : 0;
    const ownEt = Math.max(0, rawOwnEt - hunterEt);
    const blockedCentres = otherReachable.get(hunt.home);
    let bestCentre: string | undefined;
    let bestCentreEt = 0;
    for (const [centre, cDists] of Object.entries(dists.centres)) {
      if (blockedCentres?.has(centre)) continue;
      const cEt = cDists.reduce((sum, d) => sum + richSourceNetEt(d, false), 0);
      if (cEt > bestCentreEt || (cEt === bestCentreEt && cEt > 0 && centre < (bestCentre ?? ""))) {
        bestCentre = centre;
        bestCentreEt = cEt;
      }
    }
    groupOf[room] = bestCentre ?? sectorCentre(room) ?? room;
    list.push({
      room,
      home: hunt.home,
      walk: hunt.walk,
      ownEt,
      centreEt: bestCentreEt,
      totalEt: ownEt + bestCentreEt,
      ...(bestCentre ? { centre: bestCentre } : {})
    });
  }
  list.sort(compareKeeperScore);
  const claimed = new Set<string>();
  const scores: Record<string, KeeperScore> = {};
  for (const score of list) {
    if (score.centre && claimed.has(score.centre)) {
      scores[score.room] = {
        room: score.room,
        home: score.home,
        walk: score.walk,
        ownEt: score.ownEt,
        centreEt: 0,
        totalEt: score.ownEt
      };
    } else {
      if (score.centre) claimed.add(score.centre);
      scores[score.room] = score;
    }
  }
  return { scores, groupOf };
}

export function scoreKeeperRooms(
  hunts: Record<string, Hunt & { home: string }>,
  sources: ObservedNode[],
  hubs: Place[],
  shut: string[] = barredNow(),
  rooms: Record<string, ObservedRoom> = roomFacts(),
  held: Set<string> = new Set()
): Record<string, KeeperScore> {
  return rankKeeperRooms(hunts, sources, hubs, shut, rooms, held).scores;
}

export function pickKeeperRooms(
  hunts: Record<string, Hunt & { home: string }>,
  sources: ObservedNode[],
  hubs: Place[],
  shut: string[] = barredNow(),
  rooms: Record<string, ObservedRoom> = roomFacts(),
  held: Set<string> = new Set()
): Record<string, Hunt & { home: string }> {
  const byHome = new Map<string, string[]>();
  for (const [room, hunt] of Object.entries(hunts)) {
    const list = byHome.get(hunt.home);
    if (list) list.push(room);
    else byHome.set(hunt.home, [room]);
  }
  let hasMulti = false;
  for (const list of byHome.values()) {
    if (list.length > 1) {
      hasMulti = true;
      break;
    }
  }
  if (!hasMulti) return hunts;
  const { scores, groupOf } = rankKeeperRooms(hunts, sources, hubs, shut, rooms, held);
  const kept: Record<string, Hunt & { home: string }> = {};
  for (const list of byHome.values()) {
    if (list.length <= 1) {
      kept[list[0]] = hunts[list[0]];
      continue;
    }
    const groups = new Map<string, string[]>();
    for (const room of list) {
      const key = groupOf[room] ?? room;
      const group = groups.get(key);
      if (group) group.push(room);
      else groups.set(key, [room]);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => compareKeeperScore(scores[a], scores[b]));
      if (group.length > 1 && scores[group[0]].centreEt > 0) kept[group[0]] = hunts[group[0]];
      else for (const room of group) kept[room] = hunts[room];
    }
  }
  return kept;
}

/** Those a plan hunts in now. Only there may anyone but the hunter go. */
function heldRooms(hunts: Record<string, unknown>, hubs: Place[]): Set<string> {
  const held = new Set<string>();
  for (const { room } of hubs) {
    for (const op of Memory.opsPlans?.[room]?.ops ?? []) {
      if (op.kind === "hunt" && hunts[op.inputs.room]) held.add(op.inputs.room);
    }
  }
  return held;
}

function denOf({ walk, lap, hops }: Hunt, sources: ObservedNode[], scan: RoomScan | undefined): Den {
  const guarded = (lair: Structure): ObservedNode | undefined =>
    sources.find(s => Math.max(Math.abs(s.x - lair.pos.x), Math.abs(s.y - lair.pos.y)) <= LAIR_REACH);
  const lairs = (scan?.allStructures ?? []).filter(
    (s): s is StructureKeeperLair => s.structureType === STRUCTURE_KEEPER_LAIR && Boolean(guarded(s))
  );
  const ends = lairs.map(l => guarded(l)!.id);
  const keepers = scan?.room.find(FIND_HOSTILE_CREEPS).filter(c => c.owner.username === KEEPER) ?? [];
  return { walk, lap, hops: ends.map(a => ends.map(b => hops[a][b])), sources: sources.length, lairs, keepers };
}

/** In each hunted room, a keeper's reach all the way from its lair to what it guards: while it is out, and from shortly before. */
function readPerils(held: Set<string>, rooms: Map<string, RoomScan>): Parameters<typeof setPerils>[0] {
  const perils: Parameters<typeof setPerils>[0] = new Map();
  for (const name of held) {
    const scan = rooms.get(name);
    const terrain = openTerrainOf(name);
    if (!scan || !terrain) continue;
    const prizes = [...scan.sources, ...scan.room.find(FIND_MINERALS)].map(p => p.pos);
    const keepers = scan.room.find(FIND_HOSTILE_CREEPS).filter(c => c.owner.username === KEEPER);
    const from = keepers.map(k => k.pos);
    for (const s of scan.allStructures) {
      if (s.structureType !== STRUCTURE_KEEPER_LAIR) continue;
      const out = keepers.some(k => k.name === `Keeper${s.id}`);
      if (!out && ((s as StructureKeeperLair).ticksToSpawn ?? Infinity) > KEEPER_NOTICE) continue;
      const guarded = (p: RoomPosition): boolean =>
        Math.max(Math.abs(p.x - s.pos.x), Math.abs(p.y - s.pos.y)) <= LAIR_REACH;
      from.push(s.pos, ...prizes.filter(guarded));
    }
    const tiles = new Set<number>();
    for (const { x, y } of from) {
      for (let tx = Math.max(0, x - KEEPER_REACH); tx <= Math.min(49, x + KEEPER_REACH); tx++) {
        for (let ty = Math.max(0, y - KEEPER_REACH); ty <= Math.min(49, y + KEEPER_REACH); ty++) {
          if (terrain(tx, ty) !== TERRAIN_MASK_WALL) tiles.add(tx * 50 + ty);
        }
      }
    }
    perils.set(name, { from, tiles });
  }
  return perils;
}

function raidOn(room: string): Raid | undefined {
  const raid = roomFacts()[room]?.raid;
  return raid && raid.until > Game.time ? raid : undefined;
}

const playerRaidNear = (room: string): boolean => exitsOf(room).some(n => raidOn(n)?.npc === false);

/** A free room worth sending a claimer to. */
const canClaim = (o: ObservedNode): boolean =>
  !o.taken && !o.owned && !o.sealed && !raidOn(o.room) && !playerRaidNear(o.room);

const isInvaderReserved = (ctrl: StructureController | undefined | null): boolean =>
  Boolean(ctrl && !ctrl.owner && ctrl.reservation?.username === INVADER && ctrl.reservation.ticksToEnd > 0);

const canClearCore = (
  o: ObservedNode,
  liveCtrl: StructureController | undefined | null,
  me: string | undefined
): boolean => {
  if (o.owned || o.sealed || raidOn(o.room) || playerRaidNear(o.room)) return false;
  if (liveCtrl) {
    if (liveCtrl.owner && !liveCtrl.my) return false;
    if (liveCtrl.reservation && liveCtrl.reservation.username !== me && liveCtrl.reservation.username !== INVADER) {
      return false;
    }
  } else if (o.taken && o.takenUntil === undefined) {
    return false;
  }
  return true;
};

function dangerIn(room: string): number {
  const { foeAt } = roomFacts()[room] ?? {};
  return foeAt === undefined ? 0 : dangerAfter(Game.time - foeAt);
}

/** Our rooms not worth holding: no spawn, no storage, and another player's fighters inside. */
export function lostRooms(): StructureController[] {
  const bare = Object.values(Game.rooms).filter(
    r => r.controller?.my && !r.storage && r.find(FIND_MY_SPAWNS).length === 0
  );
  if (bare.length === 0) return [];
  worldNow();
  return bare.filter(r => raidOn(r.name)?.npc === false).map(r => r.controller as StructureController);
}

const isPlayer = (c: Creep): boolean => c.owner.username !== KEEPER && c.owner.username !== INVADER;
const canHurt = (c: Creep): boolean => [ATTACK, RANGED_ATTACK].some(p => c.getActiveBodyparts(p) > 0);

/** Other players are neutral until one has hurt us (owner 2026-12-28), so their creeps are hostile only from then on. */
function hostilesIn(room: Room): Creep[] {
  return room
    .find(FIND_HOSTILE_CREEPS)
    .filter(c => (isPlayer(c) ? Memory.opsFoes?.[c.owner.username] !== undefined : c.owner.username !== KEEPER));
}

/** A room with another player's creeps in it, as last seen. In a room of their own they only defend themselves. */
interface Visit {
  /** Player by creep id. */
  players: Record<string, string>;
  /** The players who alone could have killed a creep of ours there. */
  suspects: string[];
  /** Our creeps there that had more than a tick to live. */
  crew: string[];
}
let visits: Record<string, Visit> = {};

function visitTo(room: Room): Visit | undefined {
  if (room.controller?.owner && !room.controller.my) return undefined;
  const others = room.find(FIND_HOSTILE_CREEPS);
  const players = others.filter(isPlayer);
  if (players.length === 0) return undefined;
  const npcToo = others.some(c => !isPlayer(c) && canHurt(c));
  const byId: Record<string, string> = {};
  for (const c of players) byId[c.id] = c.owner.username;
  return {
    players: byId,
    suspects: npcToo ? [] : players.filter(canHurt).map(c => c.owner.username),
    crew: room
      .find(FIND_MY_CREEPS)
      .filter(c => (c.ticksToLive ?? CREEP_LIFE_TIME) > 1)
      .map(c => c.name)
  };
}

function hurtUs(room: Room, event: EventItem): boolean {
  if (event.event === EVENT_ATTACK_CONTROLLER) {
    const { controller } = room;
    return Boolean(controller?.my) || (controller?.reservation?.username ?? "") === myName();
  }
  if (event.event !== EVENT_ATTACK || event.data.attackType === EVENT_ATTACK_TYPE_HIT_BACK) return false;
  const { targetId } = event.data;
  const target = Game.getObjectById(targetId as Id<Creep | AnyOwnedStructure>);
  if (target) return Boolean(target.my);
  return room.find(FIND_TOMBSTONES).some(t => t.creep.id === targetId && t.creep.owner.username === myName());
}

/** Who hurt us last tick: from the room's event log, or, where our last creep died, from who stood there with it. */
function noteFoes(): void {
  const before = visits;
  visits = {};
  for (const room of Object.values(Game.rooms)) {
    const visit = visitTo(room);
    if (visit) visits[room.name] = visit;
  }
  const guilty: string[] = [];
  for (const name of new Set([...Object.keys(before), ...Object.keys(visits)])) {
    const room = Game.rooms[name];
    if (!room) {
      if (before[name].crew.some(c => !Game.creeps[c])) guilty.push(...before[name].suspects);
      continue;
    }
    const players = { ...before[name]?.players, ...visits[name]?.players };
    for (const event of room.getEventLog()) {
      const player = players[event.objectId];
      if (player && hurtUs(room, event)) guilty.push(player);
    }
  }
  for (const player of guilty) (Memory.opsFoes ?? (Memory.opsFoes = {}))[player] = Game.time;
}

const boostOf = (p: BodyPartDefinition): Record<string, number> =>
  p.boost && typeof BOOSTS !== "undefined"
    ? (BOOSTS as Record<string, Record<string, Record<string, number>>>)[p.type]?.[p.boost] ?? {}
    : {};

const effectiveHits = (c: Creep): number =>
  c.body?.length
    ? c.body.reduce((n, p) => n + (p.hits > 0 ? p.hits / (p.type === TOUGH ? boostOf(p).damage ?? 1 : 1) : 0), 0)
    : c.hits;

const boostedPower = (c: Creep, part: BodyPartConstant, base: number, key: string): number =>
  c.body?.length
    ? c.body.reduce((n, p) => n + (p.type === part && p.hits > 0 ? base * (boostOf(p)[key] ?? 1) : 0), 0)
    : c.getActiveBodyparts(part) * base;

export function readRaid(hostiles: Creep[]): Raid | undefined {
  const armed = hostiles.filter(c => [ATTACK, RANGED_ATTACK, HEAL].some(p => c.getActiveBodyparts(p) > 0));
  if (armed.length === 0) return undefined;
  const sum = (of: (c: Creep) => number): number => armed.reduce((n, c) => n + of(c), 0);
  return {
    until: Game.time + Math.max(...armed.map(c => c.ticksToLive ?? CREEP_LIFE_TIME)),
    hits: sum(effectiveHits),
    shots: sum(c => boostedPower(c, RANGED_ATTACK, RANGED_ATTACK_POWER, "rangedAttack")),
    heal: sum(c => boostedPower(c, HEAL, HEAL_POWER, "heal")),
    npc: armed.every(c => c.owner.username === INVADER)
  };
}

function readPortals(structures: Structure[]): { portals: Portal[]; gates: Gate[] } {
  const portals: Portal[] = [];
  const gates: Gate[] = [];
  for (const s of structures) {
    if (s.structureType !== STRUCTURE_PORTAL) continue;
    const { pos, destination, ticksToDecay } = s as StructurePortal;
    if ("shard" in destination) {
      gates.push({ x: pos.x, y: pos.y, to: { shard: destination.shard, room: destination.room } });
      continue;
    }
    const to = { x: destination.x, y: destination.y, room: destination.roomName };
    portals.push({ x: pos.x, y: pos.y, to, ...(ticksToDecay ? { closes: Game.time + ticksToDecay } : {}) });
  }
  return { portals, gates };
}

function lookAt({ room, allStructures, hostiles, minerals }: RoomScan): void {
  const rooms = roomFacts();
  const stronghold = allStructures.find(
    s => s.structureType === STRUCTURE_INVADER_CORE && ((s as StructureInvaderCore).level ?? 0) > 0
  ) as StructureInvaderCore | undefined;
  const collapse = stronghold?.effects?.find(e => e.effect === EFFECT_COLLAPSE_TIMER)?.ticksRemaining;
  const heldUntil =
    stronghold !== undefined
      ? Game.time +
        (typeof collapse === "number" && Number.isFinite(collapse) && collapse > 0 ? collapse : CLOSED_FOR_GOOD)
      : undefined;
  const core = allStructures.find(
    s => s.structureType === STRUCTURE_INVADER_CORE && ((s as StructureInvaderCore).level ?? 0) === 0
  );
  const lairs = allStructures.filter(s => s.structureType === STRUCTURE_KEEPER_LAIR);
  const guarded = lairs.length > 0 ? [...lairs, ...room.find(FIND_SOURCES), ...minerals] : [];
  const [min] = minerals;
  const mineral = min ? { x: min.pos.x, y: min.pos.y, type: min.mineralType, density: min.density } : undefined;
  const { portals, gates } = readPortals(allStructures);
  const theirs = Boolean(room.controller?.owner && !room.controller.my);
  const raid = readRaid(hostiles);
  const foeAt = raid && !raid.npc ? Game.time : rooms[room.name]?.foeAt;
  rooms[room.name] = {
    seen: Game.time,
    closedUntil: heldUntil !== undefined ? heldUntil : theirs ? Game.time + CLOSED_BY_PLAYER : undefined,
    ...(guarded.length > 0 ? { guards: guarded.map(g => ({ x: g.pos.x, y: g.pos.y })) } : {}),
    ...(mineral ? { mineral } : {}),
    ...(portals.length > 0 ? { portals } : {}),
    ...(gates.length > 0 ? { gates } : {}),
    raid,
    ...(foeAt === undefined ? {} : { foeAt }),
    ...(core ? { core: { x: core.pos.x, y: core.pos.y, hits: core.hits } } : {})
  };
}

/** Closed rooms count as unwalkable and guarded ground as a long way, so the walks measured before are measured again:
 * the trails at every change, trade's walks only when a room or portal opens or shuts for good. Only trails cross keeper rooms, but for those held. */
function shutRooms(hunts: Record<string, unknown>, held: Set<string>): void {
  const rooms = roomFacts();
  const guards: Record<string, { x: number; y: number }[]> = {};
  for (const [name, { guards: spots }] of Object.entries(rooms)) if (spots && !held.has(name)) guards[name] = spots;
  const closed = closedNow();
  denRooms = new Set(Object.keys(hunts));
  heldDens = held;
  const doors: Door[] = [];
  for (const [room, { portals = [] }] of Object.entries(rooms)) {
    for (const { x, y, to, closes } of portals) {
      if ((closes ?? Infinity) > Game.time) doors.push({ room, x, y, to, closes });
    }
  }
  if (limitRooms(closed, guards, doors)) {
    trailFloods.clear();
    farConnCache.clear();
  }
  const shut = new Set([...closed, ...Object.keys(rooms).filter(r => rooms[r].guards)]);
  const stamp = Object.keys(rooms)
    .filter(r => rooms[r].seen && shut.has(r) !== inKeeperRing(r))
    .sort()
    .concat(doorKey())
    .join();
  if (stamp === tradeStamp) return;
  tradeStamp = stamp;
  floods.clear();
}

const reaches: Kept<Record<string, number>> = new Map();

/** The walk to each room a scout from `home` can get to: as far as trails lead, which is as far as a claimer goes. */
function scoutReach(home: Place): Record<string, number> {
  const start = { [home.room]: 0 };
  const measure = (): Record<string, number> => {
    const status = (room: string): string => Game.map.getRoomStatus(room).status;
    const reach: Record<string, number> = { ...start };
    const tried = new Set([home.room]);
    const from = [home.room];
    for (const room of from) {
      for (const exit of exitsOf(room)) {
        if (tried.has(exit) || isClosed(exit) || status(exit) !== status(home.room)) continue;
        tried.add(exit);
        const walk = trailFrom(home, { room: exit, x: 25, y: 25 }, 23);
        if (walk >= CREEP_LIFE_TIME) continue;
        reach[exit] = walk;
        from.push(exit);
      }
    }
    return reach;
  };
  return lastMeasured(reaches, `${home.room}:${home.x},${home.y}`, limitKey(), home, measure, start);
}

/** The owned room that looks at each room in reach: the nearest, so that no two send a scout. */
function lookoutsOf(hubs: Place[]): Record<string, string> {
  const nearest: Record<string, { room: string; walk: number }> = {};
  for (const hub of hubs) {
    const reach = scoutReach(hub);
    for (const room of Object.keys(reach)) {
      const best = nearest[room];
      const walk = reach[room];
      if (!best || walk < best.walk || (walk === best.walk && hub.room < best.room))
        nearest[room] = { room: hub.room, walk };
    }
  }
  const lookouts: Record<string, string> = {};
  for (const room of Object.keys(nearest)) lookouts[room] = nearest[room].room;
  return lookouts;
}

/** With `lookouts`, only the rooms that fall to `home`. */
function roomsToSee(
  home: Place,
  lookouts?: Record<string, string>,
  worldCache?: Record<string, ObservedNode>
): string[] {
  const rooms = roomFacts();
  for (const c of Object.values(Game.creeps)) {
    const { look } = c.memory;
    if (look && rooms[look]?.scout !== c.name) rooms[look] = { ...rooms[look], scout: c.name, tried: Game.time };
  }
  const reach = Object.keys(scoutReach(home)).filter(room => !lookouts || lookouts[room] === home.room);
  // Who came through a gate stays on this side of it.
  const gates: string[] = [];
  if (lookouts) {
    for (const room of reach) for (const g of rooms[room]?.gates ?? []) if (worthLooking(g)) gates.push(addressOf(g));
  }
  return [...reach, ...gates].filter(name => {
    if (name === home.room || Game.rooms[name] || isClosed(name)) return false;
    const { seen, scout, tried, closedUntil } = rooms[name] ?? {};
    const ctrl = worldCache
      ? Object.values(worldCache).find(o => o.kind === "controller" && o.room === name)
      : undefined;
    const expired = Boolean(
      ctrl?.taken &&
        !ctrl.owned &&
        (closedUntil ?? 0) <= Game.time &&
        ctrl.takenUntil !== undefined &&
        Game.time >= ctrl.takenUntil
    );
    const reopened = closedUntil !== undefined && seen !== undefined && seen < closedUntil && Game.time >= closedUntil;
    if (!expired && !reopened && seen !== undefined && Game.time - seen < LOOK_AGAIN) return false;
    if (tried === undefined || Game.time - tried >= TRY_AGAIN) return true;
    return Game.time - tried < SCOUT_PATIENCE && Game.creeps[scout ?? ""]?.memory.look === name;
  });
}

/** What every owned room must agree on, read once a tick. */
interface Realm {
  /** One spawn of each owned room that has one. */
  hubs: Place[];
  miningRoomOf: Record<string, string>;
  /** Which owned room scouts it. */
  lookoutOf: Record<string, string>;
  /** By the owned room that settles it. */
  colonies: Record<string, Colony>;
  sheds: Record<string, { room: string; controllerNodeId: string }>;
  claimMine: Record<string, { room: string; controllerNodeId: string }[]>;
  coreClear: Record<string, string[]>;
  voyages: Record<string, Voyage>;
  hunts: Record<string, Hunt & { home: string }>;
}

/** Books each creep on its way through a gate, and gives how long those of a job that are through can still be counted on. */
function readSent(): (job: string) => number[] {
  const sent = Memory.opsSent ?? (Memory.opsSent = {});
  for (const c of Object.values(Game.creeps)) {
    const { job } = c.memory;
    if (!job?.startsWith("cross:")) continue;
    // A claimer that comes to nothing is not followed at once.
    const stands = job.startsWith(crossId("claim", "")) ? TRY_AGAIN : c.ticksToLive ?? CREEP_LIFE_TIME;
    sent[c.name] = { job, until: Game.time + stands };
  }
  for (const name of Object.keys(sent)) if (sent[name].until <= Game.time) delete sent[name];
  return job =>
    Object.keys(sent)
      .filter(name => sent[name].job === job && !Game.creeps[name])
      .map(name => sent[name].until - Game.time);
}

/** For each other shard where we have no spawn yet: the room nearest to a gate there sends a claimer, then builders. */
function readVoyages(hubs: Place[], homes: Homestead[], free: number): Record<string, Voyage> {
  const voyages: Record<string, Voyage> = {};
  const shards = liveShards();
  if (shards.length === 0) return voyages;
  const goneOf = readSent();
  const able = hubs.filter(h => homes.some(o => o.room === h.room && o.budget >= CLAIMER_COST));
  const rooms = roomFacts();
  for (const shard of shards) {
    const news = newsFrom(shard);
    const settled = news.some(n => n.base);
    let best: { home: string; voyage: Voyage } | null = null;
    for (const room of Object.keys(rooms)) {
      for (const gate of rooms[room].gates ?? []) {
        const there = gate.to.shard === shard ? news.find(n => n.room === gate.to.room) : undefined;
        if (!there || there.base?.standing) continue;
        const goal = settled ? there.base : there.unseen === 0 && free > 0 ? there.lands[0] : undefined;
        if (!goal) continue;
        const trade: Trade = settled ? "build" : "claim";
        const to = addressOf(gate);
        for (const hub of able) {
          const walk = spawnTrail(hub, { id: `gate:${to}`, kind: "gate", room, x: gate.x, y: gate.y }) + goal.walk;
          if (walk >= CREEP_CLAIM_LIFE_TIME || (best && best.voyage.walk <= walk)) continue;
          best = { home: hub.room, voyage: { to, trade, walk, spots: there.base?.spots ?? [], gone: [] } };
        }
      }
    }
    if (best) voyages[best.home] = { ...best.voyage, gone: goneOf(crossId(best.voyage.trade, best.voyage.to)) };
  }
  return voyages;
}

function readRealm(
  worldCache: Record<string, ObservedNode>,
  rooms: Map<string, RoomScan>,
  hubs: Place[],
  hunts: Realm["hunts"]
): Realm {
  const owned = [...rooms.values()].filter(r => r.controller?.my).length;
  const known = Object.values(worldCache);
  const sources = known.filter(o => o.kind === "source");
  const lands: Land[] = known
    .filter(o => o.kind === "controller" && !o.taken && !hubs.some(h => h.room === o.room))
    .filter(o => o.owned || canClaim(o))
    .map(o => ({
      room: o.room,
      controllerNodeId: o.id,
      sources: sources.filter(s => s.controllerNodeId === o.id).length,
      owned: Boolean(o.owned),
      danger: dangerIn(o.room),
      rank: Memory.roomRanks?.[o.room]?.mean
    }));
  const underway: Record<string, string> = {};
  const blocked = new Set<string>(hubs.map(h => h.room));
  for (const c of Object.values(Game.creeps)) {
    if (c.memory.job?.startsWith("claim:") && c.memory.opRoom) underway[c.memory.job.slice(6)] = c.memory.opRoom;
    const bm = /^build:([^:]+):/.exec(c.memory.job ?? "");
    if (bm) blocked.add(bm[1]);
  }
  for (const [name, scan] of rooms.entries()) {
    if (getRoomSites(scan).some(s => s.structureType === STRUCTURE_SPAWN)) blocked.add(name);
  }
  const slots = Memory.claimRooms === false ? 0 : Game.gcl.level - owned - roomsElsewhere();
  const homes = hubs.map(h => ({ room: h.room, budget: Game.rooms[h.room].energyCapacityAvailable }));
  const walk = (home: string, land: Land): number | null => {
    const from = hubs.find(h => h.room === home);
    const steps = from ? spawnTrail(from, worldCache[land.controllerNodeId]) : Infinity;
    if (steps >= CREEP_CLAIM_LIFE_TIME) return null;
    if (
      !land.owned &&
      hasDoors() &&
      !(roomsApart(home, land.room) <= FAR_ROOMS_APART
        ? tripBetween(trailOf, home, land.room, Game.time + steps + CREEP_LIFE_TIME)
        : farRoomsConnect(home, land.room, Game.time + steps + CREEP_LIFE_TIME))
    ) {
      return null;
    }
    return steps;
  };
  const shedPick = Memory.claimRooms === false ? null : shedColony(homes, lands, slots, walk, blocked);
  const sheds: Record<string, { room: string; controllerNodeId: string }> = {};
  if (shedPick) sheds[shedPick.home] = { room: shedPick.room, controllerNodeId: shedPick.controllerNodeId };
  const facts = roomFacts();
  const me = myName();
  const miningRoomOf = miningOwners(sources, hubs, s =>
    Boolean(isClosed(s.room) || isGuarded(s.room) || (s.controllerNodeId && worldCache[s.controllerNodeId]?.taken))
  );
  const coreRooms = new Set<string>();
  const coreBlockedLands: Land[] = [];
  const landRooms = new Set(lands.map(l => l.room));
  if (slots > 0 && Memory.claimRooms !== false) {
    for (const o of known) {
      if (o.kind !== "controller" || hubs.some(h => h.room === o.room)) continue;
      const info = facts[o.room];
      if ((info?.closedUntil ?? 0) > Game.time) continue;
      const liveCtrl = rooms.get(o.room)?.controller;
      const hasCore = Boolean(info?.core);
      const invaderHeld = isInvaderReserved(liveCtrl);
      if (!hasCore && !invaderHeld) continue;
      if (!canClearCore(o, liveCtrl, me)) continue;
      const srcCount = sources.filter(s => s.controllerNodeId === o.id).length;
      if (srcCount <= 0) continue;
      if (hasCore) coreRooms.add(o.room);
      if (!landRooms.has(o.room)) {
        coreBlockedLands.push({
          room: o.room,
          controllerNodeId: o.id,
          sources: srcCount,
          owned: false,
          danger: dangerIn(o.room),
          rank: Memory.roomRanks?.[o.room]?.mean
        });
      }
    }
  }
  const corePool = coreBlockedLands.length > 0 ? [...lands, ...coreBlockedLands] : lands;
  const coreSponsored =
    coreBlockedLands.length > 0
      ? sponsorColonies(
          homes,
          shedPick ? corePool.filter(l => l.room !== shedPick.room) : corePool,
          slots,
          walk,
          underway
        )
      : null;
  const coreClaimMine =
    coreBlockedLands.length > 0
      ? claimMineTargets(homes, corePool, slots, walk, coreSponsored ?? {}, {
          blocked,
          miningRooms: new Set(sources.filter(s => miningRoomOf[s.id]).map(s => s.room)),
          claimEnabled: Memory.claimRooms !== false
        })
      : null;
  const coreReserved =
    coreSponsored && coreClaimMine
      ? Object.values(coreSponsored).filter(l => !l.owned && !landRooms.has(l.room)).length +
        Object.values(coreClaimMine).reduce((sum, list) => sum + list.filter(l => !landRooms.has(l.room)).length, 0)
      : 0;
  const openSlots = Math.max(0, slots - coreReserved);
  const sponsored = sponsorColonies(
    homes,
    shedPick ? lands.filter(l => l.room !== shedPick.room) : lands,
    openSlots,
    walk,
    underway
  );
  const colonies: Record<string, Colony> = {};
  for (const home of Object.keys(sponsored)) {
    const { room, controllerNodeId, owned: ours } = sponsored[home];
    const scan = rooms.get(room);
    const site = scan && getRoomSites(scan).find(s => s.structureType === STRUCTURE_SPAWN);
    colonies[home] = { room, controllerNodeId, owned: ours, site };
  }
  const claiming = Object.values(colonies).filter(c => !c.owned).length;
  const voyages = readVoyages(hubs, homes, Math.max(0, openSlots - claiming));
  for (const home of Object.keys(colonies)) {
    const { room, owned: ours } = colonies[home];
    for (const s of sources) if (ours && s.room === room) miningRoomOf[s.id] = home;
  }
  for (const s of sources) if (hunts[s.room]) miningRoomOf[s.id] = hunts[s.room].home;
  const miningRooms = new Set<string>();
  for (const s of sources) if (miningRoomOf[s.id]) miningRooms.add(s.room);
  const claimMineRaw = claimMineTargets(homes, lands, openSlots, walk, sponsored, {
    blocked,
    miningRooms,
    claimEnabled: Memory.claimRooms !== false
  });
  const claimMine: Realm["claimMine"] = {};
  for (const home of Object.keys(claimMineRaw)) {
    claimMine[home] = claimMineRaw[home].map(({ room, controllerNodeId }) => ({ room, controllerNodeId }));
  }
  const coreClear: Realm["coreClear"] = {};
  if (coreRooms.size > 0) {
    const pickSponsored = coreSponsored ?? sponsored;
    const pickClaimMine = coreClaimMine ?? claimMineRaw;
    for (const { room: home } of homes) {
      const list: string[] = [];
      const sp = pickSponsored[home];
      if (sp && coreRooms.has(sp.room)) list.push(sp.room);
      for (const land of pickClaimMine[home] ?? []) {
        if (coreRooms.has(land.room) && !list.includes(land.room)) list.push(land.room);
      }
      if (list.length > 0) coreClear[home] = list;
    }
  }
  return { hubs, miningRoomOf, lookoutOf: lookoutsOf(hubs), colonies, sheds, claimMine, coreClear, voyages, hunts };
}

/** The owned room a creep works for: the one that has its job now, whoever hired it. Whoever built a
 * room's spawn stays there, so a new room starts with the crew that settled it. */
function homeOf(c: Creep, { hubs, miningRoomOf, hunts }: Realm, worldCache: Record<string, ObservedNode>): string {
  const pick = (candidate: string): string =>
    c.room.name !== candidate && !trailConnects(c.room.name, candidate) ? c.room.name : candidate;
  const job = c.memory.job ?? "";
  const { opRoom } = c.memory;
  const source = /(?:^(?:mine|breach|work|haul|roadHaul):|<)(src:[^-]+)/.exec(job)?.[1];
  const miner = source && miningRoomOf[source];
  if (miner) return pick(miner);
  const site = /^build:([^:]+):/.exec(job)?.[1];
  if (site && hubs.some(h => h.room === site)) return pick(site);
  const hunter = job.startsWith("hunt:") && hunts[job.slice(5)]?.home;
  if (hunter) return pick(hunter);
  if (job.startsWith("reserve:")) {
    const miners = Object.values(worldCache)
      .filter(o => o.controllerNodeId === job.slice(8) && miningRoomOf[o.id])
      .map(o => miningRoomOf[o.id]);
    if (miners.length > 0 && !miners.includes(opRoom ?? "")) return pick(miners[0]);
  }
  if (opRoom && hubs.some(h => h.room === opRoom)) return pick(opRoom);
  // Who comes through a gate knows nothing.
  const lost = !opRoom && !job && !hubs.some(h => h.room === c.room.name);
  return lost && hubs.length > 0 ? pick(hubs[0].room) : c.room.name;
}

/** The owned room that builds in `room`: the one mining the source nearest to the site. */
function builderOf(site: ConstructionSite, sources: ObservedNode[], { miningRoomOf }: Realm): string | undefined {
  const reach = (s: ObservedNode): number => Math.max(Math.abs(s.x - site.pos.x), Math.abs(s.y - site.pos.y));
  const nearest = sources
    .filter(s => s.room === site.pos.roomName)
    .reduce<ObservedNode | null>((best, s) => (!best || reach(s) < reach(best) ? s : best), null);
  return nearest ? miningRoomOf[nearest.id] : undefined;
}

/** The sources a room's plan may mine: those whose owner is this room. Shared by planner and sites. */
export function mineableSources(graph: NodeGraph): WorldNode[] {
  return mineableIn(graph.sourceNodes, graph.miningRoomOf, graph.roomName);
}

function mineableIn(sources: WorldNode[], miningRoomOf: Record<string, string>, room: string): WorldNode[] {
  return sources.filter(s => miningRoomOf[s.id] === room);
}

function marketFor(home: string): Market {
  const usual = new Map<string, number | null>();
  const books = new Map<string, Bid[]>();
  const book = (type: ORDER_BUY | ORDER_SELL, resource: string): Bid[] => {
    const key = `${type}:${resource}`;
    const known = books.get(key);
    if (known) return known;
    const mine = Game.market.orders;
    const open = Game.market
      .getAllOrders({ type, resourceType: resource as MarketResourceConstant })
      .filter(o => o.roomName && o.amount > 0 && !mine[o.id])
      .map(o => ({
        id: o.id,
        price: o.price,
        amount: o.amount,
        range: Game.map.getRoomLinearDistance(home, o.roomName!, true)
      }));
    books.set(key, open);
    return open;
  };
  return {
    get credits() {
      return Game.market.credits;
    },
    usual: resource => {
      if (!usual.has(resource)) {
        const days = Object.values(Game.market.getHistory(resource as MarketResourceConstant) ?? {});
        usual.set(resource, median(days.map(d => d.avgPrice)));
      }
      return usual.get(resource) ?? null;
    },
    bids: resource => book(ORDER_BUY, resource),
    asks: resource => book(ORDER_SELL, resource)
  };
}

const findLink = (list: StructureLink[], x: number, y: number, maxRange: number): StructureLink | undefined => {
  let best: StructureLink | undefined;
  let bestD = Infinity;
  for (const l of list) {
    const d = Math.max(Math.abs(l.pos.x - x), Math.abs(l.pos.y - y));
    if (d <= maxRange && d < bestD) {
      best = l;
      bestD = d;
    }
  }
  return best;
};

/** Every controller and source known, once, as anyone sees it. */
function sharedOf(cache: TickWorldCache): Shared {
  if (cache.shared) return cache.shared;
  const controllers: WorldNode[] = [];
  const byId: Record<string, WorldNode> = {};
  for (const obs of Object.values(cache.worldCache)) {
    if (obs.kind !== "controller") continue;
    const scan = cache.rooms.get(obs.room);
    const isLive = Boolean(scan);
    const liveCtrl = scan?.controller ?? undefined;
    const pilesHere = scan ? near(scan.dropped, obs.x, obs.y, 3) : [];
    const storesHere = scan ? near(scan.stores, obs.x, obs.y, 3) : [];
    const node: WorldNode = {
      id: obs.id,
      kind: "controller",
      room: obs.room,
      x: obs.x,
      y: obs.y,
      spots: obs.spots,
      edges: {},
      bufferedEnergy: buffered(pilesHere, storesHere),
      live: isLive,
      owned: Boolean(liveCtrl ? liveCtrl.my : obs.owned),
      reservedUntil: obs.reservedUntil,
      controller: liveCtrl,
      piles: pilesHere,
      stores: storesHere,
      link: scan ? findLink(scan.links, obs.x, obs.y, 3) : undefined
    };
    byId[obs.id] = node;
    controllers.push(node);
  }

  const sources: WorldNode[] = [];
  for (const obs of Object.values(cache.worldCache)) {
    if (obs.kind !== "source" || (isGuarded(obs.room) && !isOffered(obs.room))) continue;
    const scan = cache.rooms.get(obs.room);
    const isLive = Boolean(scan);
    const liveSrc = scan ? scan.sourcesById[obs.id] : undefined;
    const guarded = obs.energyCapacity === KEEPER_SOURCE_ENERGY;
    const pilesHere = scan ? near(scan.dropped, obs.x, obs.y, guarded ? LOOT_REACH : 2) : [];
    const storesHere = scan ? near(scan.stores, obs.x, obs.y, 2) : [];
    const ctrl = obs.controllerNodeId ? byId[obs.controllerNodeId] : undefined;
    const isReserved = Boolean(ctrl && ctrl.reservedUntil && ctrl.reservedUntil > Game.time);
    const sourceCapEt = guarded
      ? KEEPER_SOURCE_RATE
      : ctrl?.owned || isReserved
      ? 10
      : obs.energyCapacity === 1500
      ? 5
      : ctrl && !ctrl.owned
      ? 5
      : 10;
    const node: WorldNode = {
      id: obs.id,
      kind: "source",
      room: obs.room,
      x: obs.x,
      y: obs.y,
      spots: obs.spots,
      edges: {},
      bufferedEnergy: buffered(pilesHere, storesHere),
      live: isLive,
      controllerNodeId: obs.controllerNodeId,
      sourceCapEt,
      ...(obs.sealed ? { sealed: true, wall: obs.wall } : {}),
      source: liveSrc,
      piles: pilesHere,
      stores: storesHere,
      link: scan ? findLink(scan.links, obs.x, obs.y, 2) : undefined
    };
    sources.push(node);
  }

  cache.shared = { controllers, sources };
  return cache.shared;
}

/** One owned room's own places: spawn, mineral, relay links, terminal and labs. */
function placesOf(cache: TickWorldCache, room: Room): Places {
  const known = cache.places.get(room.name);
  if (known) return known;
  const homeScan = cache.rooms.get(room.name) ?? scanRoom(room, safeGetTerrain(room.name));
  const rawSpawns = homeScan.activeSpawns ?? (homeScan.activeSpawns = room.find(FIND_MY_SPAWNS).filter(isActive));
  const spawns = rawSpawns
    .slice()
    .sort((a, b) => Number(builtSpawn(room.name, a.name)) - Number(builtSpawn(room.name, b.name)));
  const sources = homeScan.sources;
  const controller = homeScan.controller;
  const myStructures = homeScan.myStructures;
  const allStructures = homeScan.allStructures;
  const dropped = homeScan.dropped;
  const containers = homeScan.containers;
  const links = homeScan.links;
  const stores = homeScan.stores;
  const towers = myStructures.filter(s => s.structureType === STRUCTURE_TOWER && isActive(s)) as StructureTower[];
  const lowTower = (t: StructureTower): boolean =>
    t.store[RESOURCE_ENERGY] < (raidOn(room.name) ? TOWER_CAPACITY : TOWER_CAPACITY / 2);
  const refills: Refill[] = [
    ...(myStructures.filter(
      s =>
        (s.structureType === STRUCTURE_SPAWN || s.structureType === STRUCTURE_EXTENSION) &&
        isActive(s) &&
        (s as StructureSpawn | StructureExtension).store.getFreeCapacity(RESOURCE_ENERGY) > 0
    ) as (StructureSpawn | StructureExtension)[]),
    ...towers.filter(lowTower)
  ];

  const primarySpawn = spawns[0] ?? null;
  const spawnNodeId = primarySpawn ? `spawn:${room.name}` : null;
  const ctrlNodeId = controller ? `ctrl:${controller.id}` : null;
  const homeMineral = homeScan.minerals[0] ?? null;
  const mineralNodeId = homeMineral ? `min:${homeMineral.id}` : null;

  const anchors: { id: string; x: number; y: number; range: number }[] = [];
  if (primarySpawn && spawnNodeId) {
    anchors.push({ id: spawnNodeId, x: primarySpawn.pos.x, y: primarySpawn.pos.y, range: 1 });
  }
  if (controller && ctrlNodeId) {
    anchors.push({ id: ctrlNodeId, x: controller.pos.x, y: controller.pos.y, range: 3 });
  }
  for (const s of sources) {
    anchors.push({ id: `src:${s.id}`, x: s.pos.x, y: s.pos.y, range: 1 });
  }
  if (homeMineral && mineralNodeId) {
    anchors.push({ id: mineralNodeId, x: homeMineral.pos.x, y: homeMineral.pos.y, range: 1 });
  }
  for (const s of spawns.slice(1)) {
    anchors.push({ id: `spawnat:${s.name}`, x: s.pos.x, y: s.pos.y, range: 1 });
  }

  const topo = getTopology(room, anchors);
  const controllerNode = sharedOf(cache).controllers.find(c => c.id === ctrlNodeId) ?? null;

  let spawnNode: WorldNode | null = null;
  if (primarySpawn && spawnNodeId) {
    const ctrlPos = controller?.pos ?? null;
    const pilesHere = nearer(near(dropped, primarySpawn.pos.x, primarySpawn.pos.y, 4), primarySpawn.pos, ctrlPos, true);
    const storesHere = nearer(near(stores, primarySpawn.pos.x, primarySpawn.pos.y, 4), primarySpawn.pos, ctrlPos, true);
    const stock =
      pilesHere.reduce((s, p) => s + p.amount, 0) + storesHere.reduce((s, st) => s + st.store[RESOURCE_ENERGY], 0);
    spawnNode = {
      id: spawnNodeId,
      kind: "spawn",
      room: room.name,
      x: primarySpawn.pos.x,
      y: primarySpawn.pos.y,
      spots: topo.spots[spawnNodeId] ?? 8,
      edges: {},
      bufferedEnergy: stock,
      live: true,
      spawns,
      terminal: homeScan.terminal,
      refills,
      piles: pilesHere,
      stores: storesHere,
      link: findLink(
        links.filter(l => l.id !== controllerNode?.link?.id),
        primarySpawn.pos.x,
        primarySpawn.pos.y,
        3
      )
    };
    spawnNode.post = findTellerPost(room.name, primarySpawn, spawnNode.link, storesHere, allStructures);
  }

  let mineralNode: WorldNode | null = null;
  if (homeMineral && mineralNodeId) {
    const mt = homeMineral.mineralType;
    const minPiles = near(homeScan.droppedMinerals, homeMineral.pos.x, homeMineral.pos.y, 1).filter(
      p => p.resourceType === mt
    );
    const minStores = near(containers, homeMineral.pos.x, homeMineral.pos.y, 1);
    const bufferedMineral =
      minPiles.reduce((s, p) => s + p.amount, 0) + minStores.reduce((s, st) => s + (st.store[mt] ?? 0), 0);
    let mineralStock = 0;
    for (const st of homeScan.storages) mineralStock += st.store[mt] ?? 0;
    if (homeScan.terminal) mineralStock += homeScan.terminal.store[mt] ?? 0;
    for (const lab of homeScan.labs) mineralStock += lab.store[mt] ?? 0;
    const extractor = homeScan.extractors.find(e => e.pos.x === homeMineral.pos.x && e.pos.y === homeMineral.pos.y);
    mineralNode = {
      id: mineralNodeId,
      kind: "mineral",
      room: room.name,
      x: homeMineral.pos.x,
      y: homeMineral.pos.y,
      spots: topo.spots[mineralNodeId] ?? 0,
      edges: {},
      bufferedEnergy: 0,
      bufferedMineral,
      live: true,
      mineralType: mt,
      mineralAmount: homeMineral.mineralAmount,
      mineralStock,
      mineral: homeMineral,
      extractor,
      mineralPiles: minPiles,
      stores: minStores
    };
  }

  // Any free-standing link is a mid-path relay node: haulers from converging remote corridors drop straight in.
  const attachedLinkIds = new Set<string>();
  if (spawnNode?.link) attachedLinkIds.add(spawnNode.link.id);
  if (controllerNode?.link) attachedLinkIds.add(controllerNode.link.id);
  for (const s of sharedOf(cache).sources) if (s.link) attachedLinkIds.add(s.link.id);
  const relayNodes: WorldNode[] = [];
  for (const lk of links) {
    if (attachedLinkIds.has(lk.id)) continue;
    const rn: WorldNode = {
      id: `relay:${lk.id}`,
      kind: "relay",
      room: room.name,
      x: lk.pos.x,
      y: lk.pos.y,
      spots: 8,
      edges: {},
      bufferedEnergy: lk.store[RESOURCE_ENERGY],
      live: true,
      link: lk,
      piles: near(dropped, lk.pos.x, lk.pos.y, 2)
    };
    relayNodes.push(rn);
  }

  let terminalNode: WorldNode | null = null;
  const desk = myStructures.find((s): s is StructureTerminal => s.structureType === STRUCTURE_TERMINAL && isActive(s));
  if (desk) {
    terminalNode = {
      id: `terminal:${desk.id}`,
      kind: "terminal",
      room: room.name,
      x: desk.pos.x,
      y: desk.pos.y,
      spots: 8,
      edges: {},
      bufferedEnergy: desk.store[RESOURCE_ENERGY],
      live: true,
      stores: [desk],
      terminal: desk
    };
  }

  let labNode: WorldNode | null = null;
  const labs = myStructures.filter((s): s is StructureLab => s.structureType === STRUCTURE_LAB && isActive(s));
  if (desk && labs.length >= 3 && homeScan.terrain) {
    const { terrain } = homeScan;
    const blocked = getRoomObstacles(homeScan).obstaclePositions;
    const free = (x: number, y: number): boolean => terrain.get(x, y) !== TERRAIN_MASK_WALL && !blocked.has(x * 50 + y);
    const spots = (s: Structure): { x: number; y: number } => ({ x: s.pos.x, y: s.pos.y });
    const posts = findPosts(labs.map(spots), spots(desk), free);
    if (posts) {
      labNode = {
        id: `lab:${desk.id}`,
        kind: "lab",
        room: room.name,
        x: posts[0].x,
        y: posts[0].y,
        spots: 2,
        edges: {},
        bufferedEnergy: 0,
        live: true,
        terminal: desk,
        labs,
        posts
      };
    }
  }

  const storage = controller?.my ? homeScan.storages[0] : undefined;
  const bankNode: WorldNode | null = storage
    ? {
        id: `bank:${room.name}`,
        kind: "bank",
        room: room.name,
        x: storage.pos.x,
        y: storage.pos.y,
        spots: 8,
        edges: {},
        bufferedEnergy: storage.store[RESOURCE_ENERGY],
        live: true,
        stores: [storage]
      }
    : null;

  const places: Places = { topo, spawnNode, mineralNode, relayNodes, terminalNode, labNode, bankNode };
  cache.places.set(room.name, places);
  return places;
}

/** Hauls from other rooms that end in `room`, with the share of their crew that lives. */
function sentTo(cache: TickWorldCache, room: string, except = room): { plannedEt: number; staffedEt: number } {
  const ends = [`bank:${room}`, placesOf(cache, cache.gameRooms[room]).spawnNode?.id];
  const sum = { plannedEt: 0, staffedEt: 0 };
  for (const [from, plan] of Object.entries(Memory.opsPlans ?? {})) {
    if (from === room || from === except) continue;
    for (const op of plan.ops) {
      if (op.retiring) continue;
      if (op.kind === "send") {
        if (op.inputs.toRoom !== room) continue;
        const sendRate = op.score.gives[0].rate;
        sum.plannedEt += sendRate;
        sum.staffedEt += sendRate;
        continue;
      }
      if (op.kind !== "haul" || !ends.includes(op.inputs.toNodeId)) continue;
      const { rate } = op.score.gives[0];
      const crew = (cache.creepsByHome.get(from) ?? []).filter(c => !c.spawning && c.memory.job === op.id).length;
      sum.plannedEt += rate;
      sum.staffedEt += (rate * Math.min(crew, op.target)) / Math.max(1, op.target);
    }
  }
  return sum;
}

/** The one graph: every place we own or know of, once. Each room's graph is a view of it. */
export function worldNodes(): Record<string, WorldNode> {
  const world: Record<string, WorldNode> = {};
  if (!tickCache) return world;
  const cache = tickCache;
  const { controllers, sources } = sharedOf(cache);
  for (const n of controllers.concat(sources)) world[n.id] = n;
  for (const name of Object.keys(cache.gameRooms)) {
    const room = cache.gameRooms[name];
    if (!room.controller?.my) continue;
    const p = placesOf(cache, room);
    for (const n of [p.spawnNode, p.mineralNode, p.terminalNode, p.labNode, p.bankNode, ...p.relayNodes]) {
      if (n) world[n.id] = n;
    }
  }
  return world;
}

/** The shared world scan, and with it Memory.opsWorld, refreshed once per tick. */
function worldNow(): TickWorldCache {
  const worldCache = Memory.opsWorld ?? (Memory.opsWorld = {});
  if (
    !tickCache ||
    tickCache.tick !== Game.time ||
    tickCache.gameRooms !== Game.rooms ||
    tickCache.gameCreeps !== Game.creeps ||
    tickCache.memory !== Memory ||
    tickCache.worldCache !== worldCache
  ) {
    tickCache = buildTickCache(worldCache);
  }
  return tickCache;
}

export function hasReachableHub(roomName: string): boolean {
  const { hubs } = worldNow().realm;
  return hubs.some(h => h.room === roomName || trailConnects(roomName, h.room));
}

/** On a shard where nothing is ours: the gates creeps came in by, and the rooms round each still to be looked at. */
export function readOutposts(): { gate: Place; unseen: string[] }[] {
  worldNow();
  const rooms = roomFacts();
  return Object.keys(rooms).reduce<{ gate: Place; unseen: string[] }[]>((out, room) => {
    const [first] = rooms[room].gates ?? [];
    const gate = first && { room, x: first.x, y: first.y };
    return gate ? [...out, { gate, unseen: roomsToSee(gate) }] : out;
  }, []);
}

interface BaseCandidate {
  controller: WorldNode;
  scan: RoomScan;
  site?: ConstructionSite;
  raided: boolean;
  progressing: boolean;
  sourceCount: number;
  level: number;
  energy?: number;
}

function storedEnergyOf(scan: RoomScan): number {
  let total = 0;
  for (const s of scan.allStructures) {
    if (
      s.structureType === STRUCTURE_STORAGE ||
      s.structureType === STRUCTURE_TERMINAL ||
      s.structureType === STRUCTURE_CONTAINER
    ) {
      total += (s as StructureStorage | StructureTerminal | StructureContainer).store.getUsedCapacity(RESOURCE_ENERGY);
    }
  }
  const ruins = typeof FIND_RUINS !== "undefined" ? scan.room.find(FIND_RUINS) : [];
  for (const r of ruins) {
    total += r.store.getUsedCapacity(RESOURCE_ENERGY);
  }
  return total;
}

function energyOfCandidate(candidate: BaseCandidate): number {
  if (candidate.energy === undefined) candidate.energy = storedEnergyOf(candidate.scan);
  return candidate.energy;
}

function pickRebuildRoom(candidates: BaseCandidate[]): BaseCandidate | undefined {
  if (candidates.length <= 1) return candidates[0];
  return candidates.sort((a, b) => {
    if (a.raided !== b.raided) return a.raided ? 1 : -1;
    if (a.progressing !== b.progressing) return a.progressing ? -1 : 1;
    if (a.sourceCount !== b.sourceCount) return b.sourceCount - a.sourceCount;
    if (a.level !== b.level) return b.level - a.level;
    const energyDiff = energyOfCandidate(b) - energyOfCandidate(a);
    if (energyDiff !== 0) return energyDiff;
    return a.controller.room < b.controller.room ? -1 : a.controller.room > b.controller.room ? 1 : 0;
  })[0];
}

/** Our first room on this shard, with or without its spawn. */
export function readBase(): {
  controller: WorldNode;
  sources: WorldNode[];
  site?: ConstructionSite;
  standing: boolean;
  rooms: number;
} | null {
  const cache = worldNow();
  const { controllers, sources } = sharedOf(cache);
  const { hubs } = cache.realm;
  const mine = controllers.filter(c => c.controller?.my);
  const standing = hubs.length > 0;
  let chosen: { controller: WorldNode; site?: ConstructionSite } | undefined;
  if (standing) {
    const ctrl = mine.find(c => c.room === hubs[0].room);
    const scan = ctrl && cache.rooms.get(ctrl.room);
    if (ctrl && scan) {
      chosen = {
        controller: ctrl,
        site: getRoomSites(scan).find(s => s.structureType === STRUCTURE_SPAWN)
      };
    }
  } else {
    const candidates: BaseCandidate[] = [];
    for (const ctrl of mine) {
      const scan = cache.rooms.get(ctrl.room);
      if (!scan) continue;
      const spawnSites = getRoomSites(scan).filter(s => s.structureType === STRUCTURE_SPAWN);
      const spawnSite = spawnSites.find(s => s.progress > 0) ?? spawnSites[0];
      candidates.push({
        controller: ctrl,
        scan,
        site: spawnSite,
        raided: Boolean(raidOn(ctrl.room)),
        progressing: Boolean(spawnSite && spawnSite.progress > 0),
        sourceCount: sources.filter(s => s.room === ctrl.room).length,
        level: ctrl.controller?.level ?? 0
      });
    }
    chosen = pickRebuildRoom(candidates);
  }
  if (!chosen) return null;
  const { controller, site } = chosen;
  return {
    controller,
    sources: sources.filter(s => s.room === controller.room),
    site,
    standing,
    rooms: mine.length
  };
}

/** The free rooms a claimer could reach from `gate`, by the rule colonies are chosen by. */
function landsFrom(gate: Place): { ctrl: ObservedNode; sources: number; walk: number }[] {
  const known = Object.values(Memory.opsWorld ?? {});
  const reachable = known
    .filter(o => o.kind === "controller" && canClaim(o))
    .map(ctrl => ({
      ctrl,
      sources: known.filter(s => s.kind === "source" && s.controllerNodeId === ctrl.id).length,
      walk: spawnTrail(gate, ctrl),
      rank: Memory.roomRanks?.[ctrl.room]?.mean
    }))
    .filter(l => l.walk < CREEP_CLAIM_LIFE_TIME);
  const useRank = reachable.every(hasRank);
  return reachable
    .map(l => ({
      ...l,
      worth: claimWorth(
        { sources: l.sources, danger: dangerIn(l.ctrl.room), rank: useRank ? l.rank : undefined },
        l.walk
      )
    }))
    .filter(l => l.worth > 0)
    .sort((a, b) => b.worth - a.worth);
}

/** The controller a claimer from `gate` goes to. */
export function bestLand(gate: Place): WorldNode | undefined {
  const [best] = landsFrom(gate);
  return best && sharedOf(worldNow()).controllers.find(c => c.id === best.ctrl.id);
}

/** What the shards beyond `gate` need to know. */
export function newsOf({ gate, unseen }: { gate: Place; unseen: string[] }): News {
  const ours = readBase();
  const base: Base | undefined = ours
    ? {
        room: ours.controller.room,
        standing: ours.standing,
        rooms: ours.rooms,
        walk: ours.standing ? 0 : spawnTrail(gate, ours.controller),
        spots: ours.sources.map(s => s.spots)
      }
    : undefined;
  if (base?.standing) return { room: gate.room, unseen: 0, lands: [], base };
  const lands = landsFrom(gate).slice(0, LANDS_TOLD);
  return {
    room: gate.room,
    unseen: unseen.length,
    lands: lands.map(({ ctrl, sources, walk }) => ({ room: ctrl.room, sources, walk })),
    ...(base ? { base } : {})
  };
}

export function buildNodeGraph(room: Room): NodeGraph {
  // 1. Everything seen this tick, shared by all rooms.
  const cache = worldNow();
  const { worldCache } = cache;

  // 2. Gather live objects for the anchor (owned) room from the per-tick scan.
  const homeScan = cache.rooms.get(room.name) ?? scanRoom(room, safeGetTerrain(room.name));
  const rawSpawns = homeScan.activeSpawns ?? (homeScan.activeSpawns = room.find(FIND_MY_SPAWNS).filter(isActive));
  const spawns = rawSpawns
    .slice()
    .sort((a, b) => Number(builtSpawn(room.name, a.name)) - Number(builtSpawn(room.name, b.name)));
  const sources = homeScan.sources;
  const controller = homeScan.controller;
  const myStructures = homeScan.myStructures;
  const allStructures = homeScan.allStructures;
  const containers = homeScan.containers;
  const towers = myStructures.filter(s => s.structureType === STRUCTURE_TOWER && isActive(s)) as StructureTower[];
  const primarySpawn = spawns[0] ?? null;
  const places = placesOf(cache, room);
  const shared = sharedOf(cache);
  const { topo, mineralNode: ownMineral } = places;
  const ctrlNodeId = controller ? `ctrl:${controller.id}` : null;
  const nodes: Record<string, WorldNode> = {};
  const viewOf = (n: WorldNode): WorldNode => (nodes[n.id] = { ...n, edges: {} });

  const spawnNode = places.spawnNode ? viewOf(places.spawnNode) : null;
  if (spawnNode) spawnNode.inflowEt = sentTo(cache, room.name).staffedEt;

  let controllerNode: WorldNode | null = null;
  const hub = primarySpawn?.pos ?? null;
  const controllerNodes = shared.controllers.map(c => {
    const node = viewOf(c);
    if (c.room === room.name) {
      const here = { x: c.x, y: c.y, roomName: c.room };
      node.piles = nearer(c.piles ?? [], here, hub, false);
      node.stores = nearer(c.stores ?? [], here, hub, false);
      node.bufferedEnergy = buffered(node.piles, node.stores);
    }
    if (c.id === ctrlNodeId) controllerNode = node;
    return node;
  }) as WorldNode[];
  const sourceNodes = shared.sources
    .filter(s => !(denRooms.has(s.room) || inKeeperCentre(s.room)) || cache.realm.miningRoomOf[s.id] === room.name)
    .map(viewOf);
  let mineralNode = ownMineral ? viewOf(ownMineral) : null;
  const relayNodes = places.relayNodes.map(viewOf);
  const terminalNode = places.terminalNode ? viewOf(places.terminalNode) : null;
  let labNode = places.labNode ? viewOf(places.labNode) : null;
  const banks: WorldNode[] = [];
  const terminalTargets: WorldNode[] = [];
  if (spawnNode && places.bankNode) {
    for (const name of Object.keys(cache.gameRooms)) {
      const other = cache.gameRooms[name];
      if (name === room.name || !other.controller?.my) continue;
      const { bankNode, spawnNode: theirSpawn, terminalNode: theirTerm } = placesOf(cache, other);
      const theirs = bankNode ?? theirSpawn;
      const inflowEt = sentTo(cache, name, room.name).plannedEt;
      if (theirs) banks.push(Object.assign(viewOf(theirs), { inflowEt }));
      if (places.terminalNode && theirTerm) {
        terminalTargets.push(Object.assign(viewOf(theirTerm), { inflowEt }));
      }
    }
  }

  // 6. Wire edges between spawnNode, controllerNode, and EVERY source/controller node.
  //    (Same-room edges use cached Dijkstra; cross-room edges use world-tile distance.)
  const roadPositions = homeScan.roadPositions;
  const roadSig = homeScan.roadSig;
  const { obstaclePositions, obsSig } = getRoomObstacles(homeScan);
  const haulDist = (e: NodeEdge, pavedSwamps = 0, unpavedPlain = 0, unpavedSwamps = 0): number => {
    const extra = unpavedPlain + 5 * unpavedSwamps;
    if (e.dist <= e.steps && extra <= 0) return e.dist;
    const loaded = Math.max(e.steps, e.dist - 4 * pavedSwamps) + extra;
    return Math.ceil((loaded + e.steps) / 2);
  };
  const unpavedEdge = (e: NodeEdge): NodeEdge => {
    const dist = haulDist(e);
    return dist === e.dist ? e : { ...e, dist };
  };
  const measureRoad = (a: WorldNode, b: WorldNode, edge: NodeEdge): NodeEdge => {
    if (a.id === b.id) return edge;
    if (a.room !== room.name || b.room !== room.name) {
      if (a.room === b.room) return unpavedEdge(edge);
      // Cross-room road check for visible adjacent rooms (enables remote roadHaul 2C:1M!).
      const fromScan = cache.rooms.get(a.room);
      const toScan = cache.rooms.get(b.room);
      if (!fromScan || !toScan) return unpavedEdge(edge);
      if (fromScan.roadPositions.size === 0 && toScan.roadPositions.size === 0) return unpavedEdge(edge);
      const fromGoal = roadGoal(a);
      const toGoal = roadGoal(b);
      const crossKey = `${a.room}:${fromGoal.x},${fromGoal.y}>${b.room}:${toGoal.x},${toGoal.y}`;
      const setOff = { room: a.room, x: fromGoal.x, y: fromGoal.y };
      const geom = lastMeasured(crossRoadGeomCache, crossKey, tradeNow(a, b), setOff, () => {
        const end = { room: b.room, x: toGoal.x, y: toGoal.y };
        const walked = floodFrom(setOff, end)?.tiles(end, 1);
        if (!walked) return null;
        const byRoom = new Map<string, number[]>();
        const swampsByRoom = new Map<string, number[]>();
        let swamps = 0;
        let total = 0;
        for (const t of walked) {
          if (t.room === b.room && Math.max(Math.abs(t.x - toGoal.x), Math.abs(t.y - toGoal.y)) <= 1) continue;
          const key = t.x * 50 + t.y;
          let list = byRoom.get(t.room);
          if (!list) {
            list = [];
            byRoom.set(t.room, list);
          }
          list.push(key);
          total++;
          const terrain = openTerrainOf(t.room);
          if (terrain && terrain(t.x, t.y) === TERRAIN_MASK_SWAMP) {
            swamps++;
            let sList = swampsByRoom.get(t.room);
            if (!sList) {
              sList = [];
              swampsByRoom.set(t.room, sList);
            }
            sList.push(key);
          }
        }
        const rooms: RoomRoadTiles[] = [];
        for (const [rn, tiles] of byRoom) {
          rooms.push({ room: rn, tiles, swamps: swampsByRoom.get(rn) ?? EMPTY_ITEMS });
        }
        return {
          rooms,
          swamps,
          pavedSwamps: 0,
          unpavedPlain: total - swamps,
          unpavedSwamps: swamps,
          total,
          roadSigs: rooms.map(() => ""),
          edgeSteps: -1,
          roaded: false,
          roadCoverage: 0,
          swampTiles: 0
        };
      });
      if (geom === null) return unpavedEdge(edge);
      if (geom.total === 0) return { ...edge, dist: haulDist(edge), roaded: false, roadCoverage: 0, swampTiles: 0 };
      let sigChanged = false;
      let paved = 0;
      for (let i = 0; i < geom.rooms.length; i++) {
        const scan = cache.rooms.get(geom.rooms[i].room);
        if (!scan) return unpavedEdge(edge);
        paved += scan.roadPositions.size;
        if (geom.roadSigs[i] !== scan.roadSig) sigChanged = true;
      }
      if (paved === 0) return unpavedEdge(edge);
      if (sigChanged) {
        let hits = 0;
        let pavedSwamps = 0;
        for (let i = 0; i < geom.rooms.length; i++) {
          const g = geom.rooms[i];
          const scan = cache.rooms.get(g.room)!;
          const roads = scan.roadPositions;
          for (const t of g.tiles) if (roads.has(t)) hits++;
          for (const t of g.swamps) if (roads.has(t)) pavedSwamps++;
          geom.roadSigs[i] = scan.roadSig;
        }
        const coverage = hits / geom.total;
        const unpavedSwamps = geom.swamps - pavedSwamps;
        geom.edgeSteps = edge.steps;
        geom.pavedSwamps = pavedSwamps;
        geom.unpavedSwamps = unpavedSwamps;
        geom.unpavedPlain = geom.total - hits - unpavedSwamps;
        geom.roaded = coverage >= 0.8;
        geom.roadCoverage = coverage;
        geom.swampTiles = Math.round((geom.swamps / geom.total) * edge.steps);
      } else if (geom.edgeSteps !== edge.steps) {
        geom.edgeSteps = edge.steps;
        geom.swampTiles = Math.round((geom.swamps / geom.total) * edge.steps);
      }
      return {
        ...edge,
        dist: haulDist(
          edge,
          geom.pavedSwamps,
          geom.roaded ? geom.unpavedPlain : 0,
          geom.roaded ? geom.unpavedSwamps : 0
        ),
        roaded: geom.roaded,
        roadCoverage: geom.roadCoverage,
        swampTiles: geom.swampTiles
      };
    }
    if (roadPositions.size === 0) return unpavedEdge(edge);
    const start = roadGoal(a);
    const goal = roadGoal(b);
    const pairKey = `${room.name}:${start.x},${start.y}->${goal.x},${goal.y}`;
    let entry = roadPathCache.get(pairKey);
    if (!entry || entry.obsSig !== obsSig || entry.roadSig !== roadSig) {
      const tiles = corridorTiles(room.name, start, goal, obstaclePositions)
        .filter(t => Math.max(Math.abs(t.x - goal.x), Math.abs(t.y - goal.y)) > 1)
        .map(t => t.x * 50 + t.y);
      const terrain = terrainOf(room.name);
      let hits = 0;
      let swamps = 0;
      let pavedSwamps = 0;
      for (const t of tiles) {
        const hasRoad = roadPositions.has(t);
        if (hasRoad) hits++;
        if (terrain && terrain(Math.floor(t / 50), t % 50) === TERRAIN_MASK_SWAMP) {
          swamps++;
          if (hasRoad) pavedSwamps++;
        }
      }
      const coverage = tiles.length === 0 ? 0 : hits / tiles.length;
      const unpavedSwamps = swamps - pavedSwamps;
      entry = {
        obsSig,
        roadSig,
        tiles,
        swamps,
        pavedSwamps,
        unpavedSwamps,
        unpavedPlain: tiles.length - hits - unpavedSwamps,
        edgeSteps: edge.steps,
        roaded: tiles.length > 0 && coverage >= 0.8,
        roadCoverage: coverage,
        swampTiles: tiles.length === 0 ? 0 : Math.round((swamps / tiles.length) * edge.steps)
      };
      roadPathCache.set(pairKey, entry);
    } else if (entry.edgeSteps !== edge.steps) {
      entry.edgeSteps = edge.steps;
      entry.swampTiles = entry.tiles.length === 0 ? 0 : Math.round((entry.swamps / entry.tiles.length) * edge.steps);
    }
    return {
      ...edge,
      dist: haulDist(
        edge,
        entry.pavedSwamps,
        entry.roaded ? entry.unpavedPlain : 0,
        entry.roaded ? entry.unpavedSwamps : 0
      ),
      roaded: entry.roaded,
      roadCoverage: entry.roadCoverage,
      swampTiles: entry.swampTiles
    };
  };

  const keyTargets: WorldNode[] = [];
  if (spawnNode) keyTargets.push(spawnNode);
  if (controllerNode) keyTargets.push(controllerNode);
  keyTargets.push(...relayNodes);
  const { realm } = cache;
  const settling = realm.colonies[room.name]?.room;
  const claimMineRooms = new Set((realm.claimMine[room.name] ?? []).map(t => t.room));
  const coreClearRooms = new Set(realm.coreClear[room.name] ?? []);
  const connect = (a: WorldNode, b: WorldNode): void => {
    const trailTarget =
      a === spawnNode && b.kind === "controller" && (claimMineRooms.has(b.room) || coreClearRooms.has(b.room))
        ? b.room
        : settling;
    const edge = edgeBetween(a, b, reachOf(b.kind), topo, trailTarget);
    if (edge) a.edges[b.id] = measureRoad(a, b, edge);
  };
  const doors = hasDoors();
  for (const n of Object.values(nodes)) {
    const remote = n.room !== room.name;
    const spawnOnly =
      remote &&
      (n.kind === "controller" ||
        n.kind === "bank" ||
        n.kind === "terminal" ||
        n.kind === "spawn" ||
        (n.kind === "source" && realm.miningRoomOf[n.id] !== room.name));
    if (spawnOnly) {
      if (spawnNode) {
        connect(spawnNode, n);
        if (doors || n.kind !== "controller") connect(n, spawnNode);
      }
    } else {
      for (const t of keyTargets) {
        connect(t, n);
        connect(n, t);
      }
    }
    if (n.kind === "source" && n.controllerNodeId && nodes[n.controllerNodeId]) connect(n, nodes[n.controllerNodeId]);
  }

  if (mineralNode && terminalNode) connect(mineralNode, terminalNode);

  // What the spawn's creeps cannot walk to is not part of this room's graph.
  if (spawnNode) {
    const cutOff = (n: WorldNode): boolean =>
      n !== spawnNode &&
      n !== controllerNode &&
      !n.edges[spawnNode!.id] &&
      (doors || n.kind !== "controller" || !spawnNode!.edges[n.id]);
    for (const list of [sourceNodes, controllerNodes, relayNodes, banks]) {
      for (const n of list.filter(cutOff)) {
        list.splice(list.indexOf(n), 1);
        delete nodes[n.id];
        delete spawnNode.edges[n.id];
      }
    }
    if (mineralNode && cutOff(mineralNode)) {
      delete nodes[mineralNode.id];
      delete spawnNode.edges[mineralNode.id];
      mineralNode = null;
    }
  }

  if (labNode && !(spawnNode && labNode.edges[spawnNode.id])) {
    delete nodes[labNode.id];
    labNode = null;
  }

  const colony = realm.colonies[room.name];
  const mineable = mineableIn(sourceNodes, realm.miningRoomOf, room.name);
  const ours = new Set(mineable.map(s => s.room));
  ours.add(room.name);
  if (colony) ours.add(colony.room);
  const raids: Record<string, Raid> = {};
  for (const name of ours) {
    const raid = raidOn(name);
    if (raid) raids[name] = raid;
  }
  const hasActiveMine = (targetRoom: string): boolean => {
    const ids = new Set<string>();
    for (const s of sourceNodes) if (s.room === targetRoom) ids.add(s.id);
    if (ids.size === 0) return false;
    if ((Memory.opsPlans?.[room.name]?.ops ?? []).some(op => op.kind === "mine" && ids.has(op.inputs.sourceNodeId))) {
      return true;
    }
    return (cache.creepsByHome.get(room.name) ?? EMPTY_ITEMS).some(c => {
      const job = c.memory.job ?? "";
      return job.startsWith("mine:") && ids.has(job.slice(5));
    });
  };
  const cores: Record<string, { x: number; y: number; hits: number }> = {};
  for (const [name, info] of Object.entries(roomFacts())) {
    if (
      info.core &&
      (info.closedUntil ?? 0) <= Game.time &&
      (name === room.name ||
        ours.has(name) ||
        coreClearRooms.has(name) ||
        (realm.lookoutOf[name] === room.name && hasActiveMine(name)))
    ) {
      cores[name] = info.core;
    }
  }

  if (spawnNode) {
    const mineableIds = new Set(mineable.map(s => s.id));
    const mineableCtrlIds = new Set(mineable.map(s => s.controllerNodeId).filter(Boolean) as string[]);
    const walks: Record<string, Record<string, number>> = {};
    for (const s of spawns) {
      const from =
        s === primarySpawn ? spawnNode : { id: `spawnat:${s.name}`, room: room.name, x: s.pos.x, y: s.pos.y };
      const steps: Record<string, number> = {};
      for (const n of Object.values(nodes)) {
        if (
          s !== primarySpawn &&
          n.room !== room.name &&
          n.room !== settling &&
          !(n.room in raids) &&
          !(n.room in cores) &&
          !claimMineRooms.has(n.room) &&
          !mineableIds.has(n.id) &&
          !(n.kind === "controller" && mineableCtrlIds.has(n.id))
        ) {
          continue;
        }
        const trailTarget =
          n.kind === "controller" && (claimMineRooms.has(n.room) || coreClearRooms.has(n.room)) ? n.room : settling;
        const edge = edgeBetween(from, n, reachOf(n.kind), topo, trailTarget);
        if (edge) steps[n.id] = edge.dist;
      }
      walks[s.name] = steps;
    }
    spawnNode.walks = walks;
  }

  if (primarySpawn && homeScan.terrain) {
    const taken = new Set([...obstaclePositions, ...sources.map(s => s.pos.x * 50 + s.pos.y)]);
    for (const n of sourceNodes) {
      if (n.room === room.name) n.posts = sharedTiles(homeScan.terrain, primarySpawn.pos, n, taken);
    }
  }

  // 7. Collect all creeps operating for this spawn (regardless of which room they currently stand in!).
  const creeps = (cache.creepsByHome.get(room.name) ?? EMPTY_ITEMS).slice();

  const dens: Record<string, Den> = {};
  for (const [name, hunt] of Object.entries(realm.hunts)) {
    if (hunt.home !== room.name) continue;
    const there = Object.values(worldCache).filter(o => o.kind === "source" && o.room === name);
    dens[name] = denOf(hunt, there, cache.rooms.get(name));
  }

  // Home sites first, then those in the remote rooms we mine.
  const openSites = getRoomSites(homeScan).slice();
  const remoteRooms = new Set(sourceNodes.map(s => s.room).filter(r => r !== room.name && !isOffered(r)));
  const observed = Object.values(worldCache).filter(o => o.kind === "source");
  for (const name of Array.from(remoteRooms)) {
    const remoteScan = cache.rooms.get(name);
    if (!remoteScan) continue;
    openSites.push(
      ...getRoomSites(remoteScan).filter(
        s => s.structureType !== STRUCTURE_SPAWN && builderOf(s, observed, realm) === room.name
      )
    );
  }
  const sitesById: Record<string, ConstructionSite> = {};
  for (const site of openSites) sitesById[site.id] = site;

  const built: Partial<Record<StructureConstant, number>> = {};
  for (const s of allStructures) built[s.structureType] = (built[s.structureType] ?? 0) + 1;
  const labPositions = myStructures.filter(s => s.structureType === "lab").map(s => ({ x: s.pos.x, y: s.pos.y }));
  const terminal = myStructures.find(s => s.structureType === "terminal");
  const terminalPosition = terminal && { x: terminal.pos.x, y: terminal.pos.y };
  const hasStorage = myStructures.some(s => s.structureType === STRUCTURE_STORAGE);
  const containerPositions = new Set<number>();
  for (const c of containers) containerPositions.add(c.pos.x * 50 + c.pos.y);
  const occupiedPositions = new Set<number>();
  for (const s of allStructures) occupiedPositions.add(s.pos.x * 50 + s.pos.y);
  // Sources are not in FIND_STRUCTURES; mark them occupied so placement never targets a source tile.
  for (const s of sourceNodes) {
    if (s.room === room.name) occupiedPositions.add(s.x * 50 + s.y);
  }
  if (mineralNode) occupiedPositions.add(mineralNode.x * 50 + mineralNode.y);

  const ctrlRoute = controller ? `->ctrl:${controller.id}` : "";
  const ctrlHaul =
    ctrlRoute !== "" &&
    (creeps.some(c => {
      const job = c.memory.job ?? "";
      return (job.startsWith("haul:") || job.startsWith("roadHaul:")) && job.endsWith(ctrlRoute);
    }) ||
      (Memory.opsPlans?.[room.name]?.ops ?? []).some(
        op => (op.kind === "haul" || op.kind === "roadHaul") && op.id.endsWith(ctrlRoute)
      ));
  const deadContainers = deadLinkContainers(allStructures, { sources, controller, links: homeScan.links, ctrlHaul });
  const repairCeiling = creeps.some(c => c.memory.job === `repair:${room.name}`) ? 0.95 : 0.5;
  const damagedRoads: (StructureRoad | StructureContainer)[] = [];
  const collectDamagedRoads = (structures: Structure[], includeContainers: boolean): void => {
    for (const s of structures) {
      if (
        (s.structureType === STRUCTURE_ROAD || (includeContainers && s.structureType === STRUCTURE_CONTAINER)) &&
        s.hits < s.hitsMax * repairCeiling &&
        leftToCrew(s as Worn, towers, deadContainers)
      ) {
        damagedRoads.push(s as StructureRoad | StructureContainer);
      }
    }
  };
  collectDamagedRoads(allStructures, true);
  for (const name of Array.from(ours)) {
    if (name === room.name || raids[name] || isOffered(name)) continue;
    const remoteScan = cache.rooms.get(name);
    if (remoteScan) collectDamagedRoads(remoteScan.allStructures, false);
  }
  damagedRoads.sort((a, b) => a.hits / a.hitsMax - b.hits / b.hitsMax);

  return {
    tick: Game.time,
    roomName: room.name,
    miningRoomOf: realm.miningRoomOf,
    colony,
    shed: realm.sheds[room.name],
    claimMine: realm.claimMine[room.name],
    voyage: realm.voyages[room.name],
    raids,
    safe: (controller?.safeMode ?? 0) > 0,
    cores,
    hostiles: cache.hostiles,
    dens,
    towers,
    unseen: primarySpawn
      ? roomsToSee({ room: room.name, x: primarySpawn.pos.x, y: primarySpawn.pos.y }, realm.lookoutOf, cache.worldCache)
      : [],
    rooms: {
      [room.name]: {
        rcl: controller?.level ?? 0,
        rclProgress: controller?.progress ?? 0,
        rclProgressTotal: controller?.progressTotal ?? 0,
        energyAvailable: room.energyAvailable,
        energyCapacityAvailable: room.energyCapacityAvailable,
        creeps
      }
    },
    nodes,
    spawnNode,
    controllerNode,
    controllerNodes,
    sourceNodes,
    relayNodes,
    mineralNode,
    terminalNode,
    labNode,
    banks,
    terminalTargets,
    market: marketFor(room.name),
    openSites,
    sitesById,
    built,
    hasStorage,
    containerPositions,
    labPositions,
    terminalPosition,
    occupiedPositions,
    obstaclePositions,
    roadPositions,
    damagedRoads,
    towerCare: towerCare(allStructures, towers, deadContainers)
  };
}

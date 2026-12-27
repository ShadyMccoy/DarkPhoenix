/**
 * src/ops/nodes.ts — the ONE Game.* reader for the Nodes & Ops bot.
 *
 * Compresses the room into graph nodes (spawn/hub, sources, controller) with
 * real terrain-BFS edge distances (cached per room) and attaches the live game
 * objects directly to each node so ops never have to fish through Game.*.
 */
import { Place, TerrainOf, walkPath, walkTiles } from "./paths";
import { builtSpawn, corridorTiles, roadGoal } from "./sites";
import { nearer } from "./stock";
import { NodeEdge, NodeGraph, WorldNode } from "./types";
import { findPosts } from "./labs";
import { Bid, Market, median } from "./worth";

interface CachedRoomTopology {
  spots: Record<string, number>;
  edges: Record<string, Record<string, NodeEdge>>;
}

const topologyCache = new Map<string, CachedRoomTopology>();

interface RoomScan {
  room: Room;
  terrain: RoomTerrain | undefined;
  allStructures: Structure[];
  myStructures: AnyOwnedStructure[];
  dropped: Resource<RESOURCE_ENERGY>[];
  containers: StructureContainer[];
  storages: StructureStorage[];
  stores: (StructureContainer | StructureStorage)[];
  links: StructureLink[];
  sources: Source[];
  sourcesById: Record<string, Source>;
  controller: StructureController | null;
  activeSpawns?: StructureSpawn[];
  mySites?: ConstructionSite[];
  roadPositions: Set<number>;
  roadSig: string;
  obstaclePositions?: Set<number>;
  obsSig?: string;
}

interface TickWorldCache {
  tick: number;
  gameRooms: typeof Game.rooms;
  gameCreeps: typeof Game.creeps;
  memory: Memory;
  worldCache: NonNullable<Memory["opsWorld"]>;
  rooms: Map<string, RoomScan>;
  terrainFns: Map<string, ((x: number, y: number) => number) | undefined>;
  ownedSpawns: Place[];
  ownedSpawnRooms: Set<string>;
  miningOwnerById: Map<string, string | null>;
  creepsByRoom: Map<string, Creep[]>;
}

let tickCache: TickWorldCache | null = null;

function safeGetTerrain(name: string): RoomTerrain | undefined {
  try {
    return Game.map.getRoomTerrain(name);
  } catch {
    return undefined;
  }
}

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

const terrainOf: TerrainOf = name => {
  if (tickCache && tickCache.terrainFns.has(name)) return tickCache.terrainFns.get(name);
  const terrain = safeGetTerrain(name);
  const fn = terrain && ((x: number, y: number) => terrain.get(x, y));
  if (tickCache) tickCache.terrainFns.set(name, fn);
  return fn;
};

/** How close a creep must get to use a node: a controller is worked from 3 away. */
const reachOf = (kind: string): number => (kind === "controller" ? 3 : 1);

function edgeTo(from: Place, to: Place & { id: string }, range: number): NodeEdge | null {
  const path = walkPath(terrainOf, from, to, range);
  return path && { to: to.id, ...path };
}

function getTopology(room: Room, anchors: { id: string; x: number; y: number; range: number }[]): CachedRoomTopology {
  const key = `${room.name}|${anchors.map(a => a.id).join(",")}`;
  const cached = topologyCache.get(key);
  if (cached) return cached;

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

  const topo = { spots, edges };
  topologyCache.set(key, topo);
  return topo;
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
  edgeSteps: number;
  roaded: boolean;
  roadCoverage: number;
  swampTiles: number;
}

interface RoomRoadTiles {
  room: string;
  tiles: number[];
}

interface CrossRoadGeom {
  rooms: RoomRoadTiles[];
  swamps: number;
  total: number;
  roadSigs: string[];
  edgeSteps: number;
  roaded: boolean;
  roadCoverage: number;
  swampTiles: number;
}

const roadPathCache = new Map<string, SameRoadGeom>();
const crossRoadGeomCache = new Map<string, CrossRoadGeom | null>();

const pathCache = new Map<string, NodeEdge | null>();

/** The edge from `a` to `b`, or null when nothing can walk it. Cached: terrain never changes. */
function edgeBetween(
  a: Place & { id: string },
  b: Place & { id: string },
  range: number,
  sameRoomTopo: CachedRoomTopology
): NodeEdge | null {
  if (a.id === b.id) return { to: b.id, dist: 0, steps: 0 };
  if (a.room === b.room) {
    const known = sameRoomTopo.edges[a.id]?.[b.id];
    if (known) return known;
  }
  const key = `${a.id}@${a.room}:${a.x},${a.y}>${b.id}@${b.room}:${b.x},${b.y}`;
  let edge = pathCache.get(key);
  if (edge === undefined) {
    edge = edgeTo(a, b, range);
    pathCache.set(key, edge);
  }
  return edge;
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

const spawnWalks = new Map<string, number | null>();

/** Walking distance from a spawn to a source, or null when no walk reaches it. Cached: terrain never changes. */
function spawnWalk(from: Place, to: WorldNode): number | null {
  const key = `${from.room}:${from.x},${from.y}>${to.id}`;
  let dist = spawnWalks.get(key);
  if (dist === undefined) {
    dist = walkPath(terrainOf, from, to, reachOf(to.kind))?.dist ?? null;
    spawnWalks.set(key, dist);
  }
  return dist;
}

const isActive = (s: Structure): boolean => typeof s.isActive !== "function" || s.isActive();

function scanRoom(r: Room, terrain: RoomTerrain | undefined): RoomScan {
  const allStructures = r.find(FIND_STRUCTURES);
  const myStructures = r.find(FIND_MY_STRUCTURES);
  const dropped = r.find(FIND_DROPPED_RESOURCES, {
    filter: d => d.resourceType === RESOURCE_ENERGY && d.amount > 0
  }) as Resource<RESOURCE_ENERGY>[];
  const sources = r.find(FIND_SOURCES);
  const sourcesById: Record<string, Source> = {};
  for (const s of sources) sourcesById[`src:${s.id}`] = s;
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
  for (const s of myStructures) {
    if (s.structureType === STRUCTURE_STORAGE) storages.push(s as StructureStorage);
    else if (s.structureType === STRUCTURE_LINK && isActive(s)) links.push(s as StructureLink);
  }
  return {
    room: r,
    terrain,
    allStructures,
    myStructures,
    dropped,
    containers,
    storages,
    stores: [...containers, ...storages],
    links,
    sources,
    sourcesById,
    controller: r.controller ?? null,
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

function buildTickCache(worldCache: NonNullable<Memory["opsWorld"]>): TickWorldCache {
  const rooms = new Map<string, RoomScan>();
  const terrainFns = new Map<string, ((x: number, y: number) => number) | undefined>();
  const ownedSpawns: Place[] = [];
  const ownedSpawnRooms = new Set<string>();

  for (const rName of Object.keys(Game.rooms)) {
    const r = Game.rooms[rName];
    const terrain = safeGetTerrain(rName);
    terrainFns.set(rName, terrain && ((x, y) => terrain.get(x, y)));
    const scan = scanRoom(r, terrain);
    rooms.set(rName, scan);

    const ctrl = scan.controller;
    const ctrlId = ctrl ? `ctrl:${ctrl.id}` : undefined;
    if (ctrl && ctrlId) {
      const reservedUntil =
        ctrl.reservation && ctrl.reservation.ticksToEnd > 0 ? Game.time + ctrl.reservation.ticksToEnd : undefined;
      const existingCtrl = worldCache[ctrlId];
      worldCache[ctrlId] = {
        id: ctrlId,
        kind: "controller",
        room: rName,
        x: ctrl.pos.x,
        y: ctrl.pos.y,
        spots: existingCtrl ? existingCtrl.spots : terrain ? countSpots(terrain, ctrl.pos.x, ctrl.pos.y) : 0,
        owned: Boolean(ctrl.my),
        reservedUntil
      };
      if (ctrl.my) {
        const spawns = r.find(FIND_MY_SPAWNS).filter(isActive);
        scan.activeSpawns = spawns;
        if (spawns.length > 0) {
          ownedSpawns.push({ room: rName, x: spawns[0].pos.x, y: spawns[0].pos.y });
          ownedSpawnRooms.add(rName);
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
        spots: existingSrc ? existingSrc.spots : terrain ? countSpots(terrain, src.pos.x, src.pos.y) : 0,
        controllerNodeId: ctrlId,
        energyCapacity: src.energyCapacity
      };
    }
  }

  const creepsByRoom = new Map<string, Creep[]>();
  const addCreep = (roomName: string, c: Creep): void => {
    let list = creepsByRoom.get(roomName);
    if (!list) {
      list = [];
      creepsByRoom.set(roomName, list);
    }
    list.push(c);
  };
  for (const name of Object.keys(Game.creeps)) {
    const c = Game.creeps[name];
    const inRoom = c.room.name;
    addCreep(inRoom, c);
    const opRoom = c.memory.opRoom;
    if (opRoom && opRoom !== inRoom) addCreep(opRoom, c);
  }

  return {
    tick: Game.time,
    gameRooms: Game.rooms,
    gameCreeps: Game.creeps,
    memory: Memory,
    worldCache,
    rooms,
    terrainFns,
    ownedSpawns,
    ownedSpawnRooms,
    miningOwnerById: new Map(),
    creepsByRoom
  };
}

/** Which owned room mines each source. A source in an owned room that has a spawn is that room's own.
 * Any other source goes to the owned spawn with the cheapest walk to it (walkPath, through room exits).
 * A source no owned spawn can walk to has no owner. Ties go to the lower room name. Every room reads
 * the same owned spawns and sources, so every room's graph reaches the same answer. */
function miningOwners(sources: WorldNode[], cache: TickWorldCache): Record<string, string> {
  const owners: Record<string, string> = {};
  for (const src of sources) {
    let owner = cache.miningOwnerById.get(src.id);
    if (owner === undefined) {
      if (cache.ownedSpawnRooms.has(src.room)) {
        owner = src.room;
      } else {
        let best: { room: string; d: number } | null = null;
        for (const s of cache.ownedSpawns) {
          const d = spawnWalk(s, src);
          if (d === null) continue;
          if (!best || d < best.d || (d === best.d && s.room < best.room)) best = { room: s.room, d };
        }
        owner = best ? best.room : null;
      }
      cache.miningOwnerById.set(src.id, owner);
    }
    if (owner !== null) owners[src.id] = owner;
  }
  return owners;
}

/** The sources a room's plan may mine: those whose owner is this room. Shared by planner and sites. */
export function mineableSources(graph: NodeGraph): WorldNode[] {
  return graph.sourceNodes.filter(s => graph.miningRoomOf[s.id] === graph.roomName);
}

function marketFor(home: string): Market {
  const usual = new Map<string, number | null>();
  const bids = new Map<string, Bid[]>();
  return {
    usual: resource => {
      if (!usual.has(resource)) {
        const days = Object.values(Game.market.getHistory(resource as MarketResourceConstant) ?? {});
        usual.set(resource, median(days.map(d => d.avgPrice)));
      }
      return usual.get(resource) ?? null;
    },
    bids: resource => {
      const known = bids.get(resource);
      if (known) return known;
      const open = Game.market
        .getAllOrders({ type: ORDER_BUY, resourceType: resource as MarketResourceConstant })
        .filter(o => o.roomName && o.amount > 0)
        .map(o => ({
          id: o.id,
          price: o.price,
          amount: o.amount,
          range: Game.map.getRoomLinearDistance(home, o.roomName!, true)
        }));
      bids.set(resource, open);
      return open;
    }
  };
}

export function buildNodeGraph(room: Room): NodeGraph {
  const worldCache = Memory.opsWorld ?? (Memory.opsWorld = {});

  // 1. Refresh shared per-tick world scan & Memory.opsWorld once per tick.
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
  const cache = tickCache;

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
  const dropped = homeScan.dropped;
  const containers = homeScan.containers;
  const links = homeScan.links;
  const stores = homeScan.stores;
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
  const refills = myStructures.filter(
    s =>
      (s.structureType === STRUCTURE_SPAWN || s.structureType === STRUCTURE_EXTENSION) &&
      isActive(s) &&
      (s as StructureSpawn | StructureExtension).store.getFreeCapacity(RESOURCE_ENERGY) > 0
  ) as (StructureSpawn | StructureExtension)[];

  const primarySpawn = spawns[0] ?? null;
  const spawnNodeId = primarySpawn ? `spawn:${room.name}` : null;
  const ctrlNodeId = controller ? `ctrl:${controller.id}` : null;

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
  for (const s of spawns.slice(1)) {
    anchors.push({ id: `spawnat:${s.name}`, x: s.pos.x, y: s.pos.y, range: 1 });
  }

  const topo = getTopology(room, anchors);
  const nodes: Record<string, WorldNode> = {};

  // 3. Instantiate spawnNode.
  let spawnNode: WorldNode | null = null;
  if (primarySpawn && spawnNodeId) {
    const ctrlPos = controller?.pos ?? null;
    const pilesHere = nearer(near(dropped, primarySpawn.pos.x, primarySpawn.pos.y, 4), primarySpawn.pos, ctrlPos, true);
    const storesHere = nearer(near(stores, primarySpawn.pos.x, primarySpawn.pos.y, 4), primarySpawn.pos, ctrlPos, true);
    const buffered =
      pilesHere.reduce((s, p) => s + p.amount, 0) + storesHere.reduce((s, st) => s + st.store[RESOURCE_ENERGY], 0);
    spawnNode = {
      id: spawnNodeId,
      kind: "spawn",
      room: room.name,
      x: primarySpawn.pos.x,
      y: primarySpawn.pos.y,
      spots: topo.spots[spawnNodeId] ?? 8,
      edges: {},
      bufferedEnergy: buffered,
      live: true,
      spawns,
      refills,
      piles: pilesHere,
      stores: storesHere,
      link: findLink(links, primarySpawn.pos.x, primarySpawn.pos.y, 3)
    };
    spawnNode.post = findTellerPost(room.name, primarySpawn, spawnNode.link, storesHere, allStructures);
    nodes[spawnNodeId] = spawnNode;
  }

  // 4. Instantiate ALL known controllerNodes (owned and unowned alike!).
  const controllerNodes: WorldNode[] = [];
  let controllerNode: WorldNode | null = null;
  const hub = primarySpawn?.pos ?? null;
  for (const obs of Object.values(worldCache)) {
    if (obs.kind !== "controller") continue;
    const scan = cache.rooms.get(obs.room);
    const isLive = Boolean(scan);
    const liveCtrl = scan?.controller ?? undefined;
    const here = { x: obs.x, y: obs.y, roomName: obs.room };
    const pilesHere = scan ? nearer(near(scan.dropped, obs.x, obs.y, 3), here, hub, false) : [];
    const storesHere = scan ? nearer(near(scan.stores, obs.x, obs.y, 3), here, hub, false) : [];
    const buffered =
      pilesHere.reduce((s, p) => s + p.amount, 0) + storesHere.reduce((s, st) => s + st.store[RESOURCE_ENERGY], 0);
    const node: WorldNode = {
      id: obs.id,
      kind: "controller",
      room: obs.room,
      x: obs.x,
      y: obs.y,
      spots: obs.spots,
      edges: {},
      bufferedEnergy: buffered,
      live: isLive,
      owned: Boolean(liveCtrl ? liveCtrl.my : obs.owned),
      reservedUntil: obs.reservedUntil,
      controller: liveCtrl,
      piles: pilesHere,
      stores: storesHere,
      link: scan ? findLink(scan.links, obs.x, obs.y, 3) : undefined
    };
    nodes[obs.id] = node;
    controllerNodes.push(node);
    if (obs.id === ctrlNodeId) controllerNode = node;
  }

  // 5. Instantiate ALL known sourceNodes (owned and unowned alike!).
  const sourceNodes: WorldNode[] = [];
  for (const obs of Object.values(worldCache)) {
    if (obs.kind !== "source") continue;
    const scan = cache.rooms.get(obs.room);
    const isLive = Boolean(scan);
    const liveSrc = scan ? scan.sourcesById[obs.id] : undefined;
    const pilesHere = scan ? near(scan.dropped, obs.x, obs.y, 2) : [];
    const storesHere = scan ? near(scan.stores, obs.x, obs.y, 2) : [];
    const buffered =
      pilesHere.reduce((s, p) => s + p.amount, 0) + storesHere.reduce((s, st) => s + st.store[RESOURCE_ENERGY], 0);
    const ctrl = obs.controllerNodeId ? nodes[obs.controllerNodeId] : undefined;
    const isReserved = Boolean(ctrl && ctrl.reservedUntil && ctrl.reservedUntil > Game.time);
    const sourceCapEt = ctrl?.owned || isReserved ? 10 : obs.energyCapacity === 1500 ? 5 : ctrl && !ctrl.owned ? 5 : 10;
    const node: WorldNode = {
      id: obs.id,
      kind: "source",
      room: obs.room,
      x: obs.x,
      y: obs.y,
      spots: obs.spots,
      edges: {},
      bufferedEnergy: buffered,
      live: isLive,
      controllerNodeId: obs.controllerNodeId,
      sourceCapEt,
      source: liveSrc,
      piles: pilesHere,
      stores: storesHere,
      link: scan ? findLink(scan.links, obs.x, obs.y, 2) : undefined
    };
    nodes[obs.id] = node;
    sourceNodes.push(node);
  }

  // 5b. Instantiate any free-standing home-room link as a mid-path relay node
  //     (haulers from converging remote corridors drop straight in!).
  const attachedLinkIds = new Set<string>();
  if (spawnNode?.link) attachedLinkIds.add(spawnNode.link.id);
  if (controllerNode?.link) attachedLinkIds.add(controllerNode.link.id);
  for (const s of sourceNodes) if (s.link) attachedLinkIds.add(s.link.id);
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
      link: lk
    };
    nodes[rn.id] = rn;
    relayNodes.push(rn);
  }

  let mineralNode: WorldNode | null = null;
  const extractor = myStructures.find(
    (s): s is StructureExtractor => s.structureType === STRUCTURE_EXTRACTOR && isActive(s)
  );
  const mineral = extractor?.pos.lookFor(LOOK_MINERALS)[0];
  if (extractor && mineral && homeScan.terrain) {
    mineralNode = {
      id: `mineral:${mineral.id}`,
      kind: "mineral",
      room: room.name,
      x: mineral.pos.x,
      y: mineral.pos.y,
      spots: countSpots(homeScan.terrain, mineral.pos.x, mineral.pos.y),
      edges: {},
      bufferedEnergy: 0,
      live: true,
      mineral,
      extractor
    };
    nodes[mineralNode.id] = mineralNode;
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
      bufferedEnergy: 0,
      live: true,
      terminal: desk
    };
    nodes[terminalNode.id] = terminalNode;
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
      nodes[labNode.id] = labNode;
    }
  }

  // 6. Wire edges between spawnNode, controllerNode, and EVERY source/controller node.
  //    (Same-room edges use cached Dijkstra; cross-room edges use world-tile distance.)
  const roadPositions = homeScan.roadPositions;
  const roadSig = homeScan.roadSig;
  const { obstaclePositions, obsSig } = getRoomObstacles(homeScan);
  const measureRoad = (a: WorldNode, b: WorldNode, edge: NodeEdge): NodeEdge => {
    if (a.id === b.id) return edge;
    if (a.room !== room.name || b.room !== room.name) {
      if (a.room === b.room) return edge;
      // Cross-room road check for visible adjacent rooms (enables remote roadHaul 2C:1M!).
      const fromScan = cache.rooms.get(a.room);
      const toScan = cache.rooms.get(b.room);
      if (!fromScan || !toScan) return edge;
      if (fromScan.roadPositions.size === 0 && toScan.roadPositions.size === 0) return edge;
      const fromGoal = roadGoal(a);
      const toGoal = roadGoal(b);
      const crossKey = `${a.room}:${fromGoal.x},${fromGoal.y}>${b.room}:${toGoal.x},${toGoal.y}`;
      let geom = crossRoadGeomCache.get(crossKey);
      if (geom === undefined) {
        const walked = walkTiles(
          terrainOf,
          { room: a.room, x: fromGoal.x, y: fromGoal.y },
          { room: b.room, x: toGoal.x, y: toGoal.y },
          1
        );
        if (!walked) {
          crossRoadGeomCache.set(crossKey, null);
          return edge;
        }
        const byRoom = new Map<string, number[]>();
        let swamps = 0;
        let total = 0;
        for (const t of walked) {
          if (t.room === b.room && Math.max(Math.abs(t.x - toGoal.x), Math.abs(t.y - toGoal.y)) <= 1) continue;
          let list = byRoom.get(t.room);
          if (!list) {
            list = [];
            byRoom.set(t.room, list);
          }
          list.push(t.x * 50 + t.y);
          total++;
          const terrain = terrainOf(t.room);
          if (terrain && terrain(t.x, t.y) === TERRAIN_MASK_SWAMP) swamps++;
        }
        const rooms: RoomRoadTiles[] = [];
        for (const [rn, tiles] of byRoom) rooms.push({ room: rn, tiles });
        geom = {
          rooms,
          swamps,
          total,
          roadSigs: rooms.map(() => ""),
          edgeSteps: -1,
          roaded: false,
          roadCoverage: 0,
          swampTiles: 0
        };
        crossRoadGeomCache.set(crossKey, geom);
      }
      if (geom === null) return edge;
      if (geom.total === 0) return { ...edge, roaded: false, roadCoverage: 0, swampTiles: 0 };
      let sigChanged = false;
      let paved = 0;
      for (let i = 0; i < geom.rooms.length; i++) {
        const scan = cache.rooms.get(geom.rooms[i].room);
        if (!scan) return edge;
        paved += scan.roadPositions.size;
        if (geom.roadSigs[i] !== scan.roadSig) sigChanged = true;
      }
      if (paved === 0) return edge;
      if (sigChanged) {
        let hits = 0;
        for (let i = 0; i < geom.rooms.length; i++) {
          const g = geom.rooms[i];
          const scan = cache.rooms.get(g.room)!;
          const roads = scan.roadPositions;
          for (const t of g.tiles) if (roads.has(t)) hits++;
          geom.roadSigs[i] = scan.roadSig;
        }
        const coverage = hits / geom.total;
        geom.edgeSteps = edge.steps;
        geom.roaded = coverage >= 0.8;
        geom.roadCoverage = coverage;
        geom.swampTiles = Math.round((geom.swamps / geom.total) * edge.steps);
      } else if (geom.edgeSteps !== edge.steps) {
        geom.edgeSteps = edge.steps;
        geom.swampTiles = Math.round((geom.swamps / geom.total) * edge.steps);
      }
      return {
        ...edge,
        roaded: geom.roaded,
        roadCoverage: geom.roadCoverage,
        swampTiles: geom.swampTiles
      };
    }
    if (roadPositions.size === 0) return edge;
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
      for (const t of tiles) {
        if (roadPositions.has(t)) hits++;
        if (terrain && terrain(Math.floor(t / 50), t % 50) === TERRAIN_MASK_SWAMP) swamps++;
      }
      const coverage = tiles.length === 0 ? 0 : hits / tiles.length;
      entry = {
        obsSig,
        roadSig,
        tiles,
        swamps,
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
      roaded: entry.roaded,
      roadCoverage: entry.roadCoverage,
      swampTiles: entry.swampTiles
    };
  };

  const keyTargets: WorldNode[] = [];
  if (spawnNode) keyTargets.push(spawnNode);
  if (controllerNode) keyTargets.push(controllerNode);
  keyTargets.push(...relayNodes);
  const connect = (a: WorldNode, b: WorldNode): void => {
    const edge = edgeBetween(a, b, reachOf(b.kind), topo);
    if (edge) a.edges[b.id] = measureRoad(a, b, edge);
  };
  for (const n of Object.values(nodes)) {
    for (const t of keyTargets) {
      connect(n, t);
      connect(t, n);
    }
    if (n.kind === "source" && n.controllerNodeId && nodes[n.controllerNodeId]) connect(n, nodes[n.controllerNodeId]);
  }

  if (mineralNode && terminalNode) connect(mineralNode, terminalNode);

  // What the spawn's creeps cannot walk to is not part of this room's graph.
  if (spawnNode) {
    const cutOff = (n: WorldNode): boolean => n !== spawnNode && n !== controllerNode && !n.edges[spawnNode!.id];
    for (const list of [sourceNodes, controllerNodes, relayNodes]) {
      for (const n of list.filter(cutOff)) {
        list.splice(list.indexOf(n), 1);
        delete nodes[n.id];
        delete spawnNode.edges[n.id];
      }
    }
  }

  if (mineralNode && spawnNode && !mineralNode.edges[spawnNode.id]) {
    delete nodes[mineralNode.id];
    delete spawnNode.edges[mineralNode.id];
    mineralNode = null;
  }

  if (labNode && !(spawnNode && labNode.edges[spawnNode.id])) {
    delete nodes[labNode.id];
    labNode = null;
  }

  if (spawnNode) {
    const walks: Record<string, Record<string, number>> = {};
    for (const s of spawns) {
      const from =
        s === primarySpawn ? spawnNode : { id: `spawnat:${s.name}`, room: room.name, x: s.pos.x, y: s.pos.y };
      const steps: Record<string, number> = {};
      for (const n of Object.values(nodes)) {
        const edge = edgeBetween(from, n, reachOf(n.kind), topo);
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
  const creeps = (cache.creepsByRoom.get(room.name) ?? EMPTY_ITEMS).slice();

  // Home sites first, then those in the remote rooms we mine.
  const openSites = getRoomSites(homeScan).slice();
  const remoteRooms = new Set(sourceNodes.map(s => s.room).filter(r => r !== room.name));
  for (const name of Array.from(remoteRooms)) {
    const remoteScan = cache.rooms.get(name);
    if (remoteScan) openSites.push(...getRoomSites(remoteScan));
  }
  const sitesById: Record<string, ConstructionSite> = {};
  for (const site of openSites) sitesById[site.id] = site;

  const built: Partial<Record<StructureConstant, number>> = {};
  for (const s of allStructures) built[s.structureType] = (built[s.structureType] ?? 0) + 1;
  const labPositions = myStructures
    .filter(s => s.structureType === STRUCTURE_LAB)
    .map(s => ({ x: s.pos.x, y: s.pos.y }));
  const terminal = myStructures.find(s => s.structureType === STRUCTURE_TERMINAL);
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

  const repairCeiling = creeps.some(c => c.memory.job === `repair:${room.name}`) ? 0.95 : 0.5;
  const damagedRoads: (StructureRoad | StructureContainer)[] = [];
  const collectDamagedRoads = (structures: Structure[], includeContainers: boolean): void => {
    for (const s of structures) {
      if (
        (s.structureType === STRUCTURE_ROAD || (includeContainers && s.structureType === STRUCTURE_CONTAINER)) &&
        s.hits < s.hitsMax * repairCeiling
      ) {
        damagedRoads.push(s as StructureRoad | StructureContainer);
      }
    }
  };
  collectDamagedRoads(allStructures, true);
  for (const name of Array.from(remoteRooms)) {
    const remoteScan = cache.rooms.get(name);
    if (remoteScan) collectDamagedRoads(remoteScan.allStructures, false);
  }
  damagedRoads.sort((a, b) => a.hits / a.hitsMax - b.hits / b.hitsMax);

  return {
    tick: Game.time,
    roomName: room.name,
    miningRoomOf: miningOwners(sourceNodes, cache),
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
    ...(terminalNode ? { market: marketFor(room.name) } : {}),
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
    damagedRoads
  };
}

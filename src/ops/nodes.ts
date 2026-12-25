/**
 * src/ops/nodes.ts — the ONE Game.* reader for the Nodes & Ops bot.
 *
 * Compresses the room into graph nodes (spawn/hub, sources, controller) with
 * real terrain-BFS edge distances (cached per room) and attaches the live game
 * objects directly to each node so ops never have to fish through Game.*.
 */
import type { ObservedNode, ObservedRoom, Raid } from "./ambient";
import { Land, sponsorColonies } from "./colonies";
import { Flood, Place, TerrainOf, closeRooms, closedKey, isClosed } from "./paths";
import { corridorTiles, roadGoal } from "./sites";
import { nearer } from "./stock";
import { Colony, NodeEdge, NodeGraph, Refill, WorldNode } from "./types";

interface CachedRoomTopology {
  spots: Record<string, number>;
  edges: Record<string, Record<string, NodeEdge>>;
}

const topologyCache = new Map<string, CachedRoomTopology>();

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

const masks = new Map<string, Uint8Array>();

/** Reads a room's terrain once: a walk asks for the same tiles thousands of times. */
const terrainOf: TerrainOf = name => {
  if (isClosed(name)) return undefined;
  let mask = masks.get(name);
  if (!mask) {
    try {
      const terrain = Game.map.getRoomTerrain(name);
      if (!terrain) return undefined;
      mask = new Uint8Array(2500);
      for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) mask[x * 50 + y] = terrain.get(x, y);
      masks.set(name, mask);
    } catch {
      return undefined;
    }
  }
  const known = mask;
  return (x, y) => known[x * 50 + y];
};

const FLOODS_KEPT = 8;
const floods = new Map<string, Flood>();

/** Walks from one place share a flood; only the last few places asked about keep theirs. */
function walkFrom(from: Place, to: Place, range: number): { dist: number; steps: number } | null {
  const key = `${from.room}:${from.x},${from.y}`;
  const flood = floods.get(key) ?? new Flood(terrainOf, from);
  floods.delete(key);
  floods.set(key, flood);
  if (floods.size > FLOODS_KEPT) floods.delete(floods.keys().next().value as string);
  return flood.walk(to, range);
}

/** How close a creep must get to use a node: a controller is worked from 3 away. */
const reachOf = (kind: string): number => (kind === "controller" ? 3 : 1);

function edgeTo(from: Place, to: Place & { id: string }, range: number): NodeEdge | null {
  const path = walkFrom(from, to, range);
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
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (Math.max(Math.abs(item.pos.x - x), Math.abs(item.pos.y - y)) <= r) {
      out.push(item);
    }
  }
  return out.length === 0 ? EMPTY_ITEMS : out;
}

const roadPathCache = new Map<string, number[]>();

interface Roads {
  tiles: Set<number>;
  /** Differs whenever the tiles do. */
  stamp: string;
}

let roadsTick = -1;
const roadsSeen = new Map<string, Roads | null>();

/** The standing roads of a visible room, read once a tick. */
function roadsOf(name: string): Roads | null {
  if (roadsTick !== Game.time) {
    roadsTick = Game.time;
    roadsSeen.clear();
  }
  let roads = roadsSeen.get(name);
  if (roads === undefined) {
    const room = Game.rooms[name];
    roads = null;
    if (room) {
      const tiles = new Set<number>();
      let sum = 0;
      for (const s of room.find(FIND_STRUCTURES)) {
        if (s.structureType !== STRUCTURE_ROAD) continue;
        const tile = s.pos.x * 50 + s.pos.y;
        tiles.add(tile);
        sum += tile * tile * tile;
      }
      roads = { tiles, stamp: `${tiles.size}:${sum}` };
    }
    roadsSeen.set(name, roads);
  }
  return roads;
}

/** Edges with their road cover, measured again only when the roads, the obstacles or the road ends change. */
const measured = new Map<string, { roads: string; edge: NodeEdge | null }>();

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
  const touches = (x: number, y: number, p: RoomPosition): boolean => Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) === 1;
  const offsets = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [-1, 0], [1, 0], [0, 1]];
  for (const type of [STRUCTURE_STORAGE, STRUCTURE_CONTAINER]) {
    for (const [dx, dy] of offsets) {
      const x = spawn.pos.x + dx;
      const y = spawn.pos.y + dy;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL || !touches(x, y, link.pos)) continue;
      const blocked = structures.some(
        s => s.pos.x === x && s.pos.y === y && s.structureType !== STRUCTURE_CONTAINER && s.structureType !== STRUCTURE_ROAD
      );
      if (!blocked && stores.some(s => s.structureType === type && touches(x, y, s.pos))) return { x, y };
    }
  }
  return undefined;
}

const spawnWalks = new Map<string, number | null>();

/** Walking distance from a spawn to a source, or null when no walk reaches it. Cached: terrain never changes. */
function spawnWalk(from: Place, to: Place & { id: string; kind: string }): number | null {
  const key = `${from.room}:${from.x},${from.y}>${to.id}`;
  let dist = spawnWalks.get(key);
  if (dist === undefined) {
    dist = walkFrom(from, to, reachOf(to.kind))?.dist ?? null;
    spawnWalks.set(key, dist);
  }
  return dist;
}

const isActive = (s: Structure): boolean => typeof s.isActive !== "function" || s.isActive();

/** Which owned room mines each source. A source in an owned room that has a spawn is that room's own.
 * A source in a room being settled is mined by the room settling it.
 * Any other source goes to the owned spawn with the cheapest walk to it (walkPath, through room exits).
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
    for (const s of spawnsAt) {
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
/** Keepers and strongholds stay; another player's room may be given up. */
const CLOSED_FOR_GOOD = 1e9;
const CLOSED_BY_PLAYER = 20000;
/** Exits a scout goes out from an owned room, and how old a look may get. */
const SCOUT_REACH = 2;
const LOOK_AGAIN = 5000;
/** How long a scout may take to a room before it is given up, and until the next one tries. */
const SCOUT_PATIENCE = 500;
const TRY_AGAIN = 2000;

const roomFacts = (): Record<string, ObservedRoom> => Memory.opsRooms ?? (Memory.opsRooms = {});

function raidOn(room: string): Raid | undefined {
  const raid = roomFacts()[room]?.raid;
  return raid && raid.until > Game.time ? raid : undefined;
}

function hostilesIn(room: Room): Creep[] {
  return room.find(FIND_HOSTILE_CREEPS).filter(c => c.owner.username !== KEEPER);
}

function readRaid(hostiles: Creep[]): Raid | undefined {
  const armed = hostiles.filter(c => [ATTACK, RANGED_ATTACK, HEAL].some(p => c.getActiveBodyparts(p) > 0));
  if (armed.length === 0) return undefined;
  const sum = (of: (c: Creep) => number): number => armed.reduce((n, c) => n + of(c), 0);
  return {
    until: Game.time + Math.max(...armed.map(c => c.ticksToLive ?? CREEP_LIFE_TIME)),
    hits: sum(c => c.hits),
    shots: sum(c => c.getActiveBodyparts(RANGED_ATTACK) * RANGED_ATTACK_POWER),
    heal: sum(c => c.getActiveBodyparts(HEAL) * HEAL_POWER),
    npc: armed.every(c => c.owner.username === INVADER)
  };
}

function lookAt(room: Room): void {
  const rooms = roomFacts();
  const held = room
    .find(FIND_STRUCTURES)
    .some(
      s =>
        s.structureType === STRUCTURE_KEEPER_LAIR || (s.structureType === STRUCTURE_INVADER_CORE && (s.level ?? 0) > 0)
    );
  const theirs = Boolean(room.controller?.owner && !room.controller.my);
  rooms[room.name] = {
    seen: Game.time,
    closedUntil: held ? Game.time + CLOSED_FOR_GOOD : theirs ? Game.time + CLOSED_BY_PLAYER : undefined,
    raid: readRaid(hostilesIn(room))
  };
}

/** Closed rooms count as unwalkable, so every walk measured across one is measured again. */
function shutRooms(): void {
  const rooms = roomFacts();
  if (!closeRooms(Object.keys(rooms).filter(r => (rooms[r].closedUntil ?? 0) > Game.time))) return;
  for (const cache of [topologyCache, floods, pathCache, spawnWalks, measured]) cache.clear();
}

const reaches = new Map<string, string[]>();

/** Rooms a scout from `home` can walk to, nearest first. */
function scoutReach(home: Place): string[] {
  const status = (room: string): string => Game.map.getRoomStatus(room).status;
  const found = new Set([home.room]);
  let edge = [home.room];
  for (let hop = 0; hop < SCOUT_REACH; hop++) {
    const next = new Set<string>();
    for (const r of edge) for (const exit of Object.values(Game.map.describeExits(r) ?? {})) next.add(exit as string);
    edge = [...next].filter(r => !found.has(r) && !isClosed(r) && status(r) === status(home.room));
    edge.forEach(r => found.add(r));
  }
  found.delete(home.room);
  return [...found].filter(room => walkFrom(home, { room, x: 25, y: 25 }, 23) !== null);
}

function roomsToSee(home: Place): string[] {
  const rooms = roomFacts();
  for (const c of Object.values(Game.creeps)) {
    const { look } = c.memory;
    if (look && rooms[look]?.scout !== c.name) rooms[look] = { ...rooms[look], scout: c.name, tried: Game.time };
  }
  const key = `${home.room}:${home.x},${home.y}|${closedKey()}`;
  let reach = reaches.get(key);
  if (!reach) reaches.set(key, (reach = scoutReach(home)));
  return reach.filter(name => {
    if (Game.rooms[name]) return false;
    const { seen, scout, tried } = rooms[name] ?? {};
    if (seen !== undefined && Game.time - seen < LOOK_AGAIN) return false;
    if (tried === undefined || Game.time - tried >= TRY_AGAIN) return true;
    return Game.time - tried < SCOUT_PATIENCE && Game.creeps[scout ?? ""]?.memory.look === name;
  });
}

/** What every owned room must agree on, read once a tick. */
interface Realm {
  tick: number;
  /** One spawn of each owned room that has one. */
  hubs: Place[];
  miningRoomOf: Record<string, string>;
  /** By the owned room that settles it. */
  colonies: Record<string, Colony>;
}

let realm: Realm | null = null;

function readRealm(worldCache: Record<string, ObservedNode>): Realm {
  if (realm?.tick === Game.time) return realm;
  const hubs: Place[] = [];
  let owned = 0;
  for (const name of Object.keys(Game.rooms)) {
    const r = Game.rooms[name];
    if (!r.controller?.my) continue;
    owned++;
    const spawn = r.find(FIND_MY_SPAWNS).find(isActive);
    if (spawn) hubs.push({ room: name, x: spawn.pos.x, y: spawn.pos.y });
  }
  const known = Object.values(worldCache);
  const sources = known.filter(o => o.kind === "source");
  const lands: Land[] = known
    .filter(o => o.kind === "controller" && !o.taken && !hubs.some(h => h.room === o.room))
    .filter(o => o.owned || !raidOn(o.room))
    .map(o => ({
      room: o.room,
      controllerNodeId: o.id,
      sources: sources.filter(s => s.controllerNodeId === o.id).length,
      owned: Boolean(o.owned)
    }));
  const underway: Record<string, string> = {};
  for (const c of Object.values(Game.creeps)) {
    if (c.memory.job?.startsWith("claim:") && c.memory.opRoom) underway[c.memory.job.slice(6)] = c.memory.opRoom;
  }
  const sponsored = sponsorColonies(
    hubs.map(h => ({ room: h.room, budget: Game.rooms[h.room].energyCapacityAvailable })),
    lands,
    Memory.claimRooms === false ? 0 : Game.gcl.level - owned,
    (home, land) => {
      const from = hubs.find(h => h.room === home);
      return from ? spawnWalk(from, worldCache[land.controllerNodeId]) : null;
    },
    underway
  );
  const colonies: Record<string, Colony> = {};
  for (const home of Object.keys(sponsored)) {
    const { room, controllerNodeId, owned: ours } = sponsored[home];
    const site = Game.rooms[room]
      ?.find(FIND_MY_CONSTRUCTION_SITES)
      .find(s => s.structureType === STRUCTURE_SPAWN);
    colonies[home] = { room, controllerNodeId, owned: ours, site };
  }
  const miningRoomOf = miningOwners(sources, hubs, s =>
    Boolean(isClosed(s.room) || (s.controllerNodeId && worldCache[s.controllerNodeId]?.taken))
  );
  for (const home of Object.keys(colonies)) {
    const { room, owned: ours } = colonies[home];
    for (const s of sources) if (ours && s.room === room) miningRoomOf[s.id] = home;
  }
  realm = { tick: Game.time, hubs, miningRoomOf, colonies };
  return realm;
}

/** The owned room a creep works for. Whoever works a source works for the room that mines it, and
 * whoever built a room's spawn stays there, so a new room starts with the crew that settled it. */
function homeOf(c: Creep, { hubs, miningRoomOf }: Realm): string {
  const source = /^(?:mine|work|haul|roadHaul):(src:[^-]+)/.exec(c.memory.job ?? "")?.[1];
  const miner = source && miningRoomOf[source];
  if (miner) return miner;
  const site = /^build:([^:]+):/.exec(c.memory.job ?? "")?.[1];
  if (site && hubs.some(h => h.room === site)) return site;
  const { opRoom } = c.memory;
  return opRoom && hubs.some(h => h.room === opRoom) ? opRoom : c.room.name;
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

const myName = (): string | undefined => Object.values(Game.spawns)[0]?.owner.username;

export function buildNodeGraph(room: Room): NodeGraph {
  const worldCache = Memory.opsWorld ?? (Memory.opsWorld = {});

  // 1. Refresh Memory.opsWorld from EVERY currently visible room, once a tick.
  const fresh = realm?.tick === Game.time;
  if (!fresh) {
    Object.values(Game.rooms).forEach(lookAt);
    shutRooms();
  }
  for (const rName of fresh ? [] : Object.keys(Game.rooms)) {
    const r = Game.rooms[rName];
    const terrain = Game.map.getRoomTerrain(rName);
    const ctrl = r.controller ?? null;
    const ctrlId = ctrl ? `ctrl:${ctrl.id}` : undefined;
    if (ctrl && ctrlId) {
      const reservedUntil =
        ctrl.reservation && ctrl.reservation.ticksToEnd > 0
          ? Game.time + ctrl.reservation.ticksToEnd
          : undefined;
      const existingCtrl = worldCache[ctrlId];
      worldCache[ctrlId] = {
        id: ctrlId,
        kind: "controller",
        room: rName,
        x: ctrl.pos.x,
        y: ctrl.pos.y,
        spots: existingCtrl ? existingCtrl.spots : countSpots(terrain, ctrl.pos.x, ctrl.pos.y),
        owned: Boolean(ctrl.my),
        taken: Boolean((ctrl.owner && !ctrl.my) || (ctrl.reservation && ctrl.reservation.username !== myName())),
        reservedUntil
      };
    }
    const srcs = r.find(FIND_SOURCES);
    for (const src of srcs) {
      const srcId = `src:${src.id}`;
      const existingSrc = worldCache[srcId];
      worldCache[srcId] = {
        id: srcId,
        kind: "source",
        room: rName,
        x: src.pos.x,
        y: src.pos.y,
        spots: existingSrc ? existingSrc.spots : countSpots(terrain, src.pos.x, src.pos.y),
        controllerNodeId: ctrlId,
        energyCapacity: src.energyCapacity
      };
    }
  }

  // 2. Gather live objects for the anchor (owned) room.
  const spawns = room.find(FIND_MY_SPAWNS).filter(isActive);
  const sources = room.find(FIND_SOURCES);
  const controller = room.controller ?? null;
  const myStructures = room.find(FIND_MY_STRUCTURES);
  const allStructures = room.find(FIND_STRUCTURES);
  const dropped = room.find(FIND_DROPPED_RESOURCES, {
    filter: r => r.resourceType === RESOURCE_ENERGY && r.amount > 0
  }) as Resource<RESOURCE_ENERGY>[];
  const containers = allStructures.filter(s => s.structureType === STRUCTURE_CONTAINER) as StructureContainer[];
  const storages = myStructures.filter(s => s.structureType === STRUCTURE_STORAGE) as StructureStorage[];
  const links = myStructures.filter(s => s.structureType === STRUCTURE_LINK && isActive(s)) as StructureLink[];
  const stores: (StructureContainer | StructureStorage)[] = [...containers, ...storages];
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

  // Per-visible-room live structure/drop caches so ops in any room receive live handles.
  const roomDrops: Record<string, Resource<RESOURCE_ENERGY>[]> = { [room.name]: dropped };
  const roomStores: Record<string, (StructureContainer | StructureStorage)[]> = { [room.name]: stores };
  const roomLinks: Record<string, StructureLink[]> = { [room.name]: links };
  const roomSources: Record<string, Record<string, Source>> = {};
  const roomControllers: Record<string, StructureController> = {};
  for (const rName of Object.keys(Game.rooms)) {
    const r = Game.rooms[rName];
    if (rName !== room.name) {
      roomDrops[rName] = r.find(FIND_DROPPED_RESOURCES, {
        filter: d => d.resourceType === RESOURCE_ENERGY && d.amount > 0
      }) as Resource<RESOURCE_ENERGY>[];
      const all = r.find(FIND_STRUCTURES);
      const mine = r.find(FIND_MY_STRUCTURES);
      roomStores[rName] = [
        ...(all.filter(s => s.structureType === STRUCTURE_CONTAINER) as StructureContainer[]),
        ...(mine.filter(s => s.structureType === STRUCTURE_STORAGE) as StructureStorage[])
      ];
      roomLinks[rName] = mine.filter(s => s.structureType === STRUCTURE_LINK && isActive(s)) as StructureLink[];
    }
    const map: Record<string, Source> = {};
    for (const s of r.find(FIND_SOURCES)) map[`src:${s.id}`] = s;
    roomSources[rName] = map;
    if (r.controller) roomControllers[rName] = r.controller;
  }

  // 3. Instantiate spawnNode.
  let spawnNode: WorldNode | null = null;
  if (primarySpawn && spawnNodeId) {
    const ctrlPos = controller?.pos ?? null;
    const pilesHere = nearer(near(dropped, primarySpawn.pos.x, primarySpawn.pos.y, 4), primarySpawn.pos, ctrlPos, true);
    const storesHere = nearer(near(stores, primarySpawn.pos.x, primarySpawn.pos.y, 4), primarySpawn.pos, ctrlPos, true);
    const buffered =
      pilesHere.reduce((s, p) => s + p.amount, 0) +
      storesHere.reduce((s, st) => s + st.store[RESOURCE_ENERGY], 0);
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
    const isLive = Boolean(Game.rooms[obs.room]);
    const liveCtrl = isLive ? roomControllers[obs.room] : undefined;
    const here = { x: obs.x, y: obs.y, roomName: obs.room };
    const pilesHere = isLive ? nearer(near(roomDrops[obs.room] ?? [], obs.x, obs.y, 3), here, hub, false) : [];
    const storesHere = isLive ? nearer(near(roomStores[obs.room] ?? [], obs.x, obs.y, 3), here, hub, false) : [];
    const buffered =
      pilesHere.reduce((s, p) => s + p.amount, 0) +
      storesHere.reduce((s, st) => s + st.store[RESOURCE_ENERGY], 0);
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
      link: isLive ? findLink(roomLinks[obs.room] ?? [], obs.x, obs.y, 3) : undefined
    };
    nodes[obs.id] = node;
    controllerNodes.push(node);
    if (obs.id === ctrlNodeId) controllerNode = node;
  }

  // 5. Instantiate ALL known sourceNodes (owned and unowned alike!).
  const sourceNodes: WorldNode[] = [];
  for (const obs of Object.values(worldCache)) {
    if (obs.kind !== "source") continue;
    const isLive = Boolean(Game.rooms[obs.room]);
    const liveSrc = isLive ? roomSources[obs.room]?.[obs.id] : undefined;
    const pilesHere = isLive ? near(roomDrops[obs.room] ?? [], obs.x, obs.y, 2) : [];
    const storesHere = isLive ? near(roomStores[obs.room] ?? [], obs.x, obs.y, 2) : [];
    const buffered =
      pilesHere.reduce((s, p) => s + p.amount, 0) +
      storesHere.reduce((s, st) => s + st.store[RESOURCE_ENERGY], 0);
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
      link: isLive ? findLink(roomLinks[obs.room] ?? [], obs.x, obs.y, 2) : undefined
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

  // 6. Wire edges between spawnNode, controllerNode, and EVERY source/controller node.
  //    (Same-room edges use cached Dijkstra; cross-room edges use world-tile distance.)
  const roadPositions = roadsOf(room.name)?.tiles ?? new Set<number>();
  const getRoomRoads = (rn: string): Set<number> | null => roadsOf(rn)?.tiles ?? null;
  const countLineRoads = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    roads: Set<number>,
    stopAdj: boolean
  ): { hits: number; total: number } => {
    let cx = x0;
    let cy = y0;
    let hits = 0;
    let total = 0;
    const maxSteps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    for (let step = 1; step < maxSteps; step++) {
      cx += Math.sign(x1 - cx);
      cy += Math.sign(y1 - cy);
      if (stopAdj && Math.max(Math.abs(cx - x1), Math.abs(cy - y1)) <= 1) break;
      total++;
      if (roads.has(cx * 50 + cy)) hits++;
    }
    return { hits, total };
  };
  const obstaclePositions = new Set<number>();
  let obsSum = 0;
  for (const s of allStructures) {
    if (s.structureType === STRUCTURE_ROAD || s.structureType === STRUCTURE_CONTAINER || s.structureType === STRUCTURE_RAMPART) continue;
    const key = s.pos.x * 50 + s.pos.y;
    obstaclePositions.add(key);
    obsSum += key;
  }
  const obsSig = `${obstaclePositions.size}:${obsSum}`;
  const measureRoad = (a: WorldNode, b: WorldNode, edge: NodeEdge): NodeEdge => {
    if (a.id === b.id) return edge;
    if (a.room !== room.name || b.room !== room.name) {
      // Cross-room road check for visible adjacent rooms (enables remote roadHaul 2C:1M!).
      const fromRoom = Game.rooms[a.room];
      const toRoom = Game.rooms[b.room];
      if (!fromRoom || !toRoom) return edge;
      const fromRoads = getRoomRoads(a.room);
      const toRoads = getRoomRoads(b.room);
      if (!fromRoads || !toRoads || (fromRoads.size === 0 && toRoads.size === 0)) return edge;
      const exitDirA = fromRoom.findExitTo(b.room);
      const exitDirB = toRoom.findExitTo(a.room);
      if (exitDirA === ERR_NO_PATH || exitDirA === ERR_INVALID_ARGS) return edge;
      if (exitDirB === ERR_NO_PATH || exitDirB === ERR_INVALID_ARGS) return edge;
      const exitA = new RoomPosition(a.x, a.y, a.room).findClosestByRange(exitDirA);
      const exitB = new RoomPosition(b.x, b.y, b.room).findClosestByRange(exitDirB);
      if (!exitA || !exitB) return edge;
      const legA = countLineRoads(a.x, a.y, exitA.x, exitA.y, fromRoads, false);
      const legB = countLineRoads(exitB.x, exitB.y, b.x, b.y, toRoads, true);
      const total = legA.total + legB.total;
      if (total === 0) return { ...edge, roaded: false, roadCoverage: 0 };
      const cov = (legA.hits + legB.hits) / total;
      return { ...edge, roaded: cov >= 0.8, roadCoverage: cov };
    }
    if (roadPositions.size === 0) return edge;
    const start = roadGoal(a);
    const goal = roadGoal(b);
    const key = `${room.name}:${start.x},${start.y}->${goal.x},${goal.y}|${obsSig}|${roadPositions.size}`;
    let tiles = roadPathCache.get(key);
    if (!tiles) {
      tiles = corridorTiles(room.name, start, goal, obstaclePositions)
        .filter(t => Math.max(Math.abs(t.x - goal.x), Math.abs(t.y - goal.y)) > 1)
        .map(t => t.x * 50 + t.y);
      roadPathCache.set(key, tiles);
    }
    if (tiles.length === 0) return { ...edge, roaded: false, roadCoverage: 0 };
    let hits = 0;
    for (let i = 0; i < tiles.length; i++) {
      if (roadPositions.has(tiles[i])) hits++;
    }
    const cov = hits / tiles.length;
    return { ...edge, roaded: cov >= 0.8, roadCoverage: cov };
  };

  const keyTargets: WorldNode[] = [];
  if (spawnNode) keyTargets.push(spawnNode);
  if (controllerNode) keyTargets.push(controllerNode);
  keyTargets.push(...relayNodes);
  const connect = (a: WorldNode, b: WorldNode): void => {
    const key = `${a.id}>${b.id}`;
    const start = roadGoal(a);
    const goal = roadGoal(b);
    const ends = `${a.x},${a.y},${b.x},${b.y}|${start.x},${start.y},${goal.x},${goal.y}`;
    const roads = `${roadsOf(a.room)?.stamp ?? ""}|${roadsOf(b.room)?.stamp ?? ""}|${room.name}:${obsSig}|${ends}`;
    let known = measured.get(key);
    if (!known || known.roads !== roads) {
      const edge = edgeBetween(a, b, reachOf(b.kind), topo);
      known = { roads, edge: edge && measureRoad(a, b, edge) };
      measured.set(key, known);
    }
    if (known.edge) a.edges[b.id] = known.edge;
  };
  for (const n of Object.values(nodes)) {
    for (const t of keyTargets) {
      connect(n, t);
      connect(t, n);
    }
    if (n.kind === "source" && n.controllerNodeId && nodes[n.controllerNodeId]) connect(n, nodes[n.controllerNodeId]);
  }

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

  if (spawnNode) {
    const walks: Record<string, Record<string, number>> = {};
    for (const s of spawns) {
      const from = s === primarySpawn ? spawnNode : { id: `spawnat:${s.name}`, room: room.name, x: s.pos.x, y: s.pos.y };
      const steps: Record<string, number> = {};
      for (const n of Object.values(nodes)) {
        const edge = edgeBetween(from, n, reachOf(n.kind), topo);
        if (edge) steps[n.id] = edge.dist;
      }
      walks[s.name] = steps;
    }
    spawnNode.walks = walks;
  }

  // 7. Collect all creeps operating for this spawn (regardless of which room they currently stand in!).
  const realmNow = readRealm(worldCache);
  const colony = realmNow.colonies[room.name];
  const creeps: Creep[] = [];
  for (const name of Object.keys(Game.creeps)) {
    const c = Game.creeps[name];
    if (homeOf(c, realmNow) === room.name) creeps.push(c);
  }

  const ours = new Set(mineableIn(sourceNodes, realmNow.miningRoomOf, room.name).map(s => s.room));
  ours.add(room.name);
  if (colony) ours.add(colony.room);
  const raids: Record<string, Raid> = {};
  for (const name of ours) {
    const raid = raidOn(name);
    if (raid) raids[name] = raid;
  }
  const hostiles: Record<string, Creep[]> = {};
  for (const name of Object.keys(Game.rooms)) hostiles[name] = hostilesIn(Game.rooms[name]);

  // Home sites first, then those in the remote rooms we mine.
  const openSites = room.find(FIND_MY_CONSTRUCTION_SITES);
  const remoteRooms = new Set(sourceNodes.map(s => s.room).filter(r => r !== room.name));
  const observed = Object.values(worldCache).filter(o => o.kind === "source");
  for (const name of Array.from(remoteRooms)) {
    const sites = Game.rooms[name]?.find(FIND_MY_CONSTRUCTION_SITES) ?? [];
    openSites.push(
      ...sites.filter(s => s.structureType !== STRUCTURE_SPAWN && builderOf(s, observed, realmNow) === room.name)
    );
  }
  const sitesById: Record<string, ConstructionSite> = {};
  for (const site of openSites) sitesById[site.id] = site;

  const built: Partial<Record<StructureConstant, number>> = {};
  for (const s of allStructures) built[s.structureType] = (built[s.structureType] ?? 0) + 1;
  const hasStorage = myStructures.some(s => s.structureType === STRUCTURE_STORAGE);
  const containerPositions = new Set<number>();
  for (const c of containers) containerPositions.add(c.pos.x * 50 + c.pos.y);
  const occupiedPositions = new Set<number>();
  for (const s of allStructures) occupiedPositions.add(s.pos.x * 50 + s.pos.y);
  // Sources are not in FIND_STRUCTURES; mark them occupied so placement never targets a source tile.
  for (const s of sourceNodes) {
    if (s.room === room.name) occupiedPositions.add(s.x * 50 + s.y);
  }

  const damagedRoads: StructureRoad[] = [];
  for (const s of allStructures) {
    if (s.structureType === STRUCTURE_ROAD && s.hits < s.hitsMax * 0.5) {
      damagedRoads.push(s as StructureRoad);
    }
  }
  damagedRoads.sort((a, b) => a.hits / a.hitsMax - b.hits / b.hitsMax);

  return {
    tick: Game.time,
    roomName: room.name,
    miningRoomOf: realmNow.miningRoomOf,
    colony,
    raids,
    hostiles,
    towers,
    unseen: primarySpawn ? roomsToSee({ room: room.name, x: primarySpawn.pos.x, y: primarySpawn.pos.y }) : [],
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
    openSites,
    sitesById,
    built,
    hasStorage,
    containerPositions,
    occupiedPositions,
    obstaclePositions,
    roadPositions,
    damagedRoads
  };
}

/**
 * src/ops/nodes.ts — the ONE Game.* reader for the Nodes & Ops bot.
 *
 * Compresses the room into graph nodes (spawn/hub, sources, controller) with
 * real terrain-BFS edge distances (cached per room) and attaches the live game
 * objects directly to each node so ops never have to fish through Game.*.
 */
import { NodeEdge, NodeGraph, WorldNode } from "./types";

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

/** Lightweight Dijkstra over the 50×50 room terrain to get real walk steps
 * and effective travel cost (plain=1, swamp=5 — accurate for unloaded/1:1
 * bodies). Cached forever per room since terrain is static. */
function computeEdge(terrain: RoomTerrain, ax: number, ay: number, bx: number, by: number, targetRange: number): NodeEdge {
  const dist = new Float32Array(2500);
  dist.fill(Infinity);
  const steps = new Uint16Array(2500);
  const start = ax * 50 + ay;
  dist[start] = 0;
  const queue: number[] = [start];

  while (queue.length > 0) {
    // Small 2500-tile search done once per room and cached forever.
    let bestPos = 0;
    let bestD = dist[queue[0]];
    for (let i = 1; i < queue.length; i++) {
      const d = dist[queue[i]];
      if (d < bestD) {
        bestD = d;
        bestPos = i;
      }
    }
    const cur = queue[bestPos];
    queue[bestPos] = queue[queue.length - 1];
    queue.pop();

    const cx = (cur / 50) | 0;
    const cy = cur % 50;
    if (Math.max(Math.abs(cx - bx), Math.abs(cy - by)) <= targetRange) {
      return { to: "", dist: dist[cur], steps: steps[cur] };
    }

    const curD = dist[cur];
    const curS = steps[cur];
    for (let d = 0; d < 8; d++) {
      const nx = cx + DIRS[d][0];
      const ny = cy + DIRS[d][1];
      if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
      const t = terrain.get(nx, ny);
      if (t === TERRAIN_MASK_WALL) continue;
      const cost = t === TERRAIN_MASK_SWAMP ? 5 : 1;
      const idx = nx * 50 + ny;
      const nd = curD + cost;
      if (nd < dist[idx]) {
        dist[idx] = nd;
        steps[idx] = curS + 1;
        queue.push(idx);
      }
    }
  }

  const fallback = Math.max(Math.abs(ax - bx), Math.abs(ay - by));
  return { to: "", dist: fallback * 2, steps: fallback };
}

function getTopology(room: Room, anchors: { id: string; x: number; y: number; range: number }[]): CachedRoomTopology {
  const cached = topologyCache.get(room.name);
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
      const edge = computeEdge(terrain, a.x, a.y, b.x, b.y, b.range);
      edge.to = b.id;
      edges[a.id][b.id] = edge;
    }
  }

  const topo = { spots, edges };
  topologyCache.set(room.name, topo);
  return topo;
}

function near<T extends { pos: RoomPosition }>(items: T[], x: number, y: number, r: number): T[] {
  const out: T[] = [];
  for (const item of items) {
    if (Math.max(Math.abs(item.pos.x - x), Math.abs(item.pos.y - y)) <= r) {
      out.push(item);
    }
  }
  return out;
}

/** Build the live NodeGraph for an owned room. One Game.* read per tick. */
export function buildNodeGraph(room: Room): NodeGraph {
  const spawns = room.find(FIND_MY_SPAWNS);
  const sources = room.find(FIND_SOURCES);
  const controller = room.controller ?? null;
  const myStructures = room.find(FIND_MY_STRUCTURES);
  const allStructures = room.find(FIND_STRUCTURES);
  const dropped = room.find(FIND_DROPPED_RESOURCES, {
    filter: r => r.resourceType === RESOURCE_ENERGY && r.amount > 0
  }) as Resource<RESOURCE_ENERGY>[];
  const containers = allStructures.filter(s => s.structureType === STRUCTURE_CONTAINER) as StructureContainer[];
  const storages = myStructures.filter(s => s.structureType === STRUCTURE_STORAGE) as StructureStorage[];
  const links = myStructures.filter(s => s.structureType === STRUCTURE_LINK) as StructureLink[];
  const stores: (StructureContainer | StructureStorage)[] = [...containers, ...storages];
  const findLink = (x: number, y: number, maxRange: number): StructureLink | undefined => {
    let best: StructureLink | undefined;
    let bestD = Infinity;
    for (const l of links) {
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

  const topo = getTopology(room, anchors);
  const nodes: Record<string, WorldNode> = {};

  let spawnNode: WorldNode | null = null;
  if (primarySpawn && spawnNodeId) {
    const pilesHere = near(dropped, primarySpawn.pos.x, primarySpawn.pos.y, 4);
    const storesHere = near(stores, primarySpawn.pos.x, primarySpawn.pos.y, 4);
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
      edges: topo.edges[spawnNodeId] ?? {},
      bufferedEnergy: buffered,
      spawns,
      refills,
      piles: pilesHere,
      stores: storesHere,
      link: findLink(primarySpawn.pos.x, primarySpawn.pos.y, 3)
    };
    nodes[spawnNodeId] = spawnNode;
  }

  let controllerNode: WorldNode | null = null;
  if (controller && ctrlNodeId) {
    const pilesHere = near(dropped, controller.pos.x, controller.pos.y, 3);
    const storesHere = near(stores, controller.pos.x, controller.pos.y, 3);
    const buffered =
      pilesHere.reduce((s, p) => s + p.amount, 0) +
      storesHere.reduce((s, st) => s + st.store[RESOURCE_ENERGY], 0);
    controllerNode = {
      id: ctrlNodeId,
      kind: "controller",
      room: room.name,
      x: controller.pos.x,
      y: controller.pos.y,
      spots: topo.spots[ctrlNodeId] ?? 8,
      edges: topo.edges[ctrlNodeId] ?? {},
      bufferedEnergy: buffered,
      controller,
      piles: pilesHere,
      stores: storesHere,
      link: findLink(controller.pos.x, controller.pos.y, 3)
    };
    nodes[ctrlNodeId] = controllerNode;
  }

  const sourceNodes: WorldNode[] = [];
  for (const src of sources) {
    const id = `src:${src.id}`;
    const pilesHere = near(dropped, src.pos.x, src.pos.y, 2);
    const storesHere = near(stores, src.pos.x, src.pos.y, 2);
    const buffered =
      pilesHere.reduce((s, p) => s + p.amount, 0) +
      storesHere.reduce((s, st) => s + st.store[RESOURCE_ENERGY], 0);
    const node: WorldNode = {
      id,
      kind: "source",
      room: room.name,
      x: src.pos.x,
      y: src.pos.y,
      spots: topo.spots[id] ?? 1,
      edges: topo.edges[id] ?? {},
      bufferedEnergy: buffered,
      source: src,
      piles: pilesHere,
      stores: storesHere,
      link: findLink(src.pos.x, src.pos.y, 2)
    };
    nodes[id] = node;
    sourceNodes.push(node);
  }

  const creeps: Creep[] = [];
  for (const name of Object.keys(Game.creeps)) {
    const c = Game.creeps[name];
    if (c.room.name === room.name || c.memory.opRoom === room.name) creeps.push(c);
  }

  const openSites = room.find(FIND_MY_CONSTRUCTION_SITES);
  const sitesById: Record<string, ConstructionSite> = {};
  for (const site of openSites) sitesById[site.id] = site;

  let extensionCount = 0;
  for (const s of myStructures) {
    if (s.structureType === STRUCTURE_EXTENSION) extensionCount++;
  }
  const containerPositions = new Set<number>();
  for (const c of containers) containerPositions.add(c.pos.x * 50 + c.pos.y);
  const occupiedPositions = new Set<number>();
  for (const s of allStructures) occupiedPositions.add(s.pos.x * 50 + s.pos.y);

  return {
    tick: Game.time,
    roomName: room.name,
    rcl: controller?.level ?? 0,
    rclProgress: controller?.progress ?? 0,
    rclProgressTotal: controller?.progressTotal ?? 0,
    energyAvailable: room.energyAvailable,
    energyCapacityAvailable: room.energyCapacityAvailable,
    nodes,
    spawnNode,
    controllerNode,
    sourceNodes,
    creeps,
    openSites,
    sitesById,
    extensionCount,
    containerPositions,
    occupiedPositions
  };
}

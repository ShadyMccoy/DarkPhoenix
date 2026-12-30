/**
 * src/ops/placement.ts — brute-force every-tile spatial scoring (cached per room).
 *
 * High-leverage, permanent placements (extensions, source/controller containers,
 * and later links + terminals) earn a full 50x50 tile score rather than weak
 * heuristics. Results are cached per room so the one-time CPU burst pays back
 * over the entire life of the colony.
 */
import { Sac, Tile, planSacs } from "./sacs";
import { NodeGraph, WorldNode } from "./types";

export interface PlacedSpot {
  structureType: BuildableStructureConstant;
  x: number;
  y: number;
  score: number;
  /** Which node this structure serves (for audit/reconciliation). */
  forNodeId: string;
}

/** Spare spots beyond the RCL8 cap, for tiles something else already stands on. */
const EXTENSION_SPOTS = 64;
/** The six of RCL8, and spares. */
const TOWER_SPOTS = 12;
const TOWER_REACH = 9;
const AROUND = [0, 1, 2, 3, 5, 6, 7, 8].map(i => [(i % 3) - 1, Math.floor(i / 3) - 1]);

export interface RoomPlacement {
  /** Extension spots in build order: sac by sac, mouth first. */
  extensions: PlacedSpot[];
  sacs: Sac[];
  sourceContainers: Record<string, PlacedSpot>;
  controllerContainer: PlacedSpot | null;
  controllerLink: PlacedSpot | null;
  sourceLinks: Record<string, PlacedSpot>;
  spawnLink: PlacedSpot | null;
  storage: PlacedSpot | null;
  /** The teller's fixed tile: spawn, storage, core link and terminal sit diagonal to it. */
  tellerPost: { x: number; y: number } | null;
  terminal: PlacedSpot | null;
  /** Tower tiles near the spawn, best first, with spares. */
  towers: PlacedSpot[];
  spawns: PlacedSpot[];
  observer?: Tile;
  /** Measured CPU cost of the one-time brute-force scoring pass. */
  computeCpu: number;
}

const placementCache = new Map<string, RoomPlacement>();

function cheb(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

function isWalkable(terrain: RoomTerrain, x: number, y: number): boolean {
  if (x < 1 || x > 48 || y < 1 || y > 48) return false;
  return terrain.get(x, y) !== TERRAIN_MASK_WALL;
}

/** True if tile is usable for a non-walkable structure (not border/exit buffer,
 * not wall, not overlapping anchor objects). */
function isBuildable(terrain: RoomTerrain, x: number, y: number, blocked: Set<number>): boolean {
  if (x < 2 || x > 47 || y < 2 || y > 47) return false;
  if (terrain.get(x, y) === TERRAIN_MASK_WALL) return false;
  if (blocked.has(x * 50 + y)) return false;
  return true;
}

function isNearHomeSource(graph: NodeGraph, x: number, y: number): boolean {
  return graph.sourceNodes.some(s => s.room === graph.roomName && cheb(x, y, s.x, s.y) <= 1);
}

function sourcePosts(terrain: RoomTerrain, spawn: Tile, sources: WorldNode[]): Tile[] {
  const out: Tile[] = [];
  for (const s of sources) {
    if (s.posts !== undefined) {
      out.push(...s.posts);
      continue;
    }
    if (cheb(spawn.x, spawn.y, s.x, s.y) > 2) continue;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        const x = spawn.x + dx;
        const y = spawn.y + dy;
        if (isWalkable(terrain, x, y) && cheb(x, y, s.x, s.y) === 1) out.push({ x, y });
      }
    }
  }
  return out;
}

function readTerrainGrid(terrain: RoomTerrain): Uint8Array {
  const grid = new Uint8Array(2500);
  for (let x = 0; x < 50; x++) {
    const base = x * 50;
    for (let y = 0; y < 50; y++) grid[base + y] = terrain.get(x, y);
  }
  return grid;
}

/** BFS distances from (sx, sy) to every reachable tile in the 50x50 room. */
function bfsFrom(terrainGrid: Uint8Array, sx: number, sy: number): Float32Array {
  const dist = new Float32Array(2500);
  dist.fill(Infinity);
  const qx = new Int16Array(2500);
  const qy = new Int16Array(2500);
  let head = 0;
  let tail = 0;
  dist[sx * 50 + sy] = 0;
  qx[tail] = sx;
  qy[tail] = sy;
  tail++;

  while (head < tail) {
    const cx = qx[head];
    const cy = qy[head];
    head++;
    const cd = dist[cx * 50 + cy];
    const nextD = cd + 1;
    const x0 = cx > 1 ? cx - 1 : 1;
    const x1 = cx < 48 ? cx + 1 : 48;
    const y0 = cy > 1 ? cy - 1 : 1;
    const y1 = cy < 48 ? cy + 1 : 48;
    for (let nx = x0; nx <= x1; nx++) {
      const base = nx * 50;
      for (let ny = y0; ny <= y1; ny++) {
        const idx = base + ny;
        if (terrainGrid[idx] === TERRAIN_MASK_WALL || dist[idx] <= nextD) continue;
        dist[idx] = nextD;
        qx[tail] = nx;
        qy[tail] = ny;
        tail++;
      }
    }
  }
  return dist;
}

const spawnSpots = new Map<string, Tile | null>();

/** Where a room without a spawn should get its first: the least total walk to its sources and
 * controller, with open ground around it for the core and the extensions. */
export function planSpawnSpot(room: string, points: Tile[]): Tile | null {
  const cached = spawnSpots.get(room);
  if (cached !== undefined) return cached;
  const terrain = Game.map.getRoomTerrain(room);
  const terrainGrid = readTerrainGrid(terrain);
  const walks = points.map(p => bfsFrom(terrainGrid, p.x, p.y));
  let best: (Tile & { score: number }) | null = null;
  for (let x = 6; x < 44; x++) {
    for (let y = 6; y < 44; y++) {
      if (!isBuildable(terrain, x, y, new Set())) continue;
      if (points.some(p => cheb(x, y, p.x, p.y) < 5)) continue;
      let walls = 0;
      for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) if (!isWalkable(terrain, x + i, y + j)) walls++;
      const score = walks.reduce((sum, w) => sum + w[x * 50 + y], 0) + 2 * walls;
      if (Number.isFinite(score) && (!best || score < best.score)) best = { x, y, score };
    }
  }
  const spot = best && { x: best.x, y: best.y };
  spawnSpots.set(room, spot);
  return spot;
}

/** Score every tile in the room for containers and links, then lay the sacs (cached forever). */
type Core = Pick<RoomPlacement, "storage" | "spawnLink" | "tellerPost" | "terminal">;

/** Pick the post diagonal to the spawn whose storage corner lies closest to the controller. */
function planCore(
  graph: NodeGraph,
  terrain: RoomTerrain,
  spawn: WorldNode,
  ctrl: WorldNode | null,
  blocked: Set<number>
): Core | null {
  // The square takes four tiles beside the spawn. In a pocket that pushes the
  // extensions into the way out and the haulers jam there.
  let open = 0;
  for (let dx = -4; dx <= 4; dx++) {
    for (let dy = -4; dy <= 4; dy++) if (isWalkable(terrain, spawn.x + dx, spawn.y + dy)) open++;
  }
  if (open < 65) return null;
  const free = (x: number, y: number): boolean => isBuildable(terrain, x, y, blocked);
  const empty = (x: number, y: number): boolean => free(x, y) && !graph.occupiedPositions.has(x * 50 + y);
  // What already stands must keep its place when the layout is recomputed.
  const is = (s: { pos: { x: number; y: number } } | undefined, x: number, y: number): boolean =>
    Boolean(s && s.pos.x === x && s.pos.y === y);
  const storageAt = (x: number, y: number): boolean =>
    Boolean(spawn.stores?.some(s => s.structureType === STRUCTURE_STORAGE && is(s, x, y)));
  const bankable = (x: number, y: number): boolean =>
    empty(x, y) || storageAt(x, y) || (free(x, y) && graph.containerPositions.has(x * 50 + y));
  const terminalAt = (x: number, y: number): boolean =>
    graph.terminalPosition?.x === x && graph.terminalPosition?.y === y;
  const linkable = (x: number, y: number): boolean => empty(x, y) || is(spawn.link, x, y);
  let best: Core | null = null;
  let bestScore = -Infinity;
  for (const dx of [-1, 1]) {
    for (const dy of [-1, 1]) {
      const post = { x: spawn.x + dx, y: spawn.y + dy };
      if (!empty(post.x, post.y)) continue;
      const sides = [
        { x: spawn.x + 2 * dx, y: spawn.y },
        { x: spawn.x, y: spawn.y + 2 * dy }
      ];
      const far = { x: spawn.x + 2 * dx, y: spawn.y + 2 * dy };
      for (const [bank, link] of [sides, [sides[1], sides[0]]]) {
        if (!bankable(bank.x, bank.y) || !linkable(link.x, link.y)) continue;
        if (!storageAt(bank.x, bank.y) && isNearHomeSource(graph, bank.x, bank.y)) continue;
        const terminal = empty(far.x, far.y) || terminalAt(far.x, far.y);
        const dCtrl = ctrl ? cheb(bank.x, bank.y, ctrl.x, ctrl.y) : 10;
        const swamp = terrain.get(bank.x, bank.y) === TERRAIN_MASK_SWAMP ? 1 : 0;
        const kept = (storageAt(bank.x, bank.y) ? 1000 : 0) + (is(spawn.link, link.x, link.y) ? 1000 : 0);
        const score = kept - dCtrl - swamp - (terminal ? 0 : 100);
        if (score <= bestScore) continue;
        bestScore = score;
        best = {
          tellerPost: post,
          storage: { structureType: STRUCTURE_STORAGE, ...bank, score, forNodeId: spawn.id },
          spawnLink: { structureType: STRUCTURE_LINK, ...link, score, forNodeId: spawn.id },
          terminal: terminal ? { structureType: STRUCTURE_TERMINAL, ...far, score, forNodeId: spawn.id } : null
        };
      }
    }
  }
  return best;
}

const SPAWN_SPOTS = 2;
const SPAWN_EXITS = 3;
const RING = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0]
];

const RING_DK = [-51, -1, 49, 50, 51, 1, -49, -50];
const RING_OPEN = new Uint8Array(8);
const RING_SEEN = new Uint8Array(8);
const RING_QUEUE = new Uint8Array(8);
const RING_ADJ = new Uint8Array(64);
for (let i = 0; i < 8; i++) {
  for (let j = 0; j < 8; j++) {
    RING_ADJ[i * 8 + j] = cheb(RING[i][0], RING[i][1], RING[j][0], RING[j][1]) <= 1 ? 1 : 0;
  }
}

function openRing(terrainGrid: Uint8Array, centerKey: number, solidGrid: Uint8Array): number | null {
  let openCount = 0;
  let first = -1;
  for (let i = 0; i < 8; i++) {
    const k = centerKey + RING_DK[i];
    if (terrainGrid[k] !== TERRAIN_MASK_WALL && !solidGrid[k]) {
      RING_OPEN[i] = 1;
      if (first < 0) first = i;
      openCount++;
    } else {
      RING_OPEN[i] = 0;
    }
  }
  if (openCount < SPAWN_EXITS) return null;
  RING_SEEN.fill(0);
  RING_SEEN[first] = 1;
  let head = 0;
  let tail = 0;
  RING_QUEUE[tail++] = first;
  while (head < tail) {
    const i = RING_QUEUE[head++];
    const row = i * 8;
    for (let j = 0; j < 8; j++) {
      if (RING_OPEN[j] && !RING_SEEN[j] && RING_ADJ[row + j]) {
        RING_SEEN[j] = 1;
        RING_QUEUE[tail++] = j;
      }
    }
  }
  return tail === openCount ? openCount : null;
}

function standingSpawns(graph: NodeGraph, spawn: WorldNode): RoomPosition[] {
  return [
    ...(spawn.spawns ?? []).map(s => s.pos).filter(p => p.x !== spawn.x || p.y !== spawn.y),
    ...(graph.openSites ?? [])
      .filter(s => s.structureType === STRUCTURE_SPAWN && s.pos.roomName === graph.roomName)
      .map(s => s.pos)
  ];
}

function planSpawns(
  graph: NodeGraph,
  terrainGrid: Uint8Array,
  spawn: WorldNode,
  ctrl: WorldNode | null,
  bank: { x: number; y: number },
  blocked: Set<number>,
  sacs: Sac[],
  walkable: Tile[]
): PlacedSpot[] {
  const spot = (x: number, y: number, score: number): PlacedSpot => ({
    structureType: STRUCTURE_SPAWN,
    x,
    y,
    score,
    forNodeId: spawn.id
  });
  const standing = standingSpawns(graph, spawn);
  const spots = standing.slice(0, SPAWN_SPOTS).map(p => spot(p.x, p.y, 0));
  const solidGrid = new Uint8Array(2500);
  const blockedGrid = new Uint8Array(2500);
  for (const k of blocked) {
    solidGrid[k] = 1;
    blockedGrid[k] = 1;
  }
  for (const t of walkable) solidGrid[t.x * 50 + t.y] = 0;
  for (const sac of sacs) for (const t of sac.extensions) solidGrid[t.x * 50 + t.y] = 1;
  for (const k of graph.obstaclePositions ?? []) solidGrid[k] = 1;
  const lanesGrid = new Uint8Array(2500);
  for (const sac of sacs) for (const t of sac.path) lanesGrid[t.x * 50 + t.y] = 1;
  const roadGrid = new Uint8Array(2500);
  for (const k of graph.roadPositions ?? []) roadGrid[k] = 1;
  const keepClearGrid = new Uint8Array(2500);
  const markKeepClear = (tx: number, ty: number, r: number): void => {
    const x0 = Math.max(0, tx - r);
    const x1 = Math.min(49, tx + r);
    const y0 = Math.max(0, ty - r);
    const y1 = Math.min(49, ty + r);
    for (let x = x0; x <= x1; x++) {
      const base = x * 50;
      for (let y = y0; y <= y1; y++) keepClearGrid[base + y] = 1;
    }
  };
  markKeepClear(spawn.x, spawn.y, 1);
  markKeepClear(bank.x, bank.y, 1);
  for (const s of graph.sourceNodes) {
    if (s.room === graph.roomName) markKeepClear(s.x, s.y, 2);
  }
  if (ctrl) markKeepClear(ctrl.x, ctrl.y, 3);
  for (const s of spots) {
    solidGrid[s.x * 50 + s.y] = 1;
    markKeepClear(s.x, s.y, 1);
  }
  const bankDist = bfsFrom(terrainGrid, bank.x, bank.y);
  while (spots.length < SPAWN_SPOTS) {
    let best: PlacedSpot | null = null;
    for (let x = 2; x <= 47; x++) {
      const base = x * 50;
      for (let y = 2; y <= 47; y++) {
        const key = base + y;
        if (
          terrainGrid[key] === TERRAIN_MASK_WALL ||
          solidGrid[key] ||
          lanesGrid[key] ||
          roadGrid[key] ||
          blockedGrid[key] ||
          keepClearGrid[key]
        ) {
          continue;
        }
        const d = bankDist[key];
        if (!Number.isFinite(d)) continue;
        const exits = openRing(terrainGrid, key, solidGrid);
        if (exits === null) continue;
        let beside = 0;
        let adjRoad = 0;
        for (const dk of RING_DK) {
          if (roadGrid[key + dk]) adjRoad++;
          else if (lanesGrid[key + dk]) beside = 0.5;
        }
        const score = -d + beside - adjRoad * 0.3;
        if (!best || score > best.score) best = spot(x, y, score);
      }
    }
    if (!best) break;
    spots.push(best);
    solidGrid[best.x * 50 + best.y] = 1;
    markKeepClear(best.x, best.y, 1);
  }
  return spots;
}

/** Score every tile in the room for containers and extensions (cached forever). */
export function computeRoomPlacement(graph: NodeGraph): RoomPlacement {
  const cached = placementCache.get(graph.roomName);
  if (cached) return cached;

  const c0 = Game.cpu.getUsed();
  const terrain = Game.map.getRoomTerrain(graph.roomName);
  const terrainGrid = readTerrainGrid(terrain);
  const spawn = graph.spawnNode;
  const ctrl = graph.controllerNode;

  const blocked = new Set<number>();
  if (spawn) blocked.add(spawn.x * 50 + spawn.y);
  if (ctrl) blocked.add(ctrl.x * 50 + ctrl.y);
  const homeSources = graph.sourceNodes.filter(s => s.room === graph.roomName);
  for (const s of homeSources) blocked.add(s.x * 50 + s.y);

  const spawnDist = spawn ? bfsFrom(terrainGrid, spawn.x, spawn.y) : new Float32Array(2500);

  // 1. Source container spots: score every adjacent tile, pick closest walkable to spawn.
  const sourceContainers: Record<string, PlacedSpot> = {};
  for (const src of homeSources) {
    let best: PlacedSpot | null = null;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        const x = src.x + dx;
        const y = src.y + dy;
        if (!isBuildable(terrain, x, y, blocked)) continue;
        const d = spawnDist[x * 50 + y];
        if (!Number.isFinite(d)) continue;
        const swPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 0.5 : 0;
        const score = -(d + swPenalty);
        if (!best || score > best.score) {
          best = { structureType: STRUCTURE_CONTAINER, x, y, score, forNodeId: src.id };
        }
      }
    }
    if (best) {
      sourceContainers[src.id] = best;
      blocked.add(best.x * 50 + best.y);
    }
  }

  // 2. Controller container spot: score every tile at range 2..3 of controller,
  //    minimizing distance to spawn (maximizes park room for upgraders!).
  let controllerContainer: PlacedSpot | null = null;
  const builtCtrlCont = ctrl?.stores?.find(
    s => s.structureType === STRUCTURE_CONTAINER && !blocked.has(s.pos.x * 50 + s.pos.y)
  );
  if (ctrl && builtCtrlCont) {
    controllerContainer = {
      structureType: STRUCTURE_CONTAINER,
      x: builtCtrlCont.pos.x,
      y: builtCtrlCont.pos.y,
      score: 0,
      forNodeId: ctrl.id
    };
    blocked.add(builtCtrlCont.pos.x * 50 + builtCtrlCont.pos.y);
  } else if (ctrl) {
    for (let dx = -3; dx <= 3; dx++) {
      for (let dy = -3; dy <= 3; dy++) {
        const r = Math.max(Math.abs(dx), Math.abs(dy));
        if (r < 2 || r > 3) continue;
        const x = ctrl.x + dx;
        const y = ctrl.y + dy;
        if (!isBuildable(terrain, x, y, blocked)) continue;
        const d = spawnDist[x * 50 + y];
        if (!Number.isFinite(d)) continue;
        let parkSlots = 0;
        for (let ax = -1; ax <= 1; ax++) {
          for (let ay = -1; ay <= 1; ay++) {
            if (ax === 0 && ay === 0) continue;
            const nx = x + ax;
            const ny = y + ay;
            if (!isWalkable(terrain, nx, ny) || blocked.has(nx * 50 + ny)) continue;
            if (cheb(nx, ny, ctrl.x, ctrl.y) <= 3) parkSlots++;
          }
        }
        const swPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 0.5 : 0;
        const euclidTie = spawn ? Math.hypot(x - spawn.x, y - spawn.y) * 0.005 : 0;
        const score = parkSlots * 2 - d - swPenalty - euclidTie;
        if (!controllerContainer || score > controllerContainer.score) {
          controllerContainer = { structureType: STRUCTURE_CONTAINER, x, y, score, forNodeId: ctrl.id };
        }
      }
    }
    if (controllerContainer) {
      blocked.add(controllerContainer.x * 50 + controllerContainer.y);
    }
  }

  // 4. Controller link (range 2 of controller, avoiding controllerContainer, closest to spawn).
  let controllerLink: PlacedSpot | null = null;
  if (ctrl) {
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const r = Math.max(Math.abs(dx), Math.abs(dy));
        if (r !== 2) continue;
        const x = ctrl.x + dx;
        const y = ctrl.y + dy;
        if (!isBuildable(terrain, x, y, blocked)) continue;
        const d = spawnDist[x * 50 + y];
        if (!Number.isFinite(d)) continue;
        const swPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 0.5 : 0;
        const adjCont = controllerContainer && cheb(x, y, controllerContainer.x, controllerContainer.y) === 2 ? 1.5 : 0;
        const score = -d + adjCont - swPenalty;
        if (!controllerLink || score > controllerLink.score) {
          controllerLink = { structureType: STRUCTURE_LINK, x, y, score, forNodeId: ctrl.id };
        }
      }
    }
    if (controllerLink) blocked.add(controllerLink.x * 50 + controllerLink.y);
  }

  // 5. Source links (range 1 from source's container tile and range <= 2 from source so 5W1C1M
  //    miners harvest directly into the link with zero tender creep!).
  const sourceLinks: Record<string, PlacedSpot> = {};
  for (const src of graph.sourceNodes) {
    if (src.room !== graph.roomName) continue;
    const cont = sourceContainers[src.id];
    const anchorX = cont ? cont.x : src.x;
    const anchorY = cont ? cont.y : src.y;
    let best: PlacedSpot | null = null;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        const x = anchorX + dx;
        const y = anchorY + dy;
        if (!isBuildable(terrain, x, y, blocked)) continue;
        if (cheb(x, y, src.x, src.y) > 2) continue;
        const d = spawnDist[x * 50 + y];
        if (!Number.isFinite(d)) continue;
        const score = -d;
        if (!best || score > best.score) {
          best = { structureType: STRUCTURE_LINK, x, y, score, forNodeId: src.id };
        }
      }
    }
    if (best) {
      sourceLinks[src.id] = best;
      blocked.add(best.x * 50 + best.y);
    }
  }

  // 6. Core: storage, core link and terminal on the corners around the teller's
  //    post, the spawn on the fourth.  S . L / . T . / B . X
  const core = spawn ? planCore(graph, terrain, spawn, ctrl, blocked) : null;
  let storage = core?.storage ?? null;
  let spawnLink = core?.spawnLink ?? null;
  const tellerPost = core?.tellerPost ?? null;
  const terminal = core?.terminal ?? null;
  for (const t of [tellerPost, storage, spawnLink, terminal]) if (t) blocked.add(t.x * 50 + t.y);

  // 6b. No room for the teller's square: storage at range 2 of spawn, link beside it.
  const built = spawn?.stores?.find(s => s.structureType === STRUCTURE_STORAGE);
  if (spawn && !core && built) {
    storage = { structureType: STRUCTURE_STORAGE, x: built.pos.x, y: built.pos.y, score: 0, forNodeId: spawn.id };
    blocked.add(built.pos.x * 50 + built.pos.y);
  } else if (spawn && !core) {
    let fallback: PlacedSpot | null = null;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== 2) continue;
        const x = spawn.x + dx;
        const y = spawn.y + dy;
        if (!isBuildable(terrain, x, y, blocked)) continue;
        if (graph.occupiedPositions.has(x * 50 + y) && !graph.containerPositions.has(x * 50 + y)) continue;
        const dCtrl = ctrl ? cheb(x, y, ctrl.x, ctrl.y) : 10;
        const swPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 1 : 0;
        const score = -dCtrl - swPenalty;
        const spot: PlacedSpot = { structureType: STRUCTURE_STORAGE, x, y, score, forNodeId: spawn.id };
        if (isNearHomeSource(graph, x, y)) {
          if (!fallback || score > fallback.score) fallback = spot;
        } else if (!storage || score > storage.score) {
          storage = spot;
        }
      }
    }
    storage = storage ?? fallback;
    if (storage) blocked.add(storage.x * 50 + storage.y);
  }

  // 7. Spawn/hub link (range 1 of storage and range <= 3 of spawn, preferring plain tile toward controller).
  if (spawn && !core && spawn.link) {
    spawnLink = {
      structureType: STRUCTURE_LINK,
      x: spawn.link.pos.x,
      y: spawn.link.pos.y,
      score: 0,
      forNodeId: spawn.id
    };
    blocked.add(spawn.link.pos.x * 50 + spawn.link.pos.y);
  } else if (spawn && !core) {
    const anchorX = storage ? storage.x : spawn.x;
    const anchorY = storage ? storage.y : spawn.y;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        const x = anchorX + dx;
        const y = anchorY + dy;
        if (!isBuildable(terrain, x, y, blocked)) continue;
        if (graph.occupiedPositions.has(x * 50 + y)) continue;
        if (cheb(x, y, spawn.x, spawn.y) > 3) continue;
        const dCtrl = ctrl ? cheb(x, y, ctrl.x, ctrl.y) : 10;
        const swPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 1 : 0;
        const score = -dCtrl - swPenalty;
        if (!spawnLink || score > spawnLink.score) {
          spawnLink = { structureType: STRUCTURE_LINK, x, y, score, forNodeId: spawn.id };
        }
      }
    }
    if (spawnLink) blocked.add(spawnLink.x * 50 + spawnLink.y);
  }

  // 8. Extension sacs, laid around everything decided above.
  const countExtensions = (planned: Sac[]): number => planned.reduce((n, s) => n + s.extensions.length, 0);
  let sacs: Sac[] = [];
  if (spawn && ctrl) {
    const baseObstacles = [
      controllerLink,
      spawnLink,
      terminal,
      tellerPost,
      ...Object.values(sourceLinks),
      ...standingSpawns(graph, spawn)
    ].filter((t): t is Tile => t !== null);
    const taken = [controllerContainer, ...Object.values(sourceContainers)].filter((t): t is PlacedSpot => t !== null);
    const posts = sourcePosts(terrain, spawn, homeSources);
    const sacInput = {
      terrain,
      spawn,
      bank: storage ?? spawn,
      controller: ctrl,
      sources: homeSources,
      taken,
      count: EXTENSION_SPOTS
    };
    sacs = planSacs({ ...sacInput, obstacles: posts.length > 0 ? [...baseObstacles, ...posts] : baseObstacles });
    if (posts.length > 0 && countExtensions(sacs) < EXTENSION_SPOTS) {
      const fallback = planSacs({ ...sacInput, obstacles: baseObstacles });
      if (countExtensions(fallback) > countExtensions(sacs)) sacs = fallback;
    }
  }
  const extensions: PlacedSpot[] = [];
  for (const sac of sacs) {
    for (const t of sac.extensions) {
      extensions.push({
        structureType: STRUCTURE_EXTENSION,
        x: t.x,
        y: t.y,
        score: -extensions.length,
        forNodeId: spawn!.id
      });
    }
  }

  const spawns =
    spawn && ctrl
      ? planSpawns(
          graph,
          terrainGrid,
          spawn,
          ctrl,
          storage ?? spawn,
          blocked,
          sacs,
          [controllerContainer, ...Object.values(sourceContainers)].filter((t): t is PlacedSpot => t !== null)
        )
      : [];

  // 9. Towers: near the filler, on open ground, off everything planned above and apart from each other.
  const towers: PlacedSpot[] = [];
  if (spawn) {
    const planned = new Set(blocked);
    for (const t of extensions) planned.add(t.x * 50 + t.y);
    for (const sac of sacs) for (const t of sac.path) planned.add(t.x * 50 + t.y);
    for (const s of spawns)
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) planned.add((s.x + dx) * 50 + s.y + dy);
    const spots: PlacedSpot[] = [];
    for (let x = spawn.x - TOWER_REACH; x <= spawn.x + TOWER_REACH; x++) {
      for (let y = spawn.y - TOWER_REACH; y <= spawn.y + TOWER_REACH; y++) {
        const away = cheb(x, y, spawn.x, spawn.y);
        if (away < 3 || !isBuildable(terrain, x, y, planned) || !Number.isFinite(spawnDist[x * 50 + y])) continue;
        if (homeSources.some(s => cheb(x, y, s.x, s.y) <= 2) || (ctrl && cheb(x, y, ctrl.x, ctrl.y) <= 3)) continue;
        let open = 0;
        for (const [dx, dy] of AROUND) if (isWalkable(terrain, x + dx, y + dy)) open++;
        spots.push({ structureType: STRUCTURE_TOWER, x, y, score: open - 2 * away, forNodeId: spawn.id });
      }
    }
    spots.sort((a, b) => b.score - a.score || a.x - b.x || a.y - b.y);
    for (const s of spots) {
      if (towers.length < TOWER_SPOTS && towers.every(t => cheb(t.x, t.y, s.x, s.y) > 1)) towers.push(s);
    }
  }

  let observer: Tile | undefined;
  if (spawn) {
    const taken = new Set(blocked);
    for (const k of graph.occupiedPositions ?? []) taken.add(k);
    for (const k of graph.obstaclePositions ?? []) taken.add(k);
    for (const k of graph.containerPositions ?? []) taken.add(k);
    for (const t of graph.labPositions ?? []) taken.add(t.x * 50 + t.y);
    for (const t of extensions) taken.add(t.x * 50 + t.y);
    for (const sac of sacs) for (const t of sac.path) taken.add(t.x * 50 + t.y);
    for (const s of spawns) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) taken.add((s.x + dx) * 50 + s.y + dy);
      }
    }
    for (const t of towers) taken.add(t.x * 50 + t.y);
    const bank = storage ?? spawn;
    const min = graph.mineralNode?.room === graph.roomName ? graph.mineralNode : null;
    let bestScore = -Infinity;
    for (let x = 2; x <= 47; x++) {
      for (let y = 2; y <= 47; y++) {
        if (!isBuildable(terrain, x, y, taken)) continue;
        if (!Number.isFinite(spawnDist[x * 50 + y])) continue;
        if (cheb(x, y, spawn.x, spawn.y) < 3) continue;
        const bankDist = cheb(x, y, bank.x, bank.y);
        if (bankDist < 4) continue;
        if (homeSources.some(s => cheb(x, y, s.x, s.y) <= 2)) continue;
        if (ctrl && cheb(x, y, ctrl.x, ctrl.y) <= 3) continue;
        if (min && cheb(x, y, min.x, min.y) <= 1) continue;
        let open = 0;
        for (const [dx, dy] of AROUND) {
          const nx = x + dx;
          const ny = y + dy;
          if (isWalkable(terrain, nx, ny) && !taken.has(nx * 50 + ny)) open++;
        }
        const plain = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 0 : 100;
        const margin = x >= 4 && x <= 45 && y >= 4 && y <= 45 ? 20 : 0;
        const distScore = bankDist >= 14 ? 10 - Math.abs(bankDist - 18) : bankDist - 18;
        const score = plain + margin + open * 4 + distScore;
        if (score > bestScore) {
          bestScore = score;
          observer = { x, y };
        }
      }
    }
  }

  const placement: RoomPlacement = {
    extensions,
    sacs,
    sourceContainers,
    controllerContainer,
    controllerLink,
    sourceLinks,
    spawnLink,
    storage,
    tellerPost,
    terminal,
    towers,
    spawns,
    ...(observer ? { observer } : {}),
    computeCpu: Game.cpu.getUsed() - c0
  };
  placementCache.set(graph.roomName, placement);
  return placement;
}

export interface RelayCandidateLeg {
  /** Entry tile inside home room (source tile for home legs, exit tile for cross-room legs). */
  entryX: number;
  entryY: number;
  /** Destination node carrying a standing link (ctrlNode or spawnNode). */
  destId: string;
  destX: number;
  destY: number;
  destLinkX: number;
  destLinkY: number;
  /** Flow rate in e/t along this haul leg. */
  flowEt: number;
}

const RELAY_CAP_FACTOR = 0.8;
const RELAY_MIN_SAVE = 6;
const RELAY_MIN_SEP = 6;
const RELAY_MIN_SCORE = 0.25;
const RELAY_HUB_RANGE = 20;

function bestRelaySpotFor(
  graph: NodeGraph,
  legs: RelayCandidateLeg[],
  relays: { x: number; y: number }[],
  hubAnchor?: { x: number; y: number } | null
): PlacedSpot | null {
  if (legs.length === 0) return null;
  const terrain = Game.map.getRoomTerrain(graph.roomName);
  const blocked = graph.occupiedPositions;
  const spawn = graph.spawnNode;
  const ctrl = graph.controllerNode;
  const homeSources = graph.sourceNodes.filter(s => s.room === graph.roomName);
  // Group legs by destination so we can check cooldown capacity per destination link.
  const destIds = Array.from(new Set(legs.map(l => l.destId)));
  let best: PlacedSpot | null = null;

  for (let x = 2; x <= 47; x++) {
    for (let y = 2; y <= 47; y++) {
      if (hubAnchor && cheb(x, y, hubAnchor.x, hubAnchor.y) > RELAY_HUB_RANGE) continue;
      const key = x * 50 + y;
      if (blocked.has(key)) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      // Avoid crowding spawn or controller ring, and never sit on a source tile.
      if (spawn && cheb(x, y, spawn.x, spawn.y) <= 3) continue;
      if (ctrl && cheb(x, y, ctrl.x, ctrl.y) <= 3) continue;
      if (homeSources.some(s => cheb(x, y, s.x, s.y) <= 2)) continue;
      if (relays.some(r => cheb(x, y, r.x, r.y) <= RELAY_MIN_SEP)) continue;
      const swampPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 0.05 : 0;

      for (const destId of destIds) {
        let linkX = x;
        let linkY = y;
        const cand: { savedDist: number; flowEt: number; weight: number }[] = [];

        for (const l of legs) {
          if (l.destId !== destId) continue;
          linkX = l.destLinkX;
          linkY = l.destLinkY;
          const dDirect = cheb(l.entryX, l.entryY, l.destX, l.destY);
          const dRelay = cheb(l.entryX, l.entryY, x, y);
          // Require >= 6 tiles saved inside the home room (12 round-trip).
          if (dRelay + RELAY_MIN_SAVE > dDirect) continue;
          const savedDist = dDirect - dRelay;
          // Plain 1C:1M haul cost ~ 0.27% per tile (round-trip 2*d/50 * 100/1500).
          const euclidTie = Math.hypot(l.entryX - x, l.entryY - y) * 0.0001;
          cand.push({ savedDist, flowEt: l.flowEt, weight: l.flowEt * savedDist * 0.002667 - euclidTie });
        }

        if (cand.length === 0) continue;
        const linkRange = Math.max(1, cheb(x, y, linkX, linkY));
        const linkCapEt = RELAY_CAP_FACTOR * (800 / linkRange);
        if (cand.length > 1) cand.sort((a, b) => b.savedDist - a.savedDist || b.flowEt - a.flowEt);
        let totalFlow = 0;
        let grossSavedEt = 0;
        for (const c of cand) {
          if (totalFlow + c.flowEt > linkCapEt + 1e-9) continue;
          totalFlow += c.flowEt;
          grossSavedEt += c.weight;
        }
        if (totalFlow <= 0) continue;
        const linkTaxEt = totalFlow * 0.03;
        // Tiny tie-breaker prefers shorter link range (lower cooldown, closer to corridor) over corners.
        const netScore = grossSavedEt - linkTaxEt - swampPenalty - linkRange * 0.0005;

        if (!best || netScore > best.score) {
          best = {
            structureType: STRUCTURE_LINK,
            x,
            y,
            score: netScore,
            forNodeId: destId
          };
        }
      }
    }
  }

  return best && best.score > 0 ? best : null;
}

/** Brute-force what-if over every open buildable tile in the 50x50 room to find
 *  the single relay link position that maximizes net saved hauling energy
 *  (whole-leg admission under 0.8 * 800/range, 3% link tax, and relay separation). */
export function computeBestRelaySpot(
  graph: NodeGraph,
  legs: RelayCandidateLeg[],
  hubAnchor?: { x: number; y: number } | null
): PlacedSpot | null {
  if (legs.length === 0) return null;
  const relays = graph.relayNodes ?? [];
  if (relays.length > 0) {
    const uncovered = legs.filter(
      l =>
        !relays.some(
          r => cheb(l.entryX, l.entryY, r.x, r.y) + RELAY_MIN_SAVE <= cheb(l.entryX, l.entryY, l.destX, l.destY)
        )
    );
    if (uncovered.length > 0) {
      if (hubAnchor) {
        const hubSpot = bestRelaySpotFor(graph, uncovered, relays, hubAnchor);
        if (hubSpot && hubSpot.score > RELAY_MIN_SCORE) return hubSpot;
      }
      const spot = bestRelaySpotFor(graph, uncovered, relays);
      if (spot && spot.score > RELAY_MIN_SCORE) return spot;
    }
  }
  if (hubAnchor) {
    const hubSpot = bestRelaySpotFor(graph, legs, relays, hubAnchor);
    if (hubSpot && hubSpot.score > RELAY_MIN_SCORE) return hubSpot;
  }
  return bestRelaySpotFor(graph, legs, relays);
}

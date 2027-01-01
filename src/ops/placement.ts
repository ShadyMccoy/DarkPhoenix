/**
 * src/ops/placement.ts — brute-force every-tile spatial scoring (cached per room).
 *
 * High-leverage, permanent placements (extensions, source/controller containers,
 * and later links + terminals) earn a full 50x50 tile score rather than weak
 * heuristics. Results are cached per room so the one-time CPU burst pays back
 * over the entire life of the colony.
 */
import { NodeGraph, WorldNode } from "./types";
import { Sac, Tile, planSacs } from "./sacs";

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

const placementCache = new Map<string, { key: string; placement: RoomPlacement }>();

function posKey(p: { x: number; y: number } | undefined): string {
  return p ? `${p.x},${p.y}` : "";
}

function placementKey(graph: NodeGraph): string {
  return posKey(graph.controllerNode?.link?.pos);
}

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
  const key = placementKey(graph);
  const cached = placementCache.get(graph.roomName);
  if (cached && cached.key === key) return cached.placement;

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
  for (const p of graph.labNode?.posts ?? []) blocked.add(p.x * 50 + p.y);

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

  let controllerLink: PlacedSpot | null = null;
  if (ctrl?.link) {
    controllerLink = {
      structureType: STRUCTURE_LINK,
      x: ctrl.link.pos.x,
      y: ctrl.link.pos.y,
      score: 0,
      forNodeId: ctrl.id
    };
    blocked.add(ctrl.link.pos.x * 50 + ctrl.link.pos.y);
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
        const adjLink = controllerLink && cheb(x, y, controllerLink.x, controllerLink.y) === 2 ? 1.5 : 0;
        const score = parkSlots * 2 + adjLink - d - swPenalty - euclidTie;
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
  if (ctrl && !controllerLink) {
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
      ...standingSpawns(graph, spawn),
      ...(graph.labNode?.posts ?? [])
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
  placementCache.set(graph.roomName, { key, placement });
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
const RELAY_MIN_PROFIT_SAVE = 0.03 / 0.002667;

interface RelayDestGroup {
  destId: string;
  linkX: number;
  linkY: number;
  entryX: Float64Array;
  entryY: Float64Array;
  dDirect: Float64Array;
  flowEt: Float64Array;
  maxR: Float64Array;
  profitR: Float64Array;
  allNonNegFlow: boolean;
  count: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  upperPossible: number;
}

const relayMask = new Uint8Array(2500);
let relayBufCap = 64;
let relayColIdx = new Int32Array(relayBufCap);
let relayColDx = new Float64Array(relayBufCap);
let relayCandIdx = new Int32Array(relayBufCap);
let relayCandSaved = new Float64Array(relayBufCap);
let relayCandFlow = new Float64Array(relayBufCap);
let relayCandOrder = new Int32Array(relayBufCap);

function ensureRelayBuf(needed: number): void {
  if (needed <= relayBufCap) return;
  while (relayBufCap < needed) relayBufCap *= 2;
  relayColIdx = new Int32Array(relayBufCap);
  relayColDx = new Float64Array(relayBufCap);
  relayCandIdx = new Int32Array(relayBufCap);
  relayCandSaved = new Float64Array(relayBufCap);
  relayCandFlow = new Float64Array(relayBufCap);
  relayCandOrder = new Int32Array(relayBufCap);
}

function markRelayBlockedBox(cx: number, cy: number, r: number): void {
  const x0 = Math.max(2, Math.ceil(cx - r));
  const x1 = Math.min(47, Math.floor(cx + r));
  const y0 = Math.max(2, Math.ceil(cy - r));
  const y1 = Math.min(47, Math.floor(cy + r));
  for (let x = x0; x <= x1; x++) {
    const base = x * 50;
    for (let y = y0; y <= y1; y++) relayMask[base + y] = 3;
  }
}

function initRelayMask(graph: NodeGraph, relays: { x: number; y: number }[]): void {
  relayMask.fill(0);
  for (const key of graph.occupiedPositions) {
    if (key >= 0 && key < 2500) relayMask[key] = 3;
  }
  if (graph.spawnNode) markRelayBlockedBox(graph.spawnNode.x, graph.spawnNode.y, 3);
  if (graph.controllerNode) markRelayBlockedBox(graph.controllerNode.x, graph.controllerNode.y, 3);
  for (const s of graph.sourceNodes) {
    if (s.room === graph.roomName) markRelayBlockedBox(s.x, s.y, 2);
  }
  for (const r of relays) markRelayBlockedBox(r.x, r.y, RELAY_MIN_SEP);
}

function buildRelayGroups(legs: RelayCandidateLeg[], dDirectAll: Float64Array): RelayDestGroup[] {
  const buckets = new Map<
    string,
    { linkX: number; linkY: number; indices: number[]; allNonNegFlow: boolean; upperPossible: number }
  >();
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i];
    let b = buckets.get(l.destId);
    if (!b) {
      b = { linkX: l.destLinkX, linkY: l.destLinkY, indices: [], allNonNegFlow: true, upperPossible: 0 };
      buckets.set(l.destId, b);
    }
    b.linkX = l.destLinkX;
    b.linkY = l.destLinkY;
    const d = dDirectAll[i];
    if (d < RELAY_MIN_SAVE) continue;
    b.indices.push(i);
    if (l.flowEt < 0) b.allNonNegFlow = false;
    const gain = l.flowEt * (d * 0.002667 - 0.03);
    if (gain > 0) b.upperPossible += gain;
  }

  const groups: RelayDestGroup[] = [];
  for (const [destId, b] of buckets) {
    const count = b.indices.length;
    if (count === 0) continue;
    const entryX = new Float64Array(count);
    const entryY = new Float64Array(count);
    const dDirect = new Float64Array(count);
    const flowEt = new Float64Array(count);
    const maxR = new Float64Array(count);
    const profitR = new Float64Array(count);
    let x0 = 48;
    let x1 = 1;
    let y0 = 48;
    let y1 = 1;
    for (let j = 0; j < count; j++) {
      const idx = b.indices[j];
      const l = legs[idx];
      const d = dDirectAll[idx];
      const mr = d - RELAY_MIN_SAVE;
      const pr =
        Number.isInteger(l.entryX) && Number.isInteger(l.entryY) && Number.isInteger(d)
          ? d - 12
          : d - RELAY_MIN_PROFIT_SAVE + 1e-9;
      entryX[j] = l.entryX;
      entryY[j] = l.entryY;
      dDirect[j] = d;
      flowEt[j] = l.flowEt;
      maxR[j] = mr;
      profitR[j] = pr;
      if (b.allNonNegFlow) {
        if (l.flowEt > 0 && pr >= 0) {
          const lx0 = Math.floor(l.entryX - pr);
          const lx1 = Math.ceil(l.entryX + pr);
          const ly0 = Math.floor(l.entryY - pr);
          const ly1 = Math.ceil(l.entryY + pr);
          if (lx0 < x0) x0 = lx0;
          if (lx1 > x1) x1 = lx1;
          if (ly0 < y0) y0 = ly0;
          if (ly1 > y1) y1 = ly1;
        }
      } else {
        const lx0 = Math.floor(l.entryX - mr);
        const lx1 = Math.ceil(l.entryX + mr);
        const ly0 = Math.floor(l.entryY - mr);
        const ly1 = Math.ceil(l.entryY + mr);
        if (lx0 < x0) x0 = lx0;
        if (lx1 > x1) x1 = lx1;
        if (ly0 < y0) y0 = ly0;
        if (ly1 > y1) y1 = ly1;
      }
    }
    if (x0 < 2) x0 = 2;
    if (x1 > 47) x1 = 47;
    if (y0 < 2) y0 = 2;
    if (y1 > 47) y1 = 47;
    if (x0 > x1 || y0 > y1) continue;
    groups.push({
      destId,
      linkX: b.linkX,
      linkY: b.linkY,
      entryX,
      entryY,
      dDirect,
      flowEt,
      maxR,
      profitR,
      allNonNegFlow: b.allNonNegFlow,
      count,
      x0,
      x1,
      y0,
      y1,
      upperPossible: b.upperPossible
    });
  }
  return groups;
}

function bestRelaySpotFor(
  terrain: RoomTerrain,
  groups: RelayDestGroup[],
  minScore: number,
  hubAnchor?: { x: number; y: number } | null
): PlacedSpot | null {
  let hasBest = false;
  let bestScore = minScore;
  let bestX = 0;
  let bestY = 0;
  let bestGi = 0;
  let bestDestId = "";

  const hubX0 = hubAnchor ? Math.max(2, Math.ceil(hubAnchor.x - RELAY_HUB_RANGE)) : 2;
  const hubX1 = hubAnchor ? Math.min(47, Math.floor(hubAnchor.x + RELAY_HUB_RANGE)) : 47;
  const hubY0 = hubAnchor ? Math.max(2, Math.ceil(hubAnchor.y - RELAY_HUB_RANGE)) : 2;
  const hubY1 = hubAnchor ? Math.min(47, Math.floor(hubAnchor.y + RELAY_HUB_RANGE)) : 47;

  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    if (g.allNonNegFlow && g.upperPossible - 0.0005 + 1e-9 < bestScore) continue;
    const gx0 = g.x0 > hubX0 ? g.x0 : hubX0;
    const gx1 = g.x1 < hubX1 ? g.x1 : hubX1;
    const gy0 = g.y0 > hubY0 ? g.y0 : hubY0;
    const gy1 = g.y1 < hubY1 ? g.y1 : hubY1;
    if (gx0 > gx1 || gy0 > gy1) continue;

    ensureRelayBuf(g.count);
    const { entryX, entryY, dDirect, flowEt, maxR, profitR, allNonNegFlow, count, linkX, linkY } = g;

    for (let x = gx0; x <= gx1; x++) {
      let colCount = 0;
      let cy0 = gy1 + 1;
      let cy1 = gy0 - 1;
      for (let j = 0; j < count; j++) {
        const ex = entryX[j];
        const dx = ex >= x ? ex - x : x - ex;
        if (dx > maxR[j]) continue;
        relayColIdx[colCount] = j;
        relayColDx[colCount] = dx;
        colCount++;
        const ey = entryY[j];
        if (allNonNegFlow) {
          const pr = profitR[j];
          if (flowEt[j] > 0 && pr >= 0 && dx <= pr) {
            const ly0 = Math.floor(ey - pr);
            const ly1 = Math.ceil(ey + pr);
            if (ly0 < cy0) cy0 = ly0;
            if (ly1 > cy1) cy1 = ly1;
          }
        } else {
          const mr = maxR[j];
          const ly0 = Math.floor(ey - mr);
          const ly1 = Math.ceil(ey + mr);
          if (ly0 < cy0) cy0 = ly0;
          if (ly1 > cy1) cy1 = ly1;
        }
      }
      if (colCount === 0) continue;
      if (cy0 < gy0) cy0 = gy0;
      if (cy1 > gy1) cy1 = gy1;
      if (cy0 > cy1) continue;

      const xBase = x * 50;
      const linkDx = linkX >= x ? linkX - x : x - linkX;

      if (colCount === 1) {
        const j0 = relayColIdx[0];
        const dx0 = relayColDx[0];
        const ex0 = entryX[j0];
        const ey0 = entryY[j0];
        const d0 = dDirect[j0];
        const f0 = flowEt[j0];
        if (f0 <= 0) continue;
        for (let y = cy0; y <= cy1; y++) {
          const key = xBase + y;
          let state = relayMask[key];
          if (state === 3) continue;
          if (state === 0) {
            const t = terrain.get(x, y);
            state = t === TERRAIN_MASK_WALL ? 3 : t === TERRAIN_MASK_SWAMP ? 2 : 1;
            relayMask[key] = state;
            if (state === 3) continue;
          }
          const dy0 = ey0 >= y ? ey0 - y : y - ey0;
          const dRelay = dx0 >= dy0 ? dx0 : dy0;
          if (dRelay + RELAY_MIN_SAVE > d0) continue;
          const dyLink = linkY >= y ? linkY - y : y - linkY;
          const rawRange = linkDx >= dyLink ? linkDx : dyLink;
          const linkRange = rawRange > 1 ? rawRange : 1;
          if (f0 > RELAY_CAP_FACTOR * (800 / linkRange) + 1e-9) continue;
          const swampPenalty = state === 2 ? 0.05 : 0;
          const savedDist = d0 - dRelay;
          const baseNet = f0 * savedDist * 0.002667 - f0 * 0.03 - swampPenalty - linkRange * 0.0005;
          if (baseNet + 1e-9 < bestScore) continue;
          const euclidTie = Math.hypot(ex0 - x, ey0 - y) * 0.0001;
          const netScore = f0 * savedDist * 0.002667 - euclidTie - f0 * 0.03 - swampPenalty - linkRange * 0.0005;
          if (
            netScore > bestScore ||
            (hasBest &&
              netScore === bestScore &&
              (x < bestX || (x === bestX && (y < bestY || (y === bestY && gi < bestGi)))))
          ) {
            hasBest = true;
            bestScore = netScore;
            bestX = x;
            bestY = y;
            bestGi = gi;
            bestDestId = g.destId;
          }
        }
        continue;
      }

      for (let y = cy0; y <= cy1; y++) {
        const key = xBase + y;
        let state = relayMask[key];
        if (state === 3) continue;
        if (state === 0) {
          const t = terrain.get(x, y);
          state = t === TERRAIN_MASK_WALL ? 3 : t === TERRAIN_MASK_SWAMP ? 2 : 1;
          relayMask[key] = state;
          if (state === 3) continue;
        }
        let c = 0;
        let sumFlow = 0;
        let upperGain = 0;
        for (let ci = 0; ci < colCount; ci++) {
          const j = relayColIdx[ci];
          const ey = entryY[j];
          const dy = ey >= y ? ey - y : y - ey;
          const dx = relayColDx[ci];
          const dRelay = dx >= dy ? dx : dy;
          const d = dDirect[j];
          if (dRelay + RELAY_MIN_SAVE > d) continue;
          const sd = d - dRelay;
          const f = flowEt[j];
          relayCandIdx[c] = j;
          relayCandSaved[c] = sd;
          relayCandFlow[c] = f;
          relayCandOrder[c] = c;
          c++;
          if (allNonNegFlow) {
            sumFlow += f;
            const gain = f * (sd * 0.002667 - 0.03);
            if (gain > 0) upperGain += gain;
          }
        }
        if (c === 0) continue;
        if (allNonNegFlow && sumFlow <= 0) continue;
        const dyLink = linkY >= y ? linkY - y : y - linkY;
        const rawRange = linkDx >= dyLink ? linkDx : dyLink;
        const linkRange = rawRange > 1 ? rawRange : 1;
        const swampPenalty = state === 2 ? 0.05 : 0;
        const rangePenalty = linkRange * 0.0005;
        if (allNonNegFlow && upperGain - swampPenalty - rangePenalty + 1e-9 < bestScore) continue;
        const linkCapEt = RELAY_CAP_FACTOR * (800 / linkRange);
        for (let i = 1; i < c; i++) {
          const cur = relayCandOrder[i];
          const curSaved = relayCandSaved[cur];
          const curFlow = relayCandFlow[cur];
          let k = i - 1;
          while (k >= 0) {
            const prev = relayCandOrder[k];
            const prevSaved = relayCandSaved[prev];
            if (prevSaved > curSaved || (prevSaved === curSaved && relayCandFlow[prev] >= curFlow)) break;
            relayCandOrder[k + 1] = prev;
            k--;
          }
          relayCandOrder[k + 1] = cur;
        }
        let totalFlow = 0;
        let grossSavedEt = 0;
        for (let i = 0; i < c; i++) {
          const k = relayCandOrder[i];
          const f = relayCandFlow[k];
          if (totalFlow + f > linkCapEt + 1e-9) continue;
          totalFlow += f;
          const j = relayCandIdx[k];
          const euclidTie = Math.hypot(entryX[j] - x, entryY[j] - y) * 0.0001;
          grossSavedEt += f * relayCandSaved[k] * 0.002667 - euclidTie;
        }
        if (totalFlow <= 0) continue;
        const netScore = grossSavedEt - totalFlow * 0.03 - swampPenalty - rangePenalty;
        if (
          netScore > bestScore ||
          (hasBest &&
            netScore === bestScore &&
            (x < bestX || (x === bestX && (y < bestY || (y === bestY && gi < bestGi)))))
        ) {
          hasBest = true;
          bestScore = netScore;
          bestX = x;
          bestY = y;
          bestGi = gi;
          bestDestId = g.destId;
        }
      }
    }
  }

  if (!hasBest) return null;
  return {
    structureType: STRUCTURE_LINK,
    x: bestX,
    y: bestY,
    score: bestScore,
    forNodeId: bestDestId
  };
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
  const terrain = Game.map.getRoomTerrain(graph.roomName);
  initRelayMask(graph, relays);

  const dDirectAll = new Float64Array(legs.length);
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i];
    dDirectAll[i] = cheb(l.entryX, l.entryY, l.destX, l.destY);
  }

  if (relays.length > 0) {
    const uncovered: RelayCandidateLeg[] = [];
    const uncoveredDirect: number[] = [];
    for (let i = 0; i < legs.length; i++) {
      const l = legs[i];
      const d = dDirectAll[i];
      let covered = false;
      for (const r of relays) {
        if (cheb(l.entryX, l.entryY, r.x, r.y) + RELAY_MIN_SAVE <= d) {
          covered = true;
          break;
        }
      }
      if (!covered) {
        uncovered.push(l);
        uncoveredDirect.push(d);
      }
    }
    if (uncovered.length > 0) {
      const uncoveredGroups = buildRelayGroups(uncovered, Float64Array.from(uncoveredDirect));
      if (hubAnchor) {
        const hubSpot = bestRelaySpotFor(terrain, uncoveredGroups, RELAY_MIN_SCORE, hubAnchor);
        if (hubSpot) return hubSpot;
      }
      const spot = bestRelaySpotFor(terrain, uncoveredGroups, RELAY_MIN_SCORE);
      if (spot) return spot;
    }
  }

  const allGroups = buildRelayGroups(legs, dDirectAll);
  if (hubAnchor) {
    const hubSpot = bestRelaySpotFor(terrain, allGroups, RELAY_MIN_SCORE, hubAnchor);
    if (hubSpot) return hubSpot;
  }
  return bestRelaySpotFor(terrain, allGroups, 0);
}

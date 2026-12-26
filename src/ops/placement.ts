/**
 * src/ops/placement.ts — brute-force every-tile spatial scoring (cached per room).
 *
 * High-leverage, permanent placements (extensions, source/controller containers,
 * and later links + terminals) earn a full 50x50 tile score rather than weak
 * heuristics. Results are cached per room so the one-time CPU burst pays back
 * over the entire life of the colony.
 */
import { Tile, planSacs, Sac } from "./sacs";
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
  spawns: PlacedSpot[];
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

/** BFS distances from (sx, sy) to every reachable tile in the 50x50 room. */
function bfsFrom(terrain: RoomTerrain, sx: number, sy: number): Float32Array {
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
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (!isWalkable(terrain, nx, ny)) continue;
        const idx = nx * 50 + ny;
        if (dist[idx] <= cd + 1) continue;
        dist[idx] = cd + 1;
        qx[tail] = nx;
        qy[tail] = ny;
        tail++;
      }
    }
  }
  return dist;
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

function openRing(terrain: RoomTerrain, x: number, y: number, solid: Set<number>): number | null {
  const open = RING.map(([dx, dy]) => ({ x: x + dx, y: y + dy })).filter(
    t => isWalkable(terrain, t.x, t.y) && !solid.has(t.x * 50 + t.y)
  );
  if (open.length === 0) return null;
  const seen = new Set<number>([0]);
  const queue = [0];
  while (queue.length > 0) {
    const i = queue.pop()!;
    open.forEach((t, j) => {
      if (!seen.has(j) && cheb(t.x, t.y, open[i].x, open[i].y) <= 1) {
        seen.add(j);
        queue.push(j);
      }
    });
  }
  return seen.size === open.length ? open.length : null;
}

function planSpawns(
  graph: NodeGraph,
  terrain: RoomTerrain,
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
  const standing = [
    ...(spawn.spawns ?? []).map(s => s.pos).filter(p => p.x !== spawn.x || p.y !== spawn.y),
    ...(graph.openSites ?? [])
      .filter(s => s.structureType === STRUCTURE_SPAWN && s.pos.roomName === graph.roomName)
      .map(s => s.pos)
  ];
  const spots = standing.slice(0, SPAWN_SPOTS).map(p => spot(p.x, p.y, 0));
  const solid = new Set<number>();
  for (const k of blocked) solid.add(k);
  for (const t of walkable) solid.delete(t.x * 50 + t.y);
  for (const sac of sacs) for (const t of sac.extensions) solid.add(t.x * 50 + t.y);
  for (const k of graph.obstaclePositions ?? []) solid.add(k);
  const lanes = new Set<number>();
  for (const sac of sacs) for (const t of sac.path) lanes.add(t.x * 50 + t.y);
  const keepClear: { x: number; y: number; r: number }[] = [
    { ...spawn, r: 1 },
    { ...bank, r: 1 },
    ...graph.sourceNodes.filter(s => s.room === graph.roomName).map(s => ({ x: s.x, y: s.y, r: 2 })),
    ...(ctrl ? [{ x: ctrl.x, y: ctrl.y, r: 3 }] : [])
  ];
  for (const s of spots) {
    solid.add(s.x * 50 + s.y);
    keepClear.push({ x: s.x, y: s.y, r: 1 });
  }
  const bankDist = bfsFrom(terrain, bank.x, bank.y);
  while (spots.length < SPAWN_SPOTS) {
    let best: PlacedSpot | null = null;
    for (let x = 2; x <= 47; x++) {
      for (let y = 2; y <= 47; y++) {
        const key = x * 50 + y;
        if (!isBuildable(terrain, x, y, solid) || lanes.has(key) || blocked.has(key)) continue;
        if (keepClear.some(c => cheb(x, y, c.x, c.y) <= c.r)) continue;
        const d = bankDist[key];
        if (!Number.isFinite(d)) continue;
        const exits = openRing(terrain, x, y, solid);
        if (exits === null || exits < SPAWN_EXITS) continue;
        const beside = RING.some(([dx, dy]) => lanes.has((x + dx) * 50 + y + dy)) ? 0.5 : 0;
        const score = -d + beside;
        if (!best || score > best.score) best = spot(x, y, score);
      }
    }
    if (!best) break;
    spots.push(best);
    solid.add(best.x * 50 + best.y);
    keepClear.push({ x: best.x, y: best.y, r: 1 });
  }
  return spots;
}

/** Score every tile in the room for containers and extensions (cached forever). */
export function computeRoomPlacement(graph: NodeGraph): RoomPlacement {
  const cached = placementCache.get(graph.roomName);
  if (cached) return cached;

  const c0 = Game.cpu.getUsed();
  const terrain = Game.map.getRoomTerrain(graph.roomName);
  const spawn = graph.spawnNode;
  const ctrl = graph.controllerNode;

  const blocked = new Set<number>();
  if (spawn) blocked.add(spawn.x * 50 + spawn.y);
  if (ctrl) blocked.add(ctrl.x * 50 + ctrl.y);
  for (const s of graph.sourceNodes) blocked.add(s.x * 50 + s.y);

  const spawnDist = spawn ? bfsFrom(terrain, spawn.x, spawn.y) : new Float32Array(2500);

  // 1. Source container spots: score every adjacent tile, pick closest walkable to spawn.
  const sourceContainers: Record<string, PlacedSpot> = {};
  for (const src of graph.sourceNodes) {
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
  if (ctrl) {
    for (let dx = -3; dx <= 3; dx++) {
      for (let dy = -3; dy <= 3; dy++) {
        const r = Math.max(Math.abs(dx), Math.abs(dy));
        if (r < 2 || r > 3) continue;
        const x = ctrl.x + dx;
        const y = ctrl.y + dy;
        if (!isBuildable(terrain, x, y, blocked)) continue;
        const d = spawnDist[x * 50 + y];
        if (!Number.isFinite(d)) continue;
        // Prefer range 2 (more adjacent tiles inside range 3 of controller).
        const rangeBonus = r === 2 ? 0.5 : 0;
        const swPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 0.5 : 0;
        const score = -d + rangeBonus - swPenalty;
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
        const adjCont = controllerContainer && cheb(x, y, controllerContainer.x, controllerContainer.y) <= 1 ? 1.5 : 0;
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
    spawnLink = { structureType: STRUCTURE_LINK, x: spawn.link.pos.x, y: spawn.link.pos.y, score: 0, forNodeId: spawn.id };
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
  const sacs =
    spawn && ctrl
      ? planSacs({
          terrain,
          spawn,
          bank: storage ?? spawn,
          controller: ctrl,
          sources: graph.sourceNodes.filter(s => s.room === graph.roomName),
          obstacles: [controllerLink, spawnLink, terminal, tellerPost, ...Object.values(sourceLinks)].filter(t => t !== null) as Tile[],
          taken: [controllerContainer, ...Object.values(sourceContainers)].filter((t): t is PlacedSpot => t !== null),
          count: EXTENSION_SPOTS
        })
      : [];
  const extensions: PlacedSpot[] = [];
  for (const sac of sacs) {
    for (const t of sac.extensions) {
      extensions.push({ structureType: STRUCTURE_EXTENSION, x: t.x, y: t.y, score: -extensions.length, forNodeId: spawn!.id });
    }
  }

  const spawns =
    spawn && ctrl
      ? planSpawns(
          graph,
          terrain,
          spawn,
          ctrl,
          storage ?? spawn,
          blocked,
          sacs,
          [controllerContainer, ...Object.values(sourceContainers)].filter((t): t is PlacedSpot => t !== null)
        )
      : [];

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
    spawns,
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

/** Brute-force what-if over every open buildable tile in the 50x50 room to find
 *  the single relay link position that maximizes net saved hauling energy
 *  (accounting for rerouted legs, link cooldown cap 800/range, and 3% link tax). */
export function computeBestRelaySpot(
  graph: NodeGraph,
  legs: RelayCandidateLeg[]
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
      const key = x * 50 + y;
      if (blocked.has(key)) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      // Avoid crowding spawn or controller ring, and never sit on a source tile.
      if (spawn && cheb(x, y, spawn.x, spawn.y) <= 3) continue;
      if (ctrl && cheb(x, y, ctrl.x, ctrl.y) <= 3) continue;
      if (homeSources.some(s => cheb(x, y, s.x, s.y) <= 2)) continue;
      const swampPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 0.05 : 0;

      for (const destId of destIds) {
        let totalFlow = 0;
        let weightedSaved = 0;
        let linkX = x;
        let linkY = y;
        let served = 0;

        for (let i = 0; i < legs.length; i++) {
          const l = legs[i];
          if (l.destId !== destId) continue;
          linkX = l.destLinkX;
          linkY = l.destLinkY;
          const dDirect = cheb(l.entryX, l.entryY, l.destX, l.destY);
          const dRelay = cheb(l.entryX, l.entryY, x, y);
          // Require >= 6 tiles saved inside the home room (12 round-trip).
          if (dRelay + 6 > dDirect) continue;
          const savedDist = dDirect - dRelay;
          // Plain 1C:1M haul cost ~ 0.27% per tile (round-trip 2*d/50 * 100/1500).
          const euclidTie = Math.hypot(l.entryX - x, l.entryY - y) * 0.0001;
          weightedSaved += l.flowEt * savedDist * 0.002667 - euclidTie;
          totalFlow += l.flowEt;
          served++;
        }

        if (served === 0 || totalFlow <= 0) continue;
        const linkRange = Math.max(1, cheb(x, y, linkX, linkY));
        const linkCapEt = 800 / linkRange;
        const effectiveFlow = Math.min(totalFlow, linkCapEt);
        const capScale = effectiveFlow / totalFlow;
        const grossSavedEt = weightedSaved * capScale;
        const linkTaxEt = effectiveFlow * 0.03;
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

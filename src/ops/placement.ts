/**
 * src/ops/placement.ts — brute-force every-tile spatial scoring (cached per room).
 *
 * High-leverage, permanent placements (extensions, source/controller containers,
 * and later links + terminals) earn a full 50x50 tile score rather than weak
 * heuristics. Results are cached per room so the one-time CPU burst pays back
 * over the entire life of the colony.
 */
import { NodeGraph, WorldNode } from "./types";

export interface PlacedSpot {
  structureType: BuildableStructureConstant;
  x: number;
  y: number;
  score: number;
  /** Which node this structure serves (for audit/reconciliation). */
  forNodeId: string;
}

export interface RoomPlacement {
  extensions: PlacedSpot[];
  sourceContainers: Record<string, PlacedSpot>;
  controllerContainer: PlacedSpot | null;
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

  // 3. Brute-force extension scoring across EVERY buildable tile in the 50x50 room.
  //    Checkerboard parity keeps diagonal walkways open so haulers never get boxed in!
  const candidates: PlacedSpot[] = [];
  if (spawn) {
    for (let x = 2; x <= 47; x++) {
      for (let y = 2; y <= 47; y++) {
        if (!isBuildable(terrain, x, y, blocked)) continue;
        const dSpawn = spawnDist[x * 50 + y];
        if (!Number.isFinite(dSpawn) || dSpawn < 2) continue;
        // Keep a 1-tile breathing ring around spawn & sources, and avoid blocking controller ring.
        if (ctrl && cheb(x, y, ctrl.x, ctrl.y) <= 2) continue;
        if (graph.sourceNodes.some((s: WorldNode) => cheb(x, y, s.x, s.y) <= 2)) continue;
        // Checkerboard spacing leaves guaranteed movement channels across the entire cluster.
        const parity = ((x + y) & 1) === ((spawn.x + spawn.y) & 1);
        const swampPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 1.5 : 0;
        const parityPenalty = parity ? 0 : 100;
        const score = -(dSpawn + swampPenalty + parityPenalty);
        candidates.push({ structureType: STRUCTURE_EXTENSION, x, y, score, forNodeId: spawn.id });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  const placement: RoomPlacement = {
    extensions: candidates.slice(0, 60),
    sourceContainers,
    controllerContainer,
    computeCpu: Game.cpu.getUsed() - c0
  };
  placementCache.set(graph.roomName, placement);
  return placement;
}

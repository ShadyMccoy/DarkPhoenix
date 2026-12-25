/**
 * src/ops/sacs.ts — extension "sacs": a straight diagonal spine of walkable
 * tiles with extensions on every open side. A sac is one unit with one fixed
 * path from the bank to its tail; the filler walks out along it and back.
 */

export interface Tile {
  x: number;
  y: number;
}

export interface Sac {
  /** Tiles from beside the bank to the tail; `path[mouth..]` is the spine. */
  path: Tile[];
  mouth: number;
  /** Ordered from the mouth outward. */
  extensions: Tile[];
}

export interface SacInput {
  terrain: { get(x: number, y: number): number };
  spawn: Tile;
  bank: Tile;
  controller: Tile;
  sources: Tile[];
  /** Tiles other planned structures will stand on. */
  obstacles: Tile[];
  /** Tiles planned containers occupy: walkable, not buildable. */
  taken: Tile[];
  count: number;
}

const WALL = 1;
const SWAMP = 2;
const MAX_SPINE = 6;
const MAX_APPROACH = 24;
const MIN_SAC = 4;
/** No sac holds more, so no mouth further than this bound can still win. */
const SAC_LIMIT = 30;
const DIAGONALS = [
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1]
];

const key = (x: number, y: number): number => x * 50 + y;
const cheb = (a: Tile, b: Tile): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** Weighted walk from `origin` (plain 1, swamp 5): parent tile of every reached tile. */
function walk(terrain: SacInput["terrain"], origin: Tile, blocked: Set<number>): { dist: number[]; parent: number[] } {
  const dist: number[] = new Array(2500).fill(Infinity);
  const parent: number[] = new Array(2500).fill(-1);
  const start = key(origin.x, origin.y);
  dist[start] = 0;
  const buckets: number[][] = [[start]];
  for (let d = 0; d < buckets.length; d++) {
    for (const cur of buckets[d] ?? []) {
      if (dist[cur] !== d) continue;
      const cx = (cur / 50) | 0;
      const cy = cur % 50;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || x > 49 || y < 0 || y > 49) continue;
          const k = key(x, y);
          const t = terrain.get(x, y);
          if (t === WALL || blocked.has(k)) continue;
          const nd = d + (t === SWAMP ? 5 : 1);
          if (nd >= dist[k]) continue;
          dist[k] = nd;
          parent[k] = cur;
          (buckets[nd] ?? (buckets[nd] = [])).push(k);
        }
      }
    }
  }
  return { dist, parent };
}

/** Tiles from just after the walk's origin to `end`. */
function trace(parent: number[], end: number): Tile[] {
  const out: Tile[] = [];
  for (let k = end; parent[k] >= 0; k = parent[k]) out.push({ x: (k / 50) | 0, y: k % 50 });
  return out.reverse();
}

/** The routes haulers and upgraders walk: walkable, never built on. */
function highways(input: SacInput, blocked: Set<number>): Set<number> {
  const { dist, parent } = walk(input.terrain, input.bank, blocked);
  const lanes = new Set<number>();
  const pave = (ends: number[]): void => {
    let best = -1;
    for (const k of ends) if (Number.isFinite(dist[k]) && (best < 0 || dist[k] < dist[best])) best = k;
    if (best >= 0) for (const t of trace(parent, best)) lanes.add(key(t.x, t.y));
  };
  for (const target of [input.controller, ...input.sources]) {
    const ring: number[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) ring.push(key(target.x + dx, target.y + dy));
    }
    pave(ring);
  }
  const line = Array.from({ length: 50 }, (_, i) => i);
  pave(line.map(i => key(i, 0)));
  pave(line.map(i => key(i, 49)));
  pave(line.map(i => key(0, i)));
  pave(line.map(i => key(49, i)));
  return lanes;
}

export function planSacs(input: SacInput): Sac[] {
  const { terrain, spawn, bank, controller, sources } = input;
  /** Unwalkable: structures already decided and the extensions claimed so far. */
  const blocked = new Set<number>([spawn, bank, controller, ...sources, ...input.obstacles].map(t => key(t.x, t.y)));
  const roads = highways(input, blocked);
  /** Walkable but never built on: haul routes, containers, earlier sac paths. */
  const lanes = new Set<number>(roads);
  for (const t of input.taken) lanes.add(key(t.x, t.y));
  const spines = new Set<number>();

  /** Ground an extension could ever stand on, whatever is claimed later. */
  const ground = new Uint8Array(2500);
  for (let x = 2; x <= 47; x++) {
    for (let y = 2; y <= 47; y++) {
      const t = { x, y };
      const kept = cheb(t, bank) <= 2 || cheb(t, spawn) <= 1 || cheb(t, controller) <= 3;
      if (!kept && terrain.get(x, y) !== WALL && !sources.some(s => cheb(t, s) <= 2)) ground[key(x, y)] = 1;
    }
  }
  const buildable = (x: number, y: number): boolean => {
    const k = key(x, y);
    return ground[k] === 1 && !blocked.has(k) && !lanes.has(k) && !spines.has(k);
  };

  const sacs: Sac[] = [];
  let total = 0;
  while (total < input.count) {
    const { dist, parent } = walk(terrain, bank, blocked);
    let best: Sac | null = null;
    let bestCost = Infinity;
    for (let m = 0; m < 2500; m++) {
      if (dist[m] === 0 || dist[m] > MAX_APPROACH) continue;
      if ((2 * dist[m] + SAC_LIMIT) / SAC_LIMIT >= bestCost) continue;
      const approach = trace(parent, m);
      const mouth = approach.length - 1;
      const onApproach = new Set(approach.map(t => key(t.x, t.y)));
      for (const [sx, sy] of DIAGONALS) {
        const spine: Tile[] = [];
        const claimed = new Set<number>();
        const extensions: Tile[] = [];
        let swamps = 0;
        for (let i = 0; i < MAX_SPINE; i++) {
          const x = approach[mouth].x + sx * i;
          const y = approach[mouth].y + sy * i;
          const k = key(x, y);
          if (x < 1 || x > 48 || y < 1 || y > 48 || terrain.get(x, y) === WALL || blocked.has(k)) break;
          // The mouth and spine stay off the bank's own ring.
          if (cheb({ x, y }, bank) <= 1) break;
          if (i > 0 && (spines.has(k) || roads.has(k) || onApproach.has(k))) break;
          spine.push({ x, y });
          if (terrain.get(x, y) === SWAMP) swamps++;
          // An extension claimed for an earlier spine tile is now on the spine.
          if (claimed.delete(k)) extensions.splice(extensions.findIndex(e => e.x === x && e.y === y), 1);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              const ex = x + dx;
              const ey = y + dy;
              const e = key(ex, ey);
              if ((dx === 0 && dy === 0) || claimed.has(e) || onApproach.has(e) || !buildable(ex, ey)) continue;
              if (spine.some(t => t.x === ex && t.y === ey)) continue;
              claimed.add(e);
              extensions.push({ x: ex, y: ey });
            }
          }
          if (extensions.length < MIN_SAC) continue;
          const travel = dist[m] + i + swamps * 4;
          const cost = (2 * travel + extensions.length) / extensions.length;
          if (cost < bestCost - 1e-9) {
            bestCost = cost;
            best = { path: [...approach, ...spine.slice(1)], mouth, extensions: [...extensions] };
          }
        }
      }
    }
    if (!best) break;
    for (const t of best.path) lanes.add(key(t.x, t.y));
    for (const t of best.path.slice(best.mouth)) spines.add(key(t.x, t.y));
    for (const t of best.extensions) blocked.add(key(t.x, t.y));
    total += best.extensions.length;
    sacs.push(best);
  }
  return sacs;
}

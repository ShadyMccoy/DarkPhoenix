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

const INF = 0x3fffffff;
const X_OF = new Uint8Array(2500);
const Y_OF = new Uint8Array(2500);
for (let x = 0; x < 50; x++) {
  for (let y = 0; y < 50; y++) {
    const k = x * 50 + y;
    X_OF[k] = x;
    Y_OF[k] = y;
  }
}

const key = (x: number, y: number): number => x * 50 + y;
const cheb = (ax: number, ay: number, bx: number, by: number): number => Math.max(Math.abs(ax - bx), Math.abs(ay - by));

const walkDist = new Int32Array(2500);
const walkParent = new Int16Array(2500);
const distHead = new Int16Array(MAX_APPROACH + 1);
const distNext = new Int16Array(2500);
const approachStamp = new Int32Array(2500);
const claimedStamp = new Int32Array(2500);
const spineStamp = new Int32Array(2500);
const approachBuf = new Int16Array(64);
const spineBuf = new Int16Array(MAX_SPINE);
const extBuf = new Int16Array(64);
const bestApproachBuf = new Int16Array(64);
const bestSpineBuf = new Int16Array(MAX_SPINE);
const bestExtBuf = new Int16Array(64);
let stampSeq = 0;

function nextStamp(): number {
  if (++stampSeq > 0x70000000) {
    approachStamp.fill(0);
    claimedStamp.fill(0);
    spineStamp.fill(0);
    stampSeq = 1;
  }
  return stampSeq;
}

/** Weighted walk from `origin` (plain 1, swamp 5): parent tile of every reached tile. */
function walk(
  terrainGrid: Uint8Array,
  origin: number,
  blocked: Uint8Array,
  maxDist: number
): { dist: Int32Array; parent: Int16Array } {
  walkDist.fill(INF);
  walkParent.fill(-1);
  walkDist[origin] = 0;
  const buckets: number[][] = [[origin]];
  for (let d = 0; d < buckets.length && d <= maxDist; d++) {
    const bucket = buckets[d];
    if (!bucket) continue;
    for (const cur of bucket) {
      if (walkDist[cur] !== d) continue;
      const cx = X_OF[cur];
      const cy = Y_OF[cur];
      const x0 = cx > 0 ? cx - 1 : 0;
      const x1 = cx < 49 ? cx + 1 : 49;
      const y0 = cy > 0 ? cy - 1 : 0;
      const y1 = cy < 49 ? cy + 1 : 49;
      for (let x = x0; x <= x1; x++) {
        const base = x * 50;
        for (let y = y0; y <= y1; y++) {
          const k = base + y;
          const t = terrainGrid[k];
          if (t === WALL || blocked[k]) continue;
          const nd = d + (t === SWAMP ? 5 : 1);
          if (nd >= walkDist[k]) continue;
          walkDist[k] = nd;
          walkParent[k] = cur;
          if (nd <= maxDist) {
            let nextBucket = buckets[nd];
            if (!nextBucket) {
              nextBucket = [];
              buckets[nd] = nextBucket;
            }
            nextBucket.push(k);
          }
        }
      }
    }
  }
  return { dist: walkDist, parent: walkParent };
}

/** Tile indices from just after the walk's origin to `end` written into `buf`. */
function traceInto(parent: Int16Array, end: number, buf: Int16Array): number {
  let len = 0;
  for (let k = end; parent[k] >= 0; k = parent[k]) buf[len++] = k;
  for (let i = 0, j = len - 1; i < j; i++, j--) {
    const tmp = buf[i];
    buf[i] = buf[j];
    buf[j] = tmp;
  }
  return len;
}

/** The routes haulers and upgraders walk: walkable, never built on. */
function paveHighways(input: SacInput, dist: Int32Array, parent: Int16Array, roads: Uint8Array): void {
  const pave = (best: number): void => {
    if (best < 0) return;
    for (let k = best; parent[k] >= 0; k = parent[k]) roads[k] = 1;
  };
  for (const target of [input.controller, ...input.sources]) {
    let best = -1;
    let bestD = INF;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const x = target.x + dx;
        const y = target.y + dy;
        if (x < 0 || x > 49 || y < 0 || y > 49) continue;
        const k = key(x, y);
        const d = dist[k];
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
    }
    pave(best);
  }
  const paveEdge = (fixed: number, isRow: boolean): void => {
    let best = -1;
    let bestD = INF;
    for (let i = 0; i < 50; i++) {
      const k = isRow ? key(i, fixed) : key(fixed, i);
      const d = dist[k];
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    pave(best);
  };
  paveEdge(0, true);
  paveEdge(49, true);
  paveEdge(0, false);
  paveEdge(49, false);
}

export function planSacs(input: SacInput): Sac[] {
  const { terrain, spawn, bank, controller, sources } = input;
  const terrainGrid = new Uint8Array(2500);
  const blocked = new Uint8Array(2500);
  const roads = new Uint8Array(2500);
  const spines = new Uint8Array(2500);
  const unbuildable = new Uint8Array(2500);

  for (let x = 0; x < 50; x++) {
    const base = x * 50;
    for (let y = 0; y < 50; y++) {
      const k = base + y;
      const t = terrain.get(x, y);
      terrainGrid[k] = t;
      if (x < 2 || x > 47 || y < 2 || y > 47 || t === WALL) unbuildable[k] = 1;
    }
  }

  const markKeepOut = (tx: number, ty: number, r: number): void => {
    const x0 = Math.max(0, tx - r);
    const x1 = Math.min(49, tx + r);
    const y0 = Math.max(0, ty - r);
    const y1 = Math.min(49, ty + r);
    for (let x = x0; x <= x1; x++) {
      const base = x * 50;
      for (let y = y0; y <= y1; y++) unbuildable[base + y] = 1;
    }
  };

  for (const t of [spawn, bank, controller, ...sources, ...input.obstacles]) {
    const k = key(t.x, t.y);
    blocked[k] = 1;
    unbuildable[k] = 1;
  }
  markKeepOut(bank.x, bank.y, 2);
  markKeepOut(spawn.x, spawn.y, 1);
  markKeepOut(controller.x, controller.y, 3);
  for (const s of sources) markKeepOut(s.x, s.y, 2);

  const bankKey = key(bank.x, bank.y);
  let walked = walk(terrainGrid, bankKey, blocked, INF);
  paveHighways(input, walked.dist, walked.parent, roads);
  for (let k = 0; k < 2500; k++) {
    if (roads[k]) unbuildable[k] = 1;
  }
  for (const t of input.taken) unbuildable[key(t.x, t.y)] = 1;

  const sacs: Sac[] = [];
  let total = 0;
  let firstIter = true;
  while (total < input.count) {
    if (!firstIter) {
      walked = walk(terrainGrid, bankKey, blocked, MAX_APPROACH);
    }
    firstIter = false;
    const { dist, parent } = walked;

    distHead.fill(-1);
    for (let m = 2499; m >= 0; m--) {
      const d = dist[m];
      if (d > 0 && d <= MAX_APPROACH) {
        distNext[m] = distHead[d];
        distHead[d] = m;
      }
    }

    let bestCost = Infinity;
    let bestApproachLen = 0;
    let bestSpineLen = 0;
    let bestExtLen = 0;

    for (let d = 1; d <= MAX_APPROACH; d++) {
      if ((2 * d + SAC_LIMIT) / SAC_LIMIT >= bestCost) break;
      for (let m = distHead[d]; m >= 0; m = distNext[m]) {
        const mx = X_OF[m];
        const my = Y_OF[m];
        if (cheb(mx, my, bank.x, bank.y) <= 1) continue;
        const approachLen = traceInto(parent, m, approachBuf);
        const aStamp = nextStamp();
        for (let a = 0; a < approachLen; a++) approachStamp[approachBuf[a]] = aStamp;

        for (const [sx, sy] of DIAGONALS) {
          const cStamp = nextStamp();
          const sStamp = cStamp;
          let spineLen = 0;
          let extLen = 0;
          let swamps = 0;

          for (let i = 0; i < MAX_SPINE; i++) {
            const x = mx + sx * i;
            const y = my + sy * i;
            if (x < 1 || x > 48 || y < 1 || y > 48) break;
            const k = key(x, y);
            const t = terrainGrid[k];
            if (t === WALL || blocked[k]) break;
            if (cheb(x, y, bank.x, bank.y) <= 1) break;
            if (i > 0 && (spines[k] || roads[k] || approachStamp[k] === aStamp)) break;
            spineBuf[spineLen++] = k;
            spineStamp[k] = sStamp;
            if (i > 0 && t === SWAMP) swamps++;
            if (claimedStamp[k] === cStamp) {
              claimedStamp[k] = 0;
              for (let ei = 0; ei < extLen; ei++) {
                if (extBuf[ei] === k) {
                  for (let ej = ei + 1; ej < extLen; ej++) extBuf[ej - 1] = extBuf[ej];
                  extLen--;
                  break;
                }
              }
            }
            for (let dx = -1; dx <= 1; dx++) {
              const ex = x + dx;
              const base = ex * 50;
              for (let dy = -1; dy <= 1; dy++) {
                if (dx === 0 && dy === 0) continue;
                const e = base + y + dy;
                if (
                  unbuildable[e] ||
                  claimedStamp[e] === cStamp ||
                  approachStamp[e] === aStamp ||
                  spineStamp[e] === sStamp
                ) {
                  continue;
                }
                claimedStamp[e] = cStamp;
                extBuf[extLen++] = e;
              }
            }
            if (extLen < MIN_SAC) continue;
            const travel = d + i + swamps * 4;
            const cost = (2 * travel + extLen) / extLen;
            if (cost < bestCost - 1e-9) {
              bestCost = cost;
              bestApproachLen = approachLen;
              bestSpineLen = spineLen;
              bestExtLen = extLen;
              for (let a = 0; a < approachLen; a++) bestApproachBuf[a] = approachBuf[a];
              for (let si = 0; si < spineLen; si++) bestSpineBuf[si] = spineBuf[si];
              for (let ei = 0; ei < extLen; ei++) bestExtBuf[ei] = extBuf[ei];
            }
          }
        }
      }
    }

    if (bestExtLen === 0) break;
    const mouth = bestApproachLen - 1;
    const path: Tile[] = [];
    for (let a = 0; a < bestApproachLen; a++) {
      const k = bestApproachBuf[a];
      unbuildable[k] = 1;
      path.push({ x: X_OF[k], y: Y_OF[k] });
    }
    for (let si = 0; si < bestSpineLen; si++) {
      const k = bestSpineBuf[si];
      spines[k] = 1;
      unbuildable[k] = 1;
      if (si > 0) path.push({ x: X_OF[k], y: Y_OF[k] });
    }
    const extensions: Tile[] = [];
    for (let ei = 0; ei < bestExtLen; ei++) {
      const k = bestExtBuf[ei];
      blocked[k] = 1;
      unbuildable[k] = 1;
      extensions.push({ x: X_OF[k], y: Y_OF[k] });
    }
    total += extensions.length;
    sacs.push({ path, mouth, extensions });
  }
  return sacs;
}

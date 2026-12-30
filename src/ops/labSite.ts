import type { RoomPlacement } from "./placement";
import type { Tile } from "./sacs";
import type { NodeGraph } from "./types";

export interface LabSite {
  terminal: Tile;
  /** Where the lab tender stands; the first touches the terminal. */
  posts: [Tile, Tile];
  /** Build order: any prefix of three or more can react together. */
  labs: Tile[];
  /** Walkway from the posts to the bank, kept clear of buildings. */
  access: Tile[];
}

interface LabGround {
  terrain: { get(x: number, y: number): number };
  bank: Tile;
  /** Tiles no lab, terminal or post may use. */
  taken: Set<number>;
  /** Tiles no creep can walk through. */
  solid: Set<number>;
  /** Places creeps must still be able to walk to from the bank. */
  mustReach: Tile[];
  standingLabs: Tile[];
}

const WALL = 1;
const SWAMP = 2;
const REACH = 2;
const SEARCH_WALK = 30;
const MAX_LABS = 10;
const MIN_LABS = 3;
const STANDING_WORTH = 1000;
const LAB_WORTH = 10;
const DETOUR_LIMIT = 4;
const NEAR_BANK = 12;
const WALK_WORTH = 1;
/** Two swamp posts cost about a hundredth of the output: less than any lab. */
const SWAMP_POST = 4;

const INF = 0x3fffffff;
const DK = [-51, -50, -49, -1, 1, 49, 50, 51];
const X_OF = new Uint8Array(2500);
const Y_OF = new Uint8Array(2500);
for (let x = 0; x < 50; x++) {
  for (let y = 0; y < 50; y++) {
    const k = x * 50 + y;
    X_OF[k] = x;
    Y_OF[k] = y;
  }
}

const key = (t: Tile): number => t.x * 50 + t.y;
const rangeKey = (a: number, b: number): number => Math.max(Math.abs(X_OF[a] - X_OF[b]), Math.abs(Y_OF[a] - Y_OF[b]));
const tileOf = (k: number): Tile => ({ x: X_OF[k], y: Y_OF[k] });

function walkInto(
  terrainGrid: Uint8Array,
  solidGrid: Uint8Array,
  origin: number,
  extraStamp: Int32Array | null,
  extraId: number,
  dist: Int32Array,
  parent: Int16Array,
  queue: Int16Array
): void {
  dist.fill(INF);
  parent.fill(-1);
  dist[origin] = 0;
  let head = 0;
  let tail = 0;
  queue[tail++] = origin;
  while (head < tail) {
    const at = queue[head++];
    const ax = X_OF[at];
    const ay = Y_OF[at];
    const nextDist = dist[at] + 1;
    const x0 = ax > 1 ? ax - 1 : 1;
    const x1 = ax < 48 ? ax + 1 : 48;
    const y0 = ay > 1 ? ay - 1 : 1;
    const y1 = ay < 48 ? ay + 1 : 48;
    for (let x = x0; x <= x1; x++) {
      const base = x * 50;
      for (let y = y0; y <= y1; y++) {
        const k = base + y;
        if (dist[k] < INF || terrainGrid[k] === WALL || solidGrid[k]) continue;
        if (extraStamp !== null && extraStamp[k] === extraId) continue;
        dist[k] = nextDist;
        parent[k] = at;
        queue[tail++] = k;
      }
    }
  }
}

function pathTo(parent: Int16Array, end: number, skipA: number, skipB: number): Tile[] {
  const path: Tile[] = [];
  for (let k = end; parent[k] >= 0; k = parent[k]) {
    if (k !== skipA && k !== skipB) path.push(tileOf(k));
  }
  return path;
}

function nearestDist(dist: Int32Array, target: number): number {
  let best = dist[target];
  const tx = X_OF[target];
  const ty = Y_OF[target];
  const x0 = tx > 0 ? tx - 1 : 0;
  const x1 = tx < 49 ? tx + 1 : 49;
  const y0 = ty > 0 ? ty - 1 : 0;
  const y1 = ty < 49 ? ty + 1 : 49;
  for (let x = x0; x <= x1; x++) {
    const base = x * 50;
    for (let y = y0; y <= y1; y++) {
      const d = dist[base + y] + 1;
      if (d < best) best = d;
    }
  }
  return best;
}

function besideKey(dist: Int32Array, target: number): number {
  let best = target;
  let bestD = dist[target];
  const tx = X_OF[target];
  const ty = Y_OF[target];
  const x0 = tx > 0 ? tx - 1 : 0;
  const x1 = tx < 49 ? tx + 1 : 49;
  const y0 = ty > 0 ? ty - 1 : 0;
  const y1 = ty < 49 ? ty + 1 : 49;
  for (let x = x0; x <= x1; x++) {
    const base = x * 50;
    for (let y = y0; y <= y1; y++) {
      const k = base + y;
      if (dist[k] < bestD) {
        bestD = dist[k];
        best = k;
      }
    }
  }
  return best;
}

function sideDist(dist: Int32Array, fixed: number, isRow: boolean): number {
  let best = INF;
  for (let i = 1; i <= 48; i++) {
    const d = dist[isRow ? i * 50 + fixed : fixed * 50 + i];
    if (d < best) best = d;
  }
  return best;
}

/** Walks from the bank to each place that matters and to each side of the room. */
function routes(dist: Int32Array, placeKeys: Int16Array): number[] {
  const out = new Array<number>(placeKeys.length + 4);
  for (let i = 0; i < placeKeys.length; i++) out[i] = nearestDist(dist, placeKeys[i]);
  out[placeKeys.length] = sideDist(dist, 1, true);
  out[placeKeys.length + 1] = sideDist(dist, 48, true);
  out[placeKeys.length + 2] = sideDist(dist, 1, false);
  out[placeKeys.length + 3] = sideDist(dist, 48, false);
  return out;
}

function routesOk(afterDist: Int32Array, placeKeys: Int16Array, beforeRoutes: number[]): boolean {
  const n = placeKeys.length;
  for (let i = 0; i < n; i++) {
    const was = beforeRoutes[i];
    if (was < INF && nearestDist(afterDist, placeKeys[i]) > was + DETOUR_LIMIT) return false;
  }
  if (beforeRoutes[n] < INF && sideDist(afterDist, 1, true) > beforeRoutes[n] + DETOUR_LIMIT) return false;
  if (beforeRoutes[n + 1] < INF && sideDist(afterDist, 48, true) > beforeRoutes[n + 1] + DETOUR_LIMIT) return false;
  if (beforeRoutes[n + 2] < INF && sideDist(afterDist, 1, false) > beforeRoutes[n + 2] + DETOUR_LIMIT) return false;
  if (beforeRoutes[n + 3] < INF && sideDist(afterDist, 48, false) > beforeRoutes[n + 3] + DETOUR_LIMIT) return false;
  return true;
}

/** Exact upper bound on `away` for `MAX_LABS` around a terminal at range `r` from the bank. */
function maxAwayForRange(r: number): number {
  const d3 = r + 3 < NEAR_BANK ? r + 3 : NEAR_BANK;
  const d2 = r + 2 < NEAR_BANK ? r + 2 : NEAR_BANK;
  const d1 = r + 1 < NEAR_BANK ? r + 1 : NEAR_BANK;
  return (5 * d3 + 4 * d2 + d1) / MAX_LABS;
}

const MAX_SPOTS = 12;
const spotKeysBuf = new Int16Array(MAX_SPOTS);
const spotAwayBuf = new Uint8Array(MAX_SPOTS);
const activeKeysBuf = new Int16Array(MAX_SPOTS);
const activeXBuf = new Uint8Array(MAX_SPOTS);
const activeYBuf = new Uint8Array(MAX_SPOTS);
const activeBothBuf = new Uint8Array(MAX_SPOTS);
const activeRankBuf = new Int8Array(MAX_SPOTS);
const adjBuf = new Uint8Array(MAX_SPOTS * MAX_SPOTS);
const restBuf = new Uint8Array(MAX_SPOTS);
const spotDoorIdxBuf = new Uint8Array(MAX_SPOTS);
const spotDoorDistBuf = new Int32Array(MAX_SPOTS);
const ringStamp = new Int32Array(2500);
const builtStamp = new Int32Array(2500);
let ringStampId = 0;
let builtStampId = 0;

function nextRingStamp(): number {
  if (++ringStampId > 0x70000000) {
    ringStamp.fill(0);
    ringStampId = 1;
  }
  return ringStampId;
}

function nextBuiltStamp(): number {
  if (++builtStampId > 0x70000000) {
    builtStamp.fill(0);
    builtStampId = 1;
  }
  return builtStampId;
}

interface LabContext {
  terrainGrid: Uint8Array;
  solidGrid: Uint8Array;
  usableGrid: Uint8Array;
  standingGrid: Uint8Array;
  bankKey: number;
  bankX: number;
  bankY: number;
  mustReachKeys: Int16Array;
  beforeDist: Int32Array;
  beforeRoutes: number[];
  afterDist: Int32Array;
  afterParent: Int16Array;
  bfsQueue: Int16Array;
}

interface Candidate {
  termKey: number;
  firstKey: number;
  secondKey: number;
  labKeys: number[];
  score: number;
}

/** Two shared feeders reach every lab kept; the third lab completes the ring. */
function arrangeKeys(
  spotCount: number,
  skipIdx: number,
  firstKey: number,
  secondKey: number,
  standingGrid: Uint8Array
): number[] | null {
  const fx = X_OF[firstKey];
  const fy = Y_OF[firstKey];
  const sx = X_OF[secondKey];
  const sy = Y_OF[secondKey];
  let n = 0;
  for (let i = 0; i < spotCount; i++) {
    if (i === skipIdx) continue;
    const k = spotKeysBuf[i];
    const kx = X_OF[k];
    const ky = Y_OF[k];
    activeKeysBuf[n] = k;
    activeXBuf[n] = kx;
    activeYBuf[n] = ky;
    const df = Math.max(Math.abs(kx - fx), Math.abs(ky - fy));
    const ds = Math.max(Math.abs(kx - sx), Math.abs(ky - sy));
    activeBothBuf[n] = df <= 1 && ds <= 1 ? 1 : 0;
    activeRankBuf[n] = (standingGrid[k] ? -10 : 0) + df;
    n++;
  }
  if (n < MIN_LABS) return null;
  for (let i = 0; i < n; i++) {
    const ix = activeXBuf[i];
    const iy = activeYBuf[i];
    const adjRow = i * n;
    for (let j = i + 1; j < n; j++) {
      const near = Math.max(Math.abs(ix - activeXBuf[j]), Math.abs(iy - activeYBuf[j])) <= REACH ? 1 : 0;
      adjBuf[adjRow + j] = near;
      adjBuf[j * n + i] = near;
    }
  }
  let bestWorth = 0;
  let bestI = -1;
  let bestJ = -1;
  let bestCount = 0;
  for (let i = 0; i < n; i++) {
    const rowI = i * n;
    const bothI = activeBothBuf[i];
    for (let j = i + 1; j < n; j++) {
      if (!adjBuf[rowI + j]) continue;
      const rowJ = j * n;
      let count = 2;
      for (let m = 0; m < n; m++) {
        if (m !== i && m !== j && adjBuf[rowI + m] && adjBuf[rowJ + m]) count++;
      }
      if (count > MAX_LABS) count = MAX_LABS;
      const worth = count * 10 + bothI + activeBothBuf[j];
      if (worth > bestWorth) {
        bestWorth = worth;
        bestI = i;
        bestJ = j;
        bestCount = count;
      }
    }
  }
  if (bestI < 0 || bestCount < MIN_LABS) return null;
  const iOff = bestI * n;
  const jOff = bestJ * n;
  let restLen = 0;
  for (let m = 0; m < n; m++) {
    if (m !== bestI && m !== bestJ && adjBuf[iOff + m] && adjBuf[jOff + m]) restBuf[restLen++] = m;
  }
  for (let i = 1; i < restLen; i++) {
    const cur = restBuf[i];
    const curRank = activeRankBuf[cur];
    let j = i - 1;
    while (j >= 0 && activeRankBuf[restBuf[j]] > curRank) {
      restBuf[j + 1] = restBuf[j];
      j--;
    }
    restBuf[j + 1] = cur;
  }
  const out = new Array<number>(bestCount);
  out[0] = activeKeysBuf[bestI];
  out[1] = activeKeysBuf[bestJ];
  for (let i = 2; i < bestCount; i++) out[i] = activeKeysBuf[restBuf[i - 2]];
  return out;
}

function maxAwaySum(spotCount: number, skipIdx: number, count: number): number {
  let sum = 0;
  let avail = 0;
  let minVal = 255;
  for (let i = 0; i < spotCount; i++) {
    if (i === skipIdx) continue;
    const v = spotAwayBuf[i];
    sum += v;
    avail++;
    if (v < minVal) minVal = v;
  }
  return avail > count ? sum - minVal : sum;
}

function sitesAt(ctx: LabContext, termKey: number, beat: number): Candidate[] {
  const { terrainGrid, usableGrid, standingGrid, bankX, bankY, beforeDist } = ctx;
  const found: Candidate[] = [];
  for (let fi = 0; fi < 8; fi++) {
    const firstKey = termKey + DK[fi];
    if (!usableGrid[firstKey]) continue;
    const firstSwamp = terrainGrid[firstKey] === SWAMP ? 1 : 0;
    for (let si = 0; si < 8; si++) {
      const secondKey = firstKey + DK[si];
      if (secondKey === termKey || !usableGrid[secondKey]) continue;
      const rStamp = nextRingStamp();
      ringStamp[termKey] = rStamp;
      ringStamp[firstKey] = rStamp;
      ringStamp[secondKey] = rStamp;
      let spotCount = 0;
      let keptAvail = 0;
      let nonSpotDoorCount = 0;
      let spotDoorCount = 0;
      for (let pass = 0; pass < 2; pass++) {
        const anchor = pass === 0 ? firstKey : secondKey;
        for (let di = 0; di < 8; di++) {
          const k = anchor + DK[di];
          if (ringStamp[k] === rStamp) continue;
          ringStamp[k] = rStamp;
          if (usableGrid[k]) {
            const idx = spotCount++;
            spotKeysBuf[idx] = k;
            const d = Math.max(Math.abs(X_OF[k] - bankX), Math.abs(Y_OF[k] - bankY));
            spotAwayBuf[idx] = d < NEAR_BANK ? d : NEAR_BANK;
            if (standingGrid[k]) keptAvail++;
            else if (beforeDist[k] < INF) {
              spotDoorIdxBuf[spotDoorCount] = idx;
              spotDoorDistBuf[spotDoorCount] = beforeDist[k];
              spotDoorCount++;
            }
          } else if (!standingGrid[k] && beforeDist[k] < INF) {
            nonSpotDoorCount++;
          }
        }
      }
      if (spotCount < MIN_LABS) continue;
      const swamps = firstSwamp + (terrainGrid[secondKey] === SWAMP ? 1 : 0);
      const maxLabs = spotCount < MAX_LABS ? spotCount : MAX_LABS;
      if (maxLabs * LAB_WORTH + NEAR_BANK + keptAvail * STANDING_WORTH <= beat) continue;

      const tryDoor = (skipIdx: number): void => {
        const avail = skipIdx < 0 ? spotCount : spotCount - 1;
        if (avail < MIN_LABS) return;
        const limitLabs = avail < MAX_LABS ? avail : MAX_LABS;
        const keptBound = keptAvail < limitLabs ? keptAvail : limitLabs;
        const upperAway = maxAwaySum(spotCount, skipIdx, limitLabs) / limitLabs;
        if (keptBound * STANDING_WORTH + limitLabs * LAB_WORTH + upperAway - swamps * SWAMP_POST <= beat) return;
        const labKeys = arrangeKeys(spotCount, skipIdx, firstKey, secondKey, standingGrid);
        if (!labKeys) return;
        let kept = 0;
        let awaySum = 0;
        for (const lk of labKeys) {
          if (standingGrid[lk]) kept++;
          const d = Math.max(Math.abs(X_OF[lk] - bankX), Math.abs(Y_OF[lk] - bankY));
          awaySum += d < NEAR_BANK ? d : NEAR_BANK;
        }
        const score =
          kept * STANDING_WORTH + labKeys.length * LAB_WORTH + awaySum / labKeys.length - swamps * SWAMP_POST;
        if (score > beat) found.push({ termKey, firstKey, secondKey, labKeys, score });
      };

      if (nonSpotDoorCount > 0) tryDoor(-1);
      const remaining = 3 - nonSpotDoorCount;
      if (remaining > 0 && spotDoorCount > 0) {
        for (let i = 1; i < spotDoorCount; i++) {
          const curIdx = spotDoorIdxBuf[i];
          const curDist = spotDoorDistBuf[i];
          let j = i - 1;
          while (j >= 0 && spotDoorDistBuf[j] > curDist) {
            spotDoorIdxBuf[j + 1] = spotDoorIdxBuf[j];
            spotDoorDistBuf[j + 1] = spotDoorDistBuf[j];
            j--;
          }
          spotDoorIdxBuf[j + 1] = curIdx;
          spotDoorDistBuf[j + 1] = curDist;
        }
        const take = spotDoorCount < remaining ? spotDoorCount : remaining;
        for (let i = 0; i < take; i++) tryDoor(spotDoorIdxBuf[i]);
      }
    }
  }
  return found;
}

/** Keeps every route open and roughly as short, or gives the site up. */
function withAccess(ctx: LabContext, cand: Candidate): LabSite | null {
  const bStamp = nextBuiltStamp();
  builtStamp[cand.termKey] = bStamp;
  for (const lk of cand.labKeys) builtStamp[lk] = bStamp;
  walkInto(
    ctx.terrainGrid,
    ctx.solidGrid,
    ctx.bankKey,
    builtStamp,
    bStamp,
    ctx.afterDist,
    ctx.afterParent,
    ctx.bfsQueue
  );
  const door = ctx.afterDist[cand.firstKey] <= ctx.afterDist[cand.secondKey] ? cand.firstKey : cand.secondKey;
  if (ctx.afterDist[door] >= INF) return null;
  if (!routesOk(ctx.afterDist, ctx.mustReachKeys, ctx.beforeRoutes)) return null;
  return {
    terminal: tileOf(cand.termKey),
    posts: [tileOf(cand.firstKey), tileOf(cand.secondKey)],
    labs: cand.labKeys.map(tileOf),
    access: pathTo(ctx.afterParent, door, cand.firstKey, cand.secondKey)
  };
}

/** Terminal and labs together, as near the bank as leftover ground allows. */
function planLabSite(whole: LabGround, standingTerminal?: Tile): LabSite | null {
  const terrainGrid = new Uint8Array(2500);
  const solidGrid = new Uint8Array(2500);
  const takenGrid = new Uint8Array(2500);
  const standingGrid = new Uint8Array(2500);
  const usableGrid = new Uint8Array(2500);

  for (let x = 0; x < 50; x++) {
    const base = x * 50;
    for (let y = 0; y < 50; y++) terrainGrid[base + y] = whole.terrain.get(x, y);
  }
  for (const k of whole.solid) solidGrid[k] = 1;
  for (const k of whole.taken) takenGrid[k] = 1;
  const standingKeys: number[] = [];
  for (const t of whole.standingLabs) {
    const k = key(t);
    standingGrid[k] = 1;
    standingKeys.push(k);
  }
  const mustReachKeys = new Int16Array(whole.mustReach.length);
  for (let i = 0; i < whole.mustReach.length; i++) mustReachKeys[i] = key(whole.mustReach[i]);

  const bankKey = key(whole.bank);
  const bankX = whole.bank.x;
  const bankY = whole.bank.y;
  const beforeDist = new Int32Array(2500);
  const beforeParent = new Int16Array(2500);
  const afterDist = new Int32Array(2500);
  const afterParent = new Int16Array(2500);
  const bfsQueue = new Int16Array(2500);

  walkInto(terrainGrid, solidGrid, bankKey, null, 0, beforeDist, beforeParent, bfsQueue);
  for (const targetKey of mustReachKeys) {
    for (let k = besideKey(beforeDist, targetKey); beforeParent[k] >= 0; k = beforeParent[k]) {
      takenGrid[k] = 1;
    }
  }
  for (let x = 2; x <= 47; x++) {
    const base = x * 50;
    for (let y = 2; y <= 47; y++) {
      const k = base + y;
      if (terrainGrid[k] !== WALL && !takenGrid[k]) usableGrid[k] = 1;
    }
  }

  const beforeRoutes = routes(beforeDist, mustReachKeys);
  const ctx: LabContext = {
    terrainGrid,
    solidGrid,
    usableGrid,
    standingGrid,
    bankKey,
    bankX,
    bankY,
    mustReachKeys,
    beforeDist,
    beforeRoutes,
    afterDist,
    afterParent,
    bfsQueue
  };

  const keptBoundAt = (termKey: number): number => {
    if (standingKeys.length === 0) return 0;
    let kept = 0;
    for (const sk of standingKeys) {
      if (usableGrid[sk] && rangeKey(sk, termKey) <= 3) {
        kept++;
        if (kept === MAX_LABS) break;
      }
    }
    return kept;
  };

  const terminals: { k: number; walk: number; ub: number }[] = [];
  if (standingTerminal) {
    const k = key(standingTerminal);
    const r = rangeKey(k, bankKey);
    terminals.push({
      k,
      walk: 0,
      ub: MAX_LABS * LAB_WORTH + maxAwayForRange(r) + keptBoundAt(k) * STANDING_WORTH
    });
  } else {
    for (let x = 2; x <= 47; x++) {
      const base = x * 50;
      for (let y = 2; y <= 47; y++) {
        const k = base + y;
        if (!usableGrid[k]) continue;
        const walk = nearestDist(beforeDist, k);
        if (walk > SEARCH_WALK) continue;
        const r = Math.max(Math.abs(x - bankX), Math.abs(y - bankY));
        const ub = MAX_LABS * LAB_WORTH + maxAwayForRange(r) + keptBoundAt(k) * STANDING_WORTH - WALK_WORTH * walk;
        terminals.push({ k, walk, ub });
      }
    }
  }
  terminals.sort((a, b) => b.ub - a.ub || a.walk - b.walk || a.k - b.k);

  let best: LabSite | null = null;
  let bestScore = -Infinity;
  for (const { k, walk, ub } of terminals) {
    if (ub + 1e-9 <= bestScore) break;
    const cands = sitesAt(ctx, k, bestScore + WALK_WORTH * walk);
    if (cands.length === 0) continue;
    cands.sort((a, b) => b.score - a.score);
    for (const cand of cands) {
      if (cand.score - WALK_WORTH * walk <= bestScore) break;
      const open = withAccess(ctx, cand);
      if (!open) continue;
      best = open;
      bestScore = cand.score - WALK_WORTH * walk;
      break;
    }
  }
  return best;
}

const optKey = (t: Tile | null | undefined): number => (t ? key(t) : -1);
const sortedKeys = (tiles: Iterable<Tile>): string =>
  Array.from(tiles, key)
    .sort((a, b) => a - b)
    .join(",");
const sortedNums = (nums: Iterable<number>): string =>
  Array.from(nums)
    .sort((a, b) => a - b)
    .join(",");
const siteCache = new Map<string, LabSite | null>();

function siteCacheKey(graph: NodeGraph, placement: RoomPlacement): string {
  const spawnsKey = sortedKeys(placement.spawns);
  const labsKey = sortedKeys(graph.labPositions ?? []);
  const obstaclesKey = sortedNums(graph.obstaclePositions ?? []);
  const extensionsKey = sortedKeys(placement.extensions);
  const sourceLinksKey = sortedKeys(Object.values(placement.sourceLinks));
  return `${graph.roomName}|${optKey(graph.terminalPosition)}|${optKey(placement.terminal)}|${optKey(
    placement.storage
  )}|${optKey(graph.spawnNode)}|${optKey(graph.controllerNode)}|${optKey(placement.spawnLink)}|${optKey(
    placement.controllerLink
  )}|${sourceLinksKey}|${spawnsKey}|${labsKey}|${obstaclesKey}|${extensionsKey}`;
}

/** Labs and their terminal take ground the rest of the base leaves over, so nothing moves for them. */
export function computeLabSite(graph: NodeGraph, placement: RoomPlacement): LabSite | null {
  const { spawnNode: spawn, controllerNode: ctrl, roomName } = graph;
  const { storage: bank, sacs } = placement;
  if (!spawn || !ctrl || !bank) return null;
  const cacheKey = siteCacheKey(graph, placement);
  const cached = siteCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const standingLabs = graph.labPositions ?? [];
  const sources = graph.sourceNodes.filter(s => s.room === roomName);
  const spawns = [spawn, ...placement.spawns];
  const { spawnLink, controllerLink, sourceLinks, tellerPost, controllerContainer, sourceContainers } = placement;
  const towers = placement.towers.slice(0, CONTROLLER_STRUCTURES.tower[8]);
  const structures = [
    spawnLink,
    controllerLink,
    ...Object.values(sourceLinks),
    ...placement.extensions,
    ...spawns,
    ...towers
  ];
  const solid = new Set<number>(graph.obstaclePositions ?? []);
  for (const t of standingLabs) solid.delete(key(t));
  for (const t of [tellerPost, ...structures, ...sources, ctrl]) if (t) solid.add(key(t));
  solid.delete(key(bank));

  const taken = new Set(solid);
  for (const t of [controllerContainer, ...Object.values(sourceContainers)]) if (t) taken.add(key(t));
  for (const sac of sacs) for (const t of sac.path) taken.add(key(t));
  const keepOff = (t: Tile, r: number): void => {
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) taken.add(key({ x: t.x + dx, y: t.y + dy }));
  };
  for (const t of [bank, ...spawns]) keepOff(t, 1);
  for (const t of sources) keepOff(t, 2);
  keepOff(ctrl, 3);

  const terrain = Game.map.getRoomTerrain(roomName);
  const site = planLabSite(
    { terrain, bank, taken, solid, mustReach: [...sources, ctrl], standingLabs },
    graph.terminalPosition
  );
  siteCache.set(cacheKey, site);
  return site;
}

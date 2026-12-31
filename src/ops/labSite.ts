import type { NodeGraph } from "./types";
import type { RoomPlacement } from "./placement";
import type { Tile } from "./sacs";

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
const DX = [-1, -1, -1, 0, 0, 1, 1, 1];
const DY = [-1, 0, 1, -1, 1, -1, 0, 1];

interface PairConfig {
  fi: number;
  dFirst: number;
  dSecond: number;
  count: number;
  rel: Int16Array;
  df: Uint8Array;
  both: Uint8Array;
  adj: Uint8Array;
}

const PAIR_CONFIGS_BY_FI: PairConfig[][] = Array.from({ length: 8 }, () => []);
for (let fi = 0; fi < 8; fi++) {
  const fx = DX[fi];
  const fy = DY[fi];
  const dFirst = DK[fi];
  for (let si = 0; si < 8; si++) {
    const sx = fx + DX[si];
    const sy = fy + DY[si];
    if (sx === 0 && sy === 0) continue;
    const dSecond = sx * 50 + sy;
    const seen = new Set<number>([0, dFirst, dSecond]);
    const list: { rx: number; ry: number; rel: number }[] = [];
    for (let pass = 0; pass < 2; pass++) {
      const ax = pass === 0 ? fx : sx;
      const ay = pass === 0 ? fy : sy;
      for (let di = 0; di < 8; di++) {
        const rx = ax + DX[di];
        const ry = ay + DY[di];
        const r = rx * 50 + ry;
        if (seen.has(r)) continue;
        seen.add(r);
        list.push({ rx, ry, rel: r });
      }
    }
    const count = list.length;
    const rel = new Int16Array(count);
    const df = new Uint8Array(count);
    const both = new Uint8Array(count);
    const adj = new Uint8Array(count * count);
    for (let a = 0; a < count; a++) {
      const la = list[a];
      rel[a] = la.rel;
      const dfa = Math.max(Math.abs(la.rx - fx), Math.abs(la.ry - fy));
      const dsa = Math.max(Math.abs(la.rx - sx), Math.abs(la.ry - sy));
      df[a] = dfa;
      both[a] = dfa <= 1 && dsa <= 1 ? 1 : 0;
      const rowA = a * count;
      for (let b = 0; b < count; b++) {
        if (b === a) continue;
        const lb = list[b];
        if (Math.max(Math.abs(la.rx - lb.rx), Math.abs(la.ry - lb.ry)) <= REACH) adj[rowA + b] = 1;
      }
    }
    PAIR_CONFIGS_BY_FI[fi].push({ fi, dFirst, dSecond, count, rel, df, both, adj });
  }
}

const spotUsableBuf = new Uint8Array(MAX_SPOTS);
const aliveBuf = new Uint8Array(MAX_SPOTS);
const restBuf = new Uint8Array(MAX_SPOTS);
const slotRankBuf = new Int8Array(MAX_SPOTS);
const spotDoorSlotBuf = new Uint8Array(MAX_SPOTS);
const spotDoorDistBuf = new Int32Array(MAX_SPOTS);
const builtStamp = new Int32Array(2500);
let builtStampId = 0;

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
  awayGrid: Uint8Array;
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

function sortRestSlots(termKey: number, cfg: PairConfig, standingGrid: Uint8Array, restLen: number): void {
  for (let i = 0; i < restLen; i++) {
    const slot = restBuf[i];
    slotRankBuf[slot] = (standingGrid[termKey + cfg.rel[slot]] ? -10 : 0) + cfg.df[slot];
  }
  for (let i = 1; i < restLen; i++) {
    const cur = restBuf[i];
    const curRank = slotRankBuf[cur];
    let j = i - 1;
    while (j >= 0 && slotRankBuf[restBuf[j]] > curRank) {
      restBuf[j + 1] = restBuf[j];
      j--;
    }
    restBuf[j + 1] = cur;
  }
}

function evalDoorCandidate(
  ctx: LabContext,
  termKey: number,
  firstKey: number,
  secondKey: number,
  cfg: PairConfig,
  skipSlot: number,
  spotCount: number,
  keptAvail: number,
  totalAway: number,
  minAway1: number,
  minAway2: number,
  maxAway: number,
  swamps: number,
  beat: number,
  found: Candidate[]
): void {
  const avail = skipSlot < 0 ? spotCount : spotCount - 1;
  if (avail < MIN_LABS) return;
  const limitLabs = avail < MAX_LABS ? avail : MAX_LABS;
  const keptBound = keptAvail < limitLabs ? keptAvail : limitLabs;
  const { awayGrid, standingGrid } = ctx;
  let sumTop: number;
  if (skipSlot < 0) {
    sumTop =
      avail === limitLabs
        ? totalAway
        : avail === limitLabs + 1
        ? totalAway - minAway1
        : totalAway - minAway1 - minAway2;
  } else {
    const sa = awayGrid[termKey + cfg.rel[skipSlot]];
    sumTop = avail === limitLabs ? totalAway - sa : totalAway - sa - (sa === minAway1 ? minAway2 : minAway1);
  }
  const swampCost = swamps * SWAMP_POST;
  if (keptBound * STANDING_WORTH + limitLabs * LAB_WORTH + sumTop / limitLabs - swampCost <= beat) return;

  const { adj, both, rel, count: cfgCount } = cfg;
  let aliveLen = 0;
  for (let a = 0; a < cfgCount; a++) {
    if (spotUsableBuf[a] && a !== skipSlot) aliveBuf[aliveLen++] = a;
  }
  const maxPossibleWorth = limitLabs * 10 + 2;
  let bestWorth = 0;
  let bestA = -1;
  let bestB = -1;
  let bestCount = 0;
  for (let i = 0; i < aliveLen && bestWorth < maxPossibleWorth; i++) {
    const a = aliveBuf[i];
    const rowA = a * cfgCount;
    const bothA = both[a];
    for (let j = i + 1; j < aliveLen; j++) {
      const b = aliveBuf[j];
      if (!adj[rowA + b]) continue;
      const rowB = b * cfgCount;
      let c = 2;
      for (let m = 0; m < aliveLen; m++) {
        const sm = aliveBuf[m];
        if (sm !== a && sm !== b && adj[rowA + sm] && adj[rowB + sm]) c++;
      }
      if (c > MAX_LABS) c = MAX_LABS;
      const worth = c * 10 + bothA + both[b];
      if (worth > bestWorth) {
        bestWorth = worth;
        bestA = a;
        bestB = b;
        bestCount = c;
        if (worth === maxPossibleWorth) break;
      }
    }
  }
  if (bestA < 0 || bestCount < MIN_LABS) return;

  const keptBound2 = keptAvail < bestCount ? keptAvail : bestCount;
  const awayUB2 = bestCount === limitLabs ? sumTop / limitLabs : maxAway;
  if (keptBound2 * STANDING_WORTH + bestCount * LAB_WORTH + awayUB2 - swampCost <= beat) return;

  const bestRowA = bestA * cfgCount;
  const bestRowB = bestB * cfgCount;
  const ka = termKey + rel[bestA];
  const kb = termKey + rel[bestB];
  let restLen = 0;
  for (let m = 0; m < aliveLen; m++) {
    const sm = aliveBuf[m];
    if (sm !== bestA && sm !== bestB && adj[bestRowA + sm] && adj[bestRowB + sm]) restBuf[restLen++] = sm;
  }

  let kept = standingGrid[ka] + standingGrid[kb];
  let awaySum = awayGrid[ka] + awayGrid[kb];
  if (2 + restLen <= MAX_LABS) {
    for (let i = 0; i < restLen; i++) {
      const ks = termKey + rel[restBuf[i]];
      kept += standingGrid[ks];
      awaySum += awayGrid[ks];
    }
    const fastScore = kept * STANDING_WORTH + bestCount * LAB_WORTH + awaySum / bestCount - swampCost;
    if (fastScore <= beat) return;
    sortRestSlots(termKey, cfg, standingGrid, restLen);
    const fastKeys = new Array<number>(bestCount);
    fastKeys[0] = ka;
    fastKeys[1] = kb;
    for (let i = 2; i < bestCount; i++) fastKeys[i] = termKey + rel[restBuf[i - 2]];
    found.push({ termKey, firstKey, secondKey, labKeys: fastKeys, score: fastScore });
    return;
  }

  sortRestSlots(termKey, cfg, standingGrid, restLen);
  const takeRest = bestCount - 2;
  for (let i = 0; i < takeRest; i++) {
    const ks = termKey + rel[restBuf[i]];
    kept += standingGrid[ks];
    awaySum += awayGrid[ks];
  }
  const score = kept * STANDING_WORTH + bestCount * LAB_WORTH + awaySum / bestCount - swampCost;
  if (score <= beat) return;
  const labKeys = new Array<number>(bestCount);
  labKeys[0] = ka;
  labKeys[1] = kb;
  for (let i = 0; i < takeRest; i++) labKeys[i + 2] = termKey + rel[restBuf[i]];
  found.push({ termKey, firstKey, secondKey, labKeys, score });
}

function sitesAt(
  ctx: LabContext,
  termKey: number,
  beat: number,
  termBaseUB: number,
  termKeptBound: number,
  maxTermSpotAway: number
): Candidate[] {
  const { terrainGrid, usableGrid, standingGrid, awayGrid, beforeDist } = ctx;
  const found: Candidate[] = [];
  const hasStanding = termKeptBound > 0;
  const keptBonus = termKeptBound * STANDING_WORTH;
  const baseNeed0 = beat - maxTermSpotAway - keptBonus;
  for (let fi = 0; fi < 8; fi++) {
    const firstKey = termKey + DK[fi];
    if (!usableGrid[firstKey]) continue;
    const firstSwamp = terrainGrid[firstKey] === SWAMP ? 1 : 0;
    if (termBaseUB - firstSwamp * SWAMP_POST + 1e-9 <= beat) continue;
    for (const cfg of PAIR_CONFIGS_BY_FI[fi]) {
      const secondKey = termKey + cfg.dSecond;
      if (!usableGrid[secondKey]) continue;
      const swamps = firstSwamp + (terrainGrid[secondKey] === SWAMP ? 1 : 0);
      const swampCost = swamps * SWAMP_POST;
      if (termBaseUB - swampCost + 1e-9 <= beat) continue;
      const needBase = baseNeed0 + swampCost;
      const rawNeed = needBase > 0 ? Math.floor((needBase - 1e-9) / LAB_WORTH) + 1 : MIN_LABS;
      const needSpots = rawNeed > MIN_LABS ? rawNeed : MIN_LABS;
      const { count, rel } = cfg;
      if (needSpots > MAX_LABS || count < needSpots) continue;

      let maxRem = count;
      let spotCount = 0;
      let keptAvail = 0;
      let totalAway = 0;
      let minAway1 = 255;
      let minAway2 = 255;
      let maxAway = 0;
      for (let a = 0; a < count; a++) {
        const k = termKey + rel[a];
        if (usableGrid[k]) {
          spotUsableBuf[a] = 1;
          spotCount++;
          const away = awayGrid[k];
          totalAway += away;
          if (away < minAway1) {
            minAway2 = minAway1;
            minAway1 = away;
          } else if (away < minAway2) {
            minAway2 = away;
          }
          if (away > maxAway) maxAway = away;
          if (hasStanding && standingGrid[k]) keptAvail++;
        } else {
          spotUsableBuf[a] = 0;
          if (--maxRem < needSpots) break;
        }
      }
      if (maxRem < needSpots || spotCount < MIN_LABS) continue;
      const maxLabs = spotCount < MAX_LABS ? spotCount : MAX_LABS;
      const keptTop = keptAvail < maxLabs ? keptAvail : maxLabs;
      const sumTopAll =
        spotCount === maxLabs
          ? totalAway
          : spotCount === maxLabs + 1
          ? totalAway - minAway1
          : totalAway - minAway1 - minAway2;
      if (keptTop * STANDING_WORTH + maxLabs * LAB_WORTH + sumTopAll / maxLabs - swampCost <= beat) continue;

      let nonSpotDoorCount = 0;
      let spotDoorCount = 0;
      for (let a = 0; a < count; a++) {
        const k = termKey + rel[a];
        if (hasStanding && standingGrid[k]) continue;
        if (beforeDist[k] >= INF) continue;
        if (spotUsableBuf[a]) {
          spotDoorSlotBuf[spotDoorCount] = a;
          spotDoorDistBuf[spotDoorCount] = beforeDist[k];
          spotDoorCount++;
        } else {
          nonSpotDoorCount++;
        }
      }

      if (nonSpotDoorCount > 0) {
        evalDoorCandidate(
          ctx,
          termKey,
          firstKey,
          secondKey,
          cfg,
          -1,
          spotCount,
          keptAvail,
          totalAway,
          minAway1,
          minAway2,
          maxAway,
          swamps,
          beat,
          found
        );
      }
      const remaining = 3 - nonSpotDoorCount;
      if (remaining > 0 && spotDoorCount > 0) {
        const dAvail = spotCount - 1;
        if (dAvail >= MIN_LABS) {
          const dLimit = dAvail < MAX_LABS ? dAvail : MAX_LABS;
          const dKept = keptAvail < dLimit ? keptAvail : dLimit;
          const dSumTop = dAvail === dLimit ? totalAway - minAway1 : totalAway - minAway1 - minAway2;
          if (dKept * STANDING_WORTH + dLimit * LAB_WORTH + dSumTop / dLimit - swampCost > beat) {
            for (let i = 1; i < spotDoorCount; i++) {
              const curSlot = spotDoorSlotBuf[i];
              const curDist = spotDoorDistBuf[i];
              let j = i - 1;
              while (j >= 0 && spotDoorDistBuf[j] > curDist) {
                spotDoorSlotBuf[j + 1] = spotDoorSlotBuf[j];
                spotDoorDistBuf[j + 1] = spotDoorDistBuf[j];
                j--;
              }
              spotDoorSlotBuf[j + 1] = curSlot;
              spotDoorDistBuf[j + 1] = curDist;
            }
            const take = spotDoorCount < remaining ? spotDoorCount : remaining;
            for (let i = 0; i < take; i++) {
              evalDoorCandidate(
                ctx,
                termKey,
                firstKey,
                secondKey,
                cfg,
                spotDoorSlotBuf[i],
                spotCount,
                keptAvail,
                totalAway,
                minAway1,
                minAway2,
                maxAway,
                swamps,
                beat,
                found
              );
            }
          }
        }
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
function planLabSite(whole: LabGround, standingTerminal?: Tile, relax = false): LabSite | null {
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
  if (!relax) {
    for (const targetKey of mustReachKeys) {
      for (let k = besideKey(beforeDist, targetKey); beforeParent[k] >= 0; k = beforeParent[k]) {
        takenGrid[k] = 1;
      }
    }
  }
  const awayGrid = new Uint8Array(2500);
  for (let x = 2; x <= 47; x++) {
    const base = x * 50;
    const dx = x >= bankX ? x - bankX : bankX - x;
    for (let y = 2; y <= 47; y++) {
      const k = base + y;
      if (terrainGrid[k] !== WALL && !takenGrid[k]) {
        usableGrid[k] = 1;
        const dy = y >= bankY ? y - bankY : bankY - y;
        const d = dx >= dy ? dx : dy;
        awayGrid[k] = d < NEAR_BANK ? d : NEAR_BANK;
      }
    }
  }

  const beforeRoutes = routes(beforeDist, mustReachKeys);
  const ctx: LabContext = {
    terrainGrid,
    solidGrid,
    usableGrid,
    standingGrid,
    awayGrid,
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

  const terminals: { k: number; walk: number; ub: number; kept: number; maxAway: number }[] = [];
  if (standingTerminal) {
    const k = key(standingTerminal);
    const r = rangeKey(k, bankKey);
    const kept = keptBoundAt(k);
    const maxAway = r + 3 < NEAR_BANK ? r + 3 : NEAR_BANK;
    terminals.push({
      k,
      walk: 0,
      ub: MAX_LABS * LAB_WORTH + maxAwayForRange(r) + kept * STANDING_WORTH,
      kept,
      maxAway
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
        const kept = keptBoundAt(k);
        const maxAway = r + 3 < NEAR_BANK ? r + 3 : NEAR_BANK;
        const ub = MAX_LABS * LAB_WORTH + maxAwayForRange(r) + kept * STANDING_WORTH - WALK_WORTH * walk;
        terminals.push({ k, walk, ub, kept, maxAway });
      }
    }
  }
  terminals.sort((a, b) => b.ub - a.ub || a.walk - b.walk || a.k - b.k);

  let best: LabSite | null = null;
  let bestScore = -Infinity;
  for (const { k, walk, ub, kept, maxAway } of terminals) {
    if (ub + 1e-9 <= bestScore) break;
    const cands = sitesAt(ctx, k, bestScore + WALK_WORTH * walk, ub + WALK_WORTH * walk, kept, maxAway);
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
  const standingTerminal = graph.terminalPosition;
  const mustReach = [...sources, ctrl];
  let site = planLabSite({ terrain, bank, taken, solid, mustReach, standingLabs }, standingTerminal);
  if (!site && standingTerminal) {
    const relaxedTaken = new Set(solid);
    relaxedTaken.add(key(bank));
    for (const t of [controllerContainer, ...Object.values(sourceContainers)]) if (t) relaxedTaken.add(key(t));
    for (const t of mustReach) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) relaxedTaken.add(key({ x: t.x + dx, y: t.y + dy }));
      }
    }
    site = planLabSite({ terrain, bank, taken: relaxedTaken, solid, mustReach, standingLabs }, standingTerminal, true);
  }
  siteCache.set(cacheKey, site);
  return site;
}

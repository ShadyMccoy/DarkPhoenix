export const FLOW_INF = 0xffff;
export const PLAIN_COST = 1;
export const SWAMP_COST = 5;
export const DEFAULT_DISMANTLE_DPS = 12000;

const MAX_TILE_COST = 4000;
const TOWER_BASE_ATTACK = 600;
const TOWER_OPT_RANGE = 5;
const TOWER_MAX_RANGE = 20;
const TOWER_FALLOFF_SHARE = 0.75;
const REFORM_COST = 2;

export type FacingDir = 1 | 3 | 5 | 7;
export type FlowTileFn = (x: number, y: number) => number;

export interface FlowSpot {
  x: number;
  y: number;
}

export interface FlowWallSpec extends FlowSpot {
  hits: number;
  underAttack?: boolean;
  id?: string;
}

export interface FlowSeed extends FlowSpot {
  range?: number;
  initialCost?: number;
}

export interface FlowFieldOptions {
  terrain: FlowTileFn | Uint8Array;
  roads?: readonly FlowSpot[];
  obstacles?: readonly FlowSpot[];
  walls?: readonly FlowWallSpec[];
  towers?: readonly FlowSpot[];
  enemyMelee?: readonly FlowSpot[];
  crowdAnchors?: readonly FlowSpot[];
  dismantleDps?: number;
  breachDiscount?: number;
  towerWeight?: number;
  meleePenalty?: number;
  crowdPenalty?: number;
  exitPushDepth?: number;
  exitPushWeight?: number;
  squeezePenalty?: number;
  accordionStepPenalty?: number;
  wallsImpassable?: boolean;
}

export interface PhalanxFlowField {
  tileCosts: Uint16Array;
  quadCosts: Uint16Array;
  towerDps: Uint16Array;
  wallHits: Uint32Array;
  quadDist: Uint16Array;
  singleDist: Uint16Array;
  accordionAt: Uint8Array;
  seeds: readonly FlowSeed[];
}

export interface QuadStepOrder {
  dx: number;
  dy: number;
  facing: FacingDir;
  blockedByWall: boolean;
  accordion: boolean;
  wallTargets: { x: number; y: number; hits: number }[];
}

const STEP_DIRS: readonly [number, number][] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1]
];

const heapNodes = new Int32Array(40000);
const heapCosts = new Int32Array(40000);

function clampCost(cost: number): number {
  if (cost >= FLOW_INF) return FLOW_INF;
  if (cost < 1) return 1;
  return cost > MAX_TILE_COST ? MAX_TILE_COST : cost;
}

function terrainAt(terrain: FlowTileFn | Uint8Array, x: number, y: number): number {
  if (terrain instanceof Uint8Array) return terrain[y * 50 + x];
  return terrain(x, y);
}

export function towerAttackPower(dist: number): number {
  if (dist <= TOWER_OPT_RANGE) return TOWER_BASE_ATTACK;
  if (dist >= TOWER_MAX_RANGE) return Math.floor(TOWER_BASE_ATTACK * (1 - TOWER_FALLOFF_SHARE));
  const ratio = (dist - TOWER_OPT_RANGE) / (TOWER_MAX_RANGE - TOWER_OPT_RANGE);
  return Math.floor(TOWER_BASE_ATTACK * (1 - TOWER_FALLOFF_SHARE * ratio));
}

export function buildTowerDpsMap(towers: readonly FlowSpot[] = []): Uint16Array {
  const map = new Uint16Array(2500);
  if (towers.length === 0) return map;
  for (let y = 0; y < 50; y++) {
    const row = y * 50;
    for (let x = 0; x < 50; x++) {
      let sum = 0;
      for (const t of towers) {
        const dx = Math.abs(x - t.x);
        const dy = Math.abs(y - t.y);
        sum += towerAttackPower(dx > dy ? dx : dy);
      }
      map[row + x] = sum > FLOW_INF ? FLOW_INF : sum;
    }
  }
  return map;
}

export function buildWallHitsMap(walls: readonly FlowWallSpec[] = []): Uint32Array {
  const hits = new Uint32Array(2500);
  for (const w of walls) {
    if (w.x < 0 || w.x > 49 || w.y < 0 || w.y > 49 || w.hits <= 0) continue;
    const idx = w.y * 50 + w.x;
    const next = hits[idx] + Math.ceil(w.hits);
    hits[idx] = next > 0xffffffff ? 0xffffffff : next;
  }
  return hits;
}

export function buildTileCostMap(opts: FlowFieldOptions, preTowerDps?: Uint16Array): Uint16Array {
  const costs = new Uint16Array(2500);
  const roadMask = new Uint8Array(2500);
  if (opts.roads) {
    for (const r of opts.roads) {
      if (r.x >= 0 && r.x < 50 && r.y >= 0 && r.y < 50) roadMask[r.y * 50 + r.x] = 1;
    }
  }

  const exitDepth = opts.exitPushDepth ?? 4;
  const exitWeight = opts.exitPushWeight ?? 2;
  for (let y = 0; y < 50; y++) {
    const row = y * 50;
    for (let x = 0; x < 50; x++) {
      const idx = row + x;
      const mask = terrainAt(opts.terrain, x, y);
      const isRoad = roadMask[idx] === 1;
      if (mask % 2 === 1 && !isRoad) {
        costs[idx] = FLOW_INF;
        continue;
      }
      let c = isRoad ? PLAIN_COST : mask === 2 ? SWAMP_COST : PLAIN_COST;
      if (exitDepth > 0 && exitWeight > 0) {
        const edgeDist = Math.min(x, y, 49 - x, 49 - y);
        if (edgeDist <= exitDepth && mask % 2 !== 1) {
          c += (exitDepth + 1 - edgeDist) * exitWeight;
        }
      }
      costs[idx] = clampCost(c);
    }
  }

  if (opts.obstacles) {
    for (const o of opts.obstacles) {
      if (o.x >= 0 && o.x < 50 && o.y >= 0 && o.y < 50) costs[o.y * 50 + o.x] = FLOW_INF;
    }
  }

  const towerWeight = opts.towerWeight ?? 0;
  if (towerWeight > 0 && opts.towers && opts.towers.length > 0) {
    const dps = preTowerDps ?? buildTowerDpsMap(opts.towers);
    for (let i = 0; i < 2500; i++) {
      if (costs[i] === FLOW_INF) continue;
      costs[i] = clampCost(costs[i] + Math.round(dps[i] * towerWeight));
    }
  }

  const meleePenalty = opts.meleePenalty ?? 0;
  if (meleePenalty > 0 && opts.enemyMelee && opts.enemyMelee.length > 0) {
    for (const m of opts.enemyMelee) {
      for (let y = Math.max(0, m.y - 2); y <= Math.min(49, m.y + 2); y++) {
        for (let x = Math.max(0, m.x - 2); x <= Math.min(49, m.x + 2); x++) {
          const idx = y * 50 + x;
          if (costs[idx] === FLOW_INF) continue;
          const dist = Math.max(Math.abs(x - m.x), Math.abs(y - m.y));
          const bump = dist <= 1 ? meleePenalty : Math.ceil(meleePenalty / 2);
          costs[idx] = clampCost(costs[idx] + bump);
        }
      }
    }
  }

  if (opts.walls && opts.walls.length > 0) {
    const dps = Math.max(1, opts.dismantleDps ?? DEFAULT_DISMANTLE_DPS);
    const discount = opts.breachDiscount ?? 0.8;
    for (const w of opts.walls) {
      if (w.x < 0 || w.x > 49 || w.y < 0 || w.y > 49 || w.hits <= 0) continue;
      const idx = w.y * 50 + w.x;
      if (opts.wallsImpassable) {
        costs[idx] = FLOW_INF;
        continue;
      }
      if (costs[idx] === FLOW_INF) continue;
      const effHits = w.underAttack ? w.hits * discount : w.hits;
      const breachTicks = Math.max(1, Math.ceil(effHits / dps));
      costs[idx] = clampCost(costs[idx] + breachTicks);
    }
  }

  return costs;
}

export function dilateCosts2x2(
  tileCosts: Uint16Array,
  crowdAnchors: readonly FlowSpot[] = [],
  crowdPenalty = 12
): Uint16Array {
  const out = new Uint16Array(2500);
  out.fill(FLOW_INF);
  for (let y = 0; y < 49; y++) {
    const r0 = y * 50;
    const r1 = (y + 1) * 50;
    for (let x = 0; x < 49; x++) {
      const c00 = tileCosts[r0 + x];
      const c10 = tileCosts[r0 + x + 1];
      const c01 = tileCosts[r1 + x];
      const c11 = tileCosts[r1 + x + 1];
      if (c00 === FLOW_INF || c10 === FLOW_INF || c01 === FLOW_INF || c11 === FLOW_INF) continue;
      const m0 = c00 > c10 ? c00 : c10;
      const m1 = c01 > c11 ? c01 : c11;
      out[r0 + x] = m0 > m1 ? m0 : m1;
    }
  }
  if (crowdAnchors.length > 0 && crowdPenalty > 0) {
    const sideBump = Math.max(1, Math.floor(crowdPenalty / 3));
    for (const a of crowdAnchors) {
      for (let dy = -1; dy <= 1; dy++) {
        const ny = a.y + dy;
        if (ny < 0 || ny >= 49) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = a.x + dx;
          if (nx < 0 || nx >= 49) continue;
          const idx = ny * 50 + nx;
          if (out[idx] === FLOW_INF) continue;
          const bump = dx === 0 && dy === 0 ? crowdPenalty : sideBump;
          out[idx] = clampCost(out[idx] + bump);
        }
      }
    }
  }
  return out;
}

function heapPush(size: number, node: number, cost: number): number {
  let i = size;
  while (i > 0) {
    const p = Math.floor((i - 1) / 2);
    if (heapCosts[p] <= cost) break;
    heapNodes[i] = heapNodes[p];
    heapCosts[i] = heapCosts[p];
    i = p;
  }
  heapNodes[i] = node;
  heapCosts[i] = cost;
  return size + 1;
}

function heapPop(size: number): number {
  const newSize = size - 1;
  if (newSize > 0) {
    const lastNode = heapNodes[newSize];
    const lastCost = heapCosts[newSize];
    let i = 0;
    for (;;) {
      const l = i * 2 + 1;
      const r = l + 1;
      let best = i;
      let bestCost = lastCost;
      if (l < newSize && heapCosts[l] < bestCost) {
        best = l;
        bestCost = heapCosts[l];
      }
      if (r < newSize && heapCosts[r] < bestCost) {
        best = r;
      }
      if (best === i) break;
      heapNodes[i] = heapNodes[best];
      heapCosts[i] = heapCosts[best];
      i = best;
    }
    heapNodes[i] = lastNode;
    heapCosts[i] = lastCost;
  }
  return newSize;
}

export function dijkstraField(costs: Uint16Array, seeds: readonly FlowSeed[]): Uint16Array {
  const dist = new Uint16Array(2500);
  dist.fill(FLOW_INF);
  let heapSize = 0;

  for (const s of seeds) {
    const range = s.range ?? 0;
    const base = s.initialCost ?? 0;
    for (let y = Math.max(0, s.y - range); y <= Math.min(49, s.y + range); y++) {
      for (let x = Math.max(0, s.x - range); x <= Math.min(49, s.x + range); x++) {
        const idx = y * 50 + x;
        if (costs[idx] === FLOW_INF && range > 0) continue;
        if (base < dist[idx]) {
          dist[idx] = base;
          heapSize = heapPush(heapSize, idx, base);
        }
      }
    }
  }

  while (heapSize > 0) {
    const idx = heapNodes[0];
    const d = heapCosts[0];
    heapSize = heapPop(heapSize);
    if (d !== dist[idx]) continue;
    const stepBase = costs[idx] === FLOW_INF ? 1 : costs[idx];
    const x = idx % 50;
    const y = (idx - x) / 50;
    for (const [dx, dy] of STEP_DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
      const nIdx = ny * 50 + nx;
      if (costs[nIdx] === FLOW_INF) continue;
      const nd = d + stepBase;
      const clamped = nd >= FLOW_INF ? FLOW_INF - 1 : nd;
      if (clamped < dist[nIdx]) {
        dist[nIdx] = clamped;
        heapSize = heapPush(heapSize, nIdx, clamped);
      }
    }
  }

  return dist;
}

export function coupledPhalanxField(
  tileCosts: Uint16Array,
  quadCosts: Uint16Array,
  seeds: readonly FlowSeed[],
  squeezePenalty = 28,
  accordionStepPenalty = 6
): { quadDist: Uint16Array; singleDist: Uint16Array; accordionAt: Uint8Array } {
  const quadDist = new Uint16Array(2500);
  const singleDist = new Uint16Array(2500);
  const accordionAt = new Uint8Array(2500);
  quadDist.fill(FLOW_INF);
  singleDist.fill(FLOW_INF);
  let heapSize = 0;

  for (const s of seeds) {
    const range = s.range ?? 0;
    const base = s.initialCost ?? 0;
    for (let y = Math.max(0, s.y - range); y <= Math.min(49, s.y + range); y++) {
      for (let x = Math.max(0, s.x - range); x <= Math.min(49, s.x + range); x++) {
        const idx = y * 50 + x;
        if (tileCosts[idx] === FLOW_INF && range > 0) continue;
        if (base < singleDist[idx]) {
          singleDist[idx] = base;
          heapSize = heapPush(heapSize, 2500 + idx, base);
        }
      }
    }
    const qRange = Math.max(1, range);
    for (let ay = Math.max(0, s.y - qRange - 1); ay <= Math.min(48, s.y + qRange); ay++) {
      for (let ax = Math.max(0, s.x - qRange - 1); ax <= Math.min(48, s.x + qRange); ax++) {
        const minCornerDist = Math.max(Math.max(0, ax - s.x, s.x - (ax + 1)), Math.max(0, ay - s.y, s.y - (ay + 1)));
        if (minCornerDist > qRange) continue;
        const qIdx = ay * 50 + ax;
        const qc = quadCosts[qIdx];
        if (qc === FLOW_INF) continue;
        const qInit = range > 0 && minCornerDist <= range ? base : base + (qc > 1 ? qc - 1 : 0);
        if (qInit < quadDist[qIdx]) {
          quadDist[qIdx] = qInit;
          accordionAt[qIdx] = 0;
          heapSize = heapPush(heapSize, qIdx, qInit);
        }
      }
    }
  }

  while (heapSize > 0) {
    const node = heapNodes[0];
    const d = heapCosts[0];
    heapSize = heapPop(heapSize);

    if (node < 2500) {
      if (d !== quadDist[node]) continue;
      const x = node % 50;
      const y = (node - x) / 50;
      const stepCost = quadCosts[node] === FLOW_INF ? 1 : quadCosts[node];
      for (const [dx, dy] of STEP_DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx > 48 || ny < 0 || ny > 48) continue;
        const nIdx = ny * 50 + nx;
        if (quadCosts[nIdx] === FLOW_INF) continue;
        const nd = Math.min(FLOW_INF - 1, d + stepCost);
        if (nd < quadDist[nIdx]) {
          quadDist[nIdx] = nd;
          accordionAt[nIdx] = 0;
          heapSize = heapPush(heapSize, nIdx, nd);
        }
      }
      const reform = Math.min(FLOW_INF - 1, d + REFORM_COST);
      for (let cy = y; cy <= y + 1; cy++) {
        for (let cx = x; cx <= x + 1; cx++) {
          const cIdx = cy * 50 + cx;
          if (tileCosts[cIdx] === FLOW_INF) continue;
          if (reform < singleDist[cIdx]) {
            singleDist[cIdx] = reform;
            heapSize = heapPush(heapSize, 2500 + cIdx, reform);
          }
        }
      }
    } else {
      const idx = node - 2500;
      if (d !== singleDist[idx]) continue;
      const x = idx % 50;
      const y = (idx - x) / 50;
      const baseTile = tileCosts[idx] === FLOW_INF ? 1 : tileCosts[idx];
      const stepCost = baseTile + accordionStepPenalty;
      for (const [dx, dy] of STEP_DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
        const nIdx = ny * 50 + nx;
        if (tileCosts[nIdx] === FLOW_INF) continue;
        const nd = Math.min(FLOW_INF - 1, d + stepCost);
        if (nd < singleDist[nIdx]) {
          singleDist[nIdx] = nd;
          heapSize = heapPush(heapSize, 2500 + nIdx, nd);
        }
      }
      if (squeezePenalty < FLOW_INF) {
        const squeeze = Math.min(FLOW_INF - 1, d + squeezePenalty);
        for (let ay = Math.max(0, y - 1); ay <= Math.min(48, y); ay++) {
          for (let ax = Math.max(0, x - 1); ax <= Math.min(48, x); ax++) {
            const qIdx = ay * 50 + ax;
            if (quadCosts[qIdx] === FLOW_INF) continue;
            if (squeeze < quadDist[qIdx]) {
              quadDist[qIdx] = squeeze;
              accordionAt[qIdx] = 1;
              heapSize = heapPush(heapSize, qIdx, squeeze);
            }
          }
        }
      }
    }
  }

  const rawSingle = dijkstraField(tileCosts, seeds);
  return { quadDist, singleDist: rawSingle, accordionAt };
}

export function facingFromDelta(dx: number, dy: number): FacingDir {
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 3 : 7;
  return dy >= 0 ? 5 : 1;
}

function wallsInAnchor(wallHits: Uint32Array, ax: number, ay: number): { x: number; y: number; hits: number }[] {
  const out: { x: number; y: number; hits: number }[] = [];
  for (let cy = ay; cy <= ay + 1; cy++) {
    for (let cx = ax; cx <= ax + 1; cx++) {
      const h = wallHits[cy * 50 + cx];
      if (h > 0) out.push({ x: cx, y: cy, hits: h });
    }
  }
  out.sort((a, b) => a.hits - b.hits);
  return out;
}

export function buildBreachField(opts: FlowFieldOptions, targets: readonly FlowSeed[]): PhalanxFlowField {
  const towerDps = buildTowerDpsMap(opts.towers);
  const wallHits = buildWallHitsMap(opts.walls);
  const mergedOpts: FlowFieldOptions = {
    towerWeight: 0.005,
    ...opts
  };
  const tileCosts = buildTileCostMap(mergedOpts, towerDps);
  for (const t of targets) {
    if (t.x >= 0 && t.x < 50 && t.y >= 0 && t.y < 50 && wallHits[t.y * 50 + t.x] === 0) {
      if (terrainAt(opts.terrain, t.x, t.y) % 2 !== 1) tileCosts[t.y * 50 + t.x] = PLAIN_COST;
    }
  }
  const quadCosts = dilateCosts2x2(tileCosts, opts.crowdAnchors, opts.crowdPenalty ?? 12);
  const hasTowers = Boolean(opts.towers && opts.towers.length > 0);
  const { quadDist, singleDist, accordionAt } = coupledPhalanxField(
    tileCosts,
    quadCosts,
    targets,
    opts.squeezePenalty ?? (hasTowers ? 5000 : 28),
    opts.accordionStepPenalty ?? 6
  );
  return {
    tileCosts,
    quadCosts,
    towerDps,
    wallHits,
    quadDist,
    singleDist,
    accordionAt,
    seeds: targets
  };
}

export function buildRangedField(opts: FlowFieldOptions, targets: readonly FlowSpot[]): PhalanxFlowField {
  const towerDps = buildTowerDpsMap(opts.towers);
  const wallHits = buildWallHitsMap(opts.walls);
  const mergedOpts: FlowFieldOptions = {
    towerWeight: 0.02,
    meleePenalty: 40,
    dismantleDps: 4000,
    ...opts
  };
  const tileCosts = buildTileCostMap(mergedOpts, towerDps);
  const rangedSeeds: FlowSeed[] = [];
  const bestInit = new Uint16Array(2500);
  bestInit.fill(FLOW_INF);

  for (const t of targets) {
    for (let y = Math.max(1, t.y - 3); y <= Math.min(48, t.y + 3); y++) {
      for (let x = Math.max(1, t.x - 3); x <= Math.min(48, t.x + 3); x++) {
        const d = Math.max(Math.abs(x - t.x), Math.abs(y - t.y));
        if (d < 2 || d > 3) continue;
        const idx = y * 50 + x;
        if (tileCosts[idx] === FLOW_INF) continue;
        const init = d === 2 ? 0 : 2;
        if (init < bestInit[idx]) bestInit[idx] = init;
      }
    }
  }
  for (let i = 0; i < 2500; i++) {
    if (bestInit[i] < FLOW_INF) {
      const x = i % 50;
      const y = (i - x) / 50;
      rangedSeeds.push({ x, y, range: 0, initialCost: bestInit[i] });
    }
  }

  const quadCosts = dilateCosts2x2(tileCosts, opts.crowdAnchors, opts.crowdPenalty ?? 12);
  const hasTowers = Boolean(opts.towers && opts.towers.length > 0);
  const { quadDist, singleDist, accordionAt } = coupledPhalanxField(
    tileCosts,
    quadCosts,
    rangedSeeds,
    opts.squeezePenalty ?? (hasTowers ? 5000 : 28),
    opts.accordionStepPenalty ?? 6
  );
  return {
    tileCosts,
    quadCosts,
    towerDps,
    wallHits,
    quadDist,
    singleDist,
    accordionAt,
    seeds: rangedSeeds
  };
}

export function buildRetreatField(opts: FlowFieldOptions, safeSeeds: readonly FlowSeed[]): PhalanxFlowField {
  const towerDps = buildTowerDpsMap(opts.towers);
  const wallHits = buildWallHitsMap(opts.walls);
  const mergedOpts: FlowFieldOptions = {
    towerWeight: 0.05,
    exitPushDepth: 0,
    wallsImpassable: true,
    ...opts
  };
  const tileCosts = buildTileCostMap(mergedOpts, towerDps);
  const quadCosts = dilateCosts2x2(tileCosts);
  const { quadDist, singleDist, accordionAt } = coupledPhalanxField(
    tileCosts,
    quadCosts,
    safeSeeds,
    opts.squeezePenalty ?? 28,
    opts.accordionStepPenalty ?? 6
  );
  return {
    tileCosts,
    quadCosts,
    towerDps,
    wallHits,
    quadDist,
    singleDist,
    accordionAt,
    seeds: safeSeeds
  };
}

export function bestQuadStep(
  field: PhalanxFlowField,
  ax: number,
  ay: number,
  isBlockedAnchor?: (nx: number, ny: number) => boolean
): QuadStepOrder | null {
  if (ax < 0 || ax > 48 || ay < 0 || ay > 48) return null;
  const hereIdx = ay * 50 + ax;
  const hereDist = field.quadDist[hereIdx];
  const accordion = field.accordionAt[hereIdx] === 1;

  let bestDx = 0;
  let bestDy = 0;
  let bestDist = hereDist > 0 && hereDist < FLOW_INF && !accordion ? hereDist + 1 : 0;
  let bestCard = true;

  for (const [dx, dy] of STEP_DIRS) {
    const nx = ax + dx;
    const ny = ay + dy;
    if (nx < 0 || nx > 48 || ny < 0 || ny > 48) continue;
    const nIdx = ny * 50 + nx;
    const nd = field.quadDist[nIdx];
    const stepCost = field.quadCosts[nIdx];
    if (nd === FLOW_INF || stepCost === FLOW_INF) continue;
    const total = nd + stepCost;
    const candWalls = wallsInAnchor(field.wallHits, nx, ny);
    if (candWalls.length === 0 && isBlockedAnchor && isBlockedAnchor(nx, ny)) continue;
    const isCard = Math.abs(dx) + Math.abs(dy) === 1;
    if (total < bestDist || (total === bestDist && isCard && !bestCard)) {
      bestDist = total;
      bestDx = dx;
      bestDy = dy;
      bestCard = isCard;
    }
  }

  if (bestDx === 0 && bestDy === 0) {
    if (hereDist === FLOW_INF) return null;
    let seedFacing: FacingDir = 3;
    let bestSeedDist = Infinity;
    for (const s of field.seeds) {
      const cx = ax + 0.5;
      const cy = ay + 0.5;
      const d = Math.max(Math.abs(s.x - cx), Math.abs(s.y - cy));
      if (d < bestSeedDist) {
        bestSeedDist = d;
        seedFacing = facingFromDelta(s.x - cx, s.y - cy);
      }
    }
    return {
      dx: 0,
      dy: 0,
      facing: seedFacing,
      blockedByWall: false,
      accordion,
      wallTargets: []
    };
  }

  const targetX = ax + bestDx;
  const targetY = ay + bestDy;
  const walls = wallsInAnchor(field.wallHits, targetX, targetY);

  if (walls.length > 0 && bestDx !== 0 && bestDy !== 0) {
    const cardCandidates: [number, number][] = [
      [0, bestDy],
      [bestDx, 0]
    ];
    for (const [cdx, cdy] of cardCandidates) {
      const cx = ax + cdx;
      const cy = ay + cdy;
      if (cx < 0 || cx > 48 || cy < 0 || cy > 48) continue;
      if (field.quadCosts[cy * 50 + cx] === FLOW_INF) continue;
      if (wallsInAnchor(field.wallHits, cx, cy).length > 0) continue;
      if (isBlockedAnchor && isBlockedAnchor(cx, cy)) continue;
      if (Math.max(Math.abs(cx - targetX), Math.abs(cy - targetY)) <= 1) {
        return {
          dx: cdx,
          dy: cdy,
          facing: facingFromDelta(targetX - cx, targetY - cy),
          blockedByWall: false,
          accordion: false,
          wallTargets: []
        };
      }
    }
  }

  let facing = facingFromDelta(bestDx, bestDy);
  if (walls.length > 0) {
    const w = walls[0];
    const wdx = w.x < ax ? -1 : w.x > ax + 1 ? 1 : 0;
    const wdy = w.y < ay ? -1 : w.y > ay + 1 ? 1 : 0;
    if (wdx !== 0 || wdy !== 0) facing = facingFromDelta(wdx, wdy);
  }

  return {
    dx: bestDx,
    dy: bestDy,
    facing,
    blockedByWall: walls.length > 0,
    accordion,
    wallTargets: walls
  };
}

export function bestSingleStep(
  field: PhalanxFlowField,
  x: number,
  y: number,
  isBlockedTile?: (nx: number, ny: number) => boolean
): { dx: number; dy: number; blockedByWall: boolean } | null {
  if (x < 0 || x > 49 || y < 0 || y > 49) return null;
  const hereDist = field.singleDist[y * 50 + x];
  let bestDx = 0;
  let bestDy = 0;
  let bestDist = hereDist > 0 && hereDist < FLOW_INF ? hereDist + 1 : 0;
  let bestCard = true;

  for (const [dx, dy] of STEP_DIRS) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
    const candIdx = ny * 50 + nx;
    const nd = field.singleDist[candIdx];
    const stepCost = field.tileCosts[candIdx];
    if (nd === FLOW_INF || stepCost === FLOW_INF) continue;
    const total = nd + stepCost;
    const hasWall = field.wallHits[candIdx] > 0;
    if (!hasWall && isBlockedTile && isBlockedTile(nx, ny)) continue;
    const isCard = Math.abs(dx) + Math.abs(dy) === 1;
    if (total < bestDist || (total === bestDist && isCard && !bestCard)) {
      bestDist = total;
      bestDx = dx;
      bestDy = dy;
      bestCard = isCard;
    }
  }

  if (bestDx === 0 && bestDy === 0) {
    return hereDist === FLOW_INF ? null : { dx: 0, dy: 0, blockedByWall: false };
  }
  const destIdx = (y + bestDy) * 50 + (x + bestDx);
  return {
    dx: bestDx,
    dy: bestDy,
    blockedByWall: field.wallHits[destIdx] > 0
  };
}

export interface RoomFlowSnapshot {
  options: FlowFieldOptions;
  breachTargets: FlowSeed[];
  rangedTargets: FlowSpot[];
  retreatSeeds: FlowSeed[];
  structureCount: number;
}

const PRIORITY_TARGET_TYPES = new Set<string>(["spawn", "tower", "storage", "terminal", "invaderCore"]);
const PASSABLE_STRUCTURE_TYPES = new Set<string>(["road", "container"]);

export function extractRoomFlowInput(
  room: Room,
  activeWallKeys?: ReadonlySet<number>,
  crowdAnchors?: readonly FlowSpot[],
  dismantleDps = DEFAULT_DISMANTLE_DPS
): RoomFlowSnapshot {
  const terrainObj = room.getTerrain();
  const raw = typeof terrainObj.getRawBuffer === "function" ? terrainObj.getRawBuffer() : undefined;
  const terrain: FlowTileFn | Uint8Array = raw ?? ((x: number, y: number) => terrainObj.get(x, y));

  const roads: FlowSpot[] = [];
  const obstacles: FlowSpot[] = [];
  const walls: FlowWallSpec[] = [];
  const towers: FlowSpot[] = [];
  const breachTargets: FlowSeed[] = [];
  const prioritySpots: FlowSpot[] = [];
  const otherHostileStructures: FlowSpot[] = [];

  const structures = room.find(FIND_STRUCTURES);
  for (const s of structures) {
    const st = s.structureType as string;
    const x = s.pos.x;
    const y = s.pos.y;
    if (st === "road") {
      roads.push({ x, y });
      continue;
    }
    if (st === "constructedWall") {
      if (s.hits > 0) {
        walls.push({
          x,
          y,
          hits: s.hits,
          underAttack: activeWallKeys?.has(y * 50 + x)
        });
      }
      continue;
    }
    if (st === "rampart") {
      const ramp = s as StructureRampart;
      if (!ramp.my && !ramp.isPublic && ramp.hits > 0) {
        walls.push({
          x,
          y,
          hits: ramp.hits,
          underAttack: activeWallKeys?.has(y * 50 + x)
        });
      }
      continue;
    }
    if (PASSABLE_STRUCTURE_TYPES.has(st)) continue;
    const owned = s as OwnedStructure;
    if (owned.my) {
      obstacles.push({ x, y });
      continue;
    }
    if (st === "controller" || st === "keeperLair" || st === "extractor") {
      obstacles.push({ x, y });
      continue;
    }
    if (st === "tower") {
      const tower = s as StructureTower;
      const energy = tower.store ? tower.store[RESOURCE_ENERGY] ?? 0 : 0;
      if (energy >= 10) towers.push({ x, y });
    }
    if (PRIORITY_TARGET_TYPES.has(st)) {
      breachTargets.push({ x, y, range: 0 });
      prioritySpots.push({ x, y });
      if (s.hits > 0) {
        walls.push({
          x,
          y,
          hits: s.hits,
          underAttack: activeWallKeys?.has(y * 50 + x)
        });
      } else {
        obstacles.push({ x, y });
      }
    } else if (s.hits > 0) {
      otherHostileStructures.push({ x, y });
      walls.push({
        x,
        y,
        hits: s.hits,
        underAttack: activeWallKeys?.has(y * 50 + x)
      });
    } else {
      obstacles.push({ x, y });
    }
  }

  for (const src of room.find(FIND_SOURCES)) obstacles.push({ x: src.pos.x, y: src.pos.y });
  for (const min of room.find(FIND_MINERALS)) obstacles.push({ x: min.pos.x, y: min.pos.y });

  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  const enemyMelee: FlowSpot[] = [];
  const rangedTargets: FlowSpot[] = [...prioritySpots];
  for (const h of hostiles) {
    if (h.getActiveBodyparts(ATTACK) > 0) enemyMelee.push({ x: h.pos.x, y: h.pos.y });
    rangedTargets.push({ x: h.pos.x, y: h.pos.y });
  }

  if (breachTargets.length === 0) {
    for (const spot of otherHostileStructures) breachTargets.push({ x: spot.x, y: spot.y, range: 0 });
    if (breachTargets.length === 0) {
      for (const h of hostiles) breachTargets.push({ x: h.pos.x, y: h.pos.y, range: 0 });
    }
  }
  if (rangedTargets.length === 0) {
    for (const b of breachTargets) rangedTargets.push({ x: b.x, y: b.y });
  }

  const retreatSeeds: FlowSeed[] = [];
  for (const exitPos of room.find(FIND_EXIT)) {
    retreatSeeds.push({ x: exitPos.x, y: exitPos.y, range: 0 });
  }

  return {
    options: {
      terrain,
      roads,
      obstacles,
      walls,
      towers,
      enemyMelee,
      crowdAnchors,
      dismantleDps
    },
    breachTargets,
    rangedTargets,
    retreatSeeds,
    structureCount: structures.length
  };
}

export interface CachedRoomFields {
  tick: number;
  structureCount: number;
  breachField: PhalanxFlowField;
  rangedField: PhalanxFlowField;
  retreatField: PhalanxFlowField;
}

export class RoomFlowCache {
  private readonly entries = new Map<string, CachedRoomFields>();

  public constructor(private readonly ttl = 16) {}

  public get(
    room: Room,
    now: number,
    activeWallKeys?: ReadonlySet<number>,
    crowdAnchors?: readonly FlowSpot[],
    dismantleDps = DEFAULT_DISMANTLE_DPS
  ): CachedRoomFields {
    const existing = this.entries.get(room.name);
    const currentStructCount = room.find(FIND_STRUCTURES).length;
    if (
      existing &&
      now - existing.tick < this.ttl &&
      existing.structureCount === currentStructCount &&
      (!crowdAnchors || crowdAnchors.length === 0)
    ) {
      return existing;
    }
    const snap = extractRoomFlowInput(room, activeWallKeys, crowdAnchors, dismantleDps);
    const computed: CachedRoomFields = {
      tick: now,
      structureCount: snap.structureCount,
      breachField: buildBreachField(snap.options, snap.breachTargets),
      rangedField: buildRangedField(snap.options, snap.rangedTargets),
      retreatField: buildRetreatField(snap.options, snap.retreatSeeds)
    };
    this.entries.set(room.name, computed);
    return computed;
  }

  public invalidate(roomName?: string): void {
    if (roomName) this.entries.delete(roomName);
    else this.entries.clear();
  }
}

export function drawFlowFieldVisuals(room: Room, field: PhalanxFlowField, step = 2): void {
  if (typeof room.visual === "undefined") return;
  const vis = room.visual;
  for (let y = 1; y < 48; y += step) {
    for (let x = 1; x < 48; x += step) {
      const d = field.quadDist[y * 50 + x];
      if (d === FLOW_INF) continue;
      const order = bestQuadStep(field, x, y);
      if (!order) continue;
      if (order.dx !== 0 || order.dy !== 0) {
        vis.line(x + 0.5, y + 0.5, x + 0.5 + order.dx * 0.45, y + 0.5 + order.dy * 0.45, {
          color: order.blockedByWall ? "#ff5a5a" : order.accordion ? "#ffe56d" : "#6ff0ff",
          width: 0.08,
          opacity: 0.45
        });
      }
    }
  }
}

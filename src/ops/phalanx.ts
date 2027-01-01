import {
  FLOW_INF,
  FacingDir,
  FlowSeed,
  PhalanxFlowField,
  RoomFlowCache,
  bestQuadStep,
  bestSingleStep,
  buildBreachField,
  buildTileCostMap,
  buildTowerDpsMap,
  dijkstraField,
  extractRoomFlowInput
} from "./flowField";
import { markPhalanxCreep, yieldCivilianTile } from "./traffic";
import { roomAt, roomXY } from "./paths";

export type PhalanxRole = "breach" | "assault" | "ranged" | "healer";
export type MoveDir = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export type TowerFingerprint = "overkills-chaff" | "baits-armed" | "smart-hold" | "unknown";

export interface Pos2D {
  x: number;
  y: number;
}

export interface RoomPos2D extends Pos2D {
  room: string;
}

export interface TowerProbeSample {
  moveProbePresented: boolean;
  moveProbeShots: number;
  armedProbePresented: boolean;
  armedProbeShots: number;
}

export interface PhalanxQuadState {
  id: string;
  room: string;
  ax: number;
  ay: number;
  facing: FacingDir;
  mode: "muster" | "quad" | "accordion" | "relief";
  entryQuadDist: number;
  coilAnchor: Pos2D | null;
  coilTargets: Pos2D[];
  goalRoom: string;
  goalSpot: Pos2D;
  retreating: boolean;
  reliefPartnerId: string | null;
  reliefPhase: 0 | 1;
  reliefFlank: 1 | -1;
  reliefRole: "retiring" | "relieving" | null;
  reliefSlot: { ax: number; ay: number; facing: FacingDir } | null;
}

const DIR_DELTAS: Record<MoveDir, [number, number]> = {
  0: [0, 0],
  1: [0, -1],
  2: [1, -1],
  3: [1, 0],
  4: [1, 1],
  5: [0, 1],
  6: [-1, 1],
  7: [-1, 0],
  8: [-1, -1]
};

const CORNERS: readonly [number, number][] = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1]
];

const FACING_SLOTS: Record<FacingDir, readonly [number, number, number, number]> = {
  1: [0, 1, 2, 3],
  3: [1, 3, 0, 2],
  5: [3, 2, 1, 0],
  7: [2, 0, 3, 1]
};

const FLIPPED_SLOTS: Record<FacingDir, readonly [number, number, number, number]> = {
  1: [1, 0, 3, 2],
  3: [3, 1, 2, 0],
  5: [2, 3, 0, 1],
  7: [0, 2, 1, 3]
};

const MOVE_BOOST_TIERS = ["XZHO2", "ZHO2", "ZO"] as const;
const TOUGH_BOOST_TIERS = ["XGHO2", "GHO2", "GO"] as const;
const ROLE_BOOST_TIERS: Record<PhalanxRole, readonly string[]> = {
  breach: ["XZH2O", "ZH2O", "ZH"],
  assault: ["XUH2O", "UH2O", "UH"],
  ranged: ["XKHO2", "KHO2", "KO"],
  healer: ["XLHO2", "LHO2", "LO"]
};

const ROLE_ACTIVE_PART: Record<PhalanxRole, BodyPartConstant> = {
  breach: "work" as BodyPartConstant,
  assault: "attack" as BodyPartConstant,
  ranged: "ranged_attack" as BodyPartConstant,
  healer: "heal" as BodyPartConstant
};

const COMPOUND_TO_PART: Record<string, BodyPartConstant> = {
  ZO: "move" as BodyPartConstant,
  ZHO2: "move" as BodyPartConstant,
  XZHO2: "move" as BodyPartConstant,
  GO: "tough" as BodyPartConstant,
  GHO2: "tough" as BodyPartConstant,
  XGHO2: "tough" as BodyPartConstant,
  ZH: "work" as BodyPartConstant,
  ZH2O: "work" as BodyPartConstant,
  XZH2O: "work" as BodyPartConstant,
  UH: "attack" as BodyPartConstant,
  UH2O: "attack" as BodyPartConstant,
  XUH2O: "attack" as BodyPartConstant,
  KO: "ranged_attack" as BodyPartConstant,
  KHO2: "ranged_attack" as BodyPartConstant,
  XKHO2: "ranged_attack" as BodyPartConstant,
  LO: "heal" as BodyPartConstant,
  LHO2: "heal" as BodyPartConstant,
  XLHO2: "heal" as BodyPartConstant
};

export function dirFromDelta(dx: number, dy: number): MoveDir {
  if (dx === 0 && dy === 0) return 0;
  if (dx === 0 && dy === -1) return 1;
  if (dx === 1 && dy === -1) return 2;
  if (dx === 1 && dy === 0) return 3;
  if (dx === 1 && dy === 1) return 4;
  if (dx === 0 && dy === 1) return 5;
  if (dx === -1 && dy === 1) return 6;
  if (dx === -1 && dy === 0) return 7;
  if (dx === -1 && dy === -1) return 8;
  return 0;
}

export function applyDir2D(pos: Pos2D, dir: MoveDir): Pos2D {
  const [dx, dy] = DIR_DELTAS[dir];
  return { x: pos.x + dx, y: pos.y + dy };
}

export function chebDist(a: Pos2D, b: Pos2D): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export function phalanxSpecialistBody(
  role: PhalanxRole,
  opts: { tough?: number; move?: number; total?: number } = {}
): BodyPartConstant[] {
  const total = Math.min(50, Math.max(4, opts.total ?? 50));
  const move = Math.max(1, Math.min(total - 1, opts.move ?? Math.ceil(total / 5)));
  const defaultTough = total >= 50 ? 18 : Math.floor((total - move) * 0.35);
  const tough = Math.max(0, Math.min(total - move - 1, opts.tough ?? defaultTough));
  const activeCount = total - move - tough;
  const activePart = ROLE_ACTIVE_PART[role];
  const toughPart = "tough" as BodyPartConstant;
  const movePart = "move" as BodyPartConstant;

  const body: BodyPartConstant[] = [];
  for (let i = 0; i < tough; i++) body.push(toughPart);
  for (let i = 0; i < move - 1; i++) body.push(movePart);
  for (let i = 0; i < activeCount; i++) body.push(activePart);
  body.push(movePart);
  return body;
}

export function choosePhalanxBoosts(
  role: PhalanxRole,
  stocks: Partial<Record<string, number>>,
  minAmount = 900
): ResourceConstant[] {
  const out: ResourceConstant[] = [];
  const pickTier = (tiers: readonly string[]): void => {
    for (const compound of tiers) {
      if ((stocks[compound] ?? 0) >= minAmount) {
        out.push(compound as ResourceConstant);
        return;
      }
    }
  };
  pickTier(MOVE_BOOST_TIERS);
  pickTier(TOUGH_BOOST_TIERS);
  pickTier(ROLE_BOOST_TIERS[role]);
  return out;
}

export function quadMaxPairDist(positions: readonly Pos2D[]): number {
  let maxD = 0;
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      const d = chebDist(positions[i], positions[j]);
      if (d > maxD) maxD = d;
    }
  }
  return maxD;
}

export function quadCornerPositions(
  ax: number,
  ay: number,
  facing: FacingDir,
  flipped = false
): [Pos2D, Pos2D, Pos2D, Pos2D] {
  const slots = flipped ? FLIPPED_SLOTS[facing] : FACING_SLOTS[facing];
  return [
    { x: ax + CORNERS[slots[0]][0], y: ay + CORNERS[slots[0]][1] },
    { x: ax + CORNERS[slots[1]][0], y: ay + CORNERS[slots[1]][1] },
    { x: ax + CORNERS[slots[2]][0], y: ay + CORNERS[slots[2]][1] },
    { x: ax + CORNERS[slots[3]][0], y: ay + CORNERS[slots[3]][1] }
  ];
}

export function quadMatchesFacing(
  positions: readonly [Pos2D, Pos2D, Pos2D, Pos2D],
  ax: number,
  ay: number,
  facing: FacingDir
): boolean {
  const s = FACING_SLOTS[facing];
  const fA = { x: ax + CORNERS[s[0]][0], y: ay + CORNERS[s[0]][1] };
  const fB = { x: ax + CORNERS[s[1]][0], y: ay + CORNERS[s[1]][1] };
  const bA = { x: ax + CORNERS[s[2]][0], y: ay + CORNERS[s[2]][1] };
  const bB = { x: ax + CORNERS[s[3]][0], y: ay + CORNERS[s[3]][1] };

  const frontOk =
    (positions[0].x === fA.x && positions[0].y === fA.y && positions[1].x === fB.x && positions[1].y === fB.y) ||
    (positions[0].x === fB.x && positions[0].y === fB.y && positions[1].x === fA.x && positions[1].y === fA.y);
  const backOk =
    (positions[2].x === bA.x && positions[2].y === bA.y && positions[3].x === bB.x && positions[3].y === bB.y) ||
    (positions[2].x === bB.x && positions[2].y === bB.y && positions[3].x === bA.x && positions[3].y === bA.y);
  return frontOk && backOk;
}

export function planInPlaceRotation(
  positions: readonly [Pos2D, Pos2D, Pos2D, Pos2D],
  ax: number,
  ay: number,
  targetFacing: FacingDir,
  flipFrontBack = false
): [MoveDir, MoveDir, MoveDir, MoveDir] | null {
  for (const p of positions) {
    if (p.x < ax || p.x > ax + 1 || p.y < ay || p.y > ay + 1) return null;
  }
  const s = FACING_SLOTS[targetFacing];
  const f0 = { x: ax + CORNERS[s[0]][0], y: ay + CORNERS[s[0]][1] };
  const f1 = { x: ax + CORNERS[s[1]][0], y: ay + CORNERS[s[1]][1] };
  const b0 = { x: ax + CORNERS[s[2]][0], y: ay + CORNERS[s[2]][1] };
  const b1 = { x: ax + CORNERS[s[3]][0], y: ay + CORNERS[s[3]][1] };

  const candidates: [Pos2D, Pos2D, Pos2D, Pos2D][] = flipFrontBack
    ? [
        [f0, f1, b0, b1],
        [f1, f0, b1, b0]
      ]
    : [
        [f0, f1, b0, b1],
        [f1, f0, b0, b1],
        [f0, f1, b1, b0],
        [f1, f0, b1, b0]
      ];

  let bestDirs: [MoveDir, MoveDir, MoveDir, MoveDir] | null = null;
  let bestMoves = Infinity;

  for (const cand of candidates) {
    if (
      flipFrontBack &&
      positions[0].x === cand[0].x &&
      positions[0].y === cand[0].y &&
      positions[1].x === cand[1].x &&
      positions[1].y === cand[1].y
    ) {
      continue;
    }
    const dirs: [MoveDir, MoveDir, MoveDir, MoveDir] = [0, 0, 0, 0];
    let moves = 0;
    let valid = true;
    for (let i = 0; i < 4; i++) {
      const dx = cand[i].x - positions[i].x;
      const dy = cand[i].y - positions[i].y;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        valid = false;
        break;
      }
      const d = dirFromDelta(dx, dy);
      dirs[i] = d;
      if (d !== 0) moves++;
    }
    if (valid && moves < bestMoves) {
      bestMoves = moves;
      bestDirs = dirs;
    }
  }
  return bestDirs;
}

function facingBasis(facing: FacingDir): { fx: number; fy: number; rx: number; ry: number } {
  if (facing === 1) return { fx: 0, fy: -1, rx: 1, ry: 0 };
  if (facing === 3) return { fx: 1, fy: 0, rx: 0, ry: 1 };
  if (facing === 5) return { fx: 0, fy: 1, rx: -1, ry: 0 };
  return { fx: -1, fy: 0, rx: 0, ry: -1 };
}

export function reliefStagingAnchor(slot: { ax: number; ay: number; facing: FacingDir }, flankSign: 1 | -1): Pos2D {
  const { fx, fy, rx, ry } = facingBasis(slot.facing);
  const bx = -fx;
  const by = -fy;
  return {
    x: slot.ax + 2 * bx - flankSign * rx,
    y: slot.ay + 2 * by - flankSign * ry
  };
}

export function planReliefSwapTick(
  slot: { ax: number; ay: number; facing: FacingDir },
  retiringPos: readonly [Pos2D, Pos2D, Pos2D, Pos2D],
  reliefPos: readonly [Pos2D, Pos2D, Pos2D, Pos2D],
  flankSign: 1 | -1,
  phase: 0 | 1
): {
  retiringDirs: [MoveDir, MoveDir, MoveDir, MoveDir];
  reliefDirs: [MoveDir, MoveDir, MoveDir, MoveDir];
  nextRetiringAnchor: Pos2D;
  nextReliefAnchor: Pos2D;
} | null {
  if (quadMaxPairDist(retiringPos) > 1 || quadMaxPairDist(reliefPos) > 1) return null;
  const { fx, fy, rx, ry } = facingBasis(slot.facing);
  const bx = -fx;
  const by = -fy;

  let retDx: number;
  let retDy: number;
  let relDx: number;
  let relDy: number;

  if (phase === 0) {
    retDx = bx + flankSign * rx;
    retDy = by + flankSign * ry;
    relDx = fx;
    relDy = fy;
  } else {
    retDx = bx - flankSign * rx;
    retDy = by - flankSign * ry;
    relDx = fx + flankSign * rx;
    relDy = fy + flankSign * ry;
  }

  const retDir = dirFromDelta(retDx, retDy);
  const relDir = dirFromDelta(relDx, relDy);
  if (retDir === 0 || relDir === 0) return null;

  const minAnchor = (ps: readonly Pos2D[], dir: MoveDir): Pos2D => {
    let minX = Infinity;
    let minY = Infinity;
    for (const p of ps) {
      const np = applyDir2D(p, dir);
      if (np.x < minX) minX = np.x;
      if (np.y < minY) minY = np.y;
    }
    return { x: minX, y: minY };
  };

  return {
    retiringDirs: [retDir, retDir, retDir, retDir],
    reliefDirs: [relDir, relDir, relDir, relDir],
    nextRetiringAnchor: minAnchor(retiringPos, retDir),
    nextReliefAnchor: minAnchor(reliefPos, relDir)
  };
}

export function createQuadState(
  id: string,
  room: string,
  ax: number,
  ay: number,
  facing: FacingDir = 3,
  goalRoom = room,
  goalSpot: Pos2D = { x: 25, y: 25 }
): PhalanxQuadState {
  return {
    id,
    room,
    ax,
    ay,
    facing,
    mode: "quad",
    entryQuadDist: FLOW_INF,
    coilAnchor: null,
    coilTargets: [],
    goalRoom,
    goalSpot,
    retreating: false,
    reliefPartnerId: null,
    reliefPhase: 0,
    reliefFlank: 1,
    reliefRole: null,
    reliefSlot: null
  };
}

export function isFrontHealerLinked(positions: readonly [Pos2D, Pos2D, Pos2D, Pos2D]): boolean {
  const f0Ok = chebDist(positions[0], positions[2]) <= 1 || chebDist(positions[0], positions[3]) <= 1;
  const f1Ok = chebDist(positions[1], positions[2]) <= 1 || chebDist(positions[1], positions[3]) <= 1;
  return f0Ok && f1Ok;
}

const SNAKE_ORDER = [0, 2, 1, 3] as const;

function followSnakeHead(
  positions: readonly [Pos2D, Pos2D, Pos2D, Pos2D],
  nextHead: Pos2D
): [MoveDir, MoveDir, MoveDir, MoveDir] {
  const dirs: [MoveDir, MoveDir, MoveDir, MoveDir] = [0, 0, 0, 0];
  dirs[SNAKE_ORDER[0]] = dirFromDelta(
    nextHead.x - positions[SNAKE_ORDER[0]].x,
    nextHead.y - positions[SNAKE_ORDER[0]].y
  );
  for (let k = 1; k < 4; k++) {
    const curIdx = SNAKE_ORDER[k];
    const prevIdx = SNAKE_ORDER[k - 1];
    dirs[curIdx] = dirFromDelta(positions[prevIdx].x - positions[curIdx].x, positions[prevIdx].y - positions[curIdx].y);
  }
  return dirs;
}

function findCoilPlan(
  head: Pos2D,
  positions: readonly [Pos2D, Pos2D, Pos2D, Pos2D],
  field: PhalanxFlowField,
  entryQuadDist: number,
  isBlockedTile?: (x: number, y: number) => boolean
): { anchor: Pos2D; targets: Pos2D[]; facing: FacingDir } | null {
  let bestAnchor: Pos2D | null = null;
  let bestDist = FLOW_INF;

  for (let ay = Math.max(1, head.y - 1); ay <= Math.min(47, head.y); ay++) {
    for (let ax = Math.max(1, head.x - 1); ax <= Math.min(47, head.x); ax++) {
      const qIdx = ay * 50 + ax;
      if (field.quadCosts[qIdx] === FLOW_INF) continue;
      if (field.accordionAt[qIdx] !== 0) continue;
      const qd = field.quadDist[qIdx];
      if (qd === FLOW_INF || qd + 8 >= entryQuadDist) continue;
      let tailOverlaps = false;
      for (let i = 1; i < 4; i++) {
        if (positions[i].x >= ax && positions[i].x <= ax + 1 && positions[i].y >= ay && positions[i].y <= ay + 1) {
          tailOverlaps = true;
          break;
        }
      }
      if (tailOverlaps) continue;
      let blocked = false;
      for (let cy = ay; cy <= ay + 1; cy++) {
        for (let cx = ax; cx <= ax + 1; cx++) {
          if (field.wallHits[cy * 50 + cx] > 0) blocked = true;
          if (isBlockedTile && !(cx === head.x && cy === head.y) && isBlockedTile(cx, cy)) blocked = true;
        }
      }
      if (blocked) continue;
      if (qd < bestDist) {
        bestDist = qd;
        bestAnchor = { x: ax, y: ay };
      }
    }
  }

  if (!bestAnchor) return null;
  const order = bestQuadStep(field, bestAnchor.x, bestAnchor.y);
  const facing = order ? order.facing : 3;
  const desired = quadCornerPositions(bestAnchor.x, bestAnchor.y, facing);
  const allCorners: Pos2D[] = [
    { x: bestAnchor.x, y: bestAnchor.y },
    { x: bestAnchor.x + 1, y: bestAnchor.y },
    { x: bestAnchor.x, y: bestAnchor.y + 1 },
    { x: bestAnchor.x + 1, y: bestAnchor.y + 1 }
  ];
  const remaining = allCorners.filter(c => !(c.x === head.x && c.y === head.y));
  const fA = desired[0];
  const fB = desired[1];
  const isFront = (p: Pos2D): boolean => (p.x === fA.x && p.y === fA.y) || (p.x === fB.x && p.y === fB.y);
  const fronts = remaining.filter(isFront);
  const backs = remaining.filter(p => !isFront(p));

  let targets: Pos2D[];
  if (fronts.length === 2 && backs.length === 1) {
    targets = [fronts[0], backs[0], fronts[1]];
  } else if (fronts.length === 1 && backs.length === 2) {
    targets = [backs[0], fronts[0], backs[1]];
  } else {
    targets = remaining;
  }

  return { anchor: bestAnchor, targets, facing };
}

export function planAccordionTick(
  state: PhalanxQuadState,
  positions: readonly [Pos2D, Pos2D, Pos2D, Pos2D],
  field: PhalanxFlowField,
  isBlockedTile?: (x: number, y: number) => boolean
): [MoveDir, MoveDir, MoveDir, MoveDir] {
  const isOwnTile = (x: number, y: number): boolean => positions.some(p => p.x === x && p.y === y);
  const blockedExternal = (x: number, y: number): boolean =>
    Boolean(isBlockedTile && !isOwnTile(x, y) && isBlockedTile(x, y));

  if (state.mode === "quad") {
    const minX = Math.min(positions[0].x, positions[1].x, positions[2].x, positions[3].x);
    const minY = Math.min(positions[0].y, positions[1].y, positions[2].y, positions[3].y);
    state.ax = minX;
    state.ay = minY;

    const blockedAnchor = (nx: number, ny: number): boolean =>
      blockedExternal(nx, ny) ||
      blockedExternal(nx + 1, ny) ||
      blockedExternal(nx, ny + 1) ||
      blockedExternal(nx + 1, ny + 1);

    const quadOrder = bestQuadStep(field, state.ax, state.ay, blockedAnchor);
    if (!quadOrder) return [0, 0, 0, 0];

    if (!quadOrder.accordion && (quadOrder.dx !== 0 || quadOrder.dy !== 0) && !quadOrder.blockedByWall) {
      const dir = dirFromDelta(quadOrder.dx, quadOrder.dy);
      state.ax += quadOrder.dx;
      state.ay += quadOrder.dy;
      state.facing = quadOrder.facing;
      return [dir, dir, dir, dir];
    }

    if (quadOrder.accordion) {
      state.mode = "accordion";
      state.entryQuadDist = field.quadDist[state.ay * 50 + state.ax];
      state.coilAnchor = null;
      state.coilTargets = [];
    } else {
      if (!quadMatchesFacing(positions, state.ax, state.ay, quadOrder.facing)) {
        const rot = planInPlaceRotation(positions, state.ax, state.ay, quadOrder.facing);
        if (rot) {
          state.facing = quadOrder.facing;
          return rot;
        }
      }
      return [0, 0, 0, 0];
    }
  }

  const head = positions[0];
  if (quadMaxPairDist(positions) === 1 && state.coilTargets.length === 0) {
    const minX = Math.min(positions[0].x, positions[1].x, positions[2].x, positions[3].x);
    const minY = Math.min(positions[0].y, positions[1].y, positions[2].y, positions[3].y);
    let bestEntry: Pos2D | null = null;
    let bestEntryCost = FLOW_INF;
    let bestCorner: Pos2D | null = null;

    for (let cy = minY; cy <= minY + 1; cy++) {
      for (let cx = minX; cx <= minX + 1; cx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
            if (nx >= minX && nx <= minX + 1 && ny >= minY && ny <= minY + 1) continue;
            const idx = ny * 50 + nx;
            const tc = field.tileCosts[idx];
            const sd = field.singleDist[idx];
            if (tc === FLOW_INF || sd === FLOW_INF || field.wallHits[idx] > 0) continue;
            if (blockedExternal(nx, ny)) continue;
            if (tc + sd < bestEntryCost) {
              bestEntryCost = tc + sd;
              bestEntry = { x: nx, y: ny };
              bestCorner = { x: cx, y: cy };
            }
          }
        }
      }
    }

    if (!bestEntry || !bestCorner) return [0, 0, 0, 0];
    if (chebDist(head, bestEntry) > 1) {
      const holder = positions.findIndex(p => p.x === bestCorner!.x && p.y === bestCorner!.y);
      if (holder > 0) {
        const swapDirs: [MoveDir, MoveDir, MoveDir, MoveDir] = [0, 0, 0, 0];
        swapDirs[0] = dirFromDelta(positions[holder].x - head.x, positions[holder].y - head.y);
        swapDirs[holder] = dirFromDelta(head.x - positions[holder].x, head.y - positions[holder].y);
        return swapDirs;
      }
    }
    return followSnakeHead(positions, bestEntry);
  }

  if (state.coilTargets.length === 0) {
    const plan = findCoilPlan(head, positions, field, state.entryQuadDist, isBlockedTile);
    if (plan) {
      state.coilAnchor = plan.anchor;
      state.coilTargets = plan.targets;
      state.facing = plan.facing;
    }
  }

  if (state.coilTargets.length > 0) {
    const nextCoil = state.coilTargets[0];
    if (blockedExternal(nextCoil.x, nextCoil.y)) {
      state.coilTargets = [];
      state.coilAnchor = null;
    } else {
      state.coilTargets.shift();
      const dirs = followSnakeHead(positions, nextCoil);
      if (state.coilTargets.length === 0 && state.coilAnchor) {
        state.mode = "quad";
        state.ax = state.coilAnchor.x;
        state.ay = state.coilAnchor.y;
        state.coilAnchor = null;
      }
      return dirs;
    }
  }

  const step = bestSingleStep(field, head.x, head.y, (nx, ny) => isOwnTile(nx, ny) || blockedExternal(nx, ny));
  if (!step || (step.dx === 0 && step.dy === 0) || step.blockedByWall) return [0, 0, 0, 0];
  return followSnakeHead(positions, { x: head.x + step.dx, y: head.y + step.dy });
}

export function planBorderCrossTick(
  fromRoom: string,
  toRoom: string,
  exitDir: FacingDir,
  positions: readonly [RoomPos2D, RoomPos2D, RoomPos2D, RoomPos2D],
  landingClear: boolean
): [MoveDir, MoveDir, MoveDir, MoveDir] {
  const anyInTo = positions.some(p => p.room === toRoom);
  const anyInFrom = positions.some(p => p.room === fromRoom);

  if (anyInTo && anyInFrom) {
    return [exitDir, exitDir, exitDir, exitDir];
  }
  if (!landingClear) return [0, 0, 0, 0];
  return [exitDir, exitDir, exitDir, exitDir];
}

export function classifyTowerFingerprint(sample: TowerProbeSample): TowerFingerprint {
  if (!sample.moveProbePresented && !sample.armedProbePresented) return "unknown";
  if (sample.moveProbePresented && sample.moveProbeShots > 0) return "overkills-chaff";
  if (sample.armedProbePresented) {
    return sample.armedProbeShots > 0 ? "baits-armed" : "smart-hold";
  }
  return "unknown";
}

export function observeTowerEvents(
  room: Room,
  moveProbeIds: ReadonlySet<string>,
  armedProbeIds: ReadonlySet<string>,
  sample: TowerProbeSample
): TowerFingerprint {
  for (const id of moveProbeIds) {
    const c = Game.getObjectById(id as Id<Creep>);
    if (c && c.pos.roomName === room.name && c.pos.x > 0 && c.pos.x < 49 && c.pos.y > 0 && c.pos.y < 49) {
      sample.moveProbePresented = true;
    }
  }
  for (const id of armedProbeIds) {
    const c = Game.getObjectById(id as Id<Creep>);
    if (c && c.pos.roomName === room.name && c.pos.x > 0 && c.pos.x < 49 && c.pos.y > 0 && c.pos.y < 49) {
      sample.armedProbePresented = true;
    }
  }
  if (typeof room.getEventLog === "function") {
    const events = room.getEventLog();
    for (const ev of events) {
      if (ev.event !== EVENT_ATTACK) continue;
      const targetId = ev.data?.targetId;
      if (!targetId) continue;
      if (moveProbeIds.has(targetId)) sample.moveProbeShots++;
      if (armedProbeIds.has(targetId)) sample.armedProbeShots++;
    }
  }
  return classifyTowerFingerprint(sample);
}

function unboostedCountForCompound(creep: Creep, compound: ResourceConstant): number {
  const part = COMPOUND_TO_PART[compound as string];
  if (!part) return 0;
  let count = 0;
  for (const p of creep.body) {
    if (p.type === part && p.hits > 0 && !p.boost) count++;
  }
  return count;
}

export function stepBoostBarCreep(
  creep: Creep,
  labs: readonly StructureLab[],
  wanted: readonly ResourceConstant[],
  reservedTiles?: Set<number>
): { done: boolean; boostedThisTick: number } {
  if (creep.spawning) return { done: false, boostedThisTick: 0 };
  const neededLabs: StructureLab[] = [];
  let boostedThisTick = 0;

  for (const compound of wanted) {
    const needParts = unboostedCountForCompound(creep, compound);
    if (needParts <= 0) continue;
    const readyLab = labs.find(l => (l.store[compound] ?? 0) >= 30 && (l.store[RESOURCE_ENERGY] ?? 0) >= 20);
    if (!readyLab) continue;
    if (chebDist(creep.pos, readyLab.pos) <= 1) {
      if (readyLab.boostCreep(creep) === OK) boostedThisTick++;
    } else {
      neededLabs.push(readyLab);
    }
  }

  if (neededLabs.length === 0) {
    return { done: true, boostedThisTick };
  }

  if (creep.fatigue > 0) return { done: false, boostedThisTick };
  const room = creep.room;
  const terrain = room.getTerrain();
  const structureBlocked = new Set<number>();
  for (const s of room.find(FIND_STRUCTURES)) {
    const st = s.structureType as string;
    if (st !== "road" && st !== "container" && (st !== "rampart" || !(s as StructureRampart).my)) {
      structureBlocked.add(s.pos.y * 50 + s.pos.x);
    }
  }

  let bestSpot: Pos2D | null = null;
  let bestHits = -1;
  let bestWalk = Infinity;

  for (let y = 1; y < 49; y++) {
    for (let x = 1; x < 49; x++) {
      const idx = y * 50 + x;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL || structureBlocked.has(idx)) continue;
      if (reservedTiles?.has(idx) && !(creep.pos.x === x && creep.pos.y === y)) continue;
      let hits = 0;
      for (const l of neededLabs) {
        if (Math.max(Math.abs(l.pos.x - x), Math.abs(l.pos.y - y)) <= 1) hits++;
      }
      if (hits <= 0) continue;
      const walk = Math.max(Math.abs(creep.pos.x - x), Math.abs(creep.pos.y - y));
      if (hits > bestHits || (hits === bestHits && walk < bestWalk)) {
        bestHits = hits;
        bestWalk = walk;
        bestSpot = { x, y };
      }
    }
  }

  if (bestSpot) {
    reservedTiles?.add(bestSpot.y * 50 + bestSpot.x);
    if (creep.pos.x !== bestSpot.x || creep.pos.y !== bestSpot.y) {
      creep.moveTo(new RoomPosition(bestSpot.x, bestSpot.y, room.name), { maxRooms: 1, reusePath: 0 });
    }
  }

  return { done: false, boostedThisTick };
}

function healerPower(creep: Creep, dist: number): number {
  if (dist > 3) return 0;
  const base = dist <= 1 ? 12 : 4;
  let total = 0;
  for (const p of creep.body) {
    if (p.type !== HEAL || p.hits <= 0) continue;
    let mult = 1;
    if (p.boost === "XLHO2") mult = 4;
    else if (p.boost === "LHO2") mult = 3;
    else if (p.boost === "LO") mult = 2;
    total += base * mult;
  }
  return total;
}

export interface RoomCombatIndex {
  hostiles: Creep[];
  hostileStructs: AnyOwnedStructure[];
  destructibleAt: Map<number, Structure[]>;
  hasThreat: boolean;
  structureCount: number;
}

export function buildRoomCombatIndex(room: Room): RoomCombatIndex {
  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  const hostileStructs = room.find(FIND_HOSTILE_STRUCTURES).filter(s => s.structureType !== STRUCTURE_CONTROLLER);
  const allStructures = room.find(FIND_STRUCTURES);
  const destructibleAt = new Map<number, Structure[]>();
  let hasTower = false;

  for (const s of allStructures) {
    const st = s.structureType;
    if (st === STRUCTURE_TOWER && !(s as StructureTower).my) {
      const e = (s as StructureTower).store ? (s as StructureTower).store[RESOURCE_ENERGY] ?? 0 : 0;
      if (e >= 10) hasTower = true;
    }
    const isDestructible =
      st === STRUCTURE_WALL ||
      (st === STRUCTURE_RAMPART && !(s as StructureRampart).my && !(s as StructureRampart).isPublic) ||
      ((s as OwnedStructure).owner !== undefined && !(s as OwnedStructure).my && st !== STRUCTURE_CONTROLLER);
    if (!isDestructible) continue;
    const key = s.pos.y * 50 + s.pos.x;
    let bucket = destructibleAt.get(key);
    if (!bucket) {
      bucket = [];
      destructibleAt.set(key, bucket);
    }
    bucket.push(s);
  }

  for (const bucket of destructibleAt.values()) {
    if (bucket.length > 1) bucket.sort((a, b) => a.hits - b.hits);
  }

  return {
    hostiles,
    hostileStructs,
    destructibleAt,
    hasThreat: hostiles.length > 0 || hasTower,
    structureCount: allStructures.length
  };
}

export function runPhalanxHealing(
  creeps: readonly Creep[],
  inCombatZone: boolean,
  actingAttackers?: ReadonlySet<string>
): number {
  let totalHealed = 0;
  const missing = new Map<string, number>();
  const byRoomTile = new Map<string, Map<number, Creep>>();
  const healers: Creep[] = [];

  for (const c of creeps) {
    if (c.spawning) continue;
    missing.set(c.id, Math.max(0, c.hitsMax - c.hits));
    let tileMap = byRoomTile.get(c.pos.roomName);
    if (!tileMap) {
      tileMap = new Map<number, Creep>();
      byRoomTile.set(c.pos.roomName, tileMap);
    }
    tileMap.set(c.pos.y * 50 + c.pos.x, c);
    if (c.getActiveBodyparts(HEAL) > 0 && !actingAttackers?.has(c.name)) {
      healers.push(c);
    }
  }

  for (let hi = 0; hi < healers.length; hi++) {
    const h = healers[hi];
    const tileMap = byRoomTile.get(h.pos.roomName);
    if (!tileMap) continue;
    let bestTarget: Creep | null = null;
    let bestScore = -1;
    let bestDist = 99;
    const hx = h.pos.x;
    const hy = h.pos.y;

    for (let dy = -3; dy <= 3; dy++) {
      const ty = hy + dy;
      if (ty < 0 || ty > 49) continue;
      for (let dx = -3; dx <= 3; dx++) {
        const tx = hx + dx;
        if (tx < 0 || tx > 49) continue;
        const cand = tileMap.get(ty * 50 + tx);
        if (!cand) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        const miss = missing.get(cand.id) ?? 0;
        if (miss <= 0) continue;
        if (d > 1 && inCombatZone && miss < 1400) continue;
        const score = d <= 1 ? 100000 + miss : miss;
        if (score > bestScore) {
          bestScore = score;
          bestTarget = cand;
          bestDist = d;
        }
      }
    }

    if (bestTarget) {
      const pwr = healerPower(h, bestDist);
      const rc = bestDist <= 1 ? h.heal(bestTarget) : h.rangedHeal(bestTarget);
      if (rc === OK) {
        totalHealed += pwr;
        missing.set(bestTarget.id, Math.max(0, (missing.get(bestTarget.id) ?? 0) - pwr));
      }
      continue;
    }

    if (inCombatZone) {
      const adj: Creep[] = [];
      const fronts: Creep[] = [];
      for (let dy = -1; dy <= 1; dy++) {
        const ty = hy + dy;
        if (ty < 0 || ty > 49) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const tx = hx + dx;
          if (tx < 0 || tx > 49) continue;
          const cand = tileMap.get(ty * 50 + tx);
          if (!cand) continue;
          adj.push(cand);
          if (cand.getActiveBodyparts(WORK) > 0 || cand.getActiveBodyparts(ATTACK) > 0) {
            fronts.push(cand);
          }
        }
      }
      if (adj.length > 0) {
        const pool = fronts.length > 0 ? fronts : adj;
        const pick = pool[hi % pool.length];
        if (h.heal(pick) === OK) totalHealed += healerPower(h, chebDist(h.pos, pick.pos));
      }
    }
  }

  return totalHealed;
}

export function runPhalanxAttacks(
  members: readonly Creep[],
  roles: readonly PhalanxRole[],
  preferredWalls: readonly Pos2D[] = [],
  combatByRoom?: Map<string, RoomCombatIndex>
): { hitsDealt: number; actedMeleeOrWork: Set<string> } {
  let hitsDealt = 0;
  const actedMeleeOrWork = new Set<string>();

  for (let i = 0; i < members.length; i++) {
    const c = members[i];
    if (!c || c.spawning) continue;
    const role = roles[i];
    const room = c.room;
    let combat = combatByRoom?.get(room.name);
    if (!combat) {
      combat = buildRoomCombatIndex(room);
      combatByRoom?.set(room.name, combat);
    }

    if (role === "breach" && c.getActiveBodyparts(WORK) > 0) {
      let targetStruct: Structure | undefined;
      for (const pw of preferredWalls) {
        if (chebDist(c.pos, pw) > 1) continue;
        const bucket = combat.destructibleAt.get(pw.y * 50 + pw.x);
        if (bucket && bucket.length > 0) {
          targetStruct = bucket[0];
          break;
        }
      }
      if (!targetStruct) {
        let bestHits = Infinity;
        for (let dy = -1; dy <= 1; dy++) {
          const ty = c.pos.y + dy;
          if (ty < 0 || ty > 49) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const tx = c.pos.x + dx;
            if (tx < 0 || tx > 49) continue;
            const bucket = combat.destructibleAt.get(ty * 50 + tx);
            if (bucket && bucket.length > 0 && bucket[0].hits < bestHits) {
              bestHits = bucket[0].hits;
              targetStruct = bucket[0];
            }
          }
        }
      }
      if (targetStruct && c.dismantle(targetStruct) === OK) {
        actedMeleeOrWork.add(c.name);
        hitsDealt += c.getActiveBodyparts(WORK) * 50;
      }
    } else if (role === "assault" && c.getActiveBodyparts(ATTACK) > 0) {
      let bestFoe: Creep | undefined;
      let bestFoeHits = Infinity;
      for (const h of combat.hostiles) {
        if (chebDist(c.pos, h.pos) <= 1 && h.hits < bestFoeHits) {
          bestFoeHits = h.hits;
          bestFoe = h;
        }
      }
      if (bestFoe) {
        if (c.attack(bestFoe) === OK) {
          actedMeleeOrWork.add(c.name);
          hitsDealt += c.getActiveBodyparts(ATTACK) * 30;
        }
      } else {
        let bestStruct: Structure | undefined;
        let bestStructHits = Infinity;
        for (let dy = -1; dy <= 1; dy++) {
          const ty = c.pos.y + dy;
          if (ty < 0 || ty > 49) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const tx = c.pos.x + dx;
            if (tx < 0 || tx > 49) continue;
            const bucket = combat.destructibleAt.get(ty * 50 + tx);
            if (!bucket) continue;
            for (const s of bucket) {
              if (s.structureType !== STRUCTURE_WALL && s.hits < bestStructHits) {
                bestStructHits = s.hits;
                bestStruct = s;
              }
            }
          }
        }
        if (bestStruct && c.attack(bestStruct) === OK) {
          actedMeleeOrWork.add(c.name);
          hitsDealt += c.getActiveBodyparts(ATTACK) * 30;
        }
      }
    } else if (role === "ranged" && c.getActiveBodyparts(RANGED_ATTACK) > 0) {
      let bestFoe: Creep | undefined;
      let bestFoeHits = Infinity;
      let closeCount = 0;
      for (const h of combat.hostiles) {
        const d = chebDist(c.pos, h.pos);
        if (d <= 3) {
          if (d <= 1) closeCount++;
          if (h.hits < bestFoeHits) {
            bestFoeHits = h.hits;
            bestFoe = h;
          }
        }
      }
      if (closeCount >= 2) {
        if (c.rangedMassAttack() === OK) hitsDealt += c.getActiveBodyparts(RANGED_ATTACK) * 10 * closeCount;
      } else if (bestFoe) {
        if (c.rangedAttack(bestFoe) === OK) hitsDealt += c.getActiveBodyparts(RANGED_ATTACK) * 10;
      } else {
        let bestStruct: Structure | undefined;
        let bestStructHits = Infinity;
        for (let dy = -3; dy <= 3; dy++) {
          const ty = c.pos.y + dy;
          if (ty < 0 || ty > 49) continue;
          for (let dx = -3; dx <= 3; dx++) {
            const tx = c.pos.x + dx;
            if (tx < 0 || tx > 49) continue;
            const bucket = combat.destructibleAt.get(ty * 50 + tx);
            if (!bucket) continue;
            for (const s of bucket) {
              if (s.structureType !== STRUCTURE_WALL && s.hits < bestStructHits) {
                bestStructHits = s.hits;
                bestStruct = s;
              }
            }
          }
        }
        if (bestStruct && c.rangedAttack(bestStruct) === OK) {
          hitsDealt += c.getActiveBodyparts(RANGED_ATTACK) * 10;
        }
      }
    }
  }

  return { hitsDealt, actedMeleeOrWork };
}

export interface ManagedQuad {
  id: string;
  memberNames: [string, string, string, string];
  roles: [PhalanxRole, PhalanxRole, PhalanxRole, PhalanxRole];
  wantedBoosts: [ResourceConstant[], ResourceConstant[], ResourceConstant[], ResourceConstant[]];
  boosted: [boolean, boolean, boolean, boolean];
  rallyRoom: string;
  rallyAnchor: Pos2D;
  state: PhalanxQuadState;
  customGoalSeeds?: FlowSeed[];
  towerWeight?: number;
  wallsImpassable?: boolean;
}

function exitDirBetweenRooms(fromRoom: string, toRoom: string): FacingDir | null {
  const a = roomXY(fromRoom);
  const b = roomXY(toRoom);
  const dx = b.rx - a.rx;
  const dy = b.ry - a.ry;
  if (Math.abs(dx) + Math.abs(dy) !== 1) return null;
  if (dy === -1) return 1;
  if (dx === 1) return 3;
  if (dy === 1) return 5;
  return 7;
}

function nextRoomHop(fromRoom: string, goalRoom: string): { nextRoom: string; exitDir: FacingDir } | null {
  if (fromRoom === goalRoom) return null;
  if (typeof Game !== "undefined" && typeof Game.map?.findRoute === "function") {
    const route = Game.map.findRoute(fromRoom, goalRoom);
    if (Array.isArray(route) && route.length > 0) {
      const step = route[0];
      const dir = step.exit as FacingDir;
      return { nextRoom: step.room, exitDir: dir };
    }
  }
  const a = roomXY(fromRoom);
  const b = roomXY(goalRoom);
  const dx = b.rx === a.rx ? 0 : b.rx > a.rx ? 1 : -1;
  const dy = dx !== 0 ? 0 : b.ry > a.ry ? 1 : -1;
  const nextRoom = roomAt(a.rx + dx, a.ry + dy);
  const exitDir = exitDirBetweenRooms(fromRoom, nextRoom);
  return exitDir ? { nextRoom, exitDir } : null;
}

function borderSpanSeeds(room: string, exitDir: FacingDir, nextRoom?: string): FlowSeed[] {
  if (typeof Game === "undefined" || typeof Game.map?.getRoomTerrain !== "function") return [];
  const tHere = Game.map.getRoomTerrain(room);
  const tNext = nextRoom ? Game.map.getRoomTerrain(nextRoom) : undefined;
  const seeds: FlowSeed[] = [];

  for (let i = 1; i < 48; i++) {
    let openPair = false;
    let openSingle = false;
    if (exitDir === 3) {
      const h0 = tHere.get(49, i) !== TERRAIN_MASK_WALL && (!tNext || tNext.get(0, i) !== TERRAIN_MASK_WALL);
      const h1 = tHere.get(49, i + 1) !== TERRAIN_MASK_WALL && (!tNext || tNext.get(0, i + 1) !== TERRAIN_MASK_WALL);
      openSingle = h0;
      openPair = h0 && h1 && tHere.get(48, i) !== TERRAIN_MASK_WALL && tHere.get(48, i + 1) !== TERRAIN_MASK_WALL;
      if (openPair) seeds.push({ x: 49, y: i, range: 0, initialCost: 0 });
      else if (openSingle) seeds.push({ x: 49, y: i, range: 0, initialCost: 18 });
    } else if (exitDir === 7) {
      const h0 = tHere.get(0, i) !== TERRAIN_MASK_WALL && (!tNext || tNext.get(49, i) !== TERRAIN_MASK_WALL);
      const h1 = tHere.get(0, i + 1) !== TERRAIN_MASK_WALL && (!tNext || tNext.get(49, i + 1) !== TERRAIN_MASK_WALL);
      openSingle = h0;
      openPair = h0 && h1 && tHere.get(1, i) !== TERRAIN_MASK_WALL && tHere.get(1, i + 1) !== TERRAIN_MASK_WALL;
      if (openPair) seeds.push({ x: 0, y: i, range: 0, initialCost: 0 });
      else if (openSingle) seeds.push({ x: 0, y: i, range: 0, initialCost: 18 });
    } else if (exitDir === 5) {
      const h0 = tHere.get(i, 49) !== TERRAIN_MASK_WALL && (!tNext || tNext.get(i, 0) !== TERRAIN_MASK_WALL);
      const h1 = tHere.get(i + 1, 49) !== TERRAIN_MASK_WALL && (!tNext || tNext.get(i + 1, 0) !== TERRAIN_MASK_WALL);
      openSingle = h0;
      openPair = h0 && h1 && tHere.get(i, 48) !== TERRAIN_MASK_WALL && tHere.get(i + 1, 48) !== TERRAIN_MASK_WALL;
      if (openPair) seeds.push({ x: i, y: 49, range: 0, initialCost: 0 });
      else if (openSingle) seeds.push({ x: i, y: 49, range: 0, initialCost: 18 });
    } else {
      const h0 = tHere.get(i, 0) !== TERRAIN_MASK_WALL && (!tNext || tNext.get(i, 49) !== TERRAIN_MASK_WALL);
      const h1 = tHere.get(i + 1, 0) !== TERRAIN_MASK_WALL && (!tNext || tNext.get(i + 1, 49) !== TERRAIN_MASK_WALL);
      openSingle = h0;
      openPair = h0 && h1 && tHere.get(i, 1) !== TERRAIN_MASK_WALL && tHere.get(i + 1, 1) !== TERRAIN_MASK_WALL;
      if (openPair) seeds.push({ x: i, y: 0, range: 0, initialCost: 0 });
      else if (openSingle) seeds.push({ x: i, y: 0, range: 0, initialCost: 18 });
    }
  }
  return seeds;
}

export class PhalanxCommander {
  public readonly quads = new Map<string, ManagedQuad>();
  public readonly flowCache = new RoomFlowCache(15);
  private readonly transitCache = new Map<string, { tick: number; structCount: number; field: PhalanxFlowField }>();
  private readonly customFieldCache = new Map<string, { tick: number; structCount: number; field: PhalanxFlowField }>();
  public readonly reliefTtlThreshold: number;

  public constructor(opts: { reliefTtlThreshold?: number } = {}) {
    this.reliefTtlThreshold = opts.reliefTtlThreshold ?? 140;
  }

  public registerQuad(spec: {
    id: string;
    memberNames: [string, string, string, string];
    roles?: [PhalanxRole, PhalanxRole, PhalanxRole, PhalanxRole];
    wantedBoosts?: [ResourceConstant[], ResourceConstant[], ResourceConstant[], ResourceConstant[]];
    rallyRoom: string;
    rallyAnchor: Pos2D;
    facing?: FacingDir;
    goalRoom?: string;
    goalSpot?: Pos2D;
    mode?: "muster" | "quad";
    customGoalSeeds?: FlowSeed[];
    towerWeight?: number;
    wallsImpassable?: boolean;
  }): ManagedQuad {
    const roles = spec.roles ?? ["breach", "breach", "healer", "healer"];
    const wantedBoosts = spec.wantedBoosts ?? [[], [], [], []];
    const facing = spec.facing ?? 3;
    const state = createQuadState(
      spec.id,
      spec.rallyRoom,
      spec.rallyAnchor.x,
      spec.rallyAnchor.y,
      facing,
      spec.goalRoom ?? spec.rallyRoom,
      spec.goalSpot ?? { x: 25, y: 25 }
    );
    state.mode = spec.mode ?? "muster";
    const quad: ManagedQuad = {
      id: spec.id,
      memberNames: spec.memberNames,
      roles,
      wantedBoosts,
      boosted: [
        wantedBoosts[0].length === 0,
        wantedBoosts[1].length === 0,
        wantedBoosts[2].length === 0,
        wantedBoosts[3].length === 0
      ],
      rallyRoom: spec.rallyRoom,
      rallyAnchor: spec.rallyAnchor,
      state,
      customGoalSeeds: spec.customGoalSeeds,
      towerWeight: spec.towerWeight,
      wallsImpassable: spec.wallsImpassable
    };
    this.quads.set(spec.id, quad);
    return quad;
  }

  private getTransitField(
    roomName: string,
    exitDir: FacingDir,
    nextRoom: string,
    now: number,
    towerWeight = 0.02,
    wallsImpassable = false,
    structCountHint?: number
  ): PhalanxFlowField {
    const key = `${roomName}>${nextRoom}:${exitDir}:${towerWeight}:${wallsImpassable ? 1 : 0}`;
    const room = Game.rooms[roomName];
    const curStructCount = structCountHint ?? (room ? room.find(FIND_STRUCTURES).length : 0);
    const hit = this.transitCache.get(key);
    if (hit && now - hit.tick < 20 && hit.structCount === curStructCount) return hit.field;

    const seeds = borderSpanSeeds(roomName, exitDir, nextRoom);
    let field: PhalanxFlowField;
    if (room) {
      const snap = extractRoomFlowInput(room);
      field = buildBreachField(
        {
          ...snap.options,
          towerWeight,
          wallsImpassable,
          exitPushDepth: 0
        },
        seeds
      );
    } else {
      const terrainObj = Game.map.getRoomTerrain(roomName);
      const raw = typeof terrainObj.getRawBuffer === "function" ? terrainObj.getRawBuffer() : undefined;
      const terrain = raw ?? ((x: number, y: number) => terrainObj.get(x, y));
      field = buildBreachField(
        {
          terrain,
          exitPushDepth: 0
        },
        seeds
      );
    }
    this.transitCache.set(key, { tick: now, structCount: curStructCount, field });
    return field;
  }

  public tick(): { activeQuads: number; hitsDealt: number; healed: number } {
    const now = Game.time;
    const allPhalanxCreeps: Creep[] = [];
    const liveQuads: { quad: ManagedQuad; creeps: [Creep, Creep, Creep, Creep] }[] = [];
    const degradedQuads: { quad: ManagedQuad; members: (Creep | undefined)[] }[] = [];
    const reservedByRoom = new Map<string, Set<number>>();
    const combatByRoom = new Map<string, RoomCombatIndex>();
    const occByRoom = new Map<string, Map<number, Creep>>();

    for (const room of Object.values(Game.rooms)) {
      const combat = buildRoomCombatIndex(room);
      combatByRoom.set(room.name, combat);
      const occ = new Map<number, Creep>();
      for (const h of combat.hostiles) occ.set(h.pos.y * 50 + h.pos.x, h);
      occByRoom.set(room.name, occ);
    }
    for (const c of Object.values(Game.creeps)) {
      if (c.spawning) continue;
      let occ = occByRoom.get(c.pos.roomName);
      if (!occ) {
        occ = new Map<number, Creep>();
        occByRoom.set(c.pos.roomName, occ);
      }
      occ.set(c.pos.y * 50 + c.pos.x, c);
    }

    const reserve = (roomName: string, x: number, y: number): void => {
      if (x < 0 || x > 49 || y < 0 || y > 49) return;
      let set = reservedByRoom.get(roomName);
      if (!set) {
        set = new Set<number>();
        reservedByRoom.set(roomName, set);
      }
      set.add(y * 50 + x);
    };

    const isReserved = (roomName: string, x: number, y: number): boolean =>
      reservedByRoom.get(roomName)?.has(y * 50 + x) ?? false;

    for (const quad of this.quads.values()) {
      const members: (Creep | undefined)[] = quad.memberNames.map(n => Game.creeps[n]);
      for (const c of members) {
        if (c) {
          markPhalanxCreep(c.name);
          allPhalanxCreeps.push(c);
        }
      }
      if (quad.state.mode === "muster") {
        this.stepMuster(quad, members, reserve, isReserved);
        continue;
      }
      if (members.some(c => !c)) {
        const alive = members.filter((c): c is Creep => Boolean(c));
        if (alive.length === 0) {
          this.quads.delete(quad.id);
        } else {
          degradedQuads.push({ quad, members });
        }
        continue;
      }
      liveQuads.push({ quad, creeps: members as [Creep, Creep, Creep, Creep] });
    }

    const midCrossing: { quad: ManagedQuad; creeps: [Creep, Creep, Creep, Creep] }[] = [];
    const reliefPairs: {
      retiring: ManagedQuad;
      retCreeps: [Creep, Creep, Creep, Creep];
      relief: ManagedQuad;
      relCreeps: [Creep, Creep, Creep, Creep];
    }[] = [];
    const seenRelief = new Set<string>();
    const normalQuads: { quad: ManagedQuad; creeps: [Creep, Creep, Creep, Creep] }[] = [];

    for (const item of liveQuads) {
      const rooms = new Set(item.creeps.map(c => c.pos.roomName));
      if (rooms.size > 1) {
        midCrossing.push(item);
        continue;
      }
      item.quad.state.room = item.creeps[0].pos.roomName;
      if (item.quad.state.mode === "relief" && item.quad.state.reliefPartnerId) {
        if (seenRelief.has(item.quad.id)) continue;
        const partner = liveQuads.find(q => q.quad.id === item.quad.state.reliefPartnerId);
        if (partner && partner.creeps[0].pos.roomName === item.creeps[0].pos.roomName) {
          seenRelief.add(item.quad.id);
          seenRelief.add(partner.quad.id);
          const isRet = item.quad.state.reliefRole === "retiring";
          reliefPairs.push({
            retiring: isRet ? item.quad : partner.quad,
            retCreeps: isRet ? item.creeps : partner.creeps,
            relief: isRet ? partner.quad : item.quad,
            relCreeps: isRet ? partner.creeps : item.creeps
          });
          continue;
        }
        item.quad.state.mode = "quad";
        item.quad.state.reliefPartnerId = null;
      }
      normalQuads.push(item);
    }

    for (const item of midCrossing) {
      this.stepMidCrossing(item.quad, item.creeps, reserve, occByRoom);
    }

    for (const pair of reliefPairs) {
      this.stepReliefPair(pair.retiring, pair.retCreeps, pair.relief, pair.relCreeps, reserve);
    }

    this.pairNewReliefSwaps(normalQuads);

    const remainingNormal = normalQuads.filter(q => q.quad.state.mode !== "relief");
    remainingNormal.sort((a, b) => {
      const aHops = this.hopsToGoal(a.quad.state.room, a.quad.state.goalRoom);
      const bHops = this.hopsToGoal(b.quad.state.room, b.quad.state.goalRoom);
      if (aHops !== bHops) return aHops - bHops;
      const aEdge = this.minEdgeDist(a.creeps);
      const bEdge = this.minEdgeDist(b.creeps);
      const aApron = aEdge <= 1 ? 0 : 1;
      const bApron = bEdge <= 1 ? 0 : 1;
      if (aApron !== bApron) return aApron - bApron;
      if (aApron === 0) return bEdge - aEdge;
      return this.distToGoalSpot(a.quad, a.creeps) - this.distToGoalSpot(b.quad, b.creeps);
    });

    let hitsDealt = 0;
    const actedAttackers = new Set<string>();

    for (const item of remainingNormal) {
      const preferredWalls = this.stepNormalQuad(
        item.quad,
        item.creeps,
        now,
        reserve,
        isReserved,
        combatByRoom,
        occByRoom
      );
      const atk = runPhalanxAttacks(item.creeps, item.quad.roles, preferredWalls, combatByRoom);
      hitsDealt += atk.hitsDealt;
      for (const n of atk.actedMeleeOrWork) actedAttackers.add(n);
    }

    for (const deg of degradedQuads) {
      const atk = this.stepDegradedQuad(deg.quad, deg.members, now, reserve, isReserved, combatByRoom, occByRoom);
      hitsDealt += atk.hitsDealt;
      for (const n of atk.actedMeleeOrWork) actedAttackers.add(n);
    }

    for (const pair of reliefPairs) {
      for (const [q, cs] of [
        [pair.retiring, pair.retCreeps],
        [pair.relief, pair.relCreeps]
      ] as const) {
        const atk = runPhalanxAttacks(cs, q.roles, [], combatByRoom);
        hitsDealt += atk.hitsDealt;
        for (const n of atk.actedMeleeOrWork) actedAttackers.add(n);
      }
    }

    let inCombat = false;
    for (const c of allPhalanxCreeps) {
      if (!c.spawning && combatByRoom.get(c.pos.roomName)?.hasThreat) {
        inCombat = true;
        break;
      }
    }
    const healed = runPhalanxHealing(allPhalanxCreeps, inCombat, actedAttackers);

    return { activeQuads: liveQuads.length + degradedQuads.length, hitsDealt, healed };
  }

  private stepDegradedQuad(
    quad: ManagedQuad,
    members: (Creep | undefined)[],
    now: number,
    reserve: (room: string, x: number, y: number) => void,
    isReserved: (room: string, x: number, y: number) => boolean,
    combatByRoom: Map<string, RoomCombatIndex>,
    occByRoom: Map<string, Map<number, Creep>>
  ): { hitsDealt: number; actedMeleeOrWork: Set<string> } {
    const liveList: Creep[] = [];
    const liveRoles: PhalanxRole[] = [];
    for (let i = 0; i < 4; i++) {
      const c = members[i];
      if (!c || c.spawning) continue;
      liveList.push(c);
      liveRoles.push(quad.roles[i]);
    }
    const atk = runPhalanxAttacks(liveList, liveRoles, [], combatByRoom);

    for (const c of liveList) {
      const room = c.room;
      const roomName = room.name;
      if (c.fatigue > 0) {
        reserve(roomName, c.pos.x, c.pos.y);
        continue;
      }
      if (c.pos.x === 0 || c.pos.x === 49 || c.pos.y === 0 || c.pos.y === 49) {
        const inDir: MoveDir = c.pos.x === 0 ? 3 : c.pos.x === 49 ? 7 : c.pos.y === 0 ? 5 : 1;
        const np = applyDir2D(c.pos, inDir);
        if (room.getTerrain().get(np.x, np.y) !== TERRAIN_MASK_WALL && !isReserved(roomName, np.x, np.y)) {
          c.move(inDir as DirectionConstant);
          reserve(roomName, np.x, np.y);
          continue;
        }
      }
      if (roomName !== quad.state.goalRoom) {
        const hop = nextRoomHop(roomName, quad.state.goalRoom);
        if (hop) {
          const atBorder =
            (hop.exitDir === 3 && c.pos.x === 48) ||
            (hop.exitDir === 7 && c.pos.x === 1) ||
            (hop.exitDir === 5 && c.pos.y === 48) ||
            (hop.exitDir === 1 && c.pos.y === 1);
          const bp = applyDir2D(c.pos, hop.exitDir);
          if (atBorder && room.getTerrain().get(bp.x, bp.y) !== TERRAIN_MASK_WALL) {
            c.move(hop.exitDir as DirectionConstant);
            const lx = hop.exitDir === 3 ? 0 : hop.exitDir === 7 ? 49 : c.pos.x;
            const ly = hop.exitDir === 5 ? 0 : hop.exitDir === 1 ? 49 : c.pos.y;
            reserve(hop.nextRoom, lx, ly);
            continue;
          }
          const structCnt = combatByRoom.get(roomName)?.structureCount;
          const tField = this.getTransitField(
            roomName,
            hop.exitDir,
            hop.nextRoom,
            now,
            quad.towerWeight ?? 0.02,
            Boolean(quad.wallsImpassable),
            structCnt
          );
          const tOcc = occByRoom.get(roomName);
          const tStep = bestSingleStep(tField, c.pos.x, c.pos.y, (nx, ny) => {
            if (nx === 0 || nx === 49 || ny === 0 || ny === 49) return true;
            if (isReserved(roomName, nx, ny)) return true;
            const other = tOcc?.get(ny * 50 + nx);
            return Boolean(other && other.id !== c.id);
          });
          if (tStep && (tStep.dx !== 0 || tStep.dy !== 0)) {
            const d = dirFromDelta(tStep.dx, tStep.dy);
            c.move(d as DirectionConstant);
            reserve(roomName, c.pos.x + tStep.dx, c.pos.y + tStep.dy);
            continue;
          }
        }
      }
      const field = this.resolveGoalField(quad, room, now, combatByRoom.get(roomName)?.structureCount);
      const gOcc = occByRoom.get(roomName);
      const gStep = bestSingleStep(field, c.pos.x, c.pos.y, (nx, ny) => {
        if (nx === 0 || nx === 49 || ny === 0 || ny === 49) return true;
        if (isReserved(roomName, nx, ny)) return true;
        const other = gOcc?.get(ny * 50 + nx);
        return Boolean(other && other.id !== c.id);
      });
      if (gStep && (gStep.dx !== 0 || gStep.dy !== 0)) {
        const d = dirFromDelta(gStep.dx, gStep.dy);
        c.move(d as DirectionConstant);
        reserve(roomName, c.pos.x + gStep.dx, c.pos.y + gStep.dy);
      } else {
        reserve(roomName, c.pos.x, c.pos.y);
      }
    }
    return atk;
  }

  private resolveGoalField(quad: ManagedQuad, room: Room, now: number, structCountHint?: number): PhalanxFlowField {
    const roomName = room.name;
    if (quad.customGoalSeeds && roomName === quad.state.goalRoom && !quad.state.retreating) {
      const seed0 = quad.customGoalSeeds[0];
      const tw = quad.towerWeight ?? 0.005;
      const wi = quad.wallsImpassable ? 1 : 0;
      const key = `${roomName}:${quad.customGoalSeeds.length}:${seed0 ? `${seed0.x},${seed0.y}` : ""}:${tw}:${wi}`;
      const structCount = structCountHint ?? room.find(FIND_STRUCTURES).length;
      const hit = this.customFieldCache.get(key);
      if (hit && now - hit.tick < 15 && hit.structCount === structCount) {
        return hit.field;
      }
      const snap = extractRoomFlowInput(room);
      const field = buildBreachField(
        {
          ...snap.options,
          towerWeight: tw,
          wallsImpassable: Boolean(quad.wallsImpassable)
        },
        quad.customGoalSeeds
      );
      this.customFieldCache.set(key, { tick: now, structCount, field });
      return field;
    }
    const cached = this.flowCache.get(room, now);
    if (quad.state.retreating) return cached.retreatField;
    if (quad.roles[0] === "ranged") return cached.rangedField;
    return cached.breachField;
  }

  private hopsToGoal(room: string, goalRoom: string): number {
    if (room === goalRoom) return 0;
    const a = roomXY(room);
    const b = roomXY(goalRoom);
    return Math.abs(a.rx - b.rx) + Math.abs(a.ry - b.ry);
  }

  private minEdgeDist(creeps: readonly Creep[]): number {
    let m = 50;
    for (const c of creeps) {
      const d = Math.min(c.pos.x, c.pos.y, 49 - c.pos.x, 49 - c.pos.y);
      if (d < m) m = d;
    }
    return m;
  }

  private distToGoalSpot(quad: ManagedQuad, creeps: readonly Creep[]): number {
    return chebDist(creeps[0].pos, quad.state.goalSpot);
  }

  private stepMuster(
    quad: ManagedQuad,
    members: readonly (Creep | undefined)[],
    reserve: (room: string, x: number, y: number) => void,
    isReserved: (room: string, x: number, y: number) => boolean
  ): void {
    const room = Game.rooms[quad.rallyRoom];
    if (!room) return;
    const labs = room.find(FIND_MY_STRUCTURES).filter(s => s.structureType === STRUCTURE_LAB) as StructureLab[];
    const corners = quadCornerPositions(quad.rallyAnchor.x, quad.rallyAnchor.y, quad.state.facing);
    let roomSet = new Set<number>();
    const setFor = (): Set<number> => {
      roomSet = new Set<number>();
      for (let y = 0; y < 50; y++) {
        for (let x = 0; x < 50; x++) {
          if (isReserved(quad.rallyRoom, x, y)) roomSet.add(y * 50 + x);
        }
      }
      return roomSet;
    };

    let allReady = true;
    for (let i = 0; i < 4; i++) {
      const c = members[i];
      const slot = corners[i];
      reserve(quad.rallyRoom, slot.x, slot.y);
      if (!c || c.spawning) {
        allReady = false;
        continue;
      }
      if (!quad.boosted[i]) {
        const res = stepBoostBarCreep(c, labs, quad.wantedBoosts[i], setFor());
        if (!res.done) {
          reserve(c.pos.roomName, c.pos.x, c.pos.y);
          allReady = false;
          continue;
        }
        quad.boosted[i] = true;
      }
      if (c.pos.roomName !== quad.rallyRoom || c.pos.x !== slot.x || c.pos.y !== slot.y) {
        allReady = false;
        if (c.fatigue === 0) {
          if (chebDist(c.pos, slot) === 1 && c.pos.roomName === quad.rallyRoom) {
            c.move(dirFromDelta(slot.x - c.pos.x, slot.y - c.pos.y) as DirectionConstant);
          } else {
            c.moveTo(new RoomPosition(slot.x, slot.y, quad.rallyRoom), { maxRooms: 1, reusePath: 2 });
          }
        }
      }
      reserve(c.pos.roomName, c.pos.x, c.pos.y);
    }

    if (allReady) {
      quad.state.mode = "quad";
      quad.state.room = quad.rallyRoom;
      quad.state.ax = quad.rallyAnchor.x;
      quad.state.ay = quad.rallyAnchor.y;
    }
  }

  private stepMidCrossing(
    quad: ManagedQuad,
    creeps: [Creep, Creep, Creep, Creep],
    reserve: (room: string, x: number, y: number) => void,
    occByRoom: Map<string, Map<number, Creep>>
  ): void {
    const hop = nextRoomHop(quad.state.room, quad.state.goalRoom);
    let toRoom = hop?.nextRoom;
    let exitDir = hop?.exitDir;
    if (!toRoom || !exitDir) {
      const rooms = [...new Set(creeps.map(c => c.pos.roomName))];
      const r0 = rooms[0];
      const r1 = rooms[1] ?? r0;
      const d01 = exitDirBetweenRooms(r0, r1);
      if (d01) {
        toRoom = r1;
        exitDir = d01;
      }
    }
    if (!toRoom || !exitDir) return;

    for (const c of creeps) {
      const occ = occByRoom.get(c.pos.roomName);
      const cur = occ?.get(c.pos.y * 50 + c.pos.x);
      if (cur && cur.id === c.id) occ?.delete(c.pos.y * 50 + c.pos.x);
    }

    if (quad.state.mode === "accordion") {
      const [edx, edy] = DIR_DELTAS[exitDir];
      const inTo = creeps.filter(c => c.pos.roomName === toRoom);
      const inFrom = creeps.filter(c => c.pos.roomName !== toRoom);
      for (const c of inTo) {
        const nx = c.pos.x + edx;
        const ny = c.pos.y + edy;
        const terrain = Game.map.getRoomTerrain(toRoom);
        if (nx >= 0 && nx <= 49 && ny >= 0 && ny <= 49 && terrain.get(nx, ny) !== TERRAIN_MASK_WALL) {
          c.move(exitDir as DirectionConstant);
          reserve(toRoom, nx, ny);
        } else {
          for (const alt of [1, 2, 3, 4, 5, 6, 7, 8] as MoveDir[]) {
            const [ax, ay] = DIR_DELTAS[alt];
            const tx = c.pos.x + ax;
            const ty = c.pos.y + ay;
            if (tx > 0 && tx < 49 && ty > 0 && ty < 49 && terrain.get(tx, ty) !== TERRAIN_MASK_WALL) {
              c.move(alt as DirectionConstant);
              reserve(toRoom, tx, ty);
              break;
            }
          }
        }
      }
      const orderIndices = SNAKE_ORDER.filter(idx => creeps[idx].pos.roomName !== toRoom);
      if (orderIndices.length > 0) {
        const leadFrom = creeps[orderIndices[0]];
        const borderX = exitDir === 3 ? 49 : exitDir === 7 ? 0 : leadFrom.pos.x;
        const borderY = exitDir === 5 ? 49 : exitDir === 1 ? 0 : leadFrom.pos.y;
        const dLead = dirFromDelta(Math.sign(borderX - leadFrom.pos.x), Math.sign(borderY - leadFrom.pos.y));
        if (dLead !== 0) leadFrom.move(dLead as DirectionConstant);
        for (let k = 1; k < orderIndices.length; k++) {
          const cur = creeps[orderIndices[k]];
          const prev = creeps[orderIndices[k - 1]];
          const dFollow = dirFromDelta(prev.pos.x - cur.pos.x, prev.pos.y - cur.pos.y);
          if (dFollow !== 0) cur.move(dFollow as DirectionConstant);
          reserve(cur.pos.roomName, prev.pos.x, prev.pos.y);
        }
      }
      if (inFrom.length <= 1) quad.state.room = toRoom;
      return;
    }

    const [dx, dy] = DIR_DELTAS[exitDir];
    for (const c of creeps) {
      if (c.pos.roomName === toRoom) {
        const nx = c.pos.x + dx;
        const ny = c.pos.y + dy;
        c.move(exitDir as DirectionConstant);
        reserve(toRoom, nx, ny);
        reserve(toRoom, nx + dx, ny + dy);
      } else {
        c.move(exitDir as DirectionConstant);
        const landX = exitDir === 3 ? 0 : exitDir === 7 ? 49 : c.pos.x;
        const landY = exitDir === 5 ? 0 : exitDir === 1 ? 49 : c.pos.y;
        reserve(toRoom, landX, landY);
        reserve(toRoom, landX + dx, landY + dy);
      }
    }
    quad.state.room = toRoom;
  }

  private stepReliefPair(
    retiring: ManagedQuad,
    retCreeps: [Creep, Creep, Creep, Creep],
    relief: ManagedQuad,
    relCreeps: [Creep, Creep, Creep, Creep],
    reserve: (room: string, x: number, y: number) => void
  ): void {
    const roomName = retCreeps[0].pos.roomName;
    const anyFatigue = retCreeps.some(c => c.fatigue > 0) || relCreeps.some(c => c.fatigue > 0);
    const slot = retiring.state.reliefSlot;
    if (anyFatigue || !slot) {
      for (const c of [...retCreeps, ...relCreeps]) reserve(roomName, c.pos.x, c.pos.y);
      return;
    }

    const retPos = retCreeps.map(c => ({ x: c.pos.x, y: c.pos.y })) as [Pos2D, Pos2D, Pos2D, Pos2D];
    const relPos = relCreeps.map(c => ({ x: c.pos.x, y: c.pos.y })) as [Pos2D, Pos2D, Pos2D, Pos2D];
    const phase = retiring.state.reliefPhase;
    const step = planReliefSwapTick(slot, retPos, relPos, retiring.state.reliefFlank, phase);
    if (!step) {
      retiring.state.mode = "quad";
      relief.state.mode = "quad";
      for (const c of [...retCreeps, ...relCreeps]) reserve(roomName, c.pos.x, c.pos.y);
      return;
    }

    for (let i = 0; i < 4; i++) {
      retCreeps[i].move(step.retiringDirs[i] as DirectionConstant);
      const np = applyDir2D(retPos[i], step.retiringDirs[i]);
      reserve(roomName, np.x, np.y);

      relCreeps[i].move(step.reliefDirs[i] as DirectionConstant);
      const mp = applyDir2D(relPos[i], step.reliefDirs[i]);
      reserve(roomName, mp.x, mp.y);
    }

    retiring.state.ax = step.nextRetiringAnchor.x;
    retiring.state.ay = step.nextRetiringAnchor.y;
    relief.state.ax = step.nextReliefAnchor.x;
    relief.state.ay = step.nextReliefAnchor.y;

    if (phase === 0) {
      retiring.state.reliefPhase = 1;
      relief.state.reliefPhase = 1;
    } else {
      retiring.state.mode = "quad";
      retiring.state.retreating = true;
      retiring.state.reliefPartnerId = null;
      retiring.state.reliefRole = null;
      retiring.state.reliefSlot = null;

      relief.state.mode = "quad";
      relief.state.facing = slot.facing;
      relief.state.reliefPartnerId = null;
      relief.state.reliefRole = null;
      relief.state.reliefSlot = null;
    }
  }

  private pairNewReliefSwaps(items: { quad: ManagedQuad; creeps: [Creep, Creep, Creep, Creep] }[]): void {
    const needsRelief = items.filter(it => {
      if (it.quad.state.mode !== "quad" || it.quad.state.retreating) return false;
      if (it.quad.state.room !== it.quad.state.goalRoom) return false;
      const minTtl = Math.min(...it.creeps.map(c => c.ticksToLive ?? 1500));
      return minTtl <= this.reliefTtlThreshold;
    });

    for (const target of needsRelief) {
      const room = target.creeps[0].room;
      const terrain = room.getTerrain();
      const slot = {
        ax: target.quad.state.ax,
        ay: target.quad.state.ay,
        facing: target.quad.state.facing
      };

      for (const flank of [1, -1] as const) {
        const stage = reliefStagingAnchor(slot, flank);
        if (stage.x < 1 || stage.x > 47 || stage.y < 1 || stage.y > 47) continue;
        const candidate = items.find(
          it =>
            it.quad.id !== target.quad.id &&
            it.quad.state.mode === "quad" &&
            !it.quad.state.retreating &&
            it.quad.state.room === target.quad.state.room &&
            Math.min(...it.creeps.map(c => c.ticksToLive ?? 1500)) > this.reliefTtlThreshold + 100 &&
            it.quad.state.ax === stage.x &&
            it.quad.state.ay === stage.y
        );
        if (!candidate) continue;

        const { fx, fy, rx, ry } = facingBasis(slot.facing);
        const midX = slot.ax - fx + flank * rx;
        const midY = slot.ay - fy + flank * ry;
        if (midX < 1 || midX > 47 || midY < 1 || midY > 47) continue;
        let clear = true;
        for (let cy = midY; cy <= midY + 1; cy++) {
          for (let cx = midX; cx <= midX + 1; cx++) {
            if (terrain.get(cx, cy) === TERRAIN_MASK_WALL) clear = false;
          }
        }
        if (!clear) continue;

        target.quad.state.mode = "relief";
        target.quad.state.reliefPartnerId = candidate.quad.id;
        target.quad.state.reliefPhase = 0;
        target.quad.state.reliefFlank = flank;
        target.quad.state.reliefRole = "retiring";
        target.quad.state.reliefSlot = slot;

        candidate.quad.state.mode = "relief";
        candidate.quad.state.reliefPartnerId = target.quad.id;
        candidate.quad.state.reliefPhase = 0;
        candidate.quad.state.reliefFlank = flank;
        candidate.quad.state.reliefRole = "relieving";
        candidate.quad.state.reliefSlot = slot;
        break;
      }
    }
  }

  private stepNormalQuad(
    quad: ManagedQuad,
    creeps: [Creep, Creep, Creep, Creep],
    now: number,
    reserve: (room: string, x: number, y: number) => void,
    isReserved: (room: string, x: number, y: number) => boolean,
    combatByRoom: Map<string, RoomCombatIndex>,
    occByRoom: Map<string, Map<number, Creep>>
  ): Pos2D[] {
    const room = creeps[0].room;
    const roomName = room.name;
    const positions = creeps.map(c => ({ x: c.pos.x, y: c.pos.y })) as [Pos2D, Pos2D, Pos2D, Pos2D];

    if (creeps.some(c => c.spawning || c.fatigue > 0)) {
      for (const p of positions) reserve(roomName, p.x, p.y);
      return [];
    }

    const occMap = occByRoom.get(roomName);
    const clearOwnOcc = (): void => {
      if (!occMap) return;
      for (let i = 0; i < 4; i++) {
        const cur = occMap.get(positions[i].y * 50 + positions[i].x);
        if (cur && cur.id === creeps[i].id) occMap.delete(positions[i].y * 50 + positions[i].x);
      }
    };

    if (quad.state.mode === "quad" && this.minEdgeDist(creeps) === 0) {
      const clearDir = this.planClearEntryEdge(room, creeps, positions, isReserved, occMap);
      if (clearDir !== 0) {
        clearOwnOcc();
        for (let i = 0; i < 4; i++) {
          creeps[i].move(clearDir as DirectionConstant);
          const np = applyDir2D(positions[i], clearDir);
          reserve(roomName, np.x, np.y);
        }
        quad.state.ax = Math.min(...positions.map(p => applyDir2D(p, clearDir).x));
        quad.state.ay = Math.min(...positions.map(p => applyDir2D(p, clearDir).y));
        return [];
      }
    }

    const structCount = combatByRoom.get(roomName)?.structureCount;

    if (roomName !== quad.state.goalRoom && !quad.state.retreating) {
      const hop = nextRoomHop(roomName, quad.state.goalRoom);
      if (hop) {
        const crossIssued = this.tryCommitOrApproachBorder(
          quad,
          creeps,
          positions,
          hop.nextRoom,
          hop.exitDir,
          now,
          reserve,
          isReserved,
          occByRoom,
          clearOwnOcc,
          structCount
        );
        if (crossIssued) return [];
      }
    }

    let field = this.resolveGoalField(quad, room, now, structCount);

    const minTtl = Math.min(...creeps.map(c => c.ticksToLive ?? 1500));
    if (!quad.state.retreating && roomName === quad.state.goalRoom && minTtl <= this.reliefTtlThreshold) {
      const cached = this.flowCache.get(room, now);
      field = cached.retreatField;
      quad.state.retreating = true;
    }

    const isBlocked = (x: number, y: number): boolean => {
      if (isReserved(roomName, x, y)) return true;
      const occ = occMap?.get(y * 50 + x);
      if (!occ) return false;
      if (!occ.my) return true;
      if (creeps.some(c => c.name === occ.name)) return false;
      return true;
    };

    const prevMode = quad.state.mode;
    const dirs = planAccordionTick(quad.state, positions, field, isBlocked);

    if (dirs.every(d => d === 0)) {
      if (prevMode === "quad" && quad.state.mode === "quad") {
        const step = bestQuadStep(field, quad.state.ax, quad.state.ay);
        for (const p of positions) reserve(roomName, p.x, p.y);
        return step ? step.wallTargets : [];
      }
      for (const p of positions) reserve(roomName, p.x, p.y);
      return [];
    }

    const forbidden = new Set<number>();
    const vacated = new Set<number>(positions.map(p => p.y * 50 + p.x));
    for (let i = 0; i < 4; i++) {
      const np = applyDir2D(positions[i], dirs[i]);
      forbidden.add(np.y * 50 + np.x);
      vacated.delete(np.y * 50 + np.x);
    }
    for (let i = 0; i < 4; i++) {
      const np = applyDir2D(positions[i], dirs[i]);
      if (!positions.some(p => p.x === np.x && p.y === np.y)) {
        yieldCivilianTile(room, np.x, np.y, forbidden, vacated);
      }
    }

    clearOwnOcc();
    for (let i = 0; i < 4; i++) {
      if (dirs[i] !== 0) creeps[i].move(dirs[i] as DirectionConstant);
      const np = applyDir2D(positions[i], dirs[i]);
      reserve(roomName, np.x, np.y);
    }

    const stepAfter = quad.state.mode === "quad" ? bestQuadStep(field, quad.state.ax, quad.state.ay) : null;
    return stepAfter ? stepAfter.wallTargets : [];
  }

  private planClearEntryEdge(
    room: Room,
    creeps: readonly [Creep, Creep, Creep, Creep],
    positions: readonly [Pos2D, Pos2D, Pos2D, Pos2D],
    isReserved: (room: string, x: number, y: number) => boolean,
    occMap?: Map<number, Creep>
  ): MoveDir {
    const minX = Math.min(...positions.map(p => p.x));
    const maxX = Math.max(...positions.map(p => p.x));
    const minY = Math.min(...positions.map(p => p.y));
    const maxY = Math.max(...positions.map(p => p.y));
    const terrain = room.getTerrain();

    let candidates: MoveDir[] = [];
    if (minX === 0) candidates = [3, 2, 4];
    else if (maxX === 49) candidates = [7, 8, 6];
    else if (minY === 0) candidates = [5, 4, 6];
    else if (maxY === 49) candidates = [1, 2, 8];

    for (const dir of candidates) {
      let ok = true;
      for (const p of positions) {
        const np = applyDir2D(p, dir);
        if (np.x <= 0 || np.x >= 49 || np.y <= 0 || np.y >= 49) {
          ok = false;
          break;
        }
        if (terrain.get(np.x, np.y) === TERRAIN_MASK_WALL || isReserved(room.name, np.x, np.y)) {
          ok = false;
          break;
        }
        const occ = occMap?.get(np.y * 50 + np.x);
        if (occ && !creeps.some(c => c.id === occ.id)) {
          ok = false;
          break;
        }
      }
      if (ok) return dir;
    }
    return 0;
  }

  private tryCommitOrApproachBorder(
    quad: ManagedQuad,
    creeps: [Creep, Creep, Creep, Creep],
    positions: [Pos2D, Pos2D, Pos2D, Pos2D],
    nextRoom: string,
    exitDir: FacingDir,
    now: number,
    reserve: (room: string, x: number, y: number) => void,
    isReserved: (room: string, x: number, y: number) => boolean,
    occByRoom: Map<string, Map<number, Creep>>,
    clearOwnOcc: () => void,
    structCount?: number
  ): boolean {
    const roomName = creeps[0].pos.roomName;
    const occMap = occByRoom.get(roomName);
    const toOccMap = occByRoom.get(nextRoom);
    const minX = Math.min(...positions.map(p => p.x));
    const maxX = Math.max(...positions.map(p => p.x));
    const minY = Math.min(...positions.map(p => p.y));
    const maxY = Math.max(...positions.map(p => p.y));

    const atCommitLine =
      quad.state.mode === "quad" &&
      ((exitDir === 3 && maxX === 48) ||
        (exitDir === 7 && minX === 1) ||
        (exitDir === 5 && maxY === 48) ||
        (exitDir === 1 && minY === 1));

    if (atCommitLine && this.canCross2x2At(roomName, nextRoom, exitDir, minX, minY, isReserved, toOccMap)) {
      clearOwnOcc();
      for (const c of creeps) c.move(exitDir as DirectionConstant);
      if (exitDir === 3) {
        reserve(nextRoom, 0, minY);
        reserve(nextRoom, 0, minY + 1);
        reserve(nextRoom, 1, minY);
        reserve(nextRoom, 1, minY + 1);
        reserve(roomName, 48, minY);
        reserve(roomName, 48, minY + 1);
      } else if (exitDir === 7) {
        reserve(nextRoom, 49, minY);
        reserve(nextRoom, 49, minY + 1);
        reserve(nextRoom, 48, minY);
        reserve(nextRoom, 48, minY + 1);
        reserve(roomName, 1, minY);
        reserve(roomName, 1, minY + 1);
      } else if (exitDir === 5) {
        reserve(nextRoom, minX, 0);
        reserve(nextRoom, minX + 1, 0);
        reserve(nextRoom, minX, 1);
        reserve(nextRoom, minX + 1, 1);
        reserve(roomName, minX, 48);
        reserve(roomName, minX + 1, 48);
      } else {
        reserve(nextRoom, minX, 49);
        reserve(nextRoom, minX + 1, 49);
        reserve(nextRoom, minX, 48);
        reserve(nextRoom, minX + 1, 48);
        reserve(roomName, minX, 1);
        reserve(roomName, minX + 1, 1);
      }
      return true;
    }

    const head = positions[0];
    const headAt1TileBorder =
      quad.state.mode === "accordion" &&
      ((exitDir === 3 && head.x === 48) ||
        (exitDir === 7 && head.x === 1) ||
        (exitDir === 5 && head.y === 48) ||
        (exitDir === 1 && head.y === 1));
    if (headAt1TileBorder && this.canCross1x4At(roomName, nextRoom, exitDir, head, isReserved, toOccMap)) {
      clearOwnOcc();
      const nextHead = applyDir2D(head, exitDir);
      const snakeDirs = followSnakeHead(positions, nextHead);
      for (let i = 0; i < 4; i++) {
        creeps[i].move(snakeDirs[i] as DirectionConstant);
        const np = applyDir2D(positions[i], snakeDirs[i]);
        if (np.x > 0 && np.x < 49 && np.y > 0 && np.y < 49) reserve(roomName, np.x, np.y);
      }
      const lx = exitDir === 3 ? 0 : exitDir === 7 ? 49 : head.x;
      const ly = exitDir === 5 ? 0 : exitDir === 1 ? 49 : head.y;
      reserve(nextRoom, lx, ly);
      return true;
    }

    const field = this.getTransitField(
      roomName,
      exitDir,
      nextRoom,
      now,
      quad.towerWeight ?? 0.02,
      Boolean(quad.wallsImpassable),
      structCount
    );
    const isBlocked = (x: number, y: number): boolean => {
      if (x === 0 || x === 49 || y === 0 || y === 49) return true;
      if (isReserved(roomName, x, y)) return true;
      const occ = occMap?.get(y * 50 + x);
      return Boolean(occ && !creeps.some(c => c.id === occ.id));
    };

    if (atCommitLine) {
      const slide = this.findLateralBorderSlide(roomName, nextRoom, exitDir, minX, minY, isReserved, occMap, toOccMap);
      if (slide !== 0) {
        clearOwnOcc();
        for (let i = 0; i < 4; i++) {
          creeps[i].move(slide as DirectionConstant);
          const np = applyDir2D(positions[i], slide);
          reserve(roomName, np.x, np.y);
        }
        quad.state.ax = Math.min(...positions.map(p => applyDir2D(p, slide).x));
        quad.state.ay = Math.min(...positions.map(p => applyDir2D(p, slide).y));
        return true;
      }
      for (const p of positions) reserve(roomName, p.x, p.y);
      return true;
    }

    const dirs = planAccordionTick(quad.state, positions, field, isBlocked);
    if (!dirs.every(d => d === 0)) clearOwnOcc();
    for (let i = 0; i < 4; i++) {
      if (dirs[i] !== 0) creeps[i].move(dirs[i] as DirectionConstant);
      const np = applyDir2D(positions[i], dirs[i]);
      reserve(roomName, np.x, np.y);
    }
    return true;
  }

  private canCross2x2At(
    fromRoom: string,
    toRoom: string,
    exitDir: FacingDir,
    ax: number,
    ay: number,
    isReserved: (room: string, x: number, y: number) => boolean,
    toOccMap?: Map<number, Creep>
  ): boolean {
    const tFrom = Game.map.getRoomTerrain(fromRoom);
    const tTo = Game.map.getRoomTerrain(toRoom);

    const checkToOpen = (x: number, y: number): boolean => {
      if (x < 0 || x > 49 || y < 0 || y > 49) return false;
      if (tTo.get(x, y) === TERRAIN_MASK_WALL) return false;
      if (isReserved(toRoom, x, y)) return false;
      if (toOccMap?.has(y * 50 + x)) return false;
      return true;
    };

    if (exitDir === 3) {
      if (tFrom.get(49, ay) === TERRAIN_MASK_WALL || tFrom.get(49, ay + 1) === TERRAIN_MASK_WALL) return false;
      return (
        checkToOpen(0, ay) &&
        checkToOpen(0, ay + 1) &&
        checkToOpen(1, ay) &&
        checkToOpen(1, ay + 1) &&
        checkToOpen(2, ay) &&
        checkToOpen(2, ay + 1)
      );
    }
    if (exitDir === 7) {
      if (tFrom.get(0, ay) === TERRAIN_MASK_WALL || tFrom.get(0, ay + 1) === TERRAIN_MASK_WALL) return false;
      return (
        checkToOpen(49, ay) &&
        checkToOpen(49, ay + 1) &&
        checkToOpen(48, ay) &&
        checkToOpen(48, ay + 1) &&
        checkToOpen(47, ay) &&
        checkToOpen(47, ay + 1)
      );
    }
    if (exitDir === 5) {
      if (tFrom.get(ax, 49) === TERRAIN_MASK_WALL || tFrom.get(ax + 1, 49) === TERRAIN_MASK_WALL) return false;
      return (
        checkToOpen(ax, 0) &&
        checkToOpen(ax + 1, 0) &&
        checkToOpen(ax, 1) &&
        checkToOpen(ax + 1, 1) &&
        checkToOpen(ax, 2) &&
        checkToOpen(ax + 1, 2)
      );
    }
    if (tFrom.get(ax, 0) === TERRAIN_MASK_WALL || tFrom.get(ax + 1, 0) === TERRAIN_MASK_WALL) return false;
    return (
      checkToOpen(ax, 49) &&
      checkToOpen(ax + 1, 49) &&
      checkToOpen(ax, 48) &&
      checkToOpen(ax + 1, 48) &&
      checkToOpen(ax, 47) &&
      checkToOpen(ax + 1, 47)
    );
  }

  private canCross1x4At(
    fromRoom: string,
    toRoom: string,
    exitDir: FacingDir,
    head: Pos2D,
    isReserved: (room: string, x: number, y: number) => boolean,
    toOccMap?: Map<number, Creep>
  ): boolean {
    const tFrom = Game.map.getRoomTerrain(fromRoom);
    const tTo = Game.map.getRoomTerrain(toRoom);
    const [dx, dy] = DIR_DELTAS[exitDir];
    const bx = head.x + dx;
    const by = head.y + dy;
    if (tFrom.get(bx, by) === TERRAIN_MASK_WALL) return false;
    const lx = exitDir === 3 ? 0 : exitDir === 7 ? 49 : head.x;
    const ly = exitDir === 5 ? 0 : exitDir === 1 ? 49 : head.y;
    for (let step = 0; step <= 3; step++) {
      const tx = lx + dx * step;
      const ty = ly + dy * step;
      if (tx < 0 || tx > 49 || ty < 0 || ty > 49) return false;
      if (tTo.get(tx, ty) === TERRAIN_MASK_WALL || isReserved(toRoom, tx, ty) || toOccMap?.has(ty * 50 + tx)) {
        return false;
      }
    }
    return true;
  }

  private findLateralBorderSlide(
    fromRoom: string,
    toRoom: string,
    exitDir: FacingDir,
    ax: number,
    ay: number,
    isReserved: (room: string, x: number, y: number) => boolean,
    fromOccMap?: Map<number, Creep>,
    toOccMap?: Map<number, Creep>
  ): MoveDir {
    const tFrom = Game.map.getRoomTerrain(fromRoom);
    const horiz = exitDir === 3 || exitDir === 7;
    let bestSign = 0;
    let bestDist = 99;

    for (let delta = 1; delta <= 20; delta++) {
      for (const sign of [-1, 1]) {
        const candX = horiz ? ax : ax + sign * delta;
        const candY = horiz ? ay + sign * delta : ay;
        if (candX < 1 || candX > 47 || candY < 1 || candY > 47) continue;
        if (this.canCross2x2At(fromRoom, toRoom, exitDir, candX, candY, isReserved, toOccMap) && delta < bestDist) {
          bestDist = delta;
          bestSign = sign;
        }
      }
      if (bestSign !== 0) break;
    }

    if (bestSign === 0) return 0;
    const stepX = horiz ? ax : ax + bestSign;
    const stepY = horiz ? ay + bestSign : ay;
    for (let cy = stepY; cy <= stepY + 1; cy++) {
      for (let cx = stepX; cx <= stepX + 1; cx++) {
        if (cx <= 0 || cx >= 49 || cy <= 0 || cy >= 49) return 0;
        if (tFrom.get(cx, cy) === TERRAIN_MASK_WALL) return 0;
        const own = cx >= ax && cx <= ax + 1 && cy >= ay && cy <= ay + 1;
        if (!own && (isReserved(fromRoom, cx, cy) || fromOccMap?.has(cy * 50 + cx))) return 0;
      }
    }
    return horiz ? (bestSign < 0 ? 1 : 5) : bestSign < 0 ? 7 : 3;
  }
}

export interface SwarmStepStats {
  totalCreeps: number;
  movedCreeps: number;
  inGoalRoom: number;
  activeRooms: number;
}

const SWARM_DIRS_EVEN: readonly [MoveDir, number, number][] = [
  [1, 0, -1],
  [3, 1, 0],
  [5, 0, 1],
  [7, -1, 0],
  [2, 1, -1],
  [4, 1, 1],
  [6, -1, 1],
  [8, -1, -1]
];

const SWARM_DIRS_ODD: readonly [MoveDir, number, number][] = [
  [1, 0, -1],
  [7, -1, 0],
  [5, 0, 1],
  [3, 1, 0],
  [8, -1, -1],
  [6, -1, 1],
  [4, 1, 1],
  [2, 1, -1]
];

function singleBorderSeeds(roomName: string, exitDir: FacingDir, nextRoom: string): FlowSeed[] {
  if (typeof Game === "undefined" || typeof Game.map?.getRoomTerrain !== "function") return [];
  const tHere = Game.map.getRoomTerrain(roomName);
  const tNext = Game.map.getRoomTerrain(nextRoom);
  const seeds: FlowSeed[] = [];

  for (let i = 1; i <= 48; i++) {
    if (exitDir === 3) {
      if (
        tHere.get(49, i) !== TERRAIN_MASK_WALL &&
        tHere.get(48, i) !== TERRAIN_MASK_WALL &&
        tNext.get(0, i) !== TERRAIN_MASK_WALL &&
        tNext.get(1, i) !== TERRAIN_MASK_WALL
      ) {
        seeds.push({ x: 49, y: i, range: 0, initialCost: 0 });
      }
    } else if (exitDir === 7) {
      if (
        tHere.get(0, i) !== TERRAIN_MASK_WALL &&
        tHere.get(1, i) !== TERRAIN_MASK_WALL &&
        tNext.get(49, i) !== TERRAIN_MASK_WALL &&
        tNext.get(48, i) !== TERRAIN_MASK_WALL
      ) {
        seeds.push({ x: 0, y: i, range: 0, initialCost: 0 });
      }
    } else if (exitDir === 5) {
      if (
        tHere.get(i, 49) !== TERRAIN_MASK_WALL &&
        tHere.get(i, 48) !== TERRAIN_MASK_WALL &&
        tNext.get(i, 0) !== TERRAIN_MASK_WALL &&
        tNext.get(i, 1) !== TERRAIN_MASK_WALL
      ) {
        seeds.push({ x: i, y: 49, range: 0, initialCost: 0 });
      }
    } else if (
      tHere.get(i, 0) !== TERRAIN_MASK_WALL &&
      tHere.get(i, 1) !== TERRAIN_MASK_WALL &&
      tNext.get(i, 49) !== TERRAIN_MASK_WALL &&
      tNext.get(i, 48) !== TERRAIN_MASK_WALL
    ) {
      seeds.push({ x: i, y: 0, range: 0, initialCost: 0 });
    }
  }
  return seeds;
}

export interface FlowSwarmRunner {
  readonly goalRoom: string;
  readonly goalSeeds: readonly FlowSeed[];
  readonly towerWeight: number;
  tick(creeps?: readonly Creep[]): SwarmStepStats;
}

export function createFlowSwarmCommander(opts: {
  goalRoom: string;
  goalSeeds: readonly FlowSeed[];
  towerWeight?: number;
}): FlowSwarmRunner {
  const goalRoom = opts.goalRoom;
  const goalSeeds = opts.goalSeeds;
  const towerWeight = opts.towerWeight ?? 0.03;
  const baseCache = new Map<string, { tick: number; costs: Uint16Array; seeds: FlowSeed[] }>();
  const distCache = new Map<string, { tick: number; dist: Uint16Array }>();
  const scratchCosts = new Uint16Array(2500);

  const roomHops = (room: string): number => {
    if (room === goalRoom) return 0;
    const a = roomXY(room);
    const b = roomXY(goalRoom);
    return Math.abs(a.rx - b.rx) + Math.abs(a.ry - b.ry);
  };

  const getBaseRoomData = (roomName: string, now: number): { costs: Uint16Array; seeds: FlowSeed[] } => {
    const hit = baseCache.get(roomName);
    if (hit && now - hit.tick < 30) return hit;

    const inGoal = roomName === goalRoom;
    const hop = inGoal ? null : nextRoomHop(roomName, goalRoom);
    const seeds = inGoal
      ? [...goalSeeds]
      : hop
      ? singleBorderSeeds(roomName, hop.exitDir, hop.nextRoom)
      : [{ x: 25, y: 25, range: 2 }];

    const room = Game.rooms[roomName];
    let costs: Uint16Array;
    if (room) {
      const snap = extractRoomFlowInput(room);
      const towerDps = buildTowerDpsMap(snap.options.towers);
      costs = buildTileCostMap(
        {
          ...snap.options,
          towerWeight,
          wallsImpassable: true,
          exitPushDepth: inGoal ? 3 : 0,
          exitPushWeight: inGoal ? 5 : 0
        },
        towerDps
      );
    } else {
      const terrainObj = Game.map.getRoomTerrain(roomName);
      const raw = typeof terrainObj.getRawBuffer === "function" ? terrainObj.getRawBuffer() : undefined;
      const terrain = raw ?? ((x: number, y: number) => terrainObj.get(x, y));
      costs = buildTileCostMap({
        terrain,
        wallsImpassable: true,
        exitPushDepth: inGoal ? 3 : 0,
        exitPushWeight: inGoal ? 5 : 0
      });
    }

    const entry = { tick: now, costs, seeds };
    baseCache.set(roomName, entry);
    return entry;
  };

  const getRoomDist = (
    roomName: string,
    now: number,
    baseCosts: Uint16Array,
    seeds: readonly FlowSeed[],
    roomCreeps: readonly Creep[]
  ): Uint16Array => {
    const refreshPeriod = roomCreeps.length > 24 ? 4 : 16;
    const hit = distCache.get(roomName);
    if (hit && now - hit.tick < refreshPeriod) return hit.dist;

    scratchCosts.set(baseCosts);
    if (roomCreeps.length > 16) {
      for (const c of roomCreeps) {
        const x = c.pos.x;
        const y = c.pos.y;
        if (x >= 2 && x <= 47 && y >= 2 && y <= 47) {
          const idx = y * 50 + x;
          const cur = scratchCosts[idx];
          if (cur < FLOW_INF - 10) scratchCosts[idx] = cur + 3;
        }
      }
    }
    const dist = dijkstraField(scratchCosts, seeds);
    distCache.set(roomName, { tick: now, dist });
    return dist;
  };

  const checkBorderApron = (
    bx: number,
    by: number,
    nextRoom: string,
    exitDir: FacingDir,
    now: number,
    claimedByRoom: Map<string, Uint8Array>,
    apronUsedByRoom: Map<string, Uint8Array>,
    baseCostsByRoom: Map<string, Uint16Array>
  ): { landIdx: number; apronIdx: number } | null => {
    let toBase = baseCostsByRoom.get(nextRoom);
    if (!toBase) {
      toBase = getBaseRoomData(nextRoom, now).costs;
      baseCostsByRoom.set(nextRoom, toBase);
    }
    const lx = exitDir === 3 ? 0 : exitDir === 7 ? 49 : bx;
    const ly = exitDir === 5 ? 0 : exitDir === 1 ? 49 : by;
    const landIdx = ly * 50 + lx;
    if (toBase[landIdx] === FLOW_INF) return null;

    const toClaimed = claimedByRoom.get(nextRoom);
    if (toClaimed && toClaimed[landIdx] !== 0) return null;
    const toApron = apronUsedByRoom.get(nextRoom);

    const ax = exitDir === 3 ? 1 : exitDir === 7 ? 48 : bx;
    const ay = exitDir === 5 ? 1 : exitDir === 1 ? 48 : by;
    if (ax <= 0 || ax >= 49 || ay <= 0 || ay >= 49) return null;
    const aIdx = ay * 50 + ax;
    if (toBase[aIdx] === FLOW_INF) return null;
    if (toClaimed && toClaimed[aIdx] !== 0) return null;
    if (toApron && toApron[aIdx] !== 0) return null;
    return { landIdx, apronIdx: aIdx };
  };

  const tick = (creeps?: readonly Creep[]): SwarmStepStats => {
    const now = Game.time;
    const pool = creeps ?? Object.values(Game.creeps);
    const byRoom = new Map<string, Creep[]>();
    let totalCreeps = 0;

    for (const c of pool) {
      if (!c.my || c.spawning) continue;
      totalCreeps++;
      let arr = byRoom.get(c.pos.roomName);
      if (!arr) {
        arr = [];
        byRoom.set(c.pos.roomName, arr);
      }
      arr.push(c);
    }

    const activeRooms = [...byRoom.keys()].sort((a, b) => roomHops(a) - roomHops(b));
    const claimedByRoom = new Map<string, Uint8Array>();
    const apronUsedByRoom = new Map<string, Uint8Array>();
    const baseCostsByRoom = new Map<string, Uint16Array>();

    let movedCreeps = 0;
    let inGoalCount = 0;

    for (const roomName of activeRooms) {
      const roomCreeps = byRoom.get(roomName)!;
      const inGoal = roomName === goalRoom;
      if (inGoal) inGoalCount += roomCreeps.length;

      const base = getBaseRoomData(roomName, now);
      baseCostsByRoom.set(roomName, base.costs);
      const dist = getRoomDist(roomName, now, base.costs, base.seeds, roomCreeps);

      const occ = new Uint8Array(2500);
      const claimed = new Uint8Array(2500);
      claimedByRoom.set(roomName, claimed);
      apronUsedByRoom.set(roomName, new Uint8Array(2500));

      const visRoom = Game.rooms[roomName];
      if (visRoom) {
        for (const h of visRoom.find(FIND_HOSTILE_CREEPS)) {
          occ[h.pos.y * 50 + h.pos.x] = 2;
          claimed[h.pos.y * 50 + h.pos.x] = 1;
        }
      }
      for (const c of roomCreeps) {
        occ[c.pos.y * 50 + c.pos.x] = 1;
      }

      roomCreeps.sort((a, b) => {
        const da = dist[a.pos.y * 50 + a.pos.x];
        const db = dist[b.pos.y * 50 + b.pos.x];
        return da - db;
      });

      const hop = inGoal ? null : nextRoomHop(roomName, goalRoom);

      const touchesWaitingEdge = (nx: number, ny: number): boolean => {
        if (nx === 1) {
          for (let ey = Math.max(0, ny - 1); ey <= Math.min(49, ny + 1); ey++) {
            if (occ[ey * 50] === 1) return true;
          }
        }
        if (nx === 48) {
          for (let ey = Math.max(0, ny - 1); ey <= Math.min(49, ny + 1); ey++) {
            if (occ[ey * 50 + 49] === 1) return true;
          }
        }
        if (ny === 1) {
          for (let ex = Math.max(0, nx - 1); ex <= Math.min(49, nx + 1); ex++) {
            if (occ[ex] === 1) return true;
          }
        }
        if (ny === 48) {
          for (let ex = Math.max(0, nx - 1); ex <= Math.min(49, nx + 1); ex++) {
            if (occ[49 * 50 + ex] === 1) return true;
          }
        }
        return false;
      };

      for (let ci = 0; ci < roomCreeps.length; ci++) {
        const c = roomCreeps[ci];
        const hx = c.pos.x;
        const hy = c.pos.y;
        const hereIdx = hy * 50 + hx;

        if (c.fatigue > 0) {
          claimed[hereIdx] = 1;
          continue;
        }

        const hereDist = dist[hereIdx];
        const onEdge = hx === 0 || hx === 49 || hy === 0 || hy === 49;
        const edgeDepth = Math.min(hx, hy, 49 - hx, 49 - hy);
        const dirs = (ci + now) % 2 === 0 ? SWARM_DIRS_EVEN : SWARM_DIRS_ODD;

        let bestDir: MoveDir = 0;
        let bestIdx = -1;
        let bestScore = Infinity;
        let bestApronRoom = "";
        let bestLandIdx = -1;
        let bestApronIdx = -1;

        for (const [dir, dx, dy] of dirs) {
          const nx = hx + dx;
          const ny = hy + dy;
          if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
          const nIdx = ny * 50 + nx;
          if (base.costs[nIdx] === FLOW_INF) continue;
          if (claimed[nIdx] !== 0 || occ[nIdx] !== 0) continue;
          if (!onEdge && (nx === 1 || nx === 48 || ny === 1 || ny === 48) && touchesWaitingEdge(nx, ny)) {
            continue;
          }

          const nIsEdge = nx === 0 || nx === 49 || ny === 0 || ny === 49;
          let candApronRoom = "";
          let candLandIdx = -1;
          let candApronIdx = -1;

          if (nIsEdge) {
            if (inGoal || onEdge || !hop) continue;
            const matchesExit =
              (hop.exitDir === 3 && nx === 49) ||
              (hop.exitDir === 7 && nx === 0) ||
              (hop.exitDir === 5 && ny === 49) ||
              (hop.exitDir === 1 && ny === 0);
            if (!matchesExit) continue;

            const check = checkBorderApron(
              nx,
              ny,
              hop.nextRoom,
              hop.exitDir,
              now,
              claimedByRoom,
              apronUsedByRoom,
              baseCostsByRoom
            );
            if (!check) continue;
            candApronRoom = hop.nextRoom;
            candLandIdx = check.landIdx;
            candApronIdx = check.apronIdx;
          }

          const nd = dist[nIdx];
          if (nd === FLOW_INF && !onEdge) continue;

          let score = Infinity;
          if (onEdge && !nIsEdge) {
            const straight =
              (hx === 0 && dx === 1 && dy === 0) ||
              (hx === 49 && dx === -1 && dy === 0) ||
              (hy === 0 && dx === 0 && dy === 1) ||
              (hy === 49 && dx === 0 && dy === -1);
            score = straight ? -1 : nd;
          } else if (nd < hereDist) {
            const cardBias = Math.abs(dx) + Math.abs(dy) === 1 ? 0 : 0.25;
            score = nd + cardBias;
          } else if (nd === hereDist && !nIsEdge && (hereDist > 1 || edgeDepth <= 3)) {
            score = 100000 + nd;
          } else if (!nIsEdge && edgeDepth <= 2) {
            const nextDepth = Math.min(nx, ny, 49 - nx, 49 - ny);
            if (nextDepth > edgeDepth && nd <= hereDist + 4) {
              score = 200000 + nd;
            }
          }

          if (score < bestScore) {
            bestScore = score;
            bestDir = dir;
            bestIdx = nIdx;
            bestApronRoom = candApronRoom;
            bestLandIdx = candLandIdx;
            bestApronIdx = candApronIdx;
          }
        }

        if (bestDir !== 0 && bestIdx >= 0) {
          c.move(bestDir as DirectionConstant);
          occ[hereIdx] = 0;
          claimed[bestIdx] = 1;
          movedCreeps++;
          if (bestApronRoom) {
            let toClaimed = claimedByRoom.get(bestApronRoom);
            if (!toClaimed) {
              toClaimed = new Uint8Array(2500);
              claimedByRoom.set(bestApronRoom, toClaimed);
            }
            let toApron = apronUsedByRoom.get(bestApronRoom);
            if (!toApron) {
              toApron = new Uint8Array(2500);
              apronUsedByRoom.set(bestApronRoom, toApron);
            }
            toClaimed[bestLandIdx] = 1;
            toApron[bestApronIdx] = 1;
          }
        } else {
          claimed[hereIdx] = 1;
        }
      }
    }

    return {
      totalCreeps,
      movedCreeps,
      inGoalRoom: inGoalCount,
      activeRooms: activeRooms.length
    };
  };

  return {
    goalRoom,
    goalSeeds,
    towerWeight,
    tick
  };
}

/**
 * src/ops/planner.ts — pure hypothetical chain search (docs/OPS_VISION.md).
 *
 * Chains ops together directly via their `score()` functions:
 *   creepSpawning -> sourceMining(S) -> hauling(S -> spawnHub) -> upgrading(spawnHub -> C)
 * and competes it against the fused generalist chain (`work`).
 *
 * Respects:
 *   - Real arrival TTL from creepSpawning (walk ticks paid in TTL)
 *   - Spawn capacity with headroom (0.85 cushion so TTL waves catch up)
 *   - Strict priority order during waves (heartbeat > mines > hauls > upgraders)
 *   - One headcount: live creeps outside their replaceLead + spawning creeps
 */
import { SOURCE_RATE, SPAWN_RATE, haulRate } from "../primitives";
import { BodyShape, builderBody, fillerBody, haulerBodyFor, minerBody, upgraderBody, workmanBody } from "../sizing";
import {
  opsBodyCost,
  scoreBuild,
  scoreHaul,
  scoreLink,
  planUpgraders,
  scoreMine,
  scoreRepair,
  scoreReserve,
  scoreRoadHaul,
  scoreSpawn,
  scoreUpgrade,
  scoreWork
} from "./ops";
import type { Hire, Inputs, OpKind, OpOf } from "./contract";
import { makeCrewedOp, makeOp } from "./kinds";
import { flow, flowOf, rateOf } from "./flow";
import { computeBestRelaySpot, computeRoomPlacement, RelayCandidateLeg } from "./placement";
import { NodeGraph, Op, OpPlan, OpsBodyShape, PlaceSiteOrder } from "./types";

/** Leave 15% average spawn headroom so TTL expiry clusters catch back up
 * naturally instead of spiraling. */
const SPAWN_HEADROOM = 0.85;
/** RCL2's full set: below it haulers refill on arrival. */
const FILLER_MIN_EXTENSIONS = 5;
/** Typical walk from the bank out to the extensions being filled. */
const FILLER_TRIP = 6;

function edgeDist(graph: NodeGraph, fromId: string, toId: string): number {
  const from = graph.nodes[fromId];
  return from?.edges[toId]?.dist ?? 20;
}

function edgeSteps(graph: NodeGraph, fromId: string, toId: string): number {
  const from = graph.nodes[fromId];
  return from?.edges[toId]?.steps ?? 20;
}

/** Find the exit tile for `dir` closest to `(fromX, fromY)` by Chebyshev range,
 *  breaking ties by Euclidean distance squared so open borders project straight
 *  across instead of picking the first corner tile (e.g. y=1). */
function findClosestExitTile(room: Room, dir: ExitConstant, fromX: number, fromY: number): RoomPosition | null {
  const exits = room.find(dir);
  let best: RoomPosition | null = null;
  let bestCheb = Infinity;
  let bestEuclidSq = Infinity;
  for (let i = 0; i < exits.length; i++) {
    const e = exits[i];
    const dx = e.x - fromX;
    const dy = e.y - fromY;
    const cheb = Math.max(Math.abs(dx), Math.abs(dy));
    const d2 = dx * dx + dy * dy;
    if (cheb < bestCheb || (cheb === bestCheb && d2 < bestEuclidSq)) {
      bestCheb = cheb;
      bestEuclidSq = d2;
      best = e;
    }
  }
  return best;
}

/** Count creeps assigned to `opId` that are NOT about to expire (one headcount!).
 * If `minWork` is given, undersized orphan/heartbeat creeps still help run the
 * op without permanently blocking the real body from spawning. */
export function countOpStaff(creeps: Creep[], opId: string, replaceLead: number, minWork = 0, minCarry = 0): number {
  let n = 0;
  for (const c of creeps) {
    if (c.memory.job !== opId) continue;
    if (minWork > 0 && !c.spawning && c.getActiveBodyparts(WORK) < minWork) continue;
    if (minCarry > 0 && !c.spawning && c.getActiveBodyparts(CARRY) < minCarry) continue;
    // Spawning creeps count by construction (no double-buy).
    if (c.spawning || (c.ticksToLive ?? 0) > replaceLead) n++;
  }
  return n;
}

type HaulOp = OpOf<"haul"> | OpOf<"roadHaul">;

function isHaulLike(op: Op): op is HaulOp {
  return op.kind === "haul" || op.kind === "roadHaul";
}

const fromNodeOf = (op: Op): string | undefined =>
  isHaulLike(op) || op.kind === "link" ? op.inputs.supply.at : undefined;
const toNodeOf = (op: Op): string | undefined =>
  isHaulLike(op) || op.kind === "link" ? op.inputs.toNodeId : undefined;

function makeHaul(
  kind: "haul" | "roadHaul",
  room: string,
  inputs: Omit<Inputs["haul"], "crew"> & Hire,
  tiles: number,
  order: { priority: number; replaceLead: number }
): [OpOf<"spawn">, Op] {
  return kind === "haul"
    ? makeCrewedOp("haul", room, inputs, order)
    : makeCrewedOp("roadHaul", room, { ...inputs, tiles }, order);
}

/** Energy each staffed haul or link is moving now. A relay link is fed by the
 * hauls that end at it; any other link by the miner standing on it. */
function staffedInflow({ creeps, relayNodes }: NodeGraph, ops: Op[]): Map<string, number> {
  const relays = new Set(relayNodes.map(n => n.id));
  const out = new Map<string, number>();
  const intoNode = new Map<string, number>();
  for (const op of ops) {
    if (!isHaulLike(op)) continue;
    const full = rateOf(op.score, "energy");
    const rate = Math.min(full, (countOpStaff(creeps, op.id, op.replaceLead) * full) / Math.max(1, op.target));
    out.set(op.id, rate);
    intoNode.set(op.inputs.toNodeId, (intoNode.get(op.inputs.toNodeId) ?? 0) + rate);
  }
  for (const op of ops) {
    if (op.kind !== "link") continue;
    const from = op.inputs.supply.at;
    const full = rateOf(op.score, "energy");
    const mined = countOpStaff(creeps, `mine:${from}`, 10, 0, 1) > 0;
    out.set(op.id, relays.has(from) ? Math.min(full, intoNode.get(from) ?? 0) : mined ? full : 0);
  }
  return out;
}

/** Workmen who outlived their op keep working while nothing hauls for them: an
 * op like any other, so they are scored and reconciled. */
function carriedWorkers(graph: NodeGraph, ops: Op[]): Op[] {
  const spawnNode = graph.spawnNode;
  const ctrlNode = graph.controllerNode;
  if (!spawnNode || !ctrlNode || hasLiveHaul(graph, ops)) return [];
  const bySource = new Map<string, Creep[]>();
  for (const c of graph.creeps) {
    const job = c.memory.job ?? "";
    if (c.spawning || !job.startsWith("work:") || ops.some(o => o.id === job)) continue;
    const source = graph.nodes[job.slice(5)];
    if (source?.kind !== "source" || source.room !== graph.roomName) continue;
    bySource.set(source.id, [...(bySource.get(source.id) ?? []), c]);
  }
  const carried: Op[] = [];
  for (const [sourceId, workers] of bySource) {
    carried.push(
      ...makeCrewedOp(
        "work",
        graph.roomName,
        {
          spawnNodeId: spawnNode.id,
          sourceNodeId: sourceId,
          controllerNodeId: ctrlNode.id,
          body: {
            work: workers[0].getActiveBodyparts(WORK),
            carry: workers[0].getActiveBodyparts(CARRY),
            move: workers[0].getActiveBodyparts(MOVE)
          },
          count: workers.length,
          walk: edgeSteps(graph, spawnNode.id, sourceId),
          dist: Math.max(1, edgeDist(graph, sourceId, spawnNode.id)),
          feedSpawn: graph.rcl !== 1
        },
        { priority: 90, replaceLead: 0 }
      )
    );
  }
  return carried;
}

function hasLiveHaul(graph: NodeGraph, ops: Op[]): boolean {
  const linkFed = ops.some(
    o =>
      o.kind === "link" &&
      o.inputs.toNodeId === graph.spawnNode?.id &&
      graph.creeps.some(c => !c.spawning && c.memory.job === `mine:${o.inputs.supply.at}`)
  );
  return (
    linkFed ||
    graph.creeps.some(
      c =>
        !c.spawning &&
        c.getActiveBodyparts(MOVE) > 0 &&
        c.memory.job !== undefined &&
        (c.memory.job.startsWith("haul:") || c.memory.job.startsWith("roadHaul:")) &&
        !c.memory.job.includes(`->${graph.controllerNode?.id ?? "__none__"}`)
    )
  );
}

/** Which creep changes job: the plan's staffing, never the loop's choice. */
export function assignCreeps(graph: NodeGraph, plan: OpPlan): Map<Creep, string> {
  const moves = new Map<Creep, string>();
  const ids = new Set(plan.ops.map(op => op.id));
  const jobOf = (c: Creep): string | undefined => moves.get(c) ?? c.memory.job;
  const haveOf = (id: string): number => graph.creeps.filter(c => jobOf(c) === id).length;
  const fed = hasLiveHaul(graph, plan.ops);

  for (const c of graph.creeps) {
    // A teller cannot walk to another job.
    if (c.spawning || c.getActiveBodyparts(MOVE) === 0) continue;
    if (c.memory.job && ids.has(c.memory.job)) continue;
    const hasWork = c.getActiveBodyparts(WORK) > 0;
    const hasCarry = c.getActiveBodyparts(CARRY) > 0;
    const hasClaim = c.getActiveBodyparts(CLAIM) > 0;
    if (hasClaim && !hasWork && !hasCarry) continue;
    if (hasWork && hasCarry && !fed && graph.sourceNodes.length > 0) {
      const existing = c.memory.job?.startsWith("work:") ? graph.nodes[c.memory.job.slice(5)] : undefined;
      if (existing?.kind === "source" && existing.room === graph.roomName) continue;
      const home = graph.sourceNodes.filter(s => s.room === graph.roomName);
      const pool = home.length > 0 ? home : graph.sourceNodes;
      const hub = graph.spawnNode;
      const pick = hub
        ? [...pool].sort((a, b) => (a.edges[hub.id]?.dist ?? Infinity) - (b.edges[hub.id]?.dist ?? Infinity))[0]
        : pool[0];
      moves.set(c, `work:${pick.id}`);
      continue;
    }
    const rank = (k: OpKind): number =>
      k === "build" ? 0 : k === "upgrade" ? 1 : k === "haul" ? 2 : k === "mine" ? 3 : 4;
    const best = plan.ops
      .filter(op => {
        if (op.kind === "link" || op.kind === "spawn" || haveOf(op.id) >= op.target) return false;
        if (op.kind === "reserve") return hasClaim;
        if (op.kind === "upgrade" || op.kind === "work" || op.kind === "build" || op.kind === "repair")
          return hasWork && hasCarry;
        if (isHaulLike(op)) return hasCarry;
        if (op.kind === "fill") return hasCarry && !hasWork;
        return hasWork;
      })
      .sort((a, b) => {
        if (hasWork && hasCarry && rank(a.kind) !== rank(b.kind)) return rank(a.kind) - rank(b.kind);
        return b.priority - a.priority;
      })[0];
    if (best) moves.set(c, best.id);
  }

  // Borrow surviving builder-shaped creeps back from upgrading when a site opens.
  const build = plan.ops.find(op => op.kind === "build" && haveOf(op.id) < op.target);
  if (build) {
    let have = haveOf(build.id);
    for (const c of graph.creeps) {
      if (have >= build.target) break;
      if (c.spawning || !jobOf(c)?.startsWith("upgrade:")) continue;
      if (c.getActiveBodyparts(WORK) >= 1 && c.getActiveBodyparts(CARRY) >= 2 && (c.ticksToLive ?? 0) > 60) {
        moves.set(c, build.id);
        have++;
      }
    }
  }
  return moves;
}

/** Pure planner: NodeGraph in -> OpPlan out. */
export function planRoom(graph: NodeGraph): OpPlan {
  const spawnNode = graph.spawnNode;
  const ctrlNode = graph.controllerNode;
  if (!spawnNode || !ctrlNode || graph.sourceNodes.length === 0) {
    return {
      tick: graph.tick,
      room: graph.roomName,
      ops: [],
      chains: [],
      expectedCpEt: 0,
      expectedMinedEt: 0,
      expectedSpawnLoad: 0,
      expectedCpuPerTick: 0
    };
  }

  const spawnCapPartsEt = (spawnNode.spawns?.length ?? 1) * SPAWN_RATE * SPAWN_HEADROOM;
  let spawnUsed = 0;
  const ops: Op[] = [];
  const chains: string[] = [];

  // At RCL1 (only 200 CP needed to reach RCL2 and unlock extensions), a fused
  // direct source->controller workman sprint beats the 5-creep specialized chain
  // by ~2x because spawn starts at 300e and regenerates +1 e/t for free while < 300e.
  if (graph.rcl === 1 && graph.energyCapacityAvailable === 300) {
    const homeSources = graph.sourceNodes.filter(s => s.room === graph.roomName);
    const pool = homeSources.length > 0 ? homeSources : graph.sourceNodes;
    const bestSrc = [...pool].sort((a, b) => {
      const da = edgeDist(graph, spawnNode.id, a.id) + edgeDist(graph, a.id, ctrlNode.id);
      const db = edgeDist(graph, spawnNode.id, b.id) + edgeDist(graph, b.id, ctrlNode.id);
      return da - db;
    })[0];
    const srcCtrlDist = Math.max(1, edgeDist(graph, bestSrc.id, ctrlNode.id));
    const walkSteps = edgeSteps(graph, spawnNode.id, bestSrc.id);
    const liveOrSpawning = graph.creeps.filter(c => c.room.name === graph.roomName).length;
    // Direct 50e round-trip ticks (edgeDist uses targetRange=3 at controller):
    // WWCM = 38 + 5*d vs WCM = 75 + 3*d; factoring in 2nd WCM spawning at t=101
    // from regen vs t=201 favors WCM beyond ~15 steps from upgrade range.
    const useWWCM = liveOrSpawning === 0 && srcCtrlDist <= 15 && graph.energyAvailable >= 300;
    const wBody: BodyShape = useWWCM ? { work: 2, carry: 1, move: 1 } : { work: 1, carry: 1, move: 1 };
    const target = 2;
    const [hands, sprint] = makeCrewedOp(
      "work",
      graph.roomName,
      {
        spawnNodeId: spawnNode.id,
        sourceNodeId: bestSrc.id,
        controllerNodeId: ctrlNode.id,
        body: wBody,
        count: target,
        walk: walkSteps,
        dist: srcCtrlDist,
        feedSpawn: false
      },
      { priority: 1000, replaceLead: 0, heartbeat: liveOrSpawning === 0 }
    );
    ops.push(hands, sprint);
    return {
      tick: graph.tick,
      room: graph.roomName,
      ops,
      chains: [`rcl1-sprint: ${target}xWork(${wBody.work}W${wBody.carry}C${wBody.move}M d=${srcCtrlDist}) -> ctrl`],
      expectedCpEt: rateOf(sprint.score, "control"),
      expectedMinedEt: rateOf(sprint.score, "energy"),
      expectedSpawnLoad: hands.score.spawnPartsEt,
      expectedCpuPerTick: sprint.score.cpuPerBody * target
    };
  }

  // Check if any non-spawning energy-PRODUCING creep is alive (never count parked
  // upgraders or builders as energy inflow!).
  const hasLiveInflow = graph.creeps.some(c => {
    if (c.spawning || c.room.name !== graph.roomName) return false;
    const job = c.memory.job ?? "";
    if (job.startsWith("mine:") || job.startsWith("work:")) return c.getActiveBodyparts(WORK) > 0;
    return false;
  });
  const budget = hasLiveInflow ? graph.energyCapacityAvailable : graph.energyAvailable;

  // Survival heartbeat: if nobody is alive to bring energy, emit one affordable
  // recovery work op right now so the spawn can never lock itself out.
  if (!hasLiveInflow) {
    const recoveryBody = workmanBody(graph.energyAvailable);
    if (recoveryBody) {
      // Pick closest source by real BFS walk cost.
      const nearest = [...graph.sourceNodes].sort(
        (a, b) => edgeDist(graph, spawnNode.id, a.id) - edgeDist(graph, spawnNode.id, b.id)
      )[0];
      const walkSteps = edgeSteps(graph, spawnNode.id, nearest.id);
      const walkDist = edgeDist(graph, spawnNode.id, nearest.id);
      const [hands, recovery] = makeCrewedOp(
        "work",
        graph.roomName,
        {
          spawnNodeId: spawnNode.id,
          sourceNodeId: nearest.id,
          controllerNodeId: ctrlNode.id,
          body: recoveryBody,
          count: 1,
          walk: walkSteps,
          dist: walkDist,
          feedSpawn: graph.rcl !== 1
        },
        { priority: 1000, replaceLead: 0, heartbeat: true }
      );
      ops.push(hands, recovery);
      chains.push(`heartbeat: spawn -> work(${nearest.id}) ~${rateOf(recovery.score, "energy").toFixed(1)} e/t`);
    }
  }

  // With a core link that can forward, every source link fires into it.
  const spawnHasStore = Boolean(
    spawnNode.stores?.some(s => s.structureType === STRUCTURE_STORAGE || s.structureType === STRUCTURE_CONTAINER)
  );
  const spawnCanFeedCtrlLink = Boolean(spawnNode.link && ctrlNode.link && spawnHasStore && budget >= 600);

  // Sort ALL world sources greedily by rate-adjusted efficiency to the hub —
  // zero "home" vs "remote" split and path-independent once reserving is affordable!
  const hubDist = (s: typeof spawnNode): number =>
    Math.min(edgeDist(graph, s.id, spawnNode.id), edgeDist(graph, s.id, ctrlNode.id));
  const estSourceRate = (s: typeof spawnNode): number => {
    const sc = s.controllerNodeId ? graph.nodes[s.controllerNodeId] : undefined;
    if (sc?.owned || budget >= 650) return SOURCE_RATE;
    return s.sourceCapEt ?? 5;
  };
  const orderedSources = [...graph.sourceNodes].sort((a, b) => {
    const ra = estSourceRate(a);
    const rb = estSourceRate(b);
    // Rough efficiency score: e/t divided by (base + distance penalty).
    const ea = ra / (10 + hubDist(a));
    const eb = rb / (10 + hubDist(b));
    return eb - ea;
  });
  const sourcesByCtrl = new Map<string, number>();
  for (const s of orderedSources) {
    if (s.controllerNodeId) {
      sourcesByCtrl.set(s.controllerNodeId, (sourcesByCtrl.get(s.controllerNodeId) ?? 0) + 1);
    }
  }

  // --- Unified route-leg scorer: competes haul(A->B) vs roadHaul(A->B) vs link(A->B) directly! ---
  interface ScoredLeg {
    kind: "haul" | "roadHaul" | "link";
    fromId: string;
    toId: string;
    outputEt: number;
    bodyCostEt: number;
    spawnPartsEt: number;
    cpuPerTick: number;
    netEt: number;
    count: number;
    body: BodyShape;
    arrivalTtl?: number;
    deliveryTicks?: number;
    linkRange?: number;
    flow: number;
    dist: number;
    walk: number;
    tiles: number;
  }

  const scoreEnergyLeg = (
    fromNode: typeof spawnNode,
    toNode: typeof spawnNode,
    flowEt: number,
    maxSpawnLeft: number,
    allowLink: boolean,
    fromSpawnSteps: number
  ): ScoredLeg | null => {
    if (flowEt <= 0.1) return null;
    const edge = fromNode.edges[toNode.id];
    const dist = Math.max(1, edge?.dist ?? 20);
    // Account for real round-trip turnaround ticks (1 withdraw + 1 deposit = +1 each way).
    const effDist = dist + 1;
    let best: ScoredLeg | null = null;

    // Candidate 1: haul(from -> to) using real terrain-BFS distance
    const hBody = haulerBodyFor(flowEt, effDist, budget, false, false);
    if (hBody) {
      const hSpawn = scoreSpawn(hBody, fromSpawnSteps);
      const hScore = scoreHaul(hBody, effDist, hSpawn.arrivalTtl ?? 0, flowEt);
      if (hScore.ok && hScore.outputEt > 0) {
        const count = Math.max(1, Math.ceil(flowEt / hScore.outputEt));
        const outputEt = Math.min(flowEt, count * hScore.outputEt);
        const bodyCostEt = count * hScore.consumes.energyEt;
        const spawnPartsEt = count * hScore.consumes.spawnPartsEt;
        const netEt = outputEt - bodyCostEt;
        if (netEt > 0 && spawnPartsEt <= maxSpawnLeft) {
          best = {
            kind: "haul",
            flow: flowEt,
            dist: effDist,
            walk: fromSpawnSteps,
            tiles: 0,
            fromId: fromNode.id,
            toId: toNode.id,
            outputEt,
            bodyCostEt,
            spawnPartsEt,
            cpuPerTick: count * hScore.consumes.cpuPerTick,
            netEt,
            count,
            body: hBody,
            arrivalTtl: hSpawn.arrivalTtl,
            deliveryTicks: hSpawn.deliveryTicks
          };
        }
      }
    }

    // Candidate 2: roadHaul(from -> to) — own score & requirement (paved corridor + 2C:1M)!
    if (edge?.roaded) {
      const rBody = haulerBodyFor(flowEt, effDist, budget, true, false);
      if (rBody) {
        const rSpawn = scoreSpawn(rBody, fromSpawnSteps);
        const rScore = scoreRoadHaul(rBody, effDist, rSpawn.arrivalTtl ?? 0, flowEt, true, edge.steps);
        if (rScore.ok && rScore.outputEt > 0) {
          const count = Math.max(1, Math.ceil(flowEt / rScore.outputEt));
          const outputEt = Math.min(flowEt, count * rScore.outputEt);
          const bodyCostEt = count * rScore.consumes.energyEt;
          const spawnPartsEt = count * rScore.consumes.spawnPartsEt;
          const netEt = outputEt - bodyCostEt;
          const cand: ScoredLeg = {
            kind: "roadHaul",
            flow: flowEt,
            dist: effDist,
            walk: fromSpawnSteps,
            tiles: edge.steps,
            fromId: fromNode.id,
            toId: toNode.id,
            outputEt,
            bodyCostEt,
            spawnPartsEt,
            cpuPerTick: count * rScore.consumes.cpuPerTick,
            netEt,
            count,
            body: rBody,
            arrivalTtl: rSpawn.arrivalTtl,
            deliveryTicks: rSpawn.deliveryTicks
          };
          if (
            netEt > 0 &&
            spawnPartsEt <= maxSpawnLeft &&
            (!best ||
              cand.netEt > best.netEt + 0.05 ||
              (Math.abs(cand.netEt - best.netEt) <= 0.1 && cand.spawnPartsEt < best.spawnPartsEt - 0.0005))
          ) {
            best = cand;
          }
        }
      }
    }

    // Candidate 2: link(from -> to) if standing links exist on both nodes
    if (allowLink && fromNode.link && toNode.link && budget >= 600) {
      const linkRange = Math.max(
        1,
        Math.max(Math.abs(fromNode.link.pos.x - toNode.link.pos.x), Math.abs(fromNode.link.pos.y - toNode.link.pos.y))
      );
      const lScore = scoreLink(flowEt, linkRange);
      if (lScore.ok && lScore.outputEt > 0) {
        const cand: ScoredLeg = {
          kind: "link",
          flow: flowEt,
          dist: 0,
          walk: 0,
          tiles: 0,
          fromId: fromNode.id,
          toId: toNode.id,
          outputEt: lScore.outputEt,
          bodyCostEt: 0, // 3% link loss is already baked into outputEt!
          spawnPartsEt: 0,
          cpuPerTick: lScore.consumes.cpuPerTick,
          netEt: lScore.outputEt,
          count: 1,
          body: { work: 0, carry: 0, move: 0 },
          linkRange
        };
        if (
          !best ||
          cand.netEt > best.netEt + 0.01 ||
          (Math.abs(cand.netEt - best.netEt) <= 0.01 && cand.cpuPerTick < best.cpuPerTick)
        ) {
          best = cand;
        }
      }
    }

    return best;
  };

  // Helper to evaluate a complete source chain targeting `destNode` (spawn or ctrl).
  const evalSourceChain = (
    src: typeof spawnNode,
    destNode: typeof spawnNode,
    walkSteps: number,
    maxSpawnLeft: number,
    allowLink: boolean,
    sourceRate: number
  ): {
    mineBody: BodyShape;
    minersWanted: number;
    minedRate: number;
    mSpawn: ReturnType<typeof scoreSpawn>;
    mScore: ReturnType<typeof scoreMine>;
    leg: ScoredLeg;
    totalSpawn: number;
    totalBodyCost: number;
    netEt: number;
  } | null => {
    const linkPossible = allowLink && Boolean(src.link && destNode.link && budget >= 600);
    const tryModes = linkPossible ? [true, false] : [false];
    let best: {
      mineBody: BodyShape;
      minersWanted: number;
      minedRate: number;
      mSpawn: ReturnType<typeof scoreSpawn>;
      mScore: ReturnType<typeof scoreMine>;
      leg: ScoredLeg;
      totalSpawn: number;
      totalBodyCost: number;
      netEt: number;
    } | null = null;

    for (const withLinkMiner of tryModes) {
      const hasContainer = src.stores?.some(st => st.structureType === STRUCTURE_CONTAINER);
      const mBody: BodyShape | null = withLinkMiner
        ? { work: 5, carry: 1, move: 1 }
        : !hasContainer && budget >= 300 && budget < 550
        ? { work: 2, carry: 1, move: 1 }
        : minerBody(budget);
      if (!mBody) continue;
      const mSpawn = scoreSpawn(mBody, walkSteps);
      const mScore = scoreMine(mBody, mSpawn.arrivalTtl ?? 0, sourceRate);
      if (!mScore.ok || mScore.outputEt <= 0) continue;
      const minersWanted =
        withLinkMiner || graph.rcl === 1 ? 1 : Math.min(src.spots, Math.ceil(sourceRate / mScore.outputEt));
      const minedRate = Math.min(sourceRate, minersWanted * mScore.outputEt);
      const mSpawnTotal = minersWanted * mScore.consumes.spawnPartsEt;
      if (mSpawnTotal >= maxSpawnLeft) continue;

      const leg = scoreEnergyLeg(src, destNode, minedRate, maxSpawnLeft - mSpawnTotal, withLinkMiner, walkSteps);
      if (!leg) continue;
      // Only keep the 5W1C miner mode when the leg actually chose the link.
      if (withLinkMiner && leg.kind !== "link") continue;

      const totalSpawn = mSpawnTotal + leg.spawnPartsEt;
      const totalBodyCost = minersWanted * mScore.consumes.energyEt + leg.bodyCostEt;
      // Score downstream hop & receiver tender using the REAL op scorers (zero shadow formulas!).
      let downstreamCost = 0;
      if (destNode.id === spawnNode.id) {
        if (leg.kind === "link") {
          const tBody = haulerBodyFor(sourceRate, 2, Math.min(budget, 400), false, false);
          if (tBody) {
            const tSpawn = scoreSpawn(tBody, 1);
            downstreamCost += scoreHaul(tBody, 2, tSpawn.arrivalTtl ?? 0, leg.outputEt).consumes.energyEt;
          }
        }
        const hopDist = Math.max(1, edgeDist(graph, spawnNode.id, ctrlNode.id));
        if (hopDist >= 4) {
          const bridgeLeg = scoreEnergyLeg(spawnNode, ctrlNode, leg.outputEt, Infinity, spawnCanFeedCtrlLink, 0);
          if (bridgeLeg) downstreamCost += bridgeLeg.bodyCostEt;
        }
      }
      const netEt = leg.outputEt - totalBodyCost - downstreamCost;

      if (!best || netEt > best.netEt + 0.01) {
        best = { mineBody: mBody, minersWanted, minedRate, mSpawn, mScore, leg, totalSpawn, totalBodyCost, netEt };
      }
    }
    return best;
  };

  // Pre-estimate marginal upgrader spawn parts per net CP/t so large worlds
  // (e.g. 36 sources on 1 spawn) stop admitting sources BEFORE starving upgraders!
  const estUpBody = upgraderBody(budget);
  const upSpawnPerEt =
    estUpBody && estUpBody.work > 0 ? (estUpBody.work + estUpBody.carry + estUpBody.move) / (estUpBody.work * 1475) : 0;
  let reservedUpSpawn = 0;

  // Decide once per unowned controller node whether reserving doubles its sources profitably.
  const reserveDecision = new Map<
    string,
    { body: OpsBodyShape; score: ReturnType<typeof scoreReserve>; walkSteps: number; ctrl: typeof spawnNode }
  >();
  const reserveEmitted = new Set<string>();
  const resBody: OpsBodyShape | null =
    budget >= 1300
      ? { work: 0, carry: 0, move: 2, claim: 2 }
      : budget >= 650
      ? { work: 0, carry: 0, move: 1, claim: 1 }
      : null;
  if (resBody) {
    for (const cNode of graph.controllerNodes) {
      if (cNode.owned) continue;
      const nSrc = sourcesByCtrl.get(cNode.id) ?? 0;
      if (nSrc <= 0) continue;
      const wSteps = edgeSteps(graph, spawnNode.id, cNode.id);
      const rScore = scoreReserve(resBody, wSteps, nSrc);
      if (rScore.ok) {
        reserveDecision.set(cNode.id, { body: resBody, score: rScore, walkSteps: wSteps, ctrl: cNode });
      }
    }
  }

  let totalMinedEt = 0;
  let spawnDeliveredEt = 0;
  let directCtrlEt = 0;
  let totalBodyEnergyEt = 0;

  // --- Evaluate & fund source chains across ALL world sources equally! ---
  for (let sIdx = 0; sIdx < orderedSources.length; sIdx++) {
    // At RCL1 (only 200 CP to unlock extensions), opening extra sources drains
    // spawn energy needed for the 200 CP sprint to RCL2.
    if (graph.rcl === 1 && sIdx > 0) break;
    const src = orderedSources[sIdx];
    const dist = Math.max(1, edgeDist(graph, src.id, spawnNode.id));
    const walkSteps = edgeSteps(graph, spawnNode.id, src.id);
    const srcCtrl = src.controllerNodeId ? graph.nodes[src.controllerNodeId] : undefined;
    const resPlan = srcCtrl && !srcCtrl.owned ? reserveDecision.get(srcCtrl.id) : undefined;
    const sourceRate = srcCtrl?.owned || resPlan ? SOURCE_RATE : src.sourceCapEt ?? SOURCE_RATE;
    const resExtraSpawn =
      resPlan && srcCtrl && !reserveEmitted.has(srcCtrl.id) ? resPlan.score.consumes.spawnPartsEt : 0;
    const maxSpawnLeft = Math.max(0, spawnCapPartsEt - spawnUsed - reservedUpSpawn - resExtraSpawn);
    if (maxSpawnLeft <= 0.005) continue;

    // Prioritize spawn-feeding until spawn has enough inflow for ALL body costs,
    // active construction, and wave headroom (never starve spawn/build!).
    const viaSpawn = evalSourceChain(src, spawnNode, walkSteps, maxSpawnLeft, true, sourceRate);
    const spawnReserveTarget = totalBodyEnergyEt + (graph.openSites.length > 0 ? 14 : 6);
    const hasLinkToCtrl = Boolean(src.link && ctrlNode.link && !spawnNode.link && budget >= 600);
    const allowDirectCtrl = (sIdx > 0 && spawnDeliveredEt > spawnReserveTarget) || hasLinkToCtrl;
    const viaCore = Boolean(src.link && spawnNode.post) && spawnCanFeedCtrlLink;
    const viaCtrl =
      allowDirectCtrl && !viaCore ? evalSourceChain(src, ctrlNode, walkSteps, maxSpawnLeft, true, sourceRate) : null;

    const chosen =
      viaCtrl && (!viaSpawn || viaCtrl.netEt > viaSpawn.netEt + 0.01)
        ? { chain: viaCtrl, dest: ctrlNode }
        : viaSpawn
        ? { chain: viaSpawn, dest: spawnNode }
        : null;

    // Compete against a single fused workman!
    const wBody = workmanBody(budget);
    const wSpawn = wBody ? scoreSpawn(wBody, walkSteps) : null;
    const wScore = wBody && wSpawn ? scoreWork(wBody, dist, wSpawn.arrivalTtl ?? 0) : null;
    const specializedWins =
      chosen !== null &&
      chosen.chain.leg.outputEt - chosen.chain.totalBodyCost > 0 &&
      (!wScore ||
        (chosen.chain.leg.outputEt - chosen.chain.totalBodyCost) / Math.max(chosen.chain.totalSpawn, 0.01) >=
          wScore.value / Math.max(wScore.consumes.spawnPartsEt, 0.01));

    if (chosen && specializedWins) {
      const { chain, dest } = chosen;
      // Reserve marginal upgrader spawn share before admitting another source!
      const netForUp = Math.max(0, chain.leg.outputEt - chain.totalBodyCost);
      const extraUpSpawn = netForUp * upSpawnPerEt;
      if (sIdx > 0 && spawnUsed + reservedUpSpawn + resExtraSpawn + chain.totalSpawn + extraUpSpawn > spawnCapPartsEt) {
        continue;
      }

      // Emit the shared reserve op for this source's unowned controller (if winning!).
      if (resPlan && srcCtrl && !reserveEmitted.has(srcCtrl.id)) {
        reserveEmitted.add(srcCtrl.id);
        const remTicks = srcCtrl.reservedUntil ? srcCtrl.reservedUntil - graph.tick : 0;
        const targetRes = remTicks >= 3500 ? 0 : 1;
        ops.push(
          ...makeCrewedOp(
            "reserve",
            graph.roomName,
            {
              spawnNodeId: spawnNode.id,
              controllerNodeId: srcCtrl.id,
              body: resPlan.body,
              count: targetRes,
              walk: resPlan.walkSteps,
              sources: sourcesByCtrl.get(srcCtrl.id) ?? 0
            },
            {
              priority: 380,
              replaceLead: (resPlan.score.arrivalTtl ? 600 - resPlan.score.arrivalTtl : resPlan.walkSteps) + 15
            }
          )
        );
        spawnUsed += resPlan.score.consumes.spawnPartsEt;
        totalBodyEnergyEt += resPlan.score.consumes.energyEt;
        chains.push(
          `reserve(${srcCtrl.room}): ${resPlan.body.claim ?? 1}C bank=${Math.max(0, remTicks)}t target=${targetRes} (+${
            resPlan.score.outputEt
          } e/t for ${resPlan.score.consumes.energyEt.toFixed(1)} e/t)`
        );
      }

      const [miners, mine] = makeCrewedOp(
        "mine",
        graph.roomName,
        {
          spawnNodeId: spawnNode.id,
          sourceNodeId: src.id,
          body: chain.mineBody,
          count: chain.minersWanted,
          walk: walkSteps,
          sourceRate
        },
        { priority: 500 - sIdx * 10, replaceLead: (chain.mSpawn.deliveryTicks ?? 0) + (budget >= 550 ? 35 : 10) }
      );
      ops.push(miners, mine);
      const mined = flowOf(mine.score, "energy");

      const srcTag = src.room === graph.roomName ? `src${sIdx}` : `src${sIdx}@${src.room}`;
      if (chain.leg.kind === "link") {
        ops.push(
          makeOp(
            "link",
            graph.roomName,
            { supply: mined, toNodeId: dest.id, range: chain.leg.linkRange ?? 1 },
            { priority: 450 - sIdx * 10, replaceLead: 0 }
          )
        );
        chains.push(
          `${srcTag}(WIRE): 1xM(5W1C) -> link(r=${chain.leg.linkRange})->${dest.kind} => ${chain.leg.outputEt.toFixed(
            1
          )} e/t net ${(chain.leg.outputEt - chain.totalBodyCost).toFixed(1)}`
        );
      } else {
        const legKind = chain.leg.kind;
        ops.push(
          ...makeHaul(
            legKind,
            graph.roomName,
            {
              spawnNodeId: spawnNode.id,
              supply: mined,
              toNodeId: dest.id,
              body: chain.leg.body,
              count: chain.leg.count,
              walk: chain.leg.walk,
              dist: chain.leg.dist
            },
            chain.leg.tiles,
            { priority: 400 - sIdx * 10, replaceLead: (chain.leg.deliveryTicks ?? 0) + 10 }
          )
        );
        const legTag =
          legKind === "roadHaul"
            ? `${chain.leg.count}xRH(${chain.leg.body.carry}C:${chain.leg.body.move}M`
            : `${chain.leg.count}xH(${chain.leg.body.carry}C`;
        chains.push(
          `${srcTag}: ${chain.minersWanted}xM(${chain.mineBody.work}W) -> ${legTag} @ d=${edgeDist(
            graph,
            src.id,
            dest.id
          ).toFixed(0)})->${dest.kind} => ${chain.leg.outputEt.toFixed(1)} e/t net ${(
            chain.leg.outputEt - chain.totalBodyCost
          ).toFixed(1)}`
        );
      }

      spawnUsed += chain.totalSpawn;
      reservedUpSpawn += extraUpSpawn;
      totalMinedEt += chain.minedRate;
      if (dest.id === ctrlNode.id) directCtrlEt += chain.leg.outputEt;
      else spawnDeliveredEt += chain.leg.outputEt;
      totalBodyEnergyEt += chain.totalBodyCost;
      continue;
    }

    // If specialized didn't fit or didn't beat work, fall back to workmen on this source
    // (still respecting reservedUpSpawn so we never steal spawn from upgraders!).
    if (wBody && wSpawn && wScore && wScore.ok) {
      const wanted = Math.min(2, src.spots);
      const needParts = wanted * wScore.consumes.spawnPartsEt;
      if (spawnUsed + reservedUpSpawn + needParts <= spawnCapPartsEt) {
        ops.push(
          ...makeCrewedOp(
            "work",
            graph.roomName,
            {
              spawnNodeId: spawnNode.id,
              sourceNodeId: src.id,
              controllerNodeId: ctrlNode.id,
              body: wBody,
              count: wanted,
              walk: walkSteps,
              dist,
              feedSpawn: graph.rcl !== 1
            },
            { priority: 300 - sIdx * 10, replaceLead: (wSpawn.deliveryTicks ?? 0) + 10 }
          )
        );
        spawnUsed += needParts;
        totalMinedEt += wanted * wScore.outputEt;
        chains.push(
          `src${sIdx}: ${wanted}xWork(${wBody.work}W${wBody.carry}C) => ${(wanted * wScore.outputEt).toFixed(1)} e/t`
        );
      }
    }
  }

  // --- Mid-path link relays ("link abuse"): redirect converging cross-room haulers
  //     into a standing free-standing relay link near the home border exit, then
  //     teleport straight to ctrlNode.link (or spawnNode.link) in one hop! ---
  if (graph.relayNodes.length > 0 && budget >= 600) {
    const homeRoom = Game.rooms[graph.roomName];
    const relayFlow = new Map<string, { relay: typeof spawnNode; dest: typeof spawnNode; flowEt: number }>();
    if (homeRoom) {
      for (const [at, op] of ops.entries()) {
        if (!isHaulLike(op)) continue;
        const fromN = graph.nodes[op.inputs.supply.at];
        const destN = graph.nodes[op.inputs.toNodeId];
        if (!fromN || !destN || fromN.room === graph.roomName || destN.room !== graph.roomName) continue;
        if (!destN.link || (destN.id !== ctrlNode.id && destN.id !== spawnNode.id)) continue;
        const exitDir = homeRoom.findExitTo(fromN.room);
        if (exitDir === ERR_NO_PATH || exitDir === ERR_INVALID_ARGS) continue;
        const exitTile = findClosestExitTile(homeRoom, exitDir, destN.x, destN.y);
        if (!exitTile) continue;
        const directCheb = Math.max(Math.abs(exitTile.x - destN.x), Math.abs(exitTile.y - destN.y));
        let bestRelay: typeof spawnNode | null = null;
        let bestRelayD = directCheb - 6; // require >= 6 home tiles saved (12 round-trip!)
        for (const rn of graph.relayNodes) {
          if (!rn.link) continue;
          const dExit = Math.max(Math.abs(exitTile.x - rn.x), Math.abs(exitTile.y - rn.y));
          if (dExit <= bestRelayD) {
            bestRelay = rn;
            bestRelayD = dExit;
          }
        }
        if (bestRelay) {
          // Shorter trip: the fleet and its promise are rescored, never relabelled.
          const dist = Math.max(1, edgeDist(graph, fromN.id, bestRelay.id)) + 1;
          const each = haulRate(op.inputs.crew.body.carry, dist);
          const { crew, ...route } = op.inputs;
          const count = Math.max(1, Math.min(crew.rate, Math.ceil(route.supply.rate / Math.max(each, 0.01))));
          const [rehired, moved] = makeHaul(
            op.kind,
            graph.roomName,
            {
              ...route,
              toNodeId: bestRelay.id,
              dist,
              count,
              body: crew.body,
              walk: crew.walk,
              spawnNodeId: crew.spawnNodeId
            },
            op.kind === "roadHaul" ? edgeSteps(graph, fromN.id, bestRelay.id) : 0,
            { priority: op.priority, replaceLead: op.replaceLead }
          );
          ops[ops.findIndex(o => o.id === `spawn:${op.id}`)] = rehired;
          ops[at] = moved;
          const prev = relayFlow.get(bestRelay.id);
          if (prev) prev.flowEt += rateOf(moved.score, "energy");
          else relayFlow.set(bestRelay.id, { relay: bestRelay, dest: destN, flowEt: rateOf(moved.score, "energy") });
          chains.push(
            `relay(${fromN.room}): ${fromN.id.slice(-4)} -> relay(${bestRelay.x},${bestRelay.y}) -> ${
              destN.kind
            } (saved ${directCheb - bestRelayD}t/leg)`
          );
        }
      }
      for (const { relay, dest, flowEt } of relayFlow.values()) {
        if (!relay.link || !dest.link) continue;
        const linkRange = Math.max(
          1,
          Math.max(Math.abs(relay.link.pos.x - dest.link.pos.x), Math.abs(relay.link.pos.y - dest.link.pos.y))
        );
        const lScore = scoreLink(flowEt, linkRange);
        if (lScore.ok && lScore.outputEt > 0) {
          ops.push(
            makeOp(
              "link",
              graph.roomName,
              { supply: flow("energy", relay.id, flowEt), toNodeId: dest.id, range: linkRange },
              { priority: 440, replaceLead: 0 }
            )
          );
        }
      }
    }
  }

  // If any link terminates at spawnNode.link, OR if spawnNode.link can feed ctrlNode.link
  // from storage/container, hire one compact hub keeper (reusing haul!) to drain incoming
  // links by default and feed controllerLink on demand.
  const spawnLinkIncoming = ops.some(o => o.kind === "link" && o.inputs.toNodeId === spawnNode.id);
  if (spawnLinkIncoming || spawnCanFeedCtrlLink) {
    // A post next to spawn, core link and bank gets a teller: no MOVE, born onto
    // the post, and small enough to buy from spawn regen alone. It fills only the
    // spawn; extensions need their own filler.
    const tBody = spawnNode.post
      ? { work: 0, carry: 6, move: 0 }
      : spawnCanFeedCtrlLink && budget >= 600
      ? { work: 0, carry: 8, move: 4 }
      : spawnCanFeedCtrlLink && budget >= 300
      ? { work: 0, carry: 4, move: 2 }
      : haulerBodyFor(SOURCE_RATE, 2, Math.min(budget, 400), false, false);
    if (tBody) {
      const tSpawn = scoreSpawn(tBody, spawnNode.post ? 0 : 1);
      const tScore = scoreHaul(tBody, 2, tSpawn.arrivalTtl ?? 0, SOURCE_RATE);
      ops.push(
        ...makeCrewedOp(
          "haul",
          graph.roomName,
          {
            spawnNodeId: spawnNode.id,
            supply: flow("energy", spawnNode.id, SOURCE_RATE),
            toNodeId: spawnNode.id,
            body: tBody,
            count: 1,
            walk: spawnNode.post ? 0 : 1,
            dist: 2
          },
          // The successor cannot leave the spawn until the post is free.
          { priority: 460, replaceLead: (tSpawn.deliveryTicks ?? 0) + (spawnNode.post ? 2 : 10) }
        )
      );
      spawnUsed += tScore.consumes.spawnPartsEt;
      totalBodyEnergyEt += tScore.consumes.energyEt;
      chains.push(`${spawnNode.post ? "teller" : "tender"}: 1xH(${tBody.carry}C) spawn.link <-> bank`);
    }
  }

  // --- Extension filler: worth hiring once the first five extensions stand and energy reaches the bank ---
  const feedsBank = ops.some(o => toNodeOf(o) === spawnNode.id);
  const fBody = fillerBody(budget, graph.energyCapacityAvailable);
  const keeperFills = !spawnNode.post && (spawnLinkIncoming || spawnCanFeedCtrlLink);
  if (fBody && !keeperFills && hasLiveInflow && feedsBank && graph.extensionCount >= FILLER_MIN_EXTENSIONS) {
    const fSpawn = scoreSpawn(fBody, 1);
    const fScore = scoreHaul(fBody, FILLER_TRIP, fSpawn.arrivalTtl ?? 0, Math.max(1, totalBodyEnergyEt));
    ops.push(
      ...makeCrewedOp(
        "fill",
        graph.roomName,
        {
          spawnNodeId: spawnNode.id,
          supply: flow("energy", spawnNode.id, Math.max(1, totalBodyEnergyEt)),
          body: fBody,
          count: 1,
          walk: 1,
          dist: FILLER_TRIP
        },
        { priority: 480, replaceLead: (fSpawn.deliveryTicks ?? 0) + 10 }
      )
    );
    spawnUsed += fScore.consumes.spawnPartsEt;
    totalBodyEnergyEt += fScore.consumes.energyEt;
    chains.push(`filler: 1xF(${fBody.carry}C) bank -> sacs`);
  }

  // --- Terminal sink: bridge spawnResidualEt -> ctrlNode AND combine with directCtrlEt! ---
  const spawnResidualEt = Math.max(0, spawnDeliveredEt - totalBodyEnergyEt);
  const ctrlDist = Math.max(1, edgeDist(graph, spawnNode.id, ctrlNode.id));
  const ctrlSteps = edgeSteps(graph, spawnNode.id, ctrlNode.id);
  const uBody: BodyShape | null = upgraderBody(budget);
  const rclUpgradeCap = graph.rcl === 8 ? 15 : Infinity;
  let expectedCpEt = 0;

  if (uBody && (spawnResidualEt > 0.5 || directCtrlEt > 0.5)) {
    const spareSpawn = Math.max(0, spawnCapPartsEt - spawnUsed);
    const maxPhysSpawn = Math.max(0, (spawnNode.spawns?.length ?? 1) * SPAWN_RATE - spawnUsed);

    // Count actually staffed energy delivery to spawn and directly to ctrl so we
    // never over-spawn idle sinks during ramp-up.
    let staffedSpawnDeliveredEt = 0;
    let staffedDirectCtrlEt = 0;
    const staffed = staffedInflow(graph, ops);
    for (const op of ops) {
      if (toNodeOf(op) === spawnNode.id && fromNodeOf(op) !== spawnNode.id)
        staffedSpawnDeliveredEt += staffed.get(op.id) ?? 0;
      else if (toNodeOf(op) === ctrlNode.id) staffedDirectCtrlEt += staffed.get(op.id) ?? 0;
    }

    const uSpawnDirect = scoreSpawn(uBody, ctrlSteps);
    const singleDirect = scoreUpgrade(uBody, ctrlDist, uSpawnDirect.arrivalTtl ?? 0, 100);
    const singleParked = scoreUpgrade(uBody, 0, uSpawnDirect.arrivalTtl ?? 0, 100);

    // Evaluate bridging spawnResidualEt -> ctrlNode via haul(spawn->ctrl).
    // (When directCtrlEt > 0, upgraders MUST stay parked at ctrlNode!)
    let bridgeHaulLeg: ScoredLeg | null = null;
    let bridgeNet = -Infinity;
    if (spawnResidualEt > 0.5 && (ctrlDist >= 4 || directCtrlEt > 0.5)) {
      const allowBridgeLink = spawnCanFeedCtrlLink && (Boolean(spawnNode.post) || !spawnLinkIncoming);
      const leg = scoreEnergyLeg(spawnNode, ctrlNode, spawnResidualEt, spareSpawn, allowBridgeLink, 0);
      if (leg && singleParked.ok && singleParked.cpEt > 0) {
        const availAtCtrl = Math.min(rclUpgradeCap, directCtrlEt + Math.max(0, leg.outputEt - leg.bodyCostEt));
        const upMaxBySpawn = Math.floor(
          Math.max(0, spareSpawn - leg.spawnPartsEt) / Math.max(singleParked.consumes.spawnPartsEt, 0.001)
        );
        const upWanted = Math.max(1, Math.min(Math.ceil(availAtCtrl / singleParked.cpEt), Math.max(1, upMaxBySpawn)));
        const upBodyCost = upWanted * (singleParked.consumes.energyEt - singleParked.cpEt);
        bridgeHaulLeg = leg;
        bridgeNet = Math.min(availAtCtrl, upWanted * singleParked.cpEt) - upBodyCost;
      }
    }

    // Compare against direct-walk upgraders ONLY when nothing is delivered directly to ctrl.
    let directNet = -Infinity;
    let direct: ReturnType<typeof planUpgraders> = null;
    let directCp = 0;
    if (directCtrlEt <= 0.5 && singleDirect.ok && singleDirect.cpEt > 0) {
      const cappedRes = Math.min(rclUpgradeCap, spawnResidualEt);
      const directMaxBySpawn = Math.floor(spareSpawn / Math.max(singleDirect.consumes.spawnPartsEt, 0.001));
      const best = planUpgraders(
        cappedRes,
        budget,
        ctrlDist,
        uSpawnDirect.arrivalTtl ?? 0,
        Math.max(1, directMaxBySpawn)
      );
      if (best) {
        direct = best;
        directCp = Math.min(cappedRes, best.count * best.each.cpEt);
        directNet = directCp - best.count * (best.each.consumes.energyEt - best.each.cpEt);
      }
    }

    const useBridge = bridgeHaulLeg !== null && (directCtrlEt > 0.5 || bridgeNet > directNet);

    if ((useBridge || directCtrlEt > 0.5) && singleParked.ok && singleParked.cpEt > 0) {
      let bridgedEt = 0;
      let usedByBridgeSpawn = 0;
      if (useBridge && bridgeHaulLeg) {
        if (bridgeHaulLeg.kind === "link") {
          ops.push(
            makeOp(
              "link",
              graph.roomName,
              {
                supply: flow("energy", spawnNode.id, bridgeHaulLeg.flow),
                toNodeId: ctrlNode.id,
                range: bridgeHaulLeg.linkRange ?? 1
              },
              { priority: 200, replaceLead: 0 }
            )
          );
          bridgedEt = bridgeHaulLeg.outputEt;
          chains.push(`bridge(WIRE): link(r=${bridgeHaulLeg.linkRange}) -> ctrl => ${bridgedEt.toFixed(1)} e/t`);
        } else {
          const chKind = bridgeHaulLeg.kind === "roadHaul" ? "roadHaul" : "haul";
          const maxChByStaffed = Math.ceil(
            Math.max(staffedSpawnDeliveredEt, bridgeHaulLeg.outputEt / bridgeHaulLeg.count) /
              Math.max(bridgeHaulLeg.outputEt / bridgeHaulLeg.count, 0.1)
          );
          const chTarget = graph.rcl === 1 ? 1 : Math.max(1, Math.min(bridgeHaulLeg.count, maxChByStaffed));
          const chOut = Math.min(spawnResidualEt, chTarget * (bridgeHaulLeg.outputEt / bridgeHaulLeg.count));
          const chSpawn = chTarget * (bridgeHaulLeg.spawnPartsEt / bridgeHaulLeg.count);
          if (chSpawn <= maxPhysSpawn) {
            ops.push(
              ...makeHaul(
                chKind,
                graph.roomName,
                {
                  spawnNodeId: spawnNode.id,
                  supply: flow("energy", spawnNode.id, spawnResidualEt),
                  toNodeId: ctrlNode.id,
                  body: bridgeHaulLeg.body,
                  count: chTarget,
                  walk: bridgeHaulLeg.walk,
                  dist: bridgeHaulLeg.dist
                },
                bridgeHaulLeg.tiles,
                { priority: 200, replaceLead: (bridgeHaulLeg.deliveryTicks ?? 0) + 10 }
              )
            );
            bridgedEt = Math.max(0, chOut - chTarget * (bridgeHaulLeg.bodyCostEt / bridgeHaulLeg.count));
            usedByBridgeSpawn = chSpawn;
            spawnUsed += chSpawn;
            chains.push(
              `bridge: ${chTarget}xH(${bridgeHaulLeg.body.carry}C @ d=${ctrlDist.toFixed(
                0
              )}) -> ctrl => ${chOut.toFixed(1)} e/t`
            );
          }
        }
      }

      const combinedCtrlEt = Math.min(rclUpgradeCap, directCtrlEt + bridgedEt);
      const staffedCtrlTotalEt = Math.min(
        rclUpgradeCap,
        staffedDirectCtrlEt +
          (useBridge && bridgeHaulLeg ? Math.max(0, Math.min(staffedSpawnDeliveredEt, bridgedEt)) : 0)
      );
      const upMaxBySpawn = Math.floor(
        Math.max(0, spareSpawn - usedByBridgeSpawn) / Math.max(singleParked.consumes.spawnPartsEt, 0.001)
      );
      const best = planUpgraders(combinedCtrlEt, budget, 0, uSpawnDirect.arrivalTtl ?? 0, Math.max(1, upMaxBySpawn));
      const fitBody = best?.body ?? uBody;
      const fit = best?.each ?? singleParked;
      const upMaxByStaffed = Math.max(1, Math.ceil(Math.max(staffedCtrlTotalEt, fit.cpEt) / fit.cpEt));
      const upTarget = graph.rcl === 1 ? 1 : Math.min(best?.count ?? 1, upMaxByStaffed);
      const cpRate = Math.min(combinedCtrlEt, upTarget * fit.cpEt);
      const upSpawnLoad = upTarget * fit.consumes.spawnPartsEt;

      if (upSpawnLoad <= Math.max(0, maxPhysSpawn - usedByBridgeSpawn)) {
        ops.push(
          ...makeCrewedOp(
            "upgrade",
            graph.roomName,
            {
              spawnNodeId: spawnNode.id,
              supply: flow("energy", ctrlNode.id, combinedCtrlEt),
              controllerNodeId: ctrlNode.id,
              body: fitBody,
              count: upTarget,
              walk: ctrlSteps,
              dist: 0,
              eachCap: best ? combinedCtrlEt / best.count : 100
            },
            { priority: 100, replaceLead: (uSpawnDirect.deliveryTicks ?? 0) + 10 }
          )
        );
        spawnUsed += upSpawnLoad;
        expectedCpEt = cpRate;
        chains.push(
          `sink(parked): ${upTarget}xU(${fitBody.work}W${fitBody.carry}C @ ctrl) => ${cpRate.toFixed(1)} cp/t`
        );
      }
    } else if (direct) {
      const { body: dBody, each } = direct;
      const cappedRes = Math.min(rclUpgradeCap, spawnResidualEt);
      const maxByStaffed = Math.ceil(Math.max(staffedSpawnDeliveredEt, each.cpEt) / each.cpEt);
      const wanted = graph.rcl === 1 ? 1 : Math.max(1, Math.min(direct.count, maxByStaffed));
      const cpRate = Math.min(cappedRes, wanted * each.cpEt);
      const uSpawnLoad = wanted * each.consumes.spawnPartsEt;
      if (uSpawnLoad <= maxPhysSpawn) {
        ops.push(
          ...makeCrewedOp(
            "upgrade",
            graph.roomName,
            {
              spawnNodeId: spawnNode.id,
              supply: flow("energy", spawnNode.id, cappedRes),
              controllerNodeId: ctrlNode.id,
              body: dBody,
              count: wanted,
              walk: ctrlSteps,
              dist: ctrlDist,
              eachCap: cappedRes / direct.count
            },
            { priority: 100, replaceLead: (uSpawnDirect.deliveryTicks ?? 0) + 10 }
          )
        );
        spawnUsed += uSpawnLoad;
        expectedCpEt = cpRate;
        chains.push(
          `sink: ${wanted}xU(${dBody.work}W${dBody.carry}C @ d=${ctrlDist.toFixed(0)}) => ${cpRate.toFixed(1)} cp/t`
        );
      }
    }
  }

  const residualEnergyEt = Math.max(0, spawnResidualEt + directCtrlEt);

  // --- Capital formation: brute-force placed extensions & containers ---
  let placeSite: PlaceSiteOrder | undefined;
  const hasStaffedSource = ops.some(
    op => isHaulLike(op) && op.priority >= 300 && countOpStaff(graph.creeps, op.id, op.replaceLead) > 0
  );
  const extCap = CONTROLLER_STRUCTURES.extension[graph.rcl] ?? 0;

  if (graph.rcl >= 2 && hasStaffedSource && residualEnergyEt > 0.5) {
    const placement = computeRoomPlacement(graph);
    let activeSite = graph.openSites[0] ?? null;

    if (!activeSite) {
      const planned = new Set(placement.extensions.map(e => e.x * 50 + e.y));
      // 1. Extensions up to RCL cap (each unlocks bigger miners/haulers/upgraders!).
      if (graph.extensionCount < extCap) {
        for (const spot of placement.extensions) {
          if (graph.occupiedPositions.has(spot.x * 50 + spot.y)) continue;
          placeSite = spot;
          break;
        }
      }
      // 1b. Core bank: a container on the future storage tile.
      const storageCap = CONTROLLER_STRUCTURES.storage[graph.rcl] ?? 0;
      const bank = placement.storage;
      if (!placeSite && storageCap === 0 && bank && !graph.containerPositions.has(bank.x * 50 + bank.y)) {
        placeSite = { ...bank, structureType: STRUCTURE_CONTAINER };
      }
      // 2. Source containers (eliminate ground pile decay completely — skip if source already has a container or link!).
      if (!placeSite) {
        for (const src of orderedSources) {
          if (src.room !== graph.roomName || src.link) continue;
          const hasContainer = src.stores?.some(st => st.structureType === STRUCTURE_CONTAINER);
          if (hasContainer) continue;
          const spot = placement.sourceContainers[src.id];
          if (spot && !graph.containerPositions.has(spot.x * 50 + spot.y)) {
            placeSite = spot;
            break;
          }
        }
      }
      // 3. Controller container (buffer surplus cleanly at the controller — skip if already has one or a link!).
      if (!placeSite && placement.controllerContainer && !ctrlNode.link) {
        const hasCtrlContainer = ctrlNode.stores?.some(st => st.structureType === STRUCTURE_CONTAINER);
        const spot = placement.controllerContainer;
        if (!hasCtrlContainer && !graph.containerPositions.has(spot.x * 50 + spot.y)) {
          placeSite = spot;
        }
      }
      // 3a. Links (RCL 5+): controllerLink first, then farthest home sourceLink so 5W1C1M miners
      //     teleport ~9.7 e/t straight to the controller with zero tender creep!
      const linkCap = CONTROLLER_STRUCTURES.link[graph.rcl] ?? 0;
      if (!placeSite && graph.linkCount < linkCap) {
        if (placement.controllerLink && !ctrlNode.link) {
          const spot = placement.controllerLink;
          if (!graph.occupiedPositions.has(spot.x * 50 + spot.y)) {
            placeSite = spot;
          }
        }
        if (!placeSite && (ctrlNode.link || spawnNode.link)) {
          const homeRoomObj = Game.rooms[graph.roomName];
          const relayLegs: RelayCandidateLeg[] = [];
          if (homeRoomObj) {
            const exitCache = new Map<string, RoomPosition | null>();
            for (const op of ops) {
              if (!isHaulLike(op)) continue;
              const fromN = graph.nodes[op.inputs.supply.at];
              const destN = graph.nodes[op.inputs.toNodeId];
              if (!fromN || !destN || !destN.link) continue;
              if (destN.id !== ctrlNode.id && destN.id !== spawnNode.id) continue;
              let entryX = fromN.x;
              let entryY = fromN.y;
              if (fromN.room !== graph.roomName) {
                let exitTile = exitCache.get(fromN.room);
                if (exitTile === undefined) {
                  const dir = homeRoomObj.findExitTo(fromN.room);
                  exitTile =
                    dir === ERR_NO_PATH || dir === ERR_INVALID_ARGS
                      ? null
                      : findClosestExitTile(homeRoomObj, dir, destN.x, destN.y);
                  exitCache.set(fromN.room, exitTile);
                }
                if (!exitTile) continue;
                entryX = exitTile.x;
                entryY = exitTile.y;
              }
              relayLegs.push({
                entryX,
                entryY,
                destId: destN.id,
                destX: destN.x,
                destY: destN.y,
                destLinkX: destN.link.pos.x,
                destLinkY: destN.link.pos.y,
                flowEt: rateOf(op.score, "energy")
              });
            }
          }
          const bestRelay = computeBestRelaySpot(graph, relayLegs);
          // Only pick a relay link over a home sourceLink when its net e/t saved
          // clears the single-source link baseline (~0.25 e/t net).
          if (bestRelay && bestRelay.score > 0.25 && !planned.has(bestRelay.x * 50 + bestRelay.y)) {
            placeSite = bestRelay;
          }
        }
        if (!placeSite) {
          const homeSourcesByDist = graph.sourceNodes
            .filter(s => s.room === graph.roomName && !s.link && placement.sourceLinks[s.id])
            .sort((a, b) => (b.edges[spawnNode.id]?.dist ?? 0) - (a.edges[spawnNode.id]?.dist ?? 0));
          for (const src of homeSourcesByDist) {
            const spot = placement.sourceLinks[src.id];
            if (spot && !graph.occupiedPositions.has(spot.x * 50 + spot.y)) {
              placeSite = spot;
              break;
            }
          }
        }
        if (!placeSite && placement.spawnLink && !spawnNode.link) {
          const spot = placement.spawnLink;
          if (!graph.occupiedPositions.has(spot.x * 50 + spot.y)) {
            placeSite = spot;
          }
        }
      }
      // 3b. Storage (RCL 4+, placed after the RCL's links so 5,000p links pay back before 30,000p storage).
      if (!placeSite && storageCap > 0 && !graph.hasStorage && bank) {
        const k = bank.x * 50 + bank.y;
        if (!graph.occupiedPositions.has(k) || graph.containerPositions.has(k)) placeSite = bank;
      }
      // 4. Road paving on active haul corridors to unlock roadHaul (2C:1M):
      //    swamp tiles FIRST (3x energy win, 5x speedup), then plain tiles (-25% spawn parts!).
      if (!placeSite && budget >= 550) {
        const terrain = Game.map.getRoomTerrain(graph.roomName);
        const coreTiles = new Set<number>();
        for (const t of [placement.storage, placement.spawnLink, placement.tellerPost, placement.terminal]) {
          if (t) coreTiles.add(t.x * 50 + t.y);
        }
        const haulCorridors = ops
          .filter((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.supply.at !== o.inputs.toNodeId)
          .sort((a, b) => rateOf(b.score, "energy") - rateOf(a.score, "energy"));
        let bestPlain: PlaceSiteOrder | undefined;
        for (const h of haulCorridors) {
          const fromN = graph.nodes[h.inputs.supply.at];
          const toN = graph.nodes[h.inputs.toNodeId];
          if (!fromN || !toN || fromN.room !== graph.roomName || toN.room !== graph.roomName) continue;
          let cx = fromN.x;
          let cy = fromN.y;
          const maxSteps = Math.max(Math.abs(toN.x - fromN.x), Math.abs(toN.y - fromN.y));
          for (let step = 1; step < maxSteps; step++) {
            cx += Math.sign(toN.x - cx);
            cy += Math.sign(toN.y - cy);
            if (Math.max(Math.abs(cx - toN.x), Math.abs(cy - toN.y)) <= 1) break;
            const posKey = cx * 50 + cy;
            if (
              graph.roadPositions.has(posKey) ||
              graph.occupiedPositions.has(posKey) ||
              planned.has(posKey) ||
              coreTiles.has(posKey)
            )
              continue;
            const t = terrain.get(cx, cy);
            if (t === TERRAIN_MASK_WALL) continue;
            if (t === TERRAIN_MASK_SWAMP) {
              placeSite = {
                structureType: STRUCTURE_ROAD,
                x: cx,
                y: cy,
                forNodeId: fromN.id,
                score: 50 + rateOf(h.score, "energy")
              };
              break;
            }
            if (!bestPlain) {
              bestPlain = {
                structureType: STRUCTURE_ROAD,
                x: cx,
                y: cy,
                forNodeId: fromN.id,
                score: 10 + rateOf(h.score, "energy")
              };
            }
          }
          if (placeSite) break;
        }
        if (!placeSite && bestPlain) placeSite = bestPlain;
        // Cross-room swamp paving on visible remote haul corridors (3x energy win, 5x speedup).
        if (!placeSite) {
          for (const h of haulCorridors) {
            const fromN = graph.nodes[h.inputs.supply.at];
            if (!fromN || fromN.room === graph.roomName) continue;
            const remoteRoom = Game.rooms[fromN.room];
            if (!remoteRoom || remoteRoom.find(FIND_MY_CONSTRUCTION_SITES).length > 0) continue;
            const rTerrain = Game.map.getRoomTerrain(fromN.room);
            const exitDir = remoteRoom.findExitTo(graph.roomName);
            if (exitDir === ERR_NO_PATH || exitDir === ERR_INVALID_ARGS) continue;
            const exitTile = new RoomPosition(fromN.x, fromN.y, fromN.room).findClosestByRange(exitDir);
            if (!exitTile) continue;
            let cx = fromN.x;
            let cy = fromN.y;
            const maxSteps = Math.max(Math.abs(exitTile.x - fromN.x), Math.abs(exitTile.y - fromN.y));
            for (let step = 1; step < maxSteps; step++) {
              cx += Math.sign(exitTile.x - cx);
              cy += Math.sign(exitTile.y - cy);
              if (cx <= 0 || cx >= 49 || cy <= 0 || cy >= 49) break;
              if (rTerrain.get(cx, cy) !== TERRAIN_MASK_SWAMP) continue;
              const structs = remoteRoom.lookForAt(LOOK_STRUCTURES, cx, cy);
              if (structs.some(s => s.structureType === STRUCTURE_ROAD)) continue;
              placeSite = {
                structureType: STRUCTURE_ROAD,
                x: cx,
                y: cy,
                forNodeId: fromN.id,
                score: 45 + rateOf(h.score, "energy"),
                room: fromN.room
              };
              break;
            }
            if (placeSite) break;
          }
        }
      }
    }

    if (activeSite) {
      const distToSpawn = Math.max(
        1,
        Math.max(Math.abs(activeSite.pos.x - spawnNode.x), Math.abs(activeSite.pos.y - spawnNode.y))
      );
      const distToCtrl = Math.max(
        1,
        Math.max(Math.abs(activeSite.pos.x - ctrlNode.x), Math.abs(activeSite.pos.y - ctrlNode.y))
      );
      const useCtrlSupply = distToCtrl < distToSpawn && (ctrlNode.bufferedEnergy >= 100 || directCtrlEt > 5);
      const buildFromNode = useCtrlSupply ? ctrlNode : spawnNode;
      const siteDist = useCtrlSupply ? distToCtrl : distToSpawn;
      const bCandidates: BodyShape[] = [];
      const baseB = builderBody(budget);
      if (baseB) bCandidates.push(baseB);
      // Balanced fast-walking builders: 1:1 MOVE so fatigue doesn't stall short/mid builds.
      for (let w = 1; w <= 5; w++) {
        for (let c = 1; c <= 6; c++) {
          const m = Math.ceil((w + c) * 0.5);
          const cost = w * 100 + c * 50 + m * 50;
          if (cost <= budget && w + c + m <= 50) {
            bCandidates.push({ work: w, carry: c, move: m });
          }
          const mFast = w + c;
          const costFast = w * 100 + c * 50 + mFast * 50;
          if (costFast <= budget && w + c + mFast <= 50) {
            bCandidates.push({ work: w, carry: c, move: mFast });
          }
        }
      }
      let bBody: BodyShape | null = null;
      let bSpawn: ReturnType<typeof scoreSpawn> | null = null;
      let bScore: ReturnType<typeof scoreBuild> | null = null;
      for (const cand of bCandidates) {
        const sp = scoreSpawn(cand, siteDist);
        const sc = scoreBuild(cand, siteDist, sp.arrivalTtl ?? 0, residualEnergyEt);
        if (!sc.ok) continue;
        if (!bScore || sc.outputEt > bScore.outputEt + 0.05) {
          bBody = cand;
          bSpawn = sp;
          bScore = sc;
        }
      }
      if (bBody && bSpawn && bScore) {
        const isColonyCapex =
          activeSite.structureType === STRUCTURE_EXTENSION ||
          activeSite.structureType === STRUCTURE_CONTAINER ||
          activeSite.structureType === STRUCTURE_LINK;
        const maxPhysSpawn = Math.max(0, (spawnNode.spawns?.length ?? 1) * SPAWN_RATE - spawnUsed);
        const capexSpawnLimit = isColonyCapex
          ? Math.max(maxPhysSpawn, (spawnNode.spawns?.length ?? 1) * SPAWN_RATE * 0.5)
          : maxPhysSpawn;
        const remProg = Math.max(0, activeSite.progressTotal - activeSite.progress);
        const bySite = Math.max(1, Math.ceil(remProg / 2000));
        const byRate = Math.max(1, Math.ceil(Math.min(20, residualEnergyEt * 0.5) / Math.max(bScore.outputEt, 1)));
        const bTarget = isColonyCapex
          ? Math.min(
              3,
              Math.max(byRate, bySite >= 2 ? 2 : 1),
              Math.max(1, Math.floor(capexSpawnLimit / Math.max(bScore.consumes.spawnPartsEt, 0.001)))
            )
          : 1;
        if (bScore.ok && bTarget * bScore.consumes.spawnPartsEt <= capexSpawnLimit) {
          ops.push(
            ...makeCrewedOp(
              "build",
              graph.roomName,
              {
                spawnNodeId: spawnNode.id,
                supply: flow("energy", buildFromNode.id, residualEnergyEt),
                siteId: activeSite.id,
                body: bBody,
                count: bTarget,
                walk: siteDist,
                dist: siteDist
              },
              { priority: 220, replaceLead: (bSpawn.deliveryTicks ?? 0) + 10 }
            )
          );
          spawnUsed += bTarget * bScore.consumes.spawnPartsEt;
          chains.push(
            `build: ${bTarget}xB(${bBody.work}W${bBody.carry}C) -> ${activeSite.structureType}@(${activeSite.pos.x},${
              activeSite.pos.y
            }) ~${(bTarget * bScore.outputEt).toFixed(1)} p/t`
          );
        }
      }
    } else if (placeSite) {
      chains.push(
        `site: ${placeSite.structureType}@(${placeSite.x},${placeSite.y}) score=${placeSite.score.toFixed(1)}`
      );
    }
  }

  // --- Lightweight road repair op (only when damaged roads exist!) ---
  if (hasStaffedSource && residualEnergyEt > 0.5 && graph.damagedRoads.length > 0) {
    const worst = graph.damagedRoads[0];
    const urgent = worst.hits < worst.hitsMax * 0.3;
    const hasActiveBuild = ops.some(o => o.kind === "build");
    if (!hasActiveBuild || urgent) {
      const rBody: BodyShape = budget >= 500 ? { work: 2, carry: 2, move: 4 } : { work: 1, carry: 2, move: 2 };
      const rDist = Math.max(1, Math.max(Math.abs(worst.pos.x - spawnNode.x), Math.abs(worst.pos.y - spawnNode.y)));
      const rSpawn = scoreSpawn(rBody, rDist);
      const rScore = scoreRepair(rBody, rDist, rSpawn.arrivalTtl ?? 0, residualEnergyEt);
      const maxPhysSpawn = Math.max(0, (spawnNode.spawns?.length ?? 1) * SPAWN_RATE - spawnUsed);
      if (rScore.ok && rScore.consumes.spawnPartsEt <= maxPhysSpawn) {
        ops.push(
          ...makeCrewedOp(
            "repair",
            graph.roomName,
            {
              spawnNodeId: spawnNode.id,
              supply: flow("energy", spawnNode.id, residualEnergyEt),
              body: rBody,
              count: 1,
              walk: rDist,
              dist: rDist
            },
            { priority: urgent ? 230 : 120, replaceLead: (rSpawn.deliveryTicks ?? 0) + 10 }
          )
        );
        spawnUsed += rScore.consumes.spawnPartsEt;
        chains.push(
          `repair: 1xR(${rBody.work}W${rBody.carry}C) ${graph.damagedRoads.length} roads (worst ${Math.round(
            (worst.hits / worst.hitsMax) * 100
          )}%)`
        );
      }
    }
  }

  ops.push(...carriedWorkers(graph, ops));

  // Add any cp from fallback work ops.
  for (const op of ops) {
    if (op.kind === "work") expectedCpEt += rateOf(op.score, "control");
  }

  const expectedCpuPerTick = ops.reduce((s, o) => s + o.score.cpuPerBody * o.target, 0);

  return {
    tick: graph.tick,
    room: graph.roomName,
    ops,
    placeSite,
    chains,
    expectedCpEt,
    expectedMinedEt: totalMinedEt,
    expectedSpawnLoad: spawnUsed,
    expectedCpuPerTick
  };
}

/** Pick the single next spawn order using one headcount and chain-first priority:
 *   1. Heartbeat (emergency recovery)
 *   2. First body (have === 0) of each op in priority order so a complete
 *      mine -> haul -> upgrade chain turns on immediately instead of buying
 *      6 miners with 0 haulers waiting on +1 e/t spawn regen.
 *   3. Remaining bodies in priority order (mines, then hauls, then upgraders). */
export function nextSpawnOrder(graph: NodeGraph, plan: OpPlan): Op | null {
  const incomplete = plan.ops
    .filter(op => op.kind !== "link" && op.kind !== "spawn")
    .map(op => ({
      op,
      have: countOpStaff(
        graph.creeps,
        op.id,
        op.replaceLead,
        op.kind === "upgrade" ? Math.ceil(op.body.work * 0.75) : 0,
        op.kind === "mine" ? op.body.carry : 0
      )
    }))
    .filter(x => x.have < x.op.target);

  if (incomplete.length === 0) return null;

  // Heartbeat always wins unconditionally.
  const hb = incomplete.find(x => x.op.heartbeat);
  if (hb && opsBodyCost(hb.op.body) <= graph.energyAvailable) return hb.op;

  const isCtrlHaul = (op: Op): boolean => isHaulLike(op) && op.priority === 200;
  const isSpawnFeed = (op: Op): boolean =>
    isHaulLike(op) &&
    op.inputs.toNodeId === graph.spawnNode?.id &&
    op.inputs.supply.at !== graph.spawnNode?.id &&
    !isCtrlHaul(op);
  const isPrimaryFeedMine = (op: Op): boolean => op.kind === "mine" && op.priority === 500;
  const isPrimaryFeedHaul = (op: Op): boolean =>
    (isSpawnFeed(op) && op.priority === 400) ||
    (isHaulLike(op) && op.inputs.supply.at === graph.spawnNode?.id && op.inputs.toNodeId === graph.spawnNode?.id);

  // Chain index derived directly from priority (0 for src0, 1 for src1, ...).
  const chainIdxOf = (op: Op): number => {
    if (op.kind === "mine") return Math.max(0, Math.round((500 - op.priority) / 10));
    if (isHaulLike(op) && !isCtrlHaul(op) && op.inputs.supply.at !== op.inputs.toNodeId) {
      return Math.max(0, Math.round((400 - op.priority) / 10));
    }
    return 999;
  };
  const primaryIncomplete = incomplete.filter(x => isPrimaryFeedMine(x.op) || isPrimaryFeedHaul(x.op));

  // A missing filler comes right after the first miner and hauler.
  const filler = incomplete.find(x => x.op.kind === "fill");
  if (filler && !primaryIncomplete.some(x => x.have === 0)) {
    const cost = opsBodyCost(filler.op.body);
    if (cost <= graph.energyAvailable) return filler.op;
    if (cost <= graph.energyCapacityAvailable) return null;
  }
  const kindRank = (op: Op): number =>
    op.heartbeat
      ? 0
      : op.kind === "mine"
      ? 1
      : op.kind === "reserve"
      ? 2
      : op.kind === "build"
      ? 4
      : isCtrlHaul(op)
      ? 5
      : isHaulLike(op)
      ? 3
      : op.kind === "upgrade"
      ? 6
      : 7;

  // Compute how many haulers match the CURRENT live miners for a source chain
  // (avoids buying 10 haulers for 1 lone 2W miner on far sources like W21N9!).
  const pairedOrder = (a: { op: Op; have: number }, b: { op: Op; have: number }): number => {
    const aSrc = chainIdxOf(a.op);
    const bSrc = chainIdxOf(b.op);
    if (aSrc !== bSrc) return aSrc - bSrc;
    // Within one source chain, ensure at least 1 miner before any hauler, then
    // keep hauls matched to active miner fraction (ceil(mineFrac * haulTarget)).
    const af = a.have / a.op.target;
    const bf = b.have / b.op.target;
    if (a.op.kind === "mine" && isHaulLike(b.op)) {
      if (a.have === 0) return -1;
      if (b.have === 0) return 1;
      return af <= bf + 0.05 ? -1 : 1;
    }
    if (b.op.kind === "mine" && isHaulLike(a.op)) {
      if (b.have === 0) return 1;
      if (a.have === 0) return -1;
      return bf <= af + 0.05 ? 1 : -1;
    }
    return kindRank(a.op) - kindRank(b.op);
  };

  // Measure currently staffed energy inflow (from hauls/links) vs outflow (upgrade + build)
  // so we turn mined energy into CP and extensions instead of opening 10 more sources while
  // energy decays on the ground!
  let staffedInEt = 0;
  let staffedOutEt = 0;
  let staffedBridgeEt = 0;
  let staffedSpawnInEt = 0;
  let staffedDirectCtrlEt = 0;
  let staffedUpEt = 0;
  const inflow = staffedInflow(graph, plan.ops);
  // Energy into a relay is counted once, on the wire that carries it on.
  const relays = new Set(graph.relayNodes.map(n => n.id));
  for (const op of plan.ops) {
    const rate = inflow.get(op.id) ?? 0;
    if (op.kind === "upgrade" || op.kind === "build") {
      const have = countOpStaff(
        graph.creeps,
        op.id,
        op.replaceLead,
        op.kind === "upgrade" ? Math.ceil(op.body.work * 0.75) : 0
      );
      const full = rateOf(op.score, op.kind === "upgrade" ? "control" : "progress");
      const out = Math.min(full, (have * full) / Math.max(1, op.target));
      staffedOutEt += out;
      if (op.kind === "upgrade") staffedUpEt += out;
    } else if (isCtrlHaul(op)) {
      staffedBridgeEt += rate;
    } else if (fromNodeOf(op) !== toNodeOf(op) && !relays.has(toNodeOf(op) ?? "")) {
      staffedInEt += rate;
      if (toNodeOf(op) === graph.spawnNode?.id) staffedSpawnInEt += rate;
      if (toNodeOf(op) === graph.controllerNode?.id) staffedDirectCtrlEt += rate;
    }
  }
  const needMoreBridge = staffedSpawnInEt > 8 && staffedBridgeEt < Math.max(0, staffedSpawnInEt - 8) * 0.85;
  const needMoreSink = staffedInEt > 8 && staffedOutEt < Math.max(0, staffedInEt - 8) * 0.75;
  // Energy delivered straight to ctrlNode CANNOT be used by build — keep upgraders matched
  // to it so it turns into CP instead of decaying on the ground!
  const needDirectCtrlUp = staffedDirectCtrlEt > staffedUpEt + 6;

  let pickList = incomplete;
  if (primaryIncomplete.length > 0) {
    // 1. Saturate src0 -> spawn completely first (snowball engine!).
    pickList = primaryIncomplete.sort(pairedOrder);
  } else {
    // 2. Keep active build + bridge + first upgrader + active reserve ops alive.
    const mustHave = incomplete.filter(
      x =>
        x.have === 0 &&
        (x.op.kind === "build" || isCtrlHaul(x.op) || x.op.kind === "upgrade" || x.op.kind === "reserve")
    );
    if (mustHave.length > 0) {
      pickList = mustHave.sort((a, b) => kindRank(a.op) - kindRank(b.op));
    } else {
      // 3. Match upgraders to energy already arriving DIRECTLY at ctrlNode,
      //    and keep active build ops staffed fast (never trickled!) ahead of extra sinks.
      const buildIncomplete = incomplete.filter(x => x.op.kind === "build");
      const directUpIncomplete = needDirectCtrlUp ? incomplete.filter(x => x.op.kind === "upgrade") : [];
      if (directUpIncomplete.length > 0) {
        pickList = directUpIncomplete;
      } else if (buildIncomplete.length > 0) {
        pickList = buildIncomplete;
      } else {
        const sinkIncomplete = incomplete.filter(
          x => (needMoreBridge && isCtrlHaul(x.op)) || (needMoreSink && x.op.kind === "upgrade")
        );
        if (sinkIncomplete.length > 0) {
          // 4. Scale bridge / upgrade to absorb energy already arriving BEFORE opening more sources!
          pickList = sinkIncomplete.sort((a, b) => kindRank(a.op) - kindRank(b.op));
        } else {
          // 5. Expand outward ONE complete source chain at a time (src1, src2, ..., srcN),
          //    then scale remaining bridge/upgrade!
          pickList = incomplete.sort((a, b) => {
            const tier = (op: Op): number => {
              const ci = chainIdxOf(op);
              if (ci < 999) return ci;
              if (op.kind === "reserve") return 50;
              if (isCtrlHaul(op)) return 1000;
              if (op.kind === "upgrade") return 1100;
              return 1200;
            };
            const ta = tier(a.op);
            const tb = tier(b.op);
            if (ta !== tb) return ta - tb;
            if (ta < 999) return pairedOrder(a, b);
            return b.op.priority - a.op.priority;
          });
        }
      }
    }
  }

  for (const { op } of pickList) {
    const cost = opsBodyCost(op.body);
    if (cost <= graph.energyAvailable) return op;
    if (op.kind === "mine" || op.kind === "reserve" || (isHaulLike(op) && !isCtrlHaul(op)) || op.heartbeat) {
      if (cost <= graph.energyCapacityAvailable) return null;
    }
  }
  return null;
}

export function describeOpPlan(plan: OpPlan): string {
  const spawnPct = (plan.expectedSpawnLoad / SPAWN_RATE) * 100;
  return (
    `[ops] t${plan.tick} ${plan.room} plan ${plan.expectedCpEt.toFixed(2)} cp/t | ` +
    `mine ${plan.expectedMinedEt.toFixed(2)} e/t | spawn ${spawnPct.toFixed(0)}% | ` +
    `cpu ~${plan.expectedCpuPerTick.toFixed(2)} | ${plan.chains.join(" ; ")}`
  );
}

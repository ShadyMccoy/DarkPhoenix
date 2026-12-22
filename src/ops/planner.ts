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
import { SOURCE_RATE, SPAWN_RATE, bodyCost } from "../primitives";
import { BodyShape, builderBody, haulerBodyFor, minerBody, upgraderBody, workmanBody } from "../sizing";
import { scoreBuild, scoreHaul, scoreLink, scoreMine, scoreSpawn, scoreUpgrade, scoreWork } from "./ops";
import { computeRoomPlacement } from "./placement";
import { NodeGraph, OpInstance, OpPlan, PlaceSiteOrder } from "./types";

/** Leave 15% average spawn headroom so TTL expiry clusters catch back up
 * naturally instead of spiraling. */
const SPAWN_HEADROOM = 0.85;

function edgeDist(graph: NodeGraph, fromId: string, toId: string): number {
  const from = graph.nodes[fromId];
  return from?.edges[toId]?.dist ?? 20;
}

function edgeSteps(graph: NodeGraph, fromId: string, toId: string): number {
  const from = graph.nodes[fromId];
  return from?.edges[toId]?.steps ?? 20;
}

/** Count creeps assigned to `opId` that are NOT about to expire (one headcount!).
 * If `minWork` is given, undersized orphan/heartbeat creeps still help run the
 * op without permanently blocking the real body from spawning. */
export function countOpStaff(creeps: Creep[], opId: string, replaceLead: number, minWork = 0): number {
  let n = 0;
  for (const c of creeps) {
    if (c.memory.job !== opId) continue;
    if (minWork > 0 && !c.spawning && c.getActiveBodyparts(WORK) < minWork) continue;
    // Spawning creeps count by construction (no double-buy).
    if (c.spawning || (c.ticksToLive ?? 0) > replaceLead) n++;
  }
  return n;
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
  const ops: OpInstance[] = [];
  const chains: string[] = [];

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
      const sp = scoreSpawn(recoveryBody, walkSteps);
      const wk = scoreWork(recoveryBody, walkDist, sp.arrivalTtl ?? 0);
      ops.push({
        id: `work:${nearest.id}`,
        kind: "work",
        room: graph.roomName,
        inputs: { spawnNodeId: spawnNode.id, sourceNodeId: nearest.id, controllerNodeId: ctrlNode.id },
        body: recoveryBody,
        target: 1,
        priority: 1000,
        replaceLead: 0,
        heartbeat: true,
        prediction: {
          outputEt: wk.outputEt,
          cpEt: wk.cpEt,
          cpuPerTick: wk.consumes.cpuPerTick,
          spawnPartsEt: wk.consumes.spawnPartsEt,
          arrivalTtl: sp.arrivalTtl,
          deliveryTicks: sp.deliveryTicks,
          perBodyOutputEt: wk.outputEt
        }
      });
      chains.push(`heartbeat: spawn -> work(${nearest.id}) ~${wk.outputEt.toFixed(1)} e/t`);
    }
  }

  // Sort sources nearest-first: cheaper TTL & shorter haul win early.
  const orderedSources = [...graph.sourceNodes].sort(
    (a, b) => edgeDist(graph, a.id, spawnNode.id) - edgeDist(graph, b.id, spawnNode.id)
  );

  // --- Unified route-leg scorer: competes haul(A->B) vs link(A->B) directly! ---
  interface ScoredLeg {
    kind: "haul" | "link";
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
    const dist = Math.max(1, edgeDist(graph, fromNode.id, toNode.id));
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

    // Candidate 2: link(from -> to) if standing links exist on both nodes
    if (allowLink && fromNode.link && toNode.link && budget >= 600) {
      const linkRange = Math.max(
        1,
        Math.max(
          Math.abs(fromNode.link.pos.x - toNode.link.pos.x),
          Math.abs(fromNode.link.pos.y - toNode.link.pos.y)
        )
      );
      const lScore = scoreLink(flowEt, linkRange);
      if (lScore.ok && lScore.outputEt > 0) {
        const cand: ScoredLeg = {
          kind: "link",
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
    allowLink: boolean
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
      const mScore = scoreMine(mBody, mSpawn.arrivalTtl ?? 0, SOURCE_RATE);
      if (!mScore.ok || mScore.outputEt <= 0) continue;
      const minersWanted = withLinkMiner
        ? 1
        : Math.min(src.spots, Math.ceil(SOURCE_RATE / mScore.outputEt));
      const minedRate = Math.min(SOURCE_RATE, minersWanted * mScore.outputEt);
      const mSpawnTotal = minersWanted * mScore.consumes.spawnPartsEt;
      if (mSpawnTotal >= maxSpawnLeft) continue;

      const leg = scoreEnergyLeg(
        src,
        destNode,
        minedRate,
        maxSpawnLeft - mSpawnTotal,
        withLinkMiner,
        walkSteps
      );
      if (!leg) continue;
      // Only keep the 5W1C miner mode when the leg actually chose the link.
      if (withLinkMiner && leg.kind !== "link") continue;

      const totalSpawn = mSpawnTotal + leg.spawnPartsEt;
      let totalBodyCost = minersWanted * mScore.consumes.energyEt + leg.bodyCostEt;
      // Score downstream hop & receiver tender using the REAL op scorers (zero shadow formulas!).
      let downstreamCost = 0;
      if (destNode.id === spawnNode.id) {
        if (leg.kind === "link") {
          const tBody = haulerBodyFor(SOURCE_RATE, 2, Math.min(budget, 400), false, false);
          if (tBody) {
            const tSpawn = scoreSpawn(tBody, 1);
            downstreamCost += scoreHaul(tBody, 2, tSpawn.arrivalTtl ?? 0, leg.outputEt).consumes.energyEt;
          }
        }
        const hopDist = Math.max(1, edgeDist(graph, spawnNode.id, ctrlNode.id));
        if (hopDist >= 4) {
          const bridgeLeg = scoreEnergyLeg(spawnNode, ctrlNode, leg.outputEt, Infinity, false, 0);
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

  let totalMinedEt = 0;
  let spawnDeliveredEt = 0;
  let directCtrlEt = 0;
  let totalBodyEnergyEt = 0;

  // --- Evaluate & fund source chains: compete mine->leg(src->spawn) vs mine->leg(src->ctrl) vs work ---
  for (let sIdx = 0; sIdx < orderedSources.length; sIdx++) {
    const src = orderedSources[sIdx];
    const dist = Math.max(1, edgeDist(graph, src.id, spawnNode.id));
    const walkSteps = edgeSteps(graph, spawnNode.id, src.id);
    const maxSpawnLeft = Math.max(0, spawnCapPartsEt - spawnUsed);

    const viaSpawn = evalSourceChain(src, spawnNode, walkSteps, maxSpawnLeft, true);
    // Allow direct src->ctrl bypass once spawn already has enough inflow to fund bodies
    // (guaranteeing the room never sends 100% of energy to controller and starves spawning).
    const allowDirectCtrl = spawnDeliveredEt > totalBodyEnergyEt + 2;
    const viaCtrl = allowDirectCtrl ? evalSourceChain(src, ctrlNode, walkSteps, maxSpawnLeft, true) : null;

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
      const mineId = `mine:${src.id}`;
      ops.push({
        id: mineId,
        kind: "mine",
        room: graph.roomName,
        inputs: { spawnNodeId: spawnNode.id, sourceNodeId: src.id },
        body: chain.mineBody,
        target: chain.minersWanted,
        priority: 500 - sIdx * 10,
        replaceLead: (chain.mSpawn.deliveryTicks ?? 0) + (budget >= 550 ? 35 : 10),
        prediction: {
          outputEt: chain.minedRate,
          cpEt: 0,
          cpuPerTick: chain.mScore.consumes.cpuPerTick,
          spawnPartsEt: chain.minersWanted * chain.mScore.consumes.spawnPartsEt,
          arrivalTtl: chain.mSpawn.arrivalTtl,
          deliveryTicks: chain.mSpawn.deliveryTicks,
          perBodyOutputEt: chain.minedRate / chain.minersWanted
        }
      });

      if (chain.leg.kind === "link") {
        ops.push({
          id: `link:${src.id}->${dest.id}`,
          kind: "link",
          room: graph.roomName,
          inputs: { fromNodeId: src.id, toNodeId: dest.id },
          body: { work: 0, carry: 0, move: 0 },
          target: 1,
          priority: 450 - sIdx * 10,
          replaceLead: 0,
          prediction: {
            outputEt: chain.leg.outputEt,
            cpEt: 0,
            cpuPerTick: chain.leg.cpuPerTick,
            spawnPartsEt: 0,
            perBodyOutputEt: chain.leg.outputEt
          }
        });
        chains.push(
          `src${sIdx}(WIRE): 1xM(5W1C) -> link(r=${chain.leg.linkRange})->${dest.kind} => ${chain.leg.outputEt.toFixed(1)} e/t net ${(chain.leg.outputEt - chain.totalBodyCost).toFixed(1)}`
        );
      } else {
        ops.push({
          id: `haul:${src.id}->${dest.id}`,
          kind: "haul",
          room: graph.roomName,
          inputs: { spawnNodeId: spawnNode.id, fromNodeId: src.id, toNodeId: dest.id },
          body: chain.leg.body,
          target: chain.leg.count,
          priority: 400 - sIdx * 10,
          replaceLead: (chain.leg.deliveryTicks ?? 0) + 10,
          prediction: {
            outputEt: chain.leg.outputEt,
            cpEt: 0,
            cpuPerTick: chain.leg.cpuPerTick / chain.leg.count,
            spawnPartsEt: chain.leg.spawnPartsEt,
            arrivalTtl: chain.leg.arrivalTtl,
            deliveryTicks: chain.leg.deliveryTicks,
            perBodyOutputEt: chain.leg.outputEt / chain.leg.count
          }
        });
        chains.push(
          `src${sIdx}: ${chain.minersWanted}xM(${chain.mineBody.work}W) -> ${chain.leg.count}xH(${chain.leg.body.carry}C @ d=${edgeDist(graph, src.id, dest.id).toFixed(0)})->${dest.kind} => ${chain.leg.outputEt.toFixed(1)} e/t net ${(chain.leg.outputEt - chain.totalBodyCost).toFixed(1)}`
        );
      }

      spawnUsed += chain.totalSpawn;
      totalMinedEt += chain.minedRate;
      if (dest.id === ctrlNode.id) directCtrlEt += chain.leg.outputEt;
      else spawnDeliveredEt += chain.leg.outputEt;
      totalBodyEnergyEt += chain.totalBodyCost;
      continue;
    }

    // If specialized didn't fit or didn't beat work, fall back to workmen on this source.
    if (wBody && wSpawn && wScore && wScore.ok) {
      const wanted = Math.min(2, src.spots);
      const needParts = wanted * wScore.consumes.spawnPartsEt;
      if (spawnUsed + needParts <= spawnCapPartsEt) {
        ops.push({
          id: `work:${src.id}`,
          kind: "work",
          room: graph.roomName,
          inputs: { spawnNodeId: spawnNode.id, sourceNodeId: src.id, controllerNodeId: ctrlNode.id },
          body: wBody,
          target: wanted,
          priority: 300 - sIdx * 10,
          replaceLead: (wSpawn.deliveryTicks ?? 0) + 10,
          prediction: {
            outputEt: wanted * wScore.outputEt,
            cpEt: wanted * wScore.cpEt,
            cpuPerTick: wScore.consumes.cpuPerTick,
            spawnPartsEt: needParts,
            arrivalTtl: wSpawn.arrivalTtl,
            deliveryTicks: wSpawn.deliveryTicks,
            perBodyOutputEt: wScore.outputEt
          }
        });
        spawnUsed += needParts;
        totalMinedEt += wanted * wScore.outputEt;
        chains.push(`src${sIdx}: ${wanted}xWork(${wBody.work}W${wBody.carry}C) => ${(wanted * wScore.outputEt).toFixed(1)} e/t`);
      }
    }
  }

  // If any link terminates at spawnNode.link, hire one compact hub tender
  // (reusing haul!) to unload the receiver link into spawn/extensions & storage.
  const spawnLinkIncoming = ops.some(o => o.kind === "link" && o.inputs.toNodeId === spawnNode.id);
  if (spawnLinkIncoming) {
    const tBody = haulerBodyFor(SOURCE_RATE, 2, Math.min(budget, 400), false, false);
    if (tBody) {
      const tSpawn = scoreSpawn(tBody, 1);
      const tScore = scoreHaul(tBody, 2, tSpawn.arrivalTtl ?? 0, SOURCE_RATE);
      ops.push({
        id: `haul:${spawnNode.id}->${spawnNode.id}`,
        kind: "haul",
        room: graph.roomName,
        inputs: { spawnNodeId: spawnNode.id, fromNodeId: spawnNode.id, toNodeId: spawnNode.id },
        body: tBody,
        target: 1,
        priority: 460,
        replaceLead: (tSpawn.deliveryTicks ?? 0) + 10,
        prediction: {
          outputEt: tScore.outputEt,
          cpEt: 0,
          cpuPerTick: tScore.consumes.cpuPerTick,
          spawnPartsEt: tScore.consumes.spawnPartsEt,
          arrivalTtl: tSpawn.arrivalTtl,
          deliveryTicks: tSpawn.deliveryTicks,
          perBodyOutputEt: tScore.outputEt
        }
      });
      spawnUsed += tScore.consumes.spawnPartsEt;
      totalBodyEnergyEt += tScore.consumes.energyEt;
      chains.push(`tender: 1xH(${tBody.carry}C) spawn.link -> refills/storage`);
    }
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
    for (const op of ops) {
      if (op.kind === "haul" && op.inputs.toNodeId === spawnNode.id && op.inputs.fromNodeId !== spawnNode.id) {
        const liveH = countOpStaff(graph.creeps, op.id, op.replaceLead);
        staffedSpawnDeliveredEt += Math.min(op.prediction.outputEt, liveH * op.prediction.perBodyOutputEt);
      } else if (op.kind === "link" && op.inputs.toNodeId === spawnNode.id) {
        const liveM = countOpStaff(graph.creeps, `mine:${op.inputs.fromNodeId}`, 10);
        if (liveM > 0) staffedSpawnDeliveredEt += op.prediction.outputEt;
      } else if (op.kind === "link" && op.inputs.toNodeId === ctrlNode.id) {
        const liveM = countOpStaff(graph.creeps, `mine:${op.inputs.fromNodeId}`, 10);
        if (liveM > 0) staffedDirectCtrlEt += op.prediction.outputEt;
      } else if (op.kind === "haul" && op.inputs.toNodeId === ctrlNode.id) {
        const liveH = countOpStaff(graph.creeps, op.id, op.replaceLead);
        staffedDirectCtrlEt += Math.min(op.prediction.outputEt, liveH * op.prediction.perBodyOutputEt);
      }
    }

    const uSpawnDirect = scoreSpawn(uBody, ctrlSteps);
    const singleDirect = scoreUpgrade(uBody, ctrlDist, uSpawnDirect.arrivalTtl ?? 0, 100);
    const singleParked = scoreUpgrade(uBody, 0, uSpawnDirect.arrivalTtl ?? 0, 100);

    // Evaluate bridging spawnResidualEt -> ctrlNode via haul(spawn->ctrl).
    // (When directCtrlEt > 0, upgraders MUST stay parked at ctrlNode!)
    let bridgeHaulLeg: ScoredLeg | null = null;
    let bridgeNet = -Infinity;
    if (spawnResidualEt > 0.5 && (ctrlDist >= 4 || directCtrlEt > 0.5)) {
      const leg = scoreEnergyLeg(spawnNode, ctrlNode, spawnResidualEt, spareSpawn, false, 0);
      if (leg && singleParked.ok && singleParked.cpEt > 0) {
        const availAtCtrl = Math.min(rclUpgradeCap, directCtrlEt + Math.max(0, leg.outputEt - leg.bodyCostEt));
        const upMaxBySpawn = Math.floor(Math.max(0, spareSpawn - leg.spawnPartsEt) / Math.max(singleParked.consumes.spawnPartsEt, 0.001));
        const upWanted = Math.max(1, Math.min(Math.ceil(availAtCtrl / singleParked.cpEt), Math.max(1, upMaxBySpawn)));
        const upBodyCost = upWanted * (singleParked.consumes.energyEt - singleParked.cpEt);
        bridgeHaulLeg = leg;
        bridgeNet = Math.min(availAtCtrl, upWanted * singleParked.cpEt) - upBodyCost;
      }
    }

    // Compare against direct-walk upgraders ONLY when nothing is delivered directly to ctrl.
    let directNet = -Infinity;
    let directWanted = 0;
    let directCp = 0;
    if (directCtrlEt <= 0.5 && singleDirect.ok && singleDirect.cpEt > 0) {
      const cappedRes = Math.min(rclUpgradeCap, spawnResidualEt);
      const directMaxBySpawn = Math.floor(spareSpawn / Math.max(singleDirect.consumes.spawnPartsEt, 0.001));
      const directMaxByEnergy = Math.ceil(cappedRes / singleDirect.cpEt);
      directWanted = Math.max(1, Math.min(directMaxByEnergy, Math.max(1, directMaxBySpawn)));
      directCp = Math.min(cappedRes, directWanted * singleDirect.cpEt);
      const directCostEt = directWanted * (singleDirect.consumes.energyEt - singleDirect.cpEt);
      directNet = directCp - directCostEt;
    }

    const useBridge = bridgeHaulLeg !== null && (directCtrlEt > 0.5 || bridgeNet > directNet);

    if ((useBridge || directCtrlEt > 0.5) && singleParked.ok && singleParked.cpEt > 0) {
      let bridgedEt = 0;
      let usedByBridgeSpawn = 0;
      if (useBridge && bridgeHaulLeg) {
        const chId = `haul:${spawnNode.id}->${ctrlNode.id}`;
        const maxChByStaffed = Math.ceil(
          Math.max(staffedSpawnDeliveredEt, bridgeHaulLeg.outputEt / bridgeHaulLeg.count) /
            Math.max(bridgeHaulLeg.outputEt / bridgeHaulLeg.count, 0.1)
        );
        const chTarget = Math.max(1, Math.min(bridgeHaulLeg.count, maxChByStaffed));
        const chOut = Math.min(spawnResidualEt, chTarget * (bridgeHaulLeg.outputEt / bridgeHaulLeg.count));
        const chSpawn = chTarget * (bridgeHaulLeg.spawnPartsEt / bridgeHaulLeg.count);
        if (chSpawn <= maxPhysSpawn) {
          ops.push({
            id: chId,
            kind: "haul",
            room: graph.roomName,
            inputs: { spawnNodeId: spawnNode.id, fromNodeId: spawnNode.id, toNodeId: ctrlNode.id },
            body: bridgeHaulLeg.body,
            target: chTarget,
            priority: 200,
            replaceLead: (bridgeHaulLeg.deliveryTicks ?? 0) + 10,
            prediction: {
              outputEt: chOut,
              cpEt: 0,
              cpuPerTick: bridgeHaulLeg.cpuPerTick / bridgeHaulLeg.count,
              spawnPartsEt: chSpawn,
              arrivalTtl: bridgeHaulLeg.arrivalTtl,
              deliveryTicks: bridgeHaulLeg.deliveryTicks,
              perBodyOutputEt: bridgeHaulLeg.outputEt / bridgeHaulLeg.count
            }
          });
          bridgedEt = Math.max(0, chOut - chTarget * (bridgeHaulLeg.bodyCostEt / bridgeHaulLeg.count));
          usedByBridgeSpawn = chSpawn;
          spawnUsed += chSpawn;
          chains.push(`bridge: ${chTarget}xH(${bridgeHaulLeg.body.carry}C @ d=${ctrlDist.toFixed(0)}) -> ctrl => ${chOut.toFixed(1)} e/t`);
        }
      }

      const combinedCtrlEt = Math.min(rclUpgradeCap, directCtrlEt + bridgedEt);
      const staffedCtrlTotalEt = Math.min(
        rclUpgradeCap,
        staffedDirectCtrlEt + (useBridge && bridgeHaulLeg ? Math.max(0, Math.min(staffedSpawnDeliveredEt, bridgedEt)) : 0)
      );
      const upMaxBySpawn = Math.floor(
        Math.max(0, spareSpawn - usedByBridgeSpawn) / Math.max(singleParked.consumes.spawnPartsEt, 0.001)
      );
      const upMaxByEnergy = Math.max(1, Math.ceil(combinedCtrlEt / singleParked.cpEt));
      const upMaxByStaffed = Math.max(1, Math.ceil(Math.max(staffedCtrlTotalEt, singleParked.cpEt) / singleParked.cpEt));
      const upTarget = Math.max(1, Math.min(upMaxByEnergy, upMaxByStaffed, Math.max(1, upMaxBySpawn)));
      const cpRate = Math.min(combinedCtrlEt, upTarget * singleParked.cpEt);
      const upSpawnLoad = upTarget * singleParked.consumes.spawnPartsEt;

      if (upSpawnLoad <= Math.max(0, maxPhysSpawn - usedByBridgeSpawn)) {
        ops.push({
          id: `upgrade:${ctrlNode.id}`,
          kind: "upgrade",
          room: graph.roomName,
          inputs: { spawnNodeId: spawnNode.id, fromNodeId: ctrlNode.id, controllerNodeId: ctrlNode.id },
          body: uBody,
          target: upTarget,
          priority: 100,
          replaceLead: (uSpawnDirect.deliveryTicks ?? 0) + 10,
          prediction: {
            outputEt: cpRate,
            cpEt: cpRate,
            cpuPerTick: singleParked.consumes.cpuPerTick,
            spawnPartsEt: upSpawnLoad,
            arrivalTtl: uSpawnDirect.arrivalTtl,
            deliveryTicks: uSpawnDirect.deliveryTicks,
            perBodyOutputEt: singleParked.cpEt
          }
        });
        spawnUsed += upSpawnLoad;
        expectedCpEt = cpRate;
        chains.push(
          `sink(parked): ${upTarget}xU(${uBody.work}W${uBody.carry}C @ ctrl) => ${cpRate.toFixed(1)} cp/t`
        );
      }
    } else if (singleDirect.ok && singleDirect.cpEt > 0) {
      const cappedRes = Math.min(rclUpgradeCap, spawnResidualEt);
      const maxByStaffed = Math.ceil(Math.max(staffedSpawnDeliveredEt, singleDirect.cpEt) / singleDirect.cpEt);
      const wanted = Math.max(1, Math.min(directWanted, maxByStaffed));
      const cpRate = Math.min(cappedRes, wanted * singleDirect.cpEt);
      const uSpawnLoad = wanted * singleDirect.consumes.spawnPartsEt;
      if (uSpawnLoad <= maxPhysSpawn) {
        ops.push({
          id: `upgrade:${ctrlNode.id}`,
          kind: "upgrade",
          room: graph.roomName,
          inputs: { spawnNodeId: spawnNode.id, fromNodeId: spawnNode.id, controllerNodeId: ctrlNode.id },
          body: uBody,
          target: wanted,
          priority: 100,
          replaceLead: (uSpawnDirect.deliveryTicks ?? 0) + 10,
          prediction: {
            outputEt: cpRate,
            cpEt: cpRate,
            cpuPerTick: singleDirect.consumes.cpuPerTick,
            spawnPartsEt: uSpawnLoad,
            arrivalTtl: uSpawnDirect.arrivalTtl,
            deliveryTicks: uSpawnDirect.deliveryTicks,
            perBodyOutputEt: singleDirect.cpEt
          }
        });
        spawnUsed += uSpawnLoad;
        expectedCpEt = cpRate;
        chains.push(`sink: ${wanted}xU(${uBody.work}W${uBody.carry}C @ d=${ctrlDist.toFixed(0)}) => ${cpRate.toFixed(1)} cp/t`);
      }
    }
  }

  const residualEnergyEt = Math.max(0, spawnResidualEt + directCtrlEt);

  // --- Capital formation: brute-force placed extensions & containers ---
  let placeSite: PlaceSiteOrder | undefined;
  const hasStaffedSource = ops.some(
    op => op.kind === "haul" && op.priority >= 300 && countOpStaff(graph.creeps, op.id, op.replaceLead) > 0
  );
  const extCap = CONTROLLER_STRUCTURES.extension[graph.rcl] ?? 0;

  if (hasStaffedSource && residualEnergyEt > 0.5) {
    const placement = computeRoomPlacement(graph);
    let activeSite = graph.openSites[0] ?? null;

    if (!activeSite) {
      // 1. Extensions up to RCL cap (each unlocks bigger miners/haulers/upgraders!).
      if (graph.extensionCount < extCap) {
        for (const spot of placement.extensions) {
          if (graph.occupiedPositions.has(spot.x * 50 + spot.y)) continue;
          placeSite = spot;
          break;
        }
      }
      // 2. Source containers (eliminate ground pile decay completely — skip if source already has a container or link!).
      if (!placeSite) {
        for (const src of orderedSources) {
          if (src.link) continue;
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
    }

    if (activeSite) {
      const bBody = builderBody(budget);
      if (bBody) {
        const siteDist = Math.max(1, Math.max(Math.abs(activeSite.pos.x - spawnNode.x), Math.abs(activeSite.pos.y - spawnNode.y)));
        const bSpawn = scoreSpawn(bBody, siteDist);
        const bScore = scoreBuild(bBody, siteDist, bSpawn.arrivalTtl ?? 0, residualEnergyEt);
        const maxPhysSpawn = Math.max(0, (spawnNode.spawns?.length ?? 1) * SPAWN_RATE - spawnUsed);
        if (bScore.ok && bScore.consumes.spawnPartsEt <= maxPhysSpawn) {
          ops.push({
            id: `build:${activeSite.id}`,
            kind: "build",
            room: graph.roomName,
            inputs: { spawnNodeId: spawnNode.id, fromNodeId: spawnNode.id, siteId: activeSite.id },
            body: bBody,
            target: 1,
            priority: 150,
            replaceLead: (bSpawn.deliveryTicks ?? 0) + 10,
            prediction: {
              outputEt: bScore.outputEt,
              cpEt: 0,
              cpuPerTick: bScore.consumes.cpuPerTick,
              spawnPartsEt: bScore.consumes.spawnPartsEt,
              arrivalTtl: bSpawn.arrivalTtl,
              deliveryTicks: bSpawn.deliveryTicks,
              perBodyOutputEt: bScore.outputEt
            }
          });
          spawnUsed += bScore.consumes.spawnPartsEt;
          chains.push(
            `build: 1xB(${bBody.work}W${bBody.carry}C) -> ${activeSite.structureType}@(${activeSite.pos.x},${activeSite.pos.y}) ~${bScore.outputEt.toFixed(1)} p/t`
          );
        }
      }
    } else if (placeSite) {
      chains.push(`site: ${placeSite.structureType}@(${placeSite.x},${placeSite.y}) score=${placeSite.score.toFixed(1)}`);
    }
  }

  // Add any cp from fallback work ops.
  for (const op of ops) {
    if (op.kind === "work") expectedCpEt += op.prediction.cpEt;
  }

  const expectedCpuPerTick = ops.reduce((s, o) => s + o.prediction.cpuPerTick * o.target, 0);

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
export function nextSpawnOrder(graph: NodeGraph, plan: OpPlan): OpInstance | null {
  const incomplete = plan.ops
    .filter(op => op.kind !== "link")
    .map(op => ({
      op,
      have: countOpStaff(
        graph.creeps,
        op.id,
        op.replaceLead,
        op.kind === "upgrade" ? Math.ceil(op.body.work * 0.75) : 0
      )
    }))
    .filter(x => x.have < x.op.target);

  if (incomplete.length === 0) return null;

  // Heartbeat always wins unconditionally.
  const hb = incomplete.find(x => x.op.heartbeat);
  if (hb && bodyCost(hb.op.body) <= graph.energyAvailable) return hb.op;

  const isCtrlHaul = (op: OpInstance): boolean => op.kind === "haul" && op.priority === 200;
  const isSpawnFeed = (op: OpInstance): boolean =>
    op.kind === "haul" &&
    op.inputs.toNodeId === graph.spawnNode?.id &&
    op.inputs.fromNodeId !== graph.spawnNode?.id &&
    !isCtrlHaul(op);
  const isPrimaryFeedMine = (op: OpInstance): boolean => op.kind === "mine" && op.priority === 500;
  const isPrimaryFeedHaul = (op: OpInstance): boolean =>
    (isSpawnFeed(op) && op.priority === 400) ||
    (op.kind === "haul" && op.inputs.fromNodeId === graph.spawnNode?.id && op.inputs.toNodeId === graph.spawnNode?.id);

  // Check if the primary spawn-feeding source chain is still understaffed.
  // Saturating src0 -> spawn FIRST turns 10 e/t into the spawn immediately,
  // snowballing every other source 3x faster instead of idling on 2.8 e/t!
  const primaryIncomplete = incomplete.filter(x => isPrimaryFeedMine(x.op) || isPrimaryFeedHaul(x.op));
  const kindRank = (op: OpInstance): number =>
    op.heartbeat ? 0 : op.kind === "mine" ? 1 : isCtrlHaul(op) ? 3 : op.kind === "haul" ? 2 : op.kind === "upgrade" ? 4 : 5;

  let pickList = incomplete;
  if (primaryIncomplete.length > 0) {
    // Alternate mine & haul by fill fraction (miners break ties) so we never buy
    // 3 miners with 0 haulers while ramping src0 -> spawn!
    pickList = primaryIncomplete.sort((a, b) => {
      const af = a.have / a.op.target;
      const bf = b.have / b.op.target;
      if (Math.abs(af - bf) > 0.01) return af - bf;
      return kindRank(a.op) - kindRank(b.op);
    });
  } else {
    const cold = incomplete
      .filter(x => x.have === 0)
      .sort((a, b) => {
        const tier = (op: OpInstance): number => {
          if (op.kind === "upgrade" || isCtrlHaul(op)) return 0;
          const base = op.kind === "mine" ? 500 : op.kind === "haul" ? 400 : 300;
          return Math.max(0, base - op.priority);
        };
        const ta = tier(a.op);
        const tb = tier(b.op);
        if (ta !== tb) return ta - tb;
        return kindRank(a.op) - kindRank(b.op);
      });

    if (cold.length > 0) {
      pickList = cold;
    } else {
      // Scale up: ALL miners first (nearest source first), then spawn-feeding hauls,
      // then ctrl-feeding hauls, then bridge/upgrade/build (avoids buying 10 hauls
      // for 1 lone 2W miner when haul target is 13 on a far maze source like W21N9!).
      pickList = incomplete.sort((a, b) => {
        const grp = (op: OpInstance): number =>
          op.kind === "mine" ? 0 : isSpawnFeed(op) ? 1 : op.kind === "haul" && !isCtrlHaul(op) ? 2 : isCtrlHaul(op) ? 3 : op.kind === "upgrade" ? 4 : 5;
        const ga = grp(a.op);
        const gb = grp(b.op);
        if (ga !== gb) return ga - gb;
        if (Math.abs(b.op.priority - a.op.priority) > 0) return b.op.priority - a.op.priority;
        return a.have / a.op.target - b.have / b.op.target;
      });
    }
  }

  for (const { op } of pickList) {
    const cost = bodyCost(op.body);
    if (cost <= graph.energyAvailable) return op;
    // Don't spend saved energy on a lower-priority sink while an inflow op waits.
    if (op.kind === "mine" || (op.kind === "haul" && !isCtrlHaul(op)) || op.heartbeat) {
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

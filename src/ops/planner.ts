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
import { scoreBuild, scoreHaul, scoreMine, scoreSpawn, scoreUpgrade, scoreWork } from "./ops";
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

/** Count creeps assigned to `opId` that are NOT about to expire (one headcount!). */
export function countOpStaff(creeps: Creep[], opId: string, replaceLead: number): number {
  let n = 0;
  for (const c of creeps) {
    if (c.memory.job !== opId) continue;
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

  // Check if any non-spawning energy-producing creep is alive.
  const hasLiveInflow = graph.creeps.some(
    c => !c.spawning && c.room.name === graph.roomName && (c.getActiveBodyparts(WORK) > 0)
  );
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

  let totalMinedEt = 0;
  let totalDeliveredEt = 0;
  let totalBodyEnergyEt = 0;

  // --- Evaluate & fund source chains (mine -> haul) ---
  for (let sIdx = 0; sIdx < orderedSources.length; sIdx++) {
    const src = orderedSources[sIdx];
    const dist = Math.max(1, edgeDist(graph, src.id, spawnNode.id));
    const walkSteps = edgeSteps(graph, spawnNode.id, src.id);

    // Candidate specialized chain: mine(src) -> haul(src -> spawnNode)
    const mBody = minerBody(budget);
    const hBody = haulerBodyFor(SOURCE_RATE, dist, budget, false, false);

    if (mBody && hBody) {
      const mSpawn = scoreSpawn(mBody, walkSteps);
      const mScore = scoreMine(mBody, mSpawn.arrivalTtl ?? 0, SOURCE_RATE);

      // How many miners saturate the source (capped by walkable spots)?
      const minersWanted = Math.min(
        src.spots,
        mScore.outputEt > 0 ? Math.ceil(SOURCE_RATE / mScore.outputEt) : 0
      );
      const minedRate = Math.min(SOURCE_RATE, minersWanted * mScore.outputEt);

      // Size haulers to the actual mined rate (not blindly to 10 e/t!).
      const sizedHaul = haulerBodyFor(minedRate, dist, budget, false, false) ?? hBody;
      const hSpawn = scoreSpawn(sizedHaul, walkSteps);
      const hScore = scoreHaul(sizedHaul, dist, hSpawn.arrivalTtl ?? 0, minedRate);
      const haulersWanted = hScore.outputEt > 0 ? Math.max(1, Math.ceil(minedRate / hScore.outputEt)) : 0;
      const hauledRate = Math.min(minedRate, haulersWanted * hScore.outputEt);

      const chainSpawnParts =
        minersWanted * mScore.consumes.spawnPartsEt + haulersWanted * hScore.consumes.spawnPartsEt;
      const chainBodyCost =
        minersWanted * mScore.consumes.energyEt + haulersWanted * hScore.consumes.energyEt;
      const chainNet = hauledRate - chainBodyCost;

      // Compete directly against a single fused workman!
      const wBody = workmanBody(budget);
      const wSpawn = wBody ? scoreSpawn(wBody, walkSteps) : null;
      const wScore = wBody && wSpawn ? scoreWork(wBody, dist, wSpawn.arrivalTtl ?? 0) : null;
      const specializedWins =
        chainNet > 0 &&
        (!wScore || chainNet / Math.max(chainSpawnParts, 0.01) >= wScore.value / Math.max(wScore.consumes.spawnPartsEt, 0.01));

      if (specializedWins && spawnUsed + chainSpawnParts <= spawnCapPartsEt) {
        const mineId = `mine:${src.id}`;
        const haulId = `haul:${src.id}->${spawnNode.id}`;

        ops.push({
          id: mineId,
          kind: "mine",
          room: graph.roomName,
          inputs: { spawnNodeId: spawnNode.id, sourceNodeId: src.id },
          body: mBody,
          target: minersWanted,
          // Priority 2: mines always outrank haulers & sinks during TTL waves
          priority: 500 - sIdx * 10,
          replaceLead: (mSpawn.deliveryTicks ?? 0) + 10,
          prediction: {
            outputEt: minedRate,
            cpEt: 0,
            cpuPerTick: mScore.consumes.cpuPerTick,
            spawnPartsEt: minersWanted * mScore.consumes.spawnPartsEt,
            arrivalTtl: mSpawn.arrivalTtl,
            deliveryTicks: mSpawn.deliveryTicks,
            perBodyOutputEt: minedRate / minersWanted
          }
        });

        ops.push({
          id: haulId,
          kind: "haul",
          room: graph.roomName,
          inputs: { spawnNodeId: spawnNode.id, fromNodeId: src.id, toNodeId: spawnNode.id },
          body: sizedHaul,
          target: haulersWanted,
          // Priority 3: haulers feeding the spawn/hub outrank upgraders
          priority: 400 - sIdx * 10,
          replaceLead: (hSpawn.deliveryTicks ?? 0) + 10,
          prediction: {
            outputEt: hauledRate,
            cpEt: 0,
            cpuPerTick: hScore.consumes.cpuPerTick,
            spawnPartsEt: haulersWanted * hScore.consumes.spawnPartsEt,
            arrivalTtl: hSpawn.arrivalTtl,
            deliveryTicks: hSpawn.deliveryTicks,
            perBodyOutputEt: hauledRate / haulersWanted
          }
        });

        spawnUsed += chainSpawnParts;
        totalMinedEt += minedRate;
        totalDeliveredEt += hauledRate;
        totalBodyEnergyEt += chainBodyCost;
        chains.push(
          `src${sIdx}: ${minersWanted}xM(${mBody.work}W) -> ${haulersWanted}xH(${sizedHaul.carry}C @ d=${dist}) => ${hauledRate.toFixed(1)} e/t net ${chainNet.toFixed(1)}`
        );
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
  }

  // --- Terminal sink: compete direct-walk upgraders vs haul(spawn->ctrl) + parked upgraders ---
  const residualEnergyEt = Math.max(0, totalDeliveredEt - totalBodyEnergyEt);
  const ctrlDist = Math.max(1, edgeDist(graph, spawnNode.id, ctrlNode.id));
  const ctrlSteps = edgeSteps(graph, spawnNode.id, ctrlNode.id);
  const uBody: BodyShape | null = upgraderBody(budget);
  let expectedCpEt = 0;

  if (uBody && residualEnergyEt > 0.5) {
    const spareSpawn = Math.max(0, spawnCapPartsEt - spawnUsed);
    const maxPhysSpawn = Math.max(0, (spawnNode.spawns?.length ?? 1) * SPAWN_RATE - spawnUsed);

    // Count actually staffed source-haul delivery so we never over-spawn idle sinks.
    let staffedDeliveredEt = 0;
    for (const op of ops) {
      if (op.kind === "haul") {
        const liveH = countOpStaff(graph.creeps, op.id, op.replaceLead);
        staffedDeliveredEt += Math.min(op.prediction.outputEt, liveH * op.prediction.perBodyOutputEt);
      }
    }

    // Option A: direct-walk upgraders (supplyNode = spawnNode)
    const uSpawnDirect = scoreSpawn(uBody, ctrlSteps);
    const singleDirect = scoreUpgrade(uBody, ctrlDist, uSpawnDirect.arrivalTtl ?? 0, 100);
    const directMaxBySpawn =
      singleDirect.consumes.spawnPartsEt > 0 ? Math.floor(spareSpawn / singleDirect.consumes.spawnPartsEt) : 0;
    const directMaxByEnergy = singleDirect.cpEt > 0 ? Math.ceil(residualEnergyEt / singleDirect.cpEt) : 0;
    const directWanted = Math.max(1, Math.min(directMaxByEnergy, Math.max(1, directMaxBySpawn)));
    const directCp = Math.min(residualEnergyEt, directWanted * singleDirect.cpEt);
    const directCostEt = directWanted * (singleDirect.consumes.energyEt - singleDirect.cpEt);
    const directNet = directCp - directCostEt;

    // Option B: haul(spawn -> ctrl) + parked upgraders (supplyNode = ctrlNode, dist = 0)
    const chBody = ctrlDist >= 4 ? haulerBodyFor(residualEnergyEt, ctrlDist, budget, false, false) : null;
    let fedNet = -Infinity;
    let fedHaulWanted = 0;
    let fedUpWanted = 0;
    let fedCp = 0;
    let fedHaulRate = 0;
    let fedHaulSpawn = 0;
    let fedUpSpawn = 0;
    let chSpawnScore = chBody ? scoreSpawn(chBody, 0) : null;
    let chSingle = chBody && chSpawnScore ? scoreHaul(chBody, ctrlDist, chSpawnScore.arrivalTtl ?? 0, residualEnergyEt) : null;
    const singleParked = scoreUpgrade(uBody, 0, uSpawnDirect.arrivalTtl ?? 0, 100);

    if (chBody && chSpawnScore && chSingle && chSingle.ok && singleParked.ok && singleParked.cpEt > 0) {
      fedHaulWanted = Math.max(1, Math.ceil(residualEnergyEt / Math.max(chSingle.outputEt, 0.1)));
      fedHaulRate = Math.min(residualEnergyEt, fedHaulWanted * chSingle.outputEt);
      fedHaulSpawn = fedHaulWanted * chSingle.consumes.spawnPartsEt;
      const haulCostEt = fedHaulWanted * chSingle.consumes.energyEt;
      const availForUp = Math.max(0, fedHaulRate - haulCostEt);
      const upMaxBySpawn =
        singleParked.consumes.spawnPartsEt > 0
          ? Math.floor(Math.max(0, spareSpawn - fedHaulSpawn) / singleParked.consumes.spawnPartsEt)
          : 0;
      const upMaxByEnergy = Math.ceil(availForUp / singleParked.cpEt);
      fedUpWanted = Math.max(1, Math.min(upMaxByEnergy, Math.max(1, upMaxBySpawn)));
      fedCp = Math.min(availForUp, fedUpWanted * singleParked.cpEt);
      fedUpSpawn = fedUpWanted * singleParked.consumes.spawnPartsEt;
      const upBodyCost = fedUpWanted * (singleParked.consumes.energyEt - singleParked.cpEt);
      fedNet = fedCp - upBodyCost;
    }

    const useFed =
      chBody !== null &&
      chSpawnScore !== null &&
      chSingle !== null &&
      fedNet > directNet &&
      fedHaulSpawn + fedUpSpawn <= maxPhysSpawn;

    if (useFed && chBody && chSpawnScore && chSingle) {
      const chId = `haul:${spawnNode.id}->${ctrlNode.id}`;
      // Gate controller haulers to actually staffed source-haul delivery (+1 lead).
      const maxChByStaffed = Math.ceil(Math.max(staffedDeliveredEt, chSingle.outputEt) / Math.max(chSingle.outputEt, 0.1));
      const chTarget = Math.max(1, Math.min(fedHaulWanted, maxChByStaffed));
      const maxUpByStaffed = Math.ceil(Math.max(staffedDeliveredEt, singleParked.cpEt) / singleParked.cpEt);
      const upTarget = Math.max(1, Math.min(fedUpWanted, maxUpByStaffed));

      ops.push({
        id: chId,
        kind: "haul",
        room: graph.roomName,
        inputs: { spawnNodeId: spawnNode.id, fromNodeId: spawnNode.id, toNodeId: ctrlNode.id },
        body: chBody,
        target: chTarget,
        priority: 200,
        replaceLead: (chSpawnScore.deliveryTicks ?? 0) + 10,
        prediction: {
          outputEt: Math.min(residualEnergyEt, chTarget * chSingle.outputEt),
          cpEt: 0,
          cpuPerTick: chSingle.consumes.cpuPerTick,
          spawnPartsEt: chTarget * chSingle.consumes.spawnPartsEt,
          arrivalTtl: chSpawnScore.arrivalTtl,
          deliveryTicks: chSpawnScore.deliveryTicks,
          perBodyOutputEt: chSingle.outputEt
        }
      });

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
          outputEt: Math.min(fedCp, upTarget * singleParked.cpEt),
          cpEt: Math.min(fedCp, upTarget * singleParked.cpEt),
          cpuPerTick: singleParked.consumes.cpuPerTick,
          spawnPartsEt: upTarget * singleParked.consumes.spawnPartsEt,
          arrivalTtl: uSpawnDirect.arrivalTtl,
          deliveryTicks: uSpawnDirect.deliveryTicks,
          perBodyOutputEt: singleParked.cpEt
        }
      });

      spawnUsed += chTarget * chSingle.consumes.spawnPartsEt + upTarget * singleParked.consumes.spawnPartsEt;
      expectedCpEt = Math.min(fedCp, upTarget * singleParked.cpEt);
      chains.push(
        `sink(fed): ${chTarget}xH(${chBody.carry}C @ d=${ctrlDist}) -> ${upTarget}xU(${uBody.work}W${uBody.carry}C @ d=0) => ${expectedCpEt.toFixed(1)} cp/t`
      );
    } else if (singleDirect.ok && singleDirect.cpEt > 0) {
      const maxByStaffed = Math.ceil(Math.max(staffedDeliveredEt, singleDirect.cpEt) / singleDirect.cpEt);
      const wanted = Math.max(1, Math.min(directWanted, maxByStaffed));
      const cpRate = Math.min(residualEnergyEt, wanted * singleDirect.cpEt);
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
        chains.push(`sink: ${wanted}xU(${uBody.work}W${uBody.carry}C @ d=${ctrlDist}) => ${cpRate.toFixed(1)} cp/t`);
      }
    }
  }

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
      // 2. Source containers (eliminate ground pile decay completely!).
      if (!placeSite) {
        for (const src of orderedSources) {
          const spot = placement.sourceContainers[src.id];
          if (spot && !graph.containerPositions.has(spot.x * 50 + spot.y)) {
            placeSite = spot;
            break;
          }
        }
      }
      // 3. Controller container (buffer surplus cleanly at the controller!).
      if (!placeSite && placement.controllerContainer) {
        const spot = placement.controllerContainer;
        if (!graph.containerPositions.has(spot.x * 50 + spot.y)) {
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
    .map(op => ({ op, have: countOpStaff(graph.creeps, op.id, op.replaceLead) }))
    .filter(x => x.have < x.op.target);

  if (incomplete.length === 0) return null;

  // Heartbeat always wins unconditionally.
  const hb = incomplete.find(x => x.op.heartbeat);
  if (hb && bodyCost(hb.op.body) <= graph.energyAvailable) return hb.op;

  // First-body activation order: nearest mine -> nearest haul -> ctrl haul -> upgrader.
  const isCtrlHaul = (op: OpInstance): boolean => op.kind === "haul" && op.priority === 200;
  const kindRank = (op: OpInstance): number =>
    op.heartbeat ? 0 : op.kind === "mine" ? 1 : isCtrlHaul(op) ? 3 : op.kind === "haul" ? 2 : op.kind === "upgrade" ? 4 : 5;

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

  // Prioritize the very first source's full chain + upgrader before anything else.
  const pickList = cold.length > 0 ? cold : incomplete.sort((a, b) => b.op.priority - a.op.priority);

  // When scaling up (cold empty), prefer the most underfilled op (lowest have/target)
  // among source-inflow ops before scaling controller haulers & upgraders!
  if (cold.length === 0) {
    pickList.sort((a, b) => {
      const aInflow = a.op.kind === "mine" || (a.op.kind === "haul" && !isCtrlHaul(a.op)) ? 1 : 0;
      const bInflow = b.op.kind === "mine" || (b.op.kind === "haul" && !isCtrlHaul(b.op)) ? 1 : 0;
      if (bInflow !== aInflow) return bInflow - aInflow;
      const aFrac = a.have / a.op.target;
      const bFrac = b.have / b.op.target;
      if (Math.abs(aFrac - bFrac) > 0.01) return aFrac - bFrac;
      return b.op.priority - a.op.priority;
    });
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

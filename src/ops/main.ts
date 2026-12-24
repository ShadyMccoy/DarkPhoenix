/**
 * src/ops/main.ts — the Rung 1 Nodes & Ops loop.
 *
 * Every tick:
 *   1. Build the NodeGraph (the one Game.* reader; attaches live handles)
 *   2. Replan (pure hypothetical chain search, cached for PLAN_INTERVAL)
 *   3. Run each op directly from its node & creep handles
 *   4. Run the spawn queue (strict priority + one headcount)
 *   5. Accumulate actuals + CPU per op and reconcile against recorded predictions
 */
import "./ambient";
import { buildNodeGraph } from "./nodes";
import { computeRoomPlacement } from "./placement";
import {
  reconcileOp,
  runBuilding,
  runCreepSpawning,
  runFilling,
  runHauling,
  runHubKeeper,
  runLink,
  runRepair,
  runReserve,
  runSourceMining,
  runTeller,
  runUpgrading,
  runWork
} from "./ops";
import { describeOpPlan, nextSpawnOrder, planRoom } from "./planner";
import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
import { OpActual, OpInstance, OpPlan, OpRunResult, WorldNode } from "./types";

const PLAN_INTERVAL = 25;
const RECONCILE_WINDOW = 100;

function emptyActual(): OpActual {
  return {
    output: 0,
    cp: 0,
    cpu: 0,
    ticks: 0,
    deliveries: 0,
    deliveredTtlSum: 0,
    bodyTicks: 0,
    waitTicks: 0,
    idleTicks: 0,
    jamTicks: 0
  };
}

function recordActual(roomName: string, opId: string, res: OpRunResult): void {
  const rooms = Memory.opsActuals ?? (Memory.opsActuals = {});
  const byOp = rooms[roomName] ?? (rooms[roomName] = {});
  const a = byOp[opId] ?? (byOp[opId] = emptyActual());
  a.output += res.output;
  a.cp += res.cp;
  a.cpu += res.cpu;
  a.bodyTicks += 1;
  if (res.idle) a.idleTicks = (a.idleTicks ?? 0) + 1;
  if (res.wait) a.waitTicks = (a.waitTicks ?? 0) + 1;
  if (res.jam) a.jamTicks = (a.jamTicks ?? 0) + 1;
  if (res.deliveredTtl !== undefined) {
    a.deliveries += 1;
    a.deliveredTtlSum += res.deliveredTtl;
  }
}

/** A creep parked on the post would keep a newborn teller inside the spawn for good. */
function clearPost(room: Room, spawnNode: WorldNode | null): void {
  const post = spawnNode?.post;
  if (!post) return;
  const due = spawnNode.spawns?.some(s => {
    const born = s.spawning && s.spawning.remainingTime <= 2 ? Game.creeps[s.spawning.name] : undefined;
    return born && born.getActiveBodyparts(MOVE) === 0;
  });
  if (!due) return;
  for (const c of room.lookForAt(LOOK_CREEPS, post.x, post.y)) {
    if (c.my && !c.spawning && room.controller) c.moveTo(room.controller);
  }
}

installTraffic();

export const loop = (): void => {
  try {
    beginTraffic();

    // Scenario movement: if creep has memory.moveGoal, move toward it (for scenario testing only)
    for (const c of Object.values(Game.creeps)) {
      const goal = c.memory.moveGoal as { x: number; y: number } | undefined;
      if (goal && c.room.name === c.memory.goalRoom) {
        c.moveTo(goal.x, goal.y, { reusePath: 5 });
      }
    }

    // Bury dead creeps.
    for (const name of Object.keys(Memory.creeps ?? {})) {
      if (!Game.creeps[name]) delete Memory.creeps[name];
    }

    const plans = Memory.opsPlans ?? (Memory.opsPlans = {});
    if (Memory.opsWindowStart === undefined) Memory.opsWindowStart = Game.time;

    for (const roomName of Object.keys(Game.rooms)) {
      const room = Game.rooms[roomName];
      if (!room.controller || !room.controller.my) continue;

      const graph = buildNodeGraph(room);
      const placement = graph.spawnNode ? computeRoomPlacement(graph) : null;
      if (graph.spawnNode) {
      const placement = graph.spawnNode ? computeRoomPlacement(graph) : null;
      if (graph.spawnNode) {
        const spot = placement?.storage;
        const blocks = (type: string) => (OBSTACLE_OBJECT_TYPES as string[]).includes(type);
        const blocked =
          spot &&
          (room.lookForAt(LOOK_STRUCTURES, spot.x, spot.y).some(st => blocks(st.structureType)) ||
            room.lookForAt(LOOK_CONSTRUCTION_SITES, spot.x, spot.y).some(cs => blocks(cs.structureType)));
        if (spot && !blocked) graph.spawnNode.bank = { x: spot.x, y: spot.y, room: roomName };
        graph.spawnNode.filler = graph.creeps.some(
          c => !c.spawning && (c.memory.job?.startsWith("fill:") ?? false) && c.getActiveBodyparts(CARRY) > 0
        );
      }
      }
      const cached = plans[roomName];
      const hasLiveInflow = graph.creeps.some(c => {
        if (c.spawning) return false;
        const job = c.memory.job ?? "";
        return (job.startsWith("mine:") || job.startsWith("work:")) && c.getActiveBodyparts(WORK) > 0;
      });
      // Replan immediately on cadence, survival flip, or when open sites change.
      const cachedHasSite = cached ? cached.ops.some(o => o.kind === "build") : false;
      const worldHasSite = graph.openSites.length > 0;
      const needsReplan =
        !cached ||
        Game.time - cached.tick >= PLAN_INTERVAL ||
        (!hasLiveInflow && !cached.ops.some(o => o.heartbeat)) ||
        cachedHasSite !== worldHasSite;

      const plan: OpPlan = needsReplan ? planRoom(graph) : cached;
      if (needsReplan) {
        plans[roomName] = plan;
        if (Game.time === 1 || Game.time % 100 === 1) {
          console.log(describeOpPlan(plan));
        }
      }

      // Place the exact tile decided by the planner (zero executor re-deciding!).
      // Clear immediately so a cached plan or 1-tick site-insert lag can NEVER double-place!
      if (plan.placeSite && graph.openSites.length === 0) {
        const ps = plan.placeSite;
        const targetRoom = ps.room ? Game.rooms[ps.room] : room;
        if (targetRoom) {
          const bankContainer =
            ps.structureType === STRUCTURE_STORAGE
              ? targetRoom.lookForAt(LOOK_STRUCTURES, ps.x, ps.y).find(s => s.structureType === STRUCTURE_CONTAINER)
              : undefined;
          if (bankContainer) bankContainer.destroy();
          else targetRoom.createConstructionSite(ps.x, ps.y, ps.structureType);
        }
        delete plan.placeSite;
      }

      const opsById = new Map<string, OpInstance>();
      for (const op of plan.ops) opsById.set(op.id, op);

      // Check whether any live source hauler exists — if not, an orphaned
      // WORK+CARRY creep must keep harvesting+refilling the spawn instead of
      // sitting empty at a dry controllerNode waiting on +1 e/t self-regen!
      const hasLiveLinkFeed = plan.ops.some(
        o =>
          o.kind === "link" &&
          o.inputs.toNodeId === graph.spawnNode?.id &&
          graph.creeps.some(
            c => !c.spawning && c.memory.job === `mine:${o.inputs.fromNodeId}`
          )
      );
      const hasLiveHaul =
        hasLiveLinkFeed ||
        graph.creeps.some(
          c =>
            !c.spawning &&
            c.getActiveBodyparts(MOVE) > 0 &&
            c.memory.job !== undefined &&
            (c.memory.job.startsWith("haul:") || c.memory.job.startsWith("roadHaul:")) &&
            !c.memory.job.includes(`->${graph.controllerNode?.id ?? "__none__"}`)
        );

      // Reassign orphaned creeps (e.g. after heartbeat flips off or a site finishes)
      // to an understaffed op matching their body capability.
      for (const c of graph.creeps) {
        // A teller cannot walk to another job.
        if (c.spawning || c.getActiveBodyparts(MOVE) === 0) continue;
        if (!c.memory.job || !opsById.has(c.memory.job)) {
          const hasWork = c.getActiveBodyparts(WORK) > 0;
          const hasCarry = c.getActiveBodyparts(CARRY) > 0;
          const hasClaim = c.getActiveBodyparts(CLAIM) > 0;
          if (hasClaim && !hasWork && !hasCarry) continue;
          if (hasWork && hasCarry && !hasLiveHaul && graph.sourceNodes.length > 0) {
            const existingSrc =
              c.memory.job?.startsWith("work:") ? graph.nodes[c.memory.job.slice(5)] : undefined;
            if (existingSrc && existingSrc.kind === "source" && existingSrc.room === graph.roomName) {
              continue;
            }
            const homeSrcs = graph.sourceNodes.filter(s => s.room === graph.roomName);
            const pool = homeSrcs.length > 0 ? homeSrcs : graph.sourceNodes;
            const spawnPos = graph.spawnNode;
            const pick = spawnPos
              ? [...pool].sort(
                  (a, b) =>
                    (a.edges[spawnPos.id]?.dist ?? Infinity) - (b.edges[spawnPos.id]?.dist ?? Infinity)
                )[0]
              : pool[0];
            c.memory.job = `work:${pick.id}`;
            c.memory.arrived = false;
            continue;
          }
          const candidates = plan.ops
            .filter(op => {
              if (op.kind === "link") return false;
              const have = graph.creeps.filter(cr => cr.memory.job === op.id).length;
              if (have >= op.target) return false;
              if (op.kind === "reserve") return hasClaim;
              if (op.kind === "upgrade" || op.kind === "work" || op.kind === "build" || op.kind === "repair") return hasWork && hasCarry;
              if (op.kind === "haul" || op.kind === "roadHaul") return hasCarry;
              if (op.kind === "fill") return hasCarry && !hasWork;
              if (op.kind === "mine") return hasWork;
              return true;
            })
            .sort((a, b) => {
              if (hasWork && hasCarry) {
                const rank = (k: string): number =>
                  k === "build" ? 0 : k === "upgrade" ? 1 : k === "haul" ? 2 : k === "mine" ? 3 : 4;
                if (rank(a.kind) !== rank(b.kind)) return rank(a.kind) - rank(b.kind);
              }
              return b.priority - a.priority;
            });
          const best = candidates[0];
          if (best) {
            c.memory.job = best.id;
            c.memory.arrived = false;
          }
        }
      }

      // Labor-pool reuse (H14): borrow surviving builder-shaped creeps (CARRY >= 2, WORK >= 1)
      // back from upgrade ops when a new construction site opens, instead of spawning fresh builders!
      const understaffedBuild = plan.ops.find(
        op => op.kind === "build" && graph.creeps.filter(cr => cr.memory.job === op.id).length < op.target
      );
      if (understaffedBuild) {
        let have = graph.creeps.filter(cr => cr.memory.job === understaffedBuild.id).length;
        for (const c of graph.creeps) {
          if (have >= understaffedBuild.target) break;
          if (c.spawning || !c.memory.job?.startsWith("upgrade:")) continue;
          if (c.getActiveBodyparts(WORK) >= 1 && c.getActiveBodyparts(CARRY) >= 2 && (c.ticksToLive ?? 0) > 60) {
            c.memory.job = understaffedBuild.id;
            c.memory.arrived = false;
            c.memory.d = c.store.getFreeCapacity(RESOURCE_ENERGY) === 0;
            have++;
          }
        }
      }

      // --- Execute every op directly from its node inputs ---
      for (const c of graph.creeps) {
        if (c.spawning || !c.memory.job) continue;
        const op = opsById.get(c.memory.job);
        let res: OpRunResult | null = null;
        if (!op) {
          if (
            c.memory.job.startsWith("work:") &&
            !hasLiveHaul &&
            graph.spawnNode &&
            graph.controllerNode &&
            graph.sourceNodes.length > 0
          ) {
            const srcNode = graph.nodes[c.memory.job.slice(5)] ?? graph.sourceNodes[0];
            const effectiveSpawn =
              graph.rcl === 1 && graph.spawnNode.refills?.length
                ? { ...graph.spawnNode, refills: undefined }
                : graph.spawnNode;
            res = runWork(srcNode, effectiveSpawn, graph.controllerNode, c);
            recordActual(roomName, c.memory.job, res);
          }
          continue;
        }
        if (op.kind === "mine" && op.inputs.sourceNodeId) {
          const srcNode = graph.nodes[op.inputs.sourceNodeId];
          if (srcNode) res = runSourceMining(srcNode, c);
        } else if ((op.kind === "haul" || op.kind === "roadHaul") && op.inputs.fromNodeId && op.inputs.toNodeId) {
          const fromNode = graph.nodes[op.inputs.fromNodeId];
          const toNode = graph.nodes[op.inputs.toNodeId];
          if (fromNode && toNode) {
            if (fromNode.id === toNode.id && fromNode.kind === "spawn" && fromNode.link) {
              const ctrlNode = graph.controllerNode ?? undefined;
              res = c.getActiveBodyparts(MOVE) === 0 ? runTeller(fromNode, ctrlNode, c) : runHubKeeper(fromNode, ctrlNode, c);
            } else {
              res = runHauling(fromNode, toNode, c);
            }
          }
        } else if (op.kind === "fill" && graph.spawnNode) {
          res = runFilling(graph.spawnNode, placement?.sacs ?? [], graph.obstaclePositions, c);
        } else if (op.kind === "upgrade" && op.inputs.fromNodeId && op.inputs.controllerNodeId) {
          const fromNode = graph.nodes[op.inputs.fromNodeId];
          const ctrlNode = graph.nodes[op.inputs.controllerNodeId];
          if (fromNode && ctrlNode) res = runUpgrading(fromNode, ctrlNode, c);
        } else if (op.kind === "build" && op.inputs.fromNodeId && op.inputs.siteId) {
          const fromNode = graph.nodes[op.inputs.fromNodeId];
          const site = graph.sitesById[op.inputs.siteId];
          if (fromNode && site) res = runBuilding(fromNode, site, c);
        } else if (op.kind === "repair" && op.inputs.fromNodeId && graph.damagedRoads.length > 0) {
          const fromNode = graph.nodes[op.inputs.fromNodeId];
          if (fromNode) res = runRepair(fromNode, graph.damagedRoads[0], c);
        } else if (op.kind === "reserve" && op.inputs.controllerNodeId) {
          const ctrlNode = graph.nodes[op.inputs.controllerNodeId];
          if (ctrlNode) res = runReserve(ctrlNode, c);
        } else if (
          op.kind === "work" &&
          op.inputs.sourceNodeId &&
          op.inputs.spawnNodeId &&
          op.inputs.controllerNodeId
        ) {
          const srcNode = graph.nodes[op.inputs.sourceNodeId];
          const spawnNode = graph.nodes[op.inputs.spawnNodeId];
          const ctrlNode = graph.nodes[op.inputs.controllerNodeId];
          if (srcNode && spawnNode && ctrlNode) {
            const effectiveSpawn =
              graph.rcl === 1 && spawnNode.refills?.length
                ? { ...spawnNode, refills: undefined }
                : spawnNode;
            res = runWork(srcNode, effectiveSpawn, ctrlNode, c);
          }
        }

        if (res) {
          const posKey = c.pos.x * 50 + c.pos.y;
          const sameTile = c.memory.lr === c.room.name && c.memory.lp === posKey;
          c.memory.lp = posKey;
          c.memory.lr = c.room.name;
          if (sameTile && res.output === 0 && res.cp === 0 && c.getActiveBodyparts(MOVE) === 0) {
            res.idle = true;
          } else if (sameTile && res.output === 0 && res.cp === 0) {
            const isHaul = op.kind === "haul" || op.kind === "roadHaul";
            const isMobile = isHaul || op.kind === "work" || op.kind === "reserve" || op.kind === "fill";
            if (isHaul && !c.memory.d && c.fatigue === 0) res.wait = true;
            else if (c.fatigue === 0 && (!c.memory.arrived || isMobile)) res.jam = true;
            else res.idle = true;
          }
          recordActual(roomName, op.id, res);
        }
      }

      clearPost(room, graph.spawnNode);

      // --- Execute bodiless structure ops (links) directly from node handles ---
      // Prioritize unbuffered source/relay links (fullest first) ahead of storage-backed
      // spawn->ctrl links so incoming sources never overflow while waiting on ctrlLink space.
      const linkOps = plan.ops
        .filter(op => op.kind === "link" && op.inputs.fromNodeId && op.inputs.toNodeId)
        .sort((a, b) => {
          const aIsSpawn = a.inputs.fromNodeId === graph.spawnNode?.id ? 1 : 0;
          const bIsSpawn = b.inputs.fromNodeId === graph.spawnNode?.id ? 1 : 0;
          if (aIsSpawn !== bIsSpawn) return aIsSpawn - bIsSpawn;
          const aHave = graph.nodes[a.inputs.fromNodeId!]?.link?.store[RESOURCE_ENERGY] ?? 0;
          const bHave = graph.nodes[b.inputs.fromNodeId!]?.link?.store[RESOURCE_ENERGY] ?? 0;
          return bHave - aHave;
        });
      for (const op of linkOps) {
        const fromNode = graph.nodes[op.inputs.fromNodeId!];
        const toNode = graph.nodes[op.inputs.toNodeId!];
        if (fromNode && toNode) {
          const res = runLink(fromNode, toNode);
          recordActual(roomName, op.id, res);
        }
      }

      // --- Spawn op: one strict priority queue ---
      if (graph.spawnNode && graph.spawnNode.spawns) {
        for (const spawn of graph.spawnNode.spawns) {
          if (spawn.spawning) continue;
          let order = nextSpawnOrder(graph, plan);
          const post = graph.spawnNode.post;
          // Only a spawn touching the post can build the teller; others carry on.
          if (order && order.body.move === 0 && !(post && spawn.pos.isNearTo(post.x, post.y))) {
            const teller = order;
            order = nextSpawnOrder(graph, { ...plan, ops: plan.ops.filter(o => o !== teller) });
          }
          if (order) {
            runCreepSpawning(spawn, order, Game.time, post);
          }
        }
      }

      // --- Reconcile predictions vs actuals every window ---
      const elapsed = Game.time - (Memory.opsWindowStart ?? Game.time);
      if (elapsed >= RECONCILE_WINDOW) {
        const byOp = Memory.opsActuals?.[roomName] ?? {};
        const lines: string[] = [];
        for (const op of plan.ops) {
          const act = byOp[op.id];
          if (!act) continue;
          const v = reconcileOp(op, act, elapsed);
          const ttlNote =
            v.avgDeliveredTtl !== undefined && v.predictedTtl !== undefined
              ? ` ttl ${v.avgDeliveredTtl.toFixed(0)}/${v.predictedTtl.toFixed(0)}`
              : "";
          const tags: string[] = [];
          if ((v.jamTicks ?? 0) > 0) tags.push(`jam=${v.jamTicks}`);
          if ((v.waitTicks ?? 0) > 0) tags.push(`wait=${v.waitTicks}`);
          if (tags.length === 0 && (v.idlePct ?? 0) >= 20) tags.push(`idle=${(v.idlePct ?? 0).toFixed(0)}%`);
          const jamNote = tags.length > 0 ? ` ${tags.join(" ")}` : "";
          lines.push(
            `${v.id} ${v.actualRate.toFixed(2)}/${v.predictedRate.toFixed(2)} (${v.ratio.toFixed(2)}x) ` +
              `cpu ${v.actualCpu.toFixed(2)}/${v.predictedCpu.toFixed(2)}${ttlNote}${jamNote}`
          );
        }
        console.log(
          `[RECON] t${Game.time} ${roomName} RCL${graph.rcl} ${graph.rclProgress}/${graph.rclProgressTotal} | ` +
            lines.join(" | ")
        );
        if (Memory.opsActuals) Memory.opsActuals[roomName] = {};
        Memory.opsWindowStart = Game.time;
      }
    }

    resolveTraffic();
  } catch (err) {
    const e = err as Error;
    console.log(`[ops] LOOP ERROR: ${e.message}\n${e.stack ?? ""}`);
  }
};

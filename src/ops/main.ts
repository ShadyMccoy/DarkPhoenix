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
import { OpOf, RunContext } from "./contract";
import { runOp } from "./kinds";
import { bookPlan, bookRun, bookSpawn, describeVariance, openLedger, reconcile } from "./ledger";
import { runCreepSpawning } from "./ops";
import { assignCreeps, describeOpPlan, nextSpawnOrder, planRoom } from "./planner";
import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
import { Op, OpPlan, WorldNode } from "./types";

const PLAN_INTERVAL = 25;
const RECONCILE_WINDOW = 100;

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

    // Bury dead creeps.
    for (const name of Object.keys(Memory.creeps ?? {})) {
      if (!Game.creeps[name]) delete Memory.creeps[name];
    }

    const plans = Memory.opsPlans ?? (Memory.opsPlans = {});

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

      const opsById = new Map<string, Op>();
      for (const op of plan.ops) opsById.set(op.id, op);

      for (const [c, job] of assignCreeps(graph, plan)) {
        if (c.memory.job?.startsWith("upgrade:") && job.startsWith("build:")) {
          c.memory.d = c.store.getFreeCapacity(RESOURCE_ENERGY) === 0;
        }
        c.memory.job = job;
        c.memory.arrived = false;
      }

      const ledgers = Memory.opsLedger ?? (Memory.opsLedger = {});
      const ledger = ledgers[roomName] ?? (ledgers[roomName] = openLedger(Game.time, graph.rcl, graph.rclProgress));
      bookPlan(ledger, plan.ops, plan.expectedCpEt);
      const ctx: RunContext = { graph, sacs: placement?.sacs ?? [] };

      for (const c of graph.creeps) {
        if (c.spawning || !c.memory.job) continue;
        const op = opsById.get(c.memory.job);
        if (!op) continue;
        const res = runOp(op, ctx, c);
        if (!res) continue;
        const posKey = c.pos.x * 50 + c.pos.y;
        const sameTile = c.memory.lr === c.room.name && c.memory.lp === posKey;
        c.memory.lp = posKey;
        c.memory.lr = c.room.name;
        if (sameTile && res.gave.every(a => a.amount === 0)) {
          const isHaul = op.kind === "haul" || op.kind === "roadHaul";
          const isMobile = isHaul || op.kind === "work" || op.kind === "reserve" || op.kind === "fill";
          if (c.getActiveBodyparts(MOVE) === 0) res.idle = true;
          else if (isHaul && !c.memory.d && c.fatigue === 0) res.wait = true;
          else if (c.fatigue === 0 && (!c.memory.arrived || isMobile)) res.jam = true;
          else res.idle = true;
        }
        bookRun(ledger, op, res);
      }

      clearPost(room, graph.spawnNode);

      for (const op of plan.ops) {
        const res = op.kind === "spawn" ? runOp(op, ctx) : null;
        if (res) bookRun(ledger, op, res);
      }

      // --- Execute bodiless structure ops (links) directly from node handles ---
      // Prioritize unbuffered source/relay links (fullest first) ahead of storage-backed
      // spawn->ctrl links so incoming sources never overflow while waiting on ctrlLink space.
      const stored = (id: string): number => graph.nodes[id]?.link?.store[RESOURCE_ENERGY] ?? 0;
      const linkOps = plan.ops
        .filter((op): op is OpOf<"link"> => op.kind === "link")
        .sort((a, b) => {
          const aIsSpawn = a.inputs.supply.at === graph.spawnNode?.id ? 1 : 0;
          const bIsSpawn = b.inputs.supply.at === graph.spawnNode?.id ? 1 : 0;
          if (aIsSpawn !== bIsSpawn) return aIsSpawn - bIsSpawn;
          return stored(b.inputs.supply.at) - stored(a.inputs.supply.at);
        });
      for (const op of linkOps) {
        const res = runOp(op, ctx);
        if (res) bookRun(ledger, op, res);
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
          const hire = order && opsById.get(`spawn:${order.id}`);
          if (hire?.kind === "spawn" && runCreepSpawning(spawn, hire, Game.time, post).spawned) {
            bookSpawn(ledger, hire);
          }
        }
      }

      if (ledger.ticks >= RECONCILE_WINDOW) {
        const variances = reconcile(ledger);
        (Memory.opsVariance ?? (Memory.opsVariance = {}))[roomName] = variances;
        const gained = graph.rcl === ledger.rcl0 ? (graph.rclProgress - ledger.progress0) / ledger.ticks : undefined;
        console.log(
          `[RECON] t${Game.time} ${roomName} RCL${graph.rcl} ${graph.rclProgress}/${graph.rclProgressTotal} ` +
            `cp ${gained === undefined ? "?" : gained.toFixed(2)}/${(ledger.plannedCp / ledger.ticks).toFixed(2)} | ` +
            variances.map(describeVariance).join(" | ")
        );
        ledgers[roomName] = openLedger(Game.time, graph.rcl, graph.rclProgress);
      }
    }

    resolveTraffic();
  } catch (err) {
    const e = err as Error;
    console.log(`[ops] LOOP ERROR: ${e.message}\n${e.stack ?? ""}`);
  }
};

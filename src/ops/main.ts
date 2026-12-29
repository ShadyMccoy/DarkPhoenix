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
import { buildNodeGraph, newsOf, readOutposts } from "./nodes";
import { computeRoomPlacement } from "./placement";
import { OpOf, RunContext } from "./contract";
import { PLAN_INTERVAL, prepareOp, runOp } from "./kinds";
import { bookPlan, bookRun, bookSpawn, describeVariance, openLedger, reconcile } from "./ledger";
import {
  birthDirections,
  opsBodyCost,
  runCreepSpawning,
  runFromKeepers,
  runHauling,
  runRetreat,
  runScout,
  runUpgrading
} from "./ops";
import {
  assignCreeps,
  chooseSpawn,
  creepWalkTicks,
  describeOpPlan,
  feedsSpawn,
  keepCrews,
  matchIdleCreeps,
  pickSpawn,
  planRoom,
  savesEnergy,
  raidedRoom,
  spawnShortfall
} from "./planner";
import { inPeril } from "./perils";
import { walkPath } from "./paths";
import { openTerrainOf } from "./rooms";
import { bankReserve } from "./stock";
import { NEWS_EVERY, tellNews } from "./shards";
import { beginTraffic, installTraffic, resolveTraffic } from "./traffic";
import { Tile } from "./sacs";
import { tilesLeft } from "./sites";
import { NodeGraph, Op, OpPlan, OpsBodyShape, WorldNode } from "./types";

const RECONCILE_WINDOW = 100;
const ORPHAN_GRACE = 30;

const orphanSince = new Map<string, number>();

/** A creep parked on the last open post would keep a newborn without MOVE inside the spawn for good. */
function clearPosts(room: Room, spawnNode: WorldNode | null, plan: OpPlan): void {
  for (const s of spawnNode?.spawns ?? []) {
    const born = s.spawning && s.spawning.remainingTime <= 2 ? Game.creeps[s.spawning.name] : undefined;
    if (!born || born.getActiveBodyparts(MOVE) > 0) continue;
    const hire = plan.ops.find((o): o is OpOf<"spawn"> => o.kind === "spawn" && o.inputs.forId === born.memory.job);
    for (const t of hire?.inputs.posts ?? []) {
      for (const c of room.lookForAt(LOOK_CREEPS, t.x, t.y)) {
        if (c.my && !c.spawning && c.getActiveBodyparts(MOVE) > 0 && room.controller) c.moveTo(room.controller);
      }
    }
  }
}

function finishLoad(c: Creep, graph: NodeGraph): void {
  if (c.memory.job?.startsWith("upgrade:")) {
    const ctrl = graph.nodes[c.memory.job.slice("upgrade:".length)];
    if (ctrl && c.store[RESOURCE_ENERGY] > 0 && c.getActiveBodyparts(WORK) > 0) {
      runUpgrading({ ...ctrl, bufferedEnergy: 0, link: undefined, stores: undefined, piles: undefined }, ctrl, c);
    }
    return;
  }
  const since = orphanSince.get(c.name) ?? Game.time;
  orphanSince.set(c.name, since);
  if (Game.time - since < ORPHAN_GRACE) return;
  const route = /^(?:haul|roadHaul):(.+)->(.+)$/.exec(c.memory.job ?? "");
  if (!route || c.store[RESOURCE_ENERGY] === 0 || c.getActiveBodyparts(MOVE) === 0) return;
  const from = graph.nodes[route[1]];
  const to = graph.nodes[route[2]];
  if (!from || !to || from.id === to.id) return;
  c.memory.d = true;
  runHauling(from, to, c);
}

function isFinishingLoad(c: Creep, graph: NodeGraph): boolean {
  const job = c.memory.job ?? "";
  if (job.startsWith("upgrade:")) {
    return (
      Boolean(graph.nodes[job.slice("upgrade:".length)]) &&
      c.store[RESOURCE_ENERGY] > 0 &&
      c.getActiveBodyparts(WORK) > 0
    );
  }
  const route = /^(?:haul|roadHaul):(.+)->(.+)$/.exec(job);
  if (!route || c.store[RESOURCE_ENERGY] === 0 || c.getActiveBodyparts(MOVE) === 0) return false;
  const from = graph.nodes[route[1]];
  const to = graph.nodes[route[2]];
  return Boolean(from && to && from.id !== to.id);
}

/** On a shard without a spawn of ours: whoever came through a gate looks round, and the news goes home. */
function lookRound(): void {
  const crew = Object.values(Game.creeps);
  const tells = Game.time % NEWS_EVERY === 0;
  if (crew.length === 0 && !tells) return;
  const outposts = readOutposts();
  for (const c of crew) {
    const post = outposts.find(({ gate }) => gate.room === (c.memory.opRoom ?? c.room.name));
    if (!post) continue;
    c.memory.opRoom = post.gate.room;
    if (c.body.every(p => p.type === MOVE)) runScout(post.gate.room, post.unseen, c);
  }
  if (tells) tellNews(outposts.map(newsOf));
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

    interface RoomState {
      roomName: string;
      room: Room;
      graph: NodeGraph;
      placement: ReturnType<typeof computeRoomPlacement> | null;
      plan: OpPlan;
      opsById: Map<string, Op>;
    }
    const states: RoomState[] = [];

    for (const roomName of Object.keys(Game.rooms)) {
      const room = Game.rooms[roomName];
      if (!room.controller || !room.controller.my) continue;
      if (room.find(FIND_MY_SPAWNS).length === 0) continue;

      const graph = buildNodeGraph(room);
      const placement = graph.spawnNode ? computeRoomPlacement(graph) : null;
      if (graph.spawnNode) {
        const spot = placement?.storage;
        const blocks = (type: string) => (OBSTACLE_OBJECT_TYPES as string[]).includes(type);
        const blocked =
          spot &&
          (room.lookForAt(LOOK_STRUCTURES, spot.x, spot.y).some(st => blocks(st.structureType)) ||
            room.lookForAt(LOOK_CONSTRUCTION_SITES, spot.x, spot.y).some(cs => blocks(cs.structureType)));
        if (spot && !blocked) graph.spawnNode.bank = { x: spot.x, y: spot.y, room: roomName };
        graph.spawnNode.filler = graph.rooms[graph.roomName].creeps.some(
          c => !c.spawning && (c.memory.job?.startsWith("fill:") ?? false) && c.getActiveBodyparts(CARRY) > 0
        );
        graph.spawnNode.reserve = bankReserve(graph);
      }
      const cached = plans[roomName];
      const hasLiveInflow = feedsSpawn(graph, cached?.ops ?? []);
      // Replan immediately on cadence, survival flip, or when the colony or open sites change.
      const cachedBuilds = cached?.ops.filter((o): o is OpOf<"build"> => o.kind === "build") ?? [];
      const cachedHasSite = cachedBuilds.length > 0;
      const worldHasSite = graph.openSites.length > 0;
      const cachedSiteDone = cachedBuilds.some(o => {
        const { room: sr, x, y, structureType, tiles } = o.inputs.site;
        if (tiles) return tilesLeft(graph, sr, tiles).length === 0;
        return Game.rooms[sr]?.lookForAt(LOOK_STRUCTURES, x, y).some(st => st.structureType === structureType) ?? false;
      });
      const needsReplan =
        !cached ||
        Game.time - cached.tick >= PLAN_INTERVAL ||
        cached.colony !== graph.colony?.room ||
        (!hasLiveInflow && !cached.ops.some(o => o.heartbeat)) ||
        cachedSiteDone ||
        (worldHasSite && !cachedHasSite);

      const plan: OpPlan = needsReplan ? keepCrews(graph, planRoom(graph, cached), cached) : cached;
      if (needsReplan) {
        plans[roomName] = plan;
        if (Game.time === 1 || Game.time % 100 === 1) {
          console.log(describeOpPlan(plan));
        }
      }

      const opsById = new Map<string, Op>();
      for (const op of plan.ops) opsById.set(op.id, op);

      for (const [c, job] of assignCreeps(graph, plan)) {
        if (c.memory.job?.startsWith("upgrade:") && job.startsWith("build:")) {
          c.memory.d = c.store.getFreeCapacity(RESOURCE_ENERGY) === 0;
        }
        c.memory.job = job;
        c.memory.opRoom = roomName;
        c.memory.arrived = false;
      }

      states.push({ roomName, room, graph, placement, plan, opsById });
    }

    const ownerState = new Map<string, RoomState>();
    const idleCreeps: Creep[] = [];
    for (const s of states) {
      for (const c of s.graph.rooms[s.roomName].creeps) {
        if (c.spawning || (c.ticksToLive ?? 0) <= 0) continue;
        if (c.memory.job && s.opsById.has(c.memory.job)) continue;
        if (/^(dig|react):/.test(c.memory.job ?? "") && c.store.getUsedCapacity() > 0) continue;
        if (isFinishingLoad(c, s.graph)) continue;
        ownerState.set(c.name, s);
        idleCreeps.push(c);
      }
    }
    if (idleCreeps.length > 0) {
      const stateByRoom = new Map(states.map(s => [s.roomName, s]));
      const matches = matchIdleCreeps(
        states.map(s => ({ room: s.roomName, graph: s.graph, plan: s.plan })),
        idleCreeps,
        (creep, place, range) => {
          const path = walkPath(
            openTerrainOf,
            { room: creep.pos.roomName, x: creep.pos.x, y: creep.pos.y },
            place,
            range
          );
          return path ? creepWalkTicks(creep, path.steps, path.dist) : Infinity;
        }
      );
      for (const { creep, room, op } of matches) {
        const from = ownerState.get(creep.name);
        const to = stateByRoom.get(room);
        if (!from || !to) continue;
        const fromCrew = from.graph.rooms[from.roomName].creeps;
        const idx = fromCrew.indexOf(creep);
        if (idx >= 0) fromCrew.splice(idx, 1);
        to.graph.rooms[to.roomName].creeps.push(creep);
        if (op.kind === "build") {
          creep.memory.d = creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0;
        }
        creep.memory.job = op.id;
        creep.memory.opRoom = room;
        creep.memory.arrived = false;
        orphanSince.delete(creep.name);
      }
    }

    for (const { roomName, room, graph, placement, plan, opsById } of states) {
      const ledgers = Memory.opsLedger ?? (Memory.opsLedger = {});
      const ledger =
        ledgers[roomName] ??
        (ledgers[roomName] = openLedger(
          Game.time,
          graph.rooms[graph.roomName].rcl,
          graph.rooms[graph.roomName].rclProgress
        ));
      const ctx: RunContext = { graph, sacs: placement?.sacs ?? [], onStation: new Map() };

      if (graph.spawnNode) {
        graph.spawnNode.short = spawnShortfall(graph, plan);
        graph.spawnNode.saving = savesEnergy(graph, plan);
      }
      for (const op of plan.ops) prepareOp(op, ctx);

      const homeStorage = graph.spawnNode?.stores?.find(s => s.structureType === STRUCTURE_STORAGE);
      const storageCapped =
        graph.rooms[graph.roomName].rcl === 8 &&
        homeStorage !== undefined &&
        (homeStorage.store?.getFreeCapacity?.(RESOURCE_ENERGY) ?? 0) < 10000;

      for (const c of graph.rooms[graph.roomName].creeps) {
        if (c.spawning || !c.memory.job) continue;
        const op = opsById.get(c.memory.job);
        if (!op) {
          finishLoad(c, graph);
          continue;
        }
        orphanSince.delete(c.name);
        if (op.kind !== "hunt" && inPeril(c.pos.roomName, c.pos.x, c.pos.y)) {
          runFromKeepers(c);
          continue;
        }
        const raided = raidedRoom(graph, op);
        if (raided && graph.spawnNode && !(c.memory.d && c.room.name !== raided)) {
          runRetreat(graph.spawnNode, raided, c);
          continue;
        }
        if (storageCapped && op.retiring && (op.kind === "mine" || op.kind === "haul" || op.kind === "roadHaul")) {
          bookRun(ledger, op, { cpu: 0, gave: [], idle: true });
          continue;
        }
        const res = runOp(op, ctx, c);
        if (!res) continue;
        const posKey = c.pos.x * 50 + c.pos.y;
        const sameTile = c.memory.lr === c.room.name && c.memory.lp === posKey;
        c.memory.lp = posKey;
        c.memory.lr = c.room.name;
        const onPost = op.kind === "react" || (op.kind === "dig" && c.memory.arrived && !c.memory.d);
        if (sameTile && !onPost && res.gave.every(a => a.amount === 0)) {
          const isHaul = op.kind === "haul" || op.kind === "roadHaul";
          const isMobile =
            isHaul || op.kind === "work" || op.kind === "reserve" || op.kind === "fill" || op.kind === "haulMineral";
          if (c.getActiveBodyparts(MOVE) === 0) res.idle = true;
          else if ((isHaul || op.kind === "fill" || op.kind === "haulMineral") && !c.memory.d && c.fatigue === 0)
            res.wait = true;
          else if (c.fatigue === 0 && (!c.memory.arrived || isMobile)) res.jam = true;
          else res.idle = true;
        }
        bookRun(ledger, op, res);
      }

      clearPosts(room, graph.spawnNode, plan);

      const onStation = new Map<string, OpsBodyShape[]>();
      for (const c of graph.rooms[graph.roomName].creeps) {
        if (c.spawning || !c.memory.job || !c.memory.arrived) continue;
        const body = {
          work: c.getActiveBodyparts(WORK),
          carry: c.getActiveBodyparts(CARRY),
          move: c.getActiveBodyparts(MOVE),
          claim: c.getActiveBodyparts(CLAIM),
          ranged: c.getActiveBodyparts(RANGED_ATTACK),
          attack: c.getActiveBodyparts(ATTACK),
          heal: c.getActiveBodyparts(HEAL)
        };
        onStation.set(c.memory.job, [...(onStation.get(c.memory.job) ?? []), body]);
      }
      const stock: Record<string, number> = {};
      for (const node of Object.values(graph.nodes)) stock[node.id] = node.bufferedEnergy;
      if (graph.spawnNode) stock[graph.spawnNode.id] += graph.rooms[graph.roomName].energyAvailable;
      bookPlan(ledger, plan.ops, plan.expectedCpEt, onStation, stock);
      for (const op of plan.ops) {
        const res = op.kind === "spawn" || op.kind === "tower" ? runOp(op, { ...ctx, onStation }) : null;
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

      const termOps = plan.ops
        .filter(op => op.kind === "send" || op.kind === "sell")
        .sort((a, b) => b.priority - a.priority);
      for (const op of termOps) {
        const res = runOp(op, ctx);
        if (res) bookRun(ledger, op, res);
      }
      for (const op of plan.ops) {
        if (op.kind === "unclaim") {
          const res = runOp(op, ctx);
          if (res) bookRun(ledger, op, res);
        }
      }

      // --- Spawn op: one strict priority queue, each order to the nearest idle spawn ---
      if (graph.spawnNode && graph.spawnNode.spawns) {
        const reserved = plan.ops.reduce<Tile[]>(
          (tiles, o) => (o.kind === "spawn" ? tiles.concat(o.inputs.posts ?? []) : tiles),
          []
        );
        const postTiles: Tile[] = [
          ...reserved,
          ...(graph.spawnNode.post ? [graph.spawnNode.post] : []),
          ...graph.sourceNodes.reduce<Tile[]>(
            (tiles, n) => (n.room === roomName && n.posts ? tiles.concat(n.posts) : tiles),
            []
          )
        ];
        const walks = graph.spawnNode.walks ?? {};
        const idle = graph.spawnNode.spawns.filter(s => !s.spawning);
        const hired = new Map<string, number>();
        let queue = plan;
        while (idle.length > 0) {
          const pick = pickSpawn(graph, queue, hired);
          if (pick) {
            const { op, ...why } = pick;
            (Memory.opsSpawn ?? (Memory.opsSpawn = {}))[roomName] = {
              ...why,
              tick: Game.time,
              order: op?.id,
              energy: graph.rooms[roomName].energyAvailable,
              capacity: graph.rooms[roomName].energyCapacityAvailable
            };
          } else if (hired.size === 0 && Memory.opsSpawn) {
            delete Memory.opsSpawn[roomName];
          }
          const order = pick?.ready ? pick.op : null;
          if (!order) break;
          const hire = opsById.get(`spawn:${order.id}`);
          if (hire?.kind !== "spawn") {
            queue = { ...queue, ops: queue.ops.filter(o => o !== order) };
            continue;
          }
          // Only a spawn touching a free post can build a body without MOVE.
          const able = idle.filter(s => birthDirections(s, hire.inputs, reserved) !== null);
          if (able.length === 0) {
            queue = { ...queue, ops: queue.ops.filter(o => o !== order) };
            continue;
          }
          const spawn = chooseSpawn(able, hire.inputs, walks, postTiles);
          if (!runCreepSpawning(spawn, hire, Game.time, reserved).spawned) break;
          bookSpawn(ledger, hire);
          hired.set(order.id, (hired.get(order.id) ?? 0) + 1);
          graph.rooms[graph.roomName].energyAvailable -= opsBodyCost(order.body);
          idle.splice(idle.indexOf(spawn), 1);
        }
      }

      if (ledger.ticks >= RECONCILE_WINDOW) {
        const variances = reconcile(ledger);
        (Memory.opsVariance ?? (Memory.opsVariance = {}))[roomName] = variances;
        const gained =
          graph.rooms[graph.roomName].rcl === ledger.rcl0
            ? (graph.rooms[graph.roomName].rclProgress - ledger.progress0) / ledger.ticks
            : undefined;
        console.log(
          `[RECON] t${Game.time} ${roomName} RCL${graph.rooms[graph.roomName].rcl} ${
            graph.rooms[graph.roomName].rclProgress
          }/${graph.rooms[graph.roomName].rclProgressTotal} ` +
            `cp ${gained === undefined ? "?" : gained.toFixed(2)}/${(ledger.plannedCp / ledger.ticks).toFixed(2)} | ` +
            variances.map(describeVariance).join(" | ")
        );
        ledgers[roomName] = openLedger(
          Game.time,
          graph.rooms[graph.roomName].rcl,
          graph.rooms[graph.roomName].rclProgress
        );
      }
    }

    if (Object.keys(Game.spawns).length === 0) lookRound();

    resolveTraffic();
  } catch (err) {
    const e = err as Error;
    console.log(`[ops] LOOP ERROR: ${e.message}\n${e.stack ?? ""}`);
  }
};

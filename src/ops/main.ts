/**
 * src/ops/main.ts — the Rung 1 Nodes & Ops loop.
 *
 * Every tick:
 *   1. Build the NodeGraph (the one Game.* reader; attaches live handles)
 *   2. Replan (pure hypothetical chain search, cached for PLAN_INTERVAL)
 *   3. Once every room has planned, hand open jobs to idle creeps of other rooms; the rest join a crew at home
 *   4. Run each op directly from its node & creep handles
 *   5. Run the spawn queue (strict priority + one headcount)
 *   6. Accumulate actuals + CPU per op and reconcile against recorded predictions
 */
import "./ambient";
import {
  Home,
  assignCreeps,
  bestAdoption,
  chooseSpawn,
  crowdedJob,
  describeOpPlan,
  feedsSpawn,
  keepCrews,
  mustLeaveHome,
  offerRecycling,
  pickSpawn,
  planRoom,
  raidedRoom,
  savesEnergy,
  spawnShortfall,
  voyageKey
} from "./planner";
import { NodeGraph, Op, OpPlan, OpsBodyShape, WorldNode } from "./types";
import { OpOf, RunContext } from "./contract";
import { PLAN_INTERVAL, prepareOp, runOp, typeOf } from "./kinds";
import { beginTraffic, installTraffic, resolveTraffic, stepOffBusyTile } from "./traffic";
import {
  birthDirections,
  opsBodyCost,
  runCreepSpawning,
  runEvacuation,
  runFromKeepers,
  runHauling,
  runPioneer,
  runRetreat,
  runUnload,
  runUpgrading
} from "./ops";
import { bookPlan, bookRun, bookSpawn, describeVariance, openLedger, reconcile } from "./ledger";
import { buildNodeGraph, distTo, hasReachableHub, worldNodes } from "./nodes";
import { clearForeign, maybeActivateSafeMode } from "./upkeep";
import { computeRoomPlacement, planSpawnSpot } from "./placement";
import { spareCpu, tickRoomRanks } from "./roomRank";
import { Tile } from "./sacs";
import { bankReserve } from "./stock";
import { givenUpOn } from "./defs/recycle";
import { inPeril } from "./perils";
import { keepMemory } from "./keptMemory";
import { pinnedBoostStale } from "./defs/react";
import { pointsPerEnergy } from "./trade";
import { runOutposts } from "./outposts";
import { tilesLeft } from "./sites";
import { wakes } from "./waking";

const RECONCILE_WINDOW = 100;
const ORPHAN_GRACE = 30;

const deserted = new Set<string>();

/** A room under attack does not wait for its turn after a restart, nor one without a plan to go on with. */
const cannotWait = (room: string, plans: NonNullable<Memory["opsPlans"]>): boolean =>
  !plans[room] || (Memory.opsRooms?.[room]?.raid?.until ?? 0) > Game.time;

/** Once left, a home stays left until the raid is gone: turning back halfway meets it on the road. */
function leavesHome(graph: NodeGraph): boolean {
  const { roomName, raids } = graph;
  if (!raids[roomName]?.npc) deserted.delete(roomName);
  else if (mustLeaveHome(graph)) deserted.add(roomName);
  return deserted.has(roomName);
}

/** On its post in another room that is not raided itself. */
const postedAway = (graph: NodeGraph, op: Op | undefined, c: Creep): boolean =>
  c.room.name !== graph.roomName &&
  Boolean(c.memory.arrived) &&
  op !== undefined &&
  (op.kind === "guard" || ((op.kind === "mine" || op.kind === "reserve") && !raidedRoom(graph, op)));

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
  if (Game.time - (c.memory.idleSince ?? Game.time) < ORPHAN_GRACE) return;
  if (c.store[RESOURCE_ENERGY] === 0 || c.getActiveBodyparts(MOVE) === 0) return;
  const route = /^(?:haul|roadHaul):(.+)->(.+)$/.exec(c.memory.job ?? "");
  if (route) {
    const from = graph.nodes[route[1]];
    const to = graph.nodes[route[2]];
    if (!from || !to || from.id === to.id) return;
    c.memory.d = true;
    runHauling(from, to, c);
    return;
  }
  if (!c.memory.job?.startsWith("build:")) return;
  const local =
    c.room.controller?.my && c.room.storage && (c.room.storage.store?.getFreeCapacity?.(RESOURCE_ENERGY) ?? 0) > 0
      ? c.room.storage
      : undefined;
  const target =
    local ??
    graph.spawnNode?.stores?.find(s => (s.store?.getFreeCapacity?.(RESOURCE_ENERGY) ?? 0) > 0) ??
    graph.spawnNode?.refills?.find(s => (s.store?.getFreeCapacity?.(RESOURCE_ENERGY) ?? 0) > 0);
  if (target) runUnload(target, c);
}

function takeJob(c: Creep, job: string, room: string): void {
  if (c.memory.job?.startsWith("upgrade:") && job.startsWith("build:")) {
    c.memory.d = c.store.getFreeCapacity(RESOURCE_ENERGY) === 0;
  }
  c.memory.job = job;
  c.memory.opRoom = room;
  c.memory.arrived = false;
  delete c.memory.spare;
  delete c.memory.idleSince;
  delete c.memory.recycle;
}

/** Open jobs go to idle creeps first, the best saving first. What is left over is spawned. */
function adoptIdle(homes: Home[]): void {
  for (let best = bestAdoption(homes, distTo); best; best = bestAdoption(homes, distTo)) {
    const { creep, op, from, to } = best;
    takeJob(creep, op.id, to.graph.roomName);
    creep.memory.adopted = true;
    from.idle.splice(from.idle.indexOf(creep), 1);
    const old = from.graph.rooms[from.graph.roomName].creeps;
    old.splice(old.indexOf(creep), 1);
    to.graph.rooms[to.graph.roomName].creeps.push(creep);
  }
}

installTraffic();

/** Whoever no open job wants helps where the crowd is smallest, and stays on offer. */
function joinCrowds({ graph, plan, idle }: Home): void {
  for (const c of idle) {
    const job = crowdedJob(graph, plan, c);
    if (!job) continue;
    if (job !== c.memory.job) takeJob(c, job, graph.roomName);
    c.memory.spare = true;
  }
}

/** One room's error must not stop the others. */
function contain(where: string, work: () => void): void {
  try {
    work();
  } catch (err) {
    const e = err as Error;
    console.log(`[ops] LOOP ERROR ${where}: ${e.message}\n${e.stack ?? ""}`);
  }
}

interface PlannedRoom extends Home {
  room: Room;
  placement: ReturnType<typeof computeRoomPlacement> | null;
}

/** Null when the room has no plan yet and it is too early to make one. */
function planHome(room: Room, plans: NonNullable<Memory["opsPlans"]>): PlannedRoom | null {
  const roomName = room.name;
  const graph = buildNodeGraph(room);
  if (graph.pending && !plans[roomName]) return null;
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
    cached.voyage !== voyageKey(graph.voyage) ||
    (!hasLiveInflow && !cached.ops.some(o => o.heartbeat)) ||
    cachedSiteDone ||
    cached.ops.some(o => o.kind === "breach" && !graph.nodes[o.inputs.nodeId]?.sealed) ||
    pinnedBoostStale(cached.tick, Game.time, cached.ops, graph.rooms[roomName].creeps) ||
    (worldHasSite && !cachedHasSite);

  const replans = needsReplan && !graph.pending;
  const plan: OpPlan = replans
    ? offerRecycling(graph, keepCrews(graph, planRoom(graph, cached), cached), distTo)
    : cached;
  if (replans) {
    plans[roomName] = plan;
    if (Game.time === 1 || Game.time % 100 === 1) {
      console.log(describeOpPlan(plan));
    }
  }

  const idle: Creep[] = [];
  for (const [c, job] of assignCreeps(graph, plan, idle)) takeJob(c, job, roomName);
  return { graph, plan, idle, room, placement };
}

function runHome({ graph, plan, room, placement }: PlannedRoom): void {
  const roomName = room.name;
  const opsById = new Map<string, Op>();
  for (const op of plan.ops) opsById.set(op.id, op);

  const ledgers = Memory.opsLedger ?? (Memory.opsLedger = {});
  const ledger =
    ledgers[roomName] ??
    (ledgers[roomName] = openLedger(
      Game.time,
      graph.rooms[graph.roomName].rcl,
      graph.rooms[graph.roomName].rclProgress
    ));
  const ctx: RunContext = {
    graph,
    sacs: placement?.sacs ?? [],
    onStation: new Map(),
    wanted: new Map(plan.ops.map(o => [o.id, typeOf(o.kind).traits.casual ? 0 : o.target]))
  };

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

  const leaving = leavesHome(graph);
  const recycling = plan.ops.find((o): o is OpOf<"recycle"> => o.kind === "recycle");
  const returning = new Set(recycling?.inputs.creeps.map(c => c.name));
  for (const c of graph.rooms[graph.roomName].creeps) {
    if (leaving && !c.spawning && !postedAway(graph, opsById.get(c.memory.job ?? ""), c)) {
      runEvacuation(c);
      continue;
    }
    if (c.spawning || !c.memory.job) continue;
    const op = opsById.get(c.memory.job);
    if (!op) {
      c.memory.idleSince = c.memory.idleSince ?? Game.time;
      if (!returning.has(c.name) || !givenUpOn(c, Game.time)) finishLoad(c, graph);
      stepOffBusyTile(c);
      continue;
    }
    delete c.memory.idleSince;
    if (op.kind === "recycle") continue;
    if (op.kind !== "hunt" && inPeril(c.pos.roomName, c.pos.x, c.pos.y)) {
      const c0 = Game.cpu.getUsed();
      runFromKeepers(c);
      bookRun(ledger, op, { cpu: Game.cpu.getUsed() - c0, gave: [], idle: true });
      continue;
    }
    const raided = raidedRoom(graph, op);
    if (raided && graph.spawnNode && !(c.memory.d && c.room.name !== raided)) {
      const c0 = Game.cpu.getUsed();
      runRetreat(graph.spawnNode, raided, c);
      bookRun(ledger, op, { cpu: Game.cpu.getUsed() - c0, gave: [], idle: true });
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
    const onPost = op.kind === "react";
    if (sameTile && !onPost && res.gave.every(a => a.amount === 0)) {
      const isHaul = op.kind === "haul" || op.kind === "roadHaul";
      const isMobile =
        isHaul || op.kind === "work" || op.kind === "reserve" || op.kind === "fill" || op.kind === "haulMineral";
      if (c.getActiveBodyparts(MOVE) === 0) res.idle = true;
      else if ((isHaul || op.kind === "fill" || op.kind === "haulMineral") && !c.memory.d && c.fatigue === 0) {
        res.wait = true;
        if (isHaul || op.kind === "haulMineral") stepOffBusyTile(c);
      } else if (c.fatigue === 0 && (!c.memory.arrived || isMobile)) res.jam = true;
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
  for (const node of Object.values(graph.nodes)) {
    stock[`energy@${node.id}`] = node.bufferedEnergy;
    if (node.bufferedMineral !== undefined) stock[`mineral@${node.id}`] = node.bufferedMineral;
  }
  if (graph.spawnNode) stock[`energy@${graph.spawnNode.id}`] += graph.rooms[graph.roomName].energyAvailable;
  for (const c of graph.rooms[graph.roomName].creeps) {
    if (c.spawning || !c.memory.job) continue;
    const op = opsById.get(c.memory.job);
    if (!op) continue;
    const energy = c.store[RESOURCE_ENERGY] ?? 0;
    if (op.kind === "haul" || op.kind === "roadHaul") {
      const k = `energy@${op.inputs.supply.at}`;
      stock[k] = (stock[k] ?? 0) + energy;
    } else if (op.kind === "haulMineral") {
      const mk = `mineral@${op.inputs.supply.at}`;
      const mineral = c.memory.fetch ? 0 : Math.max(0, c.store.getUsedCapacity() - energy);
      stock[mk] = (stock[mk] ?? 0) + mineral;
      if (graph.spawnNode) {
        const ek = `energy@${graph.spawnNode.id}`;
        stock[ek] = (stock[ek] ?? 0) + energy;
      }
    }
  }
  const atWork = graph.rooms[graph.roomName].creeps.filter(
    c => c.memory.arrived && c.memory.job?.startsWith("upgrade:")
  );
  bookPlan(ledger, plan.ops, plan.expectedCpEt * pointsPerEnergy(atWork), onStation, stock);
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
    .filter(op => op.kind === "send" || op.kind === "sell" || op.kind === "bid")
    .sort((a, b) => b.priority - a.priority);
  for (const op of termOps) {
    const res = runOp(op, ctx);
    if (res) bookRun(ledger, op, res);
  }
  for (const op of plan.ops) {
    if (op.kind === "unclaim" || (op.kind === "recycle" && !leaving)) {
      const res = runOp(op, ctx);
      if (res) bookRun(ledger, op, res);
    }
  }

  // --- Spawn op: one strict priority queue, each order to the nearest idle spawn ---
  if (graph.spawnNode && graph.spawnNode.spawns && !leaving) {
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
    ledgers[roomName] = openLedger(Game.time, graph.rooms[graph.roomName].rcl, graph.rooms[graph.roomName].rclProgress);
  }
}

function runDisconnected(room: Room): void {
  const nodes = worldNodes();
  const sources = Object.values(nodes).filter(n => n.kind === "source" && n.room === room.name);
  if (sources.length === 0) return;
  const site = room.find(FIND_MY_CONSTRUCTION_SITES).find(s => s.structureType === STRUCTURE_SPAWN);
  if (!site && room.controller) {
    const spot = planSpawnSpot(room.name, [room.controller.pos, ...sources]);
    if (spot) room.createConstructionSite(spot.x, spot.y, STRUCTURE_SPAWN);
  }
  const crew = room.find(FIND_MY_CREEPS).filter(c => !c.spawning && c.getActiveBodyparts(WORK) > 0);
  const load = new Map<string, number>();
  const jobSource = (c: Creep): WorldNode | undefined => {
    const id = /(?:^(?:mine|work|haul|roadHaul):|<)(src:[^-]+)/.exec(c.memory.job ?? "")?.[1];
    return id ? sources.find(s => s.id === id) : undefined;
  };
  for (const c of crew) {
    const own = jobSource(c);
    if (own) load.set(own.id, (load.get(own.id) ?? 0) + 1);
  }
  for (const c of crew) {
    let source = jobSource(c);
    if (!source) {
      source = sources
        .slice()
        .sort(
          (a, b) =>
            (a.spots > 0 ? (load.get(a.id) ?? 0) / a.spots : Infinity) -
            (b.spots > 0 ? (load.get(b.id) ?? 0) / b.spots : Infinity)
        )[0];
      load.set(source.id, (load.get(source.id) ?? 0) + 1);
    }
    runPioneer(source, site, c);
  }
}

function forgetLostRooms(): void {
  for (const records of [Memory.opsPlans, Memory.opsLedger, Memory.opsVariance, Memory.opsSpawn]) {
    for (const room of Object.keys(records ?? {})) {
      if (!Game.rooms[room]?.controller?.my) delete records![room];
    }
  }
}

export function runObservers(homes: Home[]): void {
  const scheduled = new Set<string>();
  for (const { graph } of homes) {
    const observer = graph.observer;
    const targets = graph.observeTargets;
    if (!observer || !targets || targets.length === 0) continue;
    for (const target of targets) {
      if (scheduled.has(target)) continue;
      if (observer.observeRoom(target) === OK) {
        scheduled.add(target);
        break;
      }
    }
  }
}

const tick = (): void => {
  contain("empire", () => {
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

    forgetLostRooms();
    const plans = Memory.opsPlans ?? (Memory.opsPlans = {});
    const homes: PlannedRoom[] = [];
    const spawnless: Room[] = [];

    const owned: Room[] = [];
    for (const roomName of Object.keys(Game.rooms)) {
      const room = Game.rooms[roomName];
      if (!room.controller || !room.controller.my) continue;
      owned.push(room);
      if (!room.find(FIND_MY_SPAWNS).some(s => typeof s.isActive !== "function" || s.isActive())) {
        spawnless.push(room);
        continue;
      }

      if (!wakes(roomName, cannotWait(roomName, plans))) continue;
      contain(roomName, () => {
        const home = planHome(room, plans);
        if (home) homes.push(home);
      });
    }

    contain("safeMode", () => maybeActivateSafeMode(owned));
    for (const room of owned) contain(room.name, () => clearForeign(room));
    contain("observer", () => runObservers(homes));
    contain("adoption", () => adoptIdle(homes));
    for (const home of homes) {
      contain(home.room.name, () => {
        joinCrowds(home);
        runHome(home);
      });
    }

    if (homes.length > 0) {
      for (const room of spawnless) {
        contain(room.name, () => {
          if (!hasReachableHub(room.name)) runDisconnected(room);
        });
      }
    }

    runOutposts();

    resolveTraffic();

    if (typeof Game.cpu?.getUsed === "function") contain("roomRank", () => tickRoomRanks(spareCpu(Game.cpu)));
  });
};

export const loop = keepMemory(tick);

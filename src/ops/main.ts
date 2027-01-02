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
import {
  BUILD_POWER,
  CREEP_LIFE,
  FIGHT_PART_COST,
  HARVEST_POWER,
  KEEPER_SOURCE_RATE,
  PART_COST,
  SOURCE_RATE,
  SPAWN_RATE,
  bodyCost,
  buildRate
} from "../primitives";
import type { BuildBoost, UpgradeBoost } from "../sizing";
import {
  BuildSpawnDemand,
  CreditMemoryHost,
  DarkPoolSpawnOrder,
  HunterSpawnDemand,
  OpsCreditAccountConfig,
  OpsCreditMemory,
  RawBuyerCandidate,
  RoomDarkState,
  SpawnLendDemand,
  SpawnLendRoomState,
  UpgradeSpawnDemand,
  applyDarkPoolSend,
  applyDarkPoolSpawn,
  defaultRoomCreditPolicy,
  electRawMineralBuyers,
  getDarkPoolExternalBudgets,
  getDarkPoolRawBuyers,
  getDarkPoolResidualUses,
  planDarkPool,
  planDarkPoolSpawns,
  rankDripScale,
  readCreditLedger,
  resetDarkPoolRawBuyers,
  setDarkPoolExternalBudgets,
  setDarkPoolRawBuyers,
  setDarkPoolResidualUses,
  settleCreditLedger,
  writeCreditLedger
} from "./darkPool";
import {
  CPU_LOG_SEGMENT,
  CpuLoopError,
  CpuTickSample,
  OpCpuBudgetSummary,
  getRecentCpuSamples,
  recordCpuTelemetryTick,
  summarizeOpCpuBudget,
  varianceSnapshot
} from "./cpu";
import {
  DEFAULT_BUILD_ENERGY_ET,
  DEFAULT_MIN_MAJOR_SITE_PROGRESS,
  ATTACK_BOOSTS as LEND_ATTACK_BOOSTS,
  BUILD_BOOSTS as LEND_BUILD_BOOSTS,
  HEAL_BOOSTS as LEND_HEAL_BOOSTS,
  MOVE_BOOSTS as LEND_MOVE_BOOSTS,
  UPGRADE_BOOSTS as LEND_UPGRADE_BOOSTS,
  siteLendPriority
} from "./boostLend";
import {
  DEFAULT_ENERGY_RESERVE,
  MineralSendPlan,
  RoomMineralState,
  mineralSendCost,
  roomLinearDistance
} from "./boostShare";
import { Goods, recipeOf } from "./labs";
import {
  Home,
  SPAWN_HEADROOM,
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
import { MARKET_CUT, boostWorth, effectiveWorth, gainOf, pointsPerEnergy } from "./trade";
import { MIN_LOT, Market, Use, creditWorth, worthOf } from "./worth";
import { MarketLogRoomSummary, recordMarketLog } from "./marketLog";
import { NodeGraph, Op, OpPlan, OpsBodyShape, WorldNode } from "./types";
import { OpOf, RunContext } from "./contract";
import { PLAN_INTERVAL, prepareOp, runOp, typeOf } from "./kinds";
import {
  RoomLedger,
  bookPlan,
  bookRun,
  bookSpawn,
  describeCrewShortfalls,
  describeVariance,
  openLedger,
  reconcile
} from "./ledger";
import { bankFlow, bankReserve } from "./stock";
import {
  beginTraffic,
  clearMoveCache,
  installTraffic,
  resolveTraffic,
  stashMoveMemory,
  stepOffBusyTile
} from "./traffic";
import {
  birthDirections,
  opsBodyCost,
  runBuilding,
  runCreepSpawning,
  runEvacuation,
  runFromKeepers,
  runHauling,
  runPioneer,
  runRetreat,
  runUnload,
  runUpgrading
} from "./ops";
import {
  boostDemandNeedsReplan,
  boostMinTtl,
  boostMinerals,
  boostPartType,
  pinnedBoostStale,
  stepBoost,
  unboostedParts,
  waitsAtLab
} from "./defs/react";
import { buildNodeGraph, distTo, hasReachableHub, huntBoostNeeds, marketHistory, worldNodes } from "./nodes";
import { clearForeign, maybeActivateSafeMode } from "./upkeep";
import { clearLegacyEphemeralMemory, getOpsLedgers, getOpsPlans, getOpsVariance } from "./ambient";
import { computeRoomPlacement, planSpawnSpot } from "./placement";
import { deferWake, shouldWakeAtOnce, wakes } from "./waking";
import { spareCpu, tickRoomRanks } from "./roomRank";
import { BATCH } from "./chemistry";
import type { BoostDose } from "./trade";
import { NEWS_EVERY } from "./shards";
import { Tile } from "./sacs";
import { givenUpOn } from "./defs/recycle";
import { inPeril } from "./perils";
import { keepMemory } from "./keptMemory";
import { moveToward } from "./defs/move";
import { opsBodyList } from "./defs/spawn";
import { runHunting } from "./defs/hunt";
import { runOutposts } from "./outposts";
import { runSending } from "./defs/send";
import { storageOf } from "./defs/shared";
import { tilesLeft } from "./sites";

const RECONCILE_WINDOW = 100;
const ORPHAN_GRACE = 30;
const OBSTACLE_TYPE_SET = new Set<string>(OBSTACLE_OBJECT_TYPES as string[]);

const deserted = new Set<string>();

function hasPositiveAmount(gave: readonly { amount: number }[]): boolean {
  for (const item of gave) {
    if (item.amount !== 0) return true;
  }
  return false;
}

function hasBoostedWork(c: Creep): boolean {
  const body = c.body;
  if (!Array.isArray(body)) return false;
  for (const p of body) {
    if (p.type === WORK && p.boost) return true;
  }
  return false;
}

const STOCK_KEY_CACHE_MAX = 2048;
let energyKeyCacheSize = 0;
let mineralKeyCacheSize = 0;
const energyKeyCache = new Map<string, string>();
const mineralKeyCache = new Map<string, string>();

function energyStockKey(id: string): string {
  let k = energyKeyCache.get(id);
  if (k === undefined) {
    if (energyKeyCacheSize >= STOCK_KEY_CACHE_MAX) {
      energyKeyCache.clear();
      energyKeyCacheSize = 0;
    }
    k = `energy@${id}`;
    energyKeyCache.set(id, k);
    energyKeyCacheSize += 1;
  }
  return k;
}

function mineralStockKey(id: string): string {
  let k = mineralKeyCache.get(id);
  if (k === undefined) {
    if (mineralKeyCacheSize >= STOCK_KEY_CACHE_MAX) {
      mineralKeyCache.clear();
      mineralKeyCacheSize = 0;
    }
    k = `mineral@${id}`;
    mineralKeyCache.set(id, k);
    mineralKeyCacheSize += 1;
  }
  return k;
}

const RAW_BOOST_MINERALS = new Set<string>(["H", "O", "U", "L", "K", "Z", "X"]);
const runAtWork: Creep[] = [];

const bodyShapeCache = new Map<string, { id: string; hitsMax: number; shape: OpsBodyShape }>();
const lastPosCache = new Map<string, { lp: number; lr: string; id?: string; tick: number }>();

export function lastOpTick(name: string): number | undefined {
  return lastPosCache.get(name)?.tick;
}

if (typeof global !== "undefined") {
  (global as { lastOpTick?: (name: string) => number | undefined }).lastOpTick = lastOpTick;
}

function activeBodyShape(c: Creep): OpsBodyShape {
  const id = c.id;
  const name = c.name;
  const hitsMax = c.hitsMax;
  const undamaged = typeof hitsMax === "number" && c.hits === hitsMax;
  if (undamaged && id && name) {
    const cached = bodyShapeCache.get(name);
    if (cached && cached.id === id && cached.hitsMax === hitsMax) return cached.shape;
  }
  let shape: OpsBodyShape;
  if (!Array.isArray(c.body)) {
    shape = {
      work: c.getActiveBodyparts(WORK),
      carry: c.getActiveBodyparts(CARRY),
      move: c.getActiveBodyparts(MOVE),
      claim: c.getActiveBodyparts(CLAIM),
      ranged: c.getActiveBodyparts(RANGED_ATTACK),
      attack: c.getActiveBodyparts(ATTACK),
      heal: c.getActiveBodyparts(HEAL)
    };
  } else {
    let work = 0;
    let carry = 0;
    let move = 0;
    let claim = 0;
    let ranged = 0;
    let attack = 0;
    let heal = 0;
    for (const part of c.body) {
      if (part.hits <= 0) continue;
      const t = part.type;
      if (t === WORK) work++;
      else if (t === CARRY) carry++;
      else if (t === MOVE) move++;
      else if (t === CLAIM) claim++;
      else if (t === RANGED_ATTACK) ranged++;
      else if (t === ATTACK) attack++;
      else if (t === HEAL) heal++;
    }
    shape = { work, carry, move, claim, ranged, attack, heal };
  }
  if (undamaged && id && name) {
    bodyShapeCache.set(name, { id, hitsMax, shape });
  }
  return shape;
}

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

const tickLoopErrors: CpuLoopError[] = [];

interface HomePhaseTiming {
  nodes: number;
  placement: number;
  plan: number;
  replans: number;
}

const cpuUsedNow = (): number =>
  typeof Game !== "undefined" && typeof Game.cpu?.getUsed === "function" ? Game.cpu.getUsed() : 0;

/** One room's error must not stop the others. */
function contain(where: string, work: () => void): void {
  try {
    work();
  } catch (err) {
    const e = err as Error;
    tickLoopErrors.push({
      tick: typeof Game !== "undefined" ? Game.time : 0,
      where,
      message: String(e.message ?? e).slice(0, 160)
    });
    console.log(`[ops] LOOP ERROR ${where}: ${e.message}\n${e.stack ?? ""}`);
  }
}

export interface PlannedRoom extends Home {
  room: Room;
  placement: ReturnType<typeof computeRoomPlacement> | null;
}

/** Null when the room has no plan yet and it is too early to make one. */
function planHome(
  room: Room,
  plans: Record<string, OpPlan>,
  unboostedLentRooms?: Set<string>,
  empireLabPartners?: Partial<Record<ResourceConstant, number>>,
  timing?: HomePhaseTiming
): PlannedRoom | null {
  const roomName = room.name;
  const cNodes0 = cpuUsedNow();
  const graph = buildNodeGraph(room);
  if (timing) timing.nodes += Math.max(0, cpuUsedNow() - cNodes0);
  if (empireLabPartners) graph.empireLabPartners = empireLabPartners;
  if (graph.pending && !plans[roomName]) return null;
  const cPlace0 = cpuUsedNow();
  const placement = graph.spawnNode ? computeRoomPlacement(graph) : null;
  if (timing) timing.placement += Math.max(0, cpuUsedNow() - cPlace0);
  const roomCreeps = graph.rooms[roomName].creeps;
  if (graph.spawnNode) {
    const spot = placement?.storage;
    let blocked = false;
    if (spot) {
      for (const st of room.lookForAt(LOOK_STRUCTURES, spot.x, spot.y)) {
        if (OBSTACLE_TYPE_SET.has(st.structureType)) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        for (const cs of room.lookForAt(LOOK_CONSTRUCTION_SITES, spot.x, spot.y)) {
          if (OBSTACLE_TYPE_SET.has(cs.structureType)) {
            blocked = true;
            break;
          }
        }
      }
    }
    if (spot && !blocked) graph.spawnNode.bank = { x: spot.x, y: spot.y, room: roomName };
    let hasFiller = false;
    for (const c of roomCreeps) {
      if (!c.spawning && (c.memory.job?.startsWith("fill:") ?? false) && c.getActiveBodyparts(CARRY) > 0) {
        hasFiller = true;
        break;
      }
    }
    graph.spawnNode.filler = hasFiller;
    graph.spawnNode.reserve = bankReserve(graph);
  }
  const cPlan0 = cpuUsedNow();
  const cached = plans[roomName];
  let needsReplan = !cached;
  if (cached) {
    needsReplan =
      Game.time - cached.tick >= PLAN_INTERVAL ||
      cached.colony !== graph.colony?.room ||
      cached.voyage !== voyageKey(graph.voyage) ||
      (cached.energyCap !== undefined && cached.energyCap !== room.energyCapacityAvailable);
    if (!needsReplan) {
      let cachedHasSite = false;
      let hasHeartbeat = false;
      let hasActiveReact = false;
      const ops = cached.ops;
      for (const o of ops) {
        if (o.heartbeat) hasHeartbeat = true;
        if (o.kind === "build") {
          cachedHasSite = true;
          const { room: sr, x, y, structureType, tiles } = (o as OpOf<"build">).inputs.site;
          let done = false;
          if (tiles) {
            done = tilesLeft(graph, sr, tiles).length === 0;
          } else {
            const srRoom = Game.rooms[sr];
            if (srRoom) {
              for (const st of srRoom.lookForAt(LOOK_STRUCTURES, x, y)) {
                if (st.structureType === structureType) {
                  done = true;
                  break;
                }
              }
            }
          }
          if (done) {
            needsReplan = true;
            break;
          }
        } else if (o.kind === "breach" && !graph.nodes[(o as OpOf<"breach">).inputs.nodeId]?.sealed) {
          needsReplan = true;
          break;
        } else if (o.kind === "react" && !o.retiring) {
          hasActiveReact = true;
        }
      }
      if (!needsReplan && graph.openSites.length > 0 && !cachedHasSite) needsReplan = true;
      if (!needsReplan && !hasHeartbeat && !feedsSpawn(graph, ops)) needsReplan = true;
      if (!needsReplan && pinnedBoostStale(cached.tick, Game.time, ops, roomCreeps)) needsReplan = true;
      if (
        !needsReplan &&
        boostDemandNeedsReplan(cached.tick, Game.time, ops, roomCreeps, graph.labNode, room.storage)
      ) {
        needsReplan = true;
      }
      if (!needsReplan && !hasActiveReact) {
        if (unboostedLentRooms !== undefined) {
          if (unboostedLentRooms.has(roomName)) needsReplan = true;
        } else {
          for (const creep of roomCreeps) {
            const cm = creep.memory;
            if (cm.lendFrom === roomName && cm.lendTo && !cm.lendBoosted && lentCompoundsOf(cm).length > 0) {
              needsReplan = true;
              break;
            }
          }
        }
      } else if (
        !needsReplan &&
        hasActiveReact &&
        (unboostedLentRooms === undefined || unboostedLentRooms.has(roomName))
      ) {
        const reactOp = ops.find((o): o is OpOf<"react"> => o.kind === "react" && !o.retiring);
        const reqBoost = reactOp?.inputs.boost;
        if (reqBoost?.creepId && reqBoost.mineral) {
          const target = roomCreeps.find(c => c.id === reqBoost.creepId);
          const part = target ? boostPartType(reqBoost.mineral) : null;
          if (
            target &&
            part &&
            target.memory.lendFrom === roomName &&
            target.memory.lendTo &&
            !target.memory.lendBoosted &&
            unboostedParts(target, part) === 0 &&
            lentCompoundsOf(target.memory).some(m => {
              const mp = boostPartType(m);
              return Boolean(mp && unboostedParts(target, mp) > 0);
            })
          ) {
            needsReplan = true;
          }
        }
      }
    }
  }

  const replans = needsReplan && !graph.pending;
  const plan: OpPlan = replans
    ? offerRecycling(graph, keepCrews(graph, planRoom(graph, cached), cached), distTo)
    : cached;
  if (replans) {
    plan.energyCap = room.energyCapacityAvailable;
    if (timing) timing.replans += 1;
    plans[roomName] = plan;
    if (Game.time === 1 || Game.time % 100 === 1) {
      console.log(describeOpPlan(plan));
    }
  }

  const idle: Creep[] = [];
  for (const [c, job] of assignCreeps(graph, plan, idle)) takeJob(c, job, roomName);
  if (timing) timing.plan += Math.max(0, cpuUsedNow() - cPlan0);
  return { graph, plan, idle, room, placement };
}

interface PreparedHome {
  graph: NodeGraph;
  plan: OpPlan;
  room: Room;
  roomState: NodeGraph["rooms"][string];
  roomCreeps: Creep[];
  ops: Op[];
  opsById: Map<string, Op>;
  wanted: Map<string, number>;
  onStation: Map<string, OpsBodyShape[]>;
  returning: Set<string>;
  hasReturning: boolean;
  spawnTowerOps: Op[];
  linkOps: OpOf<"link">[];
  termOps: Op[];
  postOps: Op[];
  ledgers: Record<string, RoomLedger>;
  ledger: RoomLedger;
  ctx: RunContext;
  storageCapped: boolean;
  leaving: boolean;
  lentBoostedWork: number;
  deferLocalUpgraders: boolean;
}

interface WorldOpEntry {
  op: Op;
  home: PreparedHome;
}

const isCreepOp = (kind: Op["kind"]): boolean =>
  kind !== "recycle" &&
  kind !== "spawn" &&
  kind !== "tower" &&
  kind !== "link" &&
  kind !== "send" &&
  kind !== "sell" &&
  kind !== "buy" &&
  kind !== "bid" &&
  kind !== "offer" &&
  kind !== "unclaim";

function prepareHomeRun(
  { graph, plan, room, placement }: PlannedRoom,
  lentCreeps: readonly Creep[] | undefined,
  worldOps: Map<string, WorldOpEntry>
): PreparedHome {
  const roomName = room.name;
  const roomState = graph.rooms[roomName];
  const roomCreeps = roomState.creeps;
  const ops = plan.ops;
  const opsById = new Map<string, Op>();
  const wanted = new Map<string, number>();
  const onStation = new Map<string, OpsBodyShape[]>();
  const spawnTowerOps: Op[] = [];
  const linkOps: OpOf<"link">[] = [];
  const termOps: Op[] = [];
  const postOps: Op[] = [];
  let recycling: OpOf<"recycle"> | undefined;
  let hasBrokeMinHaul = false;
  for (const op of ops) {
    opsById.set(op.id, op);
    wanted.set(op.id, typeOf(op.kind).traits.casual ? 0 : op.target);
    const kind = op.kind;
    if (kind === "spawn" || kind === "tower") {
      spawnTowerOps.push(op);
    } else if (kind === "recycle") {
      if (!recycling) recycling = op as OpOf<"recycle">;
      postOps.push(op);
    } else if (kind === "minHaul") {
      if ((op as OpOf<"minHaul">).inputs.broke) hasBrokeMinHaul = true;
    } else if (kind === "link") {
      linkOps.push(op as OpOf<"link">);
    } else if (kind === "send" || kind === "sell" || kind === "buy" || kind === "bid" || kind === "offer") {
      termOps.push(op);
    } else if (kind === "unclaim") {
      postOps.push(op);
    }
  }

  const ledgers = getOpsLedgers();
  const ledger = ledgers[roomName] ?? (ledgers[roomName] = openLedger(Game.time, roomState.rcl, roomState.rclProgress));
  const ctx: RunContext = {
    graph,
    sacs: placement?.sacs ?? [],
    onStation,
    wanted
  };

  if (graph.spawnNode) {
    graph.spawnNode.short = spawnShortfall(graph, plan);
    graph.spawnNode.saving = savesEnergy(graph, plan);
    graph.spawnNode.broke = hasBrokeMinHaul;
  }
  for (const op of ops) prepareOp(op, ctx);

  let storageCapped = false;
  if (roomState.rcl === 8) {
    const stores = graph.spawnNode?.stores;
    if (stores) {
      for (const s of stores) {
        if (s.structureType === STRUCTURE_STORAGE) {
          storageCapped = (s.store?.getFreeCapacity?.(RESOURCE_ENERGY) ?? 0) < 10000;
          break;
        }
      }
    }
  }

  const leaving = leavesHome(graph);
  const returning = new Set<string>();
  let hasReturning = false;
  if (recycling && recycling.inputs.creeps.length > 0) {
    for (const c of recycling.inputs.creeps) returning.add(c.name);
    hasReturning = true;
  }
  const ctrlPos = graph.controllerNode;
  let lentBoostedWork = 0;
  if (lentCreeps !== undefined) {
    for (const c of lentCreeps) {
      if (
        c.spawning ||
        c.memory.lendTo !== roomName ||
        c.memory.lendKind === "build" ||
        c.memory.lendKind === "hunter" ||
        !c.memory.lendBoosted ||
        !hasBoostedWork(c) ||
        c.room.name !== roomName
      ) {
        continue;
      }
      if (ctrlPos && Math.max(Math.abs(c.pos.x - ctrlPos.x), Math.abs(c.pos.y - ctrlPos.y)) > 5) continue;
      lentBoostedWork += c.getActiveBodyparts(WORK);
    }
  } else {
    const gameCreeps = Game.creeps;
    for (const name in gameCreeps) {
      const c = gameCreeps[name];
      if (
        c.spawning ||
        c.memory.lendTo !== roomName ||
        c.memory.lendKind === "build" ||
        c.memory.lendKind === "hunter" ||
        !c.memory.lendBoosted ||
        !hasBoostedWork(c) ||
        c.room.name !== roomName
      ) {
        continue;
      }
      if (ctrlPos && Math.max(Math.abs(c.pos.x - ctrlPos.x), Math.abs(c.pos.y - ctrlPos.y)) > 5) continue;
      lentBoostedWork += c.getActiveBodyparts(WORK);
    }
  }
  let deferLocalUpgraders = false;
  if (lentBoostedWork > 0 && (ctrlPos?.bufferedEnergy ?? 0) < 1500) {
    let ctrlNearFull = false;
    const ctrlStores = ctrlPos?.stores;
    if (ctrlStores) {
      for (const s of ctrlStores) {
        if ((s.store?.getFreeCapacity?.(RESOURCE_ENERGY) ?? 0) < 200) {
          ctrlNearFull = true;
          break;
        }
      }
    }
    deferLocalUpgraders = !ctrlNearFull;
  }

  const prepared: PreparedHome = {
    graph,
    plan,
    room,
    roomState,
    roomCreeps,
    ops,
    opsById,
    wanted,
    onStation,
    returning,
    hasReturning,
    spawnTowerOps,
    linkOps,
    termOps,
    postOps,
    ledgers,
    ledger,
    ctx,
    storageCapped,
    leaving,
    lentBoostedWork,
    deferLocalUpgraders
  };

  for (const op of ops) {
    if (isCreepOp(op.kind) && !worldOps.has(op.id)) {
      worldOps.set(op.id, { op, home: prepared });
    }
  }

  return prepared;
}

function dispatchCreepOp(c: Creep, ownHome: PreparedHome | undefined, worldOps: Map<string, WorldOpEntry>): void {
  const mem = c.memory;
  const job = mem.job;
  const ownOp = ownHome && job ? ownHome.opsById.get(job) : undefined;
  const entry: WorldOpEntry | undefined =
    ownHome && ownOp ? { op: ownOp, home: ownHome } : job ? worldOps.get(job) : undefined;
  if (ownHome && ownHome.leaving && !c.spawning && !postedAway(ownHome.graph, entry?.op, c)) {
    runEvacuation(c);
    return;
  }
  if (c.spawning || !job || mem.lendTo) return;
  if (!entry) {
    if (ownHome) {
      mem.idleSince = mem.idleSince ?? Game.time;
      if (!ownHome.hasReturning || !ownHome.returning.has(c.name) || !givenUpOn(c, Game.time)) {
        finishLoad(c, ownHome.graph);
      }
      stepOffBusyTile(c);
    }
    return;
  }
  const { op, home } = entry;
  const { graph, ledger, ctx, storageCapped, deferLocalUpgraders } = home;
  if (!ownHome && home.leaving && !postedAway(graph, op, c)) {
    runEvacuation(c);
    return;
  }
  if (mem.idleSince !== undefined) delete mem.idleSince;
  const kind = op.kind;
  if (kind === "recycle") return;
  if (deferLocalUpgraders && kind === "upgrade" && !hasBoostedWork(c)) {
    return;
  }
  if (kind !== "hunt" && inPeril(c.pos.roomName, c.pos.x, c.pos.y)) {
    const c0 = Game.cpu.getUsed();
    runFromKeepers(c);
    bookRun(ledger, op, { cpu: Game.cpu.getUsed() - c0, gave: [], idle: true });
    return;
  }
  const raided = raidedRoom(graph, op);
  if (raided && graph.spawnNode && !(mem.d && c.room.name !== raided)) {
    const c0 = Game.cpu.getUsed();
    runRetreat(graph.spawnNode, raided, c);
    bookRun(ledger, op, { cpu: Game.cpu.getUsed() - c0, gave: [], idle: true });
    return;
  }
  if (storageCapped && op.retiring && (kind === "mine" || kind === "haul" || kind === "roadHaul")) {
    bookRun(ledger, op, { cpu: 0, gave: [], idle: true });
    return;
  }
  const res = runOp(op, ctx, c);
  if (!res) return;
  const pos = c.pos;
  const curRoom = c.room.name;
  const posKey = pos.x * 50 + pos.y;
  const prevPos = lastPosCache.get(c.name);
  const sameTile =
    prevPos !== undefined &&
    (prevPos.id === undefined || c.id === undefined || prevPos.id === c.id) &&
    prevPos.lr === curRoom &&
    prevPos.lp === posKey;
  if (prevPos) {
    prevPos.lp = posKey;
    prevPos.lr = curRoom;
    prevPos.id = c.id;
    prevPos.tick = Game.time;
  } else {
    lastPosCache.set(c.name, { lp: posKey, lr: curRoom, id: c.id, tick: Game.time });
  }
  if (mem.lp !== undefined) delete mem.lp;
  if (mem.lr !== undefined) delete mem.lr;
  // eslint-disable-next-line no-underscore-dangle
  if (mem._move !== undefined) stashMoveMemory(c.name, mem);
  if (sameTile && kind !== "react" && !res.idle && !hasPositiveAmount(res.gave)) {
    const isHaul = kind === "haul" || kind === "roadHaul";
    const isMobile = isHaul || kind === "work" || kind === "reserve" || kind === "fill" || kind === "haulMineral";
    if (c.getActiveBodyparts(MOVE) === 0) res.idle = true;
    else if ((isHaul || kind === "fill" || kind === "haulMineral") && !mem.d && c.fatigue === 0) {
      res.wait = true;
      if (isHaul || kind === "haulMineral") stepOffBusyTile(c);
    } else if (c.fatigue === 0 && (!mem.arrived || isMobile)) res.jam = true;
    else res.idle = true;
  }
  bookRun(ledger, op, res);
}

function finishHomeRun(h: PreparedHome): void {
  const {
    graph,
    plan,
    room,
    roomState,
    roomCreeps,
    ops,
    opsById,
    onStation,
    spawnTowerOps,
    linkOps,
    termOps,
    postOps,
    ledgers,
    ledger,
    ctx,
    leaving,
    lentBoostedWork
  } = h;
  const roomName = room.name;

  clearPosts(room, graph.spawnNode, plan);

  const stock: Record<string, number> = {};
  const graphNodes = graph.nodes;
  for (const id in graphNodes) {
    const node = graphNodes[id];
    stock[energyStockKey(id)] = node.bufferedEnergy;
    if (node.bufferedMineral !== undefined) stock[mineralStockKey(id)] = node.bufferedMineral;
  }
  const spawnNodeId = graph.spawnNode?.id;
  const spawnEnergyKey = spawnNodeId ? energyStockKey(spawnNodeId) : "";
  if (spawnNodeId) stock[spawnEnergyKey] += roomState.energyAvailable;
  runAtWork.length = 0;
  for (const c of roomCreeps) {
    const mem = c.memory;
    const job = mem.job;
    const arrived = mem.arrived;
    if (arrived && job?.startsWith("upgrade:")) runAtWork.push(c);
    if (c.spawning || !job) continue;
    if (arrived) {
      const shape = activeBodyShape(c);
      let list = onStation.get(job);
      if (!list) {
        list = [];
        onStation.set(job, list);
      }
      list.push(shape);
    }
    const op = opsById.get(job);
    if (!op) continue;
    const kind = op.kind;
    if (kind === "haul" || kind === "roadHaul") {
      const k = energyStockKey(op.inputs.supply.at);
      stock[k] = (stock[k] ?? 0) + (c.store[RESOURCE_ENERGY] ?? 0);
    } else if (kind === "haulMineral") {
      const energy = c.store[RESOURCE_ENERGY] ?? 0;
      const mk = mineralStockKey(op.inputs.supply.at);
      const mineral = mem.fetch ? 0 : Math.max(0, c.store.getUsedCapacity() - energy);
      stock[mk] = (stock[mk] ?? 0) + mineral;
      if (spawnNodeId) {
        stock[spawnEnergyKey] = (stock[spawnEnergyKey] ?? 0) + energy;
      }
    }
  }
  bookPlan(ledger, ops, plan.expectedCpEt * pointsPerEnergy(runAtWork), onStation, stock);
  for (const op of spawnTowerOps) {
    const res = runOp(op, ctx);
    if (res) bookRun(ledger, op, res);
  }

  // --- Execute bodiless structure ops (links) directly from node handles ---
  // Prioritize unbuffered source/relay links (fullest first) ahead of storage-backed
  // spawn->ctrl links so incoming sources never overflow while waiting on ctrlLink space.
  if (linkOps.length > 0) {
    if (linkOps.length > 1) {
      const stored = (id: string): number => graph.nodes[id]?.link?.store[RESOURCE_ENERGY] ?? 0;
      linkOps.sort((a, b) => {
        const aIsSpawn = a.inputs.supply.at === spawnNodeId ? 1 : 0;
        const bIsSpawn = b.inputs.supply.at === spawnNodeId ? 1 : 0;
        if (aIsSpawn !== bIsSpawn) return aIsSpawn - bIsSpawn;
        return stored(b.inputs.supply.at) - stored(a.inputs.supply.at);
      });
    }
    for (const op of linkOps) {
      const res = runOp(op, ctx);
      if (res) bookRun(ledger, op, res);
    }
  }

  if (termOps.length > 0) {
    if (termOps.length > 1) termOps.sort((a, b) => b.priority - a.priority);
    const rawBuyers = getDarkPoolRawBuyers();
    for (const op of termOps) {
      if (op.kind === "bid" || op.kind === "buy") {
        const opResource = op.inputs.resource as string;
        const buyer = RAW_BOOST_MINERALS.has(opResource) ? rawBuyers[opResource] : undefined;
        if (buyer && buyer !== roomName) continue;
      }
      const res = runOp(op, ctx);
      if (res) bookRun(ledger, op, res);
    }
  }
  if (postOps.length > 0) {
    for (const op of postOps) {
      if (op.kind === "unclaim" || (op.kind === "recycle" && !leaving)) {
        const res = runOp(op, ctx);
        if (res) bookRun(ledger, op, res);
      }
    }
  }

  // --- Spawn op: one strict priority queue, each order to the nearest idle spawn ---
  if (graph.spawnNode && graph.spawnNode.spawns && !leaving) {
    let idle: StructureSpawn[] | null = null;
    for (const s of graph.spawnNode.spawns) {
      if (!s.spawning) {
        if (!idle) idle = [s];
        else idle.push(s);
      }
    }
    if (idle) {
      const reserved: Tile[] = [];
      for (const o of spawnTowerOps) {
        if (o.kind === "spawn" && o.inputs.posts) {
          for (const p of o.inputs.posts) reserved.push(p);
        }
      }
      const postTiles: Tile[] = reserved.slice();
      if (graph.spawnNode.post) postTiles.push(graph.spawnNode.post);
      for (const n of graph.sourceNodes) {
        if (n.room === roomName && n.posts) {
          for (const p of n.posts) postTiles.push(p);
        }
      }
      const walks = graph.spawnNode.walks ?? {};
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
            energy: roomState.energyAvailable,
            capacity: roomState.energyCapacityAvailable
          };
        } else if (hired.size === 0 && Memory.opsSpawn) {
          delete Memory.opsSpawn[roomName];
        }
        const order = pick?.ready ? pick.op : null;
        if (!order) break;
        if (order.kind === "upgrade" && lentBoostedWork > 0 && lentBoostedWork >= order.inputs.supply.rate) {
          queue = { ...queue, ops: queue.ops.filter(o => o !== order) };
          continue;
        }
        const hire = opsById.get(`spawn:${order.id}`);
        if (hire?.kind !== "spawn") {
          queue = { ...queue, ops: queue.ops.filter(o => o !== order) };
          continue;
        }
        const station = graph.nodes[hire.inputs.at];
        const toward = station && station.room === roomName ? { x: station.x, y: station.y } : undefined;
        // Only a spawn touching a free post can build a body without MOVE.
        const able: StructureSpawn[] = [];
        for (const s of idle) {
          if (birthDirections(s, hire.inputs, reserved, toward) !== null) able.push(s);
        }
        if (able.length === 0) {
          queue = { ...queue, ops: queue.ops.filter(o => o !== order) };
          continue;
        }
        const spawn = chooseSpawn(able, hire.inputs, walks, postTiles);
        if (!runCreepSpawning(spawn, hire, Game.time, reserved, toward).spawned) break;
        bookSpawn(ledger, hire);
        hired.set(order.id, (hired.get(order.id) ?? 0) + 1);
        roomState.energyAvailable -= opsBodyCost(order.body);
        idle.splice(idle.indexOf(spawn), 1);
      }
    }
  }

  if (ledger.ticks >= RECONCILE_WINDOW) {
    const variances = reconcile(ledger);
    const allVariances = getOpsVariance();
    allVariances[roomName] = variances;
    const gained =
      roomState.rcl === ledger.rcl0 ? (roomState.rclProgress - ledger.progress0) / ledger.ticks : undefined;
    console.log(
      `[RECON] t${Game.time} ${roomName} RCL${roomState.rcl} ${roomState.rclProgress}/${roomState.rclProgressTotal} ` +
        `cp ${gained === undefined ? "?" : gained.toFixed(2)}/${(ledger.plannedCp / ledger.ticks).toFixed(2)} | ` +
        variances.map(describeVariance).join(" | ")
    );
    const crewSummary = describeCrewShortfalls(allVariances);
    if (crewSummary) console.log(crewSummary);
    ledgers[roomName] = openLedger(Game.time, roomState.rcl, roomState.rclProgress);
  }
}

export function runHomes(homes: readonly PlannedRoom[], lentCreeps?: readonly Creep[]): void {
  const worldOps = new Map<string, WorldOpEntry>();
  const prepared: PreparedHome[] = [];
  for (const home of homes) {
    contain(home.room.name, () => {
      prepared.push(prepareHomeRun(home, lentCreeps, worldOps));
    });
  }
  const seen = new Set<string>();
  for (const h of prepared) {
    contain(h.room.name, () => {
      for (const c of h.roomCreeps) {
        seen.add(c.name);
        dispatchCreepOp(c, h, worldOps);
      }
    });
  }
  if (worldOps.size > 0) {
    const gameCreeps = Game.creeps;
    for (const name in gameCreeps) {
      if (seen.has(name)) continue;
      const c = gameCreeps[name];
      const job = c.memory.job;
      if (!job || !worldOps.has(job)) continue;
      const entry = worldOps.get(job)!;
      contain(entry.home.room.name, () => {
        dispatchCreepOp(c, undefined, worldOps);
      });
    }
  }
  for (const h of prepared) {
    contain(h.room.name, () => {
      finishHomeRun(h);
    });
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

function forgetInRecord(records: Record<string, unknown> | undefined, gameRooms: Record<string, Room>): void {
  if (!records) return;
  for (const room in records) {
    if (!gameRooms[room]?.controller?.my) delete records[room];
  }
}

function forgetLostRooms(): void {
  const gameRooms = Game.rooms;
  forgetInRecord(getOpsPlans(), gameRooms);
  forgetInRecord(getOpsLedgers(), gameRooms);
  forgetInRecord(getOpsVariance(), gameRooms);
  forgetInRecord(Memory.opsSpawn, gameRooms);
  const credits = readCreditLedger(Memory as unknown as CreditMemoryHost);
  if (credits) forgetInRecord(credits.accounts, gameRooms);
  const budgets = getDarkPoolExternalBudgets();
  const nextBudgets: Record<string, number> = {};
  let prunedBudgets = false;
  for (const room in budgets) {
    if (gameRooms[room]?.controller?.my) nextBudgets[room] = budgets[room];
    else prunedBudgets = true;
  }
  if (prunedBudgets) setDarkPoolExternalBudgets(nextBudgets);
  const residuals = getDarkPoolResidualUses();
  const nextResiduals: Record<string, Partial<Record<ResourceConstant, Use[]>>> = {};
  let prunedResiduals = false;
  for (const room in residuals) {
    if (gameRooms[room]?.controller?.my) nextResiduals[room] = residuals[room];
    else prunedResiduals = true;
  }
  if (prunedResiduals) setDarkPoolResidualUses(nextResiduals);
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

const UPGRADE_BOOSTS: ResourceConstant[] = ["XGH2O", "GH2O", "GH"];

function readStoreCounts(store: StoreDefinition | undefined): Partial<Record<ResourceConstant, number>> {
  const out: Partial<Record<ResourceConstant, number>> = {};
  if (!store) return out;
  for (const key of Object.keys(store) as ResourceConstant[]) {
    const val = store[key];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) out[key] = val;
  }
  return out;
}

function readLabCounts(graph: NodeGraph): Partial<Record<ResourceConstant, number>> {
  const out: Partial<Record<ResourceConstant, number>> = {};
  for (const lab of graph.labNode?.labs ?? []) {
    const res = lab.mineralType;
    if (!res) continue;
    const amt = lab.store[res] ?? 0;
    if (amt > 0) out[res] = (out[res] ?? 0) + amt;
  }
  return out;
}

function collectRecipeNeeds(target: string, batch: number, stock: Goods): Goods {
  const needed: Goods = {};
  const walk = (resource: string, amt: number, depth: number): void => {
    if (!resource || amt <= 0 || depth > 8) return;
    needed[resource] = Math.max(needed[resource] ?? 0, Math.ceil(amt));
    const recipe = recipeOf(resource);
    if (!recipe) return;
    const have = depth === 0 ? 0 : stock[resource] ?? 0;
    const missing = Math.max(0, amt - have);
    if (missing <= 0) return;
    for (const ingredient of recipe) walk(ingredient, missing, depth + 1);
  };
  walk(target, batch, 0);
  return needed;
}

function boostPartCount(op: Op, part: BodyPartConstant): number {
  const count = Math.max(1, op.target);
  if (part === WORK) return op.body.work * count;
  if (part === CARRY) return op.body.carry * count;
  if (part === MOVE) return op.body.move * count;
  if (part === ATTACK) return (op.body.attack ?? 0) * count;
  if (part === RANGED_ATTACK) return (op.body.ranged ?? 0) * count;
  if (part === HEAL) return (op.body.heal ?? 0) * count;
  if (part === CLAIM) return (op.body.claim ?? 0) * count;
  return 0;
}

function canExecuteSend(desk: StructureTerminal, op: OpOf<"send">): boolean {
  if ((desk.cooldown ?? 0) > 0 || op.inputs.amount <= 0) return false;
  const resource = op.inputs.resource ?? RESOURCE_ENERGY;
  const haveEnergy = desk.store[RESOURCE_ENERGY] ?? 0;
  return resource === RESOURCE_ENERGY
    ? haveEnergy >= op.inputs.amount + op.inputs.cost
    : (desk.store[resource] ?? 0) >= op.inputs.amount && haveEnergy >= op.inputs.cost;
}

function canExecuteSell(desk: StructureTerminal, op: OpOf<"sell">): boolean {
  if ((desk.cooldown ?? 0) > 0) return false;
  const sale = op.inputs;
  const order =
    typeof Game !== "undefined" && Game.market?.getOrderById ? Game.market.getOrderById(sale.orderId) : null;
  if (!order || order.price < sale.price) return false;
  const resource = sale.resource as ResourceConstant;
  const spare = (desk.store[resource] ?? 0) - sale.leave;
  const ships =
    resource === RESOURCE_ENERGY
      ? spare / (1 + sale.shipEach)
      : sale.shipEach > 0
      ? (desk.store[RESOURCE_ENERGY] ?? 0) / sale.shipEach
      : Infinity;
  return Math.floor(Math.min(order.amount, spare, ships)) >= MIN_LOT;
}

function canExecuteBuy(desk: StructureTerminal, op: OpOf<"buy">): boolean {
  if ((desk.cooldown ?? 0) > 0) return false;
  const buy = op.inputs;
  const order = typeof Game !== "undefined" && Game.market?.getOrderById ? Game.market.getOrderById(buy.orderId) : null;
  if (!order || (order.type && order.type !== ORDER_SELL) || order.price <= 0 || order.price > buy.price) return false;
  const resource = buy.resource as ResourceConstant;
  const spareEnergy = Math.max(0, (desk.store[RESOURCE_ENERGY] ?? 0) - (buy.leaveEnergy ?? 0));
  const ships = buy.shipEach > 0 ? spareEnergy / buy.shipEach : Infinity;
  const afford = (Game.market?.credits ?? 0) / order.price;
  const freeCap = typeof desk.store.getFreeCapacity === "function" ? desk.store.getFreeCapacity(resource) : Infinity;
  return Math.floor(Math.min(order.amount, buy.amount, ships, afford, freeCap)) >= MIN_LOT;
}

const T2_BOOST_COMPOUNDS = [
  "GH2O",
  "UHO2",
  "KH2O",
  "UH2O",
  "ZHO2",
  "LHO2",
  "LH2O",
  "ZH2O",
  "KHO2",
  "GHO2"
] as ResourceConstant[];

export function collectEmpireLabPartners(
  gameRooms: Record<string, Room>
): Partial<Record<ResourceConstant, number>> | undefined {
  const partnerTotals: Partial<Record<ResourceConstant, number>> = {};
  let hasPartner = false;
  for (const roomName in gameRooms) {
    const room = gameRooms[roomName];
    if (!room.controller || !room.controller.my) continue;
    const ss = room.storage?.store;
    const ts = room.terminal?.store;
    if (!ss && !ts) continue;
    for (const compound of T2_BOOST_COMPOUNDS) {
      if (compound === "UH2O") continue;
      const amt = (ss?.[compound] ?? 0) + (ts?.[compound] ?? 0);
      if (amt > 0) {
        const next = (partnerTotals[compound] ?? 0) + amt;
        partnerTotals[compound] = next;
        if (next >= MIN_LOT) hasPartner = true;
      }
    }
  }
  return hasPartner ? partnerTotals : undefined;
}

const T2_TO_T3: Partial<Record<ResourceConstant, ResourceConstant>> = {
  GH2O: "XGH2O" as ResourceConstant,
  UHO2: "XUHO2" as ResourceConstant,
  KH2O: "XKH2O" as ResourceConstant,
  UH2O: "XUH2O" as ResourceConstant,
  ZHO2: "XZHO2" as ResourceConstant,
  LHO2: "XLHO2" as ResourceConstant,
  LH2O: "XLH2O" as ResourceConstant,
  ZH2O: "XZH2O" as ResourceConstant,
  KHO2: "XKHO2" as ResourceConstant,
  GHO2: "XGHO2" as ResourceConstant
};

function boostSendWorth(mineral: ResourceConstant, isHunt = false): number | undefined {
  if (typeof BOOSTS === "undefined") return undefined;
  const table = BOOSTS as Record<string, Record<string, Record<string, number>>>;
  if (table.work?.[mineral]?.upgradeController) {
    return boostWorth(table.work[mineral].upgradeController, 1);
  }
  if (table.work?.[mineral]?.build) {
    return boostWorth(table.work[mineral].build, BUILD_POWER);
  }
  if (table.work?.[mineral]?.harvest) {
    const factor = table.work[mineral].harvest;
    const plainWork = Math.ceil(SOURCE_RATE / HARVEST_POWER);
    const work = Math.ceil(SOURCE_RATE / (HARVEST_POWER * factor));
    const minerPartValue = PART_COST.work + PART_COST.move / 2;
    return (((plainWork - work) * minerPartValue) / work - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL;
  }
  if (table.work?.[mineral]?.dismantle) {
    return boostWorth(table.work[mineral].dismantle, 1);
  }
  if (table.carry?.[mineral]?.capacity) {
    return (
      ((table.carry[mineral].capacity - 1) * (PART_COST.carry + PART_COST.move) - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL
    );
  }
  if (table.move?.[mineral]?.fatigue) {
    return ((table.move[mineral].fatigue - 1) * PART_COST.move - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL;
  }
  if (table.attack?.[mineral]?.attack) {
    const factor = table.attack[mineral].attack;
    if (isHunt) return boostWorth(factor, 1);
    return ((factor - 1) * (FIGHT_PART_COST.attack + PART_COST.move) - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL;
  }
  if (table.heal?.[mineral]?.heal) {
    return (
      ((table.heal[mineral].heal - 1) * (FIGHT_PART_COST.heal + PART_COST.move) - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL
    );
  }
  if (table.ranged_attack?.[mineral]?.rangedAttack) {
    const cost = (typeof BODYPART_COST !== "undefined" ? BODYPART_COST.ranged_attack : 150) + PART_COST.move;
    return ((table.ranged_attack[mineral].rangedAttack - 1) * cost - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL;
  }
  if (table.tough?.[mineral]?.damage) {
    const cost = (typeof BODYPART_COST !== "undefined" ? BODYPART_COST.tough : 10) + PART_COST.move;
    return ((1 / table.tough[mineral].damage - 1) * cost - LAB_BOOST_ENERGY) / LAB_BOOST_MINERAL;
  }
  return undefined;
}

function addMissingRawReactantNeeds(
  compound: ResourceConstant,
  target: number,
  combinedStock: Goods,
  labStore: Partial<Record<ResourceConstant, number>>,
  addNeed: (resource: ResourceConstant, amt: number, worth?: number) => void,
  otherTerminalStock?: Partial<Record<ResourceConstant, number>>,
  compoundWorth?: number,
  addReserve?: (resource: ResourceConstant, amt: number) => void
): void {
  const missingCompound = Math.max(0, Math.ceil(target - (combinedStock[compound] ?? 0)));
  if (missingCompound <= 0) return;
  const direct = recipeOf(compound);
  if (!direct || direct.length !== 2) return;
  const recipe = collectRecipeNeeds(compound, missingCompound, combinedStock);
  const [left, right] = direct;
  const needLeft = recipe[left] ?? 0;
  const needRight = recipe[right] ?? 0;
  const haveLeft = combinedStock[left] ?? 0;
  const haveRight = combinedStock[right] ?? 0;
  if (haveLeft >= needLeft && haveRight < needRight) {
    if (addReserve && otherTerminalStock && (otherTerminalStock[right as ResourceConstant] ?? 0) >= MIN_LOT) {
      addReserve(left as ResourceConstant, Math.max(0, needLeft - (labStore[left as ResourceConstant] ?? 0)));
    }
    addNeed(
      right as ResourceConstant,
      Math.max(0, needRight - (labStore[right as ResourceConstant] ?? 0)),
      compoundWorth
    );
    if (!otherTerminalStock || (otherTerminalStock[right as ResourceConstant] ?? 0) >= MIN_LOT) return;
  }
  if (haveRight >= needRight && haveLeft < needLeft) {
    if (addReserve && otherTerminalStock && (otherTerminalStock[left as ResourceConstant] ?? 0) >= MIN_LOT) {
      addReserve(right as ResourceConstant, Math.max(0, needRight - (labStore[right as ResourceConstant] ?? 0)));
    }
    addNeed(left as ResourceConstant, Math.max(0, needLeft - (labStore[left as ResourceConstant] ?? 0)), compoundWorth);
    if (!otherTerminalStock || (otherTerminalStock[left as ResourceConstant] ?? 0) >= MIN_LOT) return;
  }
  if (!otherTerminalStock) return;
  const rawMissing: [ResourceConstant, number][] = [];
  let haveSomeRaw = false;
  for (const [res, amt] of Object.entries(recipe)) {
    if (!RAW_BOOST_MINERALS.has(res) || amt <= 0) continue;
    const have = combinedStock[res] ?? 0;
    if (have >= Math.min(amt, MIN_LOT)) haveSomeRaw = true;
    if (have < amt) {
      if ((otherTerminalStock[res as ResourceConstant] ?? 0) < MIN_LOT) return;
      rawMissing.push([res as ResourceConstant, amt]);
    }
  }
  if (addReserve && (rawMissing.length === 0 || haveSomeRaw)) {
    for (const [res, amt] of Object.entries(recipe)) {
      if (!RAW_BOOST_MINERALS.has(res) || amt <= 0) continue;
      if ((combinedStock[res] ?? 0) >= amt) {
        addReserve(res as ResourceConstant, Math.max(0, amt - (labStore[res as ResourceConstant] ?? 0)));
      }
    }
  }
  if (!haveSomeRaw || rawMissing.length === 0) return;
  const perRawWorth = compoundWorth !== undefined ? compoundWorth / rawMissing.length : undefined;
  for (const [res, amt] of rawMissing) {
    addNeed(res, Math.max(0, amt - (labStore[res] ?? 0)), perRawWorth);
  }
}

export function buildRoomMineralState(
  { graph, plan }: Home,
  includeAllowSend = true,
  otherTerminalStock?: Partial<Record<ResourceConstant, number>>,
  market?: Pick<Market, "usual" | "bids">
): (RoomMineralState & { allowOnlyBoostSend?: boolean }) | null {
  const termNode = graph.terminalNode;
  const desk = termNode?.terminal;
  if (!termNode || !desk) return null;
  const roomName = graph.roomName;
  const rcl = graph.rooms[roomName]?.rcl ?? 0;
  const storage = graph.spawnNode ? storageOf(graph.spawnNode) : undefined;
  const terminalStore = readStoreCounts(desk.store);
  const storageStore = readStoreCounts(storage?.store);
  const labStore = readLabCounts(graph);
  const combinedStock: Goods = {};
  for (const store of [terminalStore, storageStore, labStore]) {
    for (const [res, amt] of Object.entries(store)) {
      if (amt && amt > 0) combinedStock[res] = (combinedStock[res] ?? 0) + amt;
    }
  }
  const credit = creditWorth(market);
  const needs: Partial<Record<ResourceConstant, number>> = {};
  const ownReserve: Partial<Record<ResourceConstant, number>> = {};
  const needWorth: Partial<Record<ResourceConstant, number>> = {};
  let hasNeedWorth = false;
  const addNeed = (resource: ResourceConstant, amt: number, worth?: number): void => {
    if (!resource || resource === RESOURCE_ENERGY || amt <= 0) return;
    needs[resource] = Math.max(needs[resource] ?? 0, Math.ceil(amt));
    if (worth !== undefined && Number.isFinite(worth)) {
      needWorth[resource] = Math.max(needWorth[resource] ?? -Infinity, worth);
      hasNeedWorth = true;
    }
  };
  const addReserve = (resource: ResourceConstant, amt: number): void => {
    if (!resource || resource === RESOURCE_ENERGY || amt <= 0) return;
    ownReserve[resource] = Math.max(ownReserve[resource] ?? 0, Math.ceil(amt));
  };

  let energyReserve = DEFAULT_ENERGY_RESERVE;
  let hasExecutableTermOp = false;
  let hasExecutableEnergySend = false;
  const hasActiveLabs = (graph.labNode?.labs?.length ?? 0) >= 3;
  const boostMin = Math.max(300, LAB_BOOST_MINERAL);
  const givesAway = Boolean(graph.focus) && graph.focus !== roomName && !hasActiveLabs;

  for (const op of plan.ops) {
    if (op.kind === "send") {
      const isEnergySend = (op.inputs.resource ?? RESOURCE_ENERGY) === RESOURCE_ENERGY;
      if (!givesAway && isEnergySend && op.inputs.amount > 0) {
        energyReserve += op.inputs.amount + op.inputs.cost;
      }
      if (includeAllowSend && canExecuteSend(desk, op)) {
        if (isEnergySend && !givesAway) hasExecutableEnergySend = true;
        else if (!hasExecutableTermOp) hasExecutableTermOp = true;
      }
    } else if (op.kind === "sell") {
      if (includeAllowSend && !hasExecutableTermOp && canExecuteSell(desk, op)) hasExecutableTermOp = true;
    } else if (op.kind === "buy") {
      if (op.inputs.shipEach > 0) {
        energyReserve = Math.max(
          energyReserve,
          (op.inputs.leaveEnergy ?? 0) + Math.ceil(op.inputs.amount * op.inputs.shipEach)
        );
      }
      if (includeAllowSend && !hasExecutableTermOp && canExecuteBuy(desk, op)) hasExecutableTermOp = true;
    } else if (op.kind === "bid" && rcl >= 6 && op.inputs.amount > 0) {
      const resource = op.inputs.resource as ResourceConstant;
      const bidWorth = credit !== null && op.inputs.price > 0 ? op.inputs.price * credit * (1 + MARKET_CUT) : undefined;
      if (RAW_BOOST_MINERALS.has(resource)) {
        addNeed(resource, hasActiveLabs ? Math.max(op.inputs.amount, BATCH) : op.inputs.amount, bidWorth);
      } else {
        addNeed(resource, op.inputs.amount, bidWorth);
        addReserve(resource, terminalStore[resource] ?? 0);
      }
    } else if (op.kind === "offer" && rcl >= 6 && op.inputs.amount > 0) {
      if (op.inputs.resource === RESOURCE_ENERGY) {
        energyReserve += op.inputs.amount;
      } else {
        addReserve(op.inputs.resource as ResourceConstant, op.inputs.amount);
      }
    } else if (op.kind === "react" && !op.retiring && rcl >= 6) {
      if (op.inputs.boost) {
        const mineral = op.inputs.boost.mineral;
        const target = Math.max(boostMin, op.inputs.boost.parts * LAB_BOOST_MINERAL);
        addReserve(mineral, target);
        addNeed(mineral, Math.max(0, target - (labStore[mineral] ?? 0)), boostSendWorth(mineral));
      }
      if (op.inputs.goal && hasActiveLabs) {
        const goalTarget = op.inputs.goal.target as ResourceConstant;
        const boostVal = boostSendWorth(goalTarget);
        const fallbackVal = market ? effectiveWorth(goalTarget, market) : worthOf(goalTarget);
        const goalWorth = boostVal !== undefined ? boostVal : fallbackVal > 0 ? fallbackVal : undefined;
        const recipe = collectRecipeNeeds(op.inputs.goal.target, op.inputs.goal.batch, combinedStock);
        const rawCount = Object.keys(recipe).filter(r => RAW_BOOST_MINERALS.has(r)).length;
        for (const [res, amt] of Object.entries(recipe)) {
          const rc = res as ResourceConstant;
          const resWorth =
            rc === goalTarget
              ? goalWorth
              : RAW_BOOST_MINERALS.has(rc)
              ? goalWorth !== undefined
                ? goalWorth / Math.max(1, rawCount)
                : undefined
              : boostSendWorth(rc) ?? goalWorth;
          addReserve(rc, amt);
          addNeed(rc, amt, resWorth);
        }
      }
    } else if (!op.retiring && rcl >= 6) {
      const opBoost = (op.inputs as { boost?: { mineral?: ResourceConstant; minerals?: ResourceConstant[] } }).boost;
      if (opBoost) {
        for (const mineral of boostMinerals(opBoost)) {
          const part = boostPartType(mineral);
          const parts = part ? boostPartCount(op, part) : 0;
          const target = Math.max(boostMin, parts * LAB_BOOST_MINERAL);
          addReserve(mineral, target);
          addNeed(mineral, Math.max(0, target - (labStore[mineral] ?? 0)), boostSendWorth(mineral, op.kind === "hunt"));
        }
      }
    }
  }

  let hasUrgentResources = false;
  const urgentResources: Partial<Record<ResourceConstant, boolean>> = {};
  if (rcl >= 6 && hasActiveLabs) {
    const liveUpWork = (graph.rooms[roomName]?.creeps ?? [])
      .filter(c => c.memory.job?.startsWith("upgrade:"))
      .reduce(
        (sum, c) => sum + (c.body ? c.body.filter(p => p.type === WORK && (c.spawning || p.hits > 0)).length : 0),
        0
      );
    const plannedUpWork = plan.ops
      .filter((o): o is OpOf<"upgrade"> => o.kind === "upgrade" && !o.retiring)
      .reduce((sum, o) => sum + Math.max(1, o.target) * o.body.work, 0);
    const upWork = Math.max(liveUpWork, plannedUpWork);
    if (upWork > 0) {
      const target = Math.max(boostMin, upWork * LAB_BOOST_MINERAL);
      const hasHigher = UPGRADE_BOOSTS.slice(0, -1).some(r => (combinedStock[r] ?? 0) >= target);
      if (graph.focus === roomName) {
        for (const r of UPGRADE_BOOSTS) {
          addReserve(r, target);
          addNeed(r, target, boostSendWorth(r));
        }
      } else if (!hasHigher) {
        addReserve(RESOURCE_GHODIUM_HYDRIDE, target);
        addNeed(
          RESOURCE_GHODIUM_HYDRIDE,
          Math.max(0, target - (labStore[RESOURCE_GHODIUM_HYDRIDE] ?? 0)),
          boostSendWorth(RESOURCE_GHODIUM_HYDRIDE)
        );
      }
      if (!hasHigher) {
        addMissingRawReactantNeeds(
          RESOURCE_GHODIUM_HYDRIDE,
          target,
          combinedStock,
          labStore,
          addNeed,
          otherTerminalStock,
          boostSendWorth(RESOURCE_GHODIUM_HYDRIDE),
          addReserve
        );
      }
    }
    const hasCarryHaul = plan.ops.some(
      o => !o.retiring && (o.kind === "haul" || o.kind === "roadHaul" || o.kind === "haulMineral") && o.body.carry > 0
    );
    if (hasCarryHaul) {
      const kh = "KH" as ResourceConstant;
      addMissingRawReactantNeeds(kh, boostMin, combinedStock, labStore, addNeed, undefined, boostSendWorth(kh));
    }
    const hasMine = plan.ops.some(o => !o.retiring && o.kind === "mine");
    if (hasMine) {
      const uo = "UO" as ResourceConstant;
      addMissingRawReactantNeeds(uo, boostMin, combinedStock, labStore, addNeed, undefined, boostSendWorth(uo));
    }
    for (const skNeed of huntBoostNeeds(roomName)) {
      if (skNeed.options.some(opt => (combinedStock[opt.resource] ?? 0) >= opt.amount)) continue;
      for (const opt of skNeed.options) {
        const haveOpt = combinedStock[opt.resource] ?? 0;
        if (haveOpt >= Math.max(MIN_LOT, Math.ceil(opt.amount / 2))) {
          addReserve(opt.resource, Math.min(haveOpt, opt.amount));
        }
      }
      const chosen =
        skNeed.options.find(opt => (otherTerminalStock?.[opt.resource] ?? 0) >= opt.amount) ??
        skNeed.options.find(opt => (otherTerminalStock?.[opt.resource] ?? 0) >= MIN_LOT);
      if (chosen) {
        addNeed(
          chosen.resource,
          Math.max(0, chosen.amount - (labStore[chosen.resource] ?? 0)),
          boostSendWorth(chosen.resource, true)
        );
      }
      const uhOpt = skNeed.options[skNeed.options.length - 1];
      if (uhOpt) {
        const uhHuntWorth = boostSendWorth(uhOpt.resource, true);
        const oneDose = Math.max(MIN_LOT, Math.ceil(uhOpt.amount / 2));
        const haveUh = combinedStock[uhOpt.resource] ?? 0;
        if (haveUh < oneDose) {
          const shortOne = Math.max(MIN_LOT, Math.ceil(oneDose - haveUh));
          for (const raw of ["U", "H"] as ResourceConstant[]) {
            const rawReserve = Math.max(0, shortOne - (labStore[raw] ?? 0));
            if (rawReserve > 0) addReserve(raw, rawReserve);
            if ((combinedStock[raw] ?? 0) < shortOne) {
              addNeed(raw, rawReserve, uhHuntWorth);
              urgentResources[raw] = true;
              hasUrgentResources = true;
            }
          }
        }
        if (!chosen) {
          addMissingRawReactantNeeds(
            "UH" as ResourceConstant,
            uhOpt.amount,
            combinedStock,
            labStore,
            addNeed,
            otherTerminalStock,
            uhHuntWorth,
            addReserve
          );
        }
      }
    }
    if (
      (otherTerminalStock?.[RESOURCE_CATALYST] ?? 0) >= MIN_LOT &&
      (combinedStock[RESOURCE_CATALYST] ?? 0) < BATCH &&
      T2_BOOST_COMPOUNDS.some(c => (combinedStock[c] ?? 0) >= MIN_LOT)
    ) {
      let catalystWorth = 0;
      for (const c of T2_BOOST_COMPOUNDS) {
        if ((combinedStock[c] ?? 0) < MIN_LOT) continue;
        const t3 = T2_TO_T3[c];
        if (!t3) continue;
        const gain = (boostSendWorth(t3) ?? 0) - (boostSendWorth(c) ?? 0);
        if (gain > catalystWorth) catalystWorth = gain;
      }
      addNeed(
        RESOURCE_CATALYST,
        Math.max(0, BATCH - (labStore[RESOURCE_CATALYST] ?? 0)),
        catalystWorth > 0 ? catalystWorth : undefined
      );
    }
  }

  const energy = desk.store[RESOURCE_ENERGY] ?? 0;
  const terminalFree = typeof desk.store.getFreeCapacity === "function" ? desk.store.getFreeCapacity() : undefined;
  return {
    room: roomName,
    rcl,
    terminalNodeId: termNode.id,
    terminalStore,
    storageStore,
    terminalFree,
    terminalCooldown: desk.cooldown ?? 0,
    hasTerminal: true,
    needs,
    ownReserve,
    energyReserve,
    allowSend: (desk.cooldown ?? 0) <= 0 && energy > DEFAULT_ENERGY_RESERVE && (givesAway || !hasExecutableTermOp),
    ...(hasExecutableEnergySend ? { allowOnlyBoostSend: true } : {}),
    ...(hasNeedWorth ? { needWorth } : {}),
    ...(hasUrgentResources ? { urgentResources } : {})
  };
}

const ATTACK_BOOST_SET = new Set<string>(["UH", "UH2O", "XUH2O"]);

export { getDarkPoolExternalBudgets, getDarkPoolResidualUses, setDarkPoolExternalBudgets, setDarkPoolResidualUses };

function strandedSubDoseSenders(states: readonly RoomMineralState[]): Map<string, Set<string>> {
  const byRes = new Map<string, { room: string; have: number; oneDose: number }[]>();
  for (const s of states) {
    if (s.rcl < 6 || !s.needs) continue;
    for (const res of ATTACK_BOOST_SET) {
      const need = s.needs[res as ResourceConstant] ?? 0;
      if (need <= 0) continue;
      if ((s.ownReserve?.[res as ResourceConstant] ?? 0) > 0) continue;
      const oneDose = Math.ceil(need / 2);
      const have = (s.terminalStore[res as ResourceConstant] ?? 0) + (s.storageStore?.[res as ResourceConstant] ?? 0);
      if (have <= 0 || have >= oneDose) continue;
      let list = byRes.get(res);
      if (!list) {
        list = [];
        byRes.set(res, list);
      }
      list.push({ room: s.room, have, oneDose });
    }
  }
  const stranded = new Map<string, Set<string>>();
  for (const [res, list] of byRes) {
    if (list.length < 2) continue;
    let best = list[0];
    let total = 0;
    for (const entry of list) {
      total += entry.have;
      if (entry.have > best.have || (entry.have === best.have && entry.room < best.room)) best = entry;
    }
    if (total < best.oneDose) continue;
    const set = new Set<string>();
    for (const entry of list) {
      if (entry.room !== best.room) set.add(entry.room);
    }
    stranded.set(res, set);
  }
  return stranded;
}

function committedBuyCreditsByRoom(): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof Game === "undefined" || !Game.market?.orders) return out;
  const orders = Game.market.orders;
  for (const id in orders) {
    const o = orders[id];
    if (!o || o.type !== ORDER_BUY || o.active === false || !o.roomName || o.remainingAmount <= 0) continue;
    out[o.roomName] = (out[o.roomName] ?? 0) + o.remainingAmount * o.price;
  }
  return out;
}

const ENERGY_DONOR_STOCK = 200000;
const ENERGY_HUNGRY_STOCK = 20000;

function totalRoomEnergy(s: RoomMineralState): number {
  return (s.terminalStore[RESOURCE_ENERGY] ?? 0) + (s.storageStore?.[RESOURCE_ENERGY] ?? 0);
}

function energyUseCurve(rcl: number): Use[] {
  if (rcl >= 8) {
    return [
      { worth: 1.0, amount: ENERGY_DONOR_STOCK },
      { worth: 0.4, amount: 1500000 }
    ];
  }
  return [
    { worth: 1.4, amount: ENERGY_HUNGRY_STOCK },
    { worth: 1.0, amount: ENERGY_DONOR_STOCK - ENERGY_HUNGRY_STOCK },
    { worth: 0.4, amount: 1500000 }
  ];
}

function defaultNeedWorth(resource: ResourceConstant): number {
  const bWorth = boostSendWorth(resource);
  if (bWorth !== undefined && bWorth > 0) return bWorth;
  const base = worthOf(resource);
  return base > 0 ? base : 1;
}

function buildCreditPolicies(
  ownedRooms: readonly { room: string; rcl: number; hasTerminal?: boolean }[],
  focus: string | undefined,
  credits = 0,
  ranks: Record<string, { mean: number }> | undefined = typeof Memory !== "undefined" ? Memory.roomRanks : undefined
): Record<string, OpsCreditAccountConfig> {
  const climbing = ownedRooms.filter(r => r.rcl < 8);
  const climbingTerminalCount = climbing.filter(r => r.rcl >= 6 && r.hasTerminal !== false).length;
  const hasClimbing = climbing.length > 0;
  const climbingCeiling =
    climbingTerminalCount > 1 ? Math.ceil(Math.max(0, credits) / climbingTerminalCount) : undefined;
  let rankSum = 0;
  let rankCount = 0;
  if (ranks) {
    for (const r of climbing) {
      const score = ranks[r.room]?.mean;
      if (score !== undefined && score > 0) {
        rankSum += score;
        rankCount++;
      }
    }
  }
  const avgRank = rankCount > 0 ? rankSum / rankCount : undefined;
  const policies: Record<string, OpsCreditAccountConfig> = {};
  for (const { room, rcl, hasTerminal } of ownedRooms) {
    const isFocus = focus === room;
    const rankScale = rcl < 8 ? rankDripScale(ranks?.[room]?.mean, avgRank) : 1;
    const base = defaultRoomCreditPolicy(rcl, isFocus, hasClimbing, false, rankScale);
    if (rcl >= 6 && rcl < 8 && hasTerminal !== false && !isFocus && climbingCeiling !== undefined) {
      base.ceiling = climbingCeiling;
    }
    policies[room] = base;
  }
  return policies;
}

export function settleEmpireCredits(
  owned: readonly Room[],
  homes?: readonly PlannedRoom[]
): OpsCreditMemory | undefined {
  if (typeof Game === "undefined" || typeof Memory === "undefined") return undefined;
  const ownedRooms: { room: string; rcl: number; hasTerminal: boolean }[] = [];
  for (const room of owned) {
    ownedRooms.push({
      room: room.name,
      rcl: room.controller?.level ?? 0,
      hasTerminal: Boolean(room.terminal)
    });
  }
  const focus = homes?.find(h => h.graph.focus)?.graph.focus;
  const market = Game.market;
  const policies = buildCreditPolicies(ownedRooms, focus, market?.credits ?? 0);
  const host = Memory as unknown as CreditMemoryHost;
  const ledger = settleCreditLedger(
    readCreditLedger(host),
    {
      credits: market?.credits ?? 0,
      incomingTransactions: market?.incomingTransactions,
      outgoingTransactions: market?.outgoingTransactions
    },
    ownedRooms.map(r => r.room),
    Game.time,
    policies
  );
  writeCreditLedger(host, ledger);
  return ledger;
}

function settleForSharing(states: readonly RoomMineralState[], homes: readonly PlannedRoom[]): OpsCreditMemory {
  const focus = homes.find(h => h.graph.focus)?.graph.focus;
  const seen = new Set<string>();
  const ownedRooms: { room: string; rcl: number; hasTerminal: boolean }[] = [];
  if (typeof Game !== "undefined" && Game.rooms) {
    for (const roomName in Game.rooms) {
      const r = Game.rooms[roomName];
      if (!r?.controller?.my) continue;
      seen.add(roomName);
      ownedRooms.push({ room: roomName, rcl: r.controller.level ?? 0, hasTerminal: Boolean(r.terminal) });
    }
  }
  for (const s of states) {
    if (seen.has(s.room)) continue;
    seen.add(s.room);
    ownedRooms.push({ room: s.room, rcl: s.rcl, hasTerminal: s.hasTerminal !== false });
  }
  const gameTick = typeof Game !== "undefined" ? Game.time : 0;
  const market = typeof Game !== "undefined" ? Game.market : undefined;
  const policies = buildCreditPolicies(ownedRooms, focus, market?.credits ?? 0);
  const existing = typeof Memory !== "undefined" ? readCreditLedger(Memory as unknown as CreditMemoryHost) : undefined;
  const ledger = settleCreditLedger(
    existing,
    {
      credits: market?.credits ?? 0,
      incomingTransactions: market?.incomingTransactions,
      outgoingTransactions: market?.outgoingTransactions
    },
    ownedRooms.map(r => r.room),
    gameTick,
    policies
  );
  if (typeof Memory !== "undefined") {
    writeCreditLedger(Memory as unknown as CreditMemoryHost, ledger);
  }
  return ledger;
}

export function runMineralSharing(homes: readonly PlannedRoom[]): MineralSendPlan[] {
  if (homes.length < 2) {
    resetDarkPoolRawBuyers();
    return [];
  }
  const prices = marketHistory();
  const credit = creditWorth(prices);
  const hasMarket = credit !== null;
  const marketHist: Pick<Market, "usual" | "bids"> | undefined = hasMarket
    ? { usual: prices.usual, bids: () => [] }
    : undefined;
  const totalTermStock: Partial<Record<ResourceConstant, number>> = {};
  const homeTermStock = new Map<string, Partial<Record<ResourceConstant, number>>>();
  for (const home of homes) {
    const desk = home.graph.terminalNode?.terminal;
    if (!desk) continue;
    const counts = readStoreCounts(desk.store);
    homeTermStock.set(home.graph.roomName, counts);
    for (const [res, amt] of Object.entries(counts)) {
      if (amt && amt > 0) {
        totalTermStock[res as ResourceConstant] = (totalTermStock[res as ResourceConstant] ?? 0) + amt;
      }
    }
  }
  const states: (RoomMineralState & { allowOnlyBoostSend?: boolean })[] = [];
  const homeByRoom = new Map<string, PlannedRoom>();
  for (const home of homes) {
    const own = homeTermStock.get(home.graph.roomName);
    const other: Partial<Record<ResourceConstant, number>> = {};
    for (const [res, amt] of Object.entries(totalTermStock)) {
      const left = (amt ?? 0) - (own?.[res as ResourceConstant] ?? 0);
      if (left > 0) other[res as ResourceConstant] = left;
    }
    const state = buildRoomMineralState(home, true, other, marketHist);
    if (!state) continue;
    states.push(state);
    homeByRoom.set(state.room, home);
  }
  if (states.length < 2) {
    resetDarkPoolRawBuyers();
    const subBudgets: Record<string, number> = {};
    for (const home of homes) {
      const rName = home.graph.roomName;
      const rcl = home.graph.rooms[rName]?.rcl ?? home.room?.controller?.level ?? 0;
      if (rcl < 6 || !home.graph.terminalNode?.terminal) subBudgets[rName] = 0;
    }
    if (Object.keys(subBudgets).length > 0) setDarkPoolExternalBudgets(subBudgets);
    return [];
  }

  let ledger = settleForSharing(states, homes);
  const stranded = strandedSubDoseSenders(states);
  const committedByRoom = committedBuyCreditsByRoom();
  const fallbackMarket: Market | undefined = hasMarket
    ? { usual: prices.usual, traded: prices.traded, bids: () => [], asks: () => [], credits: Game.market?.credits ?? 0 }
    : undefined;
  const mineralCosts: Partial<Record<string, number>> = {};
  for (const s of states) {
    for (const store of [s.terminalStore, s.storageStore, s.needs]) {
      if (!store) continue;
      for (const res of Object.keys(store)) {
        if (res === RESOURCE_ENERGY || res === "energy") continue;
        if (!hasMarket) {
          mineralCosts[res] = 0;
        } else if (fallbackMarket && recipeOf(res) === null && mineralCosts[res] === undefined) {
          mineralCosts[res] = effectiveWorth(res, fallbackMarket);
        }
      }
    }
  }

  const hasEnergyDonor = states.some(s => s.rcl >= 8 || totalRoomEnergy(s) > ENERGY_DONOR_STOCK);
  const darkStates: RoomDarkState[] = states.map(s => {
    const home = homeByRoom.get(s.room);
    const uses: Partial<Record<ResourceConstant, Use[]>> = hasEnergyDonor
      ? { [RESOURCE_ENERGY]: energyUseCurve(s.rcl) }
      : {};
    if (s.needs) {
      for (const res of Object.keys(s.needs) as ResourceConstant[]) {
        if (res === RESOURCE_ENERGY) continue;
        const need = s.needs[res] ?? 0;
        if (need <= 0) continue;
        if (stranded.get(res)?.has(s.room)) continue;
        const worth = s.needWorth?.[res] ?? defaultNeedWorth(res);
        uses[res] = [{ worth, amount: need }];
      }
    }
    const ownReserve: Partial<Record<ResourceConstant, number>> = {};
    if (s.ownReserve) {
      for (const res of Object.keys(s.ownReserve) as ResourceConstant[]) {
        const reserve = s.ownReserve[res] ?? 0;
        if (reserve <= 0) continue;
        ownReserve[res] = reserve + (s.storageStore?.[res] ?? 0);
      }
    }
    if (s.needs) {
      for (const res of ATTACK_BOOST_SET) {
        const rc = res as ResourceConstant;
        const need = s.needs[rc] ?? 0;
        if (need <= 0 || stranded.get(res)?.has(s.room)) continue;
        const keep = Math.min(s.terminalStore[rc] ?? 0, need) + (s.storageStore?.[rc] ?? 0);
        if (keep > (ownReserve[rc] ?? 0)) ownReserve[rc] = keep;
      }
    }
    const roomMarket = hasMarket ? home?.graph.market ?? fallbackMarket : undefined;
    return {
      room: s.room,
      rcl: s.rcl,
      terminalNodeId: s.terminalNodeId,
      terminalStore: s.terminalStore,
      storageStore: s.storageStore,
      terminalFree: s.terminalFree,
      terminalCooldown: s.terminalCooldown,
      hasTerminal: s.hasTerminal,
      allowSend: s.allowSend,
      ...(s.allowOnlyBoostSend ? { allowOnlyBoostSend: true } : {}),
      allowReceive: true,
      energyReserve: s.energyReserve,
      maxFuelPerSend: s.maxFuelPerSend,
      uses,
      ownReserve,
      ...(roomMarket ? { market: roomMarket } : {}),
      committedCredits: committedByRoom[s.room] ?? 0,
      account: ledger.accounts[s.room] ?? { balance: 0 }
    };
  });

  const result = planDarkPool(darkStates, {
    ...(fallbackMarket ? { market: fallbackMarket } : {}),
    liquidCredits: typeof Game !== "undefined" ? Game.market?.credits ?? 0 : 0,
    mineralCosts,
    distance: (from, to) =>
      typeof Game !== "undefined" && Game.map?.getRoomLinearDistance
        ? Game.map.getRoomLinearDistance(from, to)
        : roomLinearDistance(from, to),
    costFn: (amount, from, to, range) =>
      typeof Game !== "undefined" && Game.market?.calcTransactionCost
        ? Game.market.calcTransactionCost(amount, from, to)
        : mineralSendCost(amount, range)
  });

  for (const home of homes) {
    const rName = home.graph.roomName;
    if (result.externalBudgets[rName] === undefined) {
      const rcl = home.graph.rooms[rName]?.rcl ?? home.room?.controller?.level ?? 0;
      if (rcl < 6 || !home.graph.terminalNode?.terminal) result.externalBudgets[rName] = 0;
    }
  }
  setDarkPoolExternalBudgets(result.externalBudgets);
  setDarkPoolResidualUses(result.residualUses);

  const marketOrders = typeof Game !== "undefined" ? Game.market?.orders : undefined;
  const buyerCandidates: RawBuyerCandidate[] = states.map(s => {
    const needWorth: Partial<Record<ResourceConstant, number>> = {};
    const hasActiveOrder: Partial<Record<ResourceConstant, boolean>> = {};
    for (const r of RAW_BOOST_MINERALS) {
      const rc = r as ResourceConstant;
      if ((s.needs?.[rc] ?? 0) > 0) needWorth[rc] = s.needWorth?.[rc] ?? defaultNeedWorth(rc);
    }
    if (marketOrders) {
      for (const id in marketOrders) {
        const o = marketOrders[id];
        if (
          !o ||
          o.type !== ORDER_BUY ||
          o.roomName !== s.room ||
          o.active === false ||
          !(o.remainingAmount > 0) ||
          !RAW_BOOST_MINERALS.has(o.resourceType)
        ) {
          continue;
        }
        hasActiveOrder[o.resourceType as ResourceConstant] = true;
      }
    }
    return { room: s.room, needWorth, hasActiveOrder };
  });
  const election = electRawMineralBuyers(buyerCandidates, getDarkPoolRawBuyers());
  setDarkPoolRawBuyers(election.buyers);
  if (marketOrders && typeof Game.market?.cancelOrder === "function" && election.displaced.length > 0) {
    for (const { room: dispRoom, resource } of election.displaced) {
      for (const id in marketOrders) {
        const o = marketOrders[id];
        if (
          o &&
          o.type === ORDER_BUY &&
          o.roomName === dispRoom &&
          o.resourceType === resource &&
          o.active !== false &&
          o.remainingAmount > 0
        ) {
          Game.market.cancelOrder(o.id ?? id);
        }
      }
    }
  }

  const stateByRoom = new Map<string, RoomMineralState>();
  for (const s of states) stateByRoom.set(s.room, s);
  const executed: MineralSendPlan[] = [];
  for (const send of result.sends) {
    const sender = homeByRoom.get(send.fromRoom);
    const termNode = sender?.graph.nodes[send.terminalNodeId] ?? sender?.graph.terminalNode;
    if (!termNode) continue;
    const report = runSending(termNode, {
      terminalNodeId: send.terminalNodeId,
      toRoom: send.toRoom,
      resource: send.resource,
      amount: send.amount,
      cost: send.fuelCost,
      range: send.range
    });
    if (!report || !report.gave.some(a => a.amount > 0)) continue;
    ledger = applyDarkPoolSend(ledger, send);
    const recvState = stateByRoom.get(send.toRoom);
    const recvNeed = recvState?.needs?.[send.resource] ?? 0;
    const recvHave = (recvState?.terminalStore[send.resource] ?? 0) + (recvState?.storageStore?.[send.resource] ?? 0);
    const recvWorth = recvState?.needWorth?.[send.resource] ?? defaultNeedWorth(send.resource);
    const hereWorth = hasMarket && fallbackMarket ? effectiveWorth(send.resource, fallbackMarket) : 0;
    const unitGain = gainOf("send", {
      price: 0,
      credit: credit ?? 0,
      range: send.range,
      here: hereWorth,
      there: recvWorth
    });
    executed.push({
      fromRoom: send.fromRoom,
      terminalNodeId: send.terminalNodeId,
      toRoom: send.toRoom,
      resource: send.resource,
      amount: send.amount,
      cost: send.fuelCost,
      range: send.range,
      needRemaining: Math.max(0, recvNeed - recvHave - send.amount),
      unitGain
    });
  }
  if (executed.length > 0 && typeof Memory !== "undefined") {
    writeCreditLedger(Memory as unknown as CreditMemoryHost, ledger);
  }
  return executed;
}

const LEND_BOOST_WAIT_MAX = 150;

function lentCreepWork(c: Creep): number {
  return c.spawning
    ? c.body?.filter(p => p.type === WORK).length ?? 0
    : typeof c.getActiveBodyparts === "function"
    ? c.getActiveBodyparts(WORK)
    : c.body?.filter(p => p.type === WORK && p.hits > 0).length ?? 0;
}

function lentCompoundsOf(mem: CreepMemory): ResourceConstant[] {
  if (mem.lendCompounds?.length) return mem.lendCompounds;
  return mem.lendCompound ? [mem.lendCompound] : [];
}

export function countExistingLentWork(creeps: Iterable<Creep> = Object.values(Game.creeps)): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of creeps) {
    const dest = c.memory.lendTo;
    if (!dest || c.memory.lendKind === "build" || c.memory.lendKind === "hunter") continue;
    const work = lentCreepWork(c);
    if (work > 0) counts.set(dest, (counts.get(dest) ?? 0) + work);
  }
  return counts;
}

export function countExistingLentBuildWork(creeps: Iterable<Creep> = Object.values(Game.creeps)): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of creeps) {
    const dest = c.memory.lendTo;
    if (!dest || c.memory.lendKind !== "build") continue;
    const work = lentCreepWork(c);
    if (work > 0) counts.set(dest, (counts.get(dest) ?? 0) + work);
  }
  return counts;
}

function hasLocalCtrlEnergyForLend(node: WorldNode): boolean {
  return Boolean(
    node.stores?.some(st => (st.store[RESOURCE_ENERGY] ?? 0) > 0) ||
      node.piles?.some(p => p.amount > 0) ||
      (!node.post && node.link && (node.link.store[RESOURCE_ENERGY] ?? 0) > 0)
  );
}

function siteRemaining(site: ConstructionSite): number {
  return Math.max(0, site.progressTotal - site.progress);
}

function recipientSites(
  home: PlannedRoom | undefined,
  destRoom: Room | undefined,
  roomName: string
): ConstructionSite[] {
  const fromGraph = home?.graph.openSites?.filter(s => s.pos.roomName === roomName && siteRemaining(s) > 0) ?? [];
  if (fromGraph.length > 0) return fromGraph;
  if (destRoom && typeof destRoom.find === "function") {
    return destRoom.find(FIND_MY_CONSTRUCTION_SITES).filter(s => siteRemaining(s) > 0);
  }
  return [];
}

function pickMajorSite(
  sites: readonly ConstructionSite[],
  minRemaining = DEFAULT_MIN_MAJOR_SITE_PROGRESS
): ConstructionSite | null {
  let best: ConstructionSite | null = null;
  let bestPrio = -1;
  let bestRem = -1;
  for (const site of sites) {
    const rem = siteRemaining(site);
    if (rem < minRemaining) continue;
    const prio = siteLendPriority(site.structureType);
    if (prio > bestPrio || (prio === bestPrio && rem > bestRem)) {
      best = site;
      bestPrio = prio;
      bestRem = rem;
    }
  }
  return best;
}

function pickAnyBuildSite(sites: readonly ConstructionSite[], creep: Creep): ConstructionSite | null {
  const major = pickMajorSite(sites);
  if (major) return major;
  let best: ConstructionSite | null = null;
  let bestPrio = -1;
  let bestDist = Infinity;
  for (const site of sites) {
    const prio = siteLendPriority(site.structureType);
    const dist =
      creep.room.name === site.pos.roomName
        ? Math.max(Math.abs(creep.pos.x - site.pos.x), Math.abs(creep.pos.y - site.pos.y))
        : 50;
    if (prio > bestPrio || (prio === bestPrio && dist < bestDist)) {
      best = site;
      bestPrio = prio;
      bestDist = dist;
    }
  }
  return best;
}

function nodeHasEnergy(node: WorldNode | null | undefined, minEnergy = 25): boolean {
  if (!node) return false;
  if (node.stores?.some(st => (st.store[RESOURCE_ENERGY] ?? 0) >= minEnergy)) return true;
  if (node.piles?.some(p => p.amount >= minEnergy)) return true;
  if (!node.post && node.link && (node.link.store[RESOURCE_ENERGY] ?? 0) >= minEnergy) return true;
  return false;
}

function siteDist(site: ConstructionSite, target: { x: number; y: number }): number {
  return Math.max(Math.abs(site.pos.x - target.x), Math.abs(site.pos.y - target.y));
}

function pickBuildSupplyNode(
  recipientHome: PlannedRoom | undefined,
  destRoom: Room | undefined,
  site: ConstructionSite
): WorldNode | null {
  if (recipientHome) {
    const { spawnNode, controllerNode, sourceNodes } = recipientHome.graph;
    if (
      spawnNode &&
      spawnNode.stores?.some(st => st.structureType === STRUCTURE_STORAGE && (st.store[RESOURCE_ENERGY] ?? 0) >= 25)
    ) {
      return spawnNode;
    }
    const candidates: WorldNode[] = [];
    if (nodeHasEnergy(spawnNode)) candidates.push(spawnNode!);
    if (nodeHasEnergy(controllerNode)) candidates.push(controllerNode!);
    for (const src of sourceNodes) {
      if (src.room === site.pos.roomName && nodeHasEnergy(src)) candidates.push(src);
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => siteDist(site, a) - siteDist(site, b));
      return candidates[0];
    }
    const liveSources = sourceNodes.filter(s => s.room === site.pos.roomName && s.source && s.source.energy > 0);
    if (liveSources.length > 0) {
      liveSources.sort((a, b) => siteDist(site, a) - siteDist(site, b));
      return liveSources[0];
    }
    if (spawnNode?.spawns?.some(sp => (sp.store?.[RESOURCE_ENERGY] ?? 0) >= 25)) return spawnNode;
  }
  if (destRoom && typeof destRoom.find === "function") {
    const storage = destRoom.storage;
    if (storage && (storage.store[RESOURCE_ENERGY] ?? 0) >= 25) {
      return {
        id: `storage:${destRoom.name}`,
        kind: "spawn",
        room: destRoom.name,
        x: storage.pos.x,
        y: storage.pos.y,
        spots: 8,
        edges: {},
        bufferedEnergy: storage.store[RESOURCE_ENERGY] ?? 0,
        stores: [storage]
      };
    }
    const sources = destRoom.find(FIND_SOURCES).filter(s => s.energy > 0);
    if (sources.length > 0) {
      sources.sort((a, b) => siteDist(site, a.pos) - siteDist(site, b.pos));
      const src = sources[0];
      return {
        id: `src:${destRoom.name}:${src.id}`,
        kind: "source",
        room: destRoom.name,
        x: src.pos.x,
        y: src.pos.y,
        spots: 3,
        edges: {},
        bufferedEnergy: 0,
        source: src
      };
    }
  }
  return null;
}

export function runBoostedLentCreeps(homes: readonly PlannedRoom[], lentCreeps?: readonly Creep[]): void {
  const creeps = lentCreeps ?? Object.values(Game.creeps);
  if (creeps.length === 0) return;
  const homeByRoom = new Map<string, PlannedRoom>();
  for (const home of homes) homeByRoom.set(home.room.name, home);
  for (const c of creeps) {
    const recipientRoom = c.memory.lendTo;
    if (!recipientRoom || c.spawning || !c.memory.lendBoosted) continue;
    const destRoom = Game.rooms[recipientRoom];
    if (destRoom?.controller && !destRoom.controller.my) {
      delete c.memory.lendTo;
      c.memory.recycle = true;
      continue;
    }
    const recipientHome = homeByRoom.get(recipientRoom);
    const ctrlNode = recipientHome?.graph.controllerNode;
    if (c.memory.lendKind === "hunter") {
      const skRoom = c.memory.job?.startsWith("hunt:") ? c.memory.job.slice(5) : undefined;
      if (!skRoom) {
        delete c.memory.lendTo;
        c.memory.recycle = true;
        continue;
      }
      const den = recipientHome?.graph.dens?.[skRoom];
      runHunting(skRoom, den, c, undefined, den?.sources ?? 0);
      continue;
    }
    if (c.memory.lendKind === "build") {
      const sites = recipientSites(recipientHome, destRoom, recipientRoom);
      const site = pickAnyBuildSite(sites, c);
      if (c.room.name !== recipientRoom) {
        if (site) moveToward(c, { x: site.pos.x, y: site.pos.y, room: recipientRoom }, 3);
        else if (ctrlNode) moveToward(c, ctrlNode, 3);
        else if (destRoom?.controller) {
          const { x, y } = destRoom.controller.pos;
          moveToward(c, { x, y, room: recipientRoom }, 3);
        } else {
          moveToward(c, { x: 25, y: 25, room: recipientRoom }, 10);
        }
        continue;
      }
      if (site) {
        const supplyNode = pickBuildSupplyNode(recipientHome, destRoom, site);
        if (supplyNode) {
          runBuilding(supplyNode, site, site.id, c);
          continue;
        }
      }
      if (ctrlNode && recipientHome) {
        const upgradeOp = recipientHome.plan.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade" && !o.retiring);
        const supplyNode =
          hasLocalCtrlEnergyForLend(ctrlNode) || upgradeOp?.inputs.supply.at === ctrlNode.id
            ? ctrlNode
            : recipientHome.graph.spawnNode ?? ctrlNode;
        runUpgrading(supplyNode, ctrlNode, c, recipientHome.graph.spawnNode);
      } else if (c.room.controller && c.store[RESOURCE_ENERGY] > 0) {
        if (c.upgradeController(c.room.controller) === ERR_NOT_IN_RANGE) c.moveTo(c.room.controller);
      }
      continue;
    }
    if (c.room.name !== recipientRoom) {
      if (ctrlNode) moveToward(c, ctrlNode, 3);
      else if (destRoom?.controller) {
        const { x, y } = destRoom.controller.pos;
        moveToward(c, { x, y, room: recipientRoom }, 3);
      } else {
        moveToward(c, { x: 25, y: 25, room: recipientRoom }, 10);
      }
      continue;
    }
    if (ctrlNode && recipientHome) {
      const upgradeOp = recipientHome.plan.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade" && !o.retiring);
      const supplyNode =
        hasLocalCtrlEnergyForLend(ctrlNode) || upgradeOp?.inputs.supply.at === ctrlNode.id
          ? ctrlNode
          : recipientHome.graph.spawnNode ?? ctrlNode;
      runUpgrading(supplyNode, ctrlNode, c, recipientHome.graph.spawnNode);
    } else if (c.room.controller && c.store[RESOURCE_ENERGY] > 0) {
      if (c.upgradeController(c.room.controller) === ERR_NOT_IN_RANGE) c.moveTo(c.room.controller);
    }
  }
}

function stepUnboostedLentCreeps(homeByRoom: Map<string, PlannedRoom>, lentCreeps?: readonly Creep[]): void {
  const creeps = lentCreeps ?? Object.values(Game.creeps);
  for (const c of creeps) {
    if (c.spawning || !c.memory.lendTo || c.memory.lendBoosted) continue;
    const compounds = lentCompoundsOf(c.memory);
    if (compounds.length === 0) {
      c.memory.lendBoosted = true;
      continue;
    }
    const pending = compounds.filter(comp => {
      const part = boostPartType(comp);
      const left = part ? unboostedParts(c, part) : 0;
      return left > 0 && (c.ticksToLive ?? 0) > boostMinTtl(comp);
    });
    if (pending.length === 0) {
      c.memory.lendBoosted = true;
      continue;
    }
    const donor = homeByRoom.get(c.memory.lendFrom ?? "");
    const labNode = donor?.graph.labNode;
    const labs = labNode?.labs;
    if (!labNode || !labs?.length) {
      c.memory.lendBoosted = true;
      continue;
    }
    const nextCompound = pending[0];
    const nextPart = boostPartType(nextCompound);
    const unboosted = nextPart ? unboostedParts(c, nextPart) : 0;
    const inLabs = labs.reduce((sum, l) => sum + (l.mineralType === nextCompound ? l.store[nextCompound] ?? 0 : 0), 0);
    const inTerm = labNode.terminal?.store[nextCompound] ?? 0;
    const energyInLabs = labs.reduce((sum, l) => sum + (l.store[RESOURCE_ENERGY] ?? 0), 0);
    const energyInTerm = labNode.terminal?.store[RESOURCE_ENERGY] ?? 0;
    const donorStorage = donor.graph.spawnNode ? storageOf(donor.graph.spawnNode) : undefined;
    const energyInStorage = donorStorage?.store[RESOURCE_ENERGY] ?? 0;
    const hasStock =
      inLabs + inTerm >= LAB_BOOST_MINERAL * unboosted &&
      energyInLabs + energyInTerm + energyInStorage >= LAB_BOOST_ENERGY * unboosted;
    const age = CREEP_LIFE - (c.ticksToLive ?? CREEP_LIFE);
    if ((!hasStock && !labNode.labPlan?.boostReady) || age > LEND_BOOST_WAIT_MAX) {
      c.memory.lendBoosted = true;
      continue;
    }
    const stepped = stepBoost(c, { minerals: pending, labNode }, labs, labNode.posts);
    if (!stepped && !waitsAtLab(c, labNode)) moveToward(c, labNode, 3);
  }
}

const SPAWN_CAPPED_BUILD_MIN_PROGRESS = 3000;
const SPAWN_BOTTLENECK_SPARE_ET = 0.05;
const SPAWN_BOTTLENECK_EXCESS_FLOW_ET = 20;
const DEFAULT_SPAWN_TICK_WORTH = 15;
const DEFAULT_BUSY_DONOR_SPAWN_WORTH = 25;

function countBodyParts(c: Creep): { work: number; carry: number; move: number } {
  let work = 0;
  let carry = 0;
  let move = 0;
  const body = c.body;
  if (Array.isArray(body)) {
    for (const p of body) {
      if (!c.spawning && p.hits <= 0) continue;
      if (p.type === WORK) work++;
      else if (p.type === CARRY) carry++;
      else if (p.type === MOVE) move++;
    }
  }
  return { work, carry, move };
}

function isLocalPickBlocking(graph: NodeGraph, plan: OpPlan, maxBypassPriority = -Infinity): boolean {
  const localPick = pickSpawn(graph, plan);
  if (!localPick) return false;
  if (localPick.op && localPick.op.kind !== "react") {
    return localPick.op.priority > maxBypassPriority;
  }
  if (!localPick.ready && localPick.queue.some(q => !q.id.startsWith("react:"))) {
    if (maxBypassPriority > -Infinity) {
      const byId = new Map(plan.ops.map(o => [o.id, o.priority]));
      return localPick.queue.some(q => {
        if (q.id.startsWith("react:")) return false;
        const prio = byId.get(q.id);
        return prio === undefined || prio > maxBypassPriority;
      });
    }
    return true;
  }
  return false;
}

function countCtrlUpgradeSpots(graph: NodeGraph, ctrlNode: WorldNode | null | undefined): number {
  if (!ctrlNode) return 0;
  let terrain: RoomTerrain | undefined;
  try {
    terrain = typeof Game !== "undefined" ? Game.map?.getRoomTerrain(ctrlNode.room) : undefined;
  } catch {
    return ctrlNode.spots ?? 3;
  }
  if (!terrain) return ctrlNode.spots ?? 3;
  const anchors: { x: number; y: number }[] = [];
  if (ctrlNode.link) anchors.push(ctrlNode.link.pos);
  if (ctrlNode.stores) {
    for (const s of ctrlNode.stores) anchors.push(s.pos);
  }
  const obstacles = graph.obstaclePositions;
  let spots = 0;
  for (let dx = -3; dx <= 3; dx++) {
    for (let dy = -3; dy <= 3; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = ctrlNode.x + dx;
      const y = ctrlNode.y + dy;
      if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (obstacles && obstacles.has(x * 50 + y)) continue;
      if (anchors.length > 0 && !anchors.some(a => Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= 1)) {
        continue;
      }
      spots++;
    }
  }
  return Math.max(0, spots);
}

interface HunterLendTarget {
  skRoom: string;
  donorRoom: string;
}

function buildSpawnLendRoomAndDemands(
  home: PlannedRoom,
  creeps: readonly Creep[],
  existingWork: Map<string, number>,
  existingBuildWork: Map<string, number>,
  ledger: OpsCreditMemory | undefined,
  focus: string | undefined,
  hasClimbing: boolean
): { state: SpawnLendRoomState; demands: SpawnLendDemand[]; hunterTargets: HunterLendTarget[] } {
  const { graph, plan, room } = home;
  const roomName = room.name;
  const rcl = graph.rooms[roomName]?.rcl ?? room.controller?.level ?? 0;
  const labs = graph.labNode?.labs ?? [];
  const labCount = labs.length;
  const hasLabs = labCount >= 3;
  const term = graph.terminalNode?.terminal;
  const hasTerminal = Boolean(term);
  const mineralState = hasTerminal ? buildRoomMineralState(home, false) : null;
  const labStore = readLabCounts(graph);
  const stock: Partial<Record<ResourceConstant, number>> = {};
  const ownReserve: Partial<Record<UpgradeBoost | BuildBoost, number>> = {};
  for (const compound of LEND_UPGRADE_BOOSTS) {
    const held = (term?.store[compound] ?? 0) + (labStore[compound] ?? 0);
    if (held > 0) stock[compound] = held;
    const reserved = mineralState?.ownReserve?.[compound];
    if (reserved !== undefined && reserved > 0) ownReserve[compound] = reserved;
  }
  let liveBuildWork = 0;
  let localUpgraderCount = 0;
  const roomCreeps = graph.rooms[roomName]?.creeps;
  if (roomCreeps) {
    for (const c of roomCreeps) {
      if (c.memory.lendTo) continue;
      const job = c.memory.job;
      if (job?.startsWith("build:")) {
        liveBuildWork += lentCreepWork(c);
      } else if (job?.startsWith("upgrade:")) {
        localUpgraderCount++;
      }
    }
  }
  const ops = plan.ops;
  let plannedBuildWork = 0;
  let plannedBuildEnergyEt = 0;
  let usedSpawnEt = 0;
  let localUpgradeFlowEt = 0;
  for (const o of ops) {
    const kind = o.kind;
    if (kind === "spawn") {
      usedSpawnEt += o.score.spawnPartsEt;
    } else if (kind === "build" && !o.retiring) {
      const bOp = o as OpOf<"build">;
      plannedBuildWork += Math.max(1, bOp.target) * bOp.body.work;
      plannedBuildEnergyEt += bOp.inputs.supply.rate;
    } else if (kind === "upgrade" && !o.retiring) {
      localUpgradeFlowEt += (o as OpOf<"upgrade">).inputs.supply.rate;
    }
  }
  const ownBuildWork = Math.max(liveBuildWork, plannedBuildWork);
  const buildReserveMin = ownBuildWork * LAB_BOOST_MINERAL;
  for (const compound of LEND_BUILD_BOOSTS) {
    const held = (term?.store[compound] ?? 0) + (labStore[compound] ?? 0);
    if (held > 0) stock[compound] = held;
    const reserved = Math.max(mineralState?.ownReserve?.[compound] ?? 0, buildReserveMin);
    if (reserved > 0) ownReserve[compound] = reserved;
  }
  for (const compound of [...LEND_ATTACK_BOOSTS, ...LEND_HEAL_BOOSTS, ...LEND_MOVE_BOOSTS]) {
    const held = (term?.store[compound] ?? 0) + (labStore[compound] ?? 0);
    if (held > 0) stock[compound] = held;
  }
  const storage = graph.spawnNode ? storageOf(graph.spawnNode) : undefined;
  let labEnergy = 0;
  for (const l of labs) labEnergy += l.store[RESOURCE_ENERGY] ?? 0;
  const roomEnergyAvail = Math.min(room.energyAvailable ?? 0, graph.rooms[roomName]?.energyAvailable ?? 0);
  const energyAvailable =
    (term?.store[RESOURCE_ENERGY] ?? 0) + labEnergy + (storage?.store[RESOURCE_ENERGY] ?? 0) + roomEnergyAvail;
  const energyCapacity = graph.rooms[roomName]?.energyCapacityAvailable ?? room.energyCapacityAvailable;
  const spawns = graph.spawnNode?.spawns ?? [];
  const spawnCount = spawns.length;
  const spawnSparePartsEt = Math.max(0, spawnCount * SPAWN_RATE * SPAWN_HEADROOM - usedSpawnEt);
  const hasIdleSpawn = spawns.some(s => !s.spawning);
  const localBlocked = isLocalPickBlocking(graph, plan);
  const rawBankFlow = graph.spawnNode ? bankFlow(graph) : 0;
  const excessBankFlow = Math.max(0, rawBankFlow - plannedBuildEnergyEt - localUpgradeFlowEt);
  const upgradeFlowEt = localUpgradeFlowEt + excessBankFlow;
  const spawnBusyOrBacklogged =
    spawnSparePartsEt < SPAWN_BOTTLENECK_SPARE_ET ||
    (usedSpawnEt > 0 &&
      ((spawns.every(s => Boolean(s.spawning)) && localBlocked) || rawBankFlow > SPAWN_BOTTLENECK_EXCESS_FLOW_ET));
  const spawnBottlenecked = rcl <= 5 && energyCapacity < 2300 && spawnBusyOrBacklogged;
  const isDonor = rcl >= 8 || (rcl >= 6 && hasLabs);
  const spawnTickWorth = spawnBottlenecked
    ? DEFAULT_SPAWN_TICK_WORTH
    : hasIdleSpawn && !localBlocked
    ? 0
    : DEFAULT_BUSY_DONOR_SPAWN_WORTH;
  const sites = recipientSites(home, Game.rooms[roomName], roomName);
  const isClimbingRecipient = rcl <= 5 || (rcl === 6 && !hasLabs);
  const minSiteProgress =
    isClimbingRecipient && rcl <= 5 && spawnBottlenecked
      ? SPAWN_CAPPED_BUILD_MIN_PROGRESS
      : DEFAULT_MIN_MAJOR_SITE_PROGRESS;
  const majorSite = pickMajorSite(sites, minSiteProgress);
  let buildOp: OpOf<"build"> | undefined;
  if (majorSite) {
    const majorSiteId = majorSite.id;
    for (const o of ops) {
      if (o.kind === "build" && !o.retiring && (o as OpOf<"build">).inputs.site.id === majorSiteId) {
        buildOp = o as OpOf<"build">;
        break;
      }
    }
  }
  const buildSupplyNode = majorSite ? pickBuildSupplyNode(home, Game.rooms[roomName], majorSite) : null;
  const buildSupplyDist =
    buildOp && buildOp.inputs.dist > 0
      ? buildOp.inputs.dist
      : majorSite && buildSupplyNode
      ? Math.max(1, siteDist(majorSite, buildSupplyNode))
      : undefined;
  const buildEnergyEt =
    buildOp && buildOp.inputs.supply.rate > 0 ? buildOp.inputs.supply.rate : DEFAULT_BUILD_ENERGY_ET;
  const account = ledger?.accounts[roomName] ?? {
    balance: 0,
    ...defaultRoomCreditPolicy(rcl, focus === roomName, hasClimbing, isDonor)
  };
  const ctrlSpots = Math.max(0, countCtrlUpgradeSpots(graph, graph.controllerNode) - localUpgraderCount);
  const hunterDemands: HunterSpawnDemand[] = [];
  const hunterTargets: HunterLendTarget[] = [];
  if (graph.dens) {
    for (const [skRoom, den] of Object.entries(graph.dens)) {
      if (!den.hunterDonor || den.sources <= 0 || graph.raids?.[skRoom]) continue;
      const job = `hunt:${skRoom}`;
      let existingLentCount = 0;
      for (const c of creeps) {
        if (
          c.memory.lendKind === "hunter" &&
          c.memory.lendTo === roomName &&
          c.memory.job === job &&
          (c.spawning || (c.ticksToLive ?? 0) > den.walk + 60)
        ) {
          existingLentCount++;
        }
      }
      if (existingLentCount >= 1) continue;
      hunterDemands.push({
        kind: "hunter",
        recipientRoom: roomName,
        lairs: den.sources,
        lap: den.lap,
        countNeeded: 1,
        existingLentCount,
        worthEt: den.sources * KEEPER_SOURCE_RATE,
        siteWalk: den.walk,
        allowUnboosted: true,
        maxCreepsPerOrder: 1
      });
      hunterTargets.push({ skRoom, donorRoom: den.hunterDonor });
    }
  }
  const needsLentHunter = Boolean(
    graph.dens && Object.values(graph.dens).some(d => Boolean(d.hunterDonor) && d.sources > 0)
  );
  const state: SpawnLendRoomState = {
    room: roomName,
    rcl,
    hasLabs,
    labCount,
    hasTerminal,
    energyCapacity,
    upgradeFlowEt,
    buildEnergyEt,
    buildSupplyDist,
    ctrlSpots,
    spawnSparePartsEt,
    spawnTickWorth,
    stock,
    ownReserve,
    ownBuildWork,
    energyAvailable,
    energyReserve: DEFAULT_ENERGY_RESERVE,
    uses: { [RESOURCE_ENERGY]: energyUseCurve(rcl) },
    allowDonate: !leavesHome(graph),
    allowReceive: isClimbingRecipient || needsLentHunter,
    account
  };
  const demands: SpawnLendDemand[] = [...hunterDemands];
  if (isClimbingRecipient) {
    if (majorSite) {
      const allowUnboosted = energyCapacity < 2300 || spawnSparePartsEt < SPAWN_BOTTLENECK_SPARE_ET;
      const buildDemand: BuildSpawnDemand = {
        kind: "build",
        recipientRoom: roomName,
        remainingProgress: siteRemaining(majorSite),
        structureType: majorSite.structureType,
        buildEnergyEt,
        ...(buildSupplyDist !== undefined ? { buildSupplyDist } : {}),
        existingLentBuildWork: existingBuildWork.get(roomName) ?? 0,
        allowUnboosted: spawnBottlenecked && allowUnboosted
      };
      demands.push(buildDemand);
    }
    if (upgradeFlowEt > 0 && ctrlSpots > 0) {
      let existingLentUpgraders = 0;
      for (const c of creeps) {
        if (c.memory.lendTo === roomName && c.memory.lendKind !== "build" && c.memory.lendKind !== "hunter") {
          existingLentUpgraders++;
        }
      }
      const upgradeDemand: UpgradeSpawnDemand = {
        kind: "upgrade",
        recipientRoom: roomName,
        upgradeFlowEt,
        existingLentWork: existingWork.get(roomName) ?? 0,
        existingLentCreeps: existingLentUpgraders,
        ctrlSpots,
        allowUnboosted: spawnBottlenecked
      };
      demands.push(upgradeDemand);
    }
  }
  return { state, demands, hunterTargets };
}

function buildSpawnlessRoomAndDemand(
  room: Room,
  creeps: readonly Creep[],
  ledger: OpsCreditMemory | undefined,
  focus: string | undefined,
  hasClimbing: boolean
): { state: SpawnLendRoomState; demand: BuildSpawnDemand } | null {
  if (typeof room.find !== "function") return null;
  const site = room
    .find(FIND_MY_CONSTRUCTION_SITES)
    .find(s => s.structureType === STRUCTURE_SPAWN && siteRemaining(s) > 0);
  if (!site) return null;
  const sources = room.find(FIND_SOURCES);
  if (sources.length === 0) return null;
  const roomName = room.name;
  const rcl = room.controller?.level ?? 1;
  const buildEnergyEt = sources.length * SOURCE_RATE;
  let nearestDist = Infinity;
  for (const src of sources) {
    const d = Math.max(1, siteDist(site, src.pos));
    if (d < nearestDist) nearestDist = d;
  }
  const buildSupplyDist = Number.isFinite(nearestDist) ? nearestDist : 4;
  const sitePrefix = `build:${roomName}:`;
  const siteIdPrefix = `build:${site.id}`;
  let existingCount = 0;
  let existingBuildWork = 0;
  let existingBuildEnergyEt = 0;
  for (const c of creeps) {
    const isLent = c.memory.lendTo === roomName && c.memory.lendKind === "build";
    const job = c.memory.job;
    const isSponsor = !c.memory.lendTo && Boolean(job && (job.startsWith(sitePrefix) || job.startsWith(siteIdPrefix)));
    if (!isLent && !isSponsor) continue;
    const shape = countBodyParts(c);
    if (shape.work <= 0) continue;
    existingCount++;
    existingBuildWork += shape.work;
    existingBuildEnergyEt += buildRate(shape, buildSupplyDist);
  }
  const maxTotal = Math.max(2, sources.length * 2);
  const maxCreeps = Math.max(0, maxTotal - existingCount);
  const energyAvailable =
    (room.storage?.store[RESOURCE_ENERGY] ?? 0) +
    (room.terminal?.store[RESOURCE_ENERGY] ?? 0) +
    (room.energyAvailable ?? 0);
  const account = ledger?.accounts[roomName] ?? {
    balance: 0,
    ...defaultRoomCreditPolicy(rcl, focus === roomName, hasClimbing, false)
  };
  const state: SpawnLendRoomState = {
    room: roomName,
    rcl,
    hasLabs: false,
    labCount: 0,
    hasTerminal: Boolean(room.terminal),
    energyCapacity: room.energyCapacityAvailable || 300,
    energyAvailable,
    spawnSparePartsEt: 0,
    spawnTickWorth: Math.max(30, sources.length * 25),
    buildEnergyEt,
    buildSupplyDist,
    uses: { [RESOURCE_ENERGY]: energyUseCurve(rcl) },
    allowDonate: false,
    allowReceive: true,
    account
  };
  const demand: BuildSpawnDemand = {
    kind: "build",
    recipientRoom: roomName,
    remainingProgress: siteRemaining(site),
    structureType: STRUCTURE_SPAWN,
    buildEnergyEt,
    buildSupplyDist,
    existingLentBuildWork: existingBuildWork,
    existingLentBuildEnergyEt: existingBuildEnergyEt,
    maxCreeps,
    allowUnboosted: true
  };
  return { state, demand };
}

export function runBoostLends(
  homes: readonly PlannedRoom[],
  lentCreeps?: readonly Creep[],
  spawnless: readonly Room[] = []
): DarkPoolSpawnOrder[] {
  const allCreeps = typeof Game !== "undefined" && Game.creeps ? Object.values(Game.creeps) : lentCreeps ?? [];
  const creeps = lentCreeps ?? allCreeps;
  const homeByRoom = new Map<string, PlannedRoom>();
  for (const home of homes) homeByRoom.set(home.room.name, home);
  if (creeps.length > 0) stepUnboostedLentCreeps(homeByRoom, creeps);
  if (homes.length + spawnless.length < 2) return [];
  const creditHost = typeof Memory !== "undefined" ? (Memory as unknown as CreditMemoryHost) : undefined;
  let ledger = creditHost ? readCreditLedger(creditHost) : undefined;
  const focus = homes.find(h => h.graph.focus)?.graph.focus;
  const hasClimbing =
    spawnless.length > 0 || homes.some(h => (h.graph.rooms[h.room.name]?.rcl ?? h.room.controller?.level ?? 0) < 8);
  const existingWork = countExistingLentWork(creeps);
  const existingBuildWork = countExistingLentBuildWork(creeps);
  const roomStates: SpawnLendRoomState[] = [];
  const demands: SpawnLendDemand[] = [];
  const hunterTargetsByRecipient = new Map<string, HunterLendTarget[]>();
  for (const home of homes) {
    const built = buildSpawnLendRoomAndDemands(
      home,
      creeps,
      existingWork,
      existingBuildWork,
      ledger,
      focus,
      hasClimbing
    );
    roomStates.push(built.state);
    for (const d of built.demands) demands.push(d);
    if (built.hunterTargets.length > 0) hunterTargetsByRecipient.set(built.state.room, built.hunterTargets);
  }
  const seenRooms = new Set<string>(roomStates.map(s => s.room));
  for (const room of spawnless) {
    if (seenRooms.has(room.name)) continue;
    const built = buildSpawnlessRoomAndDemand(room, allCreeps, ledger, focus, hasClimbing);
    if (!built) continue;
    seenRooms.add(room.name);
    roomStates.push(built.state);
    demands.push(built.demand);
  }
  if (demands.length === 0) return [];
  if (!roomStates.some(s => s.allowDonate !== false && (s.spawnSparePartsEt ?? 0) > 0)) return [];
  const sampleMarket = homes.find(h => h.graph.market)?.graph.market;
  const hasMarket = Boolean(
    sampleMarket && (sampleMarket.bids("energy").length > 0 || (sampleMarket.usual("energy") ?? 0) > 0)
  );
  const result = planDarkPoolSpawns(roomStates, demands, {
    distance: (from: string, to: string) =>
      typeof Game !== "undefined" && Game.map?.getRoomLinearDistance
        ? Game.map.getRoomLinearDistance(from, to)
        : roomLinearDistance(from, to),
    ...(hasMarket ? { market: sampleMarket } : {})
  });
  const donorLabReady = (donor: PlannedRoom, doses: readonly BoostDose[]): boolean => {
    const labNode = donor.graph.labNode;
    if (!labNode?.labs?.length || doses.length === 0) return false;
    const hasTender = donor.graph.rooms[donor.room.name].creeps.some(
      c => !c.spawning && c.memory.job === `react:${labNode.id}`
    );
    const canStartReact = labNode.labs.length >= 3 && !donor.plan.ops.some(o => o.kind === "react" && !o.retiring);
    const term = labNode.terminal;
    const donorStorage = donor.graph.spawnNode ? storageOf(donor.graph.spawnNode) : undefined;
    const energyInLabs = labNode.labs.reduce((sum, l) => sum + (l.store[RESOURCE_ENERGY] ?? 0), 0);
    const energyInTerm = term?.store[RESOURCE_ENERGY] ?? 0;
    const energyInStorage = donorStorage?.store[RESOURCE_ENERGY] ?? 0;
    const totalEnergy = energyInLabs + energyInTerm + energyInStorage;
    let totalEnergyNeed = 0;
    let checkedDose = false;
    for (const dose of doses) {
      const compound = dose.mineral as ResourceConstant;
      const parts = dose.parts;
      if (parts <= 0) continue;
      checkedDose = true;
      totalEnergyNeed += LAB_BOOST_ENERGY * parts;
      const readyLab = labNode.labs.some(
        l =>
          l.mineralType === compound &&
          (l.store[compound] ?? 0) >= LAB_BOOST_MINERAL * parts &&
          (l.store[RESOURCE_ENERGY] ?? 0) >= LAB_BOOST_ENERGY * parts
      );
      if (readyLab) continue;
      if (hasTender && doses.length === 1) continue;
      if (hasTender || canStartReact) {
        const inLabs = labNode.labs.reduce(
          (sum, l) => sum + (l.mineralType === compound ? l.store[compound] ?? 0 : 0),
          0
        );
        const inTerm = term?.store[compound] ?? 0;
        if (inLabs + inTerm >= LAB_BOOST_MINERAL * parts) continue;
      }
      return false;
    }
    if (!checkedDose) return false;
    if (hasTender && doses.length === 1) return true;
    return totalEnergy >= totalEnergyNeed;
  };
  const usedBoostDonors = new Set<string>();
  const usedSpawns = new Set<string>();
  let ledgerDirty = false;
  for (const order of result.orders) {
    const kind = order.kind === "build" ? "build" : order.kind === "hunter" ? "hunter" : "upgrade";
    const isBoosted = order.doses.length > 0;
    const donor = homeByRoom.get(order.donorRoom);
    if (!donor || leavesHome(donor.graph)) continue;
    if (isLocalPickBlocking(donor.graph, donor.plan, kind === "hunter" ? 70 : -Infinity)) continue;
    if (kind === "upgrade" && order.body.work < 4) continue;
    let hunterTarget: HunterLendTarget | undefined;
    if (kind === "hunter") {
      const list = hunterTargetsByRecipient.get(order.recipientRoom);
      if (!list || list.length === 0) continue;
      const matchIdx = list.findIndex(t => t.donorRoom === order.donorRoom);
      hunterTarget = list.splice(matchIdx >= 0 ? matchIdx : 0, 1)[0];
    }
    if (isBoosted) {
      if (kind !== "hunter" && order.body.work < 4) continue;
      if (usedBoostDonors.has(order.donorRoom) || !order.compound) continue;
      if (creeps.some(c => c.memory.lendFrom === order.donorRoom && c.memory.lendTo && !c.memory.lendBoosted)) continue;
      if (!donorLabReady(donor, order.doses)) continue;
    }
    const idleSpawns = (donor.graph.spawnNode?.spawns ?? []).filter(
      s => !s.spawning && !usedSpawns.has(s.name || s.id)
    );
    if (idleSpawns.length === 0) continue;
    const cost = bodyCost(order.body);
    const spawnLimit = isBoosted || kind === "hunter" ? 1 : Math.min(order.count, idleSpawns.length);
    const compounds = order.doses.map(d => d.mineral as ResourceConstant);
    for (let i = 0; i < spawnLimit; i++) {
      const availEnergy = Math.min(donor.room.energyAvailable, donor.graph.rooms[donor.room.name].energyAvailable);
      if (availEnergy < cost) break;
      const spawn = idleSpawns[i];
      const name =
        kind === "hunter"
          ? `lendh_${hunterTarget!.skRoom}_${Game.time}_${spawn.name}`
          : kind === "build"
          ? `lendb_${order.recipientRoom}_${Game.time}_${spawn.name}`
          : `lend_${order.recipientRoom}_${Game.time}_${spawn.name}`;
      const memory = {
        job:
          kind === "hunter"
            ? `hunt:${hunterTarget!.skRoom}`
            : kind === "build"
            ? `lendBuild:${order.recipientRoom}`
            : `lend:${order.recipientRoom}`,
        opRoom: order.donorRoom,
        lendFrom: order.donorRoom,
        lendTo: order.recipientRoom,
        ...(kind === "build" ? { lendKind: "build" as const } : {}),
        ...(kind === "hunter" ? { lendKind: "hunter" as const } : {}),
        ...(isBoosted && order.compound ? { lendCompound: order.compound } : {}),
        ...(isBoosted && (compounds.length > 1 || kind === "hunter") ? { lendCompounds: compounds } : {}),
        lendBoosted: !isBoosted,
        spawnedAt: Game.time,
        arrived: false
      };
      const rc = spawn.spawnCreep(opsBodyList(order.body), name, { memory });
      if (rc === OK) {
        donor.graph.rooms[donor.room.name].energyAvailable -= cost;
        usedSpawns.add(spawn.name || spawn.id);
        if (isBoosted) usedBoostDonors.add(order.donorRoom);
        if (ledger && creditHost) {
          ledger = applyDarkPoolSpawn(ledger, {
            donorRoom: order.donorRoom,
            recipientRoom: order.recipientRoom,
            creditAmount: order.unitPrice
          });
          ledgerDirty = true;
        }
      }
    }
  }
  if (ledgerDirty && ledger && creditHost) {
    writeCreditLedger(creditHost, ledger);
  }
  return result.orders;
}

function tickMarketLog(homes: readonly PlannedRoom[], activeSegmentsOut?: number[]): void {
  if (typeof RawMemory === "undefined" || !RawMemory.segments || typeof RawMemory.setActiveSegments !== "function") {
    return;
  }
  if (typeof Game === "undefined" || !Game.market) return;
  const rooms: MarketLogRoomSummary[] = [];
  for (const home of homes) {
    const desk = home.graph.terminalNode?.terminal;
    if (!desk) continue;
    const storage = home.graph.spawnNode ? storageOf(home.graph.spawnNode) : undefined;
    rooms.push({
      name: home.graph.roomName,
      termEnergy: desk.store[RESOURCE_ENERGY] ?? 0,
      storEnergy: storage?.store[RESOURCE_ENERGY] ?? 0,
      termFree: typeof desk.store.getFreeCapacity === "function" ? desk.store.getFreeCapacity() : 0,
      storFree: storage && typeof storage.store.getFreeCapacity === "function" ? storage.store.getFreeCapacity() : 0
    });
  }
  if (rooms.length === 0) return;
  const allowSnap =
    typeof Game.cpu?.getUsed !== "function" || !Game.cpu.limit || Game.cpu.getUsed() < Game.cpu.limit * 0.8;
  recordMarketLog({
    tick: Game.time,
    rawMemory: {
      segments: RawMemory.segments,
      setActiveSegments: (ids: number[]) => {
        if (activeSegmentsOut) {
          activeSegmentsOut.length = 0;
          activeSegmentsOut.push(...ids);
        } else {
          RawMemory.setActiveSegments(ids);
        }
      }
    },
    market: Game.market,
    map: Game.map,
    memory: Memory,
    rooms,
    allowSnap
  });
}

let lastClosedCpuBudget: OpCpuBudgetSummary | undefined;
let lastTickCpuSample: CpuTickSample | undefined;

if (typeof global !== "undefined") {
  const g = global as {
    opsCpuBudget?: () => OpCpuBudgetSummary;
    opsLastCpuSample?: () => CpuTickSample | undefined;
  };
  g.opsLastCpuSample = () => lastTickCpuSample;
  g.opsCpuBudget = () => {
    const samples = getRecentCpuSamples();
    if (samples.length === 0 && lastClosedCpuBudget) return lastClosedCpuBudget;
    return summarizeOpCpuBudget(varianceSnapshot(getOpsVariance(), getOpsLedgers()), samples, {
      limit: typeof Game !== "undefined" ? Game.cpu?.limit ?? 0 : 0,
      resets: typeof Memory !== "undefined" ? Memory.opsCpu?.resets ?? 0 : 0,
      skippedTicks: typeof Memory !== "undefined" ? Memory.opsCpu?.skippedTicks ?? 0 : 0,
      errors: typeof Memory !== "undefined" ? Memory.opsCpu?.errors?.length ?? 0 : 0
    });
  };
}

let roomlessBootCleaned = false;
let hadRoomlessCreeps = false;

const tick = (): void => {
  const cEntry = cpuUsedNow();
  tickLoopErrors.length = 0;
  contain("empire", () => {
    const cpu = Game.cpu;
    const bucket = typeof cpu?.bucket === "number" ? cpu.bucket : Infinity;
    const limit = typeof cpu?.limit === "number" ? cpu.limit : Infinity;
    const tickLimit = typeof cpu?.tickLimit === "number" ? cpu.tickLimit : undefined;
    if (
      bucket > 0 &&
      tickLimit !== undefined &&
      limit > 0 &&
      ((bucket < 100 && tickLimit < 400) ||
        (limit <= 10 && bucket < 300 && tickLimit < 400 && Game.time % NEWS_EVERY !== 0))
    ) {
      return;
    }

    const gameRooms = Game.rooms;
    let hasVisibleRoom = false;
    for (const _ in gameRooms) {
      hasVisibleRoom = true;
      break;
    }
    const gameCreeps = Game.creeps;
    let hasLiveCreep = false;
    for (const _ in gameCreeps) {
      hasLiveCreep = true;
      break;
    }
    if (hasLiveCreep) hadRoomlessCreeps = true;
    if (!hasVisibleRoom && !hasLiveCreep && roomlessBootCleaned && !hadRoomlessCreeps && Game.time % NEWS_EVERY !== 0) {
      return;
    }

    beginTraffic();

    const lentCreeps: Creep[] = [];
    const unboostedLentRooms = new Set<string>();
    let liveCreepCount = 0;
    for (const name in gameCreeps) {
      liveCreepCount++;
      const c = gameCreeps[name];
      const mem = c.memory;
      if (mem.lp !== undefined) delete mem.lp;
      if (mem.lr !== undefined) delete mem.lr;
      // eslint-disable-next-line no-underscore-dangle
      if (mem._move !== undefined) stashMoveMemory(name, mem);
      const goal = mem.moveGoal as { x: number; y: number } | undefined;
      if (goal && c.room.name === mem.goalRoom) {
        c.moveTo(goal.x, goal.y, { reusePath: 5 });
      }
      if (mem.lendTo) {
        lentCreeps.push(c);
        if (!mem.lendBoosted && mem.lendFrom && lentCompoundsOf(mem).length > 0) {
          unboostedLentRooms.add(mem.lendFrom);
        }
      }
    }

    // Bury dead creeps.
    const memCreeps = Memory.creeps;
    if (memCreeps) {
      for (const name in memCreeps) {
        if (!gameCreeps[name]) {
          delete memCreeps[name];
          bodyShapeCache.delete(name);
          lastPosCache.delete(name);
          clearMoveCache(name);
        }
      }
    }

    clearLegacyEphemeralMemory();
    const previousLastTick = Memory.lastTick;
    Memory.lastTick = Game.time;
    const plans = getOpsPlans();
    const homes: PlannedRoom[] = [];
    const spawnless: Room[] = [];
    const spawnHomes: Room[] = [];

    const owned: Room[] = [];
    for (const roomName in gameRooms) {
      const room = gameRooms[roomName];
      if (!room.controller || !room.controller.my) continue;
      owned.push(room);
      if (!room.find(FIND_MY_SPAWNS).some(s => typeof s.isActive !== "function" || s.isActive())) {
        spawnless.push(room);
      } else {
        spawnHomes.push(room);
      }
    }

    if (owned.length === 0) {
      roomlessBootCleaned = true;
      if (liveCreepCount === 0) hadRoomlessCreeps = false;
      if (limit <= 10 && Memory.roomRanks) delete Memory.roomRanks;
    }

    const hasCreditMemory = (Memory as unknown as CreditMemoryHost).opsCredits !== undefined;
    if (owned.length > 0 || hasCreditMemory || Memory.opsSpawn !== undefined || Object.keys(plans).length > 0) {
      forgetLostRooms();
    }
    const empireLabPartners = owned.length > 0 ? collectEmpireLabPartners(gameRooms) : undefined;

    const homeTiming: HomePhaseTiming = { nodes: 0, placement: 0, plan: 0, replans: 0 };
    for (const room of spawnHomes) {
      const roomName = room.name;
      if (!wakes(roomName, shouldWakeAtOnce(roomName, plans, spawnHomes.length))) continue;
      let wokeHome: PlannedRoom | null = null;
      contain(roomName, () => {
        wokeHome = planHome(room, plans, unboostedLentRooms, empireLabPartners, homeTiming);
        if (wokeHome) homes.push(wokeHome);
      });
      if (!wokeHome) deferWake(roomName);
    }

    let empireCpu = 0;
    const cEmp0 = cpuUsedNow();
    if (owned.length > 0) {
      contain("safeMode", () => maybeActivateSafeMode(owned));
      for (const room of owned) contain(room.name, () => clearForeign(room));
    }
    if (homes.length > 0) {
      contain("observer", () => runObservers(homes));
      contain("adoption", () => adoptIdle(homes));
    }
    if (owned.length > 0 || hasCreditMemory) {
      contain("creditLedger", () => settleEmpireCredits(owned, homes));
    }
    if (homes.length >= 2) contain("mineralShare", () => runMineralSharing(homes));
    else {
      setDarkPoolExternalBudgets({});
      setDarkPoolResidualUses({});
      resetDarkPoolRawBuyers();
    }
    if (lentCreeps.length > 0) contain("boostLendCreeps", () => runBoostedLentCreeps(homes, lentCreeps));
    for (const home of homes) {
      contain(home.room.name, () => {
        joinCrowds(home);
      });
    }
    empireCpu += Math.max(0, cpuUsedNow() - cEmp0);

    const cOps0 = cpuUsedNow();
    if (homes.length > 0 || lentCreeps.length > 0 || liveCreepCount > 0) runHomes(homes, lentCreeps);
    const opsPhaseCpu = Math.max(0, cpuUsedNow() - cOps0);

    const cEmp1 = cpuUsedNow();
    if (homes.length > 0) contain("boostLend", () => runBoostLends(homes, lentCreeps, spawnless));

    if (homes.length > 0) {
      for (const room of spawnless) {
        contain(room.name, () => {
          if (!hasReachableHub(room.name)) runDisconnected(room);
        });
      }
    }

    runOutposts(owned);
    empireCpu += Math.max(0, cpuUsedNow() - cEmp1);

    const cTrf0 = cpuUsedNow();
    if (liveCreepCount > 0) resolveTraffic();
    const trafficCpu = Math.max(0, cpuUsedNow() - cTrf0);

    const cEmp2 = cpuUsedNow();
    const wantedSegments: number[] = [];
    if (homes.length > 0) contain("marketLog", () => tickMarketLog(homes, wantedSegments));
    if (owned.length > 0 && typeof Game.cpu?.getUsed === "function") {
      contain("roomRank", () => tickRoomRanks(spareCpu(Game.cpu)));
    }
    empireCpu += Math.max(0, cpuUsedNow() - cEmp2);

    const sample: CpuTickSample = {
      tick: Game.time,
      limit: Game.cpu?.limit ?? 0,
      bucket: typeof Game.cpu?.bucket === "number" ? Game.cpu.bucket : 0,
      total: cpuUsedNow(),
      memory: cEntry,
      nodes: homeTiming.nodes,
      placement: homeTiming.placement,
      plan: homeTiming.plan,
      ops: opsPhaseCpu,
      empire: empireCpu,
      traffic: trafficCpu,
      owned: owned.length,
      awake: homes.length,
      creeps: liveCreepCount,
      replans: homeTiming.replans
    };
    lastTickCpuSample = sample;
    if (owned.length === 0 && limit <= 10 && tickLoopErrors.length === 0 && Game.time % RECONCILE_WINDOW !== 0) {
      return;
    }
    const { needsSegmentActive, closedSummary } = recordCpuTelemetryTick({
      tick: Game.time,
      previousLastTick,
      sample,
      byRoom: getOpsVariance(),
      ledgers: getOpsLedgers(),
      memory: Memory,
      rawMemory: typeof RawMemory !== "undefined" ? RawMemory : undefined,
      windowSize: RECONCILE_WINDOW,
      loopErrors: tickLoopErrors,
      emitConsole: owned.length > 0 || limit > 10
    });
    if (closedSummary) lastClosedCpuBudget = closedSummary;
    if (
      typeof RawMemory !== "undefined" &&
      typeof RawMemory.setActiveSegments === "function" &&
      (wantedSegments.length > 0 || needsSegmentActive)
    ) {
      const merged = needsSegmentActive ? [...new Set([...wantedSegments, CPU_LOG_SEGMENT])] : wantedSegments;
      RawMemory.setActiveSegments(merged.slice(0, 10));
    }
  });
};

export const loop = keepMemory(tick);

import { BOOST_CYCLE, labTicks, shopForBoost, upgraderUses } from "./trade";
import {
  CREEP_LIFE,
  EXTRACTOR_PERIOD,
  HARVEST_MINERAL_POWER,
  LINK_CAPACITY,
  RAW_MINERAL_CAP,
  SOURCE_RATE,
  SPAWN_RATE,
  UPGRADE_POWER,
  bodyCost
} from "../primitives";
import { Market, creditWorth, shipShare } from "./worth";
import type { Op, RoadTile, Site } from "./contract";
import { RelayCandidateLeg, RoomPlacement, computeBestRelaySpot, planSpawnSpot } from "./placement";
import { TerrainOf, isClosed, isGuarded, limitKey, mapCacheToken, walkTiles } from "./paths";
import { haulerBodyFor, haulerFleetFor, labTenderBody, mineralMinerBody, upgraderBody } from "../sizing";
import { scoreHaul, scoreReact, scoreSpawn, scoreUpgrade } from "./ops";
import type { Goods } from "./labs";
import type { NodeGraph } from "./types";
import type { Tile } from "./sacs";
import { chooseGoal } from "./chemistry";
import { computeLabSite } from "./labSite";
import { doorToward } from "./rooms";
import { rateOf } from "./flow";

/** What every strategy must state to get a site built. */
export interface Offer {
  structureType: BuildableStructureConstant;
  x: number;
  y: number;
  forNodeId: string;
  /** Estimated e/t the standing structure is worth. */
  gainEt: number;
  why: string;
  /** Defaults to the home room. */
  room?: string;
  /** Overrides the usual price of the structure. */
  cost?: number;
  /** What a road route still has to pave, in build order. `id` then names the route. */
  tiles?: RoadTile[];
  id?: string;
}

export interface Survey {
  graph: NodeGraph;
  placement: RoomPlacement;
  /** The ops planned so far: gains are priced from what they cost today. */
  ops: Op[];
  budget: number;
}

export type Strategy = (survey: Survey) => Offer[];

const COST: Partial<Record<BuildableStructureConstant, number>> = {
  extension: 3000,
  container: 5000,
  link: 5000,
  spawn: 15000,
  storage: 30000,
  terminal: 100000,
  lab: 50000,
  extractor: 5000,
  road: 300,
  tower: 5000,
  observer: 8000
};
const SWAMP_ROAD_COST = 1500;
const SPAWN_SATURATION = 0.55;
const SPAWN_FULL = 0.85;

const tile = (p: { x: number; y: number }): number => p.x * 50 + p.y;

export const spawnName = (room: string, k: number): string => `${room}-spawn${k}`;

export const builtSpawn = (room: string, name: string): boolean => name.startsWith(`${room}-spawn`);

export const siteId = (room: string, s: { x: number; y: number; structureType: string }): string =>
  `${room}:${s.x},${s.y}:${s.structureType}`;

/** The one way to make a Site. */
export function propose(home: string, offer: Offer): Site {
  const { room = home, structureType, x, y, forNodeId, gainEt, why, tiles } = offer;
  const { id = siteId(room, offer), cost = COST[structureType] ?? 5000 } = offer;
  const site = { id, room, structureType, x, y, forNodeId, cost, gainEt, why, ...(tiles ? { tiles } : {}) };
  return site as unknown as Site;
}

export const paybackTicks = (site: { cost: number; gainEt: number }): number =>
  site.gainEt > 0 ? site.cost / site.gainEt : Infinity;

/** Whether a site earns what it still costs while the room is ours. */
export const paysBack = (graph: NodeGraph, site: { cost: number; gainEt: number }): boolean =>
  paybackTicks(site) < (graph.leavesIn ?? Infinity);

/** Body cost of the crews hauling on the legs `match` picks. */
function haulCost(ops: Op[], match: (leg: { from: string; to: string }) => boolean): number {
  let sum = 0;
  for (const op of ops) {
    if (op.kind !== "haul" && op.kind !== "roadHaul") continue;
    const from = op.inputs.supply.at;
    const to = op.inputs.toNodeId;
    if (from !== to && match({ from, to })) sum += ops.find(o => o.id === `spawn:${op.id}`)?.score.energyEt ?? 0;
  }
  return sum;
}

function labPostSet(graph: NodeGraph): Set<number> {
  const out = new Set<number>();
  for (const p of graph.labNode?.posts ?? []) out.add(tile(p));
  return out;
}

const extensions: Strategy = ({ graph, placement, ops }) => {
  const posts = labPostSet(graph);
  const spot = placement.extensions.find(s => !graph.occupiedPositions.has(tile(s)) && !posts.has(tile(s)));
  if (!spot) return [];
  const income = ops.reduce(
    (sum, op) => (op.kind === "mine" || op.kind === "work" ? sum + rateOf(op.score, "energy") : sum),
    0
  );
  const gainEt =
    (income * EXTENSION_ENERGY_CAPACITY[0]) / Math.max(300, graph.rooms[graph.roomName].energyCapacityAvailable);
  return [{ ...spot, gainEt, why: "bigger bodies" }];
};

const storageCap = (graph: NodeGraph): number => CONTROLLER_STRUCTURES.storage[graph.rooms[graph.roomName].rcl] ?? 0;

const bankContainer: Strategy = ({ graph, placement }) => {
  const bank = placement.storage;
  if (!bank || storageCap(graph) > 0 || graph.containerPositions.has(tile(bank))) return [];
  return [{ ...bank, structureType: STRUCTURE_CONTAINER, gainEt: 1, why: "no decay at the core" }];
};

const sourceContainers: Strategy = ({ graph, placement }) => {
  const offers: Offer[] = [];
  for (const src of graph.sourceNodes) {
    if (src.room !== graph.roomName || src.link) continue;
    if (src.stores?.some(st => st.structureType === STRUCTURE_CONTAINER)) continue;
    const spot = placement.sourceContainers[src.id];
    if (spot && !graph.containerPositions.has(tile(spot))) {
      offers.push({ ...spot, gainEt: 1, why: "no decay at the source" });
    }
  }
  return offers;
};

function isTileBuildableOverRoad(graph: NodeGraph, t: Tile): boolean {
  const k = tile(t);
  if (!graph.occupiedPositions.has(k)) return true;
  if (!graph.roadPositions?.has(k)) return false;
  const room = typeof Game !== "undefined" ? Game.rooms?.[graph.roomName] : undefined;
  if (!room || typeof room.lookForAt !== "function") return false;
  return !room.lookForAt(LOOK_STRUCTURES, t.x, t.y).some(st => st.structureType !== STRUCTURE_ROAD);
}

function isContainerTileFree(graph: NodeGraph, t: Tile): boolean {
  if (!isTileBuildableOverRoad(graph, t)) return false;
  if (!graph.occupiedPositions.has(tile(t))) return true;
  return !graph.openSites?.some(s => s.pos.roomName === graph.roomName && s.pos.x === t.x && s.pos.y === t.y);
}

function overflowContainerSpot(
  graph: NodeGraph,
  placement: RoomPlacement,
  ctrl: NodeGraph["nodes"][string],
  linkPos: Tile
): Tile | null {
  const terrain = typeof Game !== "undefined" ? Game.map?.getRoomTerrain?.(graph.roomName) : undefined;
  if (!terrain) return null;
  const hub = graph.spawnNode ?? ctrl;
  const rcl = graph.rooms[graph.roomName].rcl;
  const reserved = new Set<number>([
    ...placement.extensions.map(tile),
    ...(placement.spawns ?? []).map(tile),
    ...placement.towers.slice(0, CONTROLLER_STRUCTURES.tower?.[rcl] ?? 0).map(tile),
    ...labTiles(graph, placement).built.map(tile)
  ]);
  for (const t of [placement.storage, placement.spawnLink, placement.tellerPost, placement.terminal]) {
    if (t) reserved.add(tile(t));
  }
  let best: { x: number; y: number; score: number } | null = null;
  for (let dx = -3; dx <= 3; dx++) {
    for (let dy = -3; dy <= 3; dy++) {
      const r = Math.max(Math.abs(dx), Math.abs(dy));
      if (r < 2 || r > 3) continue;
      const x = ctrl.x + dx;
      const y = ctrl.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      const k = x * 50 + y;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL || reserved.has(k) || graph.containerPositions.has(k)) continue;
      if (!isContainerTileFree(graph, { x, y })) continue;
      const linkDist = Math.max(Math.abs(x - linkPos.x), Math.abs(y - linkPos.y));
      if (linkDist === 0) continue;
      let parkSlots = 0;
      for (let ax = -1; ax <= 1; ax++) {
        for (let ay = -1; ay <= 1; ay++) {
          if (ax === 0 && ay === 0) continue;
          const nx = x + ax;
          const ny = y + ay;
          if (nx < 1 || nx > 48 || ny < 1 || ny > 48) continue;
          if (nx === linkPos.x && ny === linkPos.y) continue;
          if (terrain.get(nx, ny) === TERRAIN_MASK_WALL || graph.obstaclePositions?.has(nx * 50 + ny)) continue;
          if (Math.max(Math.abs(nx - ctrl.x), Math.abs(ny - ctrl.y)) <= 3) parkSlots++;
        }
      }
      const d = Math.max(Math.abs(x - hub.x), Math.abs(y - hub.y));
      const comboBonus = linkDist === 2 ? 1.5 : 0;
      const swPenalty = terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 0.5 : 0;
      const score = parkSlots * 2 + comboBonus - d - swPenalty - Math.hypot(x - hub.x, y - hub.y) * 0.005;
      if (!best || score > best.score) best = { x, y, score };
    }
  }
  return best ? { x: best.x, y: best.y } : null;
}

const controllerContainer: Strategy = ({ graph, placement, ops }) => {
  const ctrl = graph.controllerNode;
  const spot = placement.controllerContainer;
  if (!ctrl || !spot || graph.containerPositions.has(tile(spot))) return [];
  if (ctrl.stores?.some(st => st.structureType === STRUCTURE_CONTAINER)) return [];
  if (!ctrl.link) return [{ ...spot, gainEt: 1, why: "no decay at the controller" }];
  const sameAsLink = spot.x === ctrl.link.pos.x && spot.y === ctrl.link.pos.y;
  const target = isContainerTileFree(graph, spot)
    ? spot
    : sameAsLink
    ? overflowContainerSpot(graph, placement, ctrl, ctrl.link.pos)
    : null;
  if (!target) return [];
  let hasLink = false;
  let linkInEt = 0;
  let overflowEt = 0;
  let minedEt = 0;
  const sinkSpawns = new Set<string>();
  for (const op of ops) {
    if (op.kind === "link" && op.inputs.toNodeId === ctrl.id) {
      hasLink = true;
      linkInEt += rateOf(op.score, "energy");
    } else if ((op.kind === "haul" || op.kind === "roadHaul") && op.inputs.toNodeId === ctrl.id) {
      overflowEt += rateOf(op.score, "energy");
      if (op.inputs.supply.at === graph.spawnNode?.id) sinkSpawns.add(`spawn:${op.id}`);
    } else if (op.kind === "upgrade") {
      sinkSpawns.add(`spawn:${op.id}`);
    } else if (op.kind === "mine" || op.kind === "work") {
      minedEt += rateOf(op.score, "energy");
    }
  }
  if (!hasLink || overflowEt <= 0) return [];
  let harvestBodyEt = 0;
  for (const op of ops) {
    if (op.kind !== "spawn" || sinkSpawns.has(op.id) || op.id.startsWith("spawn:build:")) continue;
    harvestBodyEt += op.score.energyEt;
  }
  const sustainedNetEt = minedEt + Math.max(0, graph.spawnNode?.inflowEt ?? 0) - harvestBodyEt;
  if (sustainedNetEt <= linkInEt) return [];
  return [
    { ...spot, x: target.x, y: target.y, gainEt: Math.min(1, overflowEt * 0.1), why: "buffer controller overflow" }
  ];
};

/** Find the exit tile for `dir` closest to `(fromX, fromY)` by Chebyshev range,
 *  breaking ties by Euclidean distance squared so open borders project straight
 *  across instead of picking the first corner tile (e.g. y=1). */
export function findClosestExitTile(room: Room, dir: ExitConstant, fromX: number, fromY: number): RoomPosition | null {
  let best: RoomPosition | null = null;
  let bestCheb = Infinity;
  let bestEuclidSq = Infinity;
  for (const e of room.find(dir)) {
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

let multiHopEntryCacheMap: unknown;
let multiHopEntryCacheClosed = "";
const multiHopEntryCache = new Map<string, { x: number; y: number }>();

const safeTerrainOf: TerrainOf = name => {
  if (isClosed(name) || isGuarded(name)) return undefined;
  try {
    const t = Game.map?.getRoomTerrain?.(name);
    return t && ((x, y) => t.get(x, y));
  } catch {
    return undefined;
  }
};

function multiHopEntryTile(
  home: Room,
  homeRoomName: string,
  from: NodeGraph["nodes"][string],
  dest: NodeGraph["nodes"][string]
): { x: number; y: number } | null {
  const curMap = mapCacheToken();
  if (curMap !== multiHopEntryCacheMap || limitKey() !== multiHopEntryCacheClosed) {
    multiHopEntryCacheMap = curMap;
    multiHopEntryCacheClosed = limitKey();
    multiHopEntryCache.clear();
  }
  const key = `${from.room}:${from.x},${from.y}->${homeRoomName}:${dest.x},${dest.y}`;
  const cached = multiHopEntryCache.get(key);
  if (cached) return cached;
  if (typeof Game.map?.getRoomTerrain === "function") {
    const walked = walkTiles(
      safeTerrainOf,
      { room: from.room, x: from.x, y: from.y },
      { room: homeRoomName, x: dest.x, y: dest.y },
      1
    );
    const first = walked?.find(t => t.room === homeRoomName);
    if (first) {
      const entry = { x: first.x, y: first.y };
      multiHopEntryCache.set(key, entry);
      return entry;
    }
  }
  if (typeof Game.map?.findRoute === "function") {
    const route = Game.map.findRoute(homeRoomName, from.room);
    if (Array.isArray(route) && route.length > 0) {
      const exit = findClosestExitTile(home, route[0].exit, dest.x, dest.y);
      if (exit) return { x: exit.x, y: exit.y };
    }
  }
  return null;
}

export function relayLegs(graph: NodeGraph, ops: Op[]): RelayCandidateLeg[] {
  const home = Game.rooms[graph.roomName];
  const legs: RelayCandidateLeg[] = [];
  if (!home) return legs;
  const rcl = graph.rooms[graph.roomName]?.rcl ?? 0;
  for (const op of ops) {
    if (op.kind !== "haul" && op.kind !== "roadHaul") continue;
    const from = graph.nodes[op.inputs.supply.at];
    const dest = graph.nodes[op.inputs.toNodeId];
    if (!from || !dest) continue;

    // Inbound: foreign source -> local node with link.
    if (from.room !== graph.roomName && dest.link) {
      if (dest !== graph.controllerNode && (dest !== graph.spawnNode || (graph.controllerNode?.link && rcl < 8))) {
        continue;
      }
      const dir = doorToward({ ...dest, room: home.name }, from.room) ? ERR_NO_PATH : home.findExitTo(from.room);
      const entry =
        dir === ERR_NO_PATH || dir === ERR_INVALID_ARGS
          ? multiHopEntryTile(home, graph.roomName, from, dest)
          : findClosestExitTile(home, dir, dest.x, dest.y);
      if (!entry) continue;
      legs.push({
        entryX: entry.x,
        entryY: entry.y,
        destId: dest.id,
        destX: dest.x,
        destY: dest.y,
        destLinkX: dest.link.pos.x,
        destLinkY: dest.link.pos.y,
        flowEt: rateOf(op.score, "energy")
      });
      continue;
    }

    // Outbound: local spawnNode with link -> foreign bank/spawn (vassal feeding a hub).
    if (
      from === graph.spawnNode &&
      from.link &&
      dest.room !== graph.roomName &&
      (dest.kind === "bank" || dest.kind === "spawn")
    ) {
      const dir = doorToward({ ...from, room: home.name }, dest.room) ? ERR_NO_PATH : home.findExitTo(dest.room);
      const exit =
        dir === ERR_NO_PATH || dir === ERR_INVALID_ARGS
          ? multiHopEntryTile(home, graph.roomName, dest, from)
          : findClosestExitTile(home, dir, from.x, from.y);
      if (!exit) continue;
      legs.push({
        entryX: exit.x,
        entryY: exit.y,
        destId: from.id,
        destX: from.x,
        destY: from.y,
        destLinkX: from.link.pos.x,
        destLinkY: from.link.pos.y,
        flowEt: rateOf(op.score, "energy")
      });
    }
  }
  return legs;
}

const nodeDist = (from: NodeGraph["nodes"][string], to: NodeGraph["nodes"][string]): number =>
  from.edges?.[to.id]?.dist ?? Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));

function haulCostFor(flow: number, walk: number, budget: number): number {
  if (flow <= 0 || walk < 4 || budget <= 0) return 0;
  const fleet = haulerFleetFor(flow, walk + 1, budget, false, false);
  if (!fleet) return 0;
  const hSpawn = scoreSpawn(fleet.body, 0);
  const hScore = scoreHaul(fleet.body, walk + 1, hSpawn.arrivalTtl ?? 0, flow);
  if (!hScore.ok || hScore.outputEt <= 0) return 0;
  return fleet.count * hScore.consumes.energyEt;
}

const UPGRADE_RANGE = 3;

function ctrlLinkSharedCapEt(graph: NodeGraph, ctrl: NodeGraph["nodes"][string], budget: number): number {
  if (!ctrl.link) return 0;
  let spots = 8;
  try {
    const terrain = typeof Game !== "undefined" ? Game.map?.getRoomTerrain?.(ctrl.room) : undefined;
    if (terrain) {
      let open = 0;
      const lp = ctrl.link.pos;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) continue;
          const x = lp.x + dx;
          const y = lp.y + dy;
          if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
          if (Math.max(Math.abs(x - ctrl.x), Math.abs(y - ctrl.y)) > UPGRADE_RANGE) continue;
          if (terrain.get(x, y) === 1) continue;
          if (graph.obstaclePositions?.has(x * 50 + y)) continue;
          open++;
        }
      }
      spots = Math.max(1, open);
    }
  } catch {
    spots = 8;
  }
  const rcl = graph.rooms[graph.roomName].rcl;
  const rclUpgradeCap = rcl === 8 ? 15 : Infinity;
  const upWorkEt = (upgraderBody(budget)?.work ?? 0) * UPGRADE_POWER;
  const maxDrain = Math.min(rclUpgradeCap / 0.97, Math.max(SOURCE_RATE, spots * upWorkEt));
  return Math.min(maxDrain, Math.max(SOURCE_RATE, Math.min(spots, 4) * upWorkEt));
}

function projectedRelayFlowEt(
  ctrl: NodeGraph["nodes"][string],
  relay: { x: number; y: number; forNodeId: string } | null,
  legs: RelayCandidateLeg[]
): number {
  if (!ctrl.link || !relay || relay.forNodeId !== ctrl.id) return 0;
  const cand: { savedDist: number; flowEt: number }[] = [];
  for (const l of legs) {
    if (l.destId !== ctrl.id) continue;
    const dDirect = Math.max(Math.abs(l.entryX - l.destX), Math.abs(l.entryY - l.destY));
    const dRelay = Math.max(Math.abs(l.entryX - relay.x), Math.abs(l.entryY - relay.y));
    if (dRelay + 6 > dDirect) continue;
    cand.push({ savedDist: dDirect - dRelay, flowEt: l.flowEt });
  }
  if (cand.length === 0) return 0;
  const linkRange = Math.max(1, Math.max(Math.abs(relay.x - ctrl.link.pos.x), Math.abs(relay.y - ctrl.link.pos.y)));
  const linkCapEt = 0.8 * (LINK_CAPACITY / linkRange);
  cand.sort((a, b) => b.savedDist - a.savedDist || b.flowEt - a.flowEt);
  let total = 0;
  for (const c of cand) {
    if (total + c.flowEt > linkCapEt + 1e-9) continue;
    total += c.flowEt;
  }
  return total;
}

function spawnLinkGainEt(
  graph: NodeGraph,
  ops: Op[],
  budget: number,
  spawn: NodeGraph["nodes"][string],
  ctrl: NodeGraph["nodes"][string],
  projectedRelayCtrl = 0
): number {
  const homeSources = graph.sourceNodes.filter(s => s.room === graph.roomName);
  const hasBank = graph.hasStorage || (spawn.stores?.length ?? 0) > 0;
  const hasLinkedSrc = homeSources.some(s => Boolean(s.link));
  if (!hasBank) return 0;
  if (!ctrl.link && !hasLinkedSrc) return 0.3;
  if (graph.rooms[graph.roomName].rcl < 7 && ctrl.link && !hasLinkedSrc && projectedRelayCtrl > 0) return 0.2;
  const liveBridge = haulCost(ops, l => l.from === spawn.id && l.to === ctrl.id);
  const linkToCtrl = ops.reduce(
    (s, o) => (o.kind === "link" && o.inputs.toNodeId === ctrl.id ? s + rateOf(o.score, "energy") : s),
    0
  );
  const upgradeEt = ops.reduce((s, o) => (o.kind === "upgrade" ? s + rateOf(o.score, "control") : s), 0);
  const linkRange = ctrl.link
    ? Math.max(1, Math.max(Math.abs(ctrl.link.pos.x - spawn.x), Math.abs(ctrl.link.pos.y - spawn.y)))
    : 0;
  const wireCap = linkRange > 0 ? 0.8 * (LINK_CAPACITY / linkRange) : 0;
  const unmet = Math.max(0, upgradeEt - linkToCtrl);
  const ctrlLinkRoom = Math.max(0, ctrlLinkSharedCapEt(graph, ctrl, budget) - linkToCtrl - projectedRelayCtrl);
  const cappedUnmet = Math.min(unmet, ctrlLinkRoom);
  const rawBridgeFlow = wireCap > 0 ? Math.min(wireCap, cappedUnmet) : cappedUnmet;
  const steadyBridgeFlow = cappedUnmet > 0 ? Math.max(SOURCE_RATE, rawBridgeFlow) : 0;
  const bridge = ctrl.link ? Math.max(liveBridge, haulCostFor(steadyBridgeFlow, nodeDist(spawn, ctrl), budget)) : 0;
  let wiredSources = 0;
  for (const src of homeSources) {
    if (!src.link) continue;
    const liveSrc = haulCost(ops, l => l.from === src.id && l.to === spawn.id);
    if (liveSrc > 0) {
      wiredSources += liveSrc;
      continue;
    }
    const directToCtrl = ops.some(
      o => o.kind === "link" && o.inputs.supply.at === src.id && o.inputs.toNodeId === ctrl.id
    );
    if (!directToCtrl) {
      wiredSources += haulCostFor(src.sourceCapEt ?? SOURCE_RATE, nodeDist(src, spawn), budget);
    }
  }
  const tBody = spawn.post
    ? { work: 0, carry: 6, move: 0 }
    : ctrl.link && budget >= 600
    ? { work: 0, carry: 8, move: 4 }
    : ctrl.link && budget >= 300
    ? { work: 0, carry: 4, move: 2 }
    : haulerBodyFor(SOURCE_RATE, 2, Math.min(budget, 400), false, false);
  const tSpawn = tBody ? scoreSpawn(tBody, spawn.post ? 0 : 1) : null;
  const tScore = tBody && tSpawn ? scoreHaul(tBody, 2, tSpawn.arrivalTtl ?? 0, SOURCE_RATE) : null;
  const teller = tScore?.ok ? tScore.consumes.energyEt : 0;
  const rcl = graph.rooms[graph.roomName].rcl;
  const relayCount = graph.relayNodes?.length ?? 0;
  let relayUnlock = 0;
  if (rcl >= 8 && (spawn.spawns?.length ?? 0) >= 3 && relayCount > 0) {
    const remoteDirect = haulCost(ops, l => l.to === spawn.id && graph.nodes[l.from]?.room !== graph.roomName);
    relayUnlock = Math.max(relayCount * 2, remoteDirect * 0.25);
  }
  return Math.max(0.3, bridge + wiredSources + relayUnlock - teller);
}

const MIN_SOURCE_LINK_GAIN_ET = 0.2;

const links: Strategy = ({ graph, placement, ops, budget }) => {
  const ctrl = graph.controllerNode;
  const spawn = graph.spawnNode;
  if (!ctrl || !spawn) return [];
  const free = (s: { x: number; y: number }): boolean => {
    const k = tile(s);
    if (!graph.occupiedPositions.has(k)) return true;
    if (!graph.roadPositions.has(k)) return false;
    const room = Game.rooms[graph.roomName];
    if (!room || typeof room.lookForAt !== "function") return false;
    return !room.lookForAt(LOOK_STRUCTURES, s.x, s.y).some(st => st.structureType !== STRUCTURE_ROAD);
  };
  const offers: Offer[] = [];
  const ctrlSpot = placement.controllerLink;
  if (ctrlSpot && !ctrl.link && free(ctrlSpot)) {
    const gainEt = Math.max(
      0.6,
      haulCost(ops, l => l.to === ctrl.id)
    );
    offers.push({ ...ctrlSpot, gainEt, why: "wire to the controller" });
  }
  let projectedRelayCtrl = 0;
  if (ctrl.link || spawn.link) {
    const legs = relayLegs(graph, ops);
    const relay = computeBestRelaySpot(graph, legs, spawn.link?.pos ?? placement.spawnLink ?? spawn);
    const site = labTiles(graph, placement);
    const taken = new Set([...placement.extensions, ...site.built, ...site.walked].map(tile));
    if (relay && relay.score > 0.25 && !taken.has(tile(relay))) {
      offers.push({ ...relay, gainEt: relay.score, why: "relay shortens remote hauls" });
      projectedRelayCtrl = projectedRelayFlowEt(ctrl, relay, legs);
    }
  }
  const srcCandidates: { spot: Offer; totalHaul: number }[] = [];
  for (const src of graph.sourceNodes) {
    const spot = placement.sourceLinks[src.id];
    if (src.room !== graph.roomName || src.link || !spot || !free(spot)) continue;
    srcCandidates.push({
      spot: spot as unknown as Offer,
      totalHaul: haulCost(ops, l => l.from === src.id)
    });
  }
  if (srcCandidates.length > 0) {
    const srcTax = SOURCE_ENERGY_CAPACITY / 300 / 33;
    const allowPositiveGain =
      graph.rooms[graph.roomName].rcl < 8 && Boolean(ctrl.link && spawn.link && graph.terminalNode);
    for (const { spot, totalHaul } of srcCandidates) {
      const gainEt = totalHaul - srcTax;
      if (allowPositiveGain ? gainEt > 0 : gainEt >= MIN_SOURCE_LINK_GAIN_ET) {
        offers.push({ ...spot, gainEt, why: "no haulers from this source" });
      }
    }
  }
  const hub = placement.spawnLink;
  if (hub && !spawn.link && free(hub)) {
    offers.push({
      ...hub,
      gainEt: spawnLinkGainEt(graph, ops, budget, spawn, ctrl, projectedRelayCtrl),
      why: "core end of the wire"
    });
  }
  return offers;
};

const storage: Strategy = ({ graph, placement }) => {
  const bank = placement.storage;
  if (!bank || graph.hasStorage || storageCap(graph) === 0) return [];
  if (graph.occupiedPositions.has(tile(bank)) && !graph.containerPositions.has(tile(bank))) return [];
  return [{ ...bank, gainEt: 1.5, why: "bank" }];
};

const TERMINAL_GAIN_ET = 5;
const DONOR_LOCAL_OVERHEAD_ET = 4.5;
const DONOR_SURPLUS_CAP_ET = 16;

function lin1TerminalGainEt(graph: NodeGraph, partner: Room, rcl: number, theirRcl: number, budget: number): number {
  const isDonor = rcl === 8 && theirRcl === 7;
  const isClimber = rcl === 7 && theirRcl === 8;
  if ((!isDonor && !isClimber) || !graph.spawnNode) return 0;
  const bank = graph.banks?.find(b => b.room === partner.name);
  const edge = bank ? graph.spawnNode.edges[bank.id] : undefined;
  const landDist = edge?.dist;
  if (landDist === undefined || landDist <= 0) return 0;
  const climberName = isClimber ? graph.roomName : partner.name;
  const remCp = isClimber
    ? Math.max(0, graph.rooms[graph.roomName].rclProgressTotal - graph.rooms[graph.roomName].rclProgress)
    : Math.max(
        0,
        (partner.controller?.progressTotal ?? (typeof CONTROLLER_LEVELS !== "undefined" ? CONTROLLER_LEVELS[7] : 0)) -
          (partner.controller?.progress ?? 0)
      );
  if (remCp <= 0) return 0;
  const donorRoom = isDonor ? Game.rooms[graph.roomName] : partner;
  const donorSources = isDonor
    ? Math.max(1, graph.sourceNodes.filter(s => graph.miningRoomOf[s.id] === graph.roomName).length)
    : donorRoom?.find?.(FIND_SOURCES)?.length ?? 2;
  const flowEt = Math.max(0, donorSources * SOURCE_RATE - DONOR_LOCAL_OVERHEAD_ET);
  if (flowEt < 1) return 0;
  const fleet = haulerFleetFor(flowEt, landDist, budget, Boolean(edge?.roaded));
  const fleetHire = fleet ? scoreSpawn(fleet.body, 1) : null;
  const fleetScore = fleet && fleetHire ? scoreHaul(fleet.body, landDist, fleetHire.arrivalTtl ?? 0, flowEt) : null;
  const landEt = fleet && fleetScore?.ok ? fleet.count * fleetScore.consumes.energyEt : 0;
  if (landEt <= 0) return 0;
  const range = Game.map?.getRoomLinearDistance?.(graph.roomName, partner.name) ?? 1;
  const loss = shipShare(range);
  const taxEt = flowEt * loss;
  const loadFlowEt = flowEt * (1 + loss);
  const loadBody = haulerBodyFor(loadFlowEt, 2, budget, false);
  const loadHire = loadBody ? scoreSpawn(loadBody, 2) : null;
  const loadScore = loadBody && loadHire ? scoreHaul(loadBody, 2, loadHire.arrivalTtl ?? 0, loadFlowEt) : null;
  const loaderEt = loadScore?.ok ? loadScore.consumes.energyEt * 2 : 0;
  const netGainEt = landEt - taxEt - loaderEt;
  if (netGainEt <= 0) return 0;
  const climberRoom = isClimber ? Game.rooms[graph.roomName] : partner;
  const climberSources = isClimber
    ? Math.max(1, graph.sourceNodes.filter(s => s.room === graph.roomName).length)
    : climberRoom?.find?.(FIND_SOURCES)?.length ?? 1;
  const otherRooms = Object.values(Game.rooms).filter(r => r.name !== climberName && r.controller?.my);
  const liveInflow = isClimber ? Math.max(0, graph.spawnNode.inflowEt ?? 0) : 0;
  const estClimberRate = Math.max(
    SOURCE_RATE,
    climberSources * SOURCE_RATE +
      otherRooms.reduce((sum, r) => sum + ((r.controller?.level ?? 0) >= 7 ? DONOR_SURPLUS_CAP_ET : 0), 0),
    climberSources * SOURCE_RATE + liveInflow
  );
  const remTicks = remCp / estClimberRate;
  const buildCost = (COST.terminal ?? 100000) * (partner.terminal ? 1 : 2);
  return buildCost / netGainEt < remTicks ? netGainEt : 0;
}

const terminalSite: Strategy = ({ graph, placement, budget }) => {
  const { rcl } = graph.rooms[graph.roomName];
  if ((CONTROLLER_STRUCTURES.terminal?.[rcl] ?? 0) === 0 || (graph.built.terminal ?? 0) > 0 || graph.terminalPosition) {
    return [];
  }
  if (!graph.hasStorage || !graph.spawnNode) return [];
  if ((graph.built.extension ?? 0) < (CONTROLLER_STRUCTURES.extension?.[rcl] ?? 0)) return [];
  const myStore = graph.spawnNode.bufferedEnergy ?? 0;
  let feedsRooms = false;
  let lin1Gain = 0;
  if (typeof Game !== "undefined") {
    for (const r of Object.values(Game.rooms)) {
      if (r.name === graph.roomName || !r.controller?.my) continue;
      const theirRcl = r.controller.level ?? 0;
      if (theirRcl < 6) continue;
      const dist = Game.map?.getRoomLinearDistance?.(graph.roomName, r.name) ?? 0;
      const reachable = graph.banks === undefined || graph.banks.some(b => b.room === r.name);
      if (dist < 2 && reachable && !(rcl === 8 && Boolean(r.terminal))) {
        const gain = lin1TerminalGainEt(graph, r, rcl, theirRcl, budget);
        if (gain > lin1Gain) lin1Gain = gain;
        continue;
      }
      const theirStore = r.storage?.store?.[RESOURCE_ENERGY] ?? 0;
      if (
        Boolean(r.terminal) ||
        (rcl === 8 && theirRcl < 8 && theirStore < 50000) ||
        (theirRcl === 8 && rcl < 8 && myStore < 50000) ||
        (myStore >= 50000 && theirStore < 50000) ||
        (theirStore >= 50000 && myStore < 50000)
      ) {
        feedsRooms = true;
        break;
      }
    }
  }
  const marketOpen = creditWorth(graph.market) !== null;
  if (!feedsRooms && lin1Gain <= 0 && !marketOpen) return [];
  const labPlan = marketOpen ? computeLabSite(graph, placement) : null;
  const labSpot =
    labPlan && labPlan.labs.length >= 3 && isTileBuildableOverRoad(graph, labPlan.terminal)
      ? {
          structureType: STRUCTURE_TERMINAL,
          x: labPlan.terminal.x,
          y: labPlan.terminal.y,
          forNodeId: graph.spawnNode.id
        }
      : null;
  const spot = labSpot ?? placement.terminal;
  if (!spot || !isTileBuildableOverRoad(graph, spot)) return [];
  return [{ ...spot, gainEt: feedsRooms || marketOpen ? TERMINAL_GAIN_ET : lin1Gain, why: "shipping and market" }];
};

function labStock(graph: NodeGraph, terminal: StructureTerminal): Goods {
  const stock: Goods = {};
  const add = (store: Record<string, unknown> | undefined): void => {
    if (!store) return;
    for (const r of Object.keys(store)) {
      const n = store[r];
      if (r !== RESOURCE_ENERGY && typeof n === "number" && n > 0) stock[r] = (stock[r] ?? 0) + n;
    }
  };
  add(terminal.store as unknown as Record<string, unknown>);
  const bank = graph.spawnNode?.stores?.find(s => s.structureType === STRUCTURE_STORAGE);
  add(bank?.store as unknown as Record<string, unknown>);
  for (const lab of graph.labNode?.labs ?? []) {
    add(lab.store as unknown as Record<string, unknown>);
  }
  return stock;
}

function tenderUpkeep(budget: number, labs: number, walk: number): { upkeepEt: number; hire: number } | null {
  const tender = labTenderBody(budget, labs);
  if (!tender) return null;
  const spawned = scoreSpawn(tender, walk);
  if (!spawned.ok || !spawned.arrivalTtl) return null;
  return {
    upkeepEt: scoreReact(tender, spawned.arrivalTtl, 1).consumes.energyEt,
    hire: bodyCost(tender)
  };
}

function upgraderWorkParts(graph: NodeGraph, ops: Op[]): number {
  const ctrlId = graph.controllerNode?.id;
  const spawnId = graph.spawnNode?.id;
  const sinkSpawns = new Set<string>();
  let upgradeEt = 0;
  let minedEt = 0;
  for (const op of ops) {
    if (op.kind === "upgrade") {
      upgradeEt += rateOf(op.score, "control");
      sinkSpawns.add(`spawn:${op.id}`);
    } else if (
      (op.kind === "haul" || op.kind === "roadHaul") &&
      spawnId &&
      ctrlId &&
      op.inputs.supply.at === spawnId &&
      op.inputs.toNodeId === ctrlId
    ) {
      sinkSpawns.add(`spawn:${op.id}`);
    } else if (op.kind === "mine" || op.kind === "work") {
      minedEt += rateOf(op.score, "energy");
    }
  }
  let harvestBodyEt = 0;
  for (const op of ops) {
    if (op.kind !== "spawn" || sinkSpawns.has(op.id) || op.id.startsWith("spawn:build:")) continue;
    harvestBodyEt += op.score.energyEt;
  }
  const inflowEt = Math.max(0, graph.spawnNode?.inflowEt ?? 0);
  const raw = Math.max(upgradeEt, minedEt + inflowEt - harvestBodyEt);
  return graph.rooms[graph.roomName].rcl === 8 ? Math.min(15, raw) : raw;
}

function ownBoostGainEt(labs: number, stock: Goods, upkeepEt: number, market: Market, workParts: number): number {
  if (labs < 3 || workParts <= 0 || typeof BOOSTS === "undefined") return 0;
  const uses = upgraderUses(workParts, stock);
  const picked = shopForBoost(labs, uses, stock, market);
  if (!picked || picked.list.gain <= 0) return 0;
  const { target, list } = picked;
  const units = Math.floor((uses[target]?.amount ?? 0) - (stock[target] || 0));
  if (units <= 0) return 0;
  const ticks = labTicks(target, units, stock, labs);
  const made = Math.min(units, (units * BOOST_CYCLE) / ticks);
  const gainEt = (made * list.gain) / BOOST_CYCLE;
  return gainEt > upkeepEt ? gainEt - upkeepEt : 0;
}

function labGainEt(
  standing: number,
  stock: Goods,
  budget: number,
  walk: number,
  market: Market,
  workParts = 0
): number {
  const uses = workParts > 0 && typeof BOOSTS !== "undefined" ? upgraderUses(workParts, stock) : {};
  const netFor = (labs: number, hire: number, upkeepEt: number): number => {
    const choice = chooseGoal(labs, stock, stock, upkeepEt, hire, market, undefined, uses);
    const stockNet = choice ? Math.max(0, choice.gainEt - upkeepEt) : 0;
    const ownNet = ownBoostGainEt(labs, stock, upkeepEt, market, workParts);
    return Math.max(stockNet, ownNet);
  };
  if (standing < 3) {
    const t3 = tenderUpkeep(budget, 3, walk);
    if (!t3) return 0;
    const net = netFor(3, t3.hire, t3.upkeepEt);
    return net > 0 ? net / (3 - standing) : 0;
  }
  const tCur = tenderUpkeep(budget, standing, walk);
  const tNext = tenderUpkeep(budget, standing + 1, walk);
  if (!tCur || !tNext) return 0;
  const minGain = COST.lab ?? 50000;
  return Math.max(0, netFor(standing + 1, minGain, tNext.upkeepEt) - netFor(standing, minGain, tCur.upkeepEt));
}

const labSite: Strategy = ({ graph, placement, ops, budget }) => {
  const { rcl } = graph.rooms[graph.roomName];
  const cap = CONTROLLER_STRUCTURES[STRUCTURE_LAB]?.[rcl] ?? 0;
  const standing = graph.built.lab ?? 0;
  if (cap === 0 || standing >= cap) return [];
  if ((graph.built.extension ?? 0) < (CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION]?.[rcl] ?? 0)) return [];
  const terminal = graph.terminalNode?.terminal;
  if (!graph.terminalNode || !terminal || !graph.hasStorage || !graph.spawnNode) return [];
  if (!graph.market || creditWorth(graph.market) === null) return [];
  if (typeof REACTION_TIME === "undefined" || typeof REACTIONS === "undefined") return [];
  const termPos = graph.terminalPosition ?? graph.terminalNode;
  const site = computeLabSite(graph, placement);
  if (!site || site.labs.length < 3 || site.terminal.x !== termPos.x || site.terminal.y !== termPos.y) return [];
  const standingLabs = new Set((graph.labPositions ?? []).map(tile));
  if (site.labs.slice(0, 2).some(s => !standingLabs.has(tile(s)) && !isTileBuildableOverRoad(graph, s))) return [];
  const spot = site.labs.slice(0, cap).find(s => !standingLabs.has(tile(s)) && isContainerTileFree(graph, s));
  if (!spot) return [];
  const walk =
    graph.spawnNode.edges?.[graph.terminalNode.id]?.dist ??
    Math.max(Math.abs(termPos.x - graph.spawnNode.x), Math.abs(termPos.y - graph.spawnNode.y));
  const gainEt = labGainEt(
    standing,
    labStock(graph, terminal),
    budget,
    walk,
    graph.market,
    upgraderWorkParts(graph, ops)
  );
  if (gainEt <= 0) return [];
  return [
    {
      structureType: STRUCTURE_LAB,
      x: spot.x,
      y: spot.y,
      forNodeId: graph.terminalNode.id,
      gainEt,
      why: "react profitable compounds"
    }
  ];
};

/** A raid comes every INVADERS_ENERGY_GOAL mined and stops the room's work until its creeps die of age. */
const towers: Strategy = ({ graph, placement, ops }) => {
  const { rcl } = graph.rooms[graph.roomName];
  const standing = graph.built.tower ?? 0;
  const raidedNow = Boolean(graph.raids?.[graph.roomName]);
  const growing = (graph.built.extension ?? 0) < (CONTROLLER_STRUCTURES.extension[rcl] ?? 0);
  if ((growing || standing >= 2) && !raidedNow) return [];
  const posts = labPostSet(graph);
  const spot = placement.towers.find(s => !graph.occupiedPositions.has(tile(s)) && !posts.has(tile(s)));
  if (!spot) return [];
  const income = ops.reduce(
    (sum, op) => (op.kind === "mine" || op.kind === "work" ? sum + rateOf(op.score, "energy") : sum),
    0
  );
  const raided = Math.min(1, (CREEP_LIFE_TIME * income) / INVADERS_ENERGY_GOAL);
  const rawGain = (income * raided) / (1 + 4 * standing);
  return [{ ...spot, gainEt: raidedNow ? rawGain : Math.min(4, rawGain), why: "raids end sooner" }];
};

export function roadGoal(node: NodeGraph["nodes"][string]): { x: number; y: number } {
  if (node.kind !== "spawn") return node;
  const store =
    node.stores?.find(s => s.structureType === STRUCTURE_STORAGE) ??
    node.stores?.find(s => s.structureType === STRUCTURE_CONTAINER);
  return store?.pos ?? node;
}

export function corridorTiles(
  roomName: string,
  from: { x: number; y: number },
  to: { x: number; y: number },
  blocked?: Set<number>
): { x: number; y: number }[] {
  const home = Game.rooms[roomName];
  if (home && typeof home.findPath === "function") {
    const start = new RoomPosition(from.x, from.y, roomName);
    const goal = new RoomPosition(to.x, to.y, roomName);
    const path = home.findPath(start, goal, {
      ignoreCreeps: true,
      range: 1,
      costCallback:
        blocked && blocked.size > 0
          ? (name, matrix) => {
              if (name !== roomName) return matrix;
              const out = matrix.clone();
              for (const key of blocked) {
                out.set(Math.floor(key / 50), key % 50, 255);
              }
              return out;
            }
          : undefined
    });
    if (path.length > 0) return path;
  }
  const tiles: { x: number; y: number }[] = [];
  const length = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  let cx = from.x;
  let cy = from.y;
  for (let step = 1; step < length; step++) {
    cx += Math.sign(to.x - cx);
    cy += Math.sign(to.y - cy);
    if (cx === to.x && cy === to.y) break;
    tiles.push({ x: cx, y: cy });
  }
  return tiles;
}

function opHaulCost(ops: Op[], op: Op): number {
  return ops.find(o => o.id === `spawn:${op.id}`)?.score.energyEt ?? 0;
}

const ROAD_SAVES = 0.25;
const SWAMP_SAVES = 6;

interface Route {
  id: string;
  room: string;
  forNodeId: string;
  /** Every tile the route walks, from the end where its energy is. */
  path: Tile[];
  length: number;
  crewEt: number;
  /** Road hauler bodies already run here, so only missing tiles still pay. */
  roaded: boolean;
  swampOnly?: boolean;
  why: string;
}

const pavedAt = (graph: NodeGraph, room: string, t: Tile): boolean =>
  room === graph.roomName
    ? graph.roadPositions.has(tile(t))
    : Boolean(Game.rooms[room]?.lookForAt(LOOK_STRUCTURES, t.x, t.y).some(s => s.structureType === STRUCTURE_ROAD));

const openRoadAt = (graph: NodeGraph, room: string, t: Tile): ConstructionSite | undefined =>
  graph.openSites.find(
    s => s.structureType === STRUCTURE_ROAD && s.pos.roomName === room && s.pos.x === t.x && s.pos.y === t.y
  );

/** The tiles of a road site still unpaved, at what each has left to build. */
export function tilesLeft(graph: NodeGraph, room: string, tiles: RoadTile[]): RoadTile[] {
  return tiles
    .filter(t => !pavedAt(graph, room, t))
    .map(t => {
      const open = openRoadAt(graph, room, t);
      return open ? { ...t, cost: open.progressTotal - open.progress } : t;
    });
}

const perTileEt = (route: Route): number => (ROAD_SAVES * route.crewEt) / Math.max(1, route.length);

/** One route, one project. Plain ground pays once the route is whole, since only then do
 * road bodies run it, so plain tiles already down still count until that day. A tile
 * other routes also walk is paid for once and worth its saving on each. */
function routeOffer(graph: NodeGraph, route: Route, others: Route[], blocked: (t: Tile) => boolean): Offer | null {
  const terrain = Game.map.getRoomTerrain(route.room);
  const own = perTileEt(route);
  const seen = new Set<number>();
  const missing: RoadTile[] = [];
  let gainEt = 0;
  for (const { x, y } of route.path) {
    const key = tile({ x, y });
    const ground = terrain.get(x, y);
    if (seen.has(key) || ground === TERRAIN_MASK_WALL) continue;
    seen.add(key);
    const swamp = ground === TERRAIN_MASK_SWAMP;
    if (route.swampOnly && !swamp) continue;
    if (pavedAt(graph, route.room, { x, y })) {
      if (!swamp && !route.roaded) gainEt += own;
      continue;
    }
    if (blocked({ x, y })) continue;
    missing.push({ x, y, cost: swamp ? SWAMP_ROAD_COST : COST.road ?? 300 });
    const shared = others.filter(o => o.room === route.room && o.path.some(t => tile(t) === key));
    gainEt += shared.reduce((sum, o) => sum + perTileEt(o), own) * (swamp ? SWAMP_SAVES : 1);
  }
  if (missing.length === 0) return null;
  const tiles = tilesLeft(graph, route.room, missing);
  return {
    structureType: STRUCTURE_ROAD,
    x: tiles[0].x,
    y: tiles[0].y,
    room: route.room,
    id: route.id,
    forNodeId: route.forNodeId,
    gainEt,
    why: `${route.why}, ${tiles.length} tiles`,
    cost: tiles.reduce((sum, t) => sum + t.cost, 0),
    tiles
  };
}

function routeOffers(graph: NodeGraph, routes: Route[], blocked: (t: Tile) => boolean): Offer[] {
  return routes.reduce<Offer[]>((offers, route) => {
    const others = routes.filter(o => o !== route);
    const offer = routeOffer(graph, route, others, blocked);
    return offer ? offers.concat(offer) : offers;
  }, []);
}

/** The labs' ground, once the room is old enough to build on it. */
function labTiles(graph: NodeGraph, placement: RoomPlacement): { built: Tile[]; walked: Tile[] } {
  const mayBuild = (CONTROLLER_STRUCTURES.terminal?.[graph.rooms[graph.roomName].rcl] ?? 0) > 0;
  const site = mayBuild ? computeLabSite(graph, placement) : null;
  if (!site) return { built: [], walked: [] };
  return { built: [site.terminal, ...site.labs, ...site.posts], walked: site.access };
}

function keptPositions(graph: NodeGraph, placement: RoomPlacement): Set<number> {
  const rcl = graph.rooms[graph.roomName].rcl;
  const kept = new Set([...placement.extensions, ...labTiles(graph, placement).built].map(tile));
  for (const t of [
    placement.storage,
    placement.spawnLink,
    placement.tellerPost,
    placement.terminal,
    ...placement.towers.slice(0, CONTROLLER_STRUCTURES.tower[rcl] ?? 0)
  ]) {
    if (t) kept.add(tile(t));
  }
  if ((CONTROLLER_STRUCTURES.spawn[rcl] ?? 0) > 1) {
    for (const t of placement.spawns ?? []) kept.add(tile(t));
  }
  if (rcl >= 8 && placement.observer) kept.add(tile(placement.observer));
  return kept;
}

function linkPositions(placement: RoomPlacement): Set<number> {
  const linkSpots = new Set<number>();
  for (const t of [placement.controllerLink, ...Object.values(placement.sourceLinks)]) {
    if (t) linkSpots.add(tile(t));
  }
  return linkSpots;
}

/** A road saves about a quarter of the hauler parts over its corridor, swamp far more. */
const roads: Strategy = ({ graph, placement, ops, budget }) => {
  if (budget < 550) return [];
  const kept = keptPositions(graph, placement);
  const linkSpots = linkPositions(placement);
  const routes = new Map<string, Route>();
  for (const op of ops) {
    if (op.kind !== "haul" && op.kind !== "roadHaul") continue;
    const from = graph.nodes[op.inputs.supply.at];
    const to = graph.nodes[op.inputs.toNodeId];
    if (!from || !to || from === to || from.room !== graph.roomName || to.room !== graph.roomName) continue;
    const crewEt = opHaulCost(ops, op);
    if (crewEt <= 0) continue;
    const id = `${graph.roomName}:${from.id}->${to.id}:road`;
    const known = routes.get(id);
    if (known) {
      known.crewEt += crewEt;
      continue;
    }
    const start = roadGoal(from);
    const goal = roadGoal(to);
    const roaded = Boolean(from.edges?.[to.id]?.roaded);
    const path = corridorTiles(graph.roomName, start, goal, roaded ? undefined : kept);
    routes.set(id, {
      id,
      room: graph.roomName,
      forNodeId: from.id,
      path: to.kind === "spawn" ? [...path].reverse() : path,
      length: Math.max(path.length, Math.abs(goal.x - start.x), Math.abs(goal.y - start.y)),
      crewEt,
      roaded,
      why: "haul route"
    });
  }
  const blocked = (t: Tile): boolean =>
    graph.occupiedPositions.has(tile(t)) || kept.has(tile(t)) || linkSpots.has(tile(t));
  return routeOffers(graph, [...routes.values()], blocked);
};

/** Swamp on the way out of a remote room, where its haulers head for the exit home. */
const remoteRoads: Strategy = ({ graph, ops, budget }) => {
  if (budget < 550) return [];
  const routes = new Map<string, Route>();
  for (const op of ops) {
    if (op.kind !== "haul") continue;
    const from = graph.nodes[op.inputs.supply.at];
    if (!from || from.room === graph.roomName) continue;
    const crewEt = opHaulCost(ops, op);
    if (crewEt <= 0) continue;
    const id = `${from.room}:${from.id}->${graph.roomName}:road`;
    const to = graph.nodes[op.inputs.toNodeId];
    const fullDist =
      (to ? from.edges?.[to.id]?.dist : undefined) ??
      (graph.spawnNode ? from.edges?.[graph.spawnNode.id]?.dist : undefined) ??
      0;
    const known = routes.get(id);
    if (known) {
      known.crewEt += crewEt;
      known.length = Math.max(known.length, fullDist);
      continue;
    }
    const remote = Game.rooms[from.room];
    const exit = remote && wayOut(remote, graph.roomName, from);
    if (!exit) continue;
    const walked = corridorTiles(from.room, from, exit);
    const path = walked.filter(t => t.x > 0 && t.x < 49 && t.y > 0 && t.y < 49);
    const length = Math.max(walked.length, fullDist, Math.abs(exit.x - from.x), Math.abs(exit.y - from.y));
    routes.set(id, {
      id,
      room: from.room,
      forNodeId: from.id,
      path,
      length,
      crewEt,
      roaded: false,
      swampOnly: true,
      why: "swamp on a remote haul route"
    });
  }
  return routeOffers(graph, [...routes.values()], () => false);
};

/** The border tile or portal by which the walk from `from` leaves its room. */
function wayOut(room: Room, toRoom: string, from: Tile): Tile | null {
  const door = doorToward({ room: room.name, x: from.x, y: from.y }, toRoom);
  if (door && door.room === room.name) return door;
  const dir = room.findExitTo(door?.room ?? toRoom);
  if (dir === undefined || dir === ERR_NO_PATH || dir === ERR_INVALID_ARGS) return null;
  return findClosestExitTile(room, dir, from.x, from.y);
}

const sendSwampRoads: Strategy = ({ graph, ops, budget }) => {
  if (budget < 550 || !graph.spawnNode) return [];
  const home = Game.rooms[graph.roomName];
  if (!home) return [];
  const routes: Route[] = [];
  for (const op of ops) {
    if (op.kind !== "haul") continue;
    const from = graph.nodes[op.inputs.supply.at];
    const to = graph.nodes[op.inputs.toNodeId];
    if (!from || !to || from.room !== graph.roomName || to.room === graph.roomName || to.kind !== "bank") continue;
    const lin = Game.map?.getRoomLinearDistance?.(graph.roomName, to.room) ?? 99;
    if (lin !== 1) continue;
    const crewEt = opHaulCost(ops, op);
    if (crewEt <= 0) continue;
    const dir = home.findExitTo(to.room);
    if (dir === undefined || dir === ERR_NO_PATH || dir === ERR_INVALID_ARGS) continue;
    const exit = findClosestExitTile(home, dir, from.x, from.y);
    if (!exit) continue;
    const walked = corridorTiles(graph.roomName, from, exit);
    const path = walked.filter(t => t.x > 0 && t.x < 49 && t.y > 0 && t.y < 49);
    const fullDist = from.edges?.[to.id]?.dist ?? walked.length;
    routes.push({
      id: `${graph.roomName}:${from.id}->${to.id}:swamp`,
      room: graph.roomName,
      forNodeId: from.id,
      path,
      length: Math.max(walked.length, fullDist, Math.abs(exit.x - from.x), Math.abs(exit.y - from.y)),
      crewEt,
      roaded: false,
      swampOnly: true,
      why: "swamp on a send corridor"
    });
  }
  return routeOffers(graph, routes, (t: Tile): boolean => graph.occupiedPositions.has(tile(t)));
};

const SWAMP_ROAD_UPKEEP_ET = 0.005;

function cardinalMidpoint(a: Tile, b: Tile): Tile | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) + Math.abs(dy) !== 2 || (dx !== 0 && dy !== 0)) return null;
  return { x: a.x + dx / 2, y: a.y + dy / 2 };
}

const hubSwampRoads: Strategy = ({ graph, placement, ops, budget }) => {
  if (budget < 550 || !graph.hasStorage || !graph.spawnNode) return [];
  const storePos = graph.spawnNode.stores?.find(s => s.structureType === STRUCTURE_STORAGE)?.pos;
  const termPos =
    graph.terminalPosition ??
    (graph.terminalNode?.room === graph.roomName ? { x: graph.terminalNode.x, y: graph.terminalNode.y } : null);
  if (!storePos || !termPos) return [];
  const spawnPos = graph.spawnNode.spawns?.[0]?.pos ?? { x: graph.spawnNode.x, y: graph.spawnNode.y };
  const path: Tile[] = [];
  const seen = new Set<number>();
  for (const mid of [cardinalMidpoint(storePos, termPos), cardinalMidpoint(storePos, spawnPos)]) {
    if (!mid) continue;
    const key = tile(mid);
    if (seen.has(key)) continue;
    seen.add(key);
    path.push(mid);
  }
  if (path.length === 0) return [];
  let crewEt = 0;
  for (const op of ops) {
    if (op.room !== graph.roomName) continue;
    if (op.kind === "fill") {
      crewEt += opHaulCost(ops, op);
    } else if (op.kind === "haul" || op.kind === "roadHaul") {
      const fromId = op.inputs.supply.at;
      const toId = op.inputs.toNodeId;
      const from = graph.nodes[fromId];
      if (!from || from.room !== graph.roomName) continue;
      if (
        fromId === graph.spawnNode.id ||
        toId === graph.spawnNode.id ||
        (graph.terminalNode && toId === graph.terminalNode.id)
      ) {
        crewEt += opHaulCost(ops, op);
      }
    }
  }
  if (crewEt <= 0) return [];
  const kept = keptPositions(graph, placement);
  const linkSpots = linkPositions(placement);
  const blocked = (t: Tile): boolean =>
    graph.occupiedPositions.has(tile(t)) || kept.has(tile(t)) || linkSpots.has(tile(t));
  const route: Route = {
    id: `${graph.roomName}:hub:swamp`,
    room: graph.roomName,
    forNodeId: graph.spawnNode.id,
    path,
    length: Math.max(2, path.length),
    crewEt,
    roaded: false,
    swampOnly: true,
    why: "swamp inside the hub core"
  };
  const offer = routeOffer(graph, route, [], blocked);
  if (!offer) return [];
  const tileCount = offer.tiles?.length ?? 0;
  const gainEt = offer.gainEt - SWAMP_ROAD_UPKEEP_ET * tileCount;
  if (gainEt <= 0) return [];
  return [{ ...offer, gainEt }];
};

function rcl8Hold(graph: NodeGraph, budget: number, excess: number): number {
  if (excess <= 0 || budget <= 0 || !graph.spawnNode || !graph.controllerNode) return 0;
  const ctrl = graph.controllerNode;
  const spawn = graph.spawnNode;
  const walk = spawn.edges?.[ctrl.id]?.dist ?? Math.max(Math.abs(ctrl.x - spawn.x), Math.abs(ctrl.y - spawn.y));
  const uBody = upgraderBody(budget);
  const uSpawn = uBody ? scoreSpawn(uBody, walk) : null;
  const uScore = uBody && uSpawn ? scoreUpgrade(uBody, 0, uSpawn.arrivalTtl ?? 0, 100) : null;
  const upPerEt = uScore && uScore.ok && uScore.cpEt > 0 ? uScore.consumes.spawnPartsEt / uScore.cpEt : 0;
  const hasStore = Boolean(
    spawn.stores?.some(s => s.structureType === STRUCTURE_STORAGE || s.structureType === STRUCTURE_CONTAINER)
  );
  const wired = Boolean(spawn.link && ctrl.link && hasStore && budget >= 600);
  const hBody = !wired && walk >= 4 ? haulerBodyFor(SOURCE_RATE, walk + 1, budget, false, false) : null;
  const hSpawn = hBody ? scoreSpawn(hBody, 0) : null;
  const hScore = hBody && hSpawn ? scoreHaul(hBody, walk + 1, hSpawn.arrivalTtl ?? 0, SOURCE_RATE) : null;
  const brPerEt = hScore && hScore.ok && hScore.outputEt > 0 ? hScore.consumes.spawnPartsEt / hScore.outputEt : 0;
  return excess * (upPerEt + brPerEt);
}

export function spawnGainEt(graph: NodeGraph, ops: Op[], budget = 0): number {
  const live = graph.spawnNode?.spawns?.length ?? 0;
  if (live === 0) return 0;
  const sinkIds = new Set<string>();
  for (const op of ops) {
    if (op.kind === "upgrade") sinkIds.add(`spawn:${op.id}`);
    if (
      (op.kind === "haul" || op.kind === "roadHaul") &&
      op.inputs.supply.at === graph.spawnNode?.id &&
      op.inputs.toNodeId === graph.controllerNode?.id
    ) {
      sinkIds.add(`spawn:${op.id}`);
    }
  }
  let harvestLoad = 0;
  let sinkLoad = 0;
  let mined = 0;
  let harvestBodies = 0;
  let sinkBodies = 0;
  let control = 0;
  const worked = new Set<string>();
  for (const op of ops) {
    if (op.kind === "build" || op.id.startsWith("spawn:build:")) continue;
    if (sinkIds.has(op.id)) {
      sinkLoad += op.score.spawnPartsEt;
      if (op.kind === "spawn") sinkBodies += op.score.energyEt;
    } else {
      harvestLoad += op.score.spawnPartsEt;
      if (op.kind === "spawn") harvestBodies += op.score.energyEt;
    }
    if (op.kind === "mine" || op.kind === "work") {
      mined += rateOf(op.score, "energy");
      worked.add(op.inputs.sourceNodeId);
    }
    if (op.kind === "upgrade" || op.kind === "work") control += rateOf(op.score, "control");
  }
  if (mined <= 0) return 0;
  const idle = graph.sourceNodes
    .filter(s => graph.miningRoomOf[s.id] === graph.roomName && !worked.has(s.id) && !s.sealed)
    .reduce((sum, s) => sum + (s.sourceCapEt ?? SOURCE_RATE), 0);
  const inflow = Math.max(0, graph.spawnNode?.inflowEt ?? 0);
  const grossNet = Math.max(0, mined + inflow - harvestBodies);
  const sinkScale = idle === 0 && control > grossNet && control > 0 ? grossNet / control : 1;
  const load = harvestLoad + sinkLoad * sinkScale;
  const net = Math.max(0, grossNet - sinkBodies * sinkScale);
  const localNet = Math.max(0, mined - harvestBodies - sinkBodies * sinkScale);
  const rcl = graph.rooms[graph.roomName].rcl;
  const held = rcl === 8 && idle > 0 ? rcl8Hold(graph, budget, Math.max(0, net - 15)) : 0;
  const effLoad = load + held;
  const busy = effLoad / (live * SPAWN_RATE);
  if (busy < SPAWN_SATURATION || effLoad <= 0) return 0;
  const unburned = rcl < 8 ? Math.max(0, net - control) : 0;
  const demand = (idle * localNet) / mined + unburned + (busy - SPAWN_SATURATION) * net;
  const ramp = Math.min(1, (busy - SPAWN_SATURATION) / (SPAWN_FULL - SPAWN_SATURATION));
  return ramp * Math.min((SPAWN_RATE * net) / effLoad, demand);
}

const spawns: Strategy = ({ graph, placement, ops, budget }) => {
  if (!graph.spawnNode) return [];
  const posts = labPostSet(graph);
  const spot = (placement.spawns ?? []).find(s => !graph.occupiedPositions.has(tile(s)) && !posts.has(tile(s)));
  if (!spot) return [];
  const gainEt = spawnGainEt(graph, ops, budget);
  return gainEt > 0 ? [{ ...spot, gainEt, why: "spawns saturated" }] : [];
};

const MINERAL_MIN_STORAGE_ENERGY = 6000;
const MINERAL_MIN_DEST_FREE = 2000;

function mineralDestFree(graph: NodeGraph): number {
  const store = graph.spawnNode?.stores?.find(s => s.structureType === STRUCTURE_STORAGE);
  const terminal = graph.spawnNode?.terminal;
  return Math.max(store?.store?.getFreeCapacity?.() ?? 0, terminal?.store?.getFreeCapacity?.() ?? 0);
}

function mineralSpareCapacity(graph: NodeGraph): boolean {
  const min = graph.mineralNode;
  if (!min || !graph.hasStorage) return false;
  const { rcl } = graph.rooms[graph.roomName];
  if (rcl < 6 || (min.mineralAmount ?? 0) <= 0 || (min.mineralStock ?? 0) >= RAW_MINERAL_CAP) return false;
  const store = graph.spawnNode?.stores?.find(s => s.structureType === STRUCTURE_STORAGE);
  if ((store?.store?.[RESOURCE_ENERGY] ?? 0) < MINERAL_MIN_STORAGE_ENERGY) return false;
  return mineralDestFree(graph) >= MINERAL_MIN_DEST_FREE && isGrown(graph);
}

function isGrown(graph: NodeGraph): boolean {
  const { rcl } = graph.rooms[graph.roomName];
  if (rcl >= 8) return true;
  const spawnCount = graph.spawnNode?.spawns?.length ?? 1;
  const extCap = CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION]?.[rcl] ?? 0;
  return spawnCount >= 2 && (graph.built.extension ?? 0) >= extCap;
}

const extractor: Strategy = ({ graph, budget }) => {
  const min = graph.mineralNode;
  if (!min || min.extractor || !mineralSpareCapacity(graph)) return [];
  const body = mineralMinerBody(budget);
  if (!body) return [];
  const rate = ((body.work * HARVEST_MINERAL_POWER) / EXTRACTOR_PERIOD) * 1.5;
  const gainEt = Math.max(1, rate - 3.5);
  return [
    {
      structureType: "extractor" as BuildableStructureConstant,
      x: min.x,
      y: min.y,
      forNodeId: min.id,
      gainEt,
      why: "harvest home mineral"
    }
  ];
};

const mineralContainer: Strategy = ({ graph, placement, ops }) => {
  const miners = ops.find(o => o.kind === "mineMineral")?.target ?? 0;
  const min = graph.mineralNode;
  if (!min || !min.extractor || !miners) return [];
  if ((min.stores ?? []).filter(st => st.structureType === STRUCTURE_CONTAINER).length >= miners) return [];
  const terrain = Game.map?.getRoomTerrain?.(graph.roomName);
  if (!terrain) return [];
  const blocked = new Set<number>([
    ...graph.occupiedPositions,
    ...graph.containerPositions,
    ...placement.extensions.map(tile),
    ...labTiles(graph, placement).built.map(tile),
    ...(placement.spawns ?? []).map(tile)
  ]);
  for (const t of [placement.storage, placement.spawnLink, placement.tellerPost, placement.terminal]) {
    if (t) blocked.add(tile(t));
  }
  const hub = graph.spawnNode ?? min;
  let best: { x: number; y: number; score: number } | null = null;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = min.x + dx;
      const y = min.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      if (terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (blocked.has(x * 50 + y)) continue;
      const score = -(Math.hypot(x - hub.x, y - hub.y) + (terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 0.5 : 0));
      if (!best || score > best.score) best = { x, y, score };
    }
  }
  return best
    ? [
        {
          structureType: STRUCTURE_CONTAINER,
          x: best.x,
          y: best.y,
          forNodeId: min.id,
          gainEt: 1.5,
          why: "no decay at the mineral"
        }
      ]
    : [];
};

const OBSERVER_GAIN_ET = bodyCost({ work: 0, carry: 0, move: 1 }) / CREEP_LIFE;
const SAME_SHARD_ROOM = /^[WE]\d+[NS]\d+$/;

const observer: Strategy = ({ graph, placement }) => {
  const { rcl } = graph.rooms[graph.roomName];
  const cap = CONTROLLER_STRUCTURES.observer?.[rcl] ?? 0;
  if (rcl < 8 || cap === 0 || (graph.built.observer ?? 0) >= cap) return [];
  if ((graph.built.extension ?? 0) < (CONTROLLER_STRUCTURES.extension?.[8] ?? 60)) return [];
  const spot = placement.observer;
  if (!spot || !graph.spawnNode || graph.occupiedPositions.has(tile(spot))) return [];
  const range = typeof OBSERVER_RANGE !== "undefined" ? OBSERVER_RANGE : 10;
  const inRange = (graph.unseen ?? []).some(room => {
    if (room === graph.roomName || !SAME_SHARD_ROOM.test(room) || !SAME_SHARD_ROOM.test(graph.roomName)) return false;
    const dist = Game.map?.getRoomLinearDistance?.(graph.roomName, room);
    return dist !== undefined && Number.isFinite(dist) && dist <= range;
  });
  if (!inRange) return [];
  return [
    {
      structureType:
        typeof STRUCTURE_OBSERVER !== "undefined" ? STRUCTURE_OBSERVER : ("observer" as BuildableStructureConstant),
      x: spot.x,
      y: spot.y,
      forNodeId: graph.spawnNode.id,
      gainEt: OBSERVER_GAIN_ET,
      why: "watch unseen rooms without scouts"
    }
  ];
};

export const STRATEGIES: Strategy[] = [
  extensions,
  bankContainer,
  sourceContainers,
  controllerContainer,
  links,
  storage,
  terminalSite,
  labSite,
  spawns,
  extractor,
  mineralContainer,
  towers,
  observer,
  roads,
  hubSwampRoads,
  remoteRoads,
  sendSwampRoads
];

/** Lays out the first spawn of a room of ours. A site another player left there takes up the one spawn allowed. */
export function markFirstSpawn(room: Room, { x, y }: { x: number; y: number }): void {
  const left = room.find(FIND_HOSTILE_CONSTRUCTION_SITES);
  for (const site of left) site.remove();
  if (left.length === 0) room.createConstructionSite(x, y, STRUCTURE_SPAWN);
}

/** The first spawn of the room being settled: worth what the room's own sources give. */
export function colonySite(graph: NodeGraph): Site | null {
  const { colony } = graph;
  const ctrl = colony && graph.nodes[colony.controllerNodeId];
  if (!colony || !ctrl) return null;
  const sources = graph.sourceNodes.filter(s => s.room === colony.room);
  const spot = colony.site ? colony.site.pos : planSpawnSpot(colony.room, [ctrl, ...sources]);
  if (!spot || sources.length === 0) return null;
  const reach = (s: { x: number; y: number }): number => Math.max(Math.abs(s.x - spot.x), Math.abs(s.y - spot.y));
  const nearest = sources.reduce((best, s) => (reach(s) < reach(best) ? s : best));
  return propose(graph.roomName, {
    structureType: STRUCTURE_SPAWN,
    x: spot.x,
    y: spot.y,
    room: colony.room,
    forNodeId: nearest.id,
    gainEt: (sources.length * SOURCE_ENERGY_CAPACITY) / ENERGY_REGEN_TIME,
    why: "first spawn of a new room"
  });
}

function levelAllows(graph: NodeGraph, site: Site): boolean {
  if (site.room !== graph.roomName) return true;
  const open = graph.openSites.filter(
    s => s.pos.roomName === site.room && s.structureType === site.structureType
  ).length;
  const limit = CONTROLLER_STRUCTURES[site.structureType]?.[graph.rooms[graph.roomName].rcl] ?? 0;
  return (graph.built[site.structureType] ?? 0) + open < limit;
}

export const holdsTile = (site: Site, room: string, t: Tile): boolean =>
  site.room === room && Boolean(site.tiles?.some(own => own.x === t.x && own.y === t.y));

/** Tiles of a route kept laid out ahead of its builders. */
const LAID_AHEAD = 5;

export function layRoad(graph: NodeGraph, site: Site, tiles: RoadTile[]): void {
  const room = Game.rooms[site.room];
  let laid = 0;
  for (const t of room ? tilesLeft(graph, site.room, tiles) : []) {
    if (laid >= LAID_AHEAD) return;
    if (!openRoadAt(graph, site.room, t)) {
      const rc = room.createConstructionSite(t.x, t.y, STRUCTURE_ROAD);
      if (rc === ERR_FULL) return;
      if (rc !== OK) continue;
    }
    laid++;
  }
}

export function offeredSites(survey: Survey): Site[] {
  return STRATEGIES.reduce<Offer[]>((list, strategy) => list.concat(strategy(survey)), [])
    .map(offer => propose(survey.graph.roomName, offer))
    .filter(site => levelAllows(survey.graph, site) && paysBack(survey.graph, site));
}

/** The shortest payback wins; ties go to the earlier strategy. A route under way keeps
 * its turn among roads, so none is left half paved for another. */
export function bestSite(survey: Survey, all = offeredSites(survey)): Site | null {
  const { graph } = survey;
  const laid = (site: Site): boolean =>
    graph.openSites.some(s => s.structureType === STRUCTURE_ROAD && holdsTile(site, s.pos.roomName, s.pos));
  const anyLaid = all.some(laid);
  return all
    .filter(site => !anyLaid || site.structureType !== STRUCTURE_ROAD || laid(site))
    .reduce<Site | null>((best, site) => (!best || paybackTicks(site) < paybackTicks(best) ? site : best), null);
}

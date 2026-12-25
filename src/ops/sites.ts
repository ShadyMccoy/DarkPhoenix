import type { Op, Site } from "./contract";
import { rateOf } from "./flow";
import { RelayCandidateLeg, RoomPlacement, computeBestRelaySpot, planSpawnSpot } from "./placement";
import type { NodeGraph } from "./types";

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
  storage: 30000,
  road: 300,
  spawn: 15000,
  tower: 5000
};
const SWAMP_ROAD_COST = 1500;

const tile = (p: { x: number; y: number }): number => p.x * 50 + p.y;

export const siteId = (room: string, s: { x: number; y: number; structureType: string }): string =>
  `${room}:${s.x},${s.y}:${s.structureType}`;

/** The one way to make a Site. */
export function propose(home: string, offer: Offer): Site {
  const { room = home, structureType, x, y, forNodeId, gainEt, why, cost = COST[structureType] ?? 5000 } = offer;
  return { id: siteId(room, offer), room, structureType, x, y, forNodeId, cost, gainEt, why } as unknown as Site;
}

export const paybackTicks = (site: { cost: number; gainEt: number }): number =>
  site.gainEt > 0 ? site.cost / site.gainEt : Infinity;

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

const extensions: Strategy = ({ graph, placement, ops }) => {
  const spot = placement.extensions.find(s => !graph.occupiedPositions.has(tile(s)));
  if (!spot) return [];
  const income = ops.reduce(
    (sum, op) => (op.kind === "mine" || op.kind === "work" ? sum + rateOf(op.score, "energy") : sum),
    0
  );
  const gainEt = (income * EXTENSION_ENERGY_CAPACITY[0]) / Math.max(300, graph.rooms[graph.roomName].energyCapacityAvailable);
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

const controllerContainer: Strategy = ({ graph, placement }) => {
  const ctrl = graph.controllerNode;
  const spot = placement.controllerContainer;
  if (!ctrl || !spot || ctrl.link || graph.containerPositions.has(tile(spot))) return [];
  if (ctrl.stores?.some(st => st.structureType === STRUCTURE_CONTAINER)) return [];
  return [{ ...spot, gainEt: 1, why: "no decay at the controller" }];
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

function relayLegs(graph: NodeGraph, ops: Op[]): RelayCandidateLeg[] {
  const home = Game.rooms[graph.roomName];
  const legs: RelayCandidateLeg[] = [];
  if (!home) return legs;
  for (const op of ops) {
    if (op.kind !== "haul" && op.kind !== "roadHaul") continue;
    const from = graph.nodes[op.inputs.supply.at];
    const dest = graph.nodes[op.inputs.toNodeId];
    if (!from || from.room === graph.roomName || !dest?.link) continue;
    if (dest !== graph.controllerNode && dest !== graph.spawnNode) continue;
    const dir = home.findExitTo(from.room);
    const entry =
      dir === ERR_NO_PATH || dir === ERR_INVALID_ARGS ? null : findClosestExitTile(home, dir, dest.x, dest.y);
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
  }
  return legs;
}

const links: Strategy = ({ graph, placement, ops }) => {
  const ctrl = graph.controllerNode;
  const spawn = graph.spawnNode;
  if (!ctrl || !spawn) return [];
  const free = (s: { x: number; y: number }): boolean => !graph.occupiedPositions.has(tile(s));
  const offers: Offer[] = [];
  const ctrlSpot = placement.controllerLink;
  if (ctrlSpot && !ctrl.link && free(ctrlSpot)) {
    const gainEt = Math.max(
      0.6,
      haulCost(ops, l => l.to === ctrl.id)
    );
    offers.push({ ...ctrlSpot, gainEt, why: "wire to the controller" });
  }
  if (ctrl.link || spawn.link) {
    const relay = computeBestRelaySpot(graph, relayLegs(graph, ops));
    const taken = new Set(placement.extensions.map(tile));
    if (relay && relay.score > 0.25 && !taken.has(tile(relay))) {
      offers.push({ ...relay, gainEt: relay.score, why: "relay shortens remote hauls" });
    }
  }
  for (const src of graph.sourceNodes) {
    const spot = placement.sourceLinks[src.id];
    if (src.room !== graph.roomName || src.link || !spot || !free(spot)) continue;
    const gainEt = Math.max(0.4, haulCost(ops, l => l.from === src.id) - SOURCE_ENERGY_CAPACITY / 300 / 33);
    offers.push({ ...spot, gainEt, why: "no haulers from this source" });
  }
  const hub = placement.spawnLink;
  if (hub && !spawn.link && free(hub)) offers.push({ ...hub, gainEt: 0.3, why: "core end of the wire" });
  return offers;
};

const storage: Strategy = ({ graph, placement }) => {
  const bank = placement.storage;
  if (!bank || graph.hasStorage || storageCap(graph) === 0) return [];
  if (graph.occupiedPositions.has(tile(bank)) && !graph.containerPositions.has(tile(bank))) return [];
  return [{ ...bank, gainEt: 1.5, why: "bank" }];
};

/** A raid comes every INVADERS_ENERGY_GOAL mined and stops the room's work until its creeps die of age. */
const towers: Strategy = ({ graph, placement, ops }) => {
  const { rcl } = graph.rooms[graph.roomName];
  const standing = graph.built.tower ?? 0;
  const growing = (graph.built.extension ?? 0) < (CONTROLLER_STRUCTURES.extension[rcl] ?? 0);
  if (growing && !graph.raids[graph.roomName]) return [];
  const spot = placement.towers.find(s => !graph.occupiedPositions.has(tile(s)));
  if (!spot) return [];
  const income = ops.reduce(
    (sum, op) => (op.kind === "mine" || op.kind === "work" ? sum + rateOf(op.score, "energy") : sum),
    0
  );
  const raided = Math.min(1, (CREEP_LIFE_TIME * income) / INVADERS_ENERGY_GOAL);
  return [{ ...spot, gainEt: (income * raided) / (1 + 4 * standing), why: "raids end sooner" }];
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

/** A road saves about a quarter of the hauler parts over its corridor, swamp far more. */
const roads: Strategy = ({ graph, placement, ops, budget }) => {
  if (budget < 550) return [];
  const terrain = Game.map.getRoomTerrain(graph.roomName);
  const kept = new Set(placement.extensions.map(tile));
  for (const t of [
    placement.storage,
    placement.spawnLink,
    placement.tellerPost,
    placement.terminal,
    ...placement.towers.slice(0, CONTROLLER_STRUCTURES.tower[8])
  ]) {
    if (t) kept.add(tile(t));
  }
  const offers: Offer[] = [];
  for (const op of ops) {
    if (op.kind !== "haul" && op.kind !== "roadHaul") continue;
    const from = graph.nodes[op.inputs.supply.at];
    const to = graph.nodes[op.inputs.toNodeId];
    if (!from || !to || from === to || from.room !== graph.roomName || to.room !== graph.roomName) continue;
    const start = roadGoal(from);
    const goal = roadGoal(to);
    const path = corridorTiles(graph.roomName, start, goal, kept);
    const length = Math.max(path.length, Math.abs(goal.x - start.x), Math.abs(goal.y - start.y));
    const perTile = (0.25 * haulCost(ops, l => l.from === from.id && l.to === to.id)) / Math.max(1, length);
    for (const step of path) {
      const key = step.x * 50 + step.y;
      if (graph.roadPositions.has(key) || graph.occupiedPositions.has(key) || kept.has(key)) continue;
      const t = terrain.get(step.x, step.y);
      if (t === TERRAIN_MASK_WALL) continue;
      const swamp = t === TERRAIN_MASK_SWAMP;
      offers.push({
        structureType: STRUCTURE_ROAD,
        x: step.x,
        y: step.y,
        forNodeId: from.id,
        gainEt: swamp ? perTile * 6 : perTile,
        why: swamp ? "swamp on a haul route" : "haul route",
        cost: swamp ? SWAMP_ROAD_COST : undefined
      });
    }
  }
  return offers;
};

/** Swamp on the way out of a remote room, where its haulers head for the exit home. */
const remoteRoads: Strategy = ({ graph, ops, budget }) => {
  const offers: Offer[] = [];
  if (budget < 550) return offers;
  for (const op of ops) {
    if (op.kind !== "haul") continue;
    const from = graph.nodes[op.inputs.supply.at];
    if (!from || from.room === graph.roomName) continue;
    const remote = Game.rooms[from.room];
    const dir = remote?.findExitTo(graph.roomName);
    if (!remote || dir === undefined || dir === ERR_NO_PATH || dir === ERR_INVALID_ARGS) continue;
    const exit = findClosestExitTile(remote, dir, from.x, from.y);
    if (!exit) continue;
    const length = Math.max(Math.abs(exit.x - from.x), Math.abs(exit.y - from.y));
    const perTile =
      (0.25 * haulCost(ops, l => l.from === from.id && l.to === op.inputs.toNodeId)) / Math.max(1, length);
    const terrain = Game.map.getRoomTerrain(from.room);
    let cx = from.x;
    let cy = from.y;
    for (let step = 1; step < length; step++) {
      cx += Math.sign(exit.x - cx);
      cy += Math.sign(exit.y - cy);
      if (cx <= 0 || cx >= 49 || cy <= 0 || cy >= 49) break;
      if (terrain.get(cx, cy) !== TERRAIN_MASK_SWAMP) continue;
      if (remote.lookForAt(LOOK_STRUCTURES, cx, cy).some(s => s.structureType === STRUCTURE_ROAD)) continue;
      offers.push({
        structureType: STRUCTURE_ROAD,
        x: cx,
        y: cy,
        room: from.room,
        forNodeId: from.id,
        gainEt: perTile * 6,
        why: "swamp on a remote haul route",
        cost: SWAMP_ROAD_COST
      });
    }
  }
  return offers;
};

export const STRATEGIES: Strategy[] = [
  extensions,
  bankContainer,
  sourceContainers,
  controllerContainer,
  links,
  storage,
  towers,
  roads,
  remoteRoads
];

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
  const open = graph.openSites.filter(s => s.room?.name === site.room && s.structureType === site.structureType).length;
  const limit = CONTROLLER_STRUCTURES[site.structureType]?.[graph.rooms[graph.roomName].rcl] ?? 0;
  return (graph.built[site.structureType] ?? 0) + open < limit;
}

/** The shortest payback wins; ties go to the earlier strategy. */
export function bestSite(survey: Survey): Site | null {
  let best: Site | null = null;
  for (const strategy of STRATEGIES) {
    for (const offer of strategy(survey)) {
      const site = propose(survey.graph.roomName, offer);
      if (!levelAllows(survey.graph, site)) continue;
      if (paybackTicks(site) < Infinity && (!best || paybackTicks(site) < paybackTicks(best))) best = site;
    }
  }
  return best;
}

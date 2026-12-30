/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** Rooms that exist only as a graph, for asking the planner questions in milliseconds. */
import { scoreReserve } from "../../src/ops/ops";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
import { usualWorth } from "../../src/ops/worth";
import { KEEPER_SOURCE_RATE } from "../../src/primitives";
const constants = require("@screeps/common/lib/constants");

/** A source in another room. A rich one holds 4,000, has no controller and stands in a keeper or centre room. */
export interface Far {
  room: string;
  walk: number;
  rich?: boolean;
}

export interface Imagined {
  rcl: number;
  /** Walk to each source at home, then to each elsewhere: a bare number is one in an unowned room next door. */
  sources?: number[];
  remotes?: (number | Far)[];
  /** Walk to the home controller, and to the controller of each other room by name. */
  upgrade?: number;
  reserves?: Record<string, number>;
  /** Keeper rooms: walk to the nearest source, and the round past them all. */
  dens?: Record<string, { walk: number; lap: number }>;
  /** The home mineral and how much of it grows back. */
  mineral?: { type: string; amount: number; walk: number };
  bank?: number;
  /** A neighbour's storage this room can haul to. */
  neighbour?: { walk: number; rcl: number; bank?: number };
}

/** Names no test world uses: the planner remembers a layout by room name. */
const HOME = "W91N91";
const NEXT_DOOR = "W92N91";
const at = (x: number, y: number, roomName = HOME) => ({ x, y, roomName });

const creep = (job: string): any => ({
  name: job,
  memory: { job },
  spawning: false,
  ticksToLive: 1400,
  room: { name: HOME },
  pos: at(25, 25),
  body: [],
  store: { energy: 0, getCapacity: () => 100, getFreeCapacity: () => 100, getUsedCapacity: () => 0 },
  getActiveBodyparts: () => 5
});

const storage = (energy: number, roomName = HOME): any => ({
  structureType: constants.STRUCTURE_STORAGE,
  pos: at(25, 23, roomName),
  store: { energy, getFreeCapacity: () => 1000000 - energy, getUsedCapacity: () => energy }
});

export function imagine(room: Imagined): NodeGraph {
  Object.assign(global, constants);
  (global as any).Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    creeps: {},
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (x % 49 === 0 || y % 49 === 0 ? 1 : 0) }) }
  };
  const { rcl, sources = [10, 20], bank = 0, neighbour, upgrade = 12, reserves = {}, dens = {}, mineral } = room;
  const remotes = (room.remotes ?? []).map((r): Far => (typeof r === "number" ? { room: NEXT_DOOR, walk: r } : r));
  const count = (type: string): number => (constants.CONTROLLER_STRUCTURES[type] ?? {})[rcl] ?? 0;
  const capacity = count("spawn") * 300 + count("extension") * (constants.EXTENSION_ENERGY_CAPACITY[rcl] ?? 50);
  const node = (id: string, kind: WorldNode["kind"], roomName: string, extra: Partial<WorldNode>): WorldNode =>
    ({ id, kind, room: roomName, x: 25, y: 25, spots: 5, edges: {}, bufferedEnergy: 0, live: true, ...extra } as any);
  const join = (a: WorldNode, b: WorldNode, dist: number): void => {
    a.edges[b.id] = { to: b.id, dist, steps: dist };
    b.edges[a.id] = { to: a.id, dist, steps: dist };
  };

  const spawns = Array.from({ length: Math.max(1, count("spawn")) }, (_, i) => ({ name: `S${i}`, pos: at(25, 25) }));
  const spawnNode = node(`spawn:${HOME}`, "spawn", HOME, {
    spawns: spawns as any,
    stores: rcl >= 4 ? [storage(bank)] : [],
    bufferedEnergy: bank,
    refills: [],
    filler: true
  });
  const controller = (id: string, roomName: string, level: number, owned: boolean): WorldNode =>
    node(id, "controller", roomName, {
      owned,
      controller: { id, level, my: owned, ticksToDowngrade: 20000, pos: at(25, 10, roomName) } as any
    });
  const ctrlNode = controller("ctrl:home", HOME, rcl, true);
  join(spawnNode, ctrlNode, upgrade);
  const controllerNodes = [ctrlNode];
  for (const name of new Set(remotes.filter(r => !r.rich).map(r => r.room))) {
    const theirs = controller(`ctrl:${name}`, name, 0, false);
    if (reserves[name] !== undefined) join(spawnNode, theirs, reserves[name]);
    controllerNodes.push(theirs);
  }
  const home = sources.map((walk): Far => ({ room: HOME, walk }));
  const sourceNodes = [...home, ...remotes].map(({ room: name, walk, rich }, i) => {
    const away = name !== HOME;
    const src = node(`src:${i}`, "source", name, {
      ...(rich ? {} : { controllerNodeId: away ? `ctrl:${name}` : ctrlNode.id }),
      sourceCapEt: rich ? KEEPER_SOURCE_RATE : away ? 5 : 10
    });
    join(spawnNode, src, walk);
    return src;
  });
  const banks: WorldNode[] = [];
  if (neighbour) {
    const theirs = node("bank:W0N1", "bank", "W0N1", { stores: [storage(neighbour.bank ?? 0, "W0N1")] });
    theirs.bufferedEnergy = neighbour.bank ?? 0;
    join(spawnNode, theirs, neighbour.walk);
    banks.push(theirs);
    controllerNodes.push(controller("ctrl:them", "W0N1", neighbour.rcl, true));
  }
  const desk = { structureType: constants.STRUCTURE_TERMINAL, pos: at(25, 22), store: { energy: 0, getFreeCapacity: () => 300000 } };
  const terminalNode = mineral ? node("terminal:home", "terminal", HOME, { terminal: desk as any }) : null;
  const mineralNode = mineral
    ? node("mineral:home", "mineral", HOME, {
        mineral: { mineralType: mineral.type, mineralAmount: mineral.amount, pos: at(25, 25) } as any,
        extractor: { structureType: constants.STRUCTURE_EXTRACTOR } as any
      })
    : null;
  if (terminalNode && mineralNode) {
    join(spawnNode, terminalNode, 1);
    join(spawnNode, mineralNode, mineral!.walk);
    join(terminalNode, mineralNode, mineral!.walk);
  }
  const minerals = [terminalNode, mineralNode].filter((n): n is WorldNode => n !== null);
  spawnNode.walks = {};
  for (const s of spawns) {
    spawnNode.walks[s.name] = Object.fromEntries(Object.values(spawnNode.edges).map(e => [e.to, e.dist]));
  }
  const nodes: Record<string, WorldNode> = {};
  for (const n of [spawnNode, ...controllerNodes, ...sourceNodes, ...banks, ...minerals]) nodes[n.id] = n;
  const built: any = {};
  for (const type of Object.keys(constants.CONTROLLER_STRUCTURES)) built[type] = count(type);
  return {
    tick: 1000,
    roomName: HOME,
    miningRoomOf: Object.fromEntries(sourceNodes.map(s => [s.id, HOME])),
    raids: {},
    hostiles: {},
    dens: Object.fromEntries(
      Object.entries(dens).map(([name, den]) => [
        name,
        { ...den, hops: [], lairs: [], keepers: [], sources: remotes.filter(r => r.room === name).length }
      ])
    ),
    towers: [],
    unseen: [],
    rooms: {
      [HOME]: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: constants.CONTROLLER_LEVELS[rcl] ?? 0,
        energyAvailable: capacity,
        energyCapacityAvailable: capacity,
        creeps: [creep("mine:src:0"), creep(`fill:${HOME}`), creep(`haul:src:0->spawn:${HOME}`)]
      }
    },
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes,
    sourceNodes,
    relayNodes: [],
    mineralNode,
    terminalNode,
    labNode: null,
    banks,
    openSites: [],
    sitesById: {},
    built,
    hasStorage: rcl >= 4,
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
}

/** What the digger brings in per tick after its bodies, over the ticks it digs and those the mineral takes to grow back. */
function oreNet(settled: OpPlan, mineral: Imagined["mineral"]): number {
  const dig = settled.ops.find(o => o.kind === "dig");
  const hire = settled.ops.find(o => o.id.startsWith("spawn:dig:"));
  const rate = dig?.score.gives[0]?.rate ?? 0;
  if (!mineral || !hire || rate <= 0) return 0;
  const digs = mineral.amount / rate;
  const share = digs / (digs + constants.MINERAL_REGEN_TIME);
  return share * (rate * usualWorth(mineral.type) - hire.score.energyEt);
}

/** The plan the room settles on, with what it has left per tick after paying for every body but the upgraders'. */
export function plan(room: Imagined): OpPlan & { net: number; sent: number; ore: number } {
  const before = (global as any).Game;
  const first = planRoom(imagine(room));
  const settled = planRoom(imagine(room), first);
  (global as any).Game = before;
  const bodies = settled.ops.reduce(
    (n, o) => (o.kind === "spawn" && !/upgrade|:reserve:|:dig:/.test(o.id) ? n + o.score.energyEt : n),
    0
  );
  // A reserver of many CLAIM banks ticks, and the next is hired only when they run low.
  const reservers = settled.ops.reduce(
    (n, o) =>
      o.kind === "reserve"
        ? n + scoreReserve(o.inputs.crew.body, o.inputs.crew.walk, o.inputs.sources).consumes.energyEt
        : n,
    0
  );
  const ore = oreNet(settled, room.mineral);
  const sent = settled.ops.reduce((n, o) => (o.kind === "haul" && o.inputs.toNodeId.startsWith("bank:") ? n + o.inputs.supply.rate : n), 0);
  return { ...settled, net: settled.expectedMinedEt - bodies - reservers + ore, sent, ore };
}

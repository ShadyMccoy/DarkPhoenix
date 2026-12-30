import type { Op } from "./contract";
import { NodeGraph, OpPlan, WorldNode } from "./types";
import { KEEPER_SOURCE_RATE } from "../primitives";
import { targetKindOf, typeOf } from "./kinds";
import { planRoom } from "./planner";
import { scoreReserve } from "./ops";
import { usualWorth } from "./worth";

export interface Far {
  room: string;
  walk: number;
  rich?: boolean;
}

export interface Imagined {
  rcl: number;
  sources?: number[];
  remotes?: (number | Far)[];
  upgrade?: number;
  reserves?: Record<string, number>;
  dens?: Record<string, { walk: number; lap: number }>;
  mineral?: { type: string; amount: number; walk: number };
  bank?: number;
  neighbour?: { walk: number; rcl: number; bank?: number };
}

const HOME = "W91N91";
const NEXT_DOOR = "W92N91";
const at = (x: number, y: number, roomName = HOME) => ({ x, y, roomName });

const gameHost = global as unknown as { Game?: unknown };

const fakeCreep = (job: string): Creep =>
  ({
    name: job,
    memory: { job },
    spawning: false,
    ticksToLive: 1400,
    room: { name: HOME },
    pos: at(25, 25),
    body: [],
    store: { energy: 0, getCapacity: () => 100, getFreeCapacity: () => 100, getUsedCapacity: () => 0 },
    getActiveBodyparts: () => 5
  } as unknown as Creep);

const fakeStorage = (energy: number, roomName = HOME): StructureStorage =>
  ({
    structureType: STRUCTURE_STORAGE,
    pos: at(25, 23, roomName),
    store: { energy, getFreeCapacity: () => 1000000 - energy, getUsedCapacity: () => energy }
  } as unknown as StructureStorage);

export function imagine(room: Imagined): NodeGraph {
  const { rcl, sources = [10, 20], bank = 0, neighbour, upgrade = 12, reserves = {}, dens = {}, mineral } = room;
  const remotes = (room.remotes ?? []).map((r): Far => (typeof r === "number" ? { room: NEXT_DOOR, walk: r } : r));
  const count = (type: string): number =>
    (CONTROLLER_STRUCTURES as Record<string, Record<number, number>>)[type]?.[rcl] ?? 0;
  const capacity = count("spawn") * 300 + count("extension") * (EXTENSION_ENERGY_CAPACITY[rcl] ?? 50);
  const node = (id: string, kind: WorldNode["kind"], roomName: string, extra: Partial<WorldNode>): WorldNode => ({
    id,
    kind,
    room: roomName,
    x: 25,
    y: 25,
    spots: 5,
    edges: {},
    bufferedEnergy: 0,
    live: true,
    ...extra
  });
  const join = (a: WorldNode, b: WorldNode, dist: number): void => {
    a.edges[b.id] = { to: b.id, dist, steps: dist };
    b.edges[a.id] = { to: a.id, dist, steps: dist };
  };

  const spawns = Array.from({ length: Math.max(1, count("spawn")) }, (_, i) => ({ name: `S${i}`, pos: at(25, 25) }));
  const spawnNode = node(`spawn:${HOME}`, "spawn", HOME, {
    spawns: spawns as unknown as StructureSpawn[],
    stores: rcl >= 4 ? [fakeStorage(bank)] : [],
    bufferedEnergy: bank,
    refills: [],
    filler: true
  });
  const controller = (id: string, roomName: string, level: number, owned: boolean): WorldNode =>
    node(id, "controller", roomName, {
      owned,
      controller: {
        id,
        level,
        my: owned,
        ticksToDowngrade: 20000,
        pos: at(25, 10, roomName)
      } as unknown as StructureController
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
    const theirs = node("bank:W0N1", "bank", "W0N1", { stores: [fakeStorage(neighbour.bank ?? 0, "W0N1")] });
    theirs.bufferedEnergy = neighbour.bank ?? 0;
    join(spawnNode, theirs, neighbour.walk);
    banks.push(theirs);
    controllerNodes.push(controller("ctrl:them", "W0N1", neighbour.rcl, true));
  }
  const desk = {
    structureType: STRUCTURE_TERMINAL,
    pos: at(25, 22),
    store: { energy: 0, getFreeCapacity: () => 300000 }
  };
  const terminalNode = mineral
    ? node("terminal:home", "terminal", HOME, { terminal: desk as unknown as StructureTerminal })
    : null;
  const mineralNode = mineral
    ? node("mineral:home", "mineral", HOME, {
        mineral: {
          mineralType: mineral.type,
          mineralAmount: mineral.amount,
          pos: at(25, 25)
        } as unknown as Mineral,
        extractor: { structureType: STRUCTURE_EXTRACTOR } as unknown as StructureExtractor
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
    const walks: Record<string, number> = {};
    for (const e of Object.values(spawnNode.edges)) walks[e.to] = e.dist;
    spawnNode.walks[s.name] = walks;
  }
  const nodes: Record<string, WorldNode> = {};
  for (const n of [spawnNode, ...controllerNodes, ...sourceNodes, ...banks, ...minerals]) nodes[n.id] = n;
  const built: Partial<Record<StructureConstant, number>> = {};
  for (const type of Object.keys(CONTROLLER_STRUCTURES) as StructureConstant[]) built[type] = count(type);
  const miningRoomOf: Record<string, string> = {};
  for (const s of sourceNodes) miningRoomOf[s.id] = HOME;
  const graphDens: NonNullable<NodeGraph["dens"]> = {};
  for (const [name, den] of Object.entries(dens)) {
    graphDens[name] = {
      ...den,
      hops: [],
      lairs: [],
      keepers: [],
      sources: remotes.filter(r => r.room === name).length
    };
  }
  return {
    tick: 1000,
    roomName: HOME,
    miningRoomOf,
    raids: {},
    hostiles: {},
    dens: graphDens,
    towers: [],
    unseen: [],
    rooms: {
      [HOME]: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: CONTROLLER_LEVELS[rcl] ?? 0,
        energyAvailable: capacity,
        energyCapacityAvailable: capacity,
        creeps: [fakeCreep("mine:src:0"), fakeCreep(`fill:${HOME}`), fakeCreep(`haul:src:0->spawn:${HOME}`)]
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

function mineralHire(op: Op): boolean {
  const target = targetKindOf(op);
  return target !== undefined && typeOf(target).traits.domain === "mineral";
}

function oreNet(settled: OpPlan, mineral: Imagined["mineral"]): number {
  const mine = settled.ops.find(o => o.kind === "mineMineral");
  const rate = mine?.kind === "mineMineral" ? mine.score.gives[0]?.rate ?? 0 : 0;
  const crewEt = settled.ops.reduce((n, o) => (mineralHire(o) ? n + o.score.energyEt : n), 0);
  if (!mineral || rate <= 0) return 0;
  const digs = mineral.amount / rate;
  const share = digs / (digs + MINERAL_REGEN_TIME);
  return share * (rate * usualWorth(mineral.type) - crewEt);
}

export function plan(room: Imagined): OpPlan & { net: number; sent: number; ore: number } {
  const before = gameHost.Game;
  gameHost.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    creeps: {},
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (x % 49 === 0 || y % 49 === 0 ? 1 : 0) }) }
  };
  let settled: OpPlan;
  try {
    const first = planRoom(imagine(room));
    settled = planRoom(imagine(room), first);
  } finally {
    gameHost.Game = before;
  }
  const bodies = settled.ops.reduce((n, o) => {
    const target = targetKindOf(o);
    if (!target) return n;
    const { domain, dutyCycle } = typeOf(target).traits;
    return domain !== "upgrade" && domain !== "mineral" && !dutyCycle ? n + o.score.energyEt : n;
  }, 0);
  const reservers = settled.ops.reduce(
    (n, o) =>
      o.kind === "reserve"
        ? n + scoreReserve(o.inputs.crew.body, o.inputs.crew.walk, o.inputs.sources).consumes.energyEt
        : n,
    0
  );
  const ore = oreNet(settled, room.mineral);
  const sent = settled.ops.reduce(
    (n, o) => (o.kind === "haul" && o.inputs.toNodeId.startsWith("bank:") ? n + o.inputs.supply.rate : n),
    0
  );
  return { ...settled, net: settled.expectedMinedEt - bodies - reservers + ore, sent, ore };
}

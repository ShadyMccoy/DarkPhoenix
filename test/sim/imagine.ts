/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** Rooms that exist only as a graph, for asking the planner questions in milliseconds. */
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
const constants = require("@screeps/common/lib/constants");

export interface Imagined {
  rcl: number;
  /** Walk to each source at home, then to each in an unowned room next door. */
  sources?: number[];
  remotes?: number[];
  bank?: number;
  /** A neighbour's storage this room can haul to. */
  neighbour?: { walk: number; rcl: number; bank?: number; idleEt?: number };
}

const HOME = "W1N1";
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
  const { rcl, sources = [10, 20], remotes = [], bank = 0, neighbour } = room;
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
  join(spawnNode, ctrlNode, 12);
  const controllerNodes = [ctrlNode];
  if (remotes.length > 0) controllerNodes.push(controller("ctrl:remote", "W2N1", 0, false));
  const sourceNodes = sources.concat(remotes).map((walk, i) => {
    const away = i >= sources.length;
    const src = node(`src:${i}`, "source", away ? "W2N1" : HOME, {
      controllerNodeId: away ? "ctrl:remote" : ctrlNode.id,
      sourceCapEt: away ? 5 : 10
    });
    join(spawnNode, src, walk);
    return src;
  });
  const banks: WorldNode[] = [];
  if (neighbour) {
    const theirs = node("bank:W0N1", "bank", "W0N1", { stores: [storage(neighbour.bank ?? 0, "W0N1")] });
    theirs.bufferedEnergy = neighbour.bank ?? 0;
    theirs.idleEt = neighbour.idleEt;
    join(spawnNode, theirs, neighbour.walk);
    banks.push(theirs);
    controllerNodes.push(controller("ctrl:them", "W0N1", neighbour.rcl, true));
  }
  spawnNode.walks = {};
  for (const s of spawns) {
    spawnNode.walks[s.name] = Object.fromEntries(Object.values(spawnNode.edges).map(e => [e.to, e.dist]));
  }
  const nodes: Record<string, WorldNode> = {};
  for (const n of [spawnNode, ...controllerNodes, ...sourceNodes, ...banks]) nodes[n.id] = n;
  const built: any = {};
  for (const type of Object.keys(constants.CONTROLLER_STRUCTURES)) built[type] = count(type);
  return {
    tick: 1000,
    roomName: HOME,
    miningRoomOf: Object.fromEntries(sourceNodes.map(s => [s.id, HOME])),
    raids: {},
    hostiles: {},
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
    mineralNode: null,
    terminalNode: null,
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

/** The plan the room settles on, with what it has left per tick after paying for every body but the upgraders'. */
export function plan(room: Imagined): OpPlan & { net: number; sent: number } {
  const { neighbour } = room;
  if (neighbour && neighbour.idleEt === undefined) {
    const theirs = plan({ rcl: neighbour.rcl, bank: neighbour.bank });
    return plan({ ...room, neighbour: { ...neighbour, idleEt: theirs.idleEt ?? 0 } });
  }
  const before = (global as any).Game;
  const first = planRoom(imagine(room));
  const settled = planRoom(imagine(room), first);
  (global as any).Game = before;
  const bodies = settled.ops.reduce(
    (n, o) => (o.kind === "spawn" && !o.id.includes("upgrade") ? n + o.score.energyEt : n),
    0
  );
  const sent = settled.ops.reduce((n, o) => (o.kind === "haul" && o.inputs.toNodeId.startsWith("bank:") ? n + o.inputs.supply.rate : n), 0);
  return { ...settled, net: settled.expectedMinedEt - bodies, sent };
}

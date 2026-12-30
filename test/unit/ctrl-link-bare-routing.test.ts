/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, ERR_NO_PATH, MOVE, RESOURCE_ENERGY, STRUCTURE_CONTAINER, STRUCTURE_STORAGE, WORK } = constants;

function setupGlobals(): { prevGame: any } {
  const g = global as any;
  Object.assign(g, constants);
  return { prevGame: g.Game };
}

function mockGame(time = 1000): void {
  (global as any).Game = {
    time,
    cpu: { getUsed: () => 0 },
    rooms: {
      W7S25: { name: "W7S25", findExitTo: () => ERR_NO_PATH, find: () => [] }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
}

function makeCreep(job: string, body: { work?: number; carry?: number; move?: number }): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job, arrived: true },
    spawning: false,
    ticksToLive: 1400,
    room: { name: "W7S25" },
    body: parts,
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function join(a: WorldNode, b: WorldNode, dist: number, roaded = false): void {
  a.edges[b.id] = { to: b.id, dist, steps: dist, roaded, swampTiles: 0 };
  b.edges[a.id] = { to: a.id, dist, steps: dist, roaded, swampTiles: 0 };
}

function makeNode(
  id: string,
  kind: WorldNode["kind"],
  room: string,
  x: number,
  y: number,
  extra: Partial<WorldNode> = {}
): WorldNode {
  return { id, kind, room, x, y, spots: 3, edges: {}, bufferedEnergy: 0, ...extra };
}

function buildGraph(opts: { ctrlContainer: boolean }): NodeGraph {
  const spawn = makeNode("spawn:W7S25", "spawn", "W7S25", 25, 25, {
    link: { pos: { x: 27, y: 25, roomName: "W7S25" } } as any,
    post: { x: 26, y: 24 },
    spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 22, y: 22 } } as any],
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 23 },
        store: { [RESOURCE_ENERGY]: 20000, getFreeCapacity: () => 980000 }
      } as any
    ],
    bufferedEnergy: 20000
  });
  const ctrl = makeNode("ctrl:c0", "controller", "W7S25", 25, 10, {
    owned: true,
    link: { pos: { x: 25, y: 12, roomName: "W7S25" } } as any,
    ...(opts.ctrlContainer
      ? {
          stores: [
            {
              structureType: STRUCTURE_CONTAINER,
              pos: { x: 25, y: 11 },
              store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 2000 }
            } as any
          ]
        }
      : {}),
    controller: { level: 7, ticksToDowngrade: 50000 } as any
  });
  const s0 = makeNode("src:s0", "source", "W7S25", 25, 41, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    link: { pos: { x: 23, y: 39, roomName: "W7S25" } } as any
  });
  const s1 = makeNode("src:s1", "source", "W7S25", 6, 20, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    link: { pos: { x: 8, y: 18, roomName: "W7S25" } } as any
  });
  const remoteCloseToCtrl = makeNode("src:r0", "source", "W6S25", 10, 10, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10
  });
  const sources = [s0, s1, remoteCloseToCtrl];

  join(spawn, ctrl, 15, true);
  join(s0, spawn, 16, true);
  join(s0, ctrl, 30, false);
  join(s1, spawn, 19, true);
  join(s1, ctrl, 22, false);
  join(remoteCloseToCtrl, ctrl, 20, false);
  join(remoteCloseToCtrl, spawn, 45, false);

  const creeps: any[] = [
    makeCreep("fill:spawn:W7S25", { carry: 8, move: 8 }),
    makeCreep(`mine:${s0.id}`, { work: 5, carry: 1, move: 1 }),
    makeCreep(`mine:${s1.id}`, { work: 5, carry: 1, move: 1 })
  ];

  return {
    tick: 1000,
    roomName: "W7S25",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [s0.id]: "W7S25", [s1.id]: "W7S25", [remoteCloseToCtrl.id]: "W7S25" },
    rooms: {
      W7S25: {
        rcl: 7,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: 5600,
        energyCapacityAvailable: 5600,
        creeps
      }
    },
    nodes: { [spawn.id]: spawn, [ctrl.id]: ctrl, [s0.id]: s0, [s1.id]: s1, [remoteCloseToCtrl.id]: remoteCloseToCtrl },
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl],
    sourceNodes: sources,
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: { spawn: 2, extension: 50, storage: 1, link: 4 },
    hasStorage: true,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  } as unknown as NodeGraph;
}

describe("bare containerless link-fed controller haul routing", () => {
  let saved: { prevGame: any };

  beforeEach(() => {
    saved = setupGlobals();
    mockGame();
  });

  afterEach(() => {
    (global as any).Game = saved.prevGame;
  });

  it("routes non-relay haul legs via spawnNode when controller is link-fed with no container", () => {
    const plan = planRoom(buildGraph({ ctrlContainer: false }));
    const remoteHaul = plan.ops.find(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src:r0"
    );
    assert.isDefined(remoteHaul, "expected haul op for src:r0");
    assert.equal(remoteHaul!.inputs.toNodeId, "spawn:W7S25");
  });

  it("still allows direct non-relay haul to controller when controller has a container", () => {
    const plan = planRoom(buildGraph({ ctrlContainer: true }));
    const remoteHaul = plan.ops.find(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src:r0"
    );
    assert.isDefined(remoteHaul, "expected haul op for src:r0");
    assert.equal(remoteHaul!.inputs.toNodeId, "ctrl:c0");
  });
});

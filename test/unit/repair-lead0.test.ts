/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { scoreSpawn } from "../../src/ops/ops";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, MOVE, RESOURCE_ENERGY, STRUCTURE_ROAD, STRUCTURE_STORAGE, WORK } = constants;

function makeCreep(job: string, body: { work?: number; carry?: number; move?: number }, room = "W1N1"): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: 1400,
    room: { name: room },
    body: parts,
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function join(a: WorldNode, b: WorldNode, dist: number, roaded = true): void {
  const walkTiles: { roomName: string; x: number; y: number }[] = [];
  if (a.room === b.room) {
    let x = a.x;
    let y = a.y;
    while (x !== b.x || y !== b.y) {
      if (x < b.x) x++;
      else if (x > b.x) x--;
      if (y < b.y) y++;
      else if (y > b.y) y--;
      walkTiles.push({ roomName: a.room, x, y });
    }
  }
  a.edges[b.id] = { to: b.id, dist, steps: dist, roaded, swampTiles: 0, walkTiles };
  b.edges[a.id] = { to: a.id, dist, steps: dist, roaded, swampTiles: 0, walkTiles: [...walkTiles].reverse() };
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

function buildGraph(roadHitsRatio: number): NodeGraph {
  const budget = 1800;
  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
    spawns: [{ pos: { x: 25, y: 25 } } as any],
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 26 },
        store: { [RESOURCE_ENERGY]: 20000, getFreeCapacity: () => 980000 }
      } as any
    ],
    bufferedEnergy: 20000
  });
  const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 25, 12, {
    owned: true,
    stores: [
      {
        structureType: constants.STRUCTURE_CONTAINER,
        pos: { x: 25, y: 13 },
        store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 2000 }
      } as any
    ],
    controller: { ticksToDowngrade: 50000 } as any
  });
  const src = makeNode("src:h0", "source", "W1N1", 15, 25, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    stores: [
      {
        structureType: constants.STRUCTURE_CONTAINER,
        pos: { x: 16, y: 24 },
        store: { [RESOURCE_ENERGY]: 500, getFreeCapacity: () => 1500 }
      } as any
    ]
  });
  join(spawn, ctrl, 13, true);
  join(spawn, src, 10, true);
  join(src, ctrl, 16, true);

  const damagedRoad = {
    structureType: STRUCTURE_ROAD,
    hits: Math.round(5000 * roadHitsRatio),
    hitsMax: 5000,
    pos: { x: 35, y: 25, roomName: "W1N1" }
  } as any;

  return {
    tick: 1000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { "src:h0": "W1N1" },
    rooms: {
      W1N1: {
        rcl: 5,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps: [
          makeCreep("fill:spawn:W1N1", { carry: 6, move: 6 }),
          makeCreep("mine:src:h0", { work: 5, move: 1 }),
          makeCreep("haul:src:h0->spawn:W1N1", { carry: 5, move: 5 })
        ]
      }
    },
    nodes: { [spawn.id]: spawn, [ctrl.id]: ctrl, [src.id]: src },
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl],
    sourceNodes: [src],
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: { spawn: 1, extension: 30, storage: 1, tower: 2, link: 2 },
    hasStorage: true,
    containerPositions: new Set([16 * 50 + 24, 25 * 50 + 13]),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(Array.from({ length: 2500 }, (_, i) => i)),
    damagedRoads: [damagedRoad]
  };
}

describe("REPAIR-LEAD0: planRepair replaceLead", () => {
  let prevGame: any;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      rooms: { W1N1: { name: "W1N1" } },
      map: {
        getRoomTerrain: () => ({
          get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
        })
      }
    };
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  it("sets replaceLead to 0 for non-urgent repair ops", () => {
    const plan = planRoom(buildGraph(0.6));
    const repair = plan.ops.find((o): o is OpOf<"repair"> => o.kind === "repair");
    assert.isDefined(repair, "expected a non-urgent repair op");
    assert.equal(repair!.priority, 120);
    assert.equal(repair!.replaceLead, 0);
  });

  it("keeps replaceLead as (deliveryTicks ?? 0) + 10 for urgent repair ops", () => {
    const plan = planRoom(buildGraph(0.2));
    const repair = plan.ops.find((o): o is OpOf<"repair"> => o.kind === "repair");
    assert.isDefined(repair, "expected an urgent repair op");
    assert.equal(repair!.priority, 230);
    const expected = (scoreSpawn(repair!.body, repair!.inputs.dist).deliveryTicks ?? 0) + 10;
    assert.isAbove(expected, 0);
    assert.equal(repair!.replaceLead, expected);
  });
});

import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { OP_TYPES } from "../../src/ops/kinds";
import { carryingMinerBody, minerBody } from "../../src/sizing";
import { NodeEdge, NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { RESOURCE_ENERGY, STRUCTURE_CONTAINER, STRUCTURE_STORAGE } = constants;

before(() => {
  Object.assign(global, constants);
});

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

function buildGraph(opts: {
  budget: number;
  srcRoom?: string;
  bareWalk: number;
  edge: Omit<NodeEdge, "to">;
}): NodeGraph {
  const home = "W4S27";
  const srcRoom = opts.srcRoom ?? home;
  const spawn = makeNode(`spawn:${home}`, "spawn", home, 25, 25, {
    spawns: [{ pos: { x: 25, y: 25 } } as Spawn],
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 26 },
        store: { [RESOURCE_ENERGY]: 20000, getFreeCapacity: () => 980000 }
      } as unknown as StructureStorage
    ],
    bufferedEnergy: 20000,
    walks: { Spawn1: {} }
  });
  const ctrl = makeNode(`ctrl:${home}`, "controller", home, 25, 12, {
    owned: true,
    controller: { ticksToDowngrade: 50000 } as StructureController
  });
  const src = makeNode("src:s0", "source", srcRoom, 44, 25, {
    controllerNodeId: srcRoom === home ? ctrl.id : "ctrl:remote",
    sourceCapEt: 10,
    stores: [
      {
        structureType: STRUCTURE_CONTAINER,
        pos: { x: 43, y: 25 },
        store: { [RESOURCE_ENERGY]: 500, getFreeCapacity: () => 1500 }
      } as unknown as StructureContainer
    ]
  });
  const remoteCtrl =
    srcRoom === home
      ? undefined
      : makeNode("ctrl:remote", "controller", srcRoom, 40, 10, {
          owned: false,
          reservedUntil: 4000
        });

  spawn.edges[ctrl.id] = { to: ctrl.id, dist: 13, steps: 13, roaded: true, roadCoverage: 1, swampTiles: 0 };
  ctrl.edges[spawn.id] = { to: spawn.id, dist: 13, steps: 13, roaded: true, roadCoverage: 1, swampTiles: 0 };
  spawn.edges[src.id] = { to: src.id, ...opts.edge };
  src.edges[spawn.id] = { to: spawn.id, ...opts.edge };
  src.edges[ctrl.id] = {
    to: ctrl.id,
    dist: opts.edge.dist + 13,
    steps: opts.edge.steps + 13,
    roaded: opts.edge.roaded,
    roadCoverage: opts.edge.roadCoverage,
    swampTiles: opts.edge.swampTiles
  };
  spawn.walks!.Spawn1[ctrl.id] = 13;
  spawn.walks!.Spawn1[src.id] = opts.bareWalk;

  const nodes: Record<string, WorldNode> = {
    [spawn.id]: spawn,
    [ctrl.id]: ctrl,
    [src.id]: src
  };
  const controllerNodes = [ctrl];
  const rooms: NodeGraph["rooms"] = {
    [home]: {
      name: home,
      rcl: 5,
      energyAvailable: opts.budget,
      energyCapacityAvailable: opts.budget,
      creeps: []
    }
  };
  if (remoteCtrl) {
    nodes[remoteCtrl.id] = remoteCtrl;
    controllerNodes.push(remoteCtrl);
    remoteCtrl.edges[spawn.id] = { to: spawn.id, dist: opts.edge.dist, steps: opts.edge.steps };
    spawn.edges[remoteCtrl.id] = { to: remoteCtrl.id, dist: opts.edge.dist, steps: opts.edge.steps };
    spawn.walks!.Spawn1[remoteCtrl.id] = opts.bareWalk;
  }

  return {
    tick: 1000,
    roomName: home,
    nodes,
    spawnNode: spawn,
    controllerNode: ctrl,
    sourceNodes: [src],
    controllerNodes,
    mineralNode: null,
    relayNodes: [],
    terminalNode: null,
    labNode: null,
    banks: [],
    terminalTargets: [],
    openSites: [],
    sitesById: {},
    built: { extension: 30, storage: 1 },
    hasStorage: true,
    containerPositions: new Set<number>(),
    occupiedPositions: new Set<number>(),
    obstaclePositions: new Set<number>(),
    roadPositions: new Set<number>(),
    damagedRoads: [],
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [src.id]: home },
    rooms
  };
}

describe("MINER-REPLACE-LEAD: roaded delivery speed and long-walk miner sizing", () => {
  it("prices a 100% roaded local swamp source at roaded speed instead of off-road swamp fatigue", () => {
    const graph = buildGraph({
      budget: 800,
      bareWalk: 79,
      edge: { dist: 19, steps: 19, roaded: true, roadCoverage: 1, swampTiles: 15 }
    });
    const plan = planRoom(graph);
    const mine = plan.ops.find((o): o is OpOf<"mine"> => o.kind === "mine");
    const spawnMine = plan.ops.find((o): o is OpOf<"spawn"> => o.id === "spawn:mine:src:s0");
    assert.isOk(mine);
    assert.isOk(spawnMine);
    assert.deepEqual(mine!.body, { work: 5, carry: 0, move: 1 });
    assert.equal(mine!.replaceLead, 18 + 19 * 3 + 35);
    assert.deepEqual(spawnMine!.score, JSON.parse(JSON.stringify(OP_TYPES.spawn.score(spawnMine!.inputs))));
    assert.deepEqual(mine!.score, JSON.parse(JSON.stringify(OP_TYPES.mine.score(mine!.inputs))));
  });

  it("prices a 100% roaded plain source (W4S27 49t) at roaded speed", () => {
    const graph = buildGraph({
      budget: 800,
      bareWalk: 49,
      edge: { dist: 49, steps: 49, roaded: true, roadCoverage: 1, swampTiles: 0 }
    });
    const plan = planRoom(graph);
    const mine = plan.ops.find((o): o is OpOf<"mine"> => o.kind === "mine");
    assert.isOk(mine);
    assert.deepEqual(mine!.body, { work: 5, carry: 0, move: 1 });
    assert.equal(mine!.replaceLead, 18 + 49 * 3 + 35);
  });

  it("prices roaded source plain gaps at plain pace", () => {
    const graph = buildGraph({
      budget: 800,
      bareWalk: 14,
      edge: { dist: 15, steps: 14, roaded: true, roadCoverage: 11 / 13, swampTiles: 0 }
    });
    const plan = planRoom(graph);
    const mine = plan.ops.find((o): o is OpOf<"mine"> => o.kind === "mine");
    assert.isOk(mine);
    assert.deepEqual(mine!.body, { work: 5, carry: 0, move: 1 });
    assert.equal(mine!.replaceLead, 18 + 11 * 3 + 3 * 5 + 35);
  });

  it("prices roaded source swamp gaps conservatively at swamp pace", () => {
    const graph = buildGraph({
      budget: 800,
      bareWalk: 40,
      edge: { dist: 25, steps: 20, roaded: true, roadCoverage: 19 / 20, swampTiles: 5 }
    });
    const plan = planRoom(graph);
    const mine = plan.ops.find((o): o is OpOf<"mine"> => o.kind === "mine");
    assert.isOk(mine);
    assert.deepEqual(mine!.body, { work: 5, carry: 0, move: 1 });
    assert.equal(mine!.replaceLead, 18 + 19 * 3 + 1 * 25 + 35);
  });

  it("sizes a 100% roaded long remote source (d=169) at roaded speed", () => {
    const graph = buildGraph({
      budget: 800,
      srcRoom: "W5S27",
      bareWalk: 169,
      edge: { dist: 169, steps: 169, roaded: true, roadCoverage: 1, swampTiles: 0 }
    });
    const plan = planRoom(graph);
    const mine = plan.ops.find((o): o is OpOf<"mine"> => o.kind === "mine");
    assert.isOk(mine);
    assert.deepEqual(mine!.body, { work: 5, carry: 0, move: 3 });
    assert.equal(mine!.replaceLead, 24 + 169 * 1 + 35);
  });

  it("keeps unroaded swamp source replaceLead conservative", () => {
    const graph = buildGraph({
      budget: 1300,
      bareWalk: 51,
      edge: { dist: 35, steps: 19, roaded: false, roadCoverage: 0, swampTiles: 8 }
    });
    const plan = planRoom(graph);
    const mine = plan.ops.find((o): o is OpOf<"mine"> => o.kind === "mine");
    assert.isOk(mine);
    assert.deepEqual(mine!.body, { work: 5, carry: 0, move: 1 });
    assert.equal(mine!.replaceLead, 18 + 51 * 5 + 35);
  });

  it("adds MOVE on long unroaded walks whenever it improves net energy/tick", () => {
    assert.deepEqual(minerBody(800, 10, 20), { work: 5, carry: 0, move: 1 });
    assert.deepEqual(minerBody(800, 10, 55), { work: 5, carry: 0, move: 1 });
    assert.deepEqual(minerBody(800, 10, 60), { work: 5, carry: 0, move: 2 });
    assert.deepEqual(minerBody(800, 10, 79), { work: 5, carry: 0, move: 2 });
    assert.deepEqual(minerBody(800, 10, 96), { work: 5, carry: 0, move: 2 });
    assert.deepEqual(minerBody(800, 10, 98), { work: 5, carry: 0, move: 2 });
    assert.deepEqual(minerBody(800, 10, 120), { work: 5, carry: 0, move: 3 });
    assert.deepEqual(minerBody(800, 10, 169), { work: 5, carry: 0, move: 3 });
    assert.deepEqual(minerBody(800, 10, 200), { work: 5, carry: 0, move: 5 });
    assert.deepEqual(minerBody(550, 10, 20), { work: 5, carry: 0, move: 1 });
    assert.deepEqual(minerBody(800, 10, 169, undefined, true), { work: 5, carry: 0, move: 3 });
    assert.deepEqual(minerBody(800, 10, 96, undefined, true), { work: 5, carry: 0, move: 1 });
    assert.deepEqual(carryingMinerBody(850, 10, 1, 169, undefined, true), { work: 5, carry: 1, move: 3 });
  });

  it("cuts unroaded remote miner replaceLead at d=96 and d=120 by picking faster bodies", () => {
    const g96 = buildGraph({
      budget: 800,
      srcRoom: "W5S27",
      bareWalk: 96,
      edge: { dist: 96, steps: 96, roaded: false, roadCoverage: 0, swampTiles: 0 }
    });
    const m96 = planRoom(g96).ops.find((o): o is OpOf<"mine"> => o.kind === "mine");
    assert.isOk(m96);
    assert.deepEqual(m96!.body, { work: 5, carry: 0, move: 2 });
    assert.equal(m96!.replaceLead, 21 + 96 * 3 + 35);

    const g120 = buildGraph({
      budget: 800,
      srcRoom: "W5S27",
      bareWalk: 120,
      edge: { dist: 120, steps: 120, roaded: false, roadCoverage: 0, swampTiles: 0 }
    });
    const m120 = planRoom(g120).ops.find((o): o is OpOf<"mine"> => o.kind === "mine");
    assert.isOk(m120);
    assert.deepEqual(m120!.body, { work: 5, carry: 0, move: 3 });
    assert.equal(m120!.replaceLead, 24 + 120 * 2 + 35);
  });
});

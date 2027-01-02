/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";

function makeNode(
  id: string,
  kind: WorldNode["kind"],
  room: string,
  x: number,
  y: number,
  extra: Partial<WorldNode> = {}
): WorldNode {
  return {
    id,
    kind,
    room,
    x,
    y,
    spots: 3,
    edges: {},
    bufferedEnergy: 0,
    ...extra
  };
}

function link(a: WorldNode, b: WorldNode, dist: number): void {
  a.edges[b.id] = { dist, steps: dist, roaded: false };
  b.edges[a.id] = { dist, steps: dist, roaded: false };
}

function withFakeEnv(fn: () => void): void {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  Object.assign(global as any, require("@screeps/common/lib/constants"));
  const prevGame = (global as any).Game;
  const prevMem = (global as any).Memory;
  const terrain = { get: () => 0 };
  (global as any).Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => terrain },
    rooms: {
      W0N0: {
        name: "W0N0",
        getTerrain: () => terrain,
        find: () => [],
        lookForAt: () => []
      }
    }
  };
  (global as any).Memory = {};
  try {
    fn();
  } finally {
    (global as any).Game = prevGame;
    (global as any).Memory = prevMem;
  }
}

function makeRcl2OpeningGraph(builtExtensions: number, openSites: any[]): NodeGraph {
  const spawn = makeNode("spawn:W0N0", "spawn", "W0N0", 25, 25, {
    spawns: [{ pos: { x: 25, y: 25 } } as any],
    stores: [],
    walks: {}
  });
  const ctrl = makeNode("ctrl:c1", "controller", "W0N0", 25, 10, { owned: true });
  const s1 = makeNode("src:s1", "source", "W0N0", 10, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const s2 = makeNode("src:s2", "source", "W0N0", 40, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  link(s1, spawn, 14);
  link(s1, ctrl, 20);
  link(s2, spawn, 14);
  link(s2, ctrl, 12);
  link(spawn, ctrl, 12);
  const makeCreep = (name: string, job: string, parts: string[]) => ({
    name,
    spawning: false,
    ticksToLive: 1400,
    memory: { job },
    body: parts.map(type => ({ type, hits: 100 })),
    getActiveBodyparts: (t: string) => parts.filter(p => p === t).length
  });
  const creeps: any[] = [
    ...[0, 1, 2].map(i => makeCreep(`m${i}`, "mine:src:s1", ["work", "work", "move"])),
    ...[0, 1].map(i => makeCreep(`h${i}`, "haul:src:s1->spawn:W0N0", ["carry", "carry", "carry", "move", "move", "move"]))
  ];
  return {
    tick: 2,
    roomName: "W0N0",
    rooms: {
      W0N0: {
        rcl: 2,
        energyAvailable: 0,
        energyCapacityAvailable: 300,
        creeps
      }
    },
    nodes: {
      [spawn.id]: spawn,
      [ctrl.id]: ctrl,
      [s1.id]: s1,
      [s2.id]: s2
    },
    sourceNodes: [s1, s2],
    controllerNodes: [ctrl],
    relayNodes: [],
    miningRoomOf: { [s1.id]: "W0N0", [s2.id]: "W0N0" },
    spawnNode: spawn,
    controllerNode: ctrl,
    hasStorage: false,
    built: { spawn: 1, extension: builtExtensions },
    openSites,
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set<number>(),
    obstaclePositions: new Set<number>(),
    containerPositions: new Set<number>(),
    roadPositions: new Set<number>()
  } as unknown as NodeGraph;
}

describe("B05 opening extension routing and build supply", () => {
  it("routes s2 to spawn on cold RCL2 tick before the first extension site is placed", () => {
    withFakeEnv(() => {
      const first: OpPlan = planRoom(makeRcl2OpeningGraph(0, []));
      const firstS2 = first.ops.find(
        o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src:s2"
      );
      assert.equal(
        firstS2?.kind === "haul" || firstS2?.kind === "roadHaul" ? firstS2.inputs.toNodeId : undefined,
        "spawn:W0N0",
        "s2 diverted to controller before first extension site existed"
      );

      const second = planRoom(
        makeRcl2OpeningGraph(0, [
          {
            id: "ext1",
            pos: { x: 27, y: 26, roomName: "W0N0" },
            structureType: "extension",
            progress: 0,
            progressTotal: 3000
          }
        ]),
        first
      );
      const secondS2 = second.ops.find(
        o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src:s2"
      );
      assert.equal(
        secondS2?.kind === "haul" || secondS2?.kind === "roadHaul" ? secondS2.inputs.toNodeId : undefined,
        "spawn:W0N0",
        "s2 diverted to controller while first extension was open"
      );
    });
  });

  it("excludes direct controller energy from a spawn-supplied build op supply rate", () => {
    withFakeEnv(() => {
      const prior = planRoom(makeRcl2OpeningGraph(5, []));
      const plan = planRoom(
        makeRcl2OpeningGraph(5, [
          {
            id: "ext-after",
            pos: { x: 27, y: 26, roomName: "W0N0" },
            structureType: "container",
            progress: 0,
            progressTotal: 5000
          }
        ]),
        prior
      );
      const s2Haul = plan.ops.find(
        o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src:s2"
      );
      const build = plan.ops.find(o => o.kind === "build");
      assert.equal(
        s2Haul?.kind === "haul" || s2Haul?.kind === "roadHaul" ? s2Haul.inputs.toNodeId : undefined,
        "ctrl:c1",
        "expected s2 to haul directly to ctrl when extensions are built and s2 was already direct-ctrl"
      );
      if (build && build.kind === "build" && build.inputs.supply.at === "spawn:W0N0") {
        assert.isAtMost(
          build.inputs.supply.rate,
          10,
          `spawn-supplied build promised ${build.inputs.supply.rate.toFixed(2)} e/t > 10 e/t delivered to spawn`
        );
      } else {
        assert.fail("expected spawn-supplied build op");
      }
    });
  });
});

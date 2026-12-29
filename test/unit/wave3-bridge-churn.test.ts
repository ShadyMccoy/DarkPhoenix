/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { assignCreeps, pickSpawn } from "../../src/ops/planner";
import { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

function setupGlobals(): { prevGame: any } {
  const g = global as any;
  Object.assign(g, constants);
  const prevGame = g.Game;
  g.Game = {
    time: 3000,
    cpu: { getUsed: () => 0 },
    rooms: { W1N0: { name: "W1N0" } },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
  return { prevGame };
}

function makeCreep(
  name: string,
  parts: { work?: number; carry?: number; move?: number },
  job: string,
  ttl = 1200
): any {
  const counts: Record<string, number> = {
    work: parts.work ?? 0,
    carry: parts.carry ?? 0,
    move: parts.move ?? 0
  };
  const body: any[] = [];
  for (const [type, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) body.push({ type, hits: 100 });
  }
  return {
    name,
    body,
    spawning: false,
    ticksToLive: ttl,
    memory: { job },
    room: { name: "W1N0" },
    pos: { x: 25, y: 20, roomName: "W1N0" },
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => counts[type] ?? 0
  };
}

function makeGraph(creeps: any[]): NodeGraph {
  const spawnNode: WorldNode = {
    id: "spawn:W1N0",
    kind: "spawn",
    room: "W1N0",
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: 5000,
    live: true,
    spawns: [{ name: "Spawn1", pos: { x: 25, y: 25, roomName: "W1N0" }, spawning: null }] as any,
    stores: [],
    refills: []
  };
  const ctrlNode: WorldNode = {
    id: "ctrl:c1",
    kind: "controller",
    room: "W1N0",
    x: 25,
    y: 10,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    live: true,
    owned: true,
    controller: { id: "c1", level: 6, ticksToDowngrade: 120000 } as any
  };
  const src: WorldNode = {
    id: "src:s1",
    kind: "source",
    room: "W1N0",
    x: 10,
    y: 25,
    spots: 3,
    edges: {},
    bufferedEnergy: 500,
    live: true,
    controllerNodeId: ctrlNode.id,
    sourceCapEt: 10
  };
  return {
    tick: 3000,
    roomName: "W1N0",
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [src.id]: src },
    spawnNode,
    controllerNode: ctrlNode,
    sourceNodes: [src],
    relayNodes: [],
    obstaclePositions: new Set(),
    rooms: {
      W1N0: {
        creeps,
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 1215000,
        sites: []
      }
    },
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: {},
    hasStorage: true
  } as any;
}

function makeOp(
  id: string,
  kind: string,
  priority: number,
  inputs: any = {},
  score: any = { gives: [] },
  body: any = { work: 0, carry: 6, move: 6 }
): any {
  return { id, kind, room: "W1N0", target: 1, priority, replaceLead: 0, body, inputs, score };
}

function makePlan(pureWire: boolean): OpPlan {
  const ops: any[] = [
    makeOp("mine:src:s1", "mine", 500, { sourceNodeId: "src:s1" }, { gives: [] }, { work: 5, carry: 0, move: 1 }),
    makeOp("roadHaul:src:s1->spawn:W1N0", "roadHaul", 400, {
      supply: { at: "src:s1", rate: 10 },
      toNodeId: "spawn:W1N0"
    }),
    makeOp(
      "link:spawn:W1N0->ctrl:c1",
      "link",
      200,
      { supply: { at: "spawn:W1N0", rate: 15 }, toNodeId: "ctrl:c1" },
      { gives: [{ good: "energy", at: "ctrl:c1", rate: 14.5 }] }
    ),
    makeOp(
      "upgrade:ctrl:c1",
      "upgrade",
      100,
      { controllerNodeId: "ctrl:c1", supply: { at: "ctrl:c1", rate: pureWire ? 14.5 : 22 } },
      { gives: [{ good: "control", at: "ctrl:c1", rate: pureWire ? 14.5 : 22 }] },
      { work: 10, carry: 1, move: 1 }
    )
  ];
  if (!pureWire) {
    ops.push(
      makeOp("haul:spawn:W1N0->ctrl:c1", "haul", 200, {
        supply: { at: "spawn:W1N0", rate: 7.5 },
        toNodeId: "ctrl:c1"
      })
    );
  }
  return { tick: 3000, room: "W1N0", ops } as any;
}

describe("WAVE3-BRIDGE-CHURN", () => {
  let prevGame: any;
  beforeEach(() => {
    prevGame = setupGlobals().prevGame;
  });
  afterEach(() => {
    (global as any).Game = prevGame;
  });

  it("does not dump a bridge hauler onto an already-staffed roadHaul op when pureWire flickers", () => {
    const miner = makeCreep("m1", { work: 5, move: 1 }, "mine:src:s1");
    const roadHauler = makeCreep("rh1", { carry: 6, move: 6 }, "roadHaul:src:s1->spawn:W1N0");
    const upgrader = makeCreep("up1", { work: 10, carry: 1, move: 1 }, "upgrade:ctrl:c1");
    const bridge = makeCreep("bridge1", { carry: 6, move: 6 }, "haul:spawn:W1N0->ctrl:c1");
    const creeps = [miner, roadHauler, upgrader, bridge];
    const graph = makeGraph(creeps);

    for (const pureWire of [false, true, false]) {
      const plan = makePlan(pureWire);
      const moves = assignCreeps(graph, plan);
      assert.isUndefined(
        moves.get(bridge),
        `pureWire=${String(pureWire)} reassigned bridge hauler to ${String(moves.get(bridge))}`
      );
      for (const [c, job] of moves) c.memory.job = job;
      if (!pureWire) {
        assert.isNull(pickSpawn(graph, plan), "must not spawn a duplicate haul:spawn->ctrl creep");
      }
    }
    assert.equal(bridge.memory.job, "haul:spawn:W1N0->ctrl:c1");
    assert.equal(creeps.filter(c => c.memory.job === "roadHaul:src:s1->spawn:W1N0").length, 1);
  });

  it("does not dump a roadHaul bridge hauler onto an already-staffed roadHaul op when pureWire flickers", () => {
    const miner = makeCreep("m1", { work: 5, move: 1 }, "mine:src:s1");
    const roadHauler = makeCreep("rh1", { carry: 6, move: 6 }, "roadHaul:src:s1->spawn:W1N0");
    const upgrader = makeCreep("up1", { work: 10, carry: 1, move: 1 }, "upgrade:ctrl:c1");
    const bridge = makeCreep("bridge1", { carry: 6, move: 6 }, "roadHaul:spawn:W1N0->ctrl:c1");
    const graph = makeGraph([miner, roadHauler, upgrader, bridge]);

    const moves = assignCreeps(graph, makePlan(true));
    assert.isUndefined(moves.get(bridge));
  });

  it("still reassigns a bridge hauler under pureWire to an understaffed haul op and non-bridge orphans to crowded", () => {
    const miner = makeCreep("m1", { work: 5, move: 1 }, "mine:src:s1");
    const upgrader = makeCreep("up1", { work: 10, carry: 1, move: 1 }, "upgrade:ctrl:c1");
    const bridge = makeCreep("bridge1", { carry: 6, move: 6 }, "haul:spawn:W1N0->ctrl:c1");
    const openMoves = assignCreeps(makeGraph([miner, upgrader, bridge]), makePlan(true));
    assert.equal(openMoves.get(bridge), "roadHaul:src:s1->spawn:W1N0");

    const roadHauler = makeCreep("rh1", { carry: 6, move: 6 }, "roadHaul:src:s1->spawn:W1N0");
    const orphan = makeCreep("orphan1", { carry: 6, move: 6 }, "haul:src:s2->spawn:W1N0");
    const orphanMoves = assignCreeps(makeGraph([miner, roadHauler, upgrader, orphan]), makePlan(true));
    assert.equal(orphanMoves.get(orphan), "roadHaul:src:s1->spawn:W1N0");
  });
});

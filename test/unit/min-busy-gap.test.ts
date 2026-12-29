/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { makeCrewedOp } from "../../src/ops/kinds";
import { pickSpawn } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

function makeCreep(
  name: string,
  parts: { work?: number; carry?: number; move?: number },
  job: string,
  ticksToLive = 1000
): any {
  const body = Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n as number }, () => ({ type, hits: 100 }))),
    []
  );
  return {
    name,
    body,
    spawning: false,
    ticksToLive,
    memory: { job },
    pos: { x: 25, y: 20, roomName: "W1N1" },
    room: { name: "W1N1" },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

function makeReactOp(): any {
  const [, op] = makeCrewedOp(
    "react",
    "W1N1",
    {
      spawnNodeId: "spawn:W1N1",
      labNodeId: "labs:W1N1",
      body: { work: 0, carry: 5, move: 5 },
      count: 1,
      walk: 5,
      goal: { batch: ["H", "O"], target: "OH" } as any,
      rate: 1
    },
    { priority: 80, replaceLead: 20 }
  );
  return op;
}

function makeMineOp(idx: number): any {
  const [, op] = makeCrewedOp(
    "mine",
    "W1N1",
    {
      sourceNodeId: `src${idx}:W1N1`,
      sourceRate: 10,
      spawnNodeId: "spawn:W1N1",
      body: { work: 5, carry: 0, move: 1 },
      count: 1,
      walk: 10
    },
    { priority: 500 - idx * 10, replaceLead: 20 }
  );
  return op;
}

function makeGraph({
  creeps,
  spawns,
  bufferedEnergy = 5000,
  energyAvailable = 5000,
  energyCapacityAvailable = 5000
}: {
  creeps: any[];
  spawns: Array<{ spawning: any }>;
  bufferedEnergy?: number;
  energyAvailable?: number;
  energyCapacityAvailable?: number;
}): any {
  const hub = {
    id: "spawn:W1N1",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    edges: {},
    bufferedEnergy,
    spawns
  };
  const ctrl = { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 25, y: 10, edges: {}, bufferedEnergy: 0 };
  const labs = { id: "labs:W1N1", kind: "lab", room: "W1N1", x: 28, y: 25, edges: {}, bufferedEnergy: 0 };
  return {
    tick: 1,
    roomName: "W1N1",
    nodes: { [hub.id]: hub, [ctrl.id]: ctrl, [labs.id]: labs },
    spawnNode: hub,
    controllerNode: ctrl,
    sourceNodes: [],
    relayNodes: [],
    damagedRoads: [],
    openSites: [],
    raids: {},
    miningRoomOf: {},
    rooms: { W1N1: { creeps, energyAvailable, energyCapacityAvailable, rcl: 8 } }
  };
}

function scenario(
  dueCount: number,
  spawns: Array<{ spawning: any }>,
  energyOpts?: { bufferedEnergy?: number; energyAvailable?: number; energyCapacityAvailable?: number }
): ReturnType<typeof pickSpawn> {
  const react = makeReactOp();
  const mines = [0, 1, 2].map(makeMineOp);
  const creeps = mines.map((op, i) =>
    makeCreep(`m${i}`, { work: 5, move: 1 }, op.id, i < dueCount ? 35 : 1000)
  );
  const graph = makeGraph({ creeps, spawns, ...energyOpts });
  const plan: any = { tick: 1, room: "W1N1", ops: [...mines, react], expectedMinedEt: 20 };
  return pickSpawn(graph, plan);
}

describe("pickSpawn react gap rule across spawn counts", () => {
  it("blocks tender on a 1-spawn room when 1 creep comes due in gap", () => {
    const pick = scenario(1, [{ spawning: null }]);
    assert.isNotNull(pick);
    assert.equal(pick!.rule, "gap");
    assert.isNull(pick!.op);
    assert.isFalse(pick!.ready);
  });

  it("allows tender on a 3-spawn room when 1 or 2 creeps come due in gap and refill <= 0", () => {
    const free3 = [{ spawning: null }, { spawning: null }, { spawning: null }];
    for (const due of [1, 2]) {
      const pick = scenario(due, free3);
      assert.isNotNull(pick);
      assert.equal(pick!.rule, "gap");
      assert.equal(pick!.op?.id, "react:labs:W1N1");
      assert.isTrue(pick!.ready);
    }
  });

  it("blocks tender on a 3-spawn room when 3 creeps come due in gap", () => {
    const free3 = [{ spawning: null }, { spawning: null }, { spawning: null }];
    const pick = scenario(3, free3);
    assert.isNotNull(pick);
    assert.equal(pick!.rule, "gap");
    assert.isNull(pick!.op);
    assert.isFalse(pick!.ready);
  });

  it("blocks tender on a 3-spawn room when refill > 0 and 1 creep comes due in gap", () => {
    const free3 = [{ spawning: null }, { spawning: null }, { spawning: null }];
    const pick = scenario(1, free3, {
      bufferedEnergy: 500,
      energyAvailable: 500,
      energyCapacityAvailable: 1000
    });
    assert.isNotNull(pick);
    assert.equal(pick!.rule, "gap");
    assert.isNull(pick!.op);
    assert.isFalse(pick!.ready);
  });

  it("blocks tender on a 3-spawn room when 2 spawns are busy and 1 creep comes due in gap", () => {
    const pick = scenario(1, [{ spawning: { name: "x" } }, { spawning: { name: "y" } }, { spawning: null }]);
    assert.isNotNull(pick);
    assert.equal(pick!.rule, "gap");
    assert.isNull(pick!.op);
    assert.isFalse(pick!.ready);
  });
});

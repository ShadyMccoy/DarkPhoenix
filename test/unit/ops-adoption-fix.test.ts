/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { makeCrewedOp } from "../../src/ops/kinds";
import { Home, adoptionWorth, assignCreeps, bestAdoption } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

function makeCreep(
  name: string,
  parts: { work?: number; carry?: number; move?: number },
  { ttl = 1000, job = "", room = "W1N1" } = {}
): any {
  const body = Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n as number }, () => ({ type, hits: 100 }))),
    []
  );
  return {
    name,
    body,
    spawning: false,
    ticksToLive: ttl,
    memory: { job },
    pos: { x: 25, y: 20, roomName: room },
    room: { name: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

function makeHome(room: string, ops: any[], creeps: any[] = [], idle: any[] = [], extraNodes: any = {}): Home {
  const hub = { id: `spawn:${room}`, kind: "spawn", room, x: 25, y: 25, edges: {}, bufferedEnergy: 5000 };
  const ctrl = { id: `ctrl:${room}`, kind: "controller", room, x: 25, y: 10, edges: {}, bufferedEnergy: 0 };
  const graph: any = {
    tick: 1,
    roomName: room,
    nodes: { [hub.id]: hub, [ctrl.id]: ctrl, ...extraNodes },
    spawnNode: hub,
    controllerNode: ctrl,
    sourceNodes: [],
    relayNodes: [],
    damagedRoads: [],
    raids: {},
    miningRoomOf: {},
    rooms: { [room]: { creeps, energyAvailable: 5000, energyCapacityAvailable: 5000, rcl: 6 } }
  };
  return { graph, plan: { tick: 1, room, ops, expectedMinedEt: 0 } as any, idle };
}

const haulOp = (room: string, fromId: string, toId: string, dist = 5): any =>
  makeCrewedOp(
    "haul",
    room,
    {
      supply: { good: "energy", at: fromId, rate: 10 } as any,
      toNodeId: toId,
      dist,
      spawnNodeId: `spawn:${room}`,
      body: { work: 0, carry: 2, move: 2 },
      count: 1,
      walk: 5
    },
    { priority: 400, replaceLead: 20 }
  );

const roadHaulOp = (room: string, fromId: string, toId: string, dist = 5): any =>
  makeCrewedOp(
    "roadHaul",
    room,
    {
      supply: { good: "energy", at: fromId, rate: 10 } as any,
      toNodeId: toId,
      dist,
      tiles: dist,
      spawnNodeId: `spawn:${room}`,
      body: { work: 0, carry: 4, move: 2 },
      count: 1,
      walk: 5
    },
    { priority: 400, replaceLead: 20 }
  );

const mineOp = (room: string, sourceId: string, carry = 0): any =>
  makeCrewedOp(
    "mine",
    room,
    {
      sourceNodeId: sourceId,
      sourceRate: 10,
      spawnNodeId: `spawn:${room}`,
      body: { work: 5, carry, move: 1 },
      count: 1,
      walk: 10
    },
    { priority: 500, replaceLead: 20 }
  );

const upgradeOp = (room: string): any =>
  makeCrewedOp(
    "upgrade",
    room,
    {
      controllerNodeId: `ctrl:${room}`,
      supply: { good: "energy", at: `ctrl:${room}`, rate: 15 } as any,
      spawnNodeId: `spawn:${room}`,
      body: { work: 15, carry: 1, move: 1 },
      count: 1,
      walk: 10
    },
    { priority: 100, replaceLead: 20 }
  );

describe("ops adoption regression fixes", () => {
  it("rejects WORK-bearing creeps from cross-room haul adoption even without a prior job", () => {
    const [spawnH, h] = haulOp("W1N1", "spawn:W1N1", "term:W1N1");
    const to = makeHome("W1N1", [spawnH, h], [], [], { "term:W1N1": { id: "term:W1N1", kind: "terminal", room: "W1N1", x: 26, y: 25, edges: {} } });
    const builderNoJob = makeCreep("b0", { work: 4, carry: 6, move: 5 }, { job: "" });
    const builderWithJob = makeCreep("b1", { work: 2, carry: 4, move: 6 }, { job: "build:W1N2:gone" });
    const hauler = makeCreep("h0", { carry: 2, move: 2 }, { job: "haul:src:a->spawn:W1N2" });

    assert.equal(adoptionWorth(to.graph, h, builderNoJob, 10), 0);
    assert.equal(adoptionWorth(to.graph, h, builderWithJob, 10), 0);
    assert.isAbove(adoptionWorth(to.graph, h, hauler, 10), 0);
  });

  it("rejects CARRY-bearing creeps from carry-less mine adoption and blocks cross-room role mismatches", () => {
    const [spawnM, m] = mineOp("W1N2", "src:s1", 0);
    const [spawnU, u] = upgradeOp("W1N2");
    const [spawnRH, rh] = roadHaulOp("W1N2", "src:s1", "spawn:W1N2");
    const to = makeHome("W1N2", [spawnM, m, spawnU, u, spawnRH, rh], [], [], {
      "src:s1": { id: "src:s1", kind: "source", room: "W1N2", x: 15, y: 25, edges: {}, bufferedEnergy: 500 }
    });

    const builderNoJob = makeCreep("b0", { work: 10, carry: 10, move: 20 }, { job: "" });
    const builder = makeCreep("b1", { work: 10, carry: 10, move: 20 }, { job: "build:W4N1:gone" });
    const mineralMiner = makeCreep("mm", { work: 5, move: 1 }, { job: "mineMineral:min:W4N1" });
    const pureMiner = makeCreep("m0", { work: 5, move: 1 }, { job: "mine:src:W4N1" });
    const upgrader = makeCreep("u0", { work: 15, carry: 1, move: 1 }, { job: "upgrade:ctrl:W4N1" });
    const hauler = makeCreep("h0", { carry: 4, move: 2 }, { job: "haul:spawn:W4N1->term:W4N1" });

    assert.equal(adoptionWorth(to.graph, m, builderNoJob, 10), 0);
    assert.equal(adoptionWorth(to.graph, m, builder, 10), 0);
    assert.equal(adoptionWorth(to.graph, m, mineralMiner, 10), 0);
    assert.isAbove(adoptionWorth(to.graph, m, pureMiner, 10), 0);

    assert.equal(adoptionWorth(to.graph, u, builder, 10), 0);
    assert.isAbove(adoptionWorth(to.graph, u, upgrader, 10), 0);

    assert.isAbove(adoptionWorth(to.graph, rh, hauler, 10), 0);
  });

  it("skips unfed source hauls in bestAdoption", () => {
    const spare = makeCreep("spare", { carry: 4, move: 4 }, { job: "haul:src:old->spawn:W2N1", room: "W2N1" });
    const from = makeHome("W2N1", [], [spare], [spare]);

    const drySrc = { id: "src:dry", kind: "source", room: "W1N1", x: 15, y: 25, edges: {}, bufferedEnergy: 0 };
    const [spawnDry, dryHaul] = haulOp("W1N1", "src:dry", "spawn:W1N1");
    const toDry = makeHome("W1N1", [spawnDry, dryHaul], [], [], { "src:dry": drySrc });
    assert.isUndefined(bestAdoption([from, toDry], () => 10));

    const wetSrc = { id: "src:wet", kind: "source", room: "W1N1", x: 15, y: 25, edges: {}, bufferedEnergy: 500 };
    const [spawnWet, wetHaul] = haulOp("W1N1", "src:wet", "spawn:W1N1");
    const toWet = makeHome("W1N1", [spawnWet, wetHaul], [], [], { "src:wet": wetSrc });
    assert.equal(bestAdoption([from, toWet], () => 10)?.creep.name, "spare");
  });

  it("reassigns an orphaned bridge hauler when no upgrade, controller build, or pureWire is in the plan", () => {
    const src = { id: "src:s1", kind: "source", room: "W1N1", x: 15, y: 25, edges: {}, bufferedEnergy: 500 };
    const [spawnH, srcHaul] = haulOp("W1N1", "src:s1", "spawn:W1N1");
    const existingHauler = makeCreep("h1", { carry: 2, move: 2 }, { job: srcHaul.id, room: "W1N1" });
    const bridge = makeCreep("bridge1", { carry: 2, move: 2 }, { job: "haul:spawn:W1N1->ctrl:W1N1", room: "W1N1" });
    const home = makeHome("W1N1", [spawnH, srcHaul], [existingHauler, bridge], [], { "src:s1": src });
    const idle: Creep[] = [];

    const moves = assignCreeps(home.graph, home.plan, idle);
    assert.equal(moves.get(bridge), srcHaul.id);
    assert.deepEqual(idle, []);
  });
});

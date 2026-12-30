/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { assignCreeps, keepCrews } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

function makeGraph(creeps: any[]): any {
  const spawn = { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, edges: {}, bufferedEnergy: 40000 };
  const term = {
    id: "terminal:t1",
    kind: "terminal",
    room: "W1N1",
    x: 24,
    y: 26,
    edges: {},
    bufferedEnergy: 400,
    terminal: { store: { energy: 400 } }
  };
  return {
    tick: 100,
    roomName: "W1N1",
    nodes: { [spawn.id]: spawn, [term.id]: term },
    spawnNode: spawn,
    terminalNode: term,
    sourceNodes: [],
    relayNodes: [],
    damagedRoads: [],
    raids: {},
    rooms: { W1N1: { creeps, energyAvailable: 12900, energyCapacityAvailable: 12900, rcl: 8 } }
  };
}

describe("assignCreeps term-load churn hold", () => {
  const termLoadOp: any = {
    id: "haul:spawn:W1N1->terminal:t1",
    kind: "haul",
    room: "W1N1",
    target: 1,
    priority: 70,
    inputs: {
      spawnNodeId: "spawn:W1N1",
      supply: { good: "energy", at: "spawn:W1N1", rate: 18 },
      toNodeId: "terminal:t1",
      body: { work: 0, carry: 1, move: 1 },
      count: 1,
      walk: 1,
      dist: 1
    },
    score: { ok: true, gives: [{ good: "energy", at: "terminal:t1", rate: 18 }] }
  };
  const tellerOp: any = {
    id: "haul:spawn:W1N1->spawn:W1N1",
    kind: "haul",
    room: "W1N1",
    target: 1,
    priority: 450,
    inputs: {
      spawnNodeId: "spawn:W1N1",
      supply: { good: "energy", at: "spawn:W1N1", rate: 10 },
      toNodeId: "spawn:W1N1",
      body: { work: 0, carry: 6, move: 3 },
      count: 1,
      walk: 1,
      dist: 1
    },
    score: { ok: true, gives: [{ good: "energy", at: "spawn:W1N1", rate: 10 }] }
  };
  const sendOp: any = {
    id: "send:W1N2",
    kind: "send",
    room: "W1N1",
    target: 1,
    priority: 70,
    inputs: { terminalNodeId: "terminal:t1", toRoom: "W1N2", amount: 180, cost: 7, range: 1 },
    score: { ok: true, gives: [{ good: "energy", at: "W1N2", rate: 18 }] }
  };
  const termUnloadOp: any = {
    id: "haul:terminal:t1->spawn:W1N1",
    kind: "haul",
    room: "W1N1",
    target: 1,
    priority: 75,
    inputs: {
      spawnNodeId: "spawn:W1N1",
      supply: { good: "energy", at: "terminal:t1", rate: 10 },
      toNodeId: "spawn:W1N1",
      body: { work: 0, carry: 2, move: 2 },
      count: 1,
      walk: 1,
      dist: 1
    },
    score: { ok: true, gives: [{ good: "energy", at: "spawn:W1N1", rate: 10 }] }
  };
  const basePlan: any = { tick: 100, room: "W1N1", ops: [], chains: [] };

  const makeLoader = (): any => ({
    name: "l1",
    spawning: false,
    memory: { job: termLoadOp.id },
    store: { energy: 0, getUsedCapacity: () => 0 },
    getActiveBodyparts: (type: string) => (type === CARRY || type === MOVE ? 1 : 0)
  });

  it("holds live term-load creep without reassigning or idling while send is active and buffer is topped up", () => {
    const loader = makeLoader();
    const graph = makeGraph([loader]);
    const idle: Creep[] = [];
    const moves = assignCreeps(graph, { ...basePlan, ops: [sendOp, tellerOp] }, idle);
    assert.isFalse(moves.has(loader), "teller sharing spawn:W1N1 must not steal live term-load creep");
    assert.deepEqual(idle, [], "held term-load creep must not be exposed to cross-room adoption");
  });

  it("does not retain term-load as retiring in keepCrews so runHauling stops at targetBuffer", () => {
    const loader = makeLoader();
    const graph = makeGraph([loader]);
    const merged = keepCrews(graph, { ...basePlan, ops: [sendOp, tellerOp] }, { ...basePlan, ops: [termLoadOp] });
    assert.isFalse(
      merged.ops.some(o => o.id === termLoadOp.id),
      "keepCrews must not retain dropped term-load as retiring (avoids draining storage into terminal)"
    );
  });

  it("releases term-load creep when sending stops or term-unload starts", () => {
    const loader1 = makeLoader();
    const movesStopped = assignCreeps(makeGraph([loader1]), { ...basePlan, ops: [tellerOp] }, []);
    assert.equal(movesStopped.get(loader1), tellerOp.id, "must release term-load creep once sending stops");

    const loader2 = makeLoader();
    const staffedTeller = {
      name: "t1",
      spawning: false,
      memory: { job: tellerOp.id },
      store: { energy: 0, getUsedCapacity: () => 0 },
      getActiveBodyparts: (type: string) => (type === CARRY ? 6 : type === MOVE ? 3 : 0)
    };
    const movesUnloading = assignCreeps(
      makeGraph([loader2, staffedTeller]),
      { ...basePlan, ops: [tellerOp, termUnloadOp] },
      []
    );
    assert.equal(movesUnloading.get(loader2), termUnloadOp.id, "must reassign term-load creep once term-unload starts");
  });
});

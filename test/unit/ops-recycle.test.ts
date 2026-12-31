/* eslint-disable @typescript-eslint/no-explicit-any */
import { HAULER_IDLE_LIMIT, IDLE_LIMIT, fateOf, recycleOp, recycleWorth, refundOf } from "../../src/ops/defs/recycle";
import { assert } from "chai";
import { assignCreeps, offerRecycling } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

type Parts = Record<string, number>;

const bodyOf = (parts: Parts): any[] =>
  Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n }, () => ({ type, hits: 100 }))),
    []
  );

const NOW = 1000;

function creep(
  name: string,
  parts: Parts,
  { ttl = 1000, idle = IDLE_LIMIT, energy = 0, ore = 0, x = 30, ...rest } = {}
): any {
  const body = bodyOf(parts);
  return {
    name,
    body,
    ticksToLive: ttl,
    memory: { job: "mine:gone", idleSince: NOW - idle },
    pos: { x, y: 25, roomName: "W1N1" },
    room: { name: "W1N1" },
    store: { energy, getUsedCapacity: () => energy + ore, getFreeCapacity: () => 0 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length,
    ...rest
  };
}

function home(creeps: any[], stores: any[] = []): { graph: any; plan: any } {
  const spawn = {
    pos: { x: 25, y: 25, roomName: "W1N1" },
    recycled: [] as string[],
    recycleCreep(c: any) {
      this.recycled.push(c.name);
      return 0;
    }
  };
  const hub = { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, edges: {}, stores, spawns: [spawn] };
  const graph = {
    tick: NOW,
    roomName: "W1N1",
    nodes: { [hub.id]: hub },
    spawnNode: hub,
    controllerNode: null,
    sourceNodes: [],
    relayNodes: [],
    raids: {},
    rooms: { W1N1: { creeps, rcl: 8 } }
  };
  return { graph, plan: { tick: NOW, room: "W1N1", ops: [] } };
}

const straight = (_: any, at: any, c: any): number => Math.abs(at.x - c.pos.x) - 1;
const offered = (h: { graph: any; plan: any }): any =>
  offerRecycling(h.graph, h.plan, straight).ops.find((o: any) => o.kind === "recycle");
const goes = (h: { graph: any; plan: any }): string[] => offered(h).inputs.creeps.map((c: any) => c.name);

describe("ops recycle: what a creep gives back", () => {
  it("is its price for the share of its life that is left", () => {
    assert.equal(refundOf(bodyOf({ work: 5, move: 5 }), 750), 375);
    assert.equal(refundOf(bodyOf({ work: 5, move: 5 }), 0), 0);
  });

  it("is at most 125 for one part, and a claimer's life is 600 ticks", () => {
    assert.equal(refundOf(bodyOf({ claim: 1, move: 1 }), 600), 125 + 50);
    assert.equal(refundOf(bodyOf({ claim: 1, move: 1 }), 60), 60 + 5);
  });

  it("the walk is paid out of its life, and in CPU", () => {
    const miner = creep("miner", { work: 5, move: 5 });
    assert.isAbove(recycleWorth(miner, 10), recycleWorth(miner, 40));
    assert.isBelow(recycleWorth(miner, 10), refundOf(miner.body, miner.ticksToLive));
  });

  it("is worth nothing when it dies on the way, cannot walk or cannot get there, or gives less than the walk costs", () => {
    assert.isAtMost(recycleWorth(creep("old", { work: 5, move: 5 }, { ttl: 20 }), 40), 0);
    assert.isAtMost(recycleWorth(creep("teller", { carry: 10 }), 0), 0);
    assert.isAtMost(recycleWorth(creep("cut off", { work: 5, move: 5 }), Infinity), 0);
    assert.isAtMost(recycleWorth(creep("scout", { move: 1 }, { ttl: 300 }), 40), 0);
  });
});

describe("ops recycle: who goes", () => {
  it("a creep without work for the idle limit goes, one idle for a shorter time or at work stays", () => {
    const long = creep("long", { work: 5, move: 5 });
    const short = creep("short", { work: 5, move: 5 }, { idle: IDLE_LIMIT - 1 });
    const busy = creep("busy", { work: 5, move: 5 });
    delete busy.memory.idleSince;
    assert.deepEqual(goes(home([long, short, busy])), ["long"]);
  });

  it("a hauler waits longer: its route often opens again", () => {
    for (const job of ["haul:a->b", "roadHaul:a->b"]) {
      const waits = creep("waits", { carry: 5, move: 5 });
      waits.memory = { job, idleSince: NOW - HAULER_IDLE_LIMIT + 1 };
      assert.deepEqual(goes(home([waits])), []);
      waits.memory.idleSince -= 1;
      assert.deepEqual(goes(home([waits])), ["waits"]);
    }
  });

  it("the op always stands, and names nobody who is not worth it", () => {
    assert.deepEqual(goes(home([creep("old", { work: 1, move: 1 }, { ttl: 10 })])), []);
  });

  it("nobody goes while the room recovers: there may be no hands left to carry what they give back", () => {
    const h = home([creep("hauler", { carry: 5, move: 5 })]);
    assert.deepEqual(goes(h), ["hauler"]);
    h.plan.ops = [{ kind: "work", heartbeat: true }];
    assert.deepEqual(goes(h), []);
  });

  it("one with ore on board stays", () => {
    assert.deepEqual(goes(home([creep("ore", { carry: 5, move: 5 }, { ore: 100 })])), []);
  });

  it("nobody goes while the storage has no room for what they give back", () => {
    const storage = (free: number): any => ({ structureType: "storage", store: { getFreeCapacity: () => free } });
    const miner = creep("miner", { work: 5, move: 5 });
    assert.deepEqual(goes(home([miner], [storage(500)])), []);
    assert.deepEqual(goes(home([miner], [storage(500000)])), ["miner"]);
  });
});

describe("ops recycle: whoever asks gets an answer", () => {
  const asks = (parts: Parts, rest: any = {}): any => {
    const c = creep("asks", parts, { ttl: 100, ...rest });
    c.memory = { job: "haul:a->b", recycle: true };
    c.died = 0;
    c.steps = 0;
    c.suicide = () => ++c.died;
    c.moveTo = () => ++c.steps;
    return c;
  };
  const answer = (c: any, stores: any[] = []): any => {
    const h = home([c], stores);
    const op = offered(h);
    recycleOp.run({ graph: h.graph, sacs: [], onStation: new Map() }, op.inputs);
    return { recycled: h.graph.spawnNode.spawns[0].recycled.length, died: c.died };
  };

  before(() => {
    (global as any).Game = { time: NOW, cpu: { getUsed: () => 0 }, rooms: {}, creeps: {} };
    (global as any).RoomPosition = class {
      constructor(public x: number, public y: number, public roomName: string) {}
    };
  });

  it("without waiting: one beside the spawn is recycled the tick it asks", () => {
    assert.deepEqual(answer(asks({ carry: 10, move: 10 }, { x: 26 })), { recycled: 1, died: 0 });
  });

  it("the walk pays while the spawn gives back more than the corpse, a fifth of it, does on the spot", () => {
    const big = { carry: 16, move: 16 };
    assert.equal(fateOf(asks(big), 5), "recycle");
    assert.equal(fateOf(asks(big), 90), "suicide");
    assert.equal(fateOf(asks({ carry: 1, move: 1 }), 10), "suicide");
  });

  it("one that does not pay dies where it stands", () => {
    assert.deepEqual(answer(asks({ carry: 1, move: 1 }, { x: 40 })), { recycled: 0, died: 1 });
  });

  it("with a full storage it dies at once: the energy has nowhere to go", () => {
    const full = { structureType: "storage", store: { getFreeCapacity: () => 0 } };
    assert.deepEqual(answer(asks({ carry: 10, move: 10 }, { x: 26 }), [full]), { recycled: 0, died: 1 });
  });

  it("at the end of a trip to another of our rooms the spawn there takes it", () => {
    const recycled: string[] = [];
    const spawn = { pos: { x: 25, y: 25, roomName: "W3N1" }, recycleCreep: (x: any) => (recycled.push(x.name), 0) };
    const c = asks(
      { carry: 10, move: 10 },
      { pos: { x: 26, y: 25, roomName: "W3N1" }, room: { name: "W3N1", find: () => [spawn] } }
    );
    assert.deepEqual(answer(c), { recycled: 0, died: 0 });
    assert.deepEqual(recycled, ["asks"]);
  });

  it("goes only once its job has the crew it wants without it, one in the spawn included", () => {
    const c = asks({ carry: 10, move: 10 }, { x: 26 });
    const h = home([c]);
    const op = offered(h);
    const run = (): any =>
      recycleOp.run({ graph: h.graph, sacs: [], onStation: new Map(), wanted: new Map([["haul:a->b", 1]]) }, op.inputs);
    run();
    assert.equal(c.memory.job, "haul:a->b");
    assert.deepEqual(h.graph.spawnNode.spawns[0].recycled, []);
    h.graph.rooms.W1N1.creeps.push({ name: "next", spawning: true, memory: { job: "haul:a->b" } });
    run();
    assert.deepEqual(h.graph.spawnNode.spawns[0].recycled, ["asks"]);
  });

  it("once taken it is never given another job", () => {
    const c = asks({ work: 5, carry: 5, move: 5 });
    const h = home([c]);
    h.plan = offerRecycling(h.graph, h.plan, straight);
    recycleOp.run({ graph: h.graph, sacs: [], onStation: new Map() }, offered(h).inputs);
    assert.equal(c.memory.job, "recycle:W1N1");
    const idle: any[] = [];
    assert.equal(assignCreeps(h.graph, h.plan, idle).size, 0);
    assert.deepEqual(idle, []);
  });
});

describe("ops recycle: the run", () => {
  const ran = (h: { graph: any; plan: any }): any => {
    const op = offered(h);
    return { op, res: (): any => recycleOp.run({ graph: h.graph, sacs: [], onStation: new Map() }, op.inputs) };
  };

  before(() => {
    (global as any).Game = { time: NOW, cpu: { getUsed: () => 0 } };
  });

  it("promises what lands before the next plan, and gives it at the spawn, load included", () => {
    const { op, res } = ran(home([creep("near", { work: 5, move: 5 }, { x: 26, energy: 0 })]));
    const promised = op.score.gives[0].rate * 25;
    const [given] = res().gave;
    assert.equal(given.good, "energy");
    assert.equal(given.at, "spawn:W1N1");
    assert.closeTo(promised, given.amount, 5);
  });

  it("promises nothing for one that arrives after the next plan", () => {
    const { op } = ran(home([creep("far", { work: 5, move: 5 }, { x: 60 })]));
    assert.equal(op.score.gives[0].rate, 0);
  });

  it("recycles one a tick: the spawn takes one such order", () => {
    const h = home([creep("a", { work: 5, move: 5 }, { x: 26 }), creep("b", { work: 5, move: 5 }, { x: 24 })]);
    ran(h).res();
    assert.equal(h.graph.spawnNode.spawns[0].recycled.length, 1);
  });

  it("leaves alone whoever got a job since the plan was made", () => {
    const c = creep("rehired", { work: 5, move: 5 }, { x: 26 });
    const h = home([c]);
    const { res } = ran(h);
    delete c.memory.idleSince;
    assert.deepEqual(res().gave, []);
    assert.equal(h.graph.spawnNode.spawns[0].recycled.length, 0);
  });

  it("defers a recycle request while the creep is in a room with no spawn, even when relieved", () => {
    let died = 0;
    let moved = 0;
    const c = creep("away", { carry: 10, move: 10 }, {
      ttl: 238,
      pos: { x: 12, y: 21, roomName: "W5S25" },
      room: { name: "W5S25", find: () => [] },
      suicide: () => ++died,
      moveTo: () => ++moved
    });
    c.memory = { job: "haul:src:a->ctrl:ctrl", recycle: true };
    const replacement = {
      name: "next",
      spawning: true,
      memory: { job: "haul:src:a->ctrl:ctrl" },
      store: { energy: 0, getUsedCapacity: () => 0 }
    };
    const h = home([c, replacement]);
    const op = offered(h);
    recycleOp.run(
      { graph: h.graph, sacs: [], onStation: new Map(), wanted: new Map([["haul:src:a->ctrl:ctrl", 1]]) },
      op.inputs
    );
    assert.equal(c.memory.job, "haul:src:a->ctrl:ctrl");
    assert.deepEqual(h.graph.spawnNode.spawns[0].recycled, []);
    assert.equal(died, 0);
    assert.equal(moved, 0);

    c.pos = { x: 26, y: 25, roomName: "W1N1" };
    c.room = { name: "W1N1", find: () => [h.graph.spawnNode.spawns[0]] };
    recycleOp.run(
      { graph: h.graph, sacs: [], onStation: new Map(), wanted: new Map([["haul:src:a->ctrl:ctrl", 1]]) },
      op.inputs
    );
    assert.equal(c.memory.job, "recycle:W1N1");
    assert.deepEqual(h.graph.spawnNode.spawns[0].recycled, ["away"]);
  });

  it("tags an idle creep's job as recycle:<room> when the spawn recycles it", () => {
    const c = creep("idle", { work: 5, move: 5 }, { x: 26 });
    const h = home([c]);
    ran(h).res();
    assert.deepEqual(h.graph.spawnNode.spawns[0].recycled, ["idle"]);
    assert.equal(c.memory.job, "recycle:W1N1");
  });
});

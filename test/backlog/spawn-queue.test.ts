/** Spawn queue situations with no world at all: a hand-built graph and plan. */
import { assert } from "chai";
import { SpawnPick, pickSpawn } from "../../src/ops/planner";

type Body = { work: number; carry: number; move: number; claim?: number };

const op = (id: string, body: Body, extra: any = {}): any => ({
  id,
  kind: id.split(":")[0],
  body,
  target: 1,
  priority: 100,
  replaceLead: 0,
  inputs: {},
  score: { gives: [] },
  ...extra
});

const creep = (job: string, body: Body, energy = 0): any => ({
  memory: { job },
  spawning: false,
  ticksToLive: 1400,
  room: { name: "W0N0" },
  store: { energy, getUsedCapacity: () => energy },
  getActiveBodyparts: (part: string) => (body as any)[part] || 0
});

function ask(ops: any[], creeps: any[], energy: number, capacity: number): SpawnPick {
  const graph: any = {
    roomName: "W0N0",
    rooms: { W0N0: { creeps, energyAvailable: energy, energyCapacityAvailable: capacity } },
    relayNodes: [],
    sourceNodes: [],
    nodes: { src: { kind: "source", room: "W0N0" } },
    spawnNode: { id: "spawn" },
    controllerNode: { id: "ctrl" }
  };
  return pickSpawn(graph, { ops } as any)!;
}

const haul = (to: string, from: string, body: Body, rate: number, extra: any = {}): any =>
  op(`haul:${from}->${to}`, body, {
    inputs: { supply: { at: from }, toNodeId: to },
    score: { gives: [{ good: "energy", at: to, rate }] },
    ...extra
  });

const upgrader = { work: 3, carry: 1, move: 1 };
const controlGives = { gives: [{ good: "control", at: "ctrl", rate: 12 }] };

describe("backlog: spawn queue", () => {
  it("Q01 a sink too dear right now does not stop a cheaper one being bought", () => {
    const build = op("build:x", { work: 4, carry: 3, move: 2 }, { score: { gives: [] } });
    const upgrade = op("upgrade:ctrl", upgrader, { target: 4, score: controlGives });
    const pick = ask([build, upgrade], [creep("upgrade:ctrl", upgrader)], 450, 800);
    assert.equal(pick.ready && pick.op?.id, "upgrade:ctrl");
  });

  it("Q02 saving up for a reserver does not stop an affordable upgrader", () => {
    const reserve = op("reserve:far", { work: 0, carry: 0, move: 1, claim: 1 });
    const upgrade = op("upgrade:ctrl", upgrader, { score: controlGives });
    const pick = ask([reserve, upgrade], [], 500, 800);
    assert.equal(pick.ready && pick.op?.id, "upgrade:ctrl");
  });

  it("Q03 two half-size haulers count as one, not none, when the design grows", () => {
    const big = { work: 0, carry: 8, move: 4 };
    const small = { work: 0, carry: 4, move: 2 };
    const feed = haul("spawn", "src", big, 10, { target: 2, priority: 390 });
    const pick = ask([feed], [creep(feed.id, small), creep(feed.id, small)], 800, 800);
    assert.equal(pick.queue[0].have, 1);
  });

  it("Q04 two half-size miners count as one, not none, when the design grows", () => {
    const big = { work: 4, carry: 0, move: 2 };
    const small = { work: 2, carry: 0, move: 1 };
    const mine = op("mine:src", big, { target: 2, priority: 490, inputs: { sourceRate: 10 } });
    const pick = ask([mine], [creep("mine:src", small), creep("mine:src", small)], 800, 800);
    assert.equal(pick.queue[0].have, 1);
  });

  it("Q05 no second bridge hauler while the first stands empty", () => {
    const carrier = { work: 0, carry: 4, move: 2 };
    const feed = haul("spawn", "src", carrier, 20, { priority: 390 });
    const bridge = haul("ctrl", "spawn", carrier, 20, { target: 3, priority: 200 });
    const pick = ask([feed, bridge], [creep(feed.id, carrier), creep(bridge.id, carrier)], 800, 800);
    assert.notEqual(pick.ready && pick.op?.id, bridge.id);
  });
});

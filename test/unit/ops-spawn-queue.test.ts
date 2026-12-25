import { assert } from "chai";
import { pickSpawn } from "../../src/ops/planner";

type Body = { work: number; carry: number; move: number };

const MINER: Body = { work: 2, carry: 0, move: 1 };
const HAULER: Body = { work: 0, carry: 3, move: 3 };
const BUILDER: Body = { work: 1, carry: 2, move: 2 };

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

const creep = (job: string, body: Body): any => ({
  memory: { job },
  spawning: false,
  ticksToLive: 1400,
  room: { name: "W0N0" },
  store: { energy: 0 },
  getActiveBodyparts: (part: string) => (body as any)[part] || 0
});

const chain = (src: string, index: number): any[] => [
  op(`mine:${src}`, MINER, { priority: 500 - 10 * index, inputs: { sourceRate: 10 } }),
  op(`haul:${src}->spawn`, HAULER, {
    priority: 400 - 10 * index,
    inputs: { supply: { at: src }, toNodeId: "spawn" },
    score: { gives: [{ good: "energy", at: "spawn", rate: 10 }] }
  })
];

const UPGRADER: Body = { work: 1, carry: 1, move: 1 };

/** The first chain is staffed and hauls home; a second source waits; a sink wants hands. */
function ask(banked: number, sink: "build" | "upgrade"): string | undefined {
  const build = op("build:site", BUILDER, {
    priority: 220,
    inputs: { supply: { at: "spawn" } },
    score: { gives: [{ good: "progress", at: "site", rate: 5 }] }
  });
  const upgrade = op("upgrade:ctrl", UPGRADER, {
    target: 4,
    inputs: { supply: { at: "ctrl" } },
    score: { gives: [{ good: "control", at: "ctrl", rate: 4 }] }
  });
  const ops = [...chain("a", 0), ...chain("b", 1), sink === "build" ? build : upgrade];
  const creeps = [creep("mine:a", { work: 5, carry: 0, move: 1 }), creep("haul:a->spawn", HAULER)];
  if (sink === "upgrade") creeps.push(creep("upgrade:ctrl", UPGRADER));
  const graph: any = {
    roomName: "W0N0",
    rooms: { W0N0: { creeps, energyAvailable: 300, energyCapacityAvailable: 300 } },
    relayNodes: [],
    nodes: { a: { kind: "source", room: "W0N0" }, b: { kind: "source", room: "W0N0" } },
    spawnNode: { id: "spawn", bufferedEnergy: banked },
    controllerNode: { id: "ctrl" }
  };
  const pick = pickSpawn(graph, { ops } as any);
  return pick?.ready ? pick.op?.id : undefined;
}

describe("ops spawn queue", () => {
  it("while the spawn spends all it is brought, the next source's miner comes before a builder", () => {
    assert.equal(ask(0, "build"), "mine:b", "a builder bought now waits empty at the spawn");
  });

  it("once energy lies banked beside the spawn, the builder is bought", () => {
    assert.equal(ask(200, "build"), "build:site");
  });

  it("while the spawn spends all it is brought, the next source's miner comes before another upgrader", () => {
    assert.equal(ask(0, "upgrade"), "mine:b", "an upgrader bought now waits for energy the spawn eats");
  });

  it("once energy lies banked beside the spawn, more upgraders are bought to burn it", () => {
    assert.equal(ask(200, "upgrade"), "upgrade:ctrl");
  });
});

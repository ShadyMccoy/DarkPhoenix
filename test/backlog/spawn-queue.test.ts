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

const upgrader = { work: 3, carry: 1, move: 1 };
const controlGives = { gives: [{ good: "control", at: "ctrl", rate: 12 }] };

describe("backlog: spawn queue", () => {
  it("Q01 a sink too dear right now does not stop a cheaper one being bought", () => {
    const build = op("build:x", { work: 4, carry: 3, move: 2 }, { score: { gives: [] } });
    const upgrade = op("upgrade:ctrl", upgrader, { target: 4, score: controlGives });
    const pick = ask([build, upgrade], [creep("upgrade:ctrl", upgrader)], 450, 800);
    assert.equal(pick.ready && pick.op?.id, "upgrade:ctrl");
  });
});

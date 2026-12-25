/** Spawn queue choices around source chains, on a hand-built graph and plan. */
import { assert } from "chai";
import { SpawnPick, pickSpawn } from "../../src/ops/planner";

type Body = { work: number; carry: number; move: number; claim?: number };
const MINER = { work: 5, carry: 0, move: 1 };
const HAULER = { work: 0, carry: 6, move: 3 };
const UPGRADER = { work: 3, carry: 1, move: 1 };
const BUILDER = { work: 4, carry: 3, move: 2 };
const RESERVER = { work: 0, carry: 0, move: 2, claim: 2 };

const op = (id: string, body: Body, priority: number, inputs: object = {}, gives: object[] = []): any => ({
  id,
  kind: id.split(":")[0],
  body,
  target: 1,
  priority,
  replaceLead: 0,
  inputs,
  score: { gives }
});

/** The `i`th source's miner and hauler. */
const chain = (i: number): any[] => [
  op(`mine:s${i}`, MINER, 500 - 10 * i, { sourceNodeId: `s${i}`, sourceRate: 10 }),
  op(`haul:s${i}->hub`, HAULER, 400 - 10 * i, { supply: { at: `s${i}` }, toNodeId: "hub" })
];
const reserve = op("reserve:c1", RESERVER, 480, { controllerNodeId: "c1" });
const upgrade = op("upgrade:c0", UPGRADER, 100, {}, [{ good: "control", at: "c0", rate: 3 }]);
const build = op("build:x", BUILDER, 150, { supply: { at: "hub" } }, [{ good: "progress", at: "x", rate: 20 }]);

function ask(ops: any[], staffed: any[], energy: number): SpawnPick {
  const creeps = staffed.map(o => ({
    memory: { job: o.id },
    spawning: false,
    ticksToLive: 1400,
    getActiveBodyparts: (part: string) => o.body[part] || 0
  }));
  const source = (i: number): object => ({ id: `s${i}`, kind: "source", controllerNodeId: `c${i}` });
  const graph: any = {
    roomName: "W0N0",
    rooms: { W0N0: { creeps, rcl: 4, energyAvailable: energy, energyCapacityAvailable: 1300 } },
    relayNodes: [],
    nodes: { s0: source(0), s1: source(1), s2: source(2) },
    spawnNode: { id: "hub" },
    controllerNode: { id: "c0" }
  };
  return pickSpawn(graph, { ops } as any)!;
}

describe("ops spawn queue and source chains", () => {
  const working = [...chain(0), ...chain(1)];

  it("finishes a started chain with its reserver before the next chain", () => {
    const pick = ask([...working, reserve, ...chain(2), upgrade], working, 1300);
    assert.equal(pick.ready && pick.op?.id, reserve.id);
  });

  it("a reserver too dear right now does not stop an affordable upgrader", () => {
    const pick = ask([...working, reserve, upgrade], working, 600);
    assert.equal(pick.ready && pick.op?.id, upgrade.id);
  });

  it("a builder too dear right now is waited for, not swapped for a cheaper sink", () => {
    const pick = ask([...working, build, { ...upgrade, target: 2 }], [...working, upgrade], 450);
    assert.isFalse(pick.ready);
  });

  it("the choice is always one of the queue it reports", () => {
    const pick = ask([...working, build, ...chain(2)], working, 560);
    assert.equal(pick.ready && pick.op?.id, "mine:s2");
    assert.include(pick.queue.map(q => q.id), "mine:s2");
  });
});

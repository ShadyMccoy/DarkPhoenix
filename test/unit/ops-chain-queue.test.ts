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
    raids: {},
    nodes: { s0: source(0), s1: source(1), s2: source(2) },
    spawnNode: { id: "hub" },
    controllerNode: { id: "c0" }
  };
  return pickSpawn(graph, { ops } as any)!;
}

describe("ops spawn queue and source chains", () => {
  const working = [...chain(0), ...chain(1)];

  it("a room is mined and hauled before anyone is sent to reserve it", () => {
    const ops = [...working, reserve];
    assert.equal(ask(ops, chain(0), 1300).op?.id, "mine:s1");
    assert.equal(ask(ops, [...chain(0), chain(1)[0]], 1300).op?.id, "haul:s1->hub");
    assert.equal(ask(ops, working, 1300).op?.id, reserve.id);
  });

  it("the reserver comes before the haulers its doubling needs", () => {
    const [mine, haul] = chain(1);
    const pick = ask([...chain(0), mine, { ...haul, target: 3 }, reserve], working, 1300);
    assert.equal(pick.op?.id, reserve.id);
  });

  it("finishes a chain, its reserver too, before opening the next", () => {
    const [mine, haul] = chain(1);
    const ops = [...chain(0), mine, { ...haul, target: 2 }, reserve, ...chain(2)];
    assert.equal(ask(ops, working, 1300).op?.id, reserve.id);
    assert.equal(ask(ops, [...working, reserve], 1300).op?.id, haul.id);
    assert.equal(ask(ops, [...working, haul, reserve], 1300).op?.id, "mine:s2");
  });

  it("a reserver too dear right now does not stop an affordable upgrader", () => {
    const pick = ask([...working, reserve, upgrade], working, 600);
    assert.equal(pick.ready && pick.op?.id, upgrade.id);
  });

  it("a builder too dear right now is waited for, not swapped for a cheaper sink", () => {
    const pick = ask([...working, build, { ...upgrade, target: 2 }], [...working, upgrade], 450);
    assert.isFalse(pick.ready);
  });
});

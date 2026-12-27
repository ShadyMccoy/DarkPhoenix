/** A reserver only raises the yield of sources somebody is mining. */
import { assert } from "chai";
import { pickSpawn } from "../../src/ops/planner";

type Body = { work: number; carry: number; move: number; claim?: number };

const op = (id: string, body: Body, priority: number, inputs: object = {}, extra: object = {}): any => ({
  id,
  kind: id.split(":")[0],
  body,
  target: 1,
  priority,
  replaceLead: 0,
  inputs,
  score: { gives: [] },
  ...extra
});

const creep = (job: string, body: Body): any => ({
  memory: { job },
  spawning: false,
  ticksToLive: 1400,
  room: { name: "W0N0" },
  store: { getUsedCapacity: () => 0 },
  getActiveBodyparts: (part: string) => (body as any)[part] || 0
});

const miner = { work: 5, carry: 0, move: 1 };
const hauler = { work: 0, carry: 4, move: 2 };
const reserver = { work: 0, carry: 0, move: 2, claim: 2 };

const mine = (source: string, priority: number) => op(`mine:${source}`, miner, priority, { sourceNodeId: source, sourceRate: 10 });

const home = mine("home", 500);
const feed = op(
  "haul:home->spawn",
  hauler,
  400,
  { supply: { at: "home" }, toNodeId: "spawn" },
  { score: { gives: [{ good: "energy", at: "spawn", rate: 10 }] } }
);
const reserve = op("reserve:far", reserver, 380, { controllerNodeId: "far" });
const second = mine("home2", 490);
const remote = mine("remote", 480);

function ask(ops: any[], creeps: any[], energy: number): string | undefined {
  const graph: any = {
    roomName: "W0N0",
    rooms: { W0N0: { creeps, energyAvailable: energy, energyCapacityAvailable: 1300 } },
    relayNodes: [],
    raids: {},
    nodes: {
      home: { kind: "source", room: "W0N0" },
      home2: { kind: "source", room: "W0N0" },
      remote: { kind: "source", room: "W1N0", controllerNodeId: "far" }
    },
    spawnNode: { id: "spawn" },
    controllerNode: { id: "ctrl" }
  };
  return pickSpawn(graph, { ops } as any)!.op?.id;
}

const working = [creep(home.id, miner), creep(feed.id, hauler)];

describe("ops reserve order", () => {
  it("no reserver is saved up for while its room has no miner", () => {
    assert.equal(ask([home, feed, second, reserve, remote], working, 600), "mine:home2");
  });

  it("no reserver is bought while its room has no miner, even with the bank full", () => {
    assert.equal(ask([home, feed, second, reserve, remote], working, 1300), "mine:home2");
  });

  it("the reserver is bought once a miner works its room", () => {
    const creeps = [...working, creep(remote.id, miner)];
    assert.equal(ask([home, feed, second, reserve, remote], creeps, 1300), "reserve:far");
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { makeCrewedOp, makeOp } from "../../src/ops/kinds";
import { assignCreeps, pickSpawn } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W1N1";

function graphWith(creeps: any[]): any {
  const spawnNode: any = { id: "spawn:s", kind: "spawn", room: ROOM, bufferedEnergy: 100000, edges: {}, stores: [] };
  return {
    tick: 1,
    roomName: ROOM,
    rooms: { [ROOM]: { rcl: 8, energyAvailable: 12900, energyCapacityAvailable: 12900, creeps } },
    spawnNode,
    nodes: { [spawnNode.id]: spawnNode },
    sourceNodes: [],
    relayNodes: [],
    controllerNodes: [],
    miningRoomOf: {},
    damagedRoads: [],
    raids: {}
  };
}

const send = (): any =>
  makeOp(
    "send",
    ROOM,
    { terminalNodeId: "terminal:t", toRoom: "W5N1", amount: 1000, cost: 125, range: 4 },
    { priority: 70, replaceLead: 0 }
  );

describe("a send op takes no creep", () => {
  const saved: Record<string, any> = {};
  before(() => {
    for (const k of Object.keys(C)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = C[k];
    }
  });
  after(() => {
    for (const k of Object.keys(C)) {
      if (saved[k] === undefined) delete (global as any)[k];
      else (global as any)[k] = saved[k];
    }
  });

  it("leaves a builder whose site is done without a job", () => {
    const parts: any = { work: 5, carry: 5, move: 5 };
    const builder = {
      name: "b",
      memory: { job: "build:gone" },
      store: { energy: 0 },
      ticksToLive: 1000,
      body: Object.keys(parts).map(type => ({ type, hits: 100 })),
      getActiveBodyparts: (p: string) => parts[p] ?? 0
    };
    const moves = assignCreeps(graphWith([builder]), { ops: [send()] } as any);
    assert.deepEqual([...moves.values()], []);
  });

  it("does not hold back the lab tender", () => {
    const tender = makeCrewedOp(
      "react",
      ROOM,
      {
        spawnNodeId: "spawn:s",
        labNodeId: "lab:l",
        body: { work: 0, carry: 4, move: 2 },
        count: 1,
        walk: 5,
        goal: null,
        rate: 1
      },
      { priority: 80, replaceLead: 0 }
    );
    const pick = pickSpawn(graphWith([]), { ops: [...tender, send()], expectedMinedEt: 20 } as any);
    assert.equal(pick?.op?.kind, "react");
  });
});

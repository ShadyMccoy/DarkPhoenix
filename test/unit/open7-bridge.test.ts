/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { pickSpawn } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, MOVE, WORK } = constants;

type Body = { work?: number; carry?: number; move?: number };

function makeCreep(job: string, body: Body, ttl = 1400): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: ttl,
    room: { name: "W0N0" },
    body: parts,
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function makeOp(id: string, body: Body, target: number, extra: any = {}): any {
  return {
    id,
    kind: id.split(":")[0],
    body: { work: body.work ?? 0, carry: body.carry ?? 0, move: body.move ?? 0 },
    target,
    priority: 100,
    replaceLead: 0,
    inputs: {},
    score: { gives: [] },
    ...extra
  };
}

describe("OPEN-7: dual-source bridge cold start", () => {
  const MINER: Body = { work: 2, carry: 1, move: 1 };
  const HAULER: Body = { carry: 3, move: 3 };
  const UPGRADER: Body = { work: 2, carry: 1, move: 1 };

  function pickBridgeQueue(opts: {
    spawnBuffered?: number;
    ctrlBuffered?: number;
    ticksToDowngrade?: number;
    directCtrl?: boolean;
    upgraders?: number;
    bridges?: number;
    extraSource?: boolean;
  }): string | undefined {
    const {
      spawnBuffered = 0,
      ctrlBuffered = 0,
      ticksToDowngrade = 20000,
      directCtrl = false,
      upgraders = 1,
      bridges = 1,
      extraSource = false
    } = opts;
    const ops = [
      makeOp("mine:src:s1", MINER, 3, { priority: 500, inputs: { sourceNodeId: "src:s1", sourceRate: 10 } }),
      makeOp("haul:src:s1->spawn:W0N0", HAULER, 2, {
        priority: 400,
        inputs: { supply: { at: "src:s1" }, toNodeId: "spawn:W0N0", dist: 15 },
        score: { gives: [{ good: "energy", at: "spawn:W0N0", rate: 10 }] }
      }),
      makeOp("mine:src:s2", MINER, 3, { priority: 490, inputs: { sourceNodeId: "src:s2", sourceRate: 10 } }),
      makeOp(directCtrl ? "haul:src:s2->ctrl:c1" : "haul:src:s2->spawn:W0N0", HAULER, 2, {
        priority: 390,
        inputs: { supply: { at: "src:s2" }, toNodeId: directCtrl ? "ctrl:c1" : "spawn:W0N0", dist: 15 },
        score: { gives: [{ good: "energy", at: directCtrl ? "ctrl:c1" : "spawn:W0N0", rate: 10 }] }
      }),
      ...(extraSource
        ? [makeOp("mine:src:s3", MINER, 1, { priority: 480, inputs: { sourceNodeId: "src:s3", sourceRate: 10 } })]
        : []),
      makeOp("haul:spawn:W0N0->ctrl:c1", HAULER, 2, {
        priority: 200,
        inputs: { supply: { at: "spawn:W0N0" }, toNodeId: "ctrl:c1", dist: 15 },
        score: { gives: [{ good: "energy", at: "ctrl:c1", rate: 9.4 }] }
      }),
      makeOp("upgrade:ctrl:c1", UPGRADER, 9, {
        priority: 100,
        inputs: { supply: { at: "ctrl:c1" } },
        score: { gives: [{ good: "control", at: "ctrl:c1", rate: 18 }] }
      })
    ];
    const creeps = [
      ...Array.from({ length: 3 }, () => makeCreep("mine:src:s1", MINER)),
      ...Array.from({ length: 2 }, () => makeCreep("haul:src:s1->spawn:W0N0", HAULER)),
      ...Array.from({ length: 3 }, () => makeCreep("mine:src:s2", MINER)),
      ...Array.from({ length: 2 }, () =>
        makeCreep(directCtrl ? "haul:src:s2->ctrl:c1" : "haul:src:s2->spawn:W0N0", HAULER)
      ),
      ...Array.from({ length: bridges }, () => makeCreep("haul:spawn:W0N0->ctrl:c1", HAULER)),
      ...Array.from({ length: upgraders }, () => makeCreep("upgrade:ctrl:c1", UPGRADER))
    ];
    const graph: any = {
      roomName: "W0N0",
      rooms: { W0N0: { creeps, rcl: 1, energyAvailable: 300, energyCapacityAvailable: 300 } },
      relayNodes: [],
      nodes: {
        "src:s1": { kind: "source", room: "W0N0" },
        "src:s2": { kind: "source", room: "W0N0" },
        "src:s3": { kind: "source", room: "W0N0" },
        "spawn:W0N0": { kind: "spawn", room: "W0N0", bufferedEnergy: spawnBuffered }
      },
      spawnNode: { id: "spawn:W0N0", bufferedEnergy: spawnBuffered },
      controllerNode: { id: "ctrl:c1", bufferedEnergy: ctrlBuffered, controller: { ticksToDowngrade } }
    };
    const pick = pickSpawn(graph, { ops } as any);
    return pick?.ready ? pick.op?.id : undefined;
  }

  it("pauses extra spawn-fed upgraders when neither spawn nor controller has buffered surplus", () => {
    assert.isUndefined(
      pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 0 }),
      "must let spawn overflow so the standing bridge hauler can depart"
    );
  });

  it("still spawns the first upgrader and first bridge hauler with zero buffered energy", () => {
    assert.equal(pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 0, upgraders: 0, bridges: 1 }), "upgrade:ctrl:c1");
    assert.equal(
      pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 0, upgraders: 1, bridges: 0 }),
      "haul:spawn:W0N0->ctrl:c1"
    );
  });

  it("resumes extra bridge/upgraders once surplus buffers at spawn or controller, on downgrade risk, or with direct ctrl inflow", () => {
    assert.equal(pickBridgeQueue({ spawnBuffered: 150, ctrlBuffered: 0 }), "haul:spawn:W0N0->ctrl:c1");
    assert.equal(pickBridgeQueue({ spawnBuffered: 150, ctrlBuffered: 0, bridges: 2 }), "upgrade:ctrl:c1");
    assert.equal(pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 300 }), "upgrade:ctrl:c1");
    assert.equal(pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 0, ticksToDowngrade: 1000 }), "upgrade:ctrl:c1");
    assert.equal(pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 0, directCtrl: true }), "upgrade:ctrl:c1");
  });

  it("does not block expanding to an unstaffed source when extra upgraders are paused", () => {
    assert.equal(pickBridgeQueue({ spawnBuffered: 0, ctrlBuffered: 0, extraSource: true }), "mine:src:s3");
  });
});

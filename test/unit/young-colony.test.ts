import { assert } from "chai";
import { pickSpawn } from "../../src/ops/planner";
import { makeCrewedOp } from "../../src/ops/kinds";
import { flow } from "../../src/ops/flow";
import type { NodeGraph, Op, OpPlan } from "../../src/ops/types";

const ROOM = "W1N1";
const COLONY = "W1N2";

function graphWith(creeps: { name: string; memory: { job?: string } }[], bufferedEnergy = 0): NodeGraph {
  return {
    tick: 100,
    roomName: ROOM,
    rooms: {
      [ROOM]: { energyAvailable: 1300, energyCapacityAvailable: 1300, creeps }
    },
    spawnNode: { id: `spawn:${ROOM}`, kind: "spawn", room: ROOM, x: 25, y: 25, bufferedEnergy, edges: {} },
    controllerNode: {
      id: `ctrl:${ROOM}`,
      kind: "controller",
      room: ROOM,
      x: 25,
      y: 10,
      owned: true,
      bufferedEnergy: 0,
      controller: { level: 4, ticksToDowngrade: 20000 },
      edges: {}
    },
    sourceNodes: [],
    controllerNodes: [],
    relayNodes: [],
    nodes: {
      [`src:colony`]: { id: "src:colony", kind: "source", room: COLONY, x: 14, y: 22, edges: {} }
    },
    colony: { room: COLONY, controllerNodeId: `ctrl:${COLONY}` },
    built: { extension: 20, storage: 1 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    containerPositions: new Set(),
    spawnCount: 1
  } as unknown as NodeGraph;
}

describe("young-colony: settling builders stay in pickSpawn mustHave", () => {
  it("prioritizes settling build #2 ahead of home upgrade and non-settling build once its miner lives", () => {
    const [minerSpawn, mine] = makeCrewedOp(
      "mine",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        sourceNodeId: "src:colony",
        body: { work: 5, carry: 0, move: 5 },
        count: 1,
        walk: 40,
        sourceRate: 10
      },
      { priority: 385, replaceLead: 70 }
    );
    const [settleHands, settleBuild] = makeCrewedOp(
      "build",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        supply: flow("energy", "src:colony", 10),
        site: { id: "spawnSite", room: COLONY, x: 25, y: 25, structureType: "spawn", cost: 15000, gainEt: 0, forNodeId: "", why: "" },
        body: { work: 3, carry: 3, move: 6 },
        count: 3,
        walk: 40,
        dist: 11
      },
      { priority: 225, replaceLead: 70 }
    );
    const [homeBuildHands, homeBuild] = makeCrewedOp(
      "build",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        supply: flow("energy", `spawn:${ROOM}`, 10),
        site: { id: "extSite", room: ROOM, x: 27, y: 27, structureType: "extension", cost: 3000, gainEt: 1, forNodeId: "", why: "" },
        body: { work: 3, carry: 3, move: 6 },
        count: 1,
        walk: 5,
        dist: 5
      },
      { priority: 220, replaceLead: 20 }
    );
    const [upHands, homeUpgrade] = makeCrewedOp(
      "upgrade",
      ROOM,
      {
        spawnNodeId: `spawn:${ROOM}`,
        supply: flow("energy", `spawn:${ROOM}`, 10),
        controllerNodeId: `ctrl:${ROOM}`,
        body: { work: 5, carry: 1, move: 1 },
        count: 1,
        walk: 15,
        dist: 15,
        eachCap: 100
      },
      { priority: 100, replaceLead: 30 }
    );
    const ops: Op[] = [minerSpawn, mine, settleHands, settleBuild, homeBuildHands, homeBuild, upHands, homeUpgrade];
    const plan: OpPlan = { tick: 100, room: ROOM, ops, expectedCpEt: 5, expectedMinedEt: 10, chains: [] };
    const creeps = [
      { name: "m1", spawning: false, ticksToLive: 1500, getActiveBodyparts: (t: string) => (t === "work" ? 5 : t === "move" ? 5 : 0), memory: { job: mine.id } },
      { name: "b1", spawning: false, ticksToLive: 1500, getActiveBodyparts: (t: string) => (t === "work" ? 3 : t === "carry" ? 3 : t === "move" ? 6 : 0), memory: { job: settleBuild.id } }
    ];
    const pick = pickSpawn(graphWith(creeps, 1000), plan);
    assert.equal(pick.op?.id, settleBuild.id, `expected settling build #2 (${settleBuild.id}), got ${pick.op?.id} (${pick.rule})`);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { pickSpawn } from "../../src/ops/planner";
import type { Op, OpPlan } from "../../src/ops/contract";
import type { NodeGraph } from "../../src/ops/types";

const C = require("@screeps/common/lib/constants");

const HOME = "W1N1";

function installConstants(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Game = { time: 1000, cpu: { getUsed: () => 0 } };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeGraph(creeps: any[]): NodeGraph {
  const spawnNode: any = {
    id: `spawn:${HOME}`,
    kind: "spawn",
    room: HOME,
    x: 25,
    y: 25,
    bufferedEnergy: 50000,
    piles: [],
    stores: [],
    spawns: [{ id: "s1", spawning: null }],
    filler: true
  };
  return {
    tick: 1000,
    roomName: HOME,
    rooms: { [HOME]: { rcl: 6, energyAvailable: 2300, energyCapacityAvailable: 2300, creeps } },
    spawnNode,
    controllerNode: { id: `ctrl:${HOME}`, kind: "controller", room: HOME, bufferedEnergy: 0, controller: { level: 6, ticksToDowngrade: 100000 } },
    nodes: { [spawnNode.id]: spawnNode, "sk0:W0N1": { id: "sk0:W0N1", kind: "source", room: "W0N1", bufferedEnergy: 0 } },
    sourceNodes: [],
    controllerNodes: [],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    containerPositions: new Set(),
    hasStorage: true,
    spawnCount: 1
  } as unknown as NodeGraph;
}

const makeOp = (partial: any): Op => ({
  room: HOME,
  replaceLead: 30,
  target: 1,
  score: { gives: [], takes: [], energyEt: 0, spawnPartsEt: 0, cpuPerBody: 0.5 },
  ...partial
});

describe("FEAT HUNT-LO-AND-REACT-PRIO: waiting-hunter react tender promotion", () => {
  let restore: () => void;
  before(() => {
    restore = installConstants();
  });
  after(() => restore());

  const reactOp = makeOp({
    id: `react:lab:${HOME}`,
    kind: "react",
    priority: 80,
    body: { work: 0, carry: 4, move: 2 },
    inputs: { labNodeId: `lab:${HOME}`, goal: null, rate: 0, boost: { mineral: "UH2O", parts: 11 } }
  });
  const skMineOp = makeOp({
    id: "mine:sk0:W0N1",
    kind: "mine",
    priority: 480,
    body: { work: 7, carry: 1, move: 4 },
    inputs: { sourceNodeId: "sk0:W0N1", sourceRate: 4000 / 300 }
  });
  const primaryMineOp = makeOp({
    id: "mine:src0:W1N1",
    kind: "mine",
    priority: 500,
    body: { work: 5, carry: 1, move: 1 },
    inputs: { sourceNodeId: "src0:W1N1", sourceRate: 10 }
  });
  const waitingHunter = {
    id: "h1",
    name: "hunt_1",
    my: true,
    spawning: false,
    ticksToLive: 1400,
    memory: { role: "ops", opRoom: HOME, job: "hunt:W0N1" },
    body: [
      ...Array.from({ length: 11 }, () => ({ type: C.ATTACK, hits: 100 })),
      ...Array.from({ length: 2 }, () => ({ type: C.HEAL, hits: 100 })),
      ...Array.from({ length: 13 }, () => ({ type: C.MOVE, hits: 100 }))
    ],
    getActiveBodyparts: (t: string) => (t === C.ATTACK ? 11 : t === C.HEAL ? 2 : t === C.MOVE ? 13 : 0)
  };

  it("promotes boostTender ahead of secondary SK mine when a living unboosted hunter awaits UH2O", () => {
    const plan: OpPlan = { room: HOME, planned: 1000, ops: [reactOp, skMineOp], chains: [], expectedMinedEt: 20 };
    const decision = pickSpawn(makeGraph([waitingHunter]), plan);
    assert.equal(decision.op?.id, reactOp.id);
    assert.equal(decision.rule, "tender-for-waiting-hunter");
  });

  it("still keeps primary home mine (priority 500) ahead of waiting-hunter boostTender", () => {
    const plan: OpPlan = { room: HOME, planned: 1000, ops: [reactOp, primaryMineOp], chains: [], expectedMinedEt: 20 };
    const decision = pickSpawn(makeGraph([waitingHunter]), plan);
    assert.equal(decision.op?.id, primaryMineOp.id);
  });

  it("does not preempt secondary SK mine when no living hunt creep awaits that boost", () => {
    const plan: OpPlan = { room: HOME, planned: 1000, ops: [reactOp, skMineOp], chains: [], expectedMinedEt: 20 };
    const decision = pickSpawn(makeGraph([]), plan);
    assert.equal(decision.op?.id, skMineOp.id);
  });
});

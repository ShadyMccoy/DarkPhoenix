import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installConstants(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    market: { getAllOrders: () => [], getHistory: () => [] },
    map: {
      getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) })
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function peerGraph(myEnergy: number, theirEnergy: number): NodeGraph {
  const stor = (roomName: string, energy: number) =>
    ({
      id: `stor_${roomName}`,
      structureType: "storage",
      pos: { x: 26, y: 26, roomName },
      store: { energy, getFreeCapacity: () => Math.max(0, 1000000 - energy), getUsedCapacity: () => energy }
    }) as unknown as StructureStorage;
  const spawnNode = {
    id: "spawn:W0N0",
    kind: "spawn",
    room: "W0N0",
    x: 25,
    y: 25,
    bufferedEnergy: myEnergy,
    piles: [],
    stores: [stor("W0N0", myEnergy)],
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const ctrlNode = {
    id: "ctrl:W0N0",
    kind: "controller",
    room: "W0N0",
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    controller: { level: 6, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;
  const otherBank = {
    id: "bank:W1N0",
    kind: "bank",
    room: "W1N0",
    x: 26,
    y: 26,
    bufferedEnergy: theirEnergy,
    inflowEt: 0,
    stores: [stor("W1N0", theirEnergy)],
    edges: {}
  } as unknown as WorldNode;
  const otherCtrl = {
    id: "ctrl:W1N0",
    kind: "controller",
    room: "W1N0",
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    controller: { level: 6, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;
  spawnNode.edges[ctrlNode.id] = { dist: 15, steps: 15, roaded: true, tiles: 0 };
  ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];
  spawnNode.edges[otherBank.id] = { dist: 48, steps: 48, roaded: false, tiles: 0 };
  const s1 = {
    id: "src:W0N0:1",
    kind: "source",
    room: "W0N0",
    x: 14,
    y: 21,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    edges: {
      [spawnNode.id]: { dist: 11, steps: 11, roaded: true, tiles: 0 },
      [ctrlNode.id]: { dist: 20, steps: 20, roaded: false, tiles: 0 }
    }
  } as unknown as WorldNode;
  spawnNode.edges[s1.id] = s1.edges[spawnNode.id];
  ctrlNode.edges[s1.id] = s1.edges[ctrlNode.id];
  const creep = (name: string, job: string, work: number, carry: number, move: number) => ({
    name,
    room: { name: "W0N0" },
    body: [
      ...Array(work).fill({ type: "work", hits: 100 }),
      ...Array(carry).fill({ type: "carry", hits: 100 }),
      ...Array(move).fill({ type: "move", hits: 100 })
    ],
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => carry * 50 },
    spawning: false,
    ticksToLive: 1400,
    getActiveBodyparts: (t: string) => (t === "work" ? work : t === "carry" ? carry : t === "move" ? move : 0),
    memory: { job }
  });
  const blocked = new Set<number>();
  for (let dx = -3; dx <= 3; dx++) {
    for (let dy = -3; dy <= 3; dy++) {
      if (dx === 0 && dy === 0) continue;
      if (dx === 0 && dy === 1) continue;
      blocked.add((ctrlNode.x + dx) * 50 + (ctrlNode.y + dy));
    }
  }
  return {
    tick: 1327,
    roomName: "W0N0",
    rooms: {
      W0N0: {
        rcl: 6,
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        creeps: [creep("m1", `mine:${s1.id}`, 5, 0, 1), creep("h1", `haul:${s1.id}->spawn:W0N0`, 0, 5, 5)]
      }
    },
    spawnNode,
    controllerNode: ctrlNode,
    sourceNodes: [s1],
    miningRoomOf: { [s1.id]: "W0N0" },
    controllerNodes: [ctrlNode, otherCtrl],
    relayNodes: [],
    banks: [otherBank],
    terminalTargets: [],
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [s1.id]: s1, [otherBank.id]: otherBank, [otherCtrl.id]: otherCtrl },
    built: { extension: 40, storage: 1, tower: 2, container: 3, link: 3 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set(),
    obstaclePositions: blocked,
    roadPositions: new Set(),
    containerPositions: new Set(),
    hasStorage: true,
    spawnCount: 3
  } as unknown as NodeGraph;
}

describe("pingpong-peer-guard: equal-level rooms require >= 5000e lead to send", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    restore?.();
  });

  it("emits no send between equal RCL6 rooms at 100000 -> 100000 or 104500 -> 100000 despite high idle", () => {
    for (const mine of [100000, 104500]) {
      const plan = planRoom(peerGraph(mine, 100000));
      assert.isUndefined(
        plan.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "bank:W1N0"),
        `expected no send for RCL6 ${mine} -> 100000`
      );
    }
  });

  it("still sends from rich RCL6 500000 -> empty RCL6 0", () => {
    const plan = planRoom(peerGraph(500000, 0));
    const send = plan.ops.find(o => o.kind === "haul" && o.inputs.toNodeId === "bank:W1N0");
    assert.isOk(send, `expected send for RCL6 500000 -> 0 (chains: ${plan.chains.join(" | ")})`);
  });
});

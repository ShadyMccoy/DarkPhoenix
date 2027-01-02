import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { bankFlow } from "../../src/ops/stock";
import type { OpOf } from "../../src/ops/contract";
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
    market: {
      getAllOrders: () => [],
      getHistory: () => [],
      calcTransactionCost: (amount: number, from: string, to: string) => {
        const range = from === to ? 0 : 1;
        return Math.ceil(amount * (1 - Math.exp(-range / 30)));
      }
    },
    map: {
      getRoomLinearDistance: (from: string, to: string) => (from === to ? 0 : 1),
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

interface AidSpec {
  myRcl: number;
  myStorage: number;
  myTerm?: number;
  myProgFrac?: number;
  theirRcl?: number;
  theirStorage?: number;
  theirTerm?: number;
  theirProgFrac?: number;
  theirHasProgress?: boolean;
  dist?: number;
  withTarget?: boolean;
}

const BUDGET_FOR: Record<number, number> = { 4: 1300, 5: 1800, 6: 2300, 7: 5600, 8: 12900 };
const SPAWNS_FOR: Record<number, number> = { 4: 1, 5: 1, 6: 1, 7: 2, 8: 3 };
const EXTS_FOR: Record<number, number> = { 4: 20, 5: 30, 6: 40, 7: 50, 8: 60 };

function makeAidGraph(spec: AidSpec): NodeGraph {
  const budget = BUDGET_FOR[spec.myRcl] ?? 2300;
  const stor = (roomName: string, energy: number) =>
    ({
      id: `stor_${roomName}`,
      structureType: "storage",
      pos: { x: 26, y: 26, roomName },
      store: { energy, getFreeCapacity: () => Math.max(0, 1000000 - energy), getUsedCapacity: () => energy }
    }) as unknown as StructureStorage;
  const term = (roomName: string, energy: number) =>
    ({
      id: `term_${roomName}`,
      structureType: "terminal",
      pos: { x: 24, y: 26, roomName },
      cooldown: 0,
      store: { energy, getFreeCapacity: () => Math.max(0, 300000 - energy), getUsedCapacity: () => energy },
      send: () => 0
    }) as unknown as StructureTerminal;

  const myTotal = C.CONTROLLER_LEVELS[spec.myRcl] ?? 0;
  const myCtrlObj = {
    level: spec.myRcl,
    my: true,
    progress: Math.round(myTotal * (spec.myProgFrac ?? 0)),
    progressTotal: myTotal,
    ticksToDowngrade: 20000
  };
  const spawnNode = {
    id: "spawn:W1N1",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    bufferedEnergy: spec.myStorage,
    piles: [],
    stores: [stor("W1N1", spec.myStorage)],
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const ctrlNode = {
    id: "ctrl:W1N1",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [
      {
        id: "cont_ctrl_W1N1",
        structureType: "container",
        pos: { x: 25, y: 12, roomName: "W1N1" },
        store: { energy: 0, getFreeCapacity: () => 2000, getUsedCapacity: () => 0 }
      }
    ],
    controller: myCtrlObj,
    edges: {}
  } as unknown as WorldNode;
  spawnNode.edges[ctrlNode.id] = { dist: 15, steps: 15, roaded: true, tiles: 0 };
  ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];

  const s1 = {
    id: "src:W1N1:1",
    kind: "source",
    room: "W1N1",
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
  const s2 = {
    id: "src:W1N1:2",
    kind: "source",
    room: "W1N1",
    x: 36,
    y: 36,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    edges: {
      [spawnNode.id]: { dist: 12, steps: 12, roaded: true, tiles: 0 },
      [ctrlNode.id]: { dist: 28, steps: 28, roaded: false, tiles: 0 }
    }
  } as unknown as WorldNode;
  spawnNode.edges[s1.id] = s1.edges[spawnNode.id];
  spawnNode.edges[s2.id] = s2.edges[spawnNode.id];
  ctrlNode.edges[s1.id] = s1.edges[ctrlNode.id];
  ctrlNode.edges[s2.id] = s2.edges[ctrlNode.id];

  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode,
    [s1.id]: s1,
    [s2.id]: s2
  };
  const controllerNodes: WorldNode[] = [ctrlNode];
  const banks: WorldNode[] = [];
  const terminalTargets: WorldNode[] = [];

  let terminalNode: WorldNode | undefined;
  const myTermObj = spec.myTerm !== undefined ? term("W1N1", spec.myTerm) : undefined;
  if (myTermObj) {
    terminalNode = {
      id: "terminal:term_W1N1",
      kind: "terminal",
      room: "W1N1",
      x: 24,
      y: 26,
      bufferedEnergy: spec.myTerm,
      stores: [myTermObj],
      terminal: myTermObj,
      edges: {}
    } as unknown as WorldNode;
    spawnNode.edges[terminalNode.id] = { dist: 1, steps: 1, roaded: false, tiles: 0 };
    terminalNode.edges[spawnNode.id] = spawnNode.edges[terminalNode.id];
    nodes[terminalNode.id] = terminalNode;
  }

  if (spec.withTarget !== false && spec.theirRcl !== undefined) {
    const theirStorage = spec.theirStorage ?? 0;
    const theirTotal = C.CONTROLLER_LEVELS[spec.theirRcl] ?? 0;
    const theirCtrlObj =
      spec.theirHasProgress === false
        ? { level: spec.theirRcl, my: true, ticksToDowngrade: 20000 }
        : {
            level: spec.theirRcl,
            my: true,
            progress: Math.round(theirTotal * (spec.theirProgFrac ?? 0)),
            progressTotal: theirTotal,
            ticksToDowngrade: 20000
          };
    const otherBank = {
      id: "bank:W1N2",
      kind: "bank",
      room: "W1N2",
      x: 26,
      y: 26,
      bufferedEnergy: theirStorage,
      inflowEt: 0,
      stores: [stor("W1N2", theirStorage)],
      edges: {}
    } as unknown as WorldNode;
    const otherCtrl = {
      id: "ctrl:W1N2",
      kind: "controller",
      room: "W1N2",
      x: 25,
      y: 10,
      owned: true,
      bufferedEnergy: 0,
      controller: theirCtrlObj,
      edges: {}
    } as unknown as WorldNode;
    const dist = spec.dist ?? 50;
    spawnNode.edges[otherBank.id] = { dist, steps: dist, roaded: false, tiles: 0 };
    banks.push(otherBank);
    controllerNodes.push(otherCtrl);
    nodes[otherBank.id] = otherBank;
    nodes[otherCtrl.id] = otherCtrl;
    if (spec.theirTerm !== undefined) {
      const tObj = term("W1N2", spec.theirTerm);
      const tNode = {
        id: "terminal:term_W1N2",
        kind: "terminal",
        room: "W1N2",
        x: 24,
        y: 26,
        bufferedEnergy: spec.theirTerm,
        inflowEt: 0,
        stores: [tObj],
        terminal: tObj,
        edges: {}
      } as unknown as WorldNode;
      terminalTargets.push(tNode);
      nodes[tNode.id] = tNode;
    }
  }

  const creep = (name: string, job: string, work: number, carry: number, move: number) => ({
    name,
    room: { name: "W1N1" },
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
      if (Math.abs(dx) <= 1 && Math.abs(dy - 2) <= 1) continue;
      blocked.add((ctrlNode.x + dx) * 50 + (ctrlNode.y + dy));
    }
  }

  return {
    tick: 1500,
    roomName: "W1N1",
    rooms: {
      W1N1: {
        rcl: spec.myRcl,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps: [
          creep("m1", `mine:${s1.id}`, 5, 0, 1),
          creep("m2", `mine:${s2.id}`, 5, 0, 1),
          creep("h1", `roadHaul:${s1.id}->spawn:W1N1`, 0, 4, 2),
          creep("h2", `roadHaul:${s2.id}->spawn:W1N1`, 0, 4, 2),
          creep("f1", "fill:W1N1", 0, 6, 6)
        ]
      }
    },
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode,
    sourceNodes: [s1, s2],
    miningRoomOf: { [s1.id]: "W1N1", [s2.id]: "W1N1" },
    controllerNodes,
    relayNodes: [],
    banks,
    terminalTargets,
    nodes,
    built: {
      extension: EXTS_FOR[spec.myRcl] ?? 40,
      storage: 1,
      terminal: myTermObj ? 1 : 0,
      tower: 2,
      container: 3,
      link: spec.myRcl >= 5 ? 2 : 0
    },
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
    spawnCount: SPAWNS_FOR[spec.myRcl] ?? 1
  } as unknown as NodeGraph;
}

function landSendOf(plan: ReturnType<typeof planRoom>): OpOf<"haul"> | undefined {
  return plan.ops.find(
    (o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.supply.at === "spawn:W1N1" && o.inputs.toNodeId === "bank:W1N2"
  );
}

function termSendOf(plan: ReturnType<typeof planRoom>): OpOf<"send"> | undefined {
  return plan.ops.find((o): o is OpOf<"send"> => o.kind === "send" && o.inputs.toRoom === "W1N2");
}

describe("subtle-aid-drip: general physics-backed surplus aid", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    restore?.();
  });

  it("single-room RCL6/RCL5 has zero send and full upgrading untouched", () => {
    for (const [myRcl, myStorage] of [
      [5, 150000],
      [6, 180000],
      [7, 250000]
    ]) {
      const g = makeAidGraph({ myRcl, myStorage, withTarget: false });
      const plan = planRoom(g);
      assert.isUndefined(landSendOf(plan), "no land send with zero neighbors");
      assert.isUndefined(termSendOf(plan), "no terminal send with zero neighbors");
      assert.isTrue(plan.ops.some(o => o.kind === "upgrade"), "keeps upgrading");
      assert.isAbove(plan.expectedCpEt, 20, `single-room RCL${myRcl} upgrades strongly`);
    }
  });

  it("rcl5-nopong: near-equal 60k vs 70k (both 20%) sends zero in both directions", () => {
    const lowToHigh = planRoom(
      makeAidGraph({ myRcl: 5, myStorage: 60000, myProgFrac: 0.2, theirRcl: 5, theirStorage: 70000, theirProgFrac: 0.2 })
    );
    const highToLow = planRoom(
      makeAidGraph({ myRcl: 5, myStorage: 70000, myProgFrac: 0.2, theirRcl: 5, theirStorage: 60000, theirProgFrac: 0.2 })
    );
    assert.isUndefined(landSendOf(lowToHigh), "60k must not send to 70k");
    assert.isUndefined(landSendOf(highToLow), "70k must not send to 60k");
  });

  it("term-nopong: near-equal RCL6 200k+50k vs 215k+50k sends zero via land or terminal", () => {
    const lowToHigh = planRoom(
      makeAidGraph({ myRcl: 6, myStorage: 200000, myTerm: 50000, theirRcl: 6, theirStorage: 215000, theirTerm: 50000 })
    );
    const highToLow = planRoom(
      makeAidGraph({ myRcl: 6, myStorage: 215000, myTerm: 50000, theirRcl: 6, theirStorage: 200000, theirTerm: 50000 })
    );
    assert.isUndefined(landSendOf(lowToHigh));
    assert.isUndefined(termSendOf(lowToHigh));
    assert.isUndefined(landSendOf(highToLow));
    assert.isUndefined(termSendOf(highToLow));
  });

  it("land peer guard counts storage + terminal on both sides (planner.ts:5314 parity)", () => {
    const g1 = makeAidGraph({
      myRcl: 6,
      myStorage: 150000,
      myTerm: 0,
      theirRcl: 6,
      theirStorage: 140000,
      theirTerm: 50000,
      theirProgFrac: 0.85
    });
    assert.isUndefined(landSendOf(planRoom(g1)), "150k+0 must not land-send to 140k+50k");
    const g2 = makeAidGraph({
      myRcl: 6,
      myStorage: 500000,
      myTerm: 0,
      theirRcl: 6,
      theirStorage: 490000,
      theirTerm: 50000,
      theirHasProgress: false
    });
    assert.isUndefined(landSendOf(planRoom(g2)), "500k+0 must not land-send to 490k+50k");
  });

  it("rich RCL7/R6/R5 sends a capped subtle drip to near-milestone RCL5/RCL4 without starving donor upgrading", () => {
    const cases = [
      { label: "rcl5-aid-by-r7", myRcl: 7, myStorage: 250000, theirRcl: 5, theirStorage: 5000, theirProgFrac: 0.85 },
      { label: "rcl5-aid-by-r6", myRcl: 6, myStorage: 180000, theirRcl: 5, theirStorage: 5000, theirProgFrac: 0.85 },
      { label: "rcl5-aid-by-r5", myRcl: 5, myStorage: 150000, theirRcl: 5, theirStorage: 5000, theirProgFrac: 0.85 },
      { label: "rcl4-aid-by-r6", myRcl: 6, myStorage: 180000, theirRcl: 4, theirStorage: 5000, theirProgFrac: 0.85 }
    ];
    for (const c of cases) {
      const g = makeAidGraph(c);
      const banked = bankFlow(g);
      const plan = planRoom(g);
      const send = landSendOf(plan);
      assert.isOk(send, `${c.label}: expected subtle land send (chains: ${plan.chains.join(" | ")})`);
      const sentEt = send!.inputs.supply.rate;
      assert.isAbove(sentEt, 5, `${c.label}: drip rate should be meaningful, got ${sentEt}`);
      assert.isBelow(sentEt, banked * 0.4, `${c.label}: drip (${sentEt}) must stay subtle (<40% of bankedEt ${banked})`);
      assert.isTrue(plan.ops.some(o => o.kind === "upgrade"), `${c.label}: donor must keep upgrading`);
      assert.isAbove(plan.expectedCpEt, banked * 0.4, `${c.label}: donor keeps majority of its upgrading`);
    }
  });

  it("does not drip when donor is below floor, when equal-RCL donor is ahead, or when target is far from unlock", () => {
    const lowDonor = planRoom(
      makeAidGraph({ myRcl: 5, myStorage: 25000, myProgFrac: 0, theirRcl: 5, theirStorage: 5000, theirProgFrac: 0.85 })
    );
    assert.isUndefined(landSendOf(lowDonor), "donor at 25k floor must not drip");

    const donorAhead = planRoom(
      makeAidGraph({ myRcl: 5, myStorage: 150000, myProgFrac: 0.9, theirRcl: 5, theirStorage: 5000, theirProgFrac: 0.85 })
    );
    assert.isUndefined(landSendOf(donorAhead), "equal-RCL donor closer to unlock must not drip");

    const sameProg = planRoom(
      makeAidGraph({ myRcl: 5, myStorage: 150000, myProgFrac: 0.2, theirRcl: 5, theirStorage: 5000, theirProgFrac: 0.2 })
    );
    assert.isUndefined(landSendOf(sameProg), "equal-RCL donor at same progress must not drip");

    const farTarget = planRoom(
      makeAidGraph({ myRcl: 7, myStorage: 250000, myProgFrac: 0, theirRcl: 6, theirStorage: 5000, theirProgFrac: 0 })
    );
    assert.isUndefined(landSendOf(farTarget), "RCL6 at 0% (3.6M left) is too far for non-RCL8 land drip");
  });

  it("sends a subtle terminal drip to a near-milestone equal-RCL peer with terminals", () => {
    const g = makeAidGraph({
      myRcl: 6,
      myStorage: 180000,
      myTerm: 20000,
      myProgFrac: 0.1,
      theirRcl: 6,
      theirStorage: 5000,
      theirTerm: 0,
      theirProgFrac: 0.95
    });
    const plan = planRoom(g);
    const send = termSendOf(plan);
    assert.isOk(send, `expected subtle terminal send (chains: ${plan.chains.join(" | ")})`);
    assert.isUndefined(landSendOf(plan), "must prefer terminal over land haul");
    assert.isTrue(plan.ops.some(o => o.kind === "upgrade"), "donor keeps upgrading");
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");
const {
  CARRY,
  ERR_NO_PATH,
  LINK_CAPACITY,
  MOVE,
  RESOURCE_ENERGY,
  STRUCTURE_CONTAINER,
  STRUCTURE_STORAGE,
  STRUCTURE_TERMINAL,
  WORK
} = C;

function installGlobals(): () => void {
  const g = global as any;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = {
    time: 4500,
    cpu: { getUsed: () => 0 },
    rooms: {
      W0N0: { name: "W0N0", findExitTo: () => ERR_NO_PATH, find: () => [] }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      }),
      getRoomLinearDistance: () => 1
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeCreep(job: string, body: { work?: number; carry?: number; move?: number }): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job, arrived: true },
    spawning: false,
    ticksToLive: 1400,
    room: { name: "W0N0" },
    body: parts,
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => (body.carry ?? 0) * 50 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function join(a: WorldNode, b: WorldNode, dist: number, roaded = true): void {
  a.edges[b.id] = { to: b.id, dist, steps: dist, roaded, swampTiles: 0 };
  b.edges[a.id] = { to: a.id, dist, steps: dist, roaded, swampTiles: 0 };
}

function makeNode(
  id: string,
  kind: WorldNode["kind"],
  room: string,
  x: number,
  y: number,
  extra: Partial<WorldNode> = {}
): WorldNode {
  return { id, kind, room, x, y, spots: 3, edges: {}, bufferedEnergy: 0, ...extra };
}

function buildGraph(opts: {
  rcl: number;
  budget: number;
  withLinks: boolean;
  storageEnergy: number;
  terminalEnergy?: number;
  withSpawnLinkCap?: number;
  sourceRate?: number;
  ctrlDist?: number;
  liveUpgraders?: number;
}): NodeGraph {
  const ctrlDist = opts.ctrlDist ?? 20;
  const termE = opts.terminalEnergy ?? 0;
  const storage = {
    structureType: STRUCTURE_STORAGE,
    pos: { x: 18, y: 23, roomName: "W0N0" },
    store: {
      [RESOURCE_ENERGY]: opts.storageEnergy,
      getFreeCapacity: () => 1000000 - opts.storageEnergy,
      getUsedCapacity: () => opts.storageEnergy
    }
  } as any;
  const terminal = termE
    ? ({
        structureType: STRUCTURE_TERMINAL,
        pos: { x: 18, y: 22, roomName: "W0N0" },
        cooldown: 0,
        store: {
          [RESOURCE_ENERGY]: termE,
          getFreeCapacity: () => 300000 - termE,
          getUsedCapacity: () => termE
        }
      } as any)
    : undefined;
  const spawn = makeNode("spawn:W0N0", "spawn", "W0N0", 16, 23, {
    ...(opts.withLinks ? { link: { pos: { x: 16, y: 21, roomName: "W0N0" } } as any } : {}),
    post: { x: 17, y: 23 },
    spawns: [{ pos: { x: 16, y: 23 } } as any],
    stores: [storage],
    ...(terminal ? { terminal } : {}),
    bufferedEnergy: opts.storageEnergy
  });
  const ctrl = makeNode("ctrl:c0", "controller", "W0N0", 34, 39, {
    owned: true,
    ...(opts.withLinks ? { link: { pos: { x: 34, y: 39 - (18 - (opts.withSpawnLinkCap ?? 18)), roomName: "W0N0" } } as any } : {}),
    stores: [
      {
        structureType: STRUCTURE_CONTAINER,
        pos: { x: 34, y: 37, roomName: "W0N0" },
        store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 2000 }
      } as any
    ],
    controller: { level: opts.rcl, ticksToDowngrade: 50000 } as any
  });
  if (opts.withLinks) {
    ctrl.link = { pos: { x: 34, y: 39, roomName: "W0N0" } } as any;
  }
  const s0 = makeNode("src:s0", "source", "W0N0", 12, 23, {
    controllerNodeId: ctrl.id,
    sourceCapEt: opts.sourceRate ?? 10
  });
  join(spawn, ctrl, ctrlDist, true);
  join(s0, spawn, 4, true);
  join(s0, ctrl, ctrlDist + 4, false);

  const terminalNode = terminal
    ? makeNode("term:t0", "terminal", "W0N0", 18, 22, { terminal, bufferedEnergy: termE })
    : undefined;
  if (terminalNode) join(spawn, terminalNode, 1, true);

  const creeps: any[] = [
    makeCreep("fill:spawn:W0N0", { carry: 5, move: 5 }),
    makeCreep("haul:spawn:W0N0->spawn:W0N0", { carry: 6 }),
    makeCreep(`mine:${s0.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s0.id}->spawn:W0N0`, { carry: 3, move: 3 })
  ];
  for (let i = 0; i < (opts.liveUpgraders ?? 0); i++) {
    creeps.push(makeCreep(`upgrade:${ctrl.id}`, { work: 15, carry: 2, move: 3 }));
  }
  if (terminalNode) {
    creeps.push(makeCreep(`haul:${terminalNode.id}->spawn:W0N0`, { carry: 2, move: 2 }));
  }

  const nodes: Record<string, WorldNode> = {
    [spawn.id]: spawn,
    [ctrl.id]: ctrl,
    [s0.id]: s0
  };
  if (terminalNode) nodes[terminalNode.id] = terminalNode;

  return {
    tick: 4500,
    roomName: "W0N0",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [s0.id]: "W0N0" },
    rooms: {
      W0N0: {
        rcl: opts.rcl,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: opts.budget,
        energyCapacityAvailable: opts.budget,
        creeps
      }
    },
    nodes,
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl],
    sourceNodes: [s0],
    ...(terminalNode ? { terminalNode } : {}),
    market: { usual: () => null, bids: () => [], asks: () => [] },
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: {
      spawn: 1,
      extension: opts.rcl >= 7 ? 50 : 30,
      storage: 1,
      tower: 3,
      ...(opts.withLinks ? { link: 2 } : {}),
      ...(terminalNode ? { terminal: 1 } : {})
    },
    hasStorage: true,
    containerPositions: new Set([34 * 50 + 37]),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  } as unknown as NodeGraph;
}

describe("RCL7 link-fed saturated bridge reserves parked upgrader body cost", () => {
  let restore: () => void;

  beforeEach(() => {
    restore = installGlobals();
  });

  afterEach(() => {
    restore();
  });

  it("reserves parkedUpBodyEt from bridgeTopUp when RCL7 spawn->ctrl link is saturated without mineral mining", () => {
    const storageEnergy = 5600 + Math.ceil((63 - 10) * 1500);
    const plan = planRoom(
      buildGraph({
        rcl: 7,
        budget: 5600,
        withLinks: true,
        storageEnergy,
        ctrlDist: 20,
        liveUpgraders: 4
      })
    );
    const bridgeLink = plan.ops.find(
      (o): o is OpOf<"link"> => o.kind === "link" && o.inputs.supply.at === "spawn:W0N0" && o.inputs.toNodeId === "ctrl:c0"
    );
    const bridgeHaul = plan.ops.find(
      (o): o is OpOf<"roadHaul"> =>
        o.kind === "roadHaul" && o.inputs.supply.at === "spawn:W0N0" && o.inputs.toNodeId === "ctrl:c0"
    );
    assert.isDefined(bridgeLink, "expected spawn->ctrl bridge link");
    const linkCap = LINK_CAPACITY / 18;
    assert.closeTo(bridgeLink!.inputs.supply.rate, linkCap, 0.05, "link should stay saturated at LINK_CAPACITY/18");

    const preUpgradeBodyEt = plan.ops
      .filter(
        o =>
          o.kind === "spawn" &&
          !o.inputs.forId.startsWith("upgrade:") &&
          !o.inputs.forId.startsWith("roadHaul:spawn:W0N0->ctrl:c0")
      )
      .reduce((s, o) => s + o.score.energyEt, 0);
    const upBodyEt = plan.ops
      .filter(o => o.kind === "spawn" && o.inputs.forId.startsWith("upgrade:"))
      .reduce((s, o) => s + o.score.energyEt, 0);
    const srcInEt = 10;
    const bankedEt = (storageEnergy - 5600) / 1500;
    const unreservedLeft = srcInEt + bankedEt - preUpgradeBodyEt - linkCap;

    assert.isDefined(bridgeHaul, "expected spawn->ctrl roadHaul top-up");
    assert.isAbove(upBodyEt, 2, "expected substantial upgrader body energy cost");
    assert.isAtMost(
      bridgeHaul!.inputs.supply.rate,
      unreservedLeft - 2.0,
      `bridgeHaul supply (${bridgeHaul!.inputs.supply.rate.toFixed(
        2
      )}) should reserve upgrader bodies (${upBodyEt.toFixed(2)}) below unreserved ${unreservedLeft.toFixed(2)}`
    );
    assert.isAtMost(
      bridgeHaul!.body.carry,
      14,
      `bridgeHaul should size compactly (<=14C), got ${bridgeHaul!.body.carry}C${bridgeHaul!.body.move}M`
    );
  });

  it("stays continuous near link cap without dropping link below LINK_CAPACITY/range", () => {
    const storageEnergy = 5600 + Math.ceil((48 - 10) * 1500);
    const plan = planRoom(
      buildGraph({
        rcl: 7,
        budget: 5600,
        withLinks: true,
        storageEnergy,
        ctrlDist: 20,
        liveUpgraders: 4
      })
    );
    const bridgeLink = plan.ops.find(
      (o): o is OpOf<"link"> => o.kind === "link" && o.inputs.supply.at === "spawn:W0N0" && o.inputs.toNodeId === "ctrl:c0"
    );
    const bridgeHaul = plan.ops.find(
      (o): o is OpOf<"roadHaul"> =>
        o.kind === "roadHaul" && o.inputs.supply.at === "spawn:W0N0" && o.inputs.toNodeId === "ctrl:c0"
    );
    assert.isDefined(bridgeLink, "expected spawn->ctrl bridge link");
    assert.closeTo(
      bridgeLink!.inputs.supply.rate,
      LINK_CAPACITY / 18,
      0.05,
      "link should stay maxed at LINK_CAPACITY/18 without a discontinuous step drop"
    );
    assert.isUndefined(bridgeHaul, "small overflow below parkedUpBodyEt should not spawn a bridge top-up hauler");
  });

  it("leaves unsaturated RCL7 link-only bridge budget untouched", () => {
    const plan = planRoom(
      buildGraph({
        rcl: 7,
        budget: 5600,
        withLinks: true,
        storageEnergy: 6000,
        ctrlDist: 20
      })
    );
    const bridgeLink = plan.ops.find(
      (o): o is OpOf<"link"> => o.kind === "link" && o.inputs.supply.at === "spawn:W0N0" && o.inputs.toNodeId === "ctrl:c0"
    );
    const preUpgradeBodyEt = plan.ops
      .filter(
        o =>
          o.kind === "spawn" &&
          !o.inputs.forId.startsWith("upgrade:") &&
          !o.inputs.forId.startsWith("build:") &&
          !o.inputs.forId.startsWith("repair:")
      )
      .reduce((s, o) => s + o.score.energyEt, 0);
    const srcInEt = 10;
    const bankedEt = (6000 - 5600) / 1500;
    assert.isDefined(bridgeLink);
    assert.closeTo(bridgeLink!.inputs.supply.rate, srcInEt + bankedEt - preUpgradeBodyEt, 0.05);
  });

  it("leaves RCL5 non-mineral hauled bridge budget untouched", () => {
    const plan = planRoom(
      buildGraph({
        rcl: 5,
        budget: 1800,
        withLinks: false,
        storageEnergy: 30000,
        ctrlDist: 15,
        liveUpgraders: 2
      })
    );
    const bridgeHaul = plan.ops.find(
      (o): o is OpOf<"roadHaul"> =>
        o.kind === "roadHaul" && o.inputs.supply.at === "spawn:W0N0" && o.inputs.toNodeId === "ctrl:c0"
    );
    assert.isDefined(bridgeHaul, "expected RCL5 roadHaul bridge");
    const preUpgradeBodyEt = plan.ops
      .filter(
        o =>
          o.kind === "spawn" &&
          !o.inputs.forId.startsWith("upgrade:") &&
          !o.inputs.forId.startsWith("build:") &&
          !o.inputs.forId.startsWith("repair:") &&
          !o.inputs.forId.startsWith("roadHaul:spawn:W0N0->ctrl:c0")
      )
      .reduce((s, o) => s + o.score.energyEt, 0);
    const bankedEt = (30000 - 1800) / 1500;
    const expected = 10 + bankedEt - preUpgradeBodyEt;
    assert.closeTo(
      bridgeHaul!.inputs.supply.rate,
      expected,
      0.1,
      "RCL5 non-mineral bridge should keep full unreserved spawnResidualEt"
    );
  });
});

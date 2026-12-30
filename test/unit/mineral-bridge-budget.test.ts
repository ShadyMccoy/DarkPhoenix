/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");
const {
  CARRY,
  ERR_NO_PATH,
  MOVE,
  RESOURCE_ENERGY,
  RESOURCE_HYDROGEN,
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
      W7S25: { name: "W7S25", findExitTo: () => ERR_NO_PATH, find: () => [] }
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
    room: { name: "W7S25" },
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

function buildControlGraph(opts: { storageEnergy: number; withTerminal: boolean; withExtractor?: boolean }): NodeGraph {
  const withExtractor = opts.withExtractor ?? true;
  const storage = {
    structureType: STRUCTURE_STORAGE,
    pos: { x: 25, y: 23, roomName: "W7S25" },
    store: {
      [RESOURCE_ENERGY]: opts.storageEnergy,
      getFreeCapacity: () => 1000000 - opts.storageEnergy,
      getUsedCapacity: () => opts.storageEnergy
    }
  } as any;
  const terminal = opts.withTerminal
    ? ({
        structureType: STRUCTURE_TERMINAL,
        pos: { x: 27, y: 23, roomName: "W7S25" },
        cooldown: 0,
        store: {
          [RESOURCE_ENERGY]: 0,
          getFreeCapacity: () => 300000,
          getUsedCapacity: () => 0
        }
      } as any)
    : undefined;
  const spawn = makeNode("spawn:W7S25", "spawn", "W7S25", 25, 25, {
    link: { pos: { x: 27, y: 25, roomName: "W7S25" } } as any,
    post: { x: 26, y: 24 },
    spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 22, y: 22 } } as any],
    stores: [storage],
    ...(terminal ? { terminal } : {}),
    bufferedEnergy: opts.storageEnergy
  });
  const ctrl = makeNode("ctrl:ctrl", "controller", "W7S25", 25, 10, {
    owned: true,
    link: { pos: { x: 25, y: 12, roomName: "W7S25" } } as any,
    controller: { level: 7, ticksToDowngrade: 50000 } as any
  });
  const s0 = makeNode("src:s0", "source", "W7S25", 25, 41, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    link: { pos: { x: 23, y: 39, roomName: "W7S25" } } as any
  });
  const s1 = makeNode("src:s1", "source", "W7S25", 6, 20, {
    controllerNodeId: ctrl.id,
    sourceCapEt: 10,
    link: { pos: { x: 8, y: 18, roomName: "W7S25" } } as any,
    stores: [
      {
        structureType: STRUCTURE_CONTAINER,
        pos: { x: 7, y: 20, roomName: "W7S25" },
        store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 2000 }
      } as any
    ]
  });
  const min = makeNode("min:h0", "mineral", "W7S25", 7, 8, {
    ...(withExtractor ? { extractor: { pos: { x: 7, y: 8, roomName: "W7S25" } } as any } : {}),
    mineral: { mineralType: RESOURCE_HYDROGEN, mineralAmount: 50000, density: 3 } as any,
    mineralAmount: 50000,
    mineralStock: 0,
    bufferedMineral: 0,
    stores: [
      {
        structureType: STRUCTURE_CONTAINER,
        pos: { x: 8, y: 8, roomName: "W7S25" },
        store: { getFreeCapacity: () => 2000 }
      } as any
    ]
  });

  join(spawn, ctrl, 13, true);
  join(s0, spawn, 16, true);
  join(s0, ctrl, 30, false);
  join(s1, spawn, 19, true);
  join(s1, ctrl, 22, false);
  join(min, spawn, 19, true);

  const terminalNode = terminal ? makeNode("term:t0", "terminal", "W7S25", 27, 23, { terminal }) : undefined;
  if (terminalNode) {
    join(min, terminalNode, 19, true);
    join(spawn, terminalNode, 2, true);
  }

  const creeps: any[] = [
    makeCreep("fill:spawn:W7S25", { carry: 8, move: 8 }),
    makeCreep("haul:spawn:W7S25->spawn:W7S25", { carry: 4 }),
    makeCreep(`mine:${s0.id}`, { work: 5, carry: 1, move: 1 }),
    makeCreep(`mine:${s1.id}`, { work: 5, carry: 1, move: 1 }),
    ...(opts.withTerminal && withExtractor
      ? [
          makeCreep(`mineMineral:${min.id}`, { work: 40, move: 10 }),
          makeCreep(`haulMineral:${min.id}->term:t0`, { carry: 10, move: 10 })
        ]
      : [])
  ];

  const nodes: Record<string, WorldNode> = {
    [spawn.id]: spawn,
    [ctrl.id]: ctrl,
    [s0.id]: s0,
    [s1.id]: s1,
    [min.id]: min
  };
  if (terminalNode) nodes[terminalNode.id] = terminalNode;

  return {
    tick: 4500,
    roomName: "W7S25",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [s0.id]: "W7S25", [s1.id]: "W7S25" },
    rooms: {
      W7S25: {
        rcl: 7,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: 5600,
        energyCapacityAvailable: 5600,
        creeps
      }
    },
    nodes,
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl],
    sourceNodes: [s0, s1],
    mineralNode: min,
    ...(terminalNode ? { terminalNode } : {}),
    market: {
      usual: () => null,
      bids: () => [],
      asks: () => []
    },
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: {
      spawn: 2,
      extension: 50,
      storage: 1,
      link: 4,
      ...(withExtractor ? { extractor: 1 } : {}),
      tower: 3,
      ...(opts.withTerminal ? { terminal: 1 } : {})
    },
    hasStorage: true,
    containerPositions: new Set([7 * 50 + 20]),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  } as unknown as NodeGraph;
}

describe("mineral-scoped bridge budget reserves spawn body costs", () => {
  let restore: () => void;

  beforeEach(() => {
    restore = installGlobals();
  });

  afterEach(() => {
    restore();
  });

  it("does not bridge spawn->ctrl beyond spawn inflow minus all spawn body costs while the mineral is mined", () => {
    const plan = planRoom(buildControlGraph({ storageEnergy: 6000, withTerminal: true, withExtractor: true }));
    const mining = plan.ops.find(o => o.kind === "mineMineral" && o.target > 0);
    assert.isDefined(mining, "expected a mineral crew");
    const spawnInEt = plan.ops
      .filter(o => o.kind === "link" && o.inputs.toNodeId === "spawn:W7S25")
      .reduce((s, o) => s + o.score.gives.reduce((r, f) => r + f.rate, 0), 0);
    assert.closeTo(spawnInEt, 9.7, 0.01);
    const bridgeLink = plan.ops.find(o => o.kind === "link" && o.inputs.supply.at === "spawn:W7S25");
    const bridgeOutEt = bridgeLink ? bridgeLink.inputs.supply.rate : 0;
    const totalBodyEt = plan.ops.filter(o => o.kind === "spawn").reduce((s, o) => s + o.score.energyEt, 0);
    const bankedEt = (6000 - 5600) / 1500;
    assert.isAtMost(
      totalBodyEt + bridgeOutEt,
      spawnInEt + bankedEt + 1e-3,
      `spawn outflow ${totalBodyEt.toFixed(4)} bodies + ${bridgeOutEt.toFixed(4)} bridge > ${(
        spawnInEt + bankedEt
      ).toFixed(4)} inflow+bank`
    );
  });

  it("does not over-commit spawn energy with a mineral crew and no terminal", () => {
    const plan = planRoom(buildControlGraph({ storageEnergy: 8000, withTerminal: false, withExtractor: true }));
    const spawnInEt = plan.ops
      .filter(o => o.kind === "link" && o.inputs.toNodeId === "spawn:W7S25")
      .reduce((s, o) => s + o.score.gives.reduce((r, f) => r + f.rate, 0), 0);
    const bridgeLink = plan.ops.find(o => o.kind === "link" && o.inputs.supply.at === "spawn:W7S25");
    const bridgeOutEt = bridgeLink ? bridgeLink.inputs.supply.rate : 0;
    const totalBodyEt = plan.ops.filter(o => o.kind === "spawn").reduce((s, o) => s + o.score.energyEt, 0);
    const bankedEt = (8000 - 5600) / 1500;
    assert.isAtMost(
      totalBodyEt + bridgeOutEt,
      spawnInEt + bankedEt + 1e-3,
      `spawn outflow ${totalBodyEt.toFixed(4)} bodies + ${bridgeOutEt.toFixed(4)} bridge > ${(
        spawnInEt + bankedEt
      ).toFixed(4)} inflow+bank`
    );
  });

  it("leaves bridge budget untouched in non-mineral rooms (no extractor)", () => {
    const plan = planRoom(buildControlGraph({ storageEnergy: 6000, withTerminal: false, withExtractor: false }));
    const spawnInEt = plan.ops
      .filter(o => o.kind === "link" && o.inputs.toNodeId === "spawn:W7S25")
      .reduce((s, o) => s + o.score.gives.reduce((r, f) => r + f.rate, 0), 0);
    const preUpgradeBodyEt = plan.ops
      .filter(
        o =>
          o.kind === "spawn" &&
          !o.inputs.forId.startsWith("upgrade:") &&
          !o.inputs.forId.startsWith("build:") &&
          !o.inputs.forId.startsWith("repair:") &&
          !o.inputs.forId.startsWith("mineMineral:") &&
          !o.inputs.forId.startsWith("haulMineral:")
      )
      .reduce((s, o) => s + o.score.energyEt, 0);
    const bankedEt = (6000 - 5600) / 1500;
    const bridgeLink = plan.ops.find(o => o.kind === "link" && o.inputs.supply.at === "spawn:W7S25");
    assert.isDefined(bridgeLink, "expected spawn->ctrl bridge link");
    assert.closeTo(
      bridgeLink!.inputs.supply.rate,
      spawnInEt + bankedEt - preUpgradeBodyEt,
      0.05,
      "non-mineral room keeps full spawnResidualEt bridge budget"
    );
  });
});

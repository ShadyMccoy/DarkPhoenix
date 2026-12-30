/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installEnv(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = {
    time: 1851,
    cpu: { getUsed: () => 0 },
    rooms: {},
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

function makeCreep(
  name: string,
  job: string,
  parts: { work?: number; carry?: number; move?: number },
  ttl = 1100,
  room = "W9N0"
): any {
  const body = Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n as number }, () => ({ type, hits: 100 }))),
    []
  );
  return {
    name,
    body,
    spawning: false,
    ticksToLive: ttl,
    memory: { job, arrived: true },
    pos: { x: 25, y: 20, roomName: room },
    room: { name: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => (parts.carry ?? 0) * 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

function makeGraph(opts: {
  rcl?: number;
  storageEnergy: number;
  ctrlLinkEnergy?: number;
  siteType?: string;
  withClimbingNeighbor?: boolean;
}): NodeGraph {
  const room = "W9N0";
  const rcl = opts.rcl ?? 8;
  const siteType = opts.siteType ?? STRUCTURE_TERMINAL;
  const capacity = rcl === 8 ? 12300 : 5300;
  const storageEnergy = opts.storageEnergy;
  const ctrlLinkEnergy = opts.ctrlLinkEnergy ?? 516;
  const spawn = { name: "Spawn9", spawning: null, pos: { x: 25, y: 25, roomName: room } };
  const storage = {
    id: "stor_9",
    structureType: STRUCTURE_STORAGE,
    pos: { x: 25, y: 23, roomName: room },
    store: {
      energy: storageEnergy,
      getUsedCapacity: () => storageEnergy,
      getFreeCapacity: () => 1000000 - storageEnergy
    }
  };
  const srcLink = {
    id: "link_src9",
    structureType: STRUCTURE_LINK,
    pos: { x: 23, y: 38, roomName: room },
    store: { energy: 400, getUsedCapacity: () => 400, getFreeCapacity: () => 400 },
    cooldown: 0
  };
  const coreLink = {
    id: "link_core9",
    structureType: STRUCTURE_LINK,
    pos: { x: 27, y: 25, roomName: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 800 },
    cooldown: 0
  };
  const ctrlLink = {
    id: "link_ctrl9",
    structureType: STRUCTURE_LINK,
    pos: { x: 25, y: 12, roomName: room },
    store: {
      energy: ctrlLinkEnergy,
      getUsedCapacity: () => ctrlLinkEnergy,
      getFreeCapacity: () => 800 - ctrlLinkEnergy
    },
    cooldown: 0
  };

  const spawnNode: WorldNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    spots: 8,
    bufferedEnergy: storageEnergy,
    piles: [],
    stores: [storage] as any,
    spawns: [spawn] as any,
    link: coreLink as any,
    edges: {}
  };
  const ctrlNode: WorldNode = {
    id: "ctrl:c9",
    kind: "controller",
    room,
    x: 25,
    y: 10,
    spots: 3,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    link: ctrlLink as any,
    controller: { level: rcl, my: true, ticksToDowngrade: 180000 } as any,
    edges: {}
  };
  const srcNode: WorldNode = {
    id: "src:s9",
    kind: "source",
    room,
    x: 25,
    y: 40,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    link: srcLink as any,
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    edges: {}
  };

  spawnNode.edges[ctrlNode.id] = { to: ctrlNode.id, dist: 13, steps: 13, roaded: true, swampTiles: 0 };
  ctrlNode.edges[spawnNode.id] = { to: spawnNode.id, dist: 13, steps: 13, roaded: true, swampTiles: 0 };
  srcNode.edges[spawnNode.id] = { to: spawnNode.id, dist: 14, steps: 14, roaded: true, swampTiles: 0 };
  spawnNode.edges[srcNode.id] = { to: srcNode.id, dist: 14, steps: 14, roaded: true, swampTiles: 0 };
  srcNode.edges[ctrlNode.id] = { to: ctrlNode.id, dist: 27, steps: 27, roaded: true, swampTiles: 0 };
  ctrlNode.edges[srcNode.id] = { to: srcNode.id, dist: 27, steps: 27, roaded: true, swampTiles: 0 };

  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode,
    [srcNode.id]: srcNode
  };
  const banks: WorldNode[] = [];
  if (opts.withClimbingNeighbor) {
    const nb: WorldNode = {
      id: "bank:W8N0",
      kind: "spawn",
      room: "W8N0",
      x: 25,
      y: 25,
      spots: 4,
      bufferedEnergy: 10000,
      piles: [],
      stores: [],
      edges: {}
    };
    const nbCtrl: WorldNode = {
      id: "ctrl:c8",
      kind: "controller",
      room: "W8N0",
      x: 25,
      y: 10,
      spots: 3,
      owned: true,
      bufferedEnergy: 0,
      piles: [],
      stores: [],
      controller: { level: 7, my: true, ticksToDowngrade: 100000 } as any,
      edges: {}
    };
    spawnNode.edges[nb.id] = { to: nb.id, dist: 40, steps: 40, roaded: false, swampTiles: 0 };
    nodes[nb.id] = nb;
    nodes[nbCtrl.id] = nbCtrl;
    banks.push(nb);
  }

  const creeps = [
    makeCreep("m9", "mine:src:s9", { work: 5, carry: 1, move: 1 }, 1000),
    makeCreep("t9", `haul:${spawnNode.id}->${spawnNode.id}`, { carry: 16 }, 1200),
    makeCreep("f9", `fill:${spawnNode.id}`, { carry: 8, move: 8 }, 1200),
    makeCreep("u9", `upgrade:${ctrlNode.id}`, { work: 15, carry: 2, move: 1 }, 1050),
    makeCreep("b9", `build:${room}:27,23:${siteType}`, { work: 10, carry: 10, move: 20 }, 900)
  ];

  const openSites: any[] = [
    {
      id: "site_term",
      structureType: siteType,
      progress: siteType === STRUCTURE_SPAWN ? 5000 : 30000,
      progressTotal: siteType === STRUCTURE_SPAWN ? 15000 : 100000,
      pos: { x: 27, y: 23, roomName: room }
    }
  ];

  const rooms: NodeGraph["rooms"] = {
    [room]: {
      name: room,
      rcl,
      rclProgress: 0,
      rclProgressTotal: 1,
      energyAvailable: capacity,
      energyCapacityAvailable: capacity,
      creeps
    }
  };
  if (opts.withClimbingNeighbor) {
    rooms.W8N0 = {
      name: "W8N0",
      rcl: 7,
      rclProgress: 0,
      rclProgressTotal: 1,
      energyAvailable: 5300,
      energyCapacityAvailable: 5300,
      creeps: []
    };
  }

  return {
    tick: 1851,
    roomName: room,
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: opts.withClimbingNeighbor ? [ctrlNode, nodes["ctrl:c8"]] : [ctrlNode],
    sourceNodes: [srcNode],
    relayNodes: [],
    terminalTargets: [],
    banks,
    rooms,
    built: { extension: rcl === 8 ? 60 : 50, link: 3, storage: 1, spawn: 1, tower: rcl === 8 ? 6 : 3 },
    openSites,
    damagedRoads: [],
    damagedWalls: [],
    hostileCreeps: [],
    miningRoomOf: { [srcNode.id]: room },
    towers: [],
    unseen: [],
    sites: [],
    roadPositions: new Set<number>(),
    obstaclePositions: new Set<number>([25 * 50 + 25, 25 * 50 + 23, 27 * 50 + 25, 25 * 50 + 12]),
    occupiedPositions: new Set<number>([25 * 50 + 25, 25 * 50 + 23, 27 * 50 + 25, 25 * 50 + 12]),
    containerPositions: new Set<number>(),
    raids: {},
    hasStorage: true
  } as unknown as NodeGraph;
}

describe("stock-r8: RCL8 full-bank upgrading stays staffed alongside capex builds", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installEnv();
  });
  afterEach(() => restore());

  for (const storageEnergy of [50933, 49933]) {
    it(`keeps link:spawn->ctrl and 15 cp/t upgrade active with storage=${storageEnergy} and an open terminal site`, () => {
      const plan = planRoom(makeGraph({ storageEnergy }));
      const ctrlLink = plan.ops.find(o => o.kind === "link" && o.inputs.toNodeId === "ctrl:c9");
      const up = plan.ops.find(o => o.kind === "upgrade");
      const build = plan.ops.find(o => o.kind === "build");

      assert.exists(ctrlLink, `expected link:spawn->ctrl at storage=${storageEnergy}`);
      assert.exists(up, `expected upgrade op at storage=${storageEnergy}`);
      assert.equal(up!.kind === "upgrade" ? up!.inputs.supply.at : "", "ctrl:c9");
      assert.equal(up!.kind === "upgrade" ? up!.inputs.crew.body.work : 0, 15, "expected 15W upgrader body");
      assert.isAtLeast(plan.expectedCpEt, 13, `expected >= 13 amortized cp/t, got ${plan.expectedCpEt}`);
      assert.exists(build, "terminal build should still run with the remaining energy");
      if (build && build.kind === "build" && ctrlLink && ctrlLink.kind === "link") {
        assert.isBelow(
          build.inputs.supply.rate,
          25,
          `expected build rate to subtract upgrade wire draw, got ${build.inputs.supply.rate}`
        );
      }
    });
  }

  it("still yields upgrading when an RCL8 room has a climbing neighbor", () => {
    const plan = planRoom(makeGraph({ storageEnergy: 50933, withClimbingNeighbor: true }));
    assert.notExists(plan.ops.find(o => o.kind === "upgrade"));
    assert.exists(plan.ops.find(o => o.kind === "build"));
  });

  it("keeps buildFirst at RCL8 when the bank alone cannot sustain the 15 cp/t cap", () => {
    const plan = planRoom(makeGraph({ storageEnergy: 25000 }));
    const build = plan.ops.find(o => o.kind === "build");
    assert.exists(build);
    assert.notExists(plan.ops.find(o => o.kind === "upgrade"));
  });

  it("keeps buildFirst for an open spawn site even with a full bank at RCL8", () => {
    const plan = planRoom(makeGraph({ storageEnergy: 50933, siteType: STRUCTURE_SPAWN }));
    const build = plan.ops.find(o => o.kind === "build");
    assert.exists(build);
    assert.isAbove(
      build && build.kind === "build" ? build.inputs.supply.rate : 0,
      30,
      "spawn site should still take priority over upgrading"
    );
  });

  it("keeps buildFirst at RCL7", () => {
    const plan = planRoom(makeGraph({ rcl: 7, storageEnergy: 50933 }));
    const build = plan.ops.find(o => o.kind === "build");
    assert.exists(build);
    assert.isAbove(
      build && build.kind === "build" ? build.inputs.supply.rate : 0,
      30,
      "RCL7 should still prioritize building"
    );
  });
});

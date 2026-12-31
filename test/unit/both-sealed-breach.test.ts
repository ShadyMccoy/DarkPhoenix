/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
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
    time: 200,
    cpu: { getUsed: () => 0 },
    rooms: {},
    map: {
      getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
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

function makeGraph(ctrlWallHits: number | null, budget = 1300): NodeGraph {
  const home = "W1N1";
  const remote = "W2N1";
  const spawnNode: WorldNode = {
    id: `spawn:${home}`,
    kind: "spawn",
    room: home,
    x: 25,
    y: 25,
    spots: 8,
    spawns: [
      { id: "spawn1", name: "Spawn1", spawning: null, structureType: "spawn", pos: { x: 25, y: 25, roomName: home } } as any
    ],
    stores: [],
    piles: [],
    bufferedEnergy: budget,
    walks: {},
    edges: {}
  } as unknown as WorldNode;
  const homeCtrl: WorldNode = {
    id: `ctrl:${home}`,
    kind: "controller",
    room: home,
    x: 25,
    y: 35,
    spots: 5,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    controller: { id: "hc1", my: true, level: 4, progress: 0, progressTotal: 135000, ticksToDowngrade: 20000 } as any,
    edges: {}
  } as unknown as WorldNode;
  const remoteCtrl: WorldNode = {
    id: `ctrl:${remote}`,
    kind: "controller",
    room: remote,
    x: 20,
    y: 20,
    spots: 5,
    owned: false,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    ...(ctrlWallHits === null ? { sealed: false } : { sealed: true, wall: { x: 20, y: 21, hits: ctrlWallHits } }),
    edges: {}
  } as unknown as WorldNode;
  const remoteSrc: WorldNode = {
    id: `src:${remote}`,
    kind: "source",
    room: remote,
    x: 28,
    y: 12,
    spots: 1,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sealed: true,
    wall: { x: 28, y: 11, hits: 10000 },
    sourceCapEt: 5,
    controllerNodeId: remoteCtrl.id,
    edges: {}
  } as unknown as WorldNode;

  const edges: Record<string, Record<string, { dist: number; steps: number; roaded: boolean; tiles: number }>> = {};
  const link = (a: WorldNode, b: WorldNode, dist: number): void => {
    const e = { dist, steps: dist, roaded: false, tiles: dist };
    a.edges[b.id] = e;
    b.edges[a.id] = e;
    (edges[a.id] ??= {})[b.id] = e;
    (edges[b.id] ??= {})[a.id] = e;
    if (a.id === spawnNode.id) spawnNode.walks![b.id] = dist;
  };
  link(spawnNode, homeCtrl, 10);
  link(spawnNode, remoteSrc, 30);
  link(spawnNode, remoteCtrl, 35);

  const liveCreeps = [
    {
      name: "m_home",
      room: { name: home },
      body: [],
      spawning: false,
      ticksToLive: 1000,
      memory: { job: `mine:src:${home}` },
      getActiveBodyparts: (t: string) => (t === "work" ? 5 : 1)
    },
    {
      name: "f_home",
      room: { name: home },
      body: [],
      spawning: false,
      ticksToLive: 1000,
      memory: { job: `fill:${spawnNode.id}` },
      getActiveBodyparts: (t: string) => (t === "carry" ? 2 : 2)
    }
  ];
  const homeRoom = {
    name: home,
    rcl: 4,
    energyAvailable: budget,
    energyCapacityAvailable: budget,
    spawnCount: 1,
    spawns: spawnNode.spawns,
    creeps: liveCreeps,
    controller: homeCtrl.controller,
    find: () => [],
    sources: [],
    structures: []
  };
  (global as any).Game.rooms[home] = homeRoom;

  return {
    tick: 200,
    roomName: home,
    spawnNode,
    controllerNode: homeCtrl,
    nodes: {
      [spawnNode.id]: spawnNode,
      [homeCtrl.id]: homeCtrl,
      [remoteCtrl.id]: remoteCtrl,
      [remoteSrc.id]: remoteSrc
    },
    edges,
    rooms: { [home]: homeRoom as any },
    spawnNodes: [spawnNode],
    sourceNodes: [remoteSrc],
    controllerNodes: [homeCtrl, remoteCtrl],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    storageNodes: [],
    linkNodes: [],
    labNodes: [],
    towerNodes: [],
    mineralNodes: [],
    hostileNodes: [],
    siteNodes: [],
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    built: { spawn: 1, extension: 20 },
    hasStorage: false,
    roadPositions: new Set(),
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    miningRoomOf: { [remoteSrc.id]: home },
    reserved: {},
    mineral: undefined,
    dens: undefined
  } as unknown as NodeGraph;
}

describe("both-sealed breaker body sizing", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installConstants();
  });
  afterEach(() => {
    restore();
  });

  function srcBreachBody(ctrlWallHits: number | null) {
    const plan = planRoom(makeGraph(ctrlWallHits), undefined);
    const breach = plan.ops.find((o): o is OpOf<"breach"> => o.kind === "breach" && o.inputs.nodeId === "src:W2N1");
    if (!breach) return undefined;
    const spawn = plan.ops.find((o): o is OpOf<"spawn"> => o.kind === "spawn" && o.inputs.forId === breach.id);
    return spawn?.inputs.body;
  }

  it("sizes source breaker for the full 10/t miner when the remote controller wall is breakable", () => {
    const body = srcBreachBody(10000);
    assert.isDefined(body);
    assert.isAtLeast(body!.work, 5);
  });

  it("keeps source breaker sized for unreserved 5/t when the remote controller wall is unbreakable", () => {
    const body = srcBreachBody(50000000);
    assert.isDefined(body);
    assert.equal(body!.work, 3);
  });

  it("sizes source breaker for the full 10/t miner when the remote controller is unsealed", () => {
    const body = srcBreachBody(null);
    assert.isDefined(body);
    assert.isAtLeast(body!.work, 5);
  });
});

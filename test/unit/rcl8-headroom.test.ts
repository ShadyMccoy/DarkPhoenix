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
    time: 44015,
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
  ttl = 1400,
  room = "W1N1"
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
    memory: { job },
    pos: { x: 25, y: 20, roomName: room },
    room: { name: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => (parts.carry ?? 0) * 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

function makeRcl8LinkAndBridgeGraph(): NodeGraph {
  const room = "W1N1";
  const storageEnergy = 50000;
  const spawns = [0, 1, 2].map(i => ({
    name: `Spawn${i}`,
    spawning: null,
    pos: { x: 25 + i, y: 25, roomName: room }
  }));
  const spawnStores: any[] = [
    {
      id: "stor_spawn",
      structureType: STRUCTURE_STORAGE,
      pos: { x: 25, y: 24, roomName: room },
      store: {
        energy: storageEnergy,
        getUsedCapacity: () => storageEnergy,
        getFreeCapacity: () => 1000000 - storageEnergy
      }
    }
  ];
  const src0Link = {
    id: "link_src0",
    structureType: STRUCTURE_LINK,
    pos: { x: 10, y: 35, roomName: room },
    store: { energy: 800, getUsedCapacity: () => 800, getFreeCapacity: () => 0 },
    cooldown: 0
  };
  const ctrlLink = {
    id: "link_ctrl",
    structureType: STRUCTURE_LINK,
    pos: { x: 25, y: 11, roomName: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 800 },
    cooldown: 0
  };
  const ctrlContainer = {
    id: "cont_ctrl",
    structureType: STRUCTURE_CONTAINER,
    pos: { x: 25, y: 12, roomName: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 2000 }
  };

  const blocked = new Set<number>();
  for (let dx = -3; dx <= 3; dx++) {
    for (let dy = -3; dy <= 3; dy++) {
      const x = 25 + dx;
      const y = 10 + dy;
      if (x === 25 && y === 10) continue;
      if (x === 24 && y === 11) continue;
      if (x === 26 && y === 11) continue;
      blocked.add(x * 50 + y);
    }
  }

  const src0: WorldNode = {
    id: `src0:${room}`,
    kind: "source",
    room,
    x: 10,
    y: 35,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    link: src0Link,
    sourceCapEt: 10,
    edges: {
      [`spawn:${room}`]: { dist: 20, steps: 20, tiles: 20, swampTiles: 0 },
      [`ctrl:${room}`]: { dist: 30, steps: 30, tiles: 30, swampTiles: 0 }
    }
  } as unknown as WorldNode;

  const src1: WorldNode = {
    id: `src1:${room}`,
    kind: "source",
    room,
    x: 40,
    y: 35,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sourceCapEt: 10,
    edges: {
      [`spawn:${room}`]: { dist: 12, steps: 12, tiles: 12, swampTiles: 0 },
      [`ctrl:${room}`]: { dist: 35, steps: 35, tiles: 35, swampTiles: 0 }
    }
  } as unknown as WorldNode;

  const spawnNode: WorldNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    bufferedEnergy: storageEnergy,
    piles: [],
    stores: spawnStores,
    inflowEt: 0,
    edges: {
      [`ctrl:${room}`]: { dist: 9, steps: 9, tiles: 9, swampTiles: 0 },
      [src0.id]: { dist: 20, steps: 20, tiles: 20, swampTiles: 0 },
      [src1.id]: { dist: 12, steps: 12, tiles: 12, swampTiles: 0 }
    },
    spawns,
    walks: Object.fromEntries(spawns.map(s => [s.name, { [`ctrl:${room}`]: 9, [src0.id]: 20, [src1.id]: 12 }]))
  } as unknown as WorldNode;

  const ctrlNode: WorldNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 10,
    bufferedEnergy: 0,
    piles: [],
    stores: [ctrlContainer],
    link: ctrlLink,
    inflowEt: 0,
    edges: {
      [`spawn:${room}`]: { dist: 9, steps: 9, tiles: 9, swampTiles: 0 },
      [src0.id]: { dist: 30, steps: 30, tiles: 30, swampTiles: 0 },
      [src1.id]: { dist: 35, steps: 35, tiles: 35, swampTiles: 0 }
    },
    controller: { id: "ctrl_id", level: 8, progress: 0, progressTotal: 0, ticksToDowngrade: 20000 }
  } as unknown as WorldNode;

  const creeps: any[] = [
    makeCreep("f0", `fill:spawn:${room}`, { carry: 8, move: 8 }),
    makeCreep("m0", `mine:${src0.id}`, { work: 5, move: 3 }),
    makeCreep("m1", `mine:${src1.id}`, { work: 5, move: 3 }),
    makeCreep("h1", `haul:${src1.id}->spawn:${room}`, { carry: 6, move: 3 }),
    makeCreep("hb", `haul:spawn:${room}->${ctrlNode.id}`, { carry: 6, move: 3 }),
    makeCreep("u0", `upgrade:${ctrlNode.id}`, { work: 15, carry: 2, move: 1 })
  ];

  return {
    tick: 44015,
    roomName: room,
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [src0.id]: src0,
      [src1.id]: src1
    },
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [src0, src1],
    relayNodes: [],
    damagedRoads: [],
    openSites: [],
    raids: {},
    miningRoomOf: { [src0.id]: room, [src1.id]: room },
    hasStorage: true,
    built: { extension: 60, storage: 1, spawn: 3, link: 2 },
    towers: [],
    unseen: [],
    occupiedPositions: new Set<number>(),
    obstaclePositions: blocked,
    containerPositions: new Set<number>(),
    roadPositions: new Set<number>(),
    sites: [],
    rooms: {
      [room]: {
        name: room,
        rcl: 8,
        creeps,
        energyAvailable: 12900,
        energyCapacityAvailable: 12900,
        storageEnergy
      }
    }
  } as unknown as NodeGraph;
}

describe("RCL8 single-upgrader bridge flow cap", () => {
  let restore: () => void;

  before(() => {
    restore = installEnv();
  });

  after(() => {
    restore();
  });

  it("keeps full 15W upgrader and >= 13 cp/t when upCap=1 supplements direct source link flow", () => {
    const graph = makeRcl8LinkAndBridgeGraph();
    const plan = planRoom(graph);
    const up = plan.ops.find(o => o.kind === "upgrade");
    assert.exists(up);
    assert.equal(up!.target, 1);
    assert.equal(up!.inputs.crew.body.work, 15, `expected 15W upgrader, got ${up!.inputs.crew.body.work}W`);
    assert.isAtLeast(up!.score.gives[0].rate, 13, `expected >= 13 cp/t, got ${up!.score.gives[0].rate.toFixed(3)}`);
  });
});

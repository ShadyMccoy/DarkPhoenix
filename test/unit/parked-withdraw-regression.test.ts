/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";
import { runUpgrading } from "../../src/ops/ops";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const W8S26_TERRAIN: string = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../fixtures/real-rooms/shard0-W8S26.json"), "utf8")
).terrain;

function installConstants(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = {
    Game: g.Game,
    Memory: g.Memory,
    RoomPosition: g.RoomPosition
  };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.RoomPosition = class MockRoomPosition {
    public x: number;
    public y: number;
    public roomName: string;
    public constructor(x: number, y: number, roomName: string) {
      this.x = x;
      this.y = y;
      this.roomName = roomName;
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeRoom(
  name: string,
  state: {
    terrainStr?: string;
    structures?: { x: number; y: number; structureType: string }[];
    creeps?: { id: string; x: number; y: number; work?: number; move?: number }[];
  }
) {
  const terrain = state.terrainStr
    ? {
        get: (x: number, y: number) => {
          const ch = state.terrainStr![y * 50 + x];
          return ch === "1" ? 1 : ch === "2" ? 2 : 0;
        }
      }
    : {
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      };
  const room = {
    name,
    lookForAt: (look: string, x: number, y: number) => {
      if (look === "structure") return (state.structures ?? []).filter(s => s.x === x && s.y === y);
      if (look === "constructionSite") return [];
      if (look === "creep") {
        return (state.creeps ?? [])
          .filter(c => c.x === x && c.y === y)
          .map(c => ({
            id: c.id,
            my: true,
            spawning: false,
            getActiveBodyparts: (p: string) => (p === "work" ? c.work ?? 1 : p === "move" ? c.move ?? 1 : 0)
          }));
      }
      return [];
    }
  };
  return { room, terrain };
}

function makeExecCreep(
  room: unknown,
  roomName: string,
  opts: {
    id?: string;
    x: number;
    y: number;
    work?: number;
    carry?: number;
    move?: number;
    energy?: number;
    memory?: Record<string, unknown>;
  }
) {
  const work = opts.work ?? 11;
  const carry = opts.carry ?? 1;
  const move = opts.move ?? 1;
  const cap = carry * 50;
  const energy = opts.energy ?? 0;
  const calls: {
    moveTo?: { x: number; y: number; roomName: string };
    withdraw?: string[];
    pickup?: string[];
    upgrade?: number;
  } = {};
  const store = Object.assign({ getFreeCapacity: () => cap - energy, getCapacity: () => cap }, { energy });
  const creep = {
    id: opts.id ?? "up2",
    my: true,
    spawning: false,
    room,
    pos: { x: opts.x, y: opts.y, roomName },
    memory: opts.memory ?? {},
    store,
    ticksToLive: 1400,
    getActiveBodyparts: (part: string) => (part === "work" ? work : part === "move" ? move : carry),
    moveTo: (target: { x?: number; y?: number; roomName?: string; pos?: { x: number; y: number; roomName: string } }) => {
      const p = target.pos ?? (target as { x: number; y: number; roomName: string });
      calls.moveTo = { x: p.x, y: p.y, roomName: p.roomName };
      return 0;
    },
    withdraw: (target: { id?: string }) => {
      calls.withdraw = [...(calls.withdraw ?? []), target.id ?? "unknown"];
      return 0;
    },
    pickup: (target: { id?: string }) => {
      calls.pickup = [...(calls.pickup ?? []), target.id ?? "unknown"];
      return 0;
    },
    upgradeController: () => {
      calls.upgrade = (calls.upgrade ?? 0) + 1;
      return 0;
    }
  };
  return { creep: creep as unknown as Creep, calls };
}

function makePlanCreep(
  name: string,
  job: string,
  parts: { work?: number; carry?: number; move?: number },
  ttl = 1400,
  room = "W8S26"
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
    pos: { x: 13, y: 24, roomName: room },
    room: { name: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => (parts.carry ?? 0) * 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

function makeContainer(x: number, y: number, roomName: string, energy: number, id = "cc0"): StructureContainer {
  return {
    id: id as Id<StructureContainer>,
    structureType: "container",
    pos: { x, y, roomName } as RoomPosition,
    store: Object.assign(
      { getFreeCapacity: () => 2000 - energy, getCapacity: () => 2000, getUsedCapacity: () => energy },
      { energy }
    )
  } as unknown as StructureContainer;
}

function makeW8S26Graph(opts: {
  budget?: number;
  storageEnergy?: number;
  ccEnergy?: number;
  withContainer?: boolean;
  ctrlDist?: number;
}): NodeGraph {
  const room = "W8S26";
  const budget = opts.budget ?? 300;
  const storageEnergy = opts.storageEnergy ?? 50000;
  const ccEnergy = opts.ccEnergy ?? 1500;
  const ctrlDist = opts.ctrlDist ?? 7;
  const withContainer = opts.withContainer ?? true;
  const spawnStores: any[] =
    storageEnergy > 0
      ? [
          {
            id: "stor0",
            structureType: STRUCTURE_STORAGE,
            pos: { x: 13, y: 24, roomName: room },
            store: {
              energy: storageEnergy,
              getUsedCapacity: () => storageEnergy,
              getFreeCapacity: () => 1000000 - storageEnergy
            }
          }
        ]
      : [];
  const spawnNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 13,
    y: 26,
    bufferedEnergy: storageEnergy,
    piles: [],
    stores: spawnStores,
    inflowEt: 0,
    edges: {
      "ctrl:ctrl0": { dist: ctrlDist, steps: ctrlDist, tiles: ctrlDist, swampTiles: 0 },
      "src:src0": { dist: 6, steps: 6, tiles: 6, swampTiles: 0 },
      "src:src1": { dist: 33, steps: 33, tiles: 33, swampTiles: 0 }
    },
    spawns: [{ name: "Spawn1", spawning: null, pos: { x: 13, y: 26, roomName: room } }],
    walks: { Spawn1: { "ctrl:ctrl0": ctrlDist, "src:src0": 6, "src:src1": 33 } }
  } as unknown as WorldNode;
  const ctrlNode = {
    id: "ctrl:ctrl0",
    kind: "controller",
    room,
    x: 9,
    y: 16,
    bufferedEnergy: withContainer ? ccEnergy : 0,
    piles: [],
    stores: withContainer ? [makeContainer(6, 19, room, ccEnergy)] : [],
    inflowEt: 0,
    edges: {
      [`spawn:${room}`]: { dist: ctrlDist, steps: ctrlDist, tiles: ctrlDist, swampTiles: 0 },
      "src:src0": { dist: 39, steps: 39, tiles: 39, swampTiles: 0 },
      "src:src1": { dist: 45, steps: 45, tiles: 45, swampTiles: 0 }
    },
    controller: { id: "ctrl0", level: 4, progress: 0, progressTotal: 135000, ticksToDowngrade: 20000 }
  } as unknown as WorldNode;
  const src0 = {
    id: "src:src0",
    kind: "source",
    room,
    x: 39,
    y: 30,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    edges: {
      [`spawn:${room}`]: { dist: 6, steps: 6, tiles: 6, swampTiles: 0 },
      "ctrl:ctrl0": { dist: 39, steps: 39, tiles: 39, swampTiles: 0 }
    }
  } as unknown as WorldNode;
  const src1 = {
    id: "src:src1",
    kind: "source",
    room,
    x: 9,
    y: 33,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    edges: {
      [`spawn:${room}`]: { dist: 33, steps: 33, tiles: 33, swampTiles: 0 },
      "ctrl:ctrl0": { dist: 45, steps: 45, tiles: 45, swampTiles: 0 }
    }
  } as unknown as WorldNode;
  const creeps = [
    makePlanCreep("m0", "mine:src:src0", { work: 5, carry: 1, move: 1 }),
    makePlanCreep("h0", `haul:src:src0->spawn:${room}`, { carry: 3, move: 3 }),
    makePlanCreep("m1", "mine:src:src1", { work: 5, carry: 1, move: 1 }),
    makePlanCreep("h1", `haul:src:src1->spawn:${room}`, { carry: 8, move: 8 }),
    makePlanCreep("bh0", `roadHaul:spawn:${room}->ctrl:ctrl0`, { carry: 16, move: 8 }),
    makePlanCreep("up1", "upgrade:ctrl:ctrl0", { work: 11, carry: 1, move: 1 }),
    makePlanCreep("up2", "upgrade:ctrl:ctrl0", { work: 11, carry: 1, move: 1 }),
    makePlanCreep("up3", "upgrade:ctrl:ctrl0", { work: 11, carry: 1, move: 1 })
  ];
  return {
    tick: 26,
    roomName: room,
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [src0.id]: src0, [src1.id]: src1 },
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [src0, src1],
    relayNodes: [],
    damagedRoads: [],
    openSites: [],
    raids: {},
    miningRoomOf: { [src0.id]: room, [src1.id]: room },
    hasStorage: storageEnergy > 0,
    built: { extension: 0, storage: storageEnergy > 0 ? 1 : 0, spawn: 1 },
    towers: [],
    unseen: [],
    occupiedPositions: new Set<number>(),
    obstaclePositions: new Set<number>(),
    containerPositions: new Set<number>(withContainer ? [6 * 50 + 19] : []),
    roadPositions: new Set<number>(),
    sites: [],
    rooms: {
      [room]: {
        name: room,
        rcl: 4,
        creeps,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        storageEnergy
      }
    }
  } as unknown as NodeGraph;
}

describe("FIX-PARKED-WITHDRAW-REGRESSION", () => {
  let restore: () => void;

  beforeEach(() => {
    restore = installConstants();
  });

  afterEach(() => {
    restore();
  });

  describe("runUpgrading with stocked controllerNode when supplyNode switches to spawnNode", () => {
    function setup(opts: { ccEnergy?: number; linkEnergy?: number; pileEnergy?: number }) {
      const roomName = "W8S26";
      const structures = [
        { x: 8, y: 18, structureType: "road" },
        { x: 8, y: 19, structureType: "road" }
      ];
      if (opts.ccEnergy !== undefined) structures.push({ x: 6, y: 19, structureType: "container" });
      if (opts.linkEnergy !== undefined) structures.push({ x: 6, y: 19, structureType: "link" });
      const { room, terrain } = makeRoom(roomName, {
        terrainStr: W8S26_TERRAIN,
        structures,
        creeps: [{ id: "up1", x: 7, y: 18, work: 11, move: 1 }]
      });
      (global as any).Game = { time: 26, cpu: { getUsed: () => 0 }, map: { getRoomTerrain: () => terrain } };
      const stores = opts.ccEnergy !== undefined ? [makeContainer(6, 19, roomName, opts.ccEnergy)] : [];
      const link =
        opts.linkEnergy !== undefined
          ? ({
              id: "lk0" as Id<StructureLink>,
              structureType: "link",
              pos: { x: 6, y: 19, roomName } as RoomPosition,
              store: Object.assign({ getFreeCapacity: () => 800 - opts.linkEnergy!, getCapacity: () => 800 }, { energy: opts.linkEnergy })
            } as unknown as StructureLink)
          : undefined;
      const piles =
        opts.pileEnergy !== undefined
          ? ([
              {
                id: "pile0" as Id<Resource<RESOURCE_ENERGY>>,
                resourceType: "energy",
                amount: opts.pileEnergy,
                pos: { x: 6, y: 19, roomName } as RoomPosition
              }
            ] as unknown as Resource<RESOURCE_ENERGY>[])
          : [];
      const ctrlNode: WorldNode = {
        id: "ctrl:ctrl0",
        kind: "controller",
        room: roomName,
        x: 9,
        y: 16,
        spots: 3,
        edges: {},
        bufferedEnergy: (opts.ccEnergy ?? 0) + (opts.linkEnergy ?? 0) + (opts.pileEnergy ?? 0),
        owned: true,
        controller: { id: "ctrl0", level: 4, my: true, pos: { x: 9, y: 16, roomName } } as unknown as StructureController,
        stores,
        link,
        piles
      };
      const spawnNode: WorldNode = {
        id: `spawn:${roomName}`,
        kind: "spawn",
        room: roomName,
        x: 13,
        y: 26,
        spots: 8,
        edges: {},
        bufferedEnergy: 50000,
        stores: [makeContainer(13, 24, roomName, 50000, "stor0")]
      };
      return { room, roomName, ctrlNode, spawnNode };
    }

    it("keeps a heavy upgrader parked at (7,19) withdrawing from stocked cc0 instead of crawling to spawnNode", () => {
      const { room, roomName, ctrlNode, spawnNode } = setup({ ccEnergy: 1500 });
      const up2 = makeExecCreep(room, roomName, { x: 7, y: 19, work: 11, carry: 1, move: 1, energy: 0 });
      runUpgrading(spawnNode, ctrlNode, up2.creep);

      assert.isUndefined(up2.calls.moveTo);
      assert.deepEqual(up2.calls.withdraw, ["cc0"]);
    });

    it("steers heavy upgraders at range 4 and arriving onto open park tile (7,19) when cc0 is stocked", () => {
      const { room, roomName, ctrlNode, spawnNode } = setup({ ccEnergy: 1500 });
      const up2 = makeExecCreep(room, roomName, { x: 7, y: 20, work: 11, carry: 1, move: 1, energy: 50, memory: { d: true } });
      runUpgrading(spawnNode, ctrlNode, up2.creep);
      assert.deepEqual(up2.calls.moveTo, { x: 7, y: 19, roomName });

      const up3 = makeExecCreep(room, roomName, { x: 8, y: 21, work: 11, carry: 1, move: 1, energy: 0 });
      runUpgrading(spawnNode, ctrlNode, up3.creep);
      assert.deepEqual(up3.calls.moveTo, { x: 7, y: 19, roomName });
    });

    it("keeps a heavy upgrader drawing locally from a stocked controller link or pile when supply switches to spawnNode", () => {
      const linked = setup({ linkEnergy: 400 });
      const uLink = makeExecCreep(linked.room, linked.roomName, { x: 7, y: 19, work: 11, carry: 1, move: 1, energy: 0 });
      runUpgrading(linked.spawnNode, linked.ctrlNode, uLink.creep);
      assert.isUndefined(uLink.calls.moveTo);
      assert.deepEqual(uLink.calls.withdraw, ["lk0"]);

      const piled = setup({ pileEnergy: 200 });
      const uPile = makeExecCreep(piled.room, piled.roomName, { x: 7, y: 19, work: 11, carry: 1, move: 1, energy: 0 });
      runUpgrading(piled.spawnNode, piled.ctrlNode, uPile.creep);
      assert.isUndefined(uPile.calls.moveTo);
      assert.deepEqual(uPile.calls.pickup, ["pile0"]);
    });

    it("lets a non-heavy upgrader adjacent to stocked cc0 withdraw locally, while non-adjacent goes to spawnNode", () => {
      const { room, roomName, ctrlNode, spawnNode } = setup({ ccEnergy: 1500 });
      const adj = makeExecCreep(room, roomName, { x: 7, y: 19, work: 2, carry: 1, move: 1, energy: 0 });
      runUpgrading(spawnNode, ctrlNode, adj.creep);
      assert.isUndefined(adj.calls.moveTo);
      assert.deepEqual(adj.calls.withdraw, ["cc0"]);

      const away = makeExecCreep(room, roomName, { x: 8, y: 19, work: 2, carry: 1, move: 1, energy: 0 });
      runUpgrading(spawnNode, ctrlNode, away.creep);
      assert.deepEqual(away.calls.moveTo, { x: 13, y: 24, roomName });
    });

    it("still spends partial carried energy at range <= 3 without moving when cc0 is empty and supply switches to spawnNode", () => {
      const { room, roomName, ctrlNode, spawnNode } = setup({ ccEnergy: 0 });
      const atCtrl = makeExecCreep(room, roomName, { x: 7, y: 19, work: 11, carry: 1, move: 1, energy: 22 });
      const rep = runUpgrading(spawnNode, ctrlNode, atCtrl.creep);

      assert.isUndefined(atCtrl.calls.moveTo);
      assert.equal(atCtrl.calls.upgrade, 1);
      assert.equal(rep.gave[0].amount, 11);
    });
  });

  describe("planRoom keeps parked bridge over direct walking swarm on W8S26 corner container", () => {
    beforeEach(() => {
      const terrain = {
        get: (x: number, y: number) => {
          const ch = W8S26_TERRAIN[y * 50 + x];
          return ch === "1" ? 1 : ch === "2" ? 2 : 0;
        }
      };
      (global as any).Game = { time: 26, cpu: { getUsed: () => 0 }, map: { getRoomTerrain: () => terrain } };
    });

    it("selects parked bridge over 20x direct walking upgraders at budget=300 with stocked corner cc0", () => {
      const plan = planRoom(makeW8S26Graph({ budget: 300, storageEnergy: 50000, ccEnergy: 1500 }));
      const up = plan.ops.find(o => o.kind === "upgrade");
      assert.exists(up);
      assert.equal(up!.inputs.supply.at, "ctrl:ctrl0");
      assert.equal(up!.inputs.dist, 0);
      assert.isAtMost(up!.target, 8);
    });

    it("keeps direct walking upgraders when controller has no container or link", () => {
      const plan = planRoom(makeW8S26Graph({ budget: 300, storageEnergy: 50000, withContainer: false }));
      const up = plan.ops.find(o => o.kind === "upgrade");
      assert.exists(up);
      assert.isAbove(up!.target, 8);
    });
  });
});

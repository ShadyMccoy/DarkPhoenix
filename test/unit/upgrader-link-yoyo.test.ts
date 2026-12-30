import { assert } from "chai";
import { runUpgrading } from "../../src/ops/ops";
import { WorldNode } from "../../src/ops/types";

interface MockTileState {
  walls?: [number, number][];
  swamps?: [number, number][];
  structures?: { x: number; y: number; structureType: string }[];
  creeps?: { id: string; x: number; y: number; my?: boolean; spawning?: boolean; work?: number; move?: number }[];
}

function makeRoom(name: string, state: MockTileState) {
  const wallSet = new Set((state.walls ?? []).map(([x, y]) => `${x},${y}`));
  const swampSet = new Set((state.swamps ?? []).map(([x, y]) => `${x},${y}`));
  const terrain = {
    get: (x: number, y: number) => (wallSet.has(`${x},${y}`) ? 1 : swampSet.has(`${x},${y}`) ? 2 : 0)
  };
  const room = {
    name,
    lookForAt: (look: string, x: number, y: number) => {
      if (look === "structure") {
        return (state.structures ?? []).filter(s => s.x === x && s.y === y);
      }
      if (look === "constructionSite") return [];
      if (look === "creep") {
        return (state.creeps ?? [])
          .filter(c => c.x === x && c.y === y)
          .map(c => ({
            id: c.id,
            my: c.my ?? true,
            spawning: c.spawning ?? false,
            getActiveBodyparts: (p: string) => (p === "work" ? c.work ?? 1 : p === "move" ? c.move ?? 1 : 0)
          }));
      }
      return [];
    }
  };
  return { room, terrain };
}

function makeCreep(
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
  const work = opts.work ?? 15;
  const carry = opts.carry ?? 2;
  const cap = carry * 50;
  const energy = opts.energy ?? 0;
  const calls: {
    moveTo?: { x: number; y: number; roomName: string };
    withdraw?: string[];
    pickup?: string[];
    upgrade?: number;
  } = {};
  const store = Object.assign(
    {
      getFreeCapacity: () => cap - energy,
      getCapacity: () => cap
    },
    { energy }
  );
  const creep = {
    id: opts.id ?? "up_self",
    my: true,
    spawning: false,
    room,
    pos: { x: opts.x, y: opts.y, roomName },
    memory: opts.memory ?? { d: true },
    store,
    ticksToLive: 1200,
    getActiveBodyparts: (part: string) => (part === "work" ? work : part === "move" ? opts.move ?? 3 : carry),
    moveTo: (target: { x?: number; y?: number; roomName?: string; pos?: { x: number; y: number; roomName: string } }) => {
      const p = target.pos ?? (target as { x: number; y: number; roomName: string });
      calls.moveTo = { x: p.x, y: p.y, roomName: p.roomName };
      return 0;
    },
    withdraw: (target: { id?: string }) => {
      calls.withdraw = calls.withdraw ?? [];
      calls.withdraw.push(target.id ?? "unknown");
      return 0;
    },
    pickup: (target: { id?: string }) => {
      calls.pickup = calls.pickup ?? [];
      calls.pickup.push(target.id ?? "unknown");
      return 0;
    },
    upgradeController: () => {
      calls.upgrade = (calls.upgrade ?? 0) + 1;
      return 0;
    }
  };
  return { creep: creep as unknown as Creep, calls };
}

function makeLink(x: number, y: number, roomName: string, energy: number): StructureLink {
  return {
    id: "ctrl_link" as Id<StructureLink>,
    structureType: "link",
    pos: { x, y, roomName } as RoomPosition,
    store: Object.assign({ getFreeCapacity: () => 800 - energy, getCapacity: () => 800 }, { energy })
  } as unknown as StructureLink;
}

function makeContainer(x: number, y: number, roomName: string, energy: number): StructureContainer {
  return {
    id: "ctrl_cont" as Id<StructureContainer>,
    structureType: "container",
    pos: { x, y, roomName } as RoomPosition,
    store: Object.assign({ getFreeCapacity: () => 2000 - energy, getCapacity: () => 2000 }, { energy })
  } as unknown as StructureContainer;
}

describe("runUpgrading linkFed ctrl.link yo-yo guard", () => {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = {};
  const keys = [
    "Game",
    "RoomPosition",
    "OBSTACLE_OBJECT_TYPES",
    "LOOK_STRUCTURES",
    "LOOK_CONSTRUCTION_SITES",
    "LOOK_CREEPS",
    "STRUCTURE_ROAD",
    "STRUCTURE_CONTAINER",
    "TERRAIN_MASK_WALL",
    "TERRAIN_MASK_SWAMP",
    "RESOURCE_ENERGY",
    "OK",
    "UPGRADE_POWER",
    "WORK",
    "MOVE",
    "CARRY"
  ];

  beforeEach(() => {
    for (const k of keys) saved[k] = g[k];
    g.OBSTACLE_OBJECT_TYPES = ["spawn", "extension", "constructedWall", "link", "storage", "tower", "lab", "terminal"];
    g.LOOK_STRUCTURES = "structure";
    g.LOOK_CONSTRUCTION_SITES = "constructionSite";
    g.LOOK_CREEPS = "creep";
    g.STRUCTURE_ROAD = "road";
    g.STRUCTURE_CONTAINER = "container";
    g.TERRAIN_MASK_WALL = 1;
    g.TERRAIN_MASK_SWAMP = 2;
    g.RESOURCE_ENERGY = "energy";
    g.OK = 0;
    g.UPGRADE_POWER = 1;
    g.WORK = "work";
    g.MOVE = "move";
    g.CARRY = "carry";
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
  });

  afterEach(() => {
    for (const k of keys) g[k] = saved[k];
  });

  function setupW0N0(opts: {
    linkEnergy?: number;
    contEnergy?: number;
    linkFed?: boolean;
    creeps?: MockTileState["creeps"];
    piles?: Resource<RESOURCE_ENERGY>[];
  }) {
    const roomName = "W0N0";
    const { room, terrain } = makeRoom(roomName, {
      structures: [
        { x: 34, y: 36, structureType: "link" },
        { x: 34, y: 34, structureType: "container" }
      ],
      creeps: opts.creeps ?? []
    });
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      map: { getRoomTerrain: () => terrain }
    };
    const link = makeLink(34, 36, roomName, opts.linkEnergy ?? 0);
    const cont = makeContainer(34, 34, roomName, opts.contEnergy ?? 1930);
    const ctrlNode: WorldNode = {
      id: "ctrl:c0",
      kind: "controller",
      room: roomName,
      x: 36,
      y: 36,
      spots: 3,
      edges: {},
      bufferedEnergy: (opts.linkEnergy ?? 0) + (opts.contEnergy ?? 1930),
      owned: true,
      linkFed: opts.linkFed ?? true,
      controller: { id: "c0", level: 7, my: true, pos: { x: 36, y: 36, roomName } } as unknown as StructureController,
      link,
      stores: [cont],
      piles: opts.piles ?? []
    };
    return { room, roomName, ctrlNode };
  }

  it("holds beside empty linkFed ctrl.link when combo tiles are occupied instead of stepping to d=4", () => {
    const { room, roomName, ctrlNode } = setupW0N0({
      linkEnergy: 0,
      contEnergy: 1930,
      creeps: [
        { id: "c1", x: 33, y: 35, work: 15, move: 3 },
        { id: "c2", x: 34, y: 35, work: 15, move: 3 },
        { id: "c3", x: 35, y: 35, work: 15, move: 3 }
      ]
    });
    const upg = makeCreep(room, roomName, { x: 33, y: 36, energy: 15 });
    const rep = runUpgrading(ctrlNode, ctrlNode, upg.creep);

    assert.isUndefined(upg.calls.moveTo);
    assert.equal(upg.calls.upgrade, 1);
    assert.equal(rep.gave[0].amount, 15);
  });

  it("holds at (33,37) beside empty linkFed ctrl.link when all combo tiles are occupied", () => {
    const { room, roomName, ctrlNode } = setupW0N0({
      linkEnergy: 0,
      contEnergy: 1930,
      creeps: [
        { id: "c1", x: 33, y: 35, work: 15, move: 3 },
        { id: "c2", x: 34, y: 35, work: 15, move: 3 },
        { id: "c3", x: 35, y: 35, work: 15, move: 3 }
      ]
    });
    const upg = makeCreep(room, roomName, { x: 33, y: 37, energy: 0 });
    runUpgrading(ctrlNode, ctrlNode, upg.creep);

    assert.isUndefined(upg.calls.moveTo);
    assert.isUndefined(upg.calls.upgrade);
  });

  it("steps toward open d=2 combo tile (35,35) from (33,36) when d=1 combo tiles are occupied", () => {
    const { room, roomName, ctrlNode } = setupW0N0({
      linkEnergy: 0,
      contEnergy: 1930,
      creeps: [
        { id: "c1", x: 33, y: 35, work: 15, move: 3 },
        { id: "c2", x: 34, y: 35, work: 15, move: 3 }
      ]
    });
    const upg = makeCreep(room, roomName, { x: 33, y: 36, energy: 15 });
    const rep = runUpgrading(ctrlNode, ctrlNode, upg.creep);

    assert.deepEqual(upg.calls.moveTo, { x: 35, y: 35, roomName });
    assert.equal(upg.calls.upgrade, 1);
    assert.equal(rep.gave[0].amount, 15);
  });

  it("steps toward nearest open d=2 combo tile from (33,37) when no d=1 combo tile is open", () => {
    const { room, roomName, ctrlNode } = setupW0N0({
      linkEnergy: 0,
      contEnergy: 1930,
      creeps: []
    });
    const upg = makeCreep(room, roomName, { x: 33, y: 37, energy: 0 });
    runUpgrading(ctrlNode, ctrlNode, upg.creep);

    assert.deepEqual(upg.calls.moveTo, { x: 33, y: 35, roomName });
    assert.isUndefined(upg.calls.upgrade);
  });

  it("skips d=2 combo tiles that are walled or outside near(ctrl, 3)", () => {
    const roomName = "W0N0";
    const { room, terrain } = makeRoom(roomName, {
      walls: [[35, 35]],
      structures: [
        { x: 34, y: 36, structureType: "link" },
        { x: 34, y: 34, structureType: "container" }
      ],
      creeps: [
        { id: "c1", x: 33, y: 35, work: 15, move: 3 },
        { id: "c2", x: 34, y: 35, work: 15, move: 3 }
      ]
    });
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      map: { getRoomTerrain: () => terrain }
    };
    const ctrlNode: WorldNode = {
      id: "ctrl:c0",
      kind: "controller",
      room: roomName,
      x: 36,
      y: 36,
      spots: 3,
      edges: {},
      bufferedEnergy: 1930,
      owned: true,
      linkFed: true,
      controller: { id: "c0", level: 7, my: true, pos: { x: 36, y: 36, roomName } } as unknown as StructureController,
      link: makeLink(34, 36, roomName, 0),
      stores: [makeContainer(34, 34, roomName, 1930)],
      piles: []
    };
    const upgWalled = makeCreep(room, roomName, { x: 33, y: 36, energy: 15 });
    runUpgrading(ctrlNode, ctrlNode, upgWalled.creep);
    assert.isUndefined(upgWalled.calls.moveTo);

    const outOfRange = setupW0N0({
      linkEnergy: 0,
      contEnergy: 1930,
      creeps: []
    });
    outOfRange.ctrlNode.controller = {
      id: "c0",
      level: 7,
      my: true,
      pos: { x: 39, y: 36, roomName }
    } as unknown as StructureController;
    outOfRange.ctrlNode.link = makeLink(35, 35, roomName, 0);
    outOfRange.ctrlNode.stores = [makeContainer(34, 34, roomName, 1930)];
    const upgOut = makeCreep(outOfRange.room, roomName, { x: 36, y: 36, energy: 15 });
    runUpgrading(outOfRange.ctrlNode, outOfRange.ctrlNode, upgOut.creep);
    assert.isUndefined(upgOut.calls.moveTo);
  });

  it("skips d=2 combo tile when a friendly non-combo upgrader is already adjacent to it", () => {
    const { room, roomName, ctrlNode } = setupW0N0({
      linkEnergy: 0,
      contEnergy: 1930,
      creeps: [
        { id: "c1", x: 33, y: 35, work: 15, move: 3 },
        { id: "c2", x: 34, y: 35, work: 15, move: 3 },
        { id: "rival", x: 35, y: 36, work: 15, move: 3 }
      ]
    });
    const upg = makeCreep(room, roomName, { x: 33, y: 36, energy: 15 });
    runUpgrading(ctrlNode, ctrlNode, upg.creep);

    assert.isUndefined(upg.calls.moveTo);
    assert.equal(upg.calls.upgrade, 1);
  });

  it("prefers an open d=1 combo tile over a d=2 combo tile inside range 3 when linkFed ctrl.link is empty", () => {
    const { room, roomName, ctrlNode } = setupW0N0({
      linkEnergy: 0,
      contEnergy: 1930,
      creeps: [{ id: "c2", x: 34, y: 35, work: 15, move: 3 }]
    });
    const upg = makeCreep(room, roomName, { x: 33, y: 36, energy: 15 });
    const rep = runUpgrading(ctrlNode, ctrlNode, upg.creep);

    assert.deepEqual(upg.calls.moveTo, { x: 33, y: 35, roomName });
    assert.equal(upg.calls.upgrade, 1);
    assert.equal(rep.gave[0].amount, 15);
  });

  it("still withdraws immediately from refilled ctrl.link or picks up adjacent pile without moving", () => {
    const { room, roomName, ctrlNode } = setupW0N0({
      linkEnergy: 500,
      contEnergy: 1930
    });
    const fromLink = makeCreep(room, roomName, { x: 33, y: 36, energy: 15 });
    runUpgrading(ctrlNode, ctrlNode, fromLink.creep);
    assert.isUndefined(fromLink.calls.moveTo);
    assert.deepEqual(fromLink.calls.withdraw, ["ctrl_link"]);
    assert.equal(fromLink.calls.upgrade, 1);

    const adjPile = {
      id: "pile1" as Id<Resource<RESOURCE_ENERGY>>,
      resourceType: "energy",
      amount: 120,
      pos: { x: 33, y: 35, roomName } as RoomPosition
    } as unknown as Resource<RESOURCE_ENERGY>;
    const pileSetup = setupW0N0({
      linkEnergy: 0,
      contEnergy: 1930,
      piles: [adjPile]
    });
    const fromPile = makeCreep(pileSetup.room, pileSetup.roomName, { x: 33, y: 36, energy: 15 });
    runUpgrading(pileSetup.ctrlNode, pileSetup.ctrlNode, fromPile.creep);
    assert.isUndefined(fromPile.calls.moveTo);
    assert.deepEqual(fromPile.calls.pickup, ["pile1"]);
    assert.equal(fromPile.calls.upgrade, 1);
  });

  it("still withdraws immediately from adjacent ctrl.container when linkFed ctrl.link is empty", () => {
    const { room, roomName, ctrlNode } = setupW0N0({
      linkEnergy: 0,
      contEnergy: 1930
    });
    const combo = makeCreep(room, roomName, { x: 33, y: 35, energy: 15 });
    runUpgrading(ctrlNode, ctrlNode, combo.creep);
    assert.isUndefined(combo.calls.moveTo);
    assert.deepEqual(combo.calls.withdraw, ["ctrl_cont"]);
    assert.equal(combo.calls.upgrade, 1);
  });

  it("still moves to ctrl.container when ctrl.link is NOT linkFed", () => {
    const { room, roomName, ctrlNode } = setupW0N0({
      linkEnergy: 0,
      contEnergy: 1930,
      linkFed: false,
      creeps: [
        { id: "c1", x: 33, y: 35, work: 15, move: 3 },
        { id: "c2", x: 34, y: 35, work: 15, move: 3 },
        { id: "c3", x: 35, y: 35, work: 15, move: 3 }
      ]
    });
    const upg = makeCreep(room, roomName, { x: 33, y: 36, energy: 15 });
    runUpgrading(ctrlNode, ctrlNode, upg.creep);
    assert.deepEqual(upg.calls.moveTo, { x: 34, y: 34, roomName });
  });
});

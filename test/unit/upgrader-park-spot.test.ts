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
  const work = opts.work ?? 11;
  const cap = (opts.carry ?? 1) * 50;
  const energy = opts.energy ?? 0;
  const calls: { moveTo?: { x: number; y: number; roomName: string }; withdraw?: number; upgrade?: number } = {};
  const store = Object.assign(
    {
      getFreeCapacity: () => cap - energy,
      getCapacity: () => cap
    },
    { energy }
  );
  const creep = {
    id: opts.id ?? "up2",
    my: true,
    spawning: false,
    room,
    pos: { x: opts.x, y: opts.y, roomName },
    memory: opts.memory ?? {},
    store,
    ticksToLive: 1400,
    getActiveBodyparts: (part: string) => (part === "work" ? work : part === "move" ? opts.move ?? 1 : opts.carry ?? 1),
    moveTo: (target: { x?: number; y?: number; roomName?: string; pos?: { x: number; y: number; roomName: string } }) => {
      const p = target.pos ?? (target as { x: number; y: number; roomName: string });
      calls.moveTo = { x: p.x, y: p.y, roomName: p.roomName };
      return 0;
    },
    withdraw: () => {
      calls.withdraw = (calls.withdraw ?? 0) + 1;
      return 0;
    },
    pickup: () => 0,
    upgradeController: () => {
      calls.upgrade = (calls.upgrade ?? 0) + 1;
      return 0;
    }
  };
  return { creep: creep as unknown as Creep, calls };
}

function makeContainer(x: number, y: number, roomName: string, energy: number): StructureContainer {
  return {
    id: "cc0" as Id<StructureContainer>,
    structureType: "container",
    pos: { x, y, roomName } as RoomPosition,
    store: Object.assign({ getFreeCapacity: () => 2000 - energy, getCapacity: () => 2000 }, { energy })
  } as unknown as StructureContainer;
}

describe("runUpgrading range-3 controller supply parking", () => {
  const g = global as Record<string, unknown>;
  let savedGame: unknown;
  let savedRoomPosition: unknown;
  let savedObstacles: unknown;
  let savedLookSites: unknown;

  beforeEach(() => {
    savedGame = g.Game;
    savedRoomPosition = g.RoomPosition;
    savedObstacles = g.OBSTACLE_OBJECT_TYPES;
    savedLookSites = g.LOOK_CONSTRUCTION_SITES;
    g.LOOK_CONSTRUCTION_SITES = "constructionSite";
    g.OBSTACLE_OBJECT_TYPES = ["spawn", "extension", "constructedWall", "link", "storage", "tower", "lab", "terminal"];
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
    g.Game = savedGame;
    g.RoomPosition = savedRoomPosition;
    g.OBSTACLE_OBJECT_TYPES = savedObstacles;
    g.LOOK_CONSTRUCTION_SITES = savedLookSites;
  });

  function setupW8S26(containerEnergy = 1500) {
    const roomName = "W8S26";
    const walls: [number, number][] = [
      [9, 16],
      [9, 17],
      [9, 18],
      [9, 19]
    ];
    const { room, terrain } = makeRoom(roomName, {
      walls,
      structures: [
        { x: 6, y: 19, structureType: "container" },
        { x: 8, y: 18, structureType: "road" },
        { x: 8, y: 19, structureType: "road" }
      ],
      creeps: [{ id: "up1", x: 7, y: 18, work: 11, move: 1 }]
    });
    g.Game = {
      time: 100,
      cpu: { getUsed: () => 0 },
      map: { getRoomTerrain: () => terrain }
    };
    const container = makeContainer(6, 19, roomName, containerEnergy);
    const ctrlNode: WorldNode = {
      id: "ctrl:c0",
      kind: "controller",
      room: roomName,
      x: 9,
      y: 16,
      spots: 3,
      edges: {},
      bufferedEnergy: containerEnergy,
      owned: true,
      controller: { id: "c0", level: 4, my: true, pos: { x: 9, y: 16, roomName } } as unknown as StructureController,
      stores: [container],
      piles: []
    };
    return { room, roomName, ctrlNode };
  }

  it("steers both arriving and range-4 upgraders directly onto open park tile (7,19) instead of range-4 (7,20) or road (8,19)", () => {
    const { room, roomName, ctrlNode } = setupW8S26(1500);

    const arriving = makeCreep(room, roomName, { x: 8, y: 21, energy: 0 });
    runUpgrading(ctrlNode, ctrlNode, arriving.creep);
    assert.deepEqual(arriving.calls.moveTo, { x: 7, y: 19, roomName });
    assert.isUndefined(arriving.calls.upgrade);

    const atRange4 = makeCreep(room, roomName, { x: 7, y: 20, energy: 50, memory: { d: true } });
    runUpgrading(ctrlNode, ctrlNode, atRange4.creep);
    assert.deepEqual(atRange4.calls.moveTo, { x: 7, y: 19, roomName });
    assert.isUndefined(atRange4.calls.upgrade);
  });

  it("upgrades on the same tick while stepping from road (8,19) onto park tile (7,19)", () => {
    const { room, roomName, ctrlNode } = setupW8S26(1500);
    const onRoad = makeCreep(room, roomName, { x: 8, y: 19, energy: 50, memory: { d: true } });
    const rep = runUpgrading(ctrlNode, ctrlNode, onRoad.creep);

    assert.deepEqual(onRoad.calls.moveTo, { x: 7, y: 19, roomName });
    assert.equal(onRoad.calls.upgrade, 1);
    assert.equal(rep.gave[0].amount, 11);
  });

  it("stays parked on (7,19) withdrawing and upgrading on the same tick without moving", () => {
    const { room, roomName, ctrlNode } = setupW8S26(1500);
    const parked = makeCreep(room, roomName, { x: 7, y: 19, energy: 11 });
    const rep = runUpgrading(ctrlNode, ctrlNode, parked.creep);

    assert.isUndefined(parked.calls.moveTo);
    assert.equal(parked.calls.withdraw, 1);
    assert.equal(parked.calls.upgrade, 1);
    assert.isTrue((parked.creep.memory as { d?: boolean }).d);
    assert.equal(rep.gave[0].amount, 11);
  });

  it("finishes spending partial carried energy at range <= 3 when supply switches to spawnNode", () => {
    const { room, roomName, ctrlNode } = setupW8S26(0);
    const spawnNode: WorldNode = {
      id: "spawn:W8S26",
      kind: "spawn",
      room: roomName,
      x: 13,
      y: 26,
      spots: 8,
      edges: {},
      bufferedEnergy: 5000,
      stores: [makeContainer(13, 24, roomName, 5000)]
    };
    const atCtrl = makeCreep(room, roomName, { x: 7, y: 19, energy: 22, memory: {} });
    const rep = runUpgrading(spawnNode, ctrlNode, atCtrl.creep);

    assert.isUndefined(atCtrl.calls.moveTo);
    assert.equal(atCtrl.calls.upgrade, 1);
    assert.equal(rep.gave[0].amount, 11);
  });
});

describe("runUpgrading surrounded pile skip and WORK besideLink withdraw", () => {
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

  function setupSharedLink(opts: {
    surrounded: boolean;
    withLink?: boolean;
    withBank?: boolean;
    extraCreeps?: MockTileState["creeps"];
  }) {
    const roomName = "W0N0";
    const structures: { x: number; y: number; structureType: string }[] = [];
    if (opts.withLink ?? true) structures.push({ x: 24, y: 16, structureType: "link" });
    if (opts.withBank ?? true) structures.push({ x: 26, y: 17, structureType: "storage" });
    const creeps: MockTileState["creeps"] = opts.surrounded
      ? [
          { id: "u1", x: 24, y: 15, work: 15, move: 1 },
          { id: "u2", x: 25, y: 16, work: 15, move: 1 },
          { id: "u3", x: 26, y: 15, work: 15, move: 1 },
          { id: "u4", x: 26, y: 16, work: 15, move: 1 },
          ...(opts.withLink === false ? [{ id: "u5", x: 24, y: 16, work: 15, move: 1 }] : []),
          ...(opts.extraCreeps ?? [])
        ]
      : [...(opts.extraCreeps ?? [])];
    const { room, terrain } = makeRoom(roomName, {
      walls: [
        [24, 14],
        [25, 14],
        [26, 14]
      ],
      structures,
      creeps
    });
    g.Game = {
      time: 1200,
      cpu: { getUsed: () => 0 },
      map: { getRoomTerrain: () => terrain }
    };
    const link =
      opts.withLink ?? true
        ? ({
            id: "lk0" as Id<StructureLink>,
            structureType: "link",
            pos: { x: 24, y: 16, roomName } as RoomPosition,
            store: Object.assign({ getFreeCapacity: () => 0, getCapacity: () => 800 }, { energy: 800 })
          } as unknown as StructureLink)
        : undefined;
    const bank =
      opts.withBank ?? true
        ? ({
            id: "bank0" as Id<StructureStorage>,
            structureType: "storage",
            pos: { x: 26, y: 17, roomName } as RoomPosition,
            store: Object.assign({ getFreeCapacity: () => 700000, getCapacity: () => 1000000 }, { energy: 300000 })
          } as unknown as StructureContainer)
        : undefined;
    const pile = {
      id: "pile0" as Id<Resource<RESOURCE_ENERGY>>,
      resourceType: "energy",
      amount: 15000,
      pos: { x: 25, y: 15, roomName } as RoomPosition
    } as unknown as Resource<RESOURCE_ENERGY>;
    const ctrlNode: WorldNode = {
      id: "ctrl:c0",
      kind: "controller",
      room: roomName,
      x: 25,
      y: 14,
      spots: 3,
      edges: {},
      bufferedEnergy: 315000,
      owned: true,
      controller: { id: "c0", level: 7, my: true, pos: { x: 25, y: 14, roomName } } as unknown as StructureController,
      link,
      stores: bank ? [bank] : [],
      piles: [pile]
    };
    return { room, roomName, ctrlNode };
  }

  it("redirects a non-adjacent upgrader from a surrounded controller pile straight to the link", () => {
    const { room, roomName, ctrlNode } = setupSharedLink({ surrounded: true });
    const stuck = makeCreep(room, roomName, { x: 27, y: 15, work: 15, carry: 2, move: 1, energy: 0 });
    runUpgrading(ctrlNode, ctrlNode, stuck.creep);

    assert.deepEqual(stuck.calls.moveTo, { x: 24, y: 16, roomName });
  });

  it("falls through to the controller store when the pile is surrounded and no link exists", () => {
    const { room, roomName, ctrlNode } = setupSharedLink({ surrounded: true, withLink: false });
    const stuck = makeCreep(room, roomName, { x: 27, y: 15, work: 15, carry: 2, move: 1, energy: 0 });
    runUpgrading(ctrlNode, ctrlNode, stuck.creep);

    assert.deepEqual(stuck.calls.moveTo, { x: 27, y: 16, roomName });
  });

  it("still directs a non-adjacent upgrader to a reachable rotting controller pile", () => {
    const { room, roomName, ctrlNode } = setupSharedLink({ surrounded: false });
    const arriving = makeCreep(room, roomName, { x: 27, y: 15, work: 15, carry: 2, move: 1, energy: 0 });
    runUpgrading(ctrlNode, ctrlNode, arriving.creep);

    assert.deepEqual(arriving.calls.moveTo, { x: 25, y: 15, roomName });
  });

  it("withdraws immediately for a WORK creep standing beside a non-linkFed controller link when not adjacent to a pile", () => {
    const { room, roomName, ctrlNode } = setupSharedLink({ surrounded: false });
    const byLink = makeCreep(room, roomName, { x: 23, y: 16, work: 15, carry: 2, move: 1, energy: 0 });
    runUpgrading(ctrlNode, ctrlNode, byLink.creep);

    assert.isUndefined(byLink.calls.moveTo);
    assert.equal(byLink.calls.withdraw, 1);
  });
});


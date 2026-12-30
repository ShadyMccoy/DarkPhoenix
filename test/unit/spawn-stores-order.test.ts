/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph } from "../../src/ops/nodes";

describe("spawnNode.stores ordering", () => {
  const savedGlobals: Record<string, any> = {};
  const globals: Record<string, any> = {
    Game: null,
    Memory: {},
    RoomPosition: null,
    FIND_SOURCES: 105,
    FIND_MY_SPAWNS: 112,
    FIND_MY_STRUCTURES: 108,
    FIND_STRUCTURES: 107,
    FIND_DROPPED_RESOURCES: 106,
    FIND_MY_CONSTRUCTION_SITES: 114,
    FIND_HOSTILE_CREEPS: 103,
    FIND_EXIT_LEFT: 7,
    FIND_EXIT_RIGHT: 3,
    FIND_EXIT_TOP: 1,
    FIND_EXIT_BOTTOM: 5,
    ERR_NO_PATH: -2,
    ERR_INVALID_ARGS: -10,
    RESOURCE_ENERGY: "energy",
    STRUCTURE_SPAWN: "spawn",
    STRUCTURE_EXTENSION: "extension",
    STRUCTURE_CONTAINER: "container",
    STRUCTURE_STORAGE: "storage",
    STRUCTURE_LINK: "link",
    STRUCTURE_ROAD: "road",
    STRUCTURE_RAMPART: "rampart",
    STRUCTURE_LAB: "lab",
    STRUCTURE_TERMINAL: "terminal",
    STRUCTURE_TOWER: "tower",
    STRUCTURE_KEEPER_LAIR: "keeperLair",
    STRUCTURE_PORTAL: "portal",
    STRUCTURE_INVADER_CORE: "invaderCore",
    TERRAIN_MASK_WALL: 1,
    TERRAIN_MASK_SWAMP: 2,
    CREEP_LIFE_TIME: 1500
  };

  beforeEach(() => {
    for (const k of Object.keys(globals)) {
      savedGlobals[k] = (global as any)[k];
      (global as any)[k] = globals[k];
    }
    (global as any).RoomPosition = class MockRoomPosition {
      x: number;
      y: number;
      roomName: string;
      constructor(x: number, y: number, roomName: string) {
        this.x = x;
        this.y = y;
        this.roomName = roomName;
      }
    };
  });

  afterEach(() => {
    for (const k of Object.keys(globals)) {
      (global as any)[k] = savedGlobals[k];
    }
  });

  it("places STRUCTURE_STORAGE before STRUCTURE_CONTAINER even when a container appears earlier in room.find", () => {
    const roomName = "W1N0";
    const pos = (x: number, y: number) => ({ x, y, roomName });
    const mkStore = (energy: number, free: number) => ({
      energy,
      [globals.RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => free
    });
    const spawnObj = {
      id: "sp_W1N0",
      name: "Spawn3",
      owner: { username: "me" },
      structureType: globals.STRUCTURE_SPAWN,
      pos: pos(29, 31),
      store: mkStore(300, 0)
    };
    const containerObj = {
      id: "cont_src",
      structureType: globals.STRUCTURE_CONTAINER,
      pos: pos(33, 27),
      store: mkStore(140, 1860)
    };
    const storageObj = {
      id: "stor_W1N0",
      structureType: globals.STRUCTURE_STORAGE,
      pos: pos(29, 33),
      store: mkStore(1526, 998474)
    };
    const ctrlObj = {
      id: "ctrl_W1N0",
      my: true,
      level: 6,
      progress: 0,
      progressTotal: 100000,
      pos: pos(10, 10)
    };
    const srcObj = { id: "src_W1N0", pos: pos(34, 28), energyCapacity: 3000 };
    const room: any = {
      name: roomName,
      controller: ctrlObj,
      energyAvailable: 300,
      energyCapacityAvailable: 2300,
      find(type: number) {
        if (type === globals.FIND_MY_SPAWNS) return [spawnObj];
        if (type === globals.FIND_MY_STRUCTURES) return [spawnObj, storageObj];
        if (type === globals.FIND_STRUCTURES) return [containerObj, spawnObj, storageObj];
        if (type === globals.FIND_SOURCES) return [srcObj];
        return [];
      }
    };
    (global as any).Game = {
      time: 5650,
      rooms: { [roomName]: room },
      creeps: {},
      spawns: { [spawnObj.name]: spawnObj },
      gcl: { level: 4 },
      map: {
        getRoomTerrain: () => ({ get: (x: number, y: number) => (x % 49 === 0 || y % 49 === 0 ? 1 : 0) }),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: () => ({})
      }
    };

    const g = buildNodeGraph(room);
    const stores = g.spawnNode!.stores!;
    assert.deepEqual(
      stores.map(s => s.structureType),
      [globals.STRUCTURE_STORAGE, globals.STRUCTURE_CONTAINER]
    );
    assert.equal(stores[0].id, storageObj.id);
    assert.equal(stores[1].id, containerObj.id);
  });
});

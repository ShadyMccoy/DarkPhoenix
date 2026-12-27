/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { OP_TYPES } from "../../src/ops/kinds";

describe("repair sticky same-room nearest and tiering", () => {
  const saved: Record<string, any> = {};
  const globals: Record<string, any> = {
    Game: {
      time: 100,
      cpu: { getUsed: () => 0 },
      creeps: {},
      map: {
        getRoomLinearDistance: (a: string, b: string) => (a === b ? 0 : 1),
        findRoute: () => []
      }
    },
    OK: 0,
    RESOURCE_ENERGY: "energy",
    STRUCTURE_CONTAINER: "container",
    STRUCTURE_ROAD: "road",
    WORK: "work",
    CARRY: "carry",
    MOVE: "move",
    RoomPosition: class MockPos {
      x: number;
      y: number;
      roomName: string;
      constructor(x: number, y: number, roomName: string) {
        this.x = x;
        this.y = y;
        this.roomName = roomName;
      }
    }
  };

  beforeEach(() => {
    for (const k of Object.keys(globals)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = globals[k];
    }
  });

  afterEach(() => {
    for (const k of Object.keys(globals)) {
      (global as any)[k] = saved[k];
    }
  });

  const mkStruct = (id: string, type: string, room: string, x: number, y: number, hits: number, hitsMax: number): any => ({
    id,
    structureType: type,
    pos: { x, y, roomName: room },
    hits,
    hitsMax
  });

  const mkCreep = (name: string, room: string, x: number, y: number, energy = 100, cap = 100): any => {
    const c: any = {
      name,
      id: `id_${name}`,
      room: { name: room },
      pos: {
        x,
        y,
        roomName: room,
        getRangeTo: (p: { x: number; y: number }) => Math.max(Math.abs(x - p.x), Math.abs(y - p.y))
      },
      memory: { job: "repair:W1N1", d: energy > 0, arrived: true },
      store: {
        energy,
        getFreeCapacity: () => cap - energy,
        getCapacity: () => cap
      },
      getActiveBodyparts: (t: string) => (t === "work" ? 2 : t === "carry" ? cap / 50 : 4),
      moveTo: () => 0,
      repair: (tgt: any) => {
        c._repaired = tgt.id;
        return 0;
      }
    };
    globals.Game.creeps[name] = c;
    return c;
  };

  const mkGraph = (damagedRoads: any[], supplyRoom = "W1N1"): any => ({
    tick: 100,
    roomName: supplyRoom,
    nodes: {
      [`spawn:${supplyRoom}`]: {
        id: `spawn:${supplyRoom}`,
        kind: "spawn",
        room: supplyRoom,
        x: 25,
        y: 25,
        edges: {},
        stores: [{ pos: { x: 25, y: 23, roomName: supplyRoom }, store: { energy: 5000 } }]
      }
    },
    damagedRoads
  });

  it("sticks to its same-room repair target even when another target has a lower hits ratio", () => {
    const nearCont = mkStruct("c_near", "container", "W1N1", 22, 25, 100000, 250000); // 40%
    const farCont = mkStruct("c_far", "container", "W1N1", 40, 40, 95000, 250000); // 38% (lower ratio, sorted first)
    const creep = mkCreep("r_sticky_1", "W1N1", 21, 25, 100, 100);
    const graph = mkGraph([farCont, nearCont]);
    const input: any = { supply: { at: "spawn:W1N1", rate: 10 }, crew: { body: { work: 2, carry: 2, move: 4 } } };

    // Tick 1: picks nearCont (range 1) over farCont (range 19) despite farCont being damagedRoads[0]
    OP_TYPES.repair.run({ graph, sacs: [] } as any, input, creep);
    assert.equal(creep._repaired, "c_near");

    // Tick 2: nearCont hits rise above farCont, still sticks to c_near instead of ping-ponging
    nearCont.hits = 120000; // 48%, still Tier 0
    farCont.hits = 95000; // 38%
    creep._repaired = undefined;
    OP_TYPES.repair.run({ graph, sacs: [] } as any, input, creep);
    assert.equal(creep._repaired, "c_near");
  });

  it("prioritizes containers and swamp roads ahead of plain roads", () => {
    const plain = mkStruct("r_plain", "road", "W1N1", 24, 25, 1500, 5000); // 30% plain road (Tier 2)
    const swamp = mkStruct("r_swamp", "road", "W1N0", 40, 25, 10000, 25000); // 40% remote swamp road (Tier 0)
    const creep = mkCreep("r_sticky_2", "W1N1", 25, 25, 100, 100);
    const movedTo: any[] = [];
    creep.moveTo = (p: any) => {
      movedTo.push(p);
      return 0;
    };
    const graph = mkGraph([swamp, plain]);
    const input: any = { supply: { at: "spawn:W1N1", rate: 10 }, crew: { body: { work: 2, carry: 2, move: 4 } } };

    OP_TYPES.repair.run({ graph, sacs: [] } as any, input, creep);
    assert.isUndefined(creep._repaired);
    assert.isAbove(movedTo.length, 0);
    assert.equal(movedTo[0].roomName, "W1N0");
  });

  it("refills at home supply before crossing rooms with a nearly-empty store", () => {
    const remoteSwamp = mkStruct("r_rem", "road", "W1N0", 40, 25, 5000, 25000);
    const creep = mkCreep("r_sticky_3", "W1N1", 25, 24, 20, 100); // 20/100 < 50
    let withdrew = false;
    creep.withdraw = () => {
      withdrew = true;
      return 0;
    };
    const graph = mkGraph([remoteSwamp]);
    const input: any = { supply: { at: "spawn:W1N1", rate: 10 }, crew: { body: { work: 2, carry: 2, move: 4 } } };

    OP_TYPES.repair.run({ graph, sacs: [] } as any, input, creep);
    assert.isFalse(creep.memory.d, "should flip d=false to top up before crossing rooms");
    assert.isTrue(withdrew, "should withdraw at home storage before crossing to W1N0");
  });
});

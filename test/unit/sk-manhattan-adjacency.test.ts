/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { buildNodeGraph, huntBoostNeeds } from "../../src/ops/nodes";
import { KEEPER_SOURCE_ENERGY } from "../../src/primitives";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants: Record<string, any> = { ...require("@screeps/common/lib/constants") };
let nextTick = 4000;

function makeStore(contents: Record<string, number>) {
  return {
    ...contents,
    getFreeCapacity: () => 50000,
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : Object.values(contents).reduce((s, n) => s + n, 0))
  };
}

function makeRcl6LabRoom(name: string, uh: number) {
  const pos = (x: number, y: number) => ({ x, y, roomName: name });
  const sp = {
    id: `sp_${name}`,
    name: `Spawn_${name}`,
    owner: { username: "me" },
    structureType: "spawn",
    pos: pos(25, 25),
    store: makeStore({ energy: 300 }),
    my: true,
    isActive: () => true
  };
  const stor = {
    id: `stor_${name}`,
    structureType: "storage",
    pos: pos(25, 23),
    store: makeStore({ energy: 50000 }),
    my: true,
    isActive: () => true
  };
  const term = {
    id: `term_${name}`,
    structureType: "terminal",
    pos: pos(27, 23),
    store: makeStore({ energy: 10000, ...(uh > 0 ? { UH: uh } : {}) }),
    my: true,
    isActive: () => true
  };
  const labs = [
    { id: `l1_${name}`, structureType: "lab", pos: pos(28, 23), store: makeStore({ energy: 2000 }), my: true, isActive: () => true },
    { id: `l2_${name}`, structureType: "lab", pos: pos(28, 25), store: makeStore({ energy: 2000 }), my: true, isActive: () => true },
    { id: `l3_${name}`, structureType: "lab", pos: pos(27, 24), store: makeStore({ energy: 2000 }), my: true, isActive: () => true }
  ];
  const mine = [sp, stor, term, ...labs];
  return {
    name,
    controller: { id: `c_${name}`, pos: pos(20, 15), my: true, level: 6, progress: 0, progressTotal: 1 },
    energyAvailable: 2300,
    energyCapacityAvailable: 2300,
    find: (t: number) => {
      if (t === constants.FIND_STRUCTURES || t === constants.FIND_MY_STRUCTURES) return mine;
      if (t === constants.FIND_MY_SPAWNS) return [sp];
      if (t === constants.FIND_SOURCES) return [{ id: `s_${name}`, pos: pos(15, 25), energy: 3000, energyCapacity: 3000 }];
      return [];
    },
    lookForAt: () => []
  };
}

describe("Manhattan adjacency tie-breaking for SK rooms", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setG = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(constants)) setG(k, v);
  });

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  function setup(includeOrtho: boolean) {
    const ortho = makeRcl6LabRoom("W31N1", 0);
    const diag = makeRcl6LabRoom("W31N0", 900);
    const sk = {
      name: "W30N1",
      controller: undefined,
      energyAvailable: 0,
      energyCapacityAvailable: 0,
      find: (t: number) => {
        if (t === constants.FIND_SOURCES) {
          return [
            { id: "sk1", pos: { x: 14, y: 12, roomName: "W30N1" }, energy: 4000, energyCapacity: KEEPER_SOURCE_ENERGY },
            { id: "sk2", pos: { x: 36, y: 14, roomName: "W30N1" }, energy: 4000, energyCapacity: KEEPER_SOURCE_ENERGY },
            { id: "sk3", pos: { x: 16, y: 38, roomName: "W30N1" }, energy: 4000, energyCapacity: KEEPER_SOURCE_ENERGY }
          ];
        }
        return [];
      },
      lookForAt: () => []
    };
    const rooms: Record<string, any> = { W31N0: diag, W30N1: sk };
    const spawns: Record<string, any> = { Spawn_W31N0: diag.find(constants.FIND_MY_SPAWNS)[0] };
    if (includeOrtho) {
      rooms.W31N1 = ortho;
      spawns.Spawn_W31N1 = ortho.find(constants.FIND_MY_SPAWNS)[0];
    }
    const opsWorld: Record<string, any> = {
      "src:sk1": { id: "src:sk1", kind: "source", room: "W30N1", x: 14, y: 12, spots: 3, energyCapacity: KEEPER_SOURCE_ENERGY },
      "src:sk2": { id: "src:sk2", kind: "source", room: "W30N1", x: 36, y: 14, spots: 3, energyCapacity: KEEPER_SOURCE_ENERGY },
      "src:sk3": { id: "src:sk3", kind: "source", room: "W30N1", x: 16, y: 38, spots: 3, energyCapacity: KEEPER_SOURCE_ENERGY },
      "src:s_W31N0": { id: "src:s_W31N0", kind: "source", room: "W31N0", x: 15, y: 25, spots: 3, energyCapacity: 3000, controllerNodeId: "ctrl:c_W31N0" },
      "ctrl:c_W31N0": { id: "ctrl:c_W31N0", kind: "controller", room: "W31N0", x: 20, y: 15, spots: 3, owned: true }
    };
    if (includeOrtho) {
      opsWorld["src:s_W31N1"] = { id: "src:s_W31N1", kind: "source", room: "W31N1", x: 15, y: 25, spots: 3, energyCapacity: 3000, controllerNodeId: "ctrl:c_W31N1" };
      opsWorld["ctrl:c_W31N1"] = { id: "ctrl:c_W31N1", kind: "controller", room: "W31N1", x: 20, y: 15, spots: 3, owned: true };
    }
    setG("Game", {
      time: ++nextTick,
      rooms,
      spawns,
      gcl: { level: 2, progress: 0, progressTotal: 1 },
      creeps: {},
      cpu: { getUsed: () => 0, limit: 100, tickLimit: 500, bucket: 10000 },
      map: {
        getRoomTerrain: () => ({ get: (x: number, y: number) => ((x === 0 || x === 49 || y === 0 || y === 49) && !(y >= 15 && y <= 35) && !(x >= 15 && x <= 35) ? 1 : 0) }),
        describeExits: (n: string) => {
          if (n === "W31N1") return { "3": "W30N1", "5": "W31N0" };
          if (n === "W31N0") return { "1": "W31N1" };
          return { "7": "W31N1" };
        },
        getRoomLinearDistance: () => 1,
        getRoomStatus: () => ({ status: "normal", timestamp: null }),
        findRoute: (a: string, b: string) => (a === b ? [] : [{ exit: 3, room: b }])
      }
    });
    setG("Memory", {
      opsRooms: { W30N1: { seen: nextTick, guards: [{ x: 14, y: 12 }] }, W31N0: { seen: nextTick }, ...(includeOrtho ? { W31N1: { seen: nextTick } } : {}) },
      opsWorld,
      opsPlans: {},
      creeps: {}
    });
    setG("PathFinder", {
      CostMatrix: class {
        public d = new Uint8Array(2500);
        public set(x: number, y: number, v: number) {
          this.d[y * 50 + x] = v;
        }
        public get(x: number, y: number) {
          return this.d[y * 50 + x];
        }
      },
      search: () => ({ path: [], incomplete: true })
    });
    return { ortho, diag };
  }

  it("blocks diagonal W31N0 from stealing W30N1 or reserving UH when orthogonal W31N1 exists", () => {
    const { diag } = setup(true);
    assert.deepEqual(huntBoostNeeds("W31N1").map(n => n.room), ["W30N1"]);
    assert.deepEqual(huntBoostNeeds("W31N0").map(n => n.room), []);
    const graph = buildNodeGraph(diag as any, { atOnce: true });
    assert.isUndefined(graph.dens?.W30N1);
  });

  it("still allows diagonal W31N0 to claim W30N1 when no orthogonal hub exists", () => {
    setup(false);
    assert.deepEqual(huntBoostNeeds("W31N0").map(n => n.room), ["W30N1"]);
  });
});

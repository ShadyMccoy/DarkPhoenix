import { assert } from "chai";
import { runFilling } from "../../src/ops/ops";
import { Sac } from "../../src/ops/sacs";

describe("FIX-FILLER-GOHOME-PINGPONG runFilling goHome sac guard", () => {
  const g = global as any;
  const saved: Record<string, unknown> = {};
  const keys = [
    "Game",
    "RoomPosition",
    "RESOURCE_ENERGY",
    "STRUCTURE_STORAGE",
    "STRUCTURE_CONTAINER",
    "STRUCTURE_SPAWN",
    "STRUCTURE_EXTENSION",
    "STRUCTURE_ROAD",
    "LOOK_STRUCTURES",
    "LOOK_CONSTRUCTION_SITES",
    "LOOK_CREEPS",
    "TERRAIN_MASK_WALL",
    "TERRAIN_MASK_SWAMP",
    "OK",
    "ERR_NO_PATH"
  ];

  beforeEach(() => {
    for (const k of keys) saved[k] = g[k];
    g.RESOURCE_ENERGY = "energy";
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_CONTAINER = "container";
    g.STRUCTURE_SPAWN = "spawn";
    g.STRUCTURE_EXTENSION = "extension";
    g.STRUCTURE_ROAD = "road";
    g.LOOK_STRUCTURES = "structure";
    g.LOOK_CONSTRUCTION_SITES = "constructionSite";
    g.LOOK_CREEPS = "creep";
    g.TERRAIN_MASK_WALL = 1;
    g.TERRAIN_MASK_SWAMP = 2;
    g.OK = 0;
    g.ERR_NO_PATH = -2;
    g.Game = { time: 3640, cpu: { getUsed: () => 0 } };
    g.RoomPosition = class {
      x: number;
      y: number;
      roomName: string;
      constructor(x: number, y: number, roomName: string) {
        this.x = x;
        this.y = y;
        this.roomName = roomName;
      }
      getRangeTo(other: { x: number; y: number }): number {
        return Math.max(Math.abs(this.x - other.x), Math.abs(this.y - other.y));
      }
      isNearTo(other: { x: number; y: number }): boolean {
        return this.getRangeTo(other) <= 1;
      }
    };
  });

  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  function makeMock(opts: {
    pos: { x: number; y: number };
    storagePos?: { x: number; y: number };
    stores?: Array<{ structureType: string; x: number; y: number; energy: number }>;
    piles?: Array<{ x: number; y: number; amount: number }>;
    bank?: { x: number; y: number };
    sacs?: Sac[];
    refills?: Array<{ x: number; y: number; free: number }>;
  }) {
    const moves: Array<{ dir?: number; target?: { x: number; y: number } }> = [];
    const room = {
      name: "W1N1",
      getTerrain: () => ({ get: () => 0 }),
      lookForAt: () => []
    };
    const creep: any = {
      id: "fill_3103",
      name: "fill_3103_Spawn_W1N1_1",
      pos: new g.RoomPosition(opts.pos.x, opts.pos.y, "W1N1"),
      room,
      memory: { job: "fill:spawn:W1N1", d: false, toSpawn: false, arrived: true },
      ticksToLive: 900,
      store: {
        energy: 0,
        getCapacity: () => 400,
        getFreeCapacity: () => 400
      },
      move: (dir: number) => {
        moves.push({ dir });
        return 0;
      },
      moveTo: (target: { x: number; y: number; pos?: { x: number; y: number } }) => {
        const p = target.pos ?? target;
        moves.push({ target: { x: p.x, y: p.y } });
        return 0;
      }
    };
    const stores: any[] = (opts.stores ?? []).map(s => ({
      structureType: s.structureType,
      pos: new g.RoomPosition(s.x, s.y, "W1N1"),
      store: { energy: s.energy, getFreeCapacity: () => 1000000 - s.energy }
    }));
    if (opts.storagePos) {
      stores.push({
        structureType: "storage",
        pos: new g.RoomPosition(opts.storagePos.x, opts.storagePos.y, "W1N1"),
        store: { energy: 80000, getFreeCapacity: () => 920000 }
      });
    }
    const piles: any[] = (opts.piles ?? []).map(p => ({
      pos: new g.RoomPosition(p.x, p.y, "W1N1"),
      amount: p.amount
    }));
    const refills: any[] = (opts.refills ?? []).map((r, i) => ({
      id: `ext_${i}`,
      structureType: "extension",
      pos: new g.RoomPosition(r.x, r.y, "W1N1"),
      store: { energy: 50 - r.free, getFreeCapacity: () => r.free }
    }));
    const hub: any = {
      id: "spawn:W1N1",
      kind: "spawn",
      room: "W1N1",
      x: 25,
      y: 25,
      bank: opts.bank ? { x: opts.bank.x, y: opts.bank.y, room: "W1N1" } : undefined,
      stores,
      piles,
      refills
    };
    const sacs: Sac[] = opts.sacs ?? [
      {
        mouth: 2,
        path: [
          { x: 22, y: 26 },
          { x: 23, y: 27 },
          { x: 24, y: 28 },
          { x: 25, y: 29 }
        ],
        extensions: []
      }
    ];
    return { creep, hub, sacs, blocked: new Set<number>(), moves };
  }

  it("does not bounce an empty filler back to (22,26) when live storage is at (26,26) and sac[0] is at (22,26)", () => {
    const m = makeMock({
      pos: { x: 23, y: 27 },
      storagePos: { x: 26, y: 26 },
      bank: { x: 26, y: 26 },
      refills: [{ x: 21, y: 29, free: 50 }]
    });
    runFilling(m.hub, m.sacs, m.blocked, m.creep, 0, []);
    assert.deepEqual(m.moves, [{ target: { x: 26, y: 26 } }]);
  });

  it("keeps the fast followPath step toward sac.path[0] in a normal core room where storage is beside sac.path[0]", () => {
    const m = makeMock({
      pos: { x: 23, y: 27 },
      storagePos: { x: 23, y: 25 },
      bank: { x: 23, y: 25 },
      refills: [{ x: 21, y: 29, free: 50 }]
    });
    runFilling(m.hub, m.sacs, m.blocked, m.creep, 0, []);
    assert.deepEqual(m.moves, [{ dir: 8 }]);
  });

  it("walks directly to a temporary non-core ground pile or container away from sac.path[0] without sac hijacking", () => {
    const pileMock = makeMock({
      pos: { x: 23, y: 27 },
      piles: [{ x: 28, y: 25, amount: 500 }],
      bank: { x: 23, y: 25 }
    });
    runFilling(pileMock.hub, pileMock.sacs, pileMock.blocked, pileMock.creep, 0, []);
    assert.deepEqual(pileMock.moves, [{ target: { x: 28, y: 25 } }]);

    const contMock = makeMock({
      pos: { x: 23, y: 27 },
      stores: [{ structureType: "container", x: 27, y: 24, energy: 1000 }],
      bank: { x: 23, y: 25 }
    });
    runFilling(contMock.hub, contMock.sacs, contMock.blocked, contMock.creep, 0, []);
    assert.deepEqual(contMock.moves, [{ target: { x: 27, y: 24 } }]);
  });
});

import { assert } from "chai";
import { runFilling } from "../../src/ops/ops";
import { Sac } from "../../src/ops/sacs";

describe("core-filler-trunk runFilling idle parking", () => {
  const g = global as any;
  const saved: Record<string, unknown> = {};
  const keys = [
    "Game",
    "RoomPosition",
    "RESOURCE_ENERGY",
    "STRUCTURE_STORAGE",
    "STRUCTURE_SPAWN",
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
    g.STRUCTURE_SPAWN = "spawn";
    g.STRUCTURE_ROAD = "road";
    g.LOOK_STRUCTURES = "structure";
    g.LOOK_CONSTRUCTION_SITES = "constructionSite";
    g.LOOK_CREEPS = "creep";
    g.TERRAIN_MASK_WALL = 1;
    g.TERRAIN_MASK_SWAMP = 2;
    g.OK = 0;
    g.ERR_NO_PATH = -2;
    g.Game = { time: 100, cpu: { getUsed: () => 0 } };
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
    };
  });

  afterEach(() => {
    for (const k of keys) g[k] = saved[k];
  });

  function makeMock(opts: {
    pos: { x: number; y: number };
    roads?: Array<{ x: number; y: number }>;
    roadSites?: Array<{ x: number; y: number }>;
    creeps?: Array<{ id: string; x: number; y: number }>;
    blocked?: number[];
  }) {
    const moves: Array<{ dir?: number; target?: { x: number; y: number } }> = [];
    const roadSet = new Set((opts.roads ?? []).map(t => `${t.x},${t.y}`));
    const siteSet = new Set((opts.roadSites ?? []).map(t => `${t.x},${t.y}`));
    const room = {
      name: "W1N1",
      getTerrain: () => ({ get: () => 0 }),
      lookForAt: (type: string, x: number, y: number) => {
        if (type === "structure") return roadSet.has(`${x},${y}`) ? [{ structureType: "road" }] : [];
        if (type === "constructionSite") return siteSet.has(`${x},${y}`) ? [{ structureType: "road" }] : [];
        if (type === "creep") return (opts.creeps ?? []).filter(c => c.x === x && c.y === y);
        return [];
      }
    };
    const creep: any = {
      id: "self",
      name: "fill_1",
      pos: new g.RoomPosition(opts.pos.x, opts.pos.y, "W1N1"),
      room,
      memory: { job: "fill:spawn:W1N1", d: true, toSpawn: false },
      ticksToLive: 1400,
      store: {
        energy: 400,
        getCapacity: () => 400,
        getFreeCapacity: () => 0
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
    const storage: any = {
      structureType: "storage",
      pos: new g.RoomPosition(25, 23, "W1N1"),
      store: { energy: 50000 }
    };
    const hub: any = {
      id: "spawn:W1N1",
      kind: "spawn",
      room: "W1N1",
      x: 25,
      y: 25,
      bank: { x: 25, y: 23, room: "W1N1" },
      stores: [storage],
      refills: []
    };
    const sac: Sac = {
      mouth: 1,
      path: [
        { x: 24, y: 22 },
        { x: 23, y: 21 },
        { x: 22, y: 22 }
      ],
      extensions: []
    };
    return { creep, hub, sac, blocked: new Set<number>(opts.blocked ?? []), moves };
  }

  it("steps an idle full filler off a paved mouth tile onto a non-road core tile", () => {
    const m = makeMock({
      pos: { x: 23, y: 21 },
      roads: [
        { x: 22, y: 20 },
        { x: 23, y: 21 },
        { x: 24, y: 22 }
      ],
      blocked: [23 * 50 + 22, 24 * 50 + 21, 22 * 50 + 21, 23 * 50 + 20]
    });
    runFilling(m.hub, [m.sac], m.blocked, m.creep, 0, []);
    assert.equal(m.moves.length, 1);
    assert.deepEqual(m.moves[0].target, { x: 22, y: 22 });
  });

  it("keeps an idle full filler parked silently on a clean tile beside storage without stepping back onto the road", () => {
    const m = makeMock({
      pos: { x: 25, y: 22 },
      roads: [
        { x: 23, y: 21 },
        { x: 24, y: 22 }
      ]
    });
    runFilling(m.hub, [m.sac], m.blocked, m.creep, 0, []);
    assert.equal(m.moves.length, 0);
  });

  it("evicts an idle full filler from a road construction site onto a clean tile beside storage", () => {
    const m = makeMock({
      pos: { x: 24, y: 22 },
      roadSites: [
        { x: 23, y: 21 },
        { x: 24, y: 22 }
      ],
      creeps: [{ id: "peer", x: 25, y: 22 }],
      blocked: [23 * 50 + 22, 24 * 50 + 21]
    });
    runFilling(m.hub, [m.sac], m.blocked, m.creep, 0, []);
    assert.equal(m.moves.length, 1);
    assert.isDefined(m.moves[0].target);
    assert.notDeepEqual(m.moves[0].target, { x: 25, y: 22 });
    assert.notDeepEqual(m.moves[0].target, { x: 23, y: 21 });
    assert.notDeepEqual(m.moves[0].target, { x: 24, y: 22 });
  });

  it("preserves non-road mouth parking and adjacent idle parking when mouth is occupied", () => {
    const mFree = makeMock({ pos: { x: 24, y: 22 } });
    runFilling(mFree.hub, [mFree.sac], mFree.blocked, mFree.creep, 0, []);
    assert.equal(mFree.moves.length, 1);
    assert.equal(mFree.moves[0].dir, 8); // steps along sac.path[0]->sac.path[1]

    const mAdj = makeMock({ pos: { x: 24, y: 22 }, creeps: [{ id: "f0", x: 23, y: 21 }] });
    runFilling(mAdj.hub, [mAdj.sac], mAdj.blocked, mAdj.creep, 1, []);
    assert.equal(mAdj.moves.length, 0);

    const mThird = makeMock({
      pos: { x: 25, y: 22 },
      creeps: [
        { id: "f0", x: 23, y: 21 },
        { id: "f1", x: 24, y: 22 }
      ]
    });
    runFilling(mThird.hub, [mThird.sac], mThird.blocked, mThird.creep, 2, []);
    assert.equal(mThird.moves.length, 1);
    assert.isDefined(mThird.moves[0].target);
    assert.notDeepEqual(mThird.moves[0].target, { x: 24, y: 22 });
    assert.notDeepEqual(mThird.moves[0].target, { x: 23, y: 21 });
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runFilling } from "../../src/ops/ops";
import { computeRoomPlacement } from "../../src/ops/placement";
import { beginTraffic, installTraffic } from "../../src/ops/traffic";
import { Sac, WorldNode } from "../../src/ops/types";

class Matrix {
  private readonly at = new Map<string, number>();
  public get = (x: number, y: number): number => this.at.get(`${x},${y}`) ?? 0;
  public set = (x: number, y: number, cost: number): void => void this.at.set(`${x},${y}`, cost);
  public clone = (): Matrix => {
    const copy = new Matrix();
    for (const [k, v] of this.at) copy.at.set(k, v);
    return copy;
  };
}

describe("filler/hub-keeper deadlock guards", () => {
  const g = global as any;
  const saved: Record<string, unknown> = {};
  const keys = [
    "Game",
    "Creep",
    "PathFinder",
    "RoomPosition",
    "FIND_CREEPS",
    "LOOK_CREEPS",
    "LOOK_STRUCTURES",
    "LOOK_CONSTRUCTION_SITES",
    "OBSTACLE_OBJECT_TYPES",
    "RESOURCE_ENERGY",
    "STRUCTURE_SPAWN",
    "STRUCTURE_STORAGE",
    "STRUCTURE_EXTENSION",
    "STRUCTURE_CONTAINER",
    "STRUCTURE_LINK",
    "STRUCTURE_TERMINAL",
    "STRUCTURE_ROAD",
    "TERRAIN_MASK_WALL",
    "TERRAIN_MASK_SWAMP",
    "CREEP_LIFE_TIME",
    "WORK",
    "MOVE",
    "OK",
    "RIGHT"
  ];

  beforeEach(() => {
    for (const k of keys) saved[k] = g[k];
    g.FIND_CREEPS = 101;
    g.LOOK_CREEPS = "creep";
    g.LOOK_STRUCTURES = "structure";
    g.LOOK_CONSTRUCTION_SITES = "constructionSite";
    g.OBSTACLE_OBJECT_TYPES = ["spawn", "extension", "constructedWall", "link", "storage", "tower", "lab", "terminal"];
    g.RESOURCE_ENERGY = "energy";
    g.STRUCTURE_SPAWN = "spawn";
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_EXTENSION = "extension";
    g.STRUCTURE_CONTAINER = "container";
    g.STRUCTURE_LINK = "link";
    g.STRUCTURE_TERMINAL = "terminal";
    g.STRUCTURE_ROAD = "road";
    g.TERRAIN_MASK_WALL = 1;
    g.TERRAIN_MASK_SWAMP = 2;
    g.CREEP_LIFE_TIME = 1500;
    g.WORK = "work";
    g.MOVE = "move";
    g.OK = 0;
    g.RIGHT = 3;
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
    g.PathFinder = { CostMatrix: Matrix };
  });

  afterEach(() => {
    for (const k of keys) g[k] = saved[k];
  });

  function makeFillerFixture(blockedIncludesSpawn: boolean) {
    const moveTargets: { x: number; y: number }[] = [];
    const spawnPos = { x: 27, y: 25 };
    const mouthPos = { x: 28, y: 25 };
    const structures = [
      { x: 25, y: 25, structureType: "spawn" },
      { x: spawnPos.x, y: spawnPos.y, structureType: "spawn" },
      { x: 26, y: 26, structureType: "storage" }
    ];
    const terrain = { get: () => 0 };
    const room = {
      name: "W1N2",
      getTerrain: () => terrain,
      lookForAt: (look: string, x: number, y: number) => {
        if (look === "structure") return structures.filter(s => s.x === x && s.y === y);
        return [];
      }
    };
    const storage = {
      id: "stor1",
      structureType: "storage",
      pos: { x: 26, y: 26, roomName: "W1N2" },
      store: { energy: 5000, getFreeCapacity: () => 995000, getCapacity: () => 1000000 }
    };
    const hub = {
      id: "spawn:W1N2",
      kind: "spawn",
      room: "W1N2",
      x: 25,
      y: 25,
      bank: { x: 26, y: 26 },
      stores: [storage],
      piles: [],
      refills: []
    } as unknown as WorldNode;
    const sac: Sac = {
      path: [spawnPos, mouthPos, { x: 29, y: 25 }],
      mouth: 1,
      extensions: [{ x: 29, y: 24 }]
    };
    const blocked = new Set<number>(blockedIncludesSpawn ? [spawnPos.x * 50 + spawnPos.y] : []);
    const creep = {
      id: "fill_1",
      name: "fill_1",
      my: true,
      room,
      pos: { x: 26, y: 25, roomName: "W1N2", getDirectionTo: () => 0 },
      memory: { d: true, arrived: true },
      ticksToLive: 1400,
      store: { energy: 400, getFreeCapacity: () => 0, getCapacity: () => 400 },
      move: () => 0,
      moveTo: (target: any) => {
        const p = target.pos ?? target;
        moveTargets.push({ x: p.x, y: p.y });
        return 0;
      }
    } as unknown as Creep;
    g.Game = { cpu: { getUsed: () => 0 } };
    return { hub, sac, blocked, creep, moveTargets, spawnPos, mouthPos };
  }

  it("runFilling followPath skips a spawn on sac.path[0] when blocked includes it", () => {
    const { hub, sac, blocked, creep, moveTargets, mouthPos } = makeFillerFixture(true);
    runFilling(hub, [sac], blocked, creep);
    assert.deepEqual(moveTargets, [mouthPos]);
  });

  it("runFilling followPath skips a spawn on sac.path[0] even when blocked omits it", () => {
    const { hub, sac, blocked, creep, moveTargets, mouthPos } = makeFillerFixture(false);
    runFilling(hub, [sac], blocked, creep);
    assert.deepEqual(moveTargets, [mouthPos]);
  });

  it("computeRoomPlacement keeps sac paths and extensions off existing non-primary spawns", () => {
    g.Game = {
      cpu: { getUsed: () => 0 },
      map: {
        getRoomTerrain: () => ({
          get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
        })
      }
    };
    const extraSpawn = { x: 27, y: 25 };
    const plan = computeRoomPlacement({
      roomName: "filler-deadlock-layout-test",
      spawnNode: {
        id: "spawn",
        x: 25,
        y: 25,
        stores: [{ structureType: "storage", pos: { x: 26, y: 26, roomName: "filler-deadlock-layout-test" } }],
        spawns: [
          { pos: { x: 25, y: 25, roomName: "filler-deadlock-layout-test" } },
          { pos: { x: extraSpawn.x, y: extraSpawn.y, roomName: "filler-deadlock-layout-test" } }
        ]
      },
      controllerNode: { id: "ctrl", x: 25, y: 10 },
      sourceNodes: [
        { id: "s0", room: "filler-deadlock-layout-test", x: 14, y: 21 },
        { id: "s1", room: "filler-deadlock-layout-test", x: 36, y: 36 }
      ],
      occupiedPositions: new Set<number>(),
      containerPositions: new Set<number>()
    } as any);
    for (const sac of plan.sacs) {
      assert.isFalse(
        sac.path.some(t => t.x === extraSpawn.x && t.y === extraSpawn.y),
        `sac.path routed over existing spawn (${extraSpawn.x},${extraSpawn.y})`
      );
      assert.isFalse(
        sac.extensions.some(t => t.x === extraSpawn.x && t.y === extraSpawn.y),
        `sac.extensions overlapped existing spawn (${extraSpawn.x},${extraSpawn.y})`
      );
    }
  });

  it("traffic raises cost of the blocker tile for a stuck creep without blocking 1-wide corridors", () => {
    const creepsByName: Record<string, any> = {};
    g.Creep = class {
      public name = "me";
      public _asked: any;
      public move(): number {
        return 0;
      }
      public moveTo(_: unknown, opts: unknown): number {
        this._asked = opts;
        return 0;
      }
    };
    for (const verb of ["harvest", "upgradeController", "build", "repair", "withdraw", "pickup", "transfer"])
      g.Creep.prototype[verb] = () => 0;
    g.Game = {
      creeps: creepsByName,
      spawns: {},
      rooms: {
        W1N2: { find: () => Object.values(creepsByName) }
      },
      map: { getRoomTerrain: () => ({ get: () => 0 }) }
    };
    installTraffic();

    const make = (name: string, x: number, y: number, job: string) => {
      const c = new g.Creep();
      c.id = name;
      c.name = name;
      c.my = true;
      c.spawning = false;
      c.fatigue = 0;
      c.pos = { roomName: "W1N2", x, y };
      c.memory = { job, d: false };
      c.store = { getUsedCapacity: () => 0 };
      c.getActiveBodyparts = (part: string) => (part === "move" ? 1 : 0);
      return c;
    };

    const mover = make("haul_stuck", 25, 25, "haul:spawn:W1N2->spawn:W1N2");
    const blocker = make("fill_blocker", 26, 25, "fill:spawn:W1N2");
    const bystander = make("fill_other", 26, 26, "fill:spawn:W1N2");
    creepsByName[mover.name] = mover;
    creepsByName[blocker.name] = blocker;
    creepsByName[bystander.name] = bystander;

    for (let t = 0; t < 20; t++) {
      beginTraffic();
      mover.move(3);
    }
    beginTraffic();

    mover.moveTo(new g.RoomPosition(27, 25, "W1N2"), { maxRooms: 1 });
    const early = mover._asked.costCallback("W1N2", new Matrix());
    assert.equal(early.get(26, 25), 4, "short crowd wait should keep normal CREEP_COST");

    mover.move(3);
    beginTraffic();

    mover.moveTo(new g.RoomPosition(27, 25, "W1N2"), { maxRooms: 1 });
    const matrix = mover._asked.costCallback("W1N2", new Matrix());
    assert.isAtLeast(matrix.get(26, 25), 24, "stuck blocker tile cost should exceed detour cost");
    assert.isBelow(matrix.get(26, 25), 255, "stuck blocker tile must remain finite for 1-wide choke pushing");
    assert.equal(matrix.get(26, 26), 4, "unrelated peer creep should keep normal CREEP_COST");
  });
});

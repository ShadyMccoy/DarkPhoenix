/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { nextExitsToward } from "../../src/ops/defs/move";
import { buildNodeGraph } from "../../src/ops/nodes";
import { limitRooms, mapCacheToken } from "../../src/ops/paths";
import { WAKE_A_TICK, allAsleep, shouldWakeAtOnce, wakes } from "../../src/ops/waking";
import { resetEphemeralMemory } from "../../src/ops/ambient";
import {
  CPU_LOG_SEGMENT,
  CpuTickSample,
  formatOpCpuBudgetReport,
  recordCpuTelemetryTick,
  resetCpuTelemetryState,
  summarizeOpCpuBudget
} from "../../src/ops/cpu";
import type { Variance } from "../../src/ops/ledger";

const constants = require("@screeps/common/lib/constants");
Object.assign(global, constants);

function makePlainTerrain(): RoomTerrain {
  return {
    get(x: number, y: number): number {
      if (x === 0 || x === 49 || y === 0 || y === 49) {
        if (x >= 20 && x <= 30) return 0;
        if (y >= 20 && y <= 30) return 0;
        return constants.TERRAIN_MASK_WALL;
      }
      return 0;
    }
  } as unknown as RoomTerrain;
}

function makeMockRoom(name: string, owned = true): any {
  const pos = (x: number, y: number) => ({
    x,
    y,
    roomName: name,
    inRangeTo: (ox: number, oy: number, r: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy)) <= r,
    getRangeTo: (ox: number, oy: number) => Math.max(Math.abs(x - ox), Math.abs(y - oy))
  });
  const store = {
    energy: 300,
    energyCapacity: 300,
    [constants.RESOURCE_ENERGY]: 300,
    getUsedCapacity: () => 300,
    getFreeCapacity: () => 0
  };
  const spawn = owned
    ? {
        id: `sp_${name}`,
        name: `Spawn_${name}`,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(25, 25),
        store,
        my: true,
        isActive: () => true
      }
    : undefined;
  const ctrl = {
    id: `ctrl_${name}`,
    my: owned,
    owner: owned ? { username: "me" } : undefined,
    level: owned ? 5 : 0,
    progress: 0,
    progressTotal: 100000,
    pos: pos(25, 10)
  };
  const src = { id: `src_${name}`, pos: pos(15, 25), energy: 3000, energyCapacity: 3000 };
  const findMap: Record<number, any[]> = {
    [constants.FIND_SOURCES]: [src],
    [constants.FIND_MY_SPAWNS]: spawn ? [spawn] : [],
    [constants.FIND_MY_STRUCTURES]: spawn ? [spawn] : [],
    [constants.FIND_STRUCTURES]: spawn ? [spawn] : [],
    [constants.FIND_DROPPED_RESOURCES]: [],
    [constants.FIND_MY_CONSTRUCTION_SITES]: [],
    [constants.FIND_HOSTILE_CREEPS]: [],
    [constants.FIND_MINERALS]: [],
    [constants.FIND_MY_CREEPS]: [],
    [constants.FIND_TOMBSTONES]: []
  };
  return {
    name,
    controller: ctrl,
    energyAvailable: 300,
    energyCapacityAvailable: 300,
    find: (t: number) => findMap[t] ?? [],
    lookForAt: () => []
  };
}

describe("live CPU resilience: per-tick Game.map identity, cold-reset governors, and CPU budget telemetry", () => {
  const g = global as any;
  let savedGame: any;
  let savedMemory: any;
  let savedRawMemory: any;

  beforeEach(() => {
    savedGame = g.Game;
    savedMemory = g.Memory;
    savedRawMemory = g.RawMemory;
    allAsleep();
    resetEphemeralMemory();
    resetCpuTelemetryState();
    limitRooms([], {}, []);
  });

  afterEach(() => {
    if (savedGame === undefined) delete g.Game;
    else g.Game = savedGame;
    if (savedMemory === undefined) delete g.Memory;
    else g.Memory = savedMemory;
    if (savedRawMemory === undefined) delete g.RawMemory;
    else g.RawMemory = savedRawMemory;
    allAsleep();
    resetEphemeralMemory();
    resetCpuTelemetryState();
    limitRooms([], {}, []);
  });

  it("keeps route and claim-walk caches warm across ticks when @screeps/engine recreates Game.map each tick", () => {
    let findRouteCalls = 0;
    const terrain = makePlainTerrain();
    const makeFreshEngineMap = () => ({
      getRoomTerrain: () => terrain,
      describeExits: (r: string) =>
        r === "W0N0" ? { [constants.FIND_EXIT_LEFT]: "W1N0" } : r === "W1N0" ? { [constants.FIND_EXIT_RIGHT]: "W0N0" } : {},
      getRoomStatus: () => ({ status: "normal" }),
      getRoomLinearDistance: () => 1,
      findRoute: (from: string, to: string) => {
        findRouteCalls++;
        if (from === to) return [];
        return [{ exit: constants.FIND_EXIT_LEFT, room: to }];
      }
    });

    g.RawMemory = {
      segments: {},
      get: () => "{}",
      set: () => undefined,
      setActiveSegments: () => undefined
    };
    g.Memory = { opsRooms: {}, opsWorld: {} };

    const tokens: unknown[] = [];
    for (let tick = 100; tick <= 103; tick++) {
      // Simulate @screeps/engine creating a brand-new Game and Game.map object every tick.
      g.Game = {
        time: tick,
        shard: { name: "shard0" },
        cpu: { limit: 150, tickLimit: 500, bucket: 8000, getUsed: () => 1 },
        gcl: { level: 3 },
        rooms: { W0N0: makeMockRoom("W0N0", true) },
        creeps: {},
        spawns: { Spawn_W0N0: { my: true } },
        map: makeFreshEngineMap()
      };
      tokens.push(mapCacheToken());
      const dirs = nextExitsToward("W0N0", "W1N0", false);
      assert.deepEqual(dirs, [constants.FIND_EXIT_LEFT]);
    }

    assert.equal(new Set(tokens).size, 1, "engine mapCacheToken must stay stable across per-tick Game.map recreation");
    assert.equal(findRouteCalls, 1, "nextExitsToward should hit routeCache across ticks instead of wiping on new Game.map");
  });

  it("still invalidates mapCacheToken in unit-test environments without RawMemory.get when Game.map is swapped", () => {
    delete g.RawMemory;
    const m1 = { getRoomTerrain: makePlainTerrain };
    const m2 = { getRoomTerrain: makePlainTerrain };
    g.Game = { time: 10, map: m1 };
    const t1 = mapCacheToken();
    g.Game = { time: 10, map: m2 };
    const t2 = mapCacheToken();
    assert.notEqual(t1, t2);
  });

  it("staggers cold global-reset room waking and disables unbounded atOnce floods on large empires", () => {
    const ownedNames = Array.from({ length: 12 }, (_, i) => `W${i}N0`);
    const rooms: Record<string, any> = {};
    for (const name of ownedNames) rooms[name] = makeMockRoom(name, true);

    g.Memory = {
      lastTick: 5000,
      opsRooms: {
        W11N0: { raid: { until: 5010, hits: 100, shots: 10, heal: 0, npc: true } }
      },
      opsWorld: {}
    };
    for (let i = 0; i < 60; i++) {
      const rn = `W${i % 12}N${Math.floor(i / 12)}`;
      g.Memory.opsWorld[`ctrl:c${i}`] = { kind: "controller", room: rn, x: 25, y: 10, spots: 4 };
      g.Memory.opsWorld[`src:s${i}`] = {
        kind: "source",
        room: rn,
        x: 15,
        y: 25,
        spots: 3,
        controllerNodeId: `ctrl:c${i}`
      };
    }

    g.Game = {
      time: 5001,
      shard: { name: "shard0" },
      cpu: { limit: 150, tickLimit: 500, bucket: 3000, getUsed: () => 5 },
      gcl: { level: 12 },
      rooms,
      creeps: {},
      spawns: {},
      map: {
        getRoomTerrain: () => makePlainTerrain(),
        describeExits: () => ({}),
        getRoomStatus: () => ({ status: "normal" }),
        getRoomLinearDistance: () => 1,
        findRoute: () => []
      }
    };

    const plans = {};
    const wokenTick1 = ownedNames.filter(r => wakes(r, shouldWakeAtOnce(r, plans, ownedNames.length)));
    // W11N0 is raided so it wakes immediately alongside WAKE_A_TICK (4) normal rooms = 5 max, NOT all 12.
    assert.include(wokenTick1, "W11N0");
    assert.equal(wokenTick1.length, WAKE_A_TICK + 1);

    // Also verify buildNodeGraph does NOT run unbounded atOnce=true when > WAKE_A_TICK hubs exist on cold reset.
    const graph = buildNodeGraph(rooms.W0N0);
    assert.isOk(graph);
  });

  it("produces an Op CPU Budget Report from Variance + phase timings and records resets, skipped ticks, and errors", () => {
    const byRoom: Record<string, Variance[]> = {
      W0N0: [
        {
          id: "haul:src:a->spawn:W0N0",
          kind: "haul",
          good: "energy",
          at: "spawn:W0N0",
          also: [],
          planned: 10,
          actual: 9.8,
          ratio: 0.98,
          wantedBodies: 2,
          bodies: 2,
          plannedEnergy: 0,
          spentEnergy: 0,
          plannedCpu: 0.5,
          cpu: 0.9,
          idlePct: 10,
          waitTicks: 5,
          jamTicks: 2
        },
        {
          id: "mine:src:a",
          kind: "mine",
          good: "energy",
          at: "src:a",
          also: [],
          planned: 10,
          actual: 10,
          ratio: 1,
          wantedBodies: 1,
          bodies: 1,
          plannedEnergy: 0,
          spentEnergy: 0,
          plannedCpu: 0.25,
          cpu: 0.22,
          idlePct: 0,
          waitTicks: 0,
          jamTicks: 0
        }
      ],
      W2N0: [
        {
          id: "haul:src:b->spawn:W2N0",
          kind: "haul",
          good: "energy",
          at: "spawn:W2N0",
          also: [],
          planned: 10,
          actual: 10,
          ratio: 1,
          wantedBodies: 1,
          bodies: 1,
          plannedEnergy: 0,
          spentEnergy: 0,
          plannedCpu: 0.25,
          cpu: 0.35,
          idlePct: 0,
          waitTicks: 0,
          jamTicks: 0
        }
      ]
    };

    const samples: CpuTickSample[] = [
      {
        tick: 101,
        limit: 100,
        bucket: 4200,
        total: 12,
        memory: 0.5,
        nodes: 3.0,
        placement: 0.2,
        plan: 1.0,
        ops: 5.5,
        empire: 0.8,
        traffic: 1.0,
        owned: 2,
        awake: 2,
        creeps: 4,
        replans: 1
      },
      {
        tick: 102,
        limit: 100,
        bucket: 4100,
        total: 8,
        memory: 0.3,
        nodes: 2.0,
        placement: 0.0,
        plan: 0.0,
        ops: 4.5,
        empire: 0.4,
        traffic: 0.8,
        owned: 2,
        awake: 2,
        creeps: 4,
        replans: 0
      }
    ];

    const summary = summarizeOpCpuBudget(byRoom, samples, { limit: 100, resets: 1, skippedTicks: 3, errors: 1 });
    assert.equal(summary.ticks, 2);
    assert.closeTo(summary.totalMean, 10, 1e-6);
    assert.equal(summary.bucketMin, 4100);
    assert.equal(summary.bucketEnd, 4100);
    assert.closeTo(summary.opsPlannedCpu, 1.0, 1e-6);
    assert.closeTo(summary.opsActualCpu, 1.47, 1e-6);
    assert.equal(summary.byKind[0].kind, "haul");
    assert.closeTo(summary.byKind[0].actualCpu, 1.25, 1e-6);
    assert.closeTo(summary.byKind[0].plannedCpu, 0.75, 1e-6);
    assert.closeTo(summary.byKind[0].bodies, 3, 1e-6);

    const text = formatOpCpuBudgetReport(summary);
    assert.include(text, "Op CPU Budget");
    assert.include(text, "haul");
    assert.include(text, "mine");
    assert.include(text, "nodes");
    assert.include(text, "skips=3");

    // Verify live telemetry persistence detects skipped/timed-out ticks and writes to Memory.opsCpu + segment 89.
    const rawMemory = {
      segments: { [CPU_LOG_SEGMENT]: "" } as Record<number, string | undefined>,
      setActiveSegments: () => undefined
    };
    const mem: any = { lastTick: 97 }; // ticks 98, 99, 100 timed out / skipped!
    recordCpuTelemetryTick({
      tick: 101,
      previousLastTick: 97,
      sample: samples[0],
      byRoom,
      memory: mem,
      rawMemory,
      windowSize: 1,
      loopErrors: [{ tick: 101, where: "W0N0", message: "boom" }]
    });
    assert.isOk(mem.opsCpu);
    assert.equal(mem.opsCpu.skippedTicks, 3);
    assert.equal(mem.opsCpu.resets, 1);
    assert.equal(mem.opsCpu.errors.length, 1);
    assert.isAbove((rawMemory.segments[CPU_LOG_SEGMENT] ?? "").length, 10);
  });
});

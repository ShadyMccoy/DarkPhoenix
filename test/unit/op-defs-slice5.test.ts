import { assert } from "chai";
import type { RunContext, Site } from "../../src/ops/contract";
import {
  buildOp,
  runBuilding as defRunBuilding,
  scoreBuild as defScoreBuild
} from "../../src/ops/defs/build";
import {
  repairOp,
  runRepair as defRunRepair,
  scoreRepair as defScoreRepair
} from "../../src/ops/defs/repair";
import {
  biggestPile,
  claimHarvest,
  heldForBodies,
  opsBodyCost as sharedOpsBodyCost,
  opsPartCount as sharedOpsPartCount,
  refillNeed,
  scoreSpawn as sharedScoreSpawn,
  syncDelivery
} from "../../src/ops/defs/shared";
import {
  birthDirections as defBirthDirections,
  opsBodyList as defOpsBodyList,
  runCreepSpawning as defRunCreepSpawning,
  spawnOp
} from "../../src/ops/defs/spawn";
import {
  runUpgrading as defRunUpgrading,
  upgradeCp as defUpgradeCp,
  upgradeOp
} from "../../src/ops/defs/upgrade";
import {
  runWork as defRunWork,
  scoreWork as defScoreWork,
  workOp
} from "../../src/ops/defs/work";
import { BODILESS, OP_TYPES, makeCrewedOp, makeOp, prepareOp, runOp, typeOf } from "../../src/ops/kinds";
import {
  birthDirections,
  opsBodyCost,
  opsBodyList,
  opsPartCount,
  runBuilding,
  runCreepSpawning,
  runRepair,
  runUpgrading,
  runWork,
  scoreBuild,
  scoreRepair,
  scoreSpawn,
  scoreUpgrade,
  scoreWork,
  upgradeCp
} from "../../src/ops/ops";
import { scoreUpgrade as moduleScoreUpgrade } from "../../src/ops/upgradeScore";
import type { NodeGraph, OpsBodyShape, WorldNode } from "../../src/ops/types";

Object.assign(global, require("@screeps/common/lib/constants"));

class FakeRoomPosition {
  x: number;
  y: number;
  roomName: string;
  constructor(x: number, y: number, roomName: string) {
    this.x = x;
    this.y = y;
    this.roomName = roomName;
  }
  getDirectionTo(target: number | { x: number; y: number }, y?: number): DirectionConstant {
    const tx = typeof target === "number" ? target : target.x;
    const ty = typeof target === "number" ? y! : target.y;
    const dx = Math.sign(tx - this.x);
    const dy = Math.sign(ty - this.y);
    if (dx === 0 && dy === -1) return TOP;
    if (dx === 1 && dy === -1) return TOP_RIGHT;
    if (dx === 1 && dy === 0) return RIGHT;
    if (dx === 1 && dy === 1) return BOTTOM_RIGHT;
    if (dx === 0 && dy === 1) return BOTTOM;
    if (dx === -1 && dy === 1) return BOTTOM_LEFT;
    if (dx === -1 && dy === 0) return LEFT;
    return TOP_LEFT;
  }
}

function withEnv(fakeGame: any, fn: () => void): void {
  const prevGame = (global as any).Game;
  const prevPos = (global as any).RoomPosition;
  const prevBoosts = (global as any).BOOSTS;
  (global as any).Game = fakeGame;
  (global as any).RoomPosition = FakeRoomPosition;
  (global as any).BOOSTS = {
    work: {
      GH: { upgradeController: 1.5 },
      XGH2O: { upgradeController: 2 }
    }
  };
  try {
    fn();
  } finally {
    (global as any).Game = { time: -999999 };
    claimHarvest({ id: "__flush__", energy: 0 } as any, 0);
    if (prevGame === undefined) delete (global as any).Game;
    else (global as any).Game = prevGame;
    if (prevPos === undefined) delete (global as any).RoomPosition;
    else (global as any).RoomPosition = prevPos;
    if (prevBoosts === undefined) delete (global as any).BOOSTS;
    else (global as any).BOOSTS = prevBoosts;
  }
}

function makeStore(contents: Record<string, number>, capacity = 1000): any {
  const data = { ...contents };
  return new Proxy(data, {
    get(target, prop) {
      if (prop === "getCapacity") return () => capacity;
      if (prop === "getUsedCapacity")
        return (r?: string) => (r ? target[r] ?? 0 : Object.values(target).reduce((s, n) => s + (n ?? 0), 0));
      if (prop === "getFreeCapacity")
        return (r?: string) => {
          const used = r ? target[r] ?? 0 : Object.values(target).reduce((s, n) => s + (n ?? 0), 0);
          return Math.max(0, capacity - used);
        };
      if (typeof prop === "string") return target[prop] ?? 0;
      return undefined;
    }
  });
}

function makeCreep(
  id: string,
  roomName: string,
  x: number,
  y: number,
  opts: {
    body?: { type: BodyPartConstant; hits?: number; boost?: string }[];
    store?: Record<string, number>;
    capacity?: number;
    memory?: Record<string, unknown>;
    ticksToLive?: number;
    fatigue?: number;
    spawning?: boolean;
    my?: boolean;
    name?: string;
    room?: any;
  } = {}
): { creep: Creep; calls: Record<string, any[]> } {
  const calls: Record<string, any[]> = {
    move: [],
    moveTo: [],
    harvest: [],
    pickup: [],
    withdraw: [],
    transfer: [],
    build: [],
    repair: [],
    upgradeController: []
  };
  const body = (opts.body ?? [{ type: WORK }, { type: CARRY }, { type: MOVE }]).map(p => ({
    type: p.type,
    hits: p.hits ?? 100,
    boost: p.boost
  }));
  const room = opts.room ?? {
    name: roomName,
    find: () => [],
    lookForAt: () => [],
    getTerrain: () => ({ get: () => 0 })
  };
  const creep: any = {
    id,
    name: opts.name ?? id,
    my: opts.my ?? true,
    spawning: opts.spawning ?? false,
    fatigue: opts.fatigue ?? 0,
    ticksToLive: opts.ticksToLive ?? 1000,
    pos: new FakeRoomPosition(x, y, roomName),
    room,
    body,
    store: makeStore(opts.store ?? {}, opts.capacity ?? 50),
    memory: { ...(opts.memory ?? {}) },
    getActiveBodyparts: (type: BodyPartConstant) => body.filter(p => p.type === type && p.hits > 0).length,
    move: (dir: DirectionConstant) => {
      calls.move.push(dir);
      return OK;
    },
    moveTo: (...args: any[]) => {
      calls.moveTo.push(args);
      return OK;
    },
    harvest: (t: any) => {
      calls.harvest.push(t);
      return OK;
    },
    pickup: (t: any) => {
      calls.pickup.push(t);
      return OK;
    },
    withdraw: (...args: any[]) => {
      calls.withdraw.push(args);
      return OK;
    },
    transfer: (...args: any[]) => {
      calls.transfer.push(args);
      return OK;
    },
    build: (t: any) => {
      calls.build.push(t);
      return OK;
    },
    repair: (t: any) => {
      calls.repair.push(t);
      return OK;
    },
    upgradeController: (t: any) => {
      calls.upgradeController.push(t);
      return OK;
    }
  };
  return { creep: creep as Creep, calls };
}

function makeNode(overrides: Partial<WorldNode> & Pick<WorldNode, "id" | "kind" | "room" | "x" | "y">): WorldNode {
  return {
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    ...overrides
  };
}

function makeGraph(roomName: string, nodes: Record<string, WorldNode>, overrides: Partial<NodeGraph> = {}): NodeGraph {
  return {
    tick: 100,
    roomName,
    nodes,
    spawnNode: nodes[`spawn:${roomName}`] ?? null,
    controllerNode: nodes[`ctrl:${roomName}`] ?? null,
    sourceNodes: [],
    openSites: [],
    damagedRoads: [],
    obstaclePositions: new Set<number>(),
    rooms: { [roomName]: { creeps: [] } },
    ...overrides
  } as unknown as NodeGraph;
}

function makeCtx(graph: NodeGraph, onStation = new Map<string, OpsBodyShape[]>()): RunContext {
  return { graph, sacs: [], onStation };
}

function makeSite(overrides: Partial<Omit<Site, symbol>>): Site {
  return {
    id: "site:1",
    room: "W1N1",
    structureType: STRUCTURE_EXTENSION,
    x: 10,
    y: 10,
    forNodeId: "spawn:W1N1",
    cost: 3000,
    gainEt: 1,
    why: "test",
    ...overrides
  } as Site;
}

function makeFakeGame(rooms: Record<string, any> = {}, extra: Record<string, any> = {}): any {
  return {
    time: 100,
    cpu: { getUsed: () => 1 },
    rooms,
    spawns: {},
    constructionSites: {},
    map: {
      getRoomTerrain: () => ({ get: () => 0 }),
      findRoute: () => []
    },
    ...extra
  };
}

describe("op-defs slice5 (spawn, work, repair, build, upgrade)", () => {
  it("preserves OP_TYPES identity, typeOf lookup, and ops.ts re-exports", () => {
    assert.strictEqual(OP_TYPES.spawn, spawnOp);
    assert.strictEqual(OP_TYPES.work, workOp);
    assert.strictEqual(OP_TYPES.repair, repairOp);
    assert.strictEqual(OP_TYPES.build, buildOp);
    assert.strictEqual(OP_TYPES.upgrade, upgradeOp);

    assert.strictEqual(typeOf("spawn"), spawnOp);
    assert.strictEqual(typeOf("work"), workOp);
    assert.strictEqual(typeOf("repair"), repairOp);
    assert.strictEqual(typeOf("build"), buildOp);
    assert.strictEqual(typeOf("upgrade"), upgradeOp);

    assert.strictEqual(birthDirections, defBirthDirections);
    assert.strictEqual(opsBodyList, defOpsBodyList);
    assert.strictEqual(runCreepSpawning, defRunCreepSpawning);
    assert.strictEqual(scoreSpawn, sharedScoreSpawn);
    assert.strictEqual(opsBodyCost, sharedOpsBodyCost);
    assert.strictEqual(opsPartCount, sharedOpsPartCount);
    assert.strictEqual(scoreWork, defScoreWork);
    assert.strictEqual(runWork, defRunWork);
    assert.strictEqual(scoreRepair, defScoreRepair);
    assert.strictEqual(runRepair, defRunRepair);
    assert.strictEqual(scoreBuild, defScoreBuild);
    assert.strictEqual(runBuilding, defRunBuilding);
    assert.strictEqual(runUpgrading, defRunUpgrading);
    assert.strictEqual(upgradeCp, defUpgradeCp);
    assert.strictEqual(scoreUpgrade, moduleScoreUpgrade);
  });

  it("preserves descriptors, traits, BODILESS membership, id, and station", () => {
    assert.strictEqual(spawnOp.actor, "structure");
    assert.deepEqual(spawnOp.traits, { domain: "meta" });
    assert.include(BODILESS, "spawn");

    assert.strictEqual(workOp.actor, "creep");
    assert.deepEqual(workOp.traits, { domain: "energy", boundary: true });
    assert.notInclude(BODILESS, "work");

    assert.strictEqual(repairOp.actor, "creep");
    assert.deepEqual(repairOp.traits, { domain: "build", boundary: true });
    assert.notInclude(BODILESS, "repair");

    assert.strictEqual(buildOp.actor, "creep");
    assert.deepEqual(buildOp.traits, { domain: "build", boundary: true });
    assert.notInclude(BODILESS, "build");

    assert.strictEqual(upgradeOp.actor, "creep");
    assert.deepEqual(upgradeOp.traits, { domain: "upgrade", boundary: true });
    assert.notInclude(BODILESS, "upgrade");

    const localSite = makeSite({ id: "ext1", room: "W1N1", structureType: STRUCTURE_EXTENSION });
    const remoteSpawnSite = makeSite({ id: "sp2", room: "W2N1", structureType: STRUCTURE_SPAWN });
    assert.strictEqual(spawnOp.id({ forId: "work:s1" } as any, "W1N1"), "spawn:work:s1");
    assert.strictEqual(workOp.id({ sourceNodeId: "s1" } as any, "W1N1"), "work:s1");
    assert.strictEqual(workOp.station({ sourceNodeId: "s1" } as any), "s1");
    assert.strictEqual(repairOp.id({} as any, "W1N1"), "repair:W1N1");
    assert.strictEqual(repairOp.station({ supply: { at: "spawn:W1N1" } } as any), "spawn:W1N1");
    assert.strictEqual(buildOp.id({ site: localSite, supply: { at: "spawn:W1N1" } } as any, "W1N1"), "build:ext1");
    assert.strictEqual(
      buildOp.id({ site: remoteSpawnSite, supply: { at: "src:r1" } } as any, "W1N1"),
      "build:sp2<src:r1"
    );
    assert.strictEqual(
      buildOp.id({ site: remoteSpawnSite, supply: { at: "src:r1" } } as any, "W2N1"),
      "build:sp2"
    );
    assert.strictEqual(buildOp.station({ site: localSite } as any), "ext1");
    assert.strictEqual(upgradeOp.id({ controllerNodeId: "ctrl:W1N1" } as any, "W1N1"), "upgrade:ctrl:W1N1");
    assert.strictEqual(upgradeOp.station({ controllerNodeId: "ctrl:W1N1" } as any), "ctrl:W1N1");
  });

  it("handles spawn score, makeOp, runOp, opsBodyList, birthDirections, and runCreepSpawning", () => {
    const body: OpsBodyShape = { work: 1, carry: 1, move: 1 };
    const hire = makeOp(
      "spawn",
      "W1N1",
      { spawnNodeId: "spawn:W1N1", at: "src:1", forId: "work:src:1", body, count: 2, walk: 10 },
      { priority: 50, replaceLead: 0 }
    );
    assert.strictEqual(hire.id, "spawn:work:src:1");
    const ttl = 1500 - 10;
    assert.closeTo(hire.score.energyEt, (200 * 2) / ttl, 1e-9);
    assert.closeTo(hire.score.spawnPartsEt, (3 * 2) / ttl, 1e-9);
    assert.strictEqual(hire.score.gives[0].at, "src:1");
    assert.strictEqual(hire.score.gives[0].rate, 2);
    assert.strictEqual(hire.score.gives[0].arrivalTtl, ttl);
    assert.strictEqual(hire.score.takes?.[0].at, "spawn:W1N1");

    const dead = spawnOp.score({
      spawnNodeId: "spawn:W1N1",
      at: "src:1",
      forId: "work:src:1",
      body: { work: 0, carry: 0, move: 1, claim: 1 },
      count: 1,
      walk: 700
    });
    assert.strictEqual(dead.energyEt, 0);
    assert.strictEqual(dead.spawnPartsEt, 0);
    assert.strictEqual(dead.gives[0].arrivalTtl, 0);

    const onStation = new Map<string, OpsBodyShape[]>([["work:src:1", [body, body]]]);
    const rep = runOp(hire, makeCtx(makeGraph("W1N1", {}), onStation));
    assert.deepEqual(rep, { gave: [{ good: "crew", at: "src:1", amount: 2 }], cpu: 0 });

    assert.deepEqual(opsBodyList({ work: 0, carry: 0, move: 2, attack: 1, heal: 1 }), [MOVE, ATTACK, MOVE, HEAL]);

    withEnv(makeFakeGame(), () => {
      const staying = { getActiveBodyparts: () => 0, ticksToLive: 500 };
      const spawnRoom = {
        name: "W1N1",
        lookForAt: (_look: string, x: number, y: number) => (x === 25 && y === 24 ? [staying] : [])
      };
      const spawnCalls: any[] = [];
      const spawn: any = {
        name: "Spawn1",
        spawning: null,
        pos: new FakeRoomPosition(25, 25, "W1N1"),
        room: spawnRoom,
        spawnCreep: (...args: any[]) => {
          spawnCalls.push(args);
          return OK;
        }
      };
      const staticHire = makeOp(
        "spawn",
        "W1N1",
        {
          spawnNodeId: "spawn:W1N1",
          at: "hub",
          forId: "haul:hub->hub",
          body: { work: 0, carry: 2, move: 0 },
          count: 1,
          walk: 0,
          posts: [
            { x: 25, y: 24 },
            { x: 26, y: 25 }
          ]
        },
        { priority: 90, replaceLead: 0 }
      );
      assert.deepEqual(birthDirections(spawn, staticHire.inputs, []), [RIGHT]);
      assert.strictEqual(
        birthDirections(spawn, { ...staticHire.inputs, posts: [{ x: 25, y: 24 }] }, []),
        null
      );
      const mobileDirs = birthDirections(spawn, hire.inputs, [{ x: 25, y: 24 }]);
      assert.isArray(mobileDirs);
      assert.notInclude(mobileDirs!, TOP);

      const eastDirs = birthDirections(spawn, hire.inputs, [], { x: 35, y: 25 });
      assert.deepEqual(eastDirs, [RIGHT, TOP_RIGHT, BOTTOM_RIGHT, TOP, BOTTOM, BOTTOM_LEFT, TOP_LEFT, LEFT]);

      const neNoTop = birthDirections(spawn, hire.inputs, [{ x: 25, y: 24 }], { x: 35, y: 15 });
      assert.strictEqual(neNoTop![0], TOP_RIGHT);
      assert.strictEqual(neNoTop![1], RIGHT);
      assert.notInclude(neNoTop!, TOP);

      const postDirs = birthDirections(spawn, { ...hire.inputs, posts: [{ x: 15, y: 25 }] }, []);
      assert.strictEqual(postDirs![0], LEFT);

      const res = runCreepSpawning(spawn, staticHire, 123, []);
      assert.isTrue(res.spawned);
      assert.strictEqual(res.name, "haul_123_Spawn1");
      assert.strictEqual(spawnCalls.length, 1);
      assert.deepEqual(spawnCalls[0][2].directions, [RIGHT]);
      assert.strictEqual(spawnCalls[0][2].memory.job, "haul:hub->hub");
      assert.strictEqual(spawnCalls[0][2].memory.opRoom, "W1N1");
      assert.strictEqual(spawnCalls[0][2].memory.spawnedAt, 123);

      spawn.spawning = { name: "busy" };
      assert.isFalse(runCreepSpawning(spawn, staticHire, 124, []).spawned);
    });
  });

  it("handles work score, makeCrewedOp, runOp, and shared claimHarvest", () => {
    const body: OpsBodyShape = { work: 1, carry: 1, move: 2 };
    const [hire, op] = makeCrewedOp(
      "work",
      "W1N1",
      {
        spawnNodeId: "spawn:W1N1",
        sourceNodeId: "src:1",
        controllerNodeId: "ctrl:W1N1",
        dist: 5,
        feedSpawn: true,
        body,
        count: 2,
        walk: 4
      },
      { priority: 70, replaceLead: 0 }
    );
    assert.strictEqual(hire.id, "spawn:work:src:1");
    assert.strictEqual(op.id, "work:src:1");
    assert.strictEqual(op.inputs.spawnNodeId, "spawn:W1N1");
    assert.strictEqual(op.score.gives.length, 2);
    assert.strictEqual(op.score.gives[0].good, "energy");
    assert.strictEqual(op.score.gives[1].good, "control");
    const bodiesEt = (2 * opsBodyCost(body)) / op.inputs.crew.arrivalTtl;
    assert.closeTo(op.score.gives[1].rate, Math.max(0, op.score.gives[0].rate - bodiesEt), 1e-9);
    assert.isFalse(scoreWork({ work: 0, carry: 1, move: 1 }, 5, 1000).ok);

    withEnv(makeFakeGame(), () => {
      const src = { id: "s1", energy: 3, pos: new FakeRoomPosition(10, 10, "W1N1") };
      const ctrl = { id: "c1", level: 2, pos: new FakeRoomPosition(12, 10, "W1N1") };
      const refill = {
        id: "sp1",
        structureType: STRUCTURE_SPAWN,
        pos: new FakeRoomPosition(11, 10, "W1N1"),
        store: makeStore({ energy: 0 }, 300)
      };
      const sourceNode = makeNode({ id: "src:1", kind: "source", room: "W1N1", x: 10, y: 10, source: src as any });
      const spawnNode = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        room: "W1N1",
        x: 11,
        y: 10,
        refills: [refill as any]
      });
      const ctrlNode = makeNode({ id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 12, y: 10, controller: ctrl as any });
      const graph = makeGraph("W1N1", {
        "src:1": sourceNode,
        "spawn:W1N1": spawnNode,
        "ctrl:W1N1": ctrlNode
      });

      const c1 = makeCreep("w1", "W1N1", 10, 11, { body: [{ type: WORK }, { type: CARRY }, { type: MOVE }], store: { energy: 0 } });
      const c2 = makeCreep("w2", "W1N1", 10, 9, { body: [{ type: WORK }, { type: CARRY }, { type: MOVE }], store: { energy: 0 } });
      const r1 = runOp(op, makeCtx(graph), c1.creep);
      const r2 = runOp(op, makeCtx(graph), c2.creep);
      assert.strictEqual(r1?.gave[0].amount, 2);
      assert.strictEqual(r2?.gave[0].amount, 1);

      const [, upgradeOnlyOp] = makeCrewedOp(
        "work",
        "W1N1",
        {
          spawnNodeId: "spawn:W1N1",
          sourceNodeId: "src:1",
          controllerNodeId: "ctrl:W1N1",
          dist: 5,
          feedSpawn: false,
          body,
          count: 1,
          walk: 4
        },
        { priority: 70, replaceLead: 0 }
      );
      const full = makeCreep("w3", "W1N1", 11, 10, {
        body: [{ type: WORK }, { type: CARRY }, { type: MOVE }],
        store: { energy: 50 },
        memory: { d: true }
      });
      const r3 = runOp(upgradeOnlyOp, makeCtx(graph), full.creep);
      assert.strictEqual(r3?.gave[1].amount, 1);
      assert.strictEqual(full.calls.transfer.length, 0);
      assert.strictEqual(full.calls.upgradeController.length, 1);

      const emptyGraph = makeGraph("W1N1", {});
      assert.isNull(runOp(op, makeCtx(emptyGraph), c1.creep));

      assert.strictEqual(claimHarvest(src as any, 5), 0);
      (global as any).Game.time = 101;
      assert.strictEqual(claimHarvest(src as any, 2), 2);
    });
  });

  it("handles repair score, makeCrewedOp, and runOp", () => {
    const body: OpsBodyShape = { work: 2, carry: 2, move: 2 };
    const [, op] = makeCrewedOp(
      "repair",
      "W1N1",
      { supply: { good: "energy", at: "spawn:W1N1", rate: 10 }, dist: 4, body, count: 1, walk: 3 },
      { priority: 60, replaceLead: 0 }
    );
    assert.strictEqual(op.id, "repair:W1N1");
    assert.strictEqual(op.score.gives[0].good, "upkeep");
    assert.strictEqual(op.score.takes?.[0].good, "energy");
    assert.strictEqual(op.score.takes?.[1].good, "crew");
    assert.isTrue(scoreRepair(body, 4, 1000, 10).ok);
    assert.isFalse(scoreRepair({ work: 0, carry: 1, move: 1 }, 4, 1000, 10).ok);

    withEnv(makeFakeGame(), () => {
      const road: any = {
        id: "road1",
        structureType: STRUCTURE_ROAD,
        hits: 1000,
        hitsMax: 5000,
        pos: new FakeRoomPosition(15, 15, "W1N1")
      };
      const supplyNode = makeNode({ id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 10, y: 10 });
      const graph = makeGraph("W1N1", { "spawn:W1N1": supplyNode }, { damagedRoads: [road] });
      const worker = makeCreep("r1", "W1N1", 15, 16, {
        body: [{ type: WORK }, { type: WORK }, { type: CARRY }, { type: MOVE }],
        store: { energy: 50 },
        capacity: 50,
        memory: { d: true }
      });
      const rep = runOp(op, makeCtx(graph), worker.creep);
      assert.strictEqual(rep?.gave[0].good, "upkeep");
      assert.strictEqual(rep?.gave[0].at, "spawn:W1N1");
      assert.strictEqual(rep?.gave[0].amount, 2);
      assert.strictEqual(worker.calls.repair.length, 1);

      const noRoadGraph = makeGraph("W1N1", { "spawn:W1N1": supplyNode }, { damagedRoads: [] });
      assert.isNull(runOp(op, makeCtx(noRoadGraph), worker.creep));
    });
  });

  it("handles build score, prepare (owed, clearSiteTile, storage, spawn naming), and runOp", () => {
    const body: OpsBodyShape = { work: 2, carry: 2, move: 2 };
    const extSite = makeSite({ id: "ext1", room: "W1N1", x: 20, y: 20, structureType: STRUCTURE_EXTENSION });
    const [, op] = makeCrewedOp(
      "build",
      "W1N1",
      { site: extSite, supply: { good: "energy", at: "src:1", rate: 6 }, dist: 3, body, count: 1, walk: 2 },
      { priority: 65, replaceLead: 0 }
    );
    assert.strictEqual(op.id, "build:ext1");
    assert.strictEqual(op.score.gives[0].good, "progress");
    assert.strictEqual(op.score.gives[0].rate, Math.min(6, scoreBuild(body, 3, op.inputs.crew.arrivalTtl, 6).outputEt));
    assert.isFalse(scoreBuild({ work: 0, carry: 1, move: 1 }, 3, 1000, 6).ok);

    const moved: DirectionConstant[] = [];
    const created: any[] = [];
    const destroyed: string[] = [];
    const blocker = {
      my: true,
      spawning: false,
      fatigue: 0,
      memory: { job: "upgrade:ctrl:W1N1" },
      getActiveBodyparts: () => 1,
      move: (d: DirectionConstant) => moved.push(d)
    };
    const container = {
      structureType: STRUCTURE_CONTAINER,
      pos: new FakeRoomPosition(20, 21, "W1N1"),
      destroy: () => destroyed.push("c1")
    };
    const roomObj: any = {
      name: "W1N1",
      controller: { pos: new FakeRoomPosition(20, 22, "W1N1") },
      getTerrain: () => ({ get: () => 0 }),
      find: () => [container],
      lookForAt: (look: string, x: number, y: number) => {
        if (look === LOOK_CREEPS && x === 20 && y === 20) return [blocker];
        if (look === LOOK_STRUCTURES && x === 20 && y === 20) return [container];
        if (look === LOOK_STRUCTURES && x === 20 && y === 21) return [{ structureType: STRUCTURE_ROAD }];
        return [];
      },
      createConstructionSite: (...args: any[]) => created.push(args)
    };
    const game = makeFakeGame(
      { W1N1: roomObj },
      { spawns: { "W1N1-spawn2": {} }, constructionSites: {} }
    );

    withEnv(game, () => {
      const builderCreep = makeCreep("b1", "W1N1", 19, 20, {
        body: [{ type: WORK }, { type: WORK }, { type: CARRY }, { type: MOVE }],
        store: { energy: 50 },
        capacity: 100,
        memory: { job: "build:ext1", d: true },
        room: roomObj
      });
      const srcNode = makeNode({ id: "src:1", kind: "source", room: "W1N1", x: 18, y: 20 });
      const standingSite: any = {
        id: "cs1",
        pos: new FakeRoomPosition(20, 20, "W1N1"),
        structureType: STRUCTURE_EXTENSION,
        progress: 0,
        progressTotal: 3000
      };
      const graph = makeGraph("W1N1", { "src:1": srcNode }, { openSites: [standingSite] });
      graph.rooms.W1N1.creeps = [builderCreep.creep];

      prepareOp(op, makeCtx(graph));
      assert.strictEqual(srcNode.owed, 100);
      assert.strictEqual(moved.length, 1);

      const rep = runOp(op, makeCtx(graph), builderCreep.creep);
      assert.strictEqual(rep?.gave[0].good, "progress");
      assert.strictEqual(rep?.gave[0].amount, 0);
      assert.strictEqual(builderCreep.calls.build.length, 0);

      blocker.memory = { job: "other" };
      const clearGraph = makeGraph("W1N1", { "src:1": srcNode }, { openSites: [standingSite] });
      roomObj.lookForAt = () => [];
      const builtRep = runOp(op, makeCtx(clearGraph), builderCreep.creep);
      assert.strictEqual(builtRep?.gave[0].amount, 10);
      assert.strictEqual(builderCreep.calls.build.length, 1);

      const storageOp = makeCrewedOp(
        "build",
        "W1N1",
        {
          site: makeSite({ id: "st1", room: "W1N1", x: 20, y: 20, structureType: STRUCTURE_STORAGE }),
          supply: { good: "energy", at: "src:1", rate: 6 },
          dist: 3,
          body,
          count: 1,
          walk: 2
        },
        { priority: 65, replaceLead: 0 }
      )[1];
      roomObj.lookForAt = (look: string) => (look === LOOK_STRUCTURES ? [container] : []);
      prepareOp(storageOp, makeCtx(makeGraph("W1N1", { "src:1": srcNode }, { openSites: [] })));
      assert.deepEqual(destroyed, ["c1"]);
      assert.strictEqual(created.length, 0);

      const spawnSiteOp = makeCrewedOp(
        "build",
        "W1N1",
        {
          site: makeSite({ id: "sp3", room: "W1N1", x: 25, y: 25, structureType: STRUCTURE_SPAWN }),
          supply: { good: "energy", at: "src:1", rate: 6 },
          dist: 3,
          body,
          count: 1,
          walk: 2
        },
        { priority: 65, replaceLead: 0 }
      )[1];
      roomObj.lookForAt = () => [];
      prepareOp(spawnSiteOp, makeCtx(makeGraph("W1N1", { "src:1": srcNode }, { openSites: [] })));
      assert.deepEqual(created, [[25, 25, STRUCTURE_SPAWN, "W1N1-spawn3"]]);
    });
  });

  it("handles upgrade score, upgradeCp, makeCrewedOp, and runOp", () => {
    const body: OpsBodyShape = { work: 2, carry: 1, move: 1 };
    const [, op] = makeCrewedOp(
      "upgrade",
      "W1N1",
      {
        controllerNodeId: "ctrl:W1N1",
        supply: { good: "energy", at: "ctrl:W1N1", rate: 10 },
        dist: 0,
        eachCap: 10,
        body,
        count: 1,
        walk: 4
      },
      { priority: 40, replaceLead: 0 }
    );
    assert.strictEqual(op.id, "upgrade:ctrl:W1N1");
    assert.strictEqual(op.score.gives[0].good, "control");
    assert.strictEqual(op.score.takes?.[0].good, "energy");
    assert.strictEqual(op.score.takes?.[1].good, "crew");

    withEnv(makeFakeGame(), () => {
      const boosted = makeCreep("u1", "W1N1", 20, 20, {
        body: [
          { type: WORK, boost: "GH" },
          { type: WORK, boost: "GH" },
          { type: CARRY },
          { type: MOVE }
        ],
        store: { energy: 50 },
        capacity: 50,
        memory: { d: true }
      });
      assert.strictEqual(upgradeCp(boosted.creep, 2, 50), 3);

      const ctrl = { id: "c1", level: 4, pos: new FakeRoomPosition(20, 21, "W1N1") };
      const store = {
        id: "st1",
        structureType: STRUCTURE_CONTAINER,
        pos: new FakeRoomPosition(20, 19, "W1N1"),
        store: makeStore({ energy: 500 }, 2000)
      };
      const ctrlNode = makeNode({
        id: "ctrl:W1N1",
        kind: "controller",
        room: "W1N1",
        x: 20,
        y: 21,
        controller: ctrl as any,
        stores: [store as any]
      });
      const graph = makeGraph("W1N1", { "ctrl:W1N1": ctrlNode });
      const rep = runOp(op, makeCtx(graph), boosted.creep);
      assert.strictEqual(rep?.gave[0].good, "control");
      assert.strictEqual(rep?.gave[0].at, "ctrl:W1N1");
      assert.strictEqual(rep?.gave[0].amount, 3);
      assert.strictEqual(boosted.calls.upgradeController.length, 1);

      assert.isNull(runOp(op, makeCtx(makeGraph("W1N1", {})), boosted.creep));
    });
  });

  it("keeps shared energy/pile helpers functioning identically", () => {
    const p1 = { amount: 25 } as Resource<RESOURCE_ENERGY>;
    const p2 = { amount: 80 } as Resource<RESOURCE_ENERGY>;
    assert.strictEqual(biggestPile([p1, p2], p => p.amount > 0), p2);
    assert.isNull(biggestPile([], () => true));

    const refill = { store: makeStore({ energy: 100 }, 300) };
    const node = makeNode({
      id: "spawn:W1N1",
      kind: "spawn",
      room: "W1N1",
      x: 10,
      y: 10,
      refills: [refill as any],
      reserve: 50
    });
    assert.strictEqual(refillNeed(node), 200);
    assert.strictEqual(heldForBodies(node), 250);

    const cFull = makeCreep("sc1", "W1N1", 10, 10, { store: { energy: 50 }, capacity: 50, memory: { d: false } });
    syncDelivery(cFull.creep);
    assert.isTrue(cFull.creep.memory.d);

    const cEmpty = makeCreep("sc2", "W1N1", 10, 10, { store: { energy: 0 }, capacity: 50, memory: { d: true } });
    syncDelivery(cEmpty.creep);
    assert.isFalse(cEmpty.creep.memory.d);
  });
});

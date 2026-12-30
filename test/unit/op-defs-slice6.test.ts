import { assert } from "chai";
import type { RunContext } from "../../src/ops/contract";
import { fillOp, runFilling as defRunFilling } from "../../src/ops/defs/fill";
import {
  haulOp,
  runHauling as defRunHauling,
  runHubKeeper as defRunHubKeeper,
  runTeller as defRunTeller,
  scoreHaul as defScoreHaul
} from "../../src/ops/defs/haul";
import {
  mineOp,
  runSourceMining as defRunSourceMining,
  scoreMine as defScoreMine,
  scoreMineRound as defScoreMineRound
} from "../../src/ops/defs/mine";
import { roadHaulOp, scoreRoadHaul as defScoreRoadHaul } from "../../src/ops/defs/roadHaul";
import {
  INTENT_CPU as sharedIntentCpu,
  boostOf as sharedBoostOf,
  claimHarvest,
  stepOffExit
} from "../../src/ops/defs/shared";
import { BODILESS, OP_TYPES, makeCrewedOp, makeOp, runOp, scoreAt, typeOf } from "../../src/ops/kinds";
import {
  INTENT_CPU,
  boostOf,
  runFilling,
  runHauling,
  runHubKeeper,
  runSourceMining,
  runTeller,
  scoreHaul,
  scoreMine,
  scoreMineRound,
  scoreRoadHaul
} from "../../src/ops/ops";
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
  getRangeTo(target: { x: number; y: number }): number {
    return Math.max(Math.abs(this.x - target.x), Math.abs(this.y - target.y));
  }
  findClosestByPath<T extends { pos: FakeRoomPosition }>(items: T[]): T | null {
    return items[0] ?? null;
  }
}

function withEnv(fakeGame: any, fn: () => void): void {
  const prevGame = (global as any).Game;
  const prevPos = (global as any).RoomPosition;
  (global as any).Game = fakeGame;
  (global as any).RoomPosition = FakeRoomPosition;
  try {
    fn();
  } finally {
    (global as any).Game = { time: -999999 };
    claimHarvest({ id: "__flush__", energy: 0 } as any, 0);
    if (prevGame === undefined) delete (global as any).Game;
    else (global as any).Game = prevGame;
    if (prevPos === undefined) delete (global as any).RoomPosition;
    else (global as any).RoomPosition = prevPos;
  }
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
    drop: [],
    suicide: []
  };
  const body = (opts.body ?? [{ type: CARRY }, { type: MOVE }]).map(p => ({
    type: p.type,
    hits: p.hits ?? 100,
    boost: p.boost
  }));
  const room = opts.room ?? {
    name: roomName,
    find: () => [],
    lookForAt: () => [],
    lookForAtArea: () => [],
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
    drop: (...args: any[]) => {
      calls.drop.push(args);
      return OK;
    },
    suicide: () => {
      calls.suicide.push(true);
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

describe("op-defs slice6 (mine, haul, roadHaul, fill)", () => {
  it("preserves OP_TYPES identity, typeOf lookup, and ops.ts re-exports", () => {
    assert.strictEqual(OP_TYPES.mine, mineOp);
    assert.strictEqual(OP_TYPES.haul, haulOp);
    assert.strictEqual(OP_TYPES.roadHaul, roadHaulOp);
    assert.strictEqual(OP_TYPES.fill, fillOp);

    assert.strictEqual(typeOf("mine"), mineOp);
    assert.strictEqual(typeOf("haul"), haulOp);
    assert.strictEqual(typeOf("roadHaul"), roadHaulOp);
    assert.strictEqual(typeOf("fill"), fillOp);

    assert.strictEqual(scoreMine, defScoreMine);
    assert.strictEqual(scoreMineRound, defScoreMineRound);
    assert.strictEqual(runSourceMining, defRunSourceMining);
    assert.strictEqual(scoreHaul, defScoreHaul);
    assert.strictEqual(runHauling, defRunHauling);
    assert.strictEqual(runHubKeeper, defRunHubKeeper);
    assert.strictEqual(runTeller, defRunTeller);
    assert.strictEqual(scoreRoadHaul, defScoreRoadHaul);
    assert.strictEqual(runFilling, defRunFilling);
    assert.strictEqual(INTENT_CPU, sharedIntentCpu);
    assert.strictEqual(boostOf, sharedBoostOf);
  });

  it("preserves descriptors, traits, BODILESS membership, id, and station", () => {
    assert.strictEqual(mineOp.actor, "creep");
    assert.deepEqual(mineOp.traits, { domain: "energy", boundary: true });
    assert.notInclude(BODILESS, "mine");
    assert.strictEqual(mineOp.station({ sourceNodeId: "src:1" } as any), "src:1");
    assert.strictEqual(mineOp.id({ sourceNodeId: "src:1" } as any, "W1N1"), "mine:src:1");

    assert.strictEqual(haulOp.actor, "creep");
    assert.deepEqual(haulOp.traits, { domain: "logistics" });
    assert.notInclude(BODILESS, "haul");
    assert.strictEqual(haulOp.station({ supply: { at: "src:1" }, toNodeId: "spawn:W1N1" } as any), "src:1");
    assert.strictEqual(haulOp.id({ supply: { at: "src:1" }, toNodeId: "spawn:W1N1" } as any, "W1N1"), "haul:src:1->spawn:W1N1");

    assert.strictEqual(roadHaulOp.actor, "creep");
    assert.deepEqual(roadHaulOp.traits, { domain: "logistics" });
    assert.notInclude(BODILESS, "roadHaul");
    assert.strictEqual(roadHaulOp.station({ supply: { at: "src:1" }, toNodeId: "spawn:W1N1" } as any), "src:1");
    assert.strictEqual(
      roadHaulOp.id({ supply: { at: "src:1" }, toNodeId: "spawn:W1N1" } as any, "W1N1"),
      "roadHaul:src:1->spawn:W1N1"
    );

    assert.strictEqual(fillOp.actor, "creep");
    assert.deepEqual(fillOp.traits, { domain: "logistics" });
    assert.notInclude(BODILESS, "fill");
    assert.strictEqual(fillOp.station({ supply: { at: "spawn:W1N1" } } as any), "spawn:W1N1");
    assert.strictEqual(fillOp.id({ supply: { at: "spawn:W1N1" } } as any, "W1N1"), "fill:spawn:W1N1");
  });

  it("handles mine score, scoreMineRound, makeCrewedOp, makeOp, scoreAt, and runOp", () => {
    const body: OpsBodyShape = { work: 5, carry: 0, move: 1 };
    const [hire, op] = makeCrewedOp(
      "mine",
      "W1N1",
      {
        spawnNodeId: "spawn:W1N1",
        sourceNodeId: "src:1",
        sourceRate: 10,
        handTo: "ctrl:W1N1",
        body,
        count: 1,
        walk: 4
      },
      { priority: 90, replaceLead: 0 }
    );
    assert.strictEqual(hire.id, "spawn:mine:src:1");
    assert.strictEqual(op.id, "mine:src:1");
    assert.strictEqual(op.score.gives[0].good, "energy");
    assert.strictEqual(op.score.gives[0].at, "ctrl:W1N1");
    assert.strictEqual(op.score.gives[0].rate, 10);
    assert.strictEqual(op.score.takes?.[0].good, "crew");

    const rebuilt = makeOp("mine", "W1N1", op.inputs, { priority: 90, replaceLead: 0 });
    assert.deepEqual(rebuilt, op);

    const capped = scoreAt(op, [
      { work: 4, carry: 0, move: 1 },
      { work: 4, carry: 0, move: 1 }
    ]);
    assert.strictEqual(capped.gives[0].rate, 10);

    const round = scoreMineRound({ work: 5, carry: 0, move: 5 }, 1400, 6000, 30);
    assert.isTrue(round.ok);
    assert.isAbove(round.outputEt, 0);

    assert.isFalse(scoreMine({ work: 0, carry: 0, move: 1 }, 1000).ok);

    withEnv(makeFakeGame(), () => {
      const src = { id: "s1", energy: 1000, pos: new FakeRoomPosition(10, 10, "W1N1") };
      const srcNode = makeNode({ id: "src:1", kind: "source", room: "W1N1", x: 10, y: 10, source: src as any });
      const { creep, calls } = makeCreep("m1", "W1N1", 10, 11, {
        body: [
          { type: WORK },
          { type: WORK },
          { type: WORK },
          { type: WORK },
          { type: WORK },
          { type: MOVE }
        ],
        memory: { job: "mine:src:1" }
      });
      const graph = makeGraph("W1N1", { "src:1": srcNode }, { rooms: { W1N1: { creeps: [creep] } } as any });
      const rep = runOp(op, makeCtx(graph), creep);
      assert.strictEqual(rep?.gave[0].good, "energy");
      assert.strictEqual(rep?.gave[0].at, "ctrl:W1N1");
      assert.strictEqual(rep?.gave[0].amount, 10);
      assert.strictEqual(calls.harvest.length, 1);

      assert.isNull(runOp(op, makeCtx(makeGraph("W1N1", {})), creep));
    });
  });

  it("handles haul score, makeCrewedOp, runOp, and teller/hubKeeper dispatch", () => {
    const body: OpsBodyShape = { work: 0, carry: 2, move: 2 };
    const [, op] = makeCrewedOp(
      "haul",
      "W1N1",
      {
        spawnNodeId: "spawn:W1N1",
        supply: { good: "energy", at: "src:1", rate: 10 },
        toNodeId: "spawn:W1N1",
        dist: 4,
        body,
        count: 1,
        walk: 4
      },
      { priority: 80, replaceLead: 0 }
    );
    assert.strictEqual(op.id, "haul:src:1->spawn:W1N1");
    assert.strictEqual(op.score.gives[0].good, "energy");
    assert.strictEqual(op.score.gives[0].at, "spawn:W1N1");
    assert.strictEqual(op.score.takes?.[0].good, "energy");
    assert.strictEqual(op.score.takes?.[0].at, "src:1");
    assert.strictEqual(op.score.takes?.[1].good, "crew");

    assert.isFalse(scoreHaul({ work: 0, carry: 0, move: 1 }, 4, 1000, 10).ok);

    withEnv(makeFakeGame(), () => {
      const srcNode = makeNode({ id: "src:1", kind: "source", room: "W1N1", x: 10, y: 10 });
      const spawnRefill = {
        id: "sp1",
        structureType: STRUCTURE_SPAWN,
        pos: new FakeRoomPosition(15, 15, "W1N1"),
        store: makeStore({ energy: 200 }, 300)
      };
      const spawnNode = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        room: "W1N1",
        x: 15,
        y: 15,
        refills: [spawnRefill as any]
      });
      const { creep, calls } = makeCreep("h1", "W1N1", 15, 14, {
        body: [{ type: CARRY }, { type: CARRY }, { type: MOVE }, { type: MOVE }],
        store: { energy: 100 },
        capacity: 100,
        memory: { d: true }
      });
      const graph = makeGraph("W1N1", { "src:1": srcNode, "spawn:W1N1": spawnNode });
      const rep = runOp(op, makeCtx(graph), creep);
      assert.strictEqual(rep?.gave[0].good, "energy");
      assert.strictEqual(rep?.gave[0].at, "spawn:W1N1");
      assert.strictEqual(rep?.gave[0].amount, 100);
      assert.strictEqual(calls.transfer.length, 1);

      assert.isNull(runOp(op, makeCtx(makeGraph("W1N1", { "src:1": srcNode })), creep));

      const hubLink = {
        id: "hl1",
        cooldown: 0,
        pos: new FakeRoomPosition(16, 15, "W1N1"),
        store: makeStore({ energy: 400 }, 800)
      };
      const bank = {
        id: "st1",
        structureType: STRUCTURE_STORAGE,
        pos: new FakeRoomPosition(14, 15, "W1N1"),
        store: makeStore({ energy: 5000 }, 100000)
      };
      const linkedHub = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        room: "W1N1",
        x: 15,
        y: 15,
        link: hubLink as any,
        stores: [bank as any],
        refills: []
      });
      const [, hubOp] = makeCrewedOp(
        "haul",
        "W1N1",
        {
          spawnNodeId: "spawn:W1N1",
          supply: { good: "energy", at: "spawn:W1N1", rate: 10 },
          toNodeId: "spawn:W1N1",
          dist: 1,
          body: { work: 0, carry: 2, move: 0 },
          count: 1,
          walk: 0
        },
        { priority: 85, replaceLead: 0 }
      );
      const teller = makeCreep("t1", "W1N1", 15, 15, {
        body: [{ type: CARRY }, { type: CARRY }],
        store: { energy: 0 },
        capacity: 100
      });
      const hubGraph = makeGraph("W1N1", { "spawn:W1N1": linkedHub });
      const tellerRep = runOp(hubOp, makeCtx(hubGraph), teller.creep);
      assert.strictEqual(tellerRep?.gave[0].at, "spawn:W1N1");
      assert.strictEqual(teller.calls.withdraw.length, 1);
      assert.strictEqual(teller.calls.withdraw[0][0], hubLink);

      const keeper = makeCreep("k1", "W1N1", 15, 15, {
        body: [{ type: CARRY }, { type: MOVE }],
        store: { energy: 0 },
        capacity: 50
      });
      const keeperRep = runOp(hubOp, makeCtx(hubGraph), keeper.creep);
      assert.strictEqual(keeperRep?.gave[0].at, "spawn:W1N1");
      assert.strictEqual(keeper.calls.withdraw.length, 1);
      assert.strictEqual(keeper.calls.withdraw[0][0], hubLink);
    });
  });

  it("handles roadHaul scoreRoadHaul, makeCrewedOp, and runOp", () => {
    const body: OpsBodyShape = { work: 0, carry: 4, move: 2 };
    assert.isFalse(scoreRoadHaul(body, 6, 1000, 10, false, 5, 0, 1).ok);
    assert.isFalse(scoreRoadHaul({ work: 0, carry: 3, move: 1 }, 6, 1000, 10, true, 5, 0, 1).ok);
    const plainScore = scoreRoadHaul(body, 6, 1000, 10, true, 5, 0, 1);
    const swampScore = scoreRoadHaul(body, 6, 1000, 10, true, 5, 2, 1);
    assert.isTrue(plainScore.ok);
    assert.isAbove(swampScore.consumes.energyEt, plainScore.consumes.energyEt);

    const [, op] = makeCrewedOp(
      "roadHaul",
      "W1N1",
      {
        spawnNodeId: "spawn:W1N1",
        supply: { good: "energy", at: "src:1", rate: 10 },
        toNodeId: "spawn:W1N1",
        dist: 6,
        tiles: 5,
        swampTiles: 1,
        body,
        count: 1,
        walk: 3
      },
      { priority: 80, replaceLead: 0 }
    );
    assert.strictEqual(op.id, "roadHaul:src:1->spawn:W1N1");
    assert.strictEqual(op.score.gives[0].good, "energy");
    assert.strictEqual(op.score.takes?.[0].good, "energy");
    assert.strictEqual(op.score.takes?.[1].good, "crew");

    withEnv(makeFakeGame(), () => {
      const srcNode = makeNode({ id: "src:1", kind: "source", room: "W1N1", x: 10, y: 10 });
      const spawnStore = {
        id: "st1",
        structureType: STRUCTURE_STORAGE,
        pos: new FakeRoomPosition(15, 15, "W1N1"),
        store: makeStore({ energy: 0 }, 100000)
      };
      const spawnNode = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        room: "W1N1",
        x: 15,
        y: 15,
        stores: [spawnStore as any]
      });
      const { creep, calls } = makeCreep("rh1", "W1N1", 15, 14, {
        body: [{ type: CARRY }, { type: CARRY }, { type: CARRY }, { type: CARRY }, { type: MOVE }, { type: MOVE }],
        store: { energy: 200 },
        capacity: 200,
        memory: { d: true }
      });
      const graph = makeGraph("W1N1", { "src:1": srcNode, "spawn:W1N1": spawnNode });
      const rep = runOp(op, makeCtx(graph), creep);
      assert.strictEqual(rep?.gave[0].good, "energy");
      assert.strictEqual(rep?.gave[0].amount, 200);
      assert.strictEqual(calls.transfer.length, 1);

      assert.isNull(runOp(op, makeCtx(makeGraph("W1N1", {})), creep));
    });
  });

  it("handles fill score, peer ordering, makeCrewedOp, runOp, and stepOffExit", () => {
    const body: OpsBodyShape = { work: 0, carry: 2, move: 1 };
    const [, op] = makeCrewedOp(
      "fill",
      "W1N1",
      {
        spawnNodeId: "spawn:W1N1",
        supply: { good: "energy", at: "spawn:W1N1", rate: 10 },
        dist: 2,
        body,
        count: 2,
        walk: 1
      },
      { priority: 95, replaceLead: 0 }
    );
    assert.strictEqual(op.id, "fill:spawn:W1N1");
    assert.strictEqual(op.score.gives[0].good, "energy");
    assert.strictEqual(op.score.gives[0].at, "spawn:W1N1");
    assert.strictEqual(op.score.takes?.[0].good, "energy");
    assert.strictEqual(op.score.takes?.[1].good, "crew");

    withEnv(makeFakeGame(), () => {
      const ext = {
        id: "ext1",
        structureType: STRUCTURE_EXTENSION,
        pos: new FakeRoomPosition(15, 14, "W1N1"),
        store: makeStore({ energy: 0 }, 50)
      };
      const storage = {
        id: "st1",
        structureType: STRUCTURE_STORAGE,
        pos: new FakeRoomPosition(14, 15, "W1N1"),
        store: makeStore({ energy: 5000 }, 100000)
      };
      const hub = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        room: "W1N1",
        x: 15,
        y: 15,
        stores: [storage as any],
        refills: [ext as any]
      });
      const peerA = makeCreep("fa", "W1N1", 15, 16, {
        name: "filler-a",
        store: { energy: 50 },
        capacity: 100,
        memory: { job: "fill:spawn:W1N1", d: true }
      });
      const peerB = makeCreep("fb", "W1N1", 15, 15, {
        name: "filler-b",
        store: { energy: 100 },
        capacity: 100,
        memory: { job: "fill:spawn:W1N1", d: true }
      });
      const graph = makeGraph(
        "W1N1",
        { "spawn:W1N1": hub },
        { rooms: { W1N1: { creeps: [peerB.creep, peerA.creep] } } as any }
      );
      const rep = runOp(op, makeCtx(graph), peerB.creep);
      assert.strictEqual(rep?.gave[0].good, "energy");
      assert.strictEqual(rep?.gave[0].at, "spawn:W1N1");
      assert.strictEqual(rep?.gave[0].amount, 50);
      assert.strictEqual(peerB.calls.transfer.length, 1);

      assert.isNull(runOp(op, makeCtx(makeGraph("W1N1", {})), peerB.creep));

      const edgeCreep = makeCreep("e1", "W1N1", 0, 25);
      stepOffExit(edgeCreep.creep, { x: 25, y: 25, room: "W1N1" }, { reusePath: 4 });
      assert.strictEqual(edgeCreep.calls.moveTo.length + edgeCreep.calls.move.length, 1);

      const innerCreep = makeCreep("e2", "W1N1", 10, 25);
      stepOffExit(innerCreep.creep, { x: 25, y: 25, room: "W1N1" }, { reusePath: 4 });
      assert.strictEqual(innerCreep.calls.moveTo.length + innerCreep.calls.move.length, 0);
    });
  });
});

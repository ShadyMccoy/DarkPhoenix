import { assert } from "chai";
import type { Crew, RunContext } from "../../src/ops/contract";
import { claimOp, runClaim as defRunClaim, scoreClaim as defScoreClaim } from "../../src/ops/defs/claim";
import { clearCoreOp, runCoreBuster as defRunCoreBuster } from "../../src/ops/defs/clearCore";
import { crossOp, runCrossing as defRunCrossing } from "../../src/ops/defs/cross";
import { guardOp, runGuard as defRunGuard } from "../../src/ops/defs/guard";
import { exitEdgeOf, moveToward, roomRaided } from "../../src/ops/defs/move";
import { reserveOp, runReserve as defRunReserve, scoreReserve as defScoreReserve } from "../../src/ops/defs/reserve";
import { runScout as defRunScout, scoutOp } from "../../src/ops/defs/scout";
import {
  CLAIM_LIFE,
  INTENT_CPU,
  crewTake,
  crewed,
  invalidScore,
  markArrived,
  nodeRange,
  opsBodyCost as sharedOpsBodyCost,
  opsPartCount as sharedOpsPartCount,
  scoreSpawn as sharedScoreSpawn
} from "../../src/ops/defs/shared";
import { runUnclaim as defRunUnclaim, unclaimOp } from "../../src/ops/defs/unclaim";
import { BODILESS, OP_TYPES, makeCrewedOp, makeOp, runOp, typeOf } from "../../src/ops/kinds";
import {
  opsBodyCost,
  opsPartCount,
  runClaim,
  runCoreBuster,
  runCrossing,
  runGuard,
  runReserve,
  runScout,
  runUnclaim,
  scoreClaim,
  scoreReserve,
  scoreSpawn
} from "../../src/ops/ops";
import { crossId } from "../../src/ops/shards";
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
  getDirectionTo(target: { x: number; y: number }): DirectionConstant {
    const dx = Math.sign(target.x - this.x);
    const dy = Math.sign(target.y - this.y);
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

class FakeCostMatrix {
  data = new Map<string, number>();
  set(x: number, y: number, v: number): void {
    this.data.set(`${x},${y}`, v);
  }
  get(x: number, y: number): number {
    return this.data.get(`${x},${y}`) ?? 0;
  }
}

function withEnv(fakeGame: any, fakeMemory: any, fn: () => void): void {
  const prevGame = (global as any).Game;
  const prevMemory = (global as any).Memory;
  const prevPos = (global as any).RoomPosition;
  const prevPF = (global as any).PathFinder;
  (global as any).Game = fakeGame;
  (global as any).Memory = fakeMemory;
  (global as any).RoomPosition = FakeRoomPosition;
  (global as any).PathFinder = {
    CostMatrix: FakeCostMatrix,
    search: (origin: FakeRoomPosition, _goals: unknown, _opts: unknown) => ({
      path: [new FakeRoomPosition(origin.x + 1, origin.y, origin.roomName)]
    })
  };
  try {
    fn();
  } finally {
    if (prevGame === undefined) delete (global as any).Game;
    else (global as any).Game = prevGame;
    if (prevMemory === undefined) delete (global as any).Memory;
    else (global as any).Memory = prevMemory;
    if (prevPos === undefined) delete (global as any).RoomPosition;
    else (global as any).RoomPosition = prevPos;
    if (prevPF === undefined) delete (global as any).PathFinder;
    else (global as any).PathFinder = prevPF;
  }
}

function makeCtx(nodes: Record<string, WorldNode>, hostiles: Record<string, Creep[]> = {}, unseen: string[] = []): RunContext {
  return {
    graph: {
      tick: 100,
      roomName: "W0N0",
      nodes,
      hostiles,
      unseen
    } as unknown as NodeGraph,
    sacs: [],
    onStation: new Map()
  };
}

function makeCreep(
  id: string,
  roomName: string,
  x: number,
  y: number,
  opts: {
    ttl?: number;
    owner?: string;
    hits?: number;
    memory?: Record<string, unknown>;
    parts?: Partial<Record<BodyPartConstant, number>>;
    structures?: any[];
    hostileStructures?: any[];
    creeps?: Creep[];
    exits?: Record<number, FakeRoomPosition[]>;
    reserveResult?: ScreepsReturnCode;
    claimResult?: ScreepsReturnCode;
    rangedResult?: ScreepsReturnCode;
    attackResult?: ScreepsReturnCode;
    log?: string[];
  } = {}
): Creep {
  const log = opts.log ?? [];
  const parts = opts.parts ?? {};
  const room = {
    name: roomName,
    find: (type: number) => {
      if (type === FIND_STRUCTURES) return opts.structures ?? [];
      if (type === FIND_HOSTILE_STRUCTURES) return opts.hostileStructures ?? [];
      if (type === FIND_CREEPS) return opts.creeps ?? [];
      if (type === FIND_MY_SPAWNS) return [];
      return opts.exits?.[type] ?? [];
    }
  };
  return {
    id,
    name: id,
    room,
    pos: new FakeRoomPosition(x, y, roomName),
    hits: opts.hits ?? 100,
    hitsMax: 100,
    spawning: false,
    ticksToLive: opts.ttl ?? 500,
    owner: { username: opts.owner ?? "me" },
    memory: { ...(opts.memory ?? {}) },
    getActiveBodyparts: (p: BodyPartConstant) => parts[p] ?? 0,
    moveTo: (target: FakeRoomPosition, moveOpts?: MoveToOpts) => {
      log.push(`moveTo:${target.roomName}:${target.x},${target.y}:${moveOpts?.range ?? ""}`);
      return OK;
    },
    move: (dir: DirectionConstant) => {
      log.push(`move:${dir}`);
      return OK;
    },
    reserveController: (ctrl: { id: string }) => {
      log.push(`reserve:${ctrl.id}`);
      return opts.reserveResult ?? OK;
    },
    claimController: (ctrl: { id: string }) => {
      log.push(`claim:${ctrl.id}`);
      return opts.claimResult ?? OK;
    },
    rangedAttack: (target: { id: string }) => {
      log.push(`ranged:${target.id}`);
      return opts.rangedResult ?? OK;
    },
    attack: (target: { id: string }) => {
      log.push(`attack:${target.id}`);
      return opts.attackResult ?? OK;
    }
  } as unknown as Creep;
}

describe("op-defs slice 3 (reserve, claim, unclaim, scout, cross, guard, clearCore)", () => {
  it("keeps OP_TYPES descriptors, traits, BODILESS, shared helpers, and ops.ts re-exports identical", () => {
    assert.strictEqual(OP_TYPES.reserve, reserveOp);
    assert.strictEqual(OP_TYPES.claim, claimOp);
    assert.strictEqual(OP_TYPES.unclaim, unclaimOp);
    assert.strictEqual(OP_TYPES.scout, scoutOp);
    assert.strictEqual(OP_TYPES.cross, crossOp);
    assert.strictEqual(OP_TYPES.guard, guardOp);
    assert.strictEqual(OP_TYPES.clearCore, clearCoreOp);

    assert.strictEqual(typeOf("reserve"), reserveOp);
    assert.strictEqual(typeOf("claim"), claimOp);
    assert.strictEqual(typeOf("unclaim"), unclaimOp);
    assert.strictEqual(typeOf("scout"), scoutOp);
    assert.strictEqual(typeOf("cross"), crossOp);
    assert.strictEqual(typeOf("guard"), guardOp);
    assert.strictEqual(typeOf("clearCore"), clearCoreOp);

    assert.strictEqual(scoreReserve, defScoreReserve);
    assert.strictEqual(runReserve, defRunReserve);
    assert.strictEqual(scoreClaim, defScoreClaim);
    assert.strictEqual(runClaim, defRunClaim);
    assert.strictEqual(runUnclaim, defRunUnclaim);
    assert.strictEqual(runScout, defRunScout);
    assert.strictEqual(runCrossing, defRunCrossing);
    assert.strictEqual(runGuard, defRunGuard);
    assert.strictEqual(runCoreBuster, defRunCoreBuster);
    assert.strictEqual(opsPartCount, sharedOpsPartCount);
    assert.strictEqual(opsBodyCost, sharedOpsBodyCost);
    assert.strictEqual(scoreSpawn, sharedScoreSpawn);

    assert.strictEqual(reserveOp.actor, "creep");
    assert.strictEqual(claimOp.actor, "creep");
    assert.strictEqual(unclaimOp.actor, "structure");
    assert.strictEqual(scoutOp.actor, "creep");
    assert.strictEqual(crossOp.actor, "creep");
    assert.strictEqual(guardOp.actor, "creep");
    assert.strictEqual(clearCoreOp.actor, "creep");

    assert.include(BODILESS, "unclaim");
    for (const k of ["reserve", "claim", "scout", "cross", "guard", "clearCore"] as const) {
      assert.notInclude(BODILESS, k);
    }

    assert.deepEqual(reserveOp.traits, { domain: "territory", dutyCycle: true });
    assert.deepEqual(claimOp.traits, { domain: "territory", boundary: true });
    assert.deepEqual(unclaimOp.traits, { domain: "territory", boundary: true });
    assert.deepEqual(scoutOp.traits, { domain: "meta" });
    assert.deepEqual(crossOp.traits, { domain: "logistics", boundary: true });
    assert.deepEqual(guardOp.traits, { domain: "defense" });
    assert.deepEqual(clearCoreOp.traits, { domain: "defense" });
  });

  it("keeps shared helpers and move helpers accurate", () => {
    const claimBody: OpsBodyShape = { work: 0, carry: 0, move: 2, claim: 2 };
    assert.strictEqual(CLAIM_LIFE, 600);
    assert.strictEqual(opsPartCount(claimBody), 4);
    assert.strictEqual(opsBodyCost(claimBody), 1300);
    assert.strictEqual(scoreSpawn(claimBody, 50).arrivalTtl, 550);
    assert.deepEqual(invalidScore("bad"), {
      ok: false,
      outputEt: 0,
      cpEt: 0,
      consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: 0 },
      value: 0,
      note: "bad"
    });
    const fakeCrew = { good: "crew", at: "s1", rate: 2, body: claimBody, walk: 10, arrivalTtl: 590 } as Crew;
    assert.deepEqual(crewTake(fakeCrew), { good: "crew", at: "s1", rate: 2 });
    assert.deepEqual(crewed("room", "s1", fakeCrew, () => ({ ...invalidScore("x"), outputEt: 3, consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: 0.5 } })), {
      gives: [{ good: "room", at: "s1", rate: 6 }],
      takes: [{ good: "crew", at: "s1", rate: 2 }],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: 0.5
    });

    assert.strictEqual(exitEdgeOf({ x: 0, y: 10 })?.dir, LEFT);
    assert.strictEqual(exitEdgeOf({ x: 49, y: 10 })?.dir, RIGHT);
    assert.strictEqual(exitEdgeOf({ x: 10, y: 0 })?.dir, TOP);
    assert.strictEqual(exitEdgeOf({ x: 10, y: 49 })?.dir, BOTTOM);
    assert.isNull(exitEdgeOf({ x: 10, y: 10 }));

    let clock = 0;
    withEnv(
      {
        time: 900100,
        cpu: { getUsed: () => ++clock },
        rooms: {},
        map: { findRoute: () => [], describeExits: () => ({}) }
      },
      { opsRooms: { W9N9: { raid: { until: 900150 } } } },
      () => {
        const creep = makeCreep("c1", "W0N0", 10, 10);
        assert.strictEqual(nodeRange(creep, { x: 12, y: 15, room: "W0N0" }), 5);
        assert.strictEqual(nodeRange(creep, { x: 10, y: 10, room: "W1N0" }), Infinity);
        assert.strictEqual(markArrived(creep), 500);
        assert.isUndefined(markArrived(creep));
        assert.isTrue(roomRaided("W9N9"));
        assert.isFalse(roomRaided("W8N8"));
        assert.isTrue(moveToward(creep, { x: 10, y: 10, room: "W0N0" }, 0));
      }
    );
  });

  it("handles reserve id, station, score, makeOp, makeCrewedOp, run, and runOp", () => {
    const body: OpsBodyShape = { work: 0, carry: 0, move: 2, claim: 2 };
    const [, op] = makeCrewedOp(
      "reserve",
      "W0N0",
      { spawnNodeId: "sp:1", body, count: 1, walk: 50, controllerNodeId: "ctrl:W1N0", sources: 2 },
      { priority: 2, replaceLead: 20 }
    );
    assert.strictEqual(reserveOp.station(op.inputs), "ctrl:W1N0");
    assert.strictEqual(reserveOp.id(op.inputs, "W0N0"), "reserve:ctrl:W1N0");
    assert.strictEqual(op.id, "reserve:ctrl:W1N0");
    assert.deepEqual(op.score, reserveOp.score(op.inputs));
    const expectedScore = scoreReserve(body, 50, 2);
    assert.isTrue(expectedScore.ok);
    assert.strictEqual(expectedScore.arrivalTtl, 550);
    assert.strictEqual(expectedScore.outputEt, 10);
    assert.strictEqual(op.score.cpuPerBody, expectedScore.consumes.cpuPerTick);
    assert.isFalse(scoreReserve({ work: 0, carry: 0, move: 1 }, 10, 2).ok);
    assert.isFalse(scoreReserve(body, 600, 2).ok);
    assert.isFalse(scoreReserve(body, 10, 0).ok);

    let clock = 0;
    withEnv(
      { time: 10, cpu: { getUsed: () => ++clock }, rooms: {}, map: { findRoute: () => [], describeExits: () => ({}) } },
      {},
      () => {
        const log: string[] = [];
        const ctrl = { id: "c1", reservation: { username: "me", ticksToEnd: 100 } } as StructureController;
        const ctrlNode = { id: "ctrl:W1N0", kind: "controller", room: "W1N0", x: 10, y: 10, controller: ctrl } as WorldNode;

        const far = makeCreep("r1", "W1N0", 15, 10, { parts: { [CLAIM]: 2 }, log });
        const moved = runOp(op, makeCtx({ "ctrl:W1N0": ctrlNode }), far);
        assert.deepEqual(moved?.gave, [{ good: "claim", at: "ctrl:W1N0", amount: 0 }]);
        assert.isUndefined(moved?.deliveredTtl);
        assert.deepEqual(log, ["moveTo:W1N0:10,10:"]);

        log.length = 0;
        const near = makeCreep("r2", "W1N0", 11, 10, { ttl: 540, parts: { [CLAIM]: 2 }, log });
        const reserved = runOp(op, makeCtx({ "ctrl:W1N0": ctrlNode }), near);
        assert.deepEqual(reserved?.gave, [{ good: "claim", at: "ctrl:W1N0", amount: 2 }]);
        assert.strictEqual(reserved?.deliveredTtl, 540);
        assert.deepEqual(log, ["reserve:c1"]);

        log.length = 0;
        const fullCtrl = { id: "c1", reservation: { username: "me", ticksToEnd: 4996 } } as StructureController;
        const fullNode = { ...ctrlNode, controller: fullCtrl } as WorldNode;
        const capped = runReserve(fullNode, near);
        assert.deepEqual(capped.gave, [{ good: "claim", at: "ctrl:W1N0", amount: 0 }]);
        assert.isUndefined(capped.deliveredTtl);
        assert.lengthOf(log, 0);

        assert.isNull(runOp(op, makeCtx({}), near));
      }
    );
  });

  it("a claimer wears down the Invaders' reservation, never another player's, and claims once it is gone", () => {
    withEnv(
      { time: 10, cpu: { getUsed: () => 0 }, rooms: {}, map: { findRoute: () => [], describeExits: () => ({}) } },
      {},
      () => {
        const did: string[] = [];
        const at = (username?: string): WorldNode =>
          ({
            id: "ctrl:W2N0",
            kind: "controller",
            room: "W2N0",
            x: 20,
            y: 20,
            controller: { id: "c2", reservation: username && { username, ticksToEnd: 9 } }
          } as unknown as WorldNode);
        const creep = makeCreep("cl9", "W2N0", 21, 20, {}) as any;
        creep.attackController = () => (did.push("attack"), OK);
        const claim = creep.claimController;
        creep.claimController = (c: StructureController) => (did.push("claim"), claim.call(creep, c));
        assert.equal(runClaim(at("Invader"), creep).gave[0].amount, 0);
        runClaim(at("Alice"), creep);
        assert.equal(runClaim(at(), creep).gave[0].amount, 1);
        assert.deepEqual(did, ["attack", "claim", "claim"]);
      }
    );
  });

  it("handles claim id, station, score, makeOp, makeCrewedOp, run, and runOp", () => {
    const body: OpsBodyShape = { work: 0, carry: 0, move: 1, claim: 1 };
    const [, op] = makeCrewedOp(
      "claim",
      "W0N0",
      { spawnNodeId: "sp:1", body, count: 1, walk: 20, controllerNodeId: "ctrl:W2N0" },
      { priority: 3, replaceLead: 0 }
    );
    assert.strictEqual(claimOp.station(op.inputs), "ctrl:W2N0");
    assert.strictEqual(claimOp.id(op.inputs, "W0N0"), "claim:ctrl:W2N0");
    assert.strictEqual(op.id, "claim:ctrl:W2N0");
    assert.deepEqual(op.score, claimOp.score(op.inputs));
    assert.isTrue(scoreClaim(body, 20).ok);
    assert.isFalse(scoreClaim({ work: 0, carry: 0, move: 1 }, 20).ok);

    let clock = 0;
    withEnv(
      { time: 10, cpu: { getUsed: () => ++clock }, rooms: {}, map: { findRoute: () => [], describeExits: () => ({}) } },
      {},
      () => {
        const log: string[] = [];
        const ctrl = { id: "c2" } as StructureController;
        const ctrlNode = { id: "ctrl:W2N0", kind: "controller", room: "W2N0", x: 20, y: 20, controller: ctrl } as WorldNode;

        const far = makeCreep("cl1", "W2N0", 25, 20, { log });
        assert.deepEqual(runOp(op, makeCtx({ "ctrl:W2N0": ctrlNode }), far)?.gave, [{ good: "room", at: "ctrl:W2N0", amount: 0 }]);
        assert.deepEqual(log, ["moveTo:W2N0:20,20:"]);

        log.length = 0;
        const near = makeCreep("cl2", "W2N0", 21, 20, { ttl: 510, log });
        const first = runOp(op, makeCtx({ "ctrl:W2N0": ctrlNode }), near);
        assert.deepEqual(first?.gave, [{ good: "room", at: "ctrl:W2N0", amount: 1 }]);
        assert.strictEqual(first?.deliveredTtl, 510);
        const second = runClaim(ctrlNode, near);
        assert.isUndefined(second.deliveredTtl);

        const failCreep = makeCreep("cl3", "W2N0", 21, 20, { claimResult: ERR_GCL_NOT_ENOUGH });
        assert.deepEqual(runClaim(ctrlNode, failCreep).gave, [{ good: "room", at: "ctrl:W2N0", amount: 0 }]);
        assert.isNull(runOp(op, makeCtx({}), near));
      }
    );
  });

  it("handles unclaim id, score, makeOp, run, and runOp", () => {
    const inputs = { controllerNodeId: "ctrl:c9", room: "W3N0" };
    const op = makeOp("unclaim", "W0N0", inputs, { priority: 1, replaceLead: 0 });
    assert.strictEqual(unclaimOp.id(inputs, "W0N0"), "unclaim:W3N0");
    assert.strictEqual(op.id, "unclaim:W3N0");
    assert.deepEqual(op.score, {
      gives: [{ good: "room", at: "ctrl:c9", rate: 0 }],
      takes: [],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: INTENT_CPU
    });

    const memory = { opsWorld: { "ctrl:c9": { owned: true } } };
    withEnv(
      {
        rooms: {
          W3N0: { controller: { id: "c9", my: true, unclaim: () => OK } },
          W4N0: { controller: { id: "c10", my: false, unclaim: () => OK } }
        }
      },
      memory,
      () => {
        assert.isFalse(runUnclaim(undefined));
        assert.isFalse(runUnclaim({ id: "c10", my: false, unclaim: () => OK } as unknown as StructureController));
        assert.isFalse(
          runUnclaim({ id: "c11", my: true, unclaim: () => ERR_NOT_OWNER } as unknown as StructureController)
        );
        const res = runOp(op, makeCtx({}));
        assert.deepEqual(res, { gave: [{ good: "room", at: "ctrl:c9", amount: 1 }], cpu: INTENT_CPU });
        assert.isFalse(memory.opsWorld["ctrl:c9"].owned);
        const missOp = makeOp("unclaim", "W0N0", { controllerNodeId: "ctrl:c10", room: "W4N0" }, { priority: 1, replaceLead: 0 });
        assert.isNull(runOp(missOp, makeCtx({})));
      }
    );
  });

  it("handles scout id, station, score, makeCrewedOp, run, and runOp", () => {
    const body: OpsBodyShape = { work: 0, carry: 0, move: 1 };
    const [, op] = makeCrewedOp(
      "scout",
      "W0N0",
      { spawnNodeId: "sp:1", body, count: 1, walk: 0, homeNodeId: "sp:1" },
      { priority: 1, replaceLead: 0 }
    );
    assert.strictEqual(scoutOp.station(op.inputs), "sp:1");
    assert.strictEqual(scoutOp.id(op.inputs, "W0N0"), "scout:W0N0");
    assert.strictEqual(op.id, "scout:W0N0");
    assert.deepEqual(op.score, scoutOp.score(op.inputs));
    assert.strictEqual(op.score.gives[0].rate, 1 / 50);
    assert.strictEqual(op.score.cpuPerBody, 0.2);

    let clock = 0;
    withEnv(
      {
        time: 50,
        cpu: { getUsed: () => ++clock },
        rooms: {},
        map: {
          findRoute: (from: string, to: string) =>
            from === "W0N0" && to === "W1N0" ? [{ exit: FIND_EXIT_LEFT, room: "W1N0" }] : [{ exit: FIND_EXIT_LEFT, room: "W1N0" }, { exit: FIND_EXIT_LEFT, room: "W2N0" }],
          describeExits: () => ({})
        }
      },
      { opsRooms: { W0N0: { gates: [{ x: 12, y: 12, to: { shard: "shard1", room: "W0N0" } }] } } },
      () => {
        const log: string[] = [];
        const homeNode = { id: "sp:1", kind: "spawn", room: "W0N0", x: 25, y: 25 } as WorldNode;
        const creep = makeCreep("sc1", "W0N0", 20, 20, { memory: { look: "W0N0" }, log });
        const seen = runOp(op, makeCtx({ "sp:1": homeNode }, {}, ["shard1/W0N0"]), creep);
        assert.deepEqual(seen?.gave, [{ good: "sight", at: "sp:1", amount: 1 }]);
        assert.isTrue(creep.memory.arrived);
        assert.strictEqual(creep.memory.look, "shard1/W0N0");
        assert.deepEqual(log, ["moveTo:W0N0:12,12:"]);

        log.length = 0;
        const idle = makeCreep("sc2", "W0N0", 1, 1, { log });
        const empty = runScout("sp:1", [], idle);
        assert.deepEqual(empty.gave, [{ good: "sight", at: "sp:1", amount: 0 }]);
        assert.deepEqual(log, ["moveTo:W0N0:25,25:"]);

        assert.isNull(runOp(op, makeCtx({}), idle));
      }
    );
  });

  it("handles cross id, station, score, makeCrewedOp, run, and runOp", () => {
    const body: OpsBodyShape = { work: 0, carry: 0, move: 1 };
    const [, op] = makeCrewedOp(
      "cross",
      "W0N0",
      { spawnNodeId: "sp:1", body, count: 1, walk: 10, to: "shard1/W5N5", trade: "pioneer" },
      { priority: 1, replaceLead: 0 }
    );
    assert.strictEqual(crossOp.station(op.inputs), "shard1/W5N5");
    assert.strictEqual(crossOp.id(op.inputs, "W0N0"), crossId("pioneer", "shard1/W5N5"));
    assert.strictEqual(op.id, crossId("pioneer", "shard1/W5N5"));
    assert.deepEqual(op.score, crossOp.score(op.inputs));
    assert.strictEqual(op.score.cpuPerBody, INTENT_CPU);

    let clock = 0;
    withEnv(
      { time: 10, cpu: { getUsed: () => ++clock }, rooms: {}, map: { findRoute: () => [], describeExits: () => ({}) } },
      {},
      () => {
        const creep = makeCreep("cr1", "W0N0", 10, 10);
        assert.isNull(runOp(op, makeCtx({}), creep));
      }
    );

    withEnv(
      { time: 10, cpu: { getUsed: () => ++clock }, rooms: {}, map: { findRoute: () => [], describeExits: () => ({}) } },
      { opsRooms: { W0N0: { gates: [{ x: 10, y: 10, to: { shard: "shard1", room: "W5N5" } }] } } },
      () => {
        const log: string[] = [];
        const creep = makeCreep("cr2", "W0N0", 11, 10, { log });
        const first = runOp(op, makeCtx({}), creep);
        assert.deepEqual(first?.gave, [{ good: "crew", at: "shard1/W5N5", amount: 1 }]);
        assert.isTrue(creep.memory.arrived);
        assert.deepEqual(log, ["moveTo:W0N0:10,10:"]);

        const second = runCrossing("shard1/W5N5", creep);
        assert.deepEqual(second?.gave, [{ good: "crew", at: "shard1/W5N5", amount: 0 }]);
      }
    );
  });

  it("handles guard id, station, score, makeCrewedOp, run, and runOp", () => {
    const body: OpsBodyShape = { work: 0, carry: 0, move: 2, ranged: 2 };
    const [, op] = makeCrewedOp(
      "guard",
      "W0N0",
      { spawnNodeId: "sp:1", body, count: 2, walk: 10, room: "W1N0" },
      { priority: 5, replaceLead: 10 }
    );
    assert.strictEqual(guardOp.station(op.inputs), "W1N0");
    assert.strictEqual(guardOp.id(op.inputs, "W0N0"), "guard:W1N0");
    assert.strictEqual(op.id, "guard:W1N0");
    assert.deepEqual(op.score, guardOp.score(op.inputs));
    assert.strictEqual(op.score.gives[0].rate, 40);
    assert.strictEqual(op.score.cpuPerBody, 0.4);

    let clock = 0;
    const peer = makeCreep("g2", "W0N0", 40, 40, { memory: { job: "guard:W1N0" } });
    withEnv(
      {
        time: 20,
        cpu: { getUsed: () => ++clock },
        creeps: { g2: peer },
        rooms: {},
        map: {
          findRoute: () => [{ exit: FIND_EXIT_LEFT, room: "W1N0" }],
          describeExits: () => ({})
        }
      },
      {},
      () => {
        const log: string[] = [];
        const waiting = makeCreep("g1", "W0N0", 10, 10, {
          ttl: 500,
          memory: { job: "guard:W1N0" },
          exits: { [FIND_EXIT_LEFT]: [new FakeRoomPosition(0, 25, "W0N0")] },
          log
        });
        runGuard("W1N0", [], waiting);
        assert.deepEqual(log, ["moveTo:W0N0:0,25:"]);

        log.length = 0;
        const weak = makeCreep("h1", "W1N0", 12, 10, { hits: 50 });
        const strong = makeCreep("h2", "W1N0", 13, 10, { hits: 200 });
        const defender = makeCreep("g3", "W1N0", 10, 10, { ttl: 480, parts: { [RANGED_ATTACK]: 2 }, log });
        const fought = runOp(op, makeCtx({}, { W1N0: [strong, weak] }), defender);
        assert.deepEqual(fought?.gave, [{ good: "damage", at: "W1N0", amount: 20 }]);
        assert.strictEqual(fought?.deliveredTtl, 480);
        assert.deepEqual(log, ["ranged:h1", `move:${RIGHT}`]);

        log.length = 0;
        const distant = makeCreep("h3", "W1N0", 30, 30);
        const chased = runGuard("W1N0", [distant], defender);
        assert.deepEqual(chased.gave, [{ good: "damage", at: "W1N0", amount: 0 }]);
        assert.isUndefined(chased.deliveredTtl);
        assert.deepEqual(log, ["moveTo:W1N0:30,30:"]);

        log.length = 0;
        const patrol = makeCreep("g4", "W1N0", 1, 1, { memory: { arrived: true }, log });
        runGuard("W1N0", [], patrol);
        assert.deepEqual(log, ["moveTo:W1N0:25,25:"]);
      }
    );
  });

  it("handles clearCore id, station, score, makeCrewedOp, run, and runOp", () => {
    const body: OpsBodyShape = { work: 0, carry: 0, move: 2, attack: 2 };
    const [, op] = makeCrewedOp(
      "clearCore",
      "W0N0",
      { spawnNodeId: "sp:1", body, count: 1, walk: 10, room: "W1N0", x: 15, y: 20 },
      { priority: 4, replaceLead: 0 }
    );
    assert.strictEqual(clearCoreOp.station(op.inputs), "W1N0");
    assert.strictEqual(clearCoreOp.id(op.inputs, "W0N0"), "clearCore:W1N0");
    assert.strictEqual(op.id, "clearCore:W1N0");
    assert.deepEqual(op.score, clearCoreOp.score(op.inputs));
    assert.strictEqual(op.score.gives[0].rate, 60);
    assert.strictEqual(op.score.cpuPerBody, 0.3);

    let clock = 0;
    withEnv(
      { time: 900400, cpu: { getUsed: () => ++clock }, rooms: {}, map: { findRoute: () => [], describeExits: () => ({}) } },
      {},
      () => {
        const log: string[] = [];
        const outside = makeCreep("b0", "W0N0", 25, 25, { log });
        runOp(op, makeCtx({}), outside);
        assert.deepEqual(log, ["moveTo:W1N0:15,20:1"]);

        log.length = 0;
        const core0 = { id: "ic0", structureType: STRUCTURE_INVADER_CORE, level: 0, pos: new FakeRoomPosition(15, 20, "W1N0") };
        const core1 = { id: "ic1", structureType: STRUCTURE_INVADER_CORE, level: 1, pos: new FakeRoomPosition(14, 20, "W1N0") };
        const hitter = makeCreep("b1", "W1N0", 14, 20, {
          ttl: 450,
          parts: { [ATTACK]: 2 },
          hostileStructures: [core1, core0],
          log
        });
        const hit = runOp(op, makeCtx({}), hitter);
        assert.deepEqual(hit?.gave, [{ good: "damage", at: "W1N0", amount: 60 }]);
        assert.strictEqual(hit?.deliveredTtl, 450);
        assert.deepEqual(log, ["attack:ic0"]);

        log.length = 0;
        const farBuster = makeCreep("b2", "W1N0", 10, 10, { hostileStructures: [core0], log });
        runCoreBuster("W1N0", { x: 1, y: 1 }, farBuster);
        assert.deepEqual(log, ["moveTo:W1N0:15,20:"]);

        log.length = 0;
        const noCore = makeCreep("b3", "W1N0", 10, 10, { hostileStructures: [core1], log });
        runCoreBuster("W1N0", { x: 15, y: 20 }, noCore);
        assert.deepEqual(log, ["moveTo:W1N0:15,20:"]);
      }
    );
  });
});

import { assert } from "chai";
import { runClaim } from "../../src/ops/defs/claim";
import { runReserve } from "../../src/ops/defs/reserve";
import { runScout } from "../../src/ops/defs/scout";
import { CONTROLLER_SIGN, needsControllerSign, signIfOther } from "../../src/ops/defs/shared";
import { runUpgrading } from "../../src/ops/defs/upgrade";
import type { WorldNode } from "../../src/ops/types";

Object.assign(global, require("@screeps/common/lib/constants"));

function withEnv(game: Record<string, unknown>, memory: Record<string, unknown>, fn: () => void): void {
  const g = global as Record<string, unknown>;
  const prevGame = g.Game;
  const prevMemory = g.Memory;
  const prevRP = g.RoomPosition;
  g.Game = game;
  g.Memory = memory;
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
    getRangeTo(t: { x: number; y: number }): number {
      return Math.max(Math.abs(this.x - t.x), Math.abs(this.y - t.y));
    }
  };
  try {
    fn();
  } finally {
    g.Game = prevGame;
    g.Memory = prevMemory;
    g.RoomPosition = prevRP;
  }
}

function makeController(
  roomName: string,
  x: number,
  y: number,
  opts: {
    owner?: string;
    sign?: { username: string; text: string; time: number; datetime: Date };
    reservation?: { username: string; ticksToEnd: number };
    level?: number;
  } = {}
): StructureController {
  return {
    id: "ctrl1" as Id<StructureController>,
    pos: { x, y, roomName },
    level: opts.level ?? 0,
    owner: opts.owner ? { username: opts.owner } : undefined,
    reservation: opts.reservation,
    sign: opts.sign
  } as unknown as StructureController;
}

function makeCreep(
  roomName: string,
  x: number,
  y: number,
  opts: {
    owner?: string;
    controller?: StructureController;
    log?: string[];
    energy?: number;
    memory?: CreepMemory;
    work?: number;
    claim?: number;
  } = {}
): Creep {
  const log = opts.log ?? [];
  const energy = opts.energy ?? 0;
  return {
    name: "c1",
    owner: { username: opts.owner ?? "me" },
    ticksToLive: 500,
    memory: opts.memory ?? {},
    pos: {
      x,
      y,
      roomName,
      getRangeTo: (t: { x: number; y: number }) => Math.max(Math.abs(x - t.x), Math.abs(y - t.y)),
      isEqualTo: (t: { x: number; y: number }) => x === t.x && y === t.y
    },
    room: {
      name: roomName,
      controller: opts.controller
    },
    store: Object.assign(
      { [RESOURCE_ENERGY]: energy },
      {
        getFreeCapacity: () => 50 - energy
      }
    ),
    body: [],
    getActiveBodyparts: (part: BodyPartConstant) => {
      if (part === WORK) return opts.work ?? 1;
      if (part === CLAIM) return opts.claim ?? 1;
      if (part === MOVE) return 1;
      return 0;
    },
    signController: (_ctrl: StructureController, text: string) => {
      log.push(`sign:${text}`);
      return OK;
    },
    claimController: () => {
      log.push("claim");
      return OK;
    },
    reserveController: () => {
      log.push("reserve");
      return OK;
    },
    upgradeController: () => {
      log.push("upgrade");
      return OK;
    },
    moveTo: (target: { x?: number; y?: number; pos?: { x: number; y: number } }) => {
      const tx = target.pos ? target.pos.x : target.x;
      const ty = target.pos ? target.pos.y : target.y;
      log.push(`moveTo:${tx},${ty}`);
      return OK;
    }
  } as unknown as Creep;
}

const baseGame = {
  time: 100,
  cpu: { getUsed: () => 0 },
  rooms: {},
  map: {
    findRoute: () => [],
    describeExits: () => ({})
  }
};

describe("controller signing", () => {
  it("uses '96' as the configured CONTROLLER_SIGN", () => {
    assert.strictEqual(CONTROLLER_SIGN, "96");
  });

  it("signs unsigned and other players' controllers, leaving own signs untouched", () => {
    const unsigned = makeController("W1N1", 10, 10);
    const other = makeController("W1N1", 10, 10, {
      sign: { username: "rival", text: "annoying", time: 1, datetime: new Date() }
    });
    const mine = makeController("W1N1", 10, 10, {
      sign: { username: "me", text: "custom old sign", time: 1, datetime: new Date() }
    });

    const log: string[] = [];
    const creep = makeCreep("W1N1", 10, 11, { log });

    assert.isTrue(needsControllerSign(creep, unsigned));
    assert.isTrue(signIfOther(creep, unsigned));
    assert.isTrue(needsControllerSign(creep, other));
    assert.isTrue(signIfOther(creep, other));
    assert.isFalse(needsControllerSign(creep, mine));
    assert.isFalse(signIfOther(creep, mine));
    assert.deepEqual(log, [`sign:${CONTROLLER_SIGN}`, `sign:${CONTROLLER_SIGN}`]);
  });

  it("signs during claim and reserve at range 1 even when reservation is full", () => {
    withEnv(baseGame, {}, () => {
      const ctrl = makeController("W1N1", 10, 10, {
        sign: { username: "rival", text: "hi", time: 1, datetime: new Date() }
      });
      const node = { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 10, y: 10, controller: ctrl } as WorldNode;

      const claimLog: string[] = [];
      runClaim(node, makeCreep("W1N1", 11, 11, { controller: ctrl, log: claimLog }));
      assert.deepEqual(claimLog, [`sign:${CONTROLLER_SIGN}`, "claim"]);

      const fullCtrl = makeController("W1N1", 10, 10, {
        reservation: { username: "me", ticksToEnd: 4999 },
        sign: { username: "Screeps", text: "reserved", time: 1, datetime: new Date() }
      });
      const fullNode = {
        id: "ctrl:W1N1",
        kind: "controller",
        room: "W1N1",
        x: 10,
        y: 10,
        controller: fullCtrl
      } as WorldNode;
      const reserveLog: string[] = [];
      runReserve(fullNode, makeCreep("W1N1", 11, 11, { controller: fullCtrl, log: reserveLog }));
      assert.deepEqual(reserveLog, [`sign:${CONTROLLER_SIGN}`]);
    });
  });

  it("signs from runUpgrading only when adjacent (range <= 1)", () => {
    withEnv(baseGame, {}, () => {
      const ctrl = makeController("W1N1", 10, 10, {
        owner: "me",
        level: 2,
        sign: { username: "rival", text: "nope", time: 1, datetime: new Date() }
      });
      const node = { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 10, y: 10, controller: ctrl } as WorldNode;

      const farLog: string[] = [];
      runUpgrading(node, node, makeCreep("W1N1", 12, 10, { controller: ctrl, energy: 20, log: farLog }));
      assert.notInclude(farLog, `sign:${CONTROLLER_SIGN}`);

      const nearLog: string[] = [];
      runUpgrading(node, node, makeCreep("W1N1", 11, 10, { controller: ctrl, energy: 20, log: nearLog }));
      assert.include(nearLog, `sign:${CONTROLLER_SIGN}`);
      assert.include(nearLog, "upgrade");
    });
  });

  it("detours scouts to sign neutral controllers and skips hostile or own-signed ones", () => {
    withEnv(baseGame, {}, () => {
      const neutral = makeController("W1N1", 30, 30, {
        sign: { username: "rival", text: "old", time: 1, datetime: new Date() }
      });
      const log: string[] = [];
      const scout = makeCreep("W1N1", 10, 10, { controller: neutral, log });
      runScout("sp:1", [], scout);
      assert.deepEqual(log, ["moveTo:30,30"]);

      log.length = 0;
      const adjScout = makeCreep("W1N1", 29, 30, { controller: neutral, log });
      runScout("sp:1", ["W2N1"], adjScout);
      assert.deepEqual(log, [`sign:${CONTROLLER_SIGN}`, "moveTo:25,25"]);
      assert.strictEqual(adjScout.memory.look, "W2N1");

      log.length = 0;
      const hostile = makeController("W1N1", 30, 30, { owner: "enemy" });
      runScout("sp:1", ["W2N1"], makeCreep("W1N1", 10, 10, { controller: hostile, log }));
      assert.deepEqual(log, ["moveTo:25,25"]);

      log.length = 0;
      const mine = makeController("W1N1", 30, 30, {
        sign: { username: "me", text: "keep me", time: 1, datetime: new Date() }
      });
      runScout("sp:1", ["W2N1"], makeCreep("W1N1", 10, 10, { controller: mine, log }));
      assert.deepEqual(log, ["moveTo:25,25"]);
    });
  });

  it("gives up signing when scout makes no progress toward a walled-off controller", () => {
    withEnv(baseGame, {}, () => {
      const neutral = makeController("W1N1", 30, 30);
      const log: string[] = [];
      const scout = makeCreep("W1N1", 10, 10, { controller: neutral, log });
      for (let i = 0; i < 6; i++) {
        log.length = 0;
        runScout("sp:1", ["W2N1"], scout);
      }
      assert.deepEqual(log, ["moveTo:25,25"]);
      assert.isBelow(scout.memory.sign!.s, 0);
    });
  });
});

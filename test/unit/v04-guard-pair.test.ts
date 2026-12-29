/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runGuard } from "../../src/ops/ops";
import { guardCrew } from "../../src/sizing";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

const pairs = (n: number) => ({ work: 0, carry: 0, move: n, ranged: n });

describe("guardCrew parallel pairs (V04)", () => {
  const smallMeleeHealer = { hits: 2000, shots: 10, heal: 60 };

  it("pairs two 6R6M guards at RCL4 (1300e) against smallMelee + smallHealer when most=2", () => {
    assert.deepEqual(guardCrew(1300, smallMeleeHealer, 2), { body: pairs(6), count: 2 });
  });

  it("still returns null for the same case when most=1", () => {
    assert.isNull(guardCrew(1300, smallMeleeHealer, 1));
  });

  it("preserves single-guard sizing when one guard already beats foe.heal", () => {
    assert.deepEqual(guardCrew(1800, smallMeleeHealer, 2), { body: pairs(8), count: 1 });
    assert.deepEqual(guardCrew(5000, { hits: 1000, shots: 10, heal: 0 }, 2), { body: pairs(3), count: 1 });
    assert.deepEqual(guardCrew(600, { hits: 1000, shots: 30, heal: 0 }, 2), { body: pairs(3), count: 2 });
  });

  it("picks the smallest k in [2, most] needed to out-damage foe.heal", () => {
    assert.isNull(guardCrew(800, { hits: 2000, shots: 10, heal: 90 }, 2));
    assert.deepEqual(guardCrew(800, { hits: 2000, shots: 10, heal: 90 }, 3), { body: pairs(4), count: 3 });
  });

  it("returns null when even most guards cannot beat foe.heal or exceed TTL/time", () => {
    assert.isNull(guardCrew(1300, { hits: 2000, shots: 10, heal: 120 }, 2));
    assert.isNull(guardCrew(1300, { hits: 2000, shots: 0, heal: 119 }, 2));
    assert.isNull(guardCrew(1300, { hits: 2000, shots: 100, heal: 60 }, 2));
  });
});

describe("runGuard pair rallying (V04)", () => {
  const g = global as any;
  const oldGame = g.Game;
  const oldRoomPosition = g.RoomPosition;

  const makeCreep = (
    name: string,
    roomName: string,
    x: number,
    y: number,
    extra: { job?: string; spawning?: boolean; ttl?: number } = {},
    moved: Array<{ roomName: string; x: number; y: number; opts?: any }> = []
  ): any => {
    const pos = { x, y, roomName, getRangeTo: (t: any) => Math.max(Math.abs(x - t.x), Math.abs(y - t.y)) };
    const room = {
      name: roomName,
      find: (type: number) => (type === g.FIND_EXIT_LEFT ? [{ x: 0, y: 24, roomName }, { x: 0, y: 25, roomName }] : [])
    };
    return {
      name,
      room,
      pos,
      spawning: extra.spawning ?? false,
      ticksToLive: extra.ttl ?? 1400,
      memory: { job: extra.job ?? "guard:W2N1" },
      moveTo: (target: any, opts?: any) => {
        moved.push({ roomName: target.roomName, x: target.x, y: target.y, opts });
        return 0;
      },
      rangedAttack: () => 0,
      getActiveBodyparts: () => 6
    };
  };

  before(() => {
    for (const [name, value] of Object.entries(constants)) {
      if (/^FIND_|^OK$|^RANGED_ATTACK$|^MOVE$|^WORK$|^CARRY$|^HEAL$|^ATTACK$|^TOUGH$/.test(name)) g[name] = value;
    }
    g.RoomPosition = function (this: any, x: number, y: number, roomName: string) {
      this.x = x;
      this.y = y;
      this.roomName = roomName;
    };
  });

  beforeEach(() => {
    g.Game = {
      ...oldGame,
      time: 100,
      cpu: { getUsed: () => 0 },
      creeps: {},
      map: {
        findRoute: () => [{ exit: g.FIND_EXIT_LEFT, room: "W2N1" }],
        describeExits: () => ({ [g.FIND_EXIT_LEFT]: "W2N1" })
      }
    };
  });

  after(() => {
    g.Game = oldGame;
    g.RoomPosition = oldRoomPosition;
  });

  it("single guard advances straight into the target room without waiting", () => {
    const moved: any[] = [];
    const g1 = makeCreep("g1", "W1N1", 4, 25, {}, moved);
    g.Game.creeps = { g1 };
    runGuard("W2N1", [], g1);
    assert.lengthOf(moved, 1);
    assert.equal(moved[0].x, 0);
  });

  it("guard rallies safely inside the home room while its partner is still spawning", () => {
    const moved: any[] = [];
    const g1 = makeCreep("g1", "W1N1", 20, 25, {}, moved);
    const g2 = makeCreep("g2", "W1N1", 25, 25, { spawning: true });
    g.Game.creeps = { g1, g2 };
    runGuard("W2N1", [], g1);
    assert.lengthOf(moved, 1);
    assert.equal(moved[0].roomName, "W1N1");
    assert.equal(moved[0].opts?.maxRooms, 1);
    assert.equal(moved[0].opts?.reusePath, 4);

    const hold: any[] = [];
    const g1AtGate = makeCreep("g1", "W1N1", 4, 25, {}, hold);
    g.Game.creeps = { g1: g1AtGate, g2 };
    runGuard("W2N1", [], g1AtGate);
    assert.lengthOf(hold, 0);
  });

  it("guard advances once its partner is spawned and within range 3 in the same room", () => {
    const moved: any[] = [];
    const g1 = makeCreep("g1", "W1N1", 4, 25, {}, moved);
    const g2 = makeCreep("g2", "W1N1", 7, 25);
    g.Game.creeps = { g1, g2 };
    runGuard("W2N1", [], g1);
    assert.lengthOf(moved, 1);
    assert.equal(moved[0].x, 0);
  });

  it("guard advances immediately if a partner is already inside the raided room", () => {
    const moved: any[] = [];
    const g1 = makeCreep("g1", "W1N1", 4, 25, {}, moved);
    const g2 = makeCreep("g2", "W2N1", 48, 25);
    g.Game.creeps = { g1, g2 };
    runGuard("W2N1", [], g1);
    assert.lengthOf(moved, 1);
    assert.equal(moved[0].x, 0);
  });

  it("guard with low TTL does not wait forever for a spawning partner", () => {
    const moved: any[] = [];
    const g1 = makeCreep("g1", "W1N1", 4, 25, { ttl: 200 }, moved);
    const g2 = makeCreep("g2", "W1N1", 25, 25, { spawning: true });
    g.Game.creeps = { g1, g2 };
    runGuard("W2N1", [], g1);
    assert.lengthOf(moved, 1);
    assert.equal(moved[0].x, 0);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runCoreBuster } from "../../src/ops/ops";
import { coreBusterBody } from "../../src/sizing";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

describe("coreBusterBody (V05)", () => {
  it("returns null below 130 energy", () => {
    assert.isNull(coreBusterBody(0));
    assert.isNull(coreBusterBody(129));
  });

  it("sizes 1:1 ATTACK:MOVE up to 25 pairs (50 parts)", () => {
    assert.deepEqual(coreBusterBody(130), { work: 0, carry: 0, move: 1, attack: 1 });
    assert.deepEqual(coreBusterBody(1300), { work: 0, carry: 0, move: 10, attack: 10 });
    assert.deepEqual(coreBusterBody(1429), { work: 0, carry: 0, move: 10, attack: 10 });
    assert.deepEqual(coreBusterBody(5000), { work: 0, carry: 0, move: 25, attack: 25 });
  });
});

describe("runCoreBuster (V05)", () => {
  const g = global as any;
  const oldGame = g.Game;
  const oldRoomPosition = g.RoomPosition;

  const makeCreep = (
    roomName: string,
    x: number,
    y: number,
    attackParts: number,
    structures: any[],
    log: { attacked: any[]; moved: any[] }
  ): any => ({
    name: "buster",
    ticksToLive: 1400,
    memory: { job: "clearCore:W2N1" },
    pos: { x, y, roomName, getRangeTo: (t: any) => Math.max(Math.abs(x - t.x), Math.abs(y - t.y)) },
    room: {
      name: roomName,
      find: (type: number) => {
        if (type === g.FIND_HOSTILE_STRUCTURES) return structures;
        if (type === g.FIND_EXIT_LEFT) return [{ x: 0, y: 25, roomName }];
        return [];
      }
    },
    getActiveBodyparts: (part: string) => (part === g.ATTACK ? attackParts : 0),
    attack: (target: any) => {
      log.attacked.push(target);
      return g.OK;
    },
    moveTo: (target: any, opts?: any) => {
      log.moved.push({ x: target.x, y: target.y, roomName: target.roomName, opts });
      return g.OK;
    }
  });

  before(() => {
    for (const [name, value] of Object.entries(constants)) {
      if (/^FIND_|^OK$|^ATTACK|^MOVE$|^WORK$|^CARRY$|^STRUCTURE_INVADER_CORE$/.test(name)) g[name] = value;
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

  it("travels to target room when not there yet", () => {
    const log = { attacked: [], moved: [] as any[] };
    const creep = makeCreep("W1N1", 10, 25, 10, [], log);
    const report = runCoreBuster("W2N1", { x: 27, y: 12 }, creep);
    assert.lengthOf(log.moved, 1);
    assert.lengthOf(log.attacked, 0);
    assert.equal(report.gave[0].amount, 0);
  });

  it("attacks a level-0 invader core in range and ignores level > 0 cores", () => {
    const log = { attacked: [] as any[], moved: [] as any[] };
    const stronghold = { structureType: g.STRUCTURE_INVADER_CORE, level: 2, pos: { x: 28, y: 12 } };
    const lesser = { structureType: g.STRUCTURE_INVADER_CORE, level: 0, pos: { x: 27, y: 12 } };
    const creep = makeCreep("W2N1", 27, 13, 10, [stronghold, lesser], log);
    const report = runCoreBuster("W2N1", { x: 27, y: 12 }, creep);
    assert.deepEqual(log.attacked, [lesser]);
    assert.equal(report.gave[0].amount, 300);
    assert.isDefined(report.deliveredTtl);
  });

  it("moves toward a level-0 core that is out of attack range", () => {
    const log = { attacked: [] as any[], moved: [] as any[] };
    const lesser = { structureType: g.STRUCTURE_INVADER_CORE, level: 0, pos: { x: 27, y: 12 } };
    const creep = makeCreep("W2N1", 40, 25, 10, [lesser], log);
    runCoreBuster("W2N1", { x: 27, y: 12 }, creep);
    assert.lengthOf(log.attacked, 0);
    assert.lengthOf(log.moved, 1);
    assert.equal(log.moved[0].x, 27);
    assert.equal(log.moved[0].y, 12);
    assert.equal(log.moved[0].opts?.maxRooms, 1);
  });
});

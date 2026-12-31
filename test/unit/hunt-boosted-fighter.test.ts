/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import * as hunt from "../../src/ops/defs/hunt";
import type { Den } from "../../src/ops/types";
const C = require("@screeps/common/lib/constants");

const ROOM = "W6S25";

function makeBody(counts: { move: number; attack: number; heal: number }, boosts?: { attack?: string; heal?: string }) {
  const body: any[] = [];
  for (let i = 0; i < counts.move - 1; i++) body.push({ type: C.MOVE, hits: 100 });
  for (let i = 0; i < counts.attack; i++) {
    body.push({ type: C.ATTACK, hits: 100, ...(boosts?.attack ? { boost: boosts.attack } : {}) });
  }
  for (let i = 0; i < counts.heal; i++) {
    body.push({ type: C.HEAL, hits: 100, ...(boosts?.heal ? { boost: boosts.heal } : {}) });
  }
  body.push({ type: C.MOVE, hits: 100 });
  return body;
}

class FakeCostMatrix {
  private readonly data = new Uint8Array(2500);
  public set(x: number, y: number, val: number): void {
    if (x >= 0 && x < 50 && y >= 0 && y < 50) this.data[y * 50 + x] = Math.max(0, Math.min(255, val));
  }
  public get(x: number, y: number): number {
    if (x < 0 || x >= 50 || y < 0 || y >= 50) return 255;
    return this.data[y * 50 + x];
  }
}

class FakeRoomPosition {
  public constructor(public x: number, public y: number, public roomName: string) {}
  public getDirectionTo(other: { x: number; y: number; pos?: { x: number; y: number } }): number {
    const p = other.pos ?? other;
    const dx = Math.sign(p.x - this.x);
    const dy = Math.sign(p.y - this.y);
    const table: Record<string, number> = {
      "0,-1": 1,
      "1,-1": 2,
      "1,0": 3,
      "1,1": 4,
      "0,1": 5,
      "-1,1": 6,
      "-1,0": 7,
      "-1,-1": 8
    };
    return table[`${dx},${dy}`] ?? 0;
  }
  public findClosestByPath<T>(list: T[]): T | null {
    return list[0] ?? null;
  }
}

describe("hunt: boosted fighter evaluation and blow calculation", () => {
  const scope = global as any;
  const saved: Record<string, any> = {};
  const keys = [
    "MOVE",
    "ATTACK",
    "HEAL",
    "OK",
    "BOOSTS",
    "FIND_SOURCES",
    "FIND_MINERALS",
    "FIND_CREEPS",
    "FIND_STRUCTURES",
    "PathFinder",
    "Game"
  ];

  before(() => {
    for (const k of keys) saved[k] = scope[k];
    scope.MOVE = C.MOVE;
    scope.ATTACK = C.ATTACK;
    scope.HEAL = C.HEAL;
    scope.OK = C.OK;
    scope.BOOSTS = C.BOOSTS;
    scope.FIND_SOURCES = C.FIND_SOURCES;
    scope.FIND_MINERALS = C.FIND_MINERALS;
    scope.FIND_CREEPS = C.FIND_CREEPS;
    scope.FIND_STRUCTURES = C.FIND_STRUCTURES;
    scope.PathFinder = {
      CostMatrix: FakeCostMatrix,
      search: (origin: FakeRoomPosition, goal: { pos: FakeRoomPosition; range: number }, opts: any) => {
        const costs: FakeCostMatrix = opts?.roomCallback?.(origin.roomName) ?? new FakeCostMatrix();
        const key = (x: number, y: number): number => y * 50 + x;
        const dist = new Map<number, number>();
        const parent = new Map<number, number>();
        const open = [{ x: origin.x, y: origin.y, g: 0, f: Math.max(Math.abs(origin.x - goal.pos.x), Math.abs(origin.y - goal.pos.y)) }];
        const closed = new Set<number>();
        dist.set(key(origin.x, origin.y), 0);
        let endKey = -1;
        while (open.length > 0) {
          open.sort((a, b) => a.f - b.f);
          const cur = open.shift()!;
          const ck = key(cur.x, cur.y);
          if (closed.has(ck)) continue;
          closed.add(ck);
          if (Math.max(Math.abs(cur.x - goal.pos.x), Math.abs(cur.y - goal.pos.y)) <= goal.range) {
            endKey = ck;
            break;
          }
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = cur.x + dx;
              const ny = cur.y + dy;
              if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
              const c = costs.get(nx, ny);
              if (c >= 255) continue;
              const nk = key(nx, ny);
              const ng = cur.g + (c > 0 ? c : 1);
              if (ng < (dist.get(nk) ?? Infinity)) {
                dist.set(nk, ng);
                parent.set(nk, ck);
                open.push({ x: nx, y: ny, g: ng, f: ng + Math.max(Math.abs(nx - goal.pos.x), Math.abs(ny - goal.pos.y)) });
              }
            }
          }
        }
        if (endKey === -1) return { path: [], incomplete: true };
        const path: FakeRoomPosition[] = [];
        for (let k = endKey; k !== key(origin.x, origin.y); k = parent.get(k)!) {
          path.push(new FakeRoomPosition(k % 50, Math.floor(k / 50), origin.roomName));
        }
        path.reverse();
        return { path, incomplete: false };
      }
    };
    scope.Game = { time: 691, cpu: { getUsed: () => 0 }, rooms: {} };
  });

  after(() => {
    for (const k of keys) scope[k] = saved[k];
  });

  it("reads raw body counts plus exact attack/heal boost multipliers (UH, UH2O, XUH2O, LO, LHO2, XLHO2)", () => {
    const profileFn = (hunt as any).hunterProfileOf;
    assert.isFunction(profileFn, "hunterProfileOf must be exported");

    const plain = profileFn({ body: makeBody({ move: 17, attack: 15, heal: 1 }) });
    assert.deepEqual(plain, { body: { work: 0, carry: 0, move: 17, attack: 15, heal: 1 }, attackMult: 1, healMult: 1 });

    for (const [m, mult] of [
      ["UH", 2],
      ["UH2O", 3],
      ["XUH2O", 4]
    ] as const) {
      const p = profileFn({ body: makeBody({ move: 17, attack: 15, heal: 1 }, { attack: m }) });
      assert.deepEqual(p.body, { work: 0, carry: 0, move: 17, attack: 15, heal: 1 });
      assert.closeTo(p.attackMult, mult, 1e-9);
      assert.equal(p.healMult, 1);
    }

    for (const [m, mult] of [
      ["LO", 2],
      ["LHO2", 3],
      ["XLHO2", 4]
    ] as const) {
      const p = profileFn({ body: makeBody({ move: 17, attack: 15, heal: 1 }, { heal: m }) });
      assert.closeTo(p.healMult, mult, 1e-9);
      assert.equal(p.attackMult, 1);
    }
  });

  it("treats UH-boosted 15A1H17M as fitToHunt at full HP without inflating part HP, and unboosted as unfit", () => {
    const fitFn = (hunt as any).hunterFit;
    const duelFn = (hunt as any).hunterDuel;
    const profileFn = (hunt as any).hunterProfileOf;
    assert.isFunction(fitFn, "hunterFit must be exported");
    assert.isFunction(duelFn, "hunterDuel must be exported");

    const plain = profileFn({ body: makeBody({ move: 17, attack: 15, heal: 1 }) });
    const uh = profileFn({ body: makeBody({ move: 17, attack: 15, heal: 1 }, { attack: "UH" }) });
    assert.isFalse(fitFn(plain, 0));
    assert.isTrue(fitFn(uh, 0));
    assert.isBelow(duelFn(uh, { hurt: 0, gap: 2 }).lost, 0.8 * 3300);
    assert.isFalse(fitFn(uh, 2000));
  });

  it("moves UH-boosted 15A1H17M hunter inward from exit tile (0,20) instead of bouncing", () => {
    const moves: number[] = [];
    const creep: any = {
      name: "hunt_359_Spawn1",
      hits: 3300,
      hitsMax: 3300,
      body: makeBody({ move: 17, attack: 15, heal: 1 }, { attack: "UH" }),
      pos: new FakeRoomPosition(0, 20, ROOM),
      room: {
        name: ROOM,
        find: () => []
      },
      memory: { opRoom: "W7S25", arrived: true },
      getActiveBodyparts: (t: string) => (t === C.ATTACK ? 15 : t === C.MOVE ? 17 : t === C.HEAL ? 1 : 0),
      move: (dir: number) => {
        moves.push(dir);
        return C.OK;
      },
      moveTo: (target: any) => {
        moves.push(new FakeRoomPosition(0, 20, ROOM).getDirectionTo(target));
        return C.OK;
      },
      heal: () => C.OK,
      attack: () => C.OK
    };
    const makeKeeper = (id: string, x: number, y: number): any => ({
      name: `Keeper${id}`,
      pos: new FakeRoomPosition(x, y, ROOM),
      hits: 5000,
      getActiveBodyparts: (t: string) => (t === C.ATTACK ? 10 : 0)
    });
    const lairs: any[] = [
      { id: "l1", pos: new FakeRoomPosition(11, 8, ROOM), ticksToSpawn: 0 },
      { id: "l2", pos: new FakeRoomPosition(10, 26, ROOM), ticksToSpawn: 0 },
      { id: "l3", pos: new FakeRoomPosition(13, 42, ROOM), ticksToSpawn: 0 }
    ];
    const den: Den = {
      lairs,
      keepers: [
        makeKeeper("l1", 11, 8),
        makeKeeper("l2", 10, 26),
        makeKeeper("l3", 13, 42),
        makeKeeper("lm", 21, 16)
      ],
      hops: [
        [0, 18, 34],
        [18, 0, 16],
        [34, 16, 0]
      ]
    };

    hunt.runHunting(ROOM, den, creep);
    assert.isAbove(moves.length, 0, "UH-boosted hunter at (0,20) must issue a move inward instead of bouncing");
  });

  it("reports boosted ATTACK damage in attackBlow and runHunting attack report", () => {
    const blowFn = (hunt as any).attackBlow;
    assert.isFunction(blowFn, "attackBlow must be exported");

    const uhBody = makeBody({ move: 17, attack: 15, heal: 1 }, { attack: "UH" });
    assert.equal(blowFn({ body: uhBody }), 15 * 30 * 2);

    const prey: any = {
      name: "Keeperl1",
      pos: new FakeRoomPosition(11, 9, ROOM),
      hits: 5000,
      getActiveBodyparts: (t: string) => (t === C.ATTACK ? 10 : 0)
    };
    const creep: any = {
      name: "hunt_boost",
      hits: 3300,
      hitsMax: 3300,
      body: uhBody,
      pos: new FakeRoomPosition(11, 10, ROOM),
      room: { name: ROOM, find: () => [] },
      memory: { opRoom: "W7S25", arrived: true },
      getActiveBodyparts: (t: string) => (t === C.ATTACK ? 15 : t === C.MOVE ? 17 : t === C.HEAL ? 1 : 0),
      move: () => C.OK,
      heal: () => C.OK,
      attack: () => C.OK
    };
    const den: Den = {
      lairs: [{ id: "l1", pos: new FakeRoomPosition(11, 8, ROOM), ticksToSpawn: 0 } as any],
      keepers: [prey],
      hops: [[0]]
    };

    const report = hunt.runHunting(ROOM, den, creep);
    assert.equal(report.gave[0].amount, 1800);
  });

  it("keeps an unboosted unfit 15A1H17M hunter off the border instead of entering the SK room", () => {
    const moveTargets: FakeRoomPosition[] = [];
    const creep: any = {
      name: "hunt_unfit",
      hits: 3300,
      hitsMax: 3300,
      body: makeBody({ move: 17, attack: 15, heal: 1 }),
      pos: new FakeRoomPosition(49, 14, "W7S25"),
      room: {
        name: "W7S25",
        find: (t: number) => (t === C.FIND_MY_SPAWNS ? [{ pos: new FakeRoomPosition(25, 25, "W7S25") }] : [])
      },
      memory: { opRoom: "W7S25" },
      getActiveBodyparts: (t: string) => (t === C.ATTACK ? 15 : t === C.MOVE ? 17 : t === C.HEAL ? 1 : 0),
      move: () => C.OK,
      moveTo: (pos: FakeRoomPosition) => {
        moveTargets.push(pos);
        return C.OK;
      },
      heal: () => C.OK,
      attack: () => C.OK
    };

    hunt.runHunting(ROOM, undefined, creep);
    assert.isAtLeast(moveTargets.length, 1);
    assert.equal(moveTargets[0].roomName, "W7S25");
    assert.equal(moveTargets[0].x, 25);
    assert.equal(moveTargets[0].y, 25);
  });
});

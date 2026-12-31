/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runHunting } from "../../src/ops/defs/hunt";
import type { Den } from "../../src/ops/types";

const ROOM = "W0N1";

const cheb = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function dirBetween(from: { x: number; y: number }, to: { x: number; y: number }): number {
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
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
    return dirBetween(this, p);
  }
  public findClosestByPath<T extends { pos: FakeRoomPosition }>(list: T[]): T | null {
    return list[0] ?? null;
  }
  public findClosestByRange<T>(list: T[]): T | null {
    return list[0] ?? null;
  }
}

function searchGrid(
  origin: FakeRoomPosition,
  goal: { pos: FakeRoomPosition; range: number },
  opts: any,
  wallFn?: (x: number, y: number) => boolean
): { path: FakeRoomPosition[]; incomplete: boolean } {
  const costs: FakeCostMatrix = opts?.roomCallback?.(origin.roomName) ?? new FakeCostMatrix();
  const key = (x: number, y: number): number => y * 50 + x;
  const dist = new Map<number, number>();
  const parent = new Map<number, number>();
  const open: { x: number; y: number; g: number; f: number }[] = [];
  const startKey = key(origin.x, origin.y);
  dist.set(startKey, 0);
  open.push({ x: origin.x, y: origin.y, g: 0, f: cheb(origin, goal.pos) });
  const closed = new Set<number>();
  let endKey = -1;
  while (open.length > 0) {
    open.sort((a, b) => a.f - b.f);
    const cur = open.shift()!;
    const ck = key(cur.x, cur.y);
    if (closed.has(ck)) continue;
    closed.add(ck);
    if (cheb(cur, goal.pos) <= goal.range) {
      endKey = ck;
      break;
    }
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue;
        const nk = key(nx, ny);
        if (closed.has(nk)) continue;
        const c = costs.get(nx, ny);
        if (c >= 255 || (c === 0 && wallFn?.(nx, ny))) continue;
        const step = c > 0 ? c : opts?.plainCost ?? 1;
        const ng = cur.g + step;
        if (ng < (dist.get(nk) ?? Infinity)) {
          dist.set(nk, ng);
          parent.set(nk, ck);
          open.push({ x: nx, y: ny, g: ng, f: ng + cheb({ x: nx, y: ny }, goal.pos) });
        }
      }
    }
  }
  if (endKey === -1) return { path: [], incomplete: true };
  const path: FakeRoomPosition[] = [];
  for (let k = endKey; k !== startKey; k = parent.get(k)!) {
    path.push(new FakeRoomPosition(k % 50, Math.floor(k / 50), origin.roomName));
  }
  path.reverse();
  return { path, incomplete: false };
}

describe("hunt avoids non-prey keepers", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  function setup(wallFn?: (x: number, y: number) => boolean): void {
    setGlobal("OK", 0);
    setGlobal("ERR_NO_PATH", -2);
    setGlobal("MOVE", "move");
    setGlobal("ATTACK", "attack");
    setGlobal("HEAL", "heal");
    setGlobal("FIND_STRUCTURES", 107);
    setGlobal("FIND_SOURCES", 105);
    setGlobal("FIND_MINERALS", 109);
    setGlobal("FIND_CREEPS", 101);
    setGlobal("FIND_EXIT", 10);
    setGlobal("OBSTACLE_OBJECT_TYPES", ["spawn", "wall", "constructedWall", "extension", "link", "storage", "tower", "observer", "powerSpawn", "powerBank", "lab", "terminal", "nuker", "factory", "invaderCore"]);
    setGlobal("Game", { time: 1000, cpu: { getUsed: () => 0 }, rooms: {} });
    setGlobal("RoomPosition", FakeRoomPosition);
    setGlobal("PathFinder", {
      CostMatrix: FakeCostMatrix,
      search: (origin: FakeRoomPosition, goal: any, opts: any) =>
        searchGrid(origin, Array.isArray(goal) ? goal[0] : goal, opts, wallFn)
    });
  }

  function makeHunter(x: number, y: number, hits: number): { creep: any; moved: number[]; moveTos: FakeRoomPosition[]; healed: boolean } {
    const moved: number[] = [];
    const moveTos: FakeRoomPosition[] = [];
    let healed = false;
    const body = [
      ...Array.from({ length: 21 }, () => ({ type: "move", hits: 100 })),
      ...Array.from({ length: 18 }, () => ({ type: "attack", hits: 100 })),
      ...Array.from({ length: 3 }, () => ({ type: "heal", hits: 100 })),
      { type: "move", hits: 100 }
    ];
    const creep = {
      name: "hunt_test",
      pos: new FakeRoomPosition(x, y, ROOM),
      room: { name: ROOM, find: () => [] },
      body,
      hits,
      hitsMax: 4300,
      ticksToLive: 800,
      memory: { arrived: true, lair: "lairE", lairDue: 1200 },
      getActiveBodyparts: (t: string) => (t === "move" ? 1 : t === "attack" ? 8 : 3),
      heal: () => {
        healed = true;
        return 0;
      },
      attack: () => 0,
      move: (dir: number) => {
        moved.push(dir);
        return 0;
      },
      moveTo: (target: FakeRoomPosition) => {
        moveTos.push(target);
        return 0;
      }
    };
    return { creep, moved, moveTos, get healed() { return healed; } };
  }

  function stepPos(from: FakeRoomPosition, dir: number): FakeRoomPosition {
    const deltas: Record<number, [number, number]> = {
      1: [0, -1],
      2: [1, -1],
      3: [1, 0],
      4: [1, 1],
      5: [0, 1],
      6: [-1, 1],
      7: [-1, 0],
      8: [-1, -1]
    };
    const [dx, dy] = deltas[dir] ?? [0, 0];
    return new FakeRoomPosition(from.x + dx, from.y + dy, from.roomName);
  }

  function makeDen(keepers: any[]): Den {
    return {
      walk: 37,
      lap: 90,
      hops: [[0, 25], [25, 0]],
      sources: 2,
      lairs: [
        { id: "lairW", pos: new FakeRoomPosition(17, 7, ROOM), ticksToSpawn: 200 } as any,
        { id: "lairE", pos: new FakeRoomPosition(35, 22, ROOM), ticksToSpawn: 0 } as any
      ],
      keepers
    };
  }

  const mkKeeper = (name: string, x: number, y: number): any => ({
    name,
    pos: new FakeRoomPosition(x, y, ROOM),
    hits: 5000,
    getActiveBodyparts: () => 10
  });

  it("wounded hunter at d=4 of mineral keeper detours away instead of stepping into d<=3", () => {
    setup();
    const minKeeper = mkKeeper("KeeperMIN", 27, 15);
    const srcKeeper = mkKeeper("KeeperlairE", 35, 22);
    const h = makeHunter(23, 13, 1158);
    runHunting(ROOM, makeDen([minKeeper, srcKeeper]), h.creep);
    assert.isTrue(h.healed, "wounded hunter should heal");
    assert.isEmpty(h.moveTos, "should not call blind moveTo through a non-prey keeper");
    if (h.moved.length > 0) {
      const next = stepPos(h.creep.pos, h.moved[0]);
      assert.isAbove(cheb(next, minKeeper.pos), 3, "wounded hunter stepped into mineral keeper range 3");
    }
  });

  it("wounded hunter holds position and heals when only corridor passes through non-prey keeper range 3", () => {
    setup((x, y) => !(y >= 13 && y <= 17 && x >= 22 && x <= 36));
    const minKeeper = mkKeeper("KeeperMIN", 27, 15);
    const srcKeeper = mkKeeper("KeeperlairE", 35, 22);
    const h = makeHunter(23, 13, 1158);
    runHunting(ROOM, makeDen([minKeeper, srcKeeper]), h.creep);
    assert.isTrue(h.healed);
    assert.isEmpty(h.moveTos);
    for (const dir of h.moved) {
      const next = stepPos(h.creep.pos, dir);
      assert.isAbove(cheb(next, minKeeper.pos), 3, "wounded hunter stepped into walled mineral keeper range 3");
    }
  });

  it("fit hunter routing between source lairs detours outside d<=3 of non-prey mineral keeper", () => {
    setup();
    const minKeeper = mkKeeper("KeeperMIN", 27, 15);
    const srcKeeper = mkKeeper("KeeperlairE", 35, 22);
    const h = makeHunter(23, 13, 4300);
    runHunting(ROOM, makeDen([minKeeper, srcKeeper]), h.creep);
    assert.isEmpty(h.moveTos, "should detour around non-prey keeper via PathFinder");
    assert.lengthOf(h.moved, 1);
    const next = stepPos(h.creep.pos, h.moved[0]);
    assert.isAbove(cheb(next, minKeeper.pos), 3, "fit hunter stepped into non-prey keeper range 3");
  });

  it("fit hunter with only its prey keeper still moves straight via moveToward", () => {
    setup();
    const srcKeeper = mkKeeper("KeeperlairE", 35, 22);
    const h = makeHunter(23, 13, 4300);
    runHunting(ROOM, makeDen([srcKeeper]), h.creep);
    assert.lengthOf(h.moveTos, 1);
    assert.isEmpty(h.moved);
  });

  it("fit hunter avoids source tiles blocking the diagonal to its prey", () => {
    setup();
    const minKeeper = mkKeeper("KeeperMIN", 27, 15);
    const srcKeeper = mkKeeper("KeeperlairW", 15, 9);
    const h = makeHunter(13, 11, 4300);
    h.creep.room.find = (type: number) =>
      type === 105 ? [{ pos: new FakeRoomPosition(14, 10, ROOM) }] : [];
    runHunting(ROOM, makeDen([minKeeper, srcKeeper]), h.creep);
    assert.lengthOf(h.moved, 1);
    const next = stepPos(h.creep.pos, h.moved[0]);
    assert.isFalse(next.x === 14 && next.y === 10, "hunter stepped onto source tile (14,10)");
  });
});

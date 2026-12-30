/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runHauling } from "../../src/ops/ops";
import type { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installGlobals(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = {
    Game: g.Game,
    Memory: g.Memory,
    RoomPosition: g.RoomPosition
  };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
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
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

const makePos = (x: number, y: number, roomName = "W1N1"): RoomPosition =>
  ({ x, y, roomName } as unknown as RoomPosition);

const makePile = (id: string, x: number, y: number, amount: number, roomName = "W1N1"): Resource<RESOURCE_ENERGY> =>
  ({
    id,
    resourceType: RESOURCE_ENERGY,
    amount,
    pos: makePos(x, y, roomName)
  } as unknown as Resource<RESOURCE_ENERGY>);

const makeStore = (
  structureType: StructureConstant,
  id: string,
  x: number,
  y: number,
  energy: number,
  cap: number
) => ({
  id,
  structureType,
  pos: makePos(x, y),
  store: {
    [RESOURCE_ENERGY]: energy,
    getFreeCapacity: () => cap - energy,
    getCapacity: () => cap
  }
});

function w1n1Walls(): Set<string> {
  const walls = new Set<string>();
  for (let x = 22; x <= 26; x++) walls.add(`${x},7`);
  walls.add("22,8");
  walls.add("24,8");
  walls.add("22,9");
  walls.add("24,9");
  walls.add("25,9");
  walls.add("26,9");
  walls.add("22,10");
  walls.add("24,10");
  walls.add("26,10");
  return walls;
}

function makeRoom(
  walls: Set<string>,
  creepsAt: (x: number, y: number) => any[] = () => [],
  structsAt: (x: number, y: number) => any[] = () => []
) {
  const terrain = {
    get: (x: number, y: number) => {
      if (x <= 0 || x >= 49 || y <= 0 || y >= 49) return TERRAIN_MASK_WALL;
      return walls.has(`${x},${y}`) ? TERRAIN_MASK_WALL : 0;
    }
  };
  (global as any).Game = {
    time: 7602,
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => terrain },
    rooms: {}
  };
  const room = {
    name: "W1N1",
    lookForAt: (look: string, x: number, y: number) => {
      if (look === LOOK_STRUCTURES) {
        const list = structsAt(x, y);
        return x === 25 && y === 10 ? [{ structureType: STRUCTURE_CONTROLLER }, ...list] : list;
      }
      if (look === LOOK_CREEPS) return creepsAt(x, y);
      return [];
    }
  };
  (global as any).Game.rooms.W1N1 = room;
  return room;
}

function makeHauler(
  room: any,
  opts: { x: number; y: number; energy: number; capacity?: number; d: boolean; job?: string }
) {
  const cap = opts.capacity ?? 400;
  let energy = opts.energy;
  const moves: { x: number; y: number; roomName?: string }[] = [];
  let dropped = 0;
  const memory: Record<string, unknown> = {
    d: opts.d,
    arrived: true,
    job: opts.job ?? "haul:spawn:W1N1->ctrl:c0"
  };
  const creep = {
    id: "h1",
    my: true,
    fatigue: 0,
    ticksToLive: 1000,
    room,
    pos: makePos(opts.x, opts.y),
    memory,
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => cap - energy,
      getCapacity: () => cap
    },
    getActiveBodyparts: (part: string) => (part === CARRY ? cap / 50 : part === MOVE ? cap / 50 : 0),
    withdraw: (st: { store: Record<string, number> }) => {
      const take = Math.min(cap - energy, st.store[RESOURCE_ENERGY]);
      energy += take;
      creep.store[RESOURCE_ENERGY] = energy;
      return OK;
    },
    pickup: () => ERR_NOT_IN_RANGE,
    transfer: () => ERR_NOT_IN_RANGE,
    drop: () => {
      dropped += 1;
      energy = 0;
      creep.store[RESOURCE_ENERGY] = 0;
      return OK;
    },
    moveTo: (target: { x?: number; y?: number; roomName?: string; pos?: RoomPosition }) => {
      const p = target.pos ?? target;
      moves.push({ x: p.x!, y: p.y!, roomName: p.roomName });
      return OK;
    }
  };
  return { creep: creep as unknown as Creep, moves, dropped: () => dropped };
}

const makeSpawnNode = (): WorldNode =>
  ({
    id: "spawn:W1N1",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    bufferedEnergy: 50000,
    stores: [makeStore(STRUCTURE_STORAGE, "st0", 25, 24, 50000, 1000000)],
    piles: [],
    edges: {}
  } as unknown as WorldNode);

const makeBareCtrlNode = (piles: Resource<RESOURCE_ENERGY>[]): WorldNode =>
  ({
    id: "ctrl:c0",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 10,
    bufferedEnergy: piles.reduce((s, p) => s + p.amount, 0),
    stores: [],
    piles,
    edges: {}
  } as unknown as WorldNode);

describe("b03 bare controller drop consolidation", () => {
  let restore: () => void;

  before(() => {
    restore = installGlobals();
  });

  after(() => {
    restore();
  });

  it("ignores a 1-slot alcove pile listed first and consolidates onto the largest open pile", () => {
    const room = makeRoom(w1n1Walls());
    const ctrl = makeBareCtrlNode([
      makePile("p238", 23, 8, 1105),
      makePile("p2312", 23, 12, 1541),
      makePile("p2512", 25, 12, 804)
    ]);
    const h = makeHauler(room, { x: 25, y: 14, energy: 400, d: true });
    runHauling(makeSpawnNode(), ctrl, h.creep, 13, 26);
    assert.lengthOf(h.moves, 1);
    assert.deepEqual([h.moves[0].x, h.moves[0].y], [23, 12]);
  });

  it("routes moveToDelivery away from a 1-slot alcove pile listed first when departing spawn", () => {
    const room = makeRoom(w1n1Walls());
    const ctrl = makeBareCtrlNode([
      makePile("p238", 23, 8, 1105),
      makePile("p2312", 23, 12, 1541),
      makePile("p2512", 25, 12, 804)
    ]);
    const h = makeHauler(room, { x: 25, y: 23, energy: 0, d: false });
    runHauling(makeSpawnNode(), ctrl, h.creep, 13, 26);
    assert.lengthOf(h.moves, 1);
    assert.deepEqual([h.moves[0].x, h.moves[0].y], [23, 12]);
  });

  it("abandons a sole 1-slot alcove pile and picks an open 8-slot tile closest to room center", () => {
    const room = makeRoom(w1n1Walls());
    const ctrl = makeBareCtrlNode([makePile("p238", 23, 8, 2000)]);
    const h = makeHauler(room, { x: 25, y: 14, energy: 400, d: true });
    runHauling(makeSpawnNode(), ctrl, h.creep, 13, 26);
    assert.lengthOf(h.moves, 1);
    assert.deepEqual([h.moves[0].x, h.moves[0].y], [25, 12]);
  });

  it("picks an open 8-slot range-2 tile over a 1-slot range-1 pocket when no piles exist", () => {
    const walls = new Set<string>(["24,9", "25,8", "26,9", "24,10", "26,10"]);
    const room = makeRoom(walls);
    const ctrl = makeBareCtrlNode([]);
    const h = makeHauler(room, { x: 25, y: 14, energy: 400, d: true });
    runHauling(makeSpawnNode(), ctrl, h.creep, 13, 26);
    assert.lengthOf(h.moves, 1);
    assert.deepEqual([h.moves[0].x, h.moves[0].y], [25, 12]);
  });

  it("skips a stationary-occupied largest open pile and consolidates onto the next largest open pile", () => {
    const upgrader = {
      id: "u1",
      my: true,
      fatigue: 0,
      getActiveBodyparts: () => 1,
      memory: { arrived: true, job: "upgrade:ctrl:c0" }
    };
    const room = makeRoom(w1n1Walls(), (x, y) => (x === 23 && y === 12 ? [upgrader] : []));
    const ctrl = makeBareCtrlNode([
      makePile("p238", 23, 8, 1105),
      makePile("p2312", 23, 12, 1541),
      makePile("p2412", 24, 12, 1298)
    ]);
    const h = makeHauler(room, { x: 25, y: 14, energy: 400, d: true });
    runHauling(makeSpawnNode(), ctrl, h.creep, 13, 26);
    assert.lengthOf(h.moves, 1);
    assert.deepEqual([h.moves[0].x, h.moves[0].y], [24, 12]);
  });

  it("ignores piles on wall tiles or obstacle structures", () => {
    const room = makeRoom(w1n1Walls(), () => [], (x, y) =>
      x === 25 && y === 12 ? [{ structureType: STRUCTURE_EXTENSION }] : []
    );
    const ctrl = makeBareCtrlNode([
      makePile("wallPile", 24, 8, 5000),
      makePile("extPile", 25, 12, 4000),
      makePile("openPile", 26, 12, 300)
    ]);
    const h = makeHauler(room, { x: 25, y: 14, energy: 400, d: true });
    runHauling(makeSpawnNode(), ctrl, h.creep, 13, 26);
    assert.lengthOf(h.moves, 1);
    assert.deepEqual([h.moves[0].x, h.moves[0].y], [26, 12]);
  });

  it("prefers an open 8-slot tile over a 5-slot edge pile when 8-slot plaza tiles exist", () => {
    const room = makeRoom(w1n1Walls());
    const ctrl = makeBareCtrlNode([makePile("p238", 23, 8, 1800), makePile("p2710", 27, 10, 1410)]);
    const h = makeHauler(room, { x: 25, y: 14, energy: 400, d: true });
    runHauling(makeSpawnNode(), ctrl, h.creep, 13, 26);
    assert.lengthOf(h.moves, 1);
    assert.deepEqual([h.moves[0].x, h.moves[0].y], [25, 12]);
  });

  it("consolidates onto a 7-slot pile when maxSlots is 8 without splitting energy", () => {
    const walls = w1n1Walls();
    walls.add("22,13");
    const room = makeRoom(walls);
    const ctrl = makeBareCtrlNode([makePile("p238", 23, 8, 1800), makePile("p2312", 23, 12, 1410)]);
    const h = makeHauler(room, { x: 25, y: 14, energy: 400, d: true });
    runHauling(makeSpawnNode(), ctrl, h.creep, 13, 26);
    assert.lengthOf(h.moves, 1);
    assert.deepEqual([h.moves[0].x, h.moves[0].y], [23, 12]);
  });

  it("prefers a 2-slot pile over a 1-slot alcove when controller terrain allows at most 2 slots", () => {
    const walls = new Set<string>();
    for (let x = 22; x <= 28; x++) {
      for (let y = 7; y <= 13; y++) {
        if (x === 25 && y === 10) continue;
        walls.add(`${x},${y}`);
      }
    }
    walls.delete("23,8");
    walls.delete("23,9");
    walls.delete("23,10");
    const room = makeRoom(walls);
    const ctrl = makeBareCtrlNode([makePile("p238", 23, 8, 2000), makePile("p239", 23, 9, 500)]);
    const h = makeHauler(room, { x: 23, y: 10, energy: 400, d: true });
    runHauling(makeSpawnNode(), ctrl, h.creep, 13, 26);
    assert.lengthOf(h.moves, 1);
    assert.deepEqual([h.moves[0].x, h.moves[0].y], [23, 9]);
  });

  it("preserves full-ring outer pile behavior for anchored controllers", () => {
    const upgrader = {
      id: "u1",
      my: true,
      fatigue: 0,
      getActiveBodyparts: () => 1,
      memory: { arrived: true, job: "upgrade:ctrl:c0" }
    };
    const cont = makeStore(STRUCTURE_CONTAINER, "cc0", 25, 12, 1850, 2000);
    const room = makeRoom(w1n1Walls(), (x, y) => (Math.max(Math.abs(x - 25), Math.abs(y - 12)) === 1 ? [upgrader] : []));
    const ctrl = {
      id: "ctrl:c0",
      kind: "controller",
      room: "W1N1",
      x: 25,
      y: 10,
      bufferedEnergy: 2500,
      stores: [cont],
      piles: [makePile("inner", 25, 11, 900), makePile("outer", 27, 12, 500)],
      edges: {}
    } as unknown as WorldNode;
    const h = makeHauler(room, { x: 27, y: 14, energy: 400, d: true });
    runHauling(makeSpawnNode(), ctrl, h.creep, 13, 26);
    assert.lengthOf(h.moves, 1);
    assert.deepEqual([h.moves[0].x, h.moves[0].y], [27, 12]);
  });
});

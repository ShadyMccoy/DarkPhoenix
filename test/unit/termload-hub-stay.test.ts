/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runHauling } from "../../src/ops/ops";
import type { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  LOOK_CONSTRUCTION_SITES,
  LOOK_CREEPS,
  LOOK_STRUCTURES,
  MOVE,
  OK,
  RESOURCE_ENERGY,
  STRUCTURE_CONTAINER,
  STRUCTURE_STORAGE,
  STRUCTURE_TERMINAL
} = constants;

const ROOM = "W9N9";
const savedGlobals: Record<string, any> = {};

function installGlobals(): void {
  const g = global as any;
  for (const key of [...Object.keys(constants), "Game", "Memory", "RoomPosition"]) {
    if (!(key in savedGlobals)) savedGlobals[key] = g[key];
  }
  Object.assign(g, constants);
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
    getRangeTo(t: any): number {
      const tx = t.pos ? t.pos.x : t.x;
      const ty = t.pos ? t.pos.y : t.y;
      return Math.max(Math.abs(this.x - tx), Math.abs(this.y - ty));
    }
    isNearTo(t: any): boolean {
      return this.getRangeTo(t) <= 1;
    }
  };
  g.Memory = {};
  g.Game = {
    time: 1000,
    rooms: { [ROOM]: { controller: { level: 8 } } },
    creeps: {},
    map: { getRoomTerrain: () => ({ get: () => 0 }), findRoute: () => [] },
    cpu: { getUsed: () => 0 }
  };
}

function restoreGlobals(): void {
  const g = global as any;
  for (const [k, v] of Object.entries(savedGlobals)) {
    if (v === undefined) delete g[k];
    else g[k] = v;
  }
}

function makePos(x: number, y: number): any {
  return new (global as any).RoomPosition(x, y, ROOM);
}

function makeStore(energy: number, capacity: number) {
  return {
    [RESOURCE_ENERGY]: energy,
    getFreeCapacity: () => capacity - energy,
    getUsedCapacity: () => energy,
    getCapacity: () => capacity
  };
}

function makeStructure(id: string, structureType: string, x: number, y: number, energy: number, capacity: number): any {
  return { id, structureType, pos: makePos(x, y), store: makeStore(energy, capacity) };
}

function makePile(id: string, x: number, y: number, amount: number): any {
  return { id, pos: makePos(x, y), amount, resourceType: RESOURCE_ENERGY };
}

function runStep(opts: {
  x?: number;
  y?: number;
  carried?: number;
  capacity?: number;
  d?: boolean;
  hasStorage?: boolean;
  storageEnergy?: number;
  srcContEnergy?: number;
  distantPileAmount?: number;
  hubPileAmount?: number;
  termX?: number;
  termY?: number;
  termEnergy?: number;
  fromKind?: "spawn" | "terminal";
  toKind?: "terminal" | "controller" | "spawn";
  roomCreeps?: { job: string }[];
}): { moves: { x: number; y: number }[]; withdraws: string[]; pickups: string[]; transfers: string[]; d: boolean } {
  const moves: { x: number; y: number }[] = [];
  const withdraws: string[] = [];
  const pickups: string[] = [];
  const transfers: string[] = [];

  const storage =
    opts.hasStorage === false ? undefined : makeStructure("st", STRUCTURE_STORAGE, 29, 33, opts.storageEnergy ?? 0, 1e6);
  const srcCont =
    (opts.srcContEnergy ?? 0) > 0
      ? makeStructure("srcCont", STRUCTURE_CONTAINER, 33, 27, opts.srcContEnergy!, 2000)
      : undefined;
  const term = makeStructure("term", STRUCTURE_TERMINAL, opts.termX ?? 27, opts.termY ?? 33, opts.termEnergy ?? 1000, 3e5);
  const piles: any[] = [];
  if ((opts.distantPileAmount ?? 0) > 0) piles.push(makePile("farPile", 33, 28, opts.distantPileAmount!));
  if ((opts.hubPileAmount ?? 0) > 0) piles.push(makePile("hubPile", 29, 32, opts.hubPileAmount!));
  const spawnStores = [storage, srcCont].filter(Boolean);
  const spawnBuf =
    spawnStores.reduce((s, st) => s + st!.store[RESOURCE_ENERGY], 0) + piles.reduce((s, p) => s + p.amount, 0);

  const spawnNode = {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
    x: 29,
    y: 31,
    spots: 8,
    edges: {},
    bufferedEnergy: spawnBuf,
    filler: true,
    stores: spawnStores,
    piles,
    terminal: term,
    refills: []
  } as unknown as WorldNode;

  const termNode = {
    id: `terminal:term`,
    kind: "terminal",
    room: ROOM,
    x: term.pos.x,
    y: term.pos.y,
    spots: 8,
    edges: {},
    bufferedEnergy: term.store[RESOURCE_ENERGY],
    stores: [term],
    piles: [],
    terminal: term
  } as unknown as WorldNode;

  const ctrlNode = {
    id: `ctrl:c1`,
    kind: "controller",
    room: ROOM,
    x: 25,
    y: 38,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    stores: [],
    piles: []
  } as unknown as WorldNode;

  const fromNode = opts.fromKind === "terminal" ? termNode : spawnNode;
  const toNode = opts.toKind === "spawn" ? spawnNode : opts.toKind === "controller" ? ctrlNode : termNode;

  const capacity = opts.capacity ?? 100;
  const carried = opts.carried ?? 0;
  const roomCreeps = (opts.roomCreeps ?? []).map((c, idx) => ({
    id: `other_${idx}`,
    my: true,
    memory: { job: c.job }
  }));

  const room: any = {
    name: ROOM,
    controller: { level: 8 },
    find: () => roomCreeps,
    lookForAt: (kind: string) => {
      if (kind === LOOK_STRUCTURES || kind === LOOK_CONSTRUCTION_SITES || kind === LOOK_CREEPS) return [];
      return [];
    },
    lookForAtArea: () => []
  };

  const creep: any = {
    id: "h1",
    name: "h1",
    my: true,
    spawning: false,
    ticksToLive: 1400,
    fatigue: 0,
    room,
    pos: makePos(opts.x ?? 28, opts.y ?? 33),
    store: makeStore(carried, capacity),
    memory: { d: opts.d ?? false, job: `haul:${fromNode.id}->${toNode.id}`, arrived: true },
    getActiveBodyparts: (t: string) => (t === CARRY || t === MOVE ? capacity / 50 : 0),
    moveTo: (target: any) => {
      const p = target.pos ?? target;
      moves.push({ x: p.x, y: p.y });
      return OK;
    },
    withdraw: (target: any) => {
      withdraws.push(target.id);
      return OK;
    },
    pickup: (target: any) => {
      pickups.push(target.id);
      return OK;
    },
    transfer: (target: any) => {
      transfers.push(target.id);
      return OK;
    },
    drop: () => OK
  };

  runHauling(fromNode, toNode, creep, 1, 2, 0);
  return { moves, withdraws, pickups, transfers, d: creep.memory.d };
}

describe("d<=1 spawn->terminal stays at storage<->terminal hub (termload-hub-stay)", () => {
  beforeEach(installGlobals);
  afterEach(restoreGlobals);

  it("holds beside storage and terminal when storage is 0 and a source hauler is active", () => {
    const res = runStep({
      storageEnergy: 0,
      srcContEnergy: 400,
      distantPileAmount: 200,
      roomCreeps: [{ job: `roadHaul:src:s1->spawn:${ROOM}` }]
    });
    assert.deepEqual(res.moves, []);
    assert.deepEqual(res.withdraws, []);
    assert.deepEqual(res.pickups, []);
  });

  it("delivers partial carried >= 50 instead of walking to srcCont when storage hits 0", () => {
    const res = runStep({
      carried: 147,
      capacity: 150,
      storageEnergy: 0,
      srcContEnergy: 40,
      roomCreeps: [{ job: `roadHaul:src:s1->spawn:${ROOM}` }]
    });
    assert.deepEqual(res.moves, []);
    assert.deepEqual(res.withdraws, []);
    assert.equal(res.d, true);
  });

  it("does not leave the hub right after transferring to terminal when storage is 0 and source haul is active", () => {
    const res = runStep({
      carried: 100,
      capacity: 100,
      d: true,
      storageEnergy: 0,
      srcContEnergy: 400,
      distantPileAmount: 200,
      roomCreeps: [{ job: `haul:src:s1->spawn:${ROOM}` }]
    });
    assert.deepEqual(res.transfers, ["term"]);
    assert.deepEqual(res.moves, []);
  });

  it("returns to storage instead of staying off-hub when standing away and storage is 0 with active source haul", () => {
    const res = runStep({
      x: 31,
      y: 30,
      storageEnergy: 0,
      srcContEnergy: 400,
      roomCreeps: [{ job: `roadHaul:src:s1->spawn:${ROOM}` }]
    });
    assert.deepEqual(res.withdraws, []);
    assert.deepEqual(res.moves, [{ x: 29, y: 33 }]);
  });

  it("still withdraws normally from storage when storage has energy", () => {
    const res = runStep({
      storageEnergy: 500,
      srcContEnergy: 400,
      distantPileAmount: 200,
      roomCreeps: [{ job: `roadHaul:src:s1->spawn:${ROOM}` }]
    });
    assert.deepEqual(res.withdraws, ["st"]);
    assert.deepEqual(res.moves, []);
  });

  it("still picks up a hub pile adjacent to storage when storage is 0", () => {
    const res = runStep({
      storageEnergy: 0,
      hubPileAmount: 100,
      srcContEnergy: 400,
      roomCreeps: [{ job: `roadHaul:src:s1->spawn:${ROOM}` }]
    });
    assert.deepEqual(res.pickups, ["hubPile"]);
    assert.deepEqual(res.moves, []);
  });

  it("still falls back to srcCont when the room has NO storage", () => {
    const res = runStep({
      hasStorage: false,
      srcContEnergy: 400,
      roomCreeps: [{ job: `roadHaul:src:s1->spawn:${ROOM}` }]
    });
    assert.deepEqual(res.moves, [{ x: 33, y: 27 }]);
  });

  it("still falls back to srcCont when no active source hauler feeds spawn", () => {
    const res = runStep({
      storageEnergy: 0,
      srcContEnergy: 400,
      roomCreeps: [{ job: `fill:spawn:${ROOM}` }]
    });
    assert.deepEqual(res.moves, [{ x: 33, y: 27 }]);
  });

  it("still falls back when terminal is farther than d=1 from storage", () => {
    const res = runStep({
      x: 28,
      y: 33,
      termX: 25,
      termY: 33,
      storageEnergy: 0,
      srcContEnergy: 400,
      roomCreeps: [{ job: `roadHaul:src:s1->spawn:${ROOM}` }]
    });
    assert.deepEqual(res.moves, [{ x: 33, y: 27 }]);
  });

  it("preserves fallback behavior for non-terminal spawn->controller haulers", () => {
    const res = runStep({
      toKind: "controller",
      storageEnergy: 0,
      srcContEnergy: 400,
      roomCreeps: [{ job: `roadHaul:src:s1->spawn:${ROOM}` }]
    });
    assert.deepEqual(res.moves, [{ x: 33, y: 27 }]);
  });
});

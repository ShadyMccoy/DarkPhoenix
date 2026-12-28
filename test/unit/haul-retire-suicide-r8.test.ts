/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runHauling, runMineralHauling } from "../../src/ops/ops";
import { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, MOVE, OK, RESOURCE_ENERGY, RESOURCE_HYDROGEN, STRUCTURE_STORAGE } = constants;

function setupGlobals(): { prevGame: any; prevRoomPosition: any } {
  const g = global as any;
  Object.assign(g, constants);
  const prevGame = g.Game;
  const prevRoomPosition = g.RoomPosition;
  g.Game = {
    time: 100,
    rooms: { W1N1: { controller: { level: 8 } } },
    map: { getRoomTerrain: () => ({ get: () => 0 }), findRoute: () => [] },
    cpu: { getUsed: () => 0 }
  };
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
  };
  return { prevGame, prevRoomPosition };
}

function makeStorage(energy: number, roomName = "W1N1"): any {
  return {
    structureType: STRUCTURE_STORAGE,
    pos: { x: 25, y: 25, roomName },
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 1000000 - energy
    }
  };
}

function makeNode(overrides: Partial<WorldNode> & { id: string; kind: WorldNode["kind"] }): WorldNode {
  return {
    room: "W1N1",
    x: 20,
    y: 20,
    bufferedEnergy: 0,
    edges: {},
    stores: [],
    ...overrides
  } as WorldNode;
}

function makeCreep(opts: {
  ttl: number;
  x?: number;
  y?: number;
  roomName?: string;
  roomStorageEnergy?: number;
  roomLevel?: number;
  retired?: boolean;
  carry?: number;
  energy?: number;
  used?: number;
}): { creep: any; suicides: number; moves: number } {
  const carry = opts.carry ?? 4;
  const capacity = carry * 50;
  const energy = opts.energy ?? 0;
  const used = opts.used ?? energy;
  const roomName = opts.roomName ?? "W1N1";
  let suicides = 0;
  let moves = 0;
  const room: any = {
    name: roomName,
    controller: { level: opts.roomLevel ?? 8 },
    storage: opts.roomStorageEnergy !== undefined ? makeStorage(opts.roomStorageEnergy, roomName) : undefined,
    lookForAt: () => [],
    lookForAtArea: () => [],
    find: () => []
  };
  const creep: any = {
    id: "c1",
    name: "h1",
    my: true,
    spawning: false,
    fatigue: 0,
    ticksToLive: opts.ttl,
    pos: {
      x: opts.x ?? 30,
      y: opts.y ?? 30,
      roomName,
      getRangeTo: (t: any) =>
        Math.max(Math.abs((opts.x ?? 30) - (t.pos?.x ?? t.x)), Math.abs((opts.y ?? 30) - (t.pos?.y ?? t.y))),
      isNearTo: () => false,
      findClosestByPath: () => null
    },
    room,
    memory: { job: "haul:src->spawn", arrived: true, ...(opts.retired ? { retired: true } : {}) },
    store: {
      [RESOURCE_ENERGY]: energy,
      [RESOURCE_HYDROGEN]: 0,
      getFreeCapacity: () => Math.max(0, capacity - used),
      getUsedCapacity: () => used,
      getCapacity: () => capacity
    },
    getActiveBodyparts: (type: string) => (type === CARRY ? carry : type === MOVE ? carry : 0),
    suicide: () => {
      suicides++;
      return OK;
    },
    moveTo: () => {
      moves++;
      return OK;
    },
    move: () => {
      moves++;
      return OK;
    },
    transfer: () => OK,
    withdraw: () => OK,
    pickup: () => OK
  };
  return {
    creep,
    get suicides() {
      return suicides;
    },
    get moves() {
      return moves;
    }
  };
}

describe("HAUL-RETIRE-SUICIDE-R8", () => {
  let prevGame: any;
  let prevRoomPosition: any;
  before(() => {
    const saved = setupGlobals();
    prevGame = saved.prevGame;
    prevRoomPosition = saved.prevRoomPosition;
  });
  beforeEach(() => {
    (global as any).Game.rooms = { W1N1: { controller: { level: 8 } } };
  });
  after(() => {
    if (prevGame === undefined) delete (global as any).Game;
    else (global as any).Game = prevGame;
    if (prevRoomPosition === undefined) delete (global as any).RoomPosition;
    else (global as any).RoomPosition = prevRoomPosition;
  });

  describe("runHauling", () => {
    it("does not suicide when richHub is false (missing storage, < 10000, or RCL < 8)", () => {
      const fromNode = makeNode({ id: "src:1", kind: "source", x: 10, y: 10 });
      const toNoStorage = makeNode({ id: "spawn:W1N1", kind: "spawn", x: 25, y: 25, stores: [] });
      const c1 = makeCreep({ ttl: 10, retired: false });
      runHauling(fromNode, toNoStorage, c1.creep, 20, 40);
      assert.isTrue(Boolean(c1.creep.memory.retired));
      assert.equal(c1.suicides, 0);

      runHauling(fromNode, toNoStorage, c1.creep, 20, 40);
      assert.equal(c1.suicides, 0);

      const toLowStorage = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        x: 25,
        y: 25,
        stores: [makeStorage(9999)]
      });
      const c2 = makeCreep({ ttl: 10, retired: true });
      runHauling(fromNode, toLowStorage, c2.creep, 20, 40);
      assert.equal(c2.suicides, 0);

      // RCL7 with >= 10000 storage must NOT suicide.
      (global as any).Game.rooms.W1N1 = { controller: { level: 7 } };
      const toRichR7 = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        x: 25,
        y: 25,
        stores: [makeStorage(50000)]
      });
      const c3 = makeCreep({ ttl: 10, roomLevel: 7, retired: true });
      runHauling(fromNode, toRichR7, c3.creep, 20, 40);
      assert.equal(c3.suicides, 0);
    });

    it("sets retired=true without dying on first tick with richHub=true, then suicides on next tick", () => {
      const fromNode = makeNode({ id: "src:1", kind: "source", x: 10, y: 10 });
      const toNode = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        x: 25,
        y: 25,
        stores: [makeStorage(10000)]
      });
      const c = makeCreep({ ttl: 10, retired: false });

      runHauling(fromNode, toNode, c.creep, 20, 40);
      assert.isTrue(Boolean(c.creep.memory.retired));
      assert.equal(c.suicides, 0);

      const movesBefore = c.moves;
      runHauling(fromNode, toNode, c.creep, 20, 40);
      assert.equal(c.suicides, 1);
      assert.equal(c.moves, movesBefore);
    });

    it("suicides on second tick when richHub comes from fromNode storage at RCL8, and skips relay destinations", () => {
      const richFrom = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        x: 25,
        y: 25,
        stores: [makeStorage(15000)]
      });
      const ctrl = makeNode({ id: "ctrl:W1N1", kind: "controller", x: 40, y: 40 });
      const cFrom = makeCreep({ ttl: 10, retired: true });
      runHauling(richFrom, ctrl, cFrom.creep, 20, 40);
      assert.equal(cFrom.suicides, 1);

      const remoteSrc = makeNode({ id: "src:r", kind: "source", room: "W2N1", x: 10, y: 10 });
      const relay = makeNode({ id: "relay:W1N1", kind: "relay", room: "W1N1", x: 2, y: 25 });
      const cRelay = makeCreep({ ttl: 10, roomName: "W1N1", roomStorageEnergy: 50000, retired: true });
      runHauling(remoteSrc, relay, cRelay.creep, 20, 40);
      assert.equal(cRelay.suicides, 0);
    });

    it("does not suicide when localTender is true even if richHub is true", () => {
      const fromNode = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        x: 30,
        y: 30,
        bufferedEnergy: 0,
        refills: [{ store: { getFreeCapacity: () => 300 } } as any],
        stores: [makeStorage(20000)]
      });
      const toNode = makeNode({ id: "ctrl:W1N1", kind: "controller", x: 40, y: 40 });
      const c = makeCreep({ ttl: 10, x: 30, y: 30, retired: true });
      runHauling(fromNode, toNode, c.creep, 20, 40);
      assert.equal(c.suicides, 0);
    });
  });

  describe("runMineralHauling", () => {
    it("does not suicide when storage is missing, < 10000, or RCL < 8", () => {
      const fromNode = makeNode({
        id: "min:W1N1",
        kind: "mineral" as any,
        x: 10,
        y: 10,
        mineralType: RESOURCE_HYDROGEN
      });
      const toLow = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        x: 25,
        y: 25,
        stores: [makeStorage(9999)]
      });
      const c = makeCreep({ ttl: 10, retired: false });

      runMineralHauling(fromNode, toLow, c.creep, 20);
      assert.isTrue(Boolean(c.creep.memory.retired));
      assert.equal(c.suicides, 0);

      runMineralHauling(fromNode, toLow, c.creep, 20);
      assert.equal(c.suicides, 0);

      (global as any).Game.rooms.W1N1 = { controller: { level: 7 } };
      const toRichR7 = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        x: 25,
        y: 25,
        stores: [makeStorage(50000)]
      });
      const cR7 = makeCreep({ ttl: 10, roomLevel: 7, retired: true });
      runMineralHauling(fromNode, toRichR7, cR7.creep, 20);
      assert.equal(cR7.suicides, 0);
    });

    it("sets retired=true without dying on first tick with richHub=true, then suicides on next tick", () => {
      const fromNode = makeNode({
        id: "min:W1N1",
        kind: "mineral" as any,
        x: 10,
        y: 10,
        mineralType: RESOURCE_HYDROGEN
      });
      const toRich = makeNode({
        id: "spawn:W1N1",
        kind: "spawn",
        x: 25,
        y: 25,
        stores: [makeStorage(10000)]
      });
      const c = makeCreep({ ttl: 10, retired: false });

      runMineralHauling(fromNode, toRich, c.creep, 20);
      assert.isTrue(Boolean(c.creep.memory.retired));
      assert.equal(c.suicides, 0);

      const movesBefore = c.moves;
      runMineralHauling(fromNode, toRich, c.creep, 20);
      assert.equal(c.suicides, 1);
      assert.equal(c.moves, movesBefore);
    });
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runRepair } from "../../src/ops/defs/repair";
import type { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, MOVE, OK, ERR_BUSY, RESOURCE_ENERGY, STRUCTURE_CONTAINER, STRUCTURE_STORAGE, WORK } = constants;

class FakeRoomPosition {
  x: number;
  y: number;
  roomName: string;
  constructor(x: number, y: number, roomName: string) {
    this.x = x;
    this.y = y;
    this.roomName = roomName;
  }
  getDirectionTo(target: number | { x: number; y: number }, y?: number): number {
    const tx = typeof target === "number" ? target : target.x;
    const ty = typeof target === "number" ? y! : target.y;
    const dx = Math.sign(tx - this.x);
    const dy = Math.sign(ty - this.y);
    if (dx === 0 && dy === -1) return 1;
    if (dx === 1 && dy === -1) return 2;
    if (dx === 1 && dy === 0) return 3;
    if (dx === 1 && dy === 1) return 4;
    if (dx === 0 && dy === 1) return 5;
    if (dx === -1 && dy === 1) return 6;
    if (dx === -1 && dy === 0) return 7;
    return 8;
  }
}

function makeStore(initial: number, capacity: number): any {
  const state = { energy: initial };
  return new Proxy(state, {
    get(target, prop) {
      if (prop === RESOURCE_ENERGY) return target.energy;
      if (prop === "getCapacity") return () => capacity;
      if (prop === "getUsedCapacity") return () => target.energy;
      if (prop === "getFreeCapacity") return () => Math.max(0, capacity - target.energy);
      return (target as any)[prop];
    },
    set(target, prop, val) {
      if (prop === RESOURCE_ENERGY) {
        target.energy = val;
        return true;
      }
      (target as any)[prop] = val;
      return true;
    }
  });
}

function makeScenario(opts: {
  creepX: number;
  creepY: number;
  carried: number;
  cap?: number;
  work?: number;
  memoryD?: boolean;
  containerEnergy: number;
  storageEnergy?: number;
  withdrawResult?: number;
}) {
  const room = "W0N1";
  const cap = opts.cap ?? 100;
  const work = opts.work ?? 2;
  const moves: any[] = [];
  const repairs: any[] = [];
  const withdraws: any[] = [];

  const storage: any = {
    id: "storage1",
    structureType: STRUCTURE_STORAGE,
    pos: new FakeRoomPosition(21, 33, room),
    store: makeStore(opts.storageEnergy ?? 1000, 1000000)
  };
  const supplyNode: WorldNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 21,
    y: 33,
    spots: 3,
    edges: {},
    bufferedEnergy: opts.storageEnergy ?? 1000,
    stores: [storage]
  };
  const larder: any = {
    id: "container1",
    structureType: STRUCTURE_CONTAINER,
    pos: new FakeRoomPosition(33, 33, room),
    hits: 100000,
    hitsMax: 250000,
    store: makeStore(opts.containerEnergy, 2000)
  };

  const parts: { type: string }[] = [];
  for (let i = 0; i < work; i++) parts.push({ type: WORK });
  for (let i = 0; i < Math.ceil(cap / 50); i++) parts.push({ type: CARRY });
  for (let i = 0; i < 4; i++) parts.push({ type: MOVE });

  const creep: any = {
    id: "repair1",
    name: "repair_131822_Spawn2",
    my: true,
    room: {
      name: room,
      find: () => [],
      lookForAt: () => []
    },
    pos: new FakeRoomPosition(opts.creepX, opts.creepY, room),
    memory: { job: `repair:${room}`, d: opts.memoryD },
    store: makeStore(opts.carried, cap),
    ticksToLive: 1000,
    body: parts,
    getActiveBodyparts: (t: string) => parts.filter(p => p.type === t).length,
    moveTo: (target: any) => {
      moves.push(target);
      return OK;
    },
    withdraw: (target: any, resource: string) => {
      withdraws.push({ target, resource });
      return opts.withdrawResult ?? OK;
    },
    repair: (target: any) => {
      repairs.push(target);
      return OK;
    },
    pickup: () => ERR_BUSY
  };

  return { supplyNode, storage, larder, creep, moves, repairs, withdraws };
}

describe("FIX-REPAIR-LARDER-STICKY", () => {
  let prevGame: any;
  let prevPos: any;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    prevPos = g.RoomPosition;
    g.RoomPosition = FakeRoomPosition;
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      rooms: {
        W0N1: {
          name: "W0N1",
          find: () => [],
          lookForAt: () => []
        }
      },
      map: {
        getRoomTerrain: () => ({ get: () => 0 })
      }
    };
  });

  afterEach(() => {
    const g = global as any;
    if (prevGame === undefined) delete g.Game;
    else g.Game = prevGame;
    if (prevPos === undefined) delete g.RoomPosition;
    else g.RoomPosition = prevPos;
  });

  it("sets creep.memory.d = true after withdrawing from a larder and keeps repairing on the next tick", () => {
    const s = makeScenario({
      creepX: 33,
      creepY: 32,
      carried: 0,
      cap: 100,
      work: 2,
      memoryD: false,
      containerEnergy: 30,
      storageEnergy: 1000
    });

    const r1 = runRepair(s.supplyNode, s.larder, s.creep);
    assert.equal(s.withdraws.length, 1);
    assert.equal(s.withdraws[0].target, s.larder);
    assert.equal(s.repairs.length, 1);
    assert.equal(r1.gave[0].amount, 2);
    assert.isTrue(s.creep.memory.d, "expected creep.memory.d to flip true after larder withdraw");

    (global as any).Game.time = 1001;
    s.larder.store[RESOURCE_ENERGY] = 0;
    s.creep.store[RESOURCE_ENERGY] = 28;
    s.moves.length = 0;
    s.repairs.length = 0;
    s.withdraws.length = 0;

    const r2 = runRepair(s.supplyNode, s.larder, s.creep);
    assert.isTrue(s.creep.memory.d);
    assert.equal(s.moves.length, 0, "repairer should stay beside the container instead of walking to supplyNode");
    assert.equal(s.repairs.length, 1);
    assert.equal(r2.gave[0].amount, 2);
  });

  it("does not set creep.memory.d = true when larder withdraw fails or moveToward returns false", () => {
    const failed = makeScenario({
      creepX: 33,
      creepY: 32,
      carried: 0,
      cap: 100,
      work: 2,
      memoryD: false,
      containerEnergy: 30,
      storageEnergy: 1000,
      withdrawResult: ERR_BUSY
    });
    runRepair(failed.supplyNode, failed.larder, failed.creep);
    assert.equal(failed.withdraws.length, 1);
    assert.isFalse(failed.creep.memory.d, "failed withdraw must not flip creep.memory.d");

    const walking = makeScenario({
      creepX: 33,
      creepY: 30,
      carried: 0,
      cap: 100,
      work: 2,
      memoryD: false,
      containerEnergy: 30,
      storageEnergy: 1000
    });
    runRepair(walking.supplyNode, walking.larder, walking.creep);
    assert.equal(walking.moves.length, 1);
    assert.equal(walking.withdraws.length, 0);
    assert.isFalse(walking.creep.memory.d, "walking toward larder must not flip creep.memory.d");
  });

  it("resets creep.memory.d = false via syncDelivery when carried hits 0 and refills from supplyNode", () => {
    const s = makeScenario({
      creepX: 33,
      creepY: 32,
      carried: 0,
      cap: 100,
      work: 2,
      memoryD: true,
      containerEnergy: 0,
      storageEnergy: 1000
    });

    runRepair(s.supplyNode, s.larder, s.creep);
    assert.isFalse(s.creep.memory.d, "syncDelivery should reset d=false when empty");
    assert.equal(s.moves.length, 1);
    assert.equal(s.moves[0], s.storage, "repairer should head back to supplyNode storage to refill");
    assert.equal(s.repairs.length, 0);
  });
});

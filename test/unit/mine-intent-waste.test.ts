/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runSourceMining } from "../../src/ops/defs/mine";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function makePos(x: number, y: number, roomName = "W0N0"): any {
  return {
    x,
    y,
    roomName,
    getRangeTo: (t: any) => Math.max(Math.abs(x - (t.pos ? t.pos.x : t.x)), Math.abs(y - (t.pos ? t.pos.y : t.y))),
    isNearTo: (t: any) => Math.max(Math.abs(x - (t.pos ? t.pos.x : t.x)), Math.abs(y - (t.pos ? t.pos.y : t.y))) <= 1
  };
}

describe("mine wasted intent guards", () => {
  const saved: Record<string, unknown> = {};
  before(() => {
    for (const k of Object.keys(C)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = C[k];
    }
    saved.Game = (global as any).Game;
    (global as any).Game = { time: 100, cpu: { getUsed: () => 0 } };
  });
  after(() => Object.assign(global, saved));

  it("equal-strength replacement miner adjacent to occupied container does not spam moveTo", () => {
    let moveToCalls = 0;
    let harvestCalls = 0;
    const park = {
      id: "cont1",
      structureType: C.STRUCTURE_CONTAINER,
      pos: makePos(25, 24),
      store: { energy: 0, getFreeCapacity: () => 2000 }
    };
    const src = { id: "s1", energy: 3000, pos: makePos(25, 25) };
    const occupant: any = {
      id: "oldMiner",
      name: "mine_1",
      my: true,
      spawning: false,
      fatigue: 0,
      memory: { job: "mine:src:s1", arrived: true },
      pos: makePos(25, 24),
      getActiveBodyparts: (p: string) => (p === C.WORK ? 5 : p === C.MOVE ? 1 : 0)
    };
    const room: any = {
      name: "W0N0",
      lookForAt: (type: string, x: number, y: number) => (type === C.LOOK_CREEPS && x === 25 && y === 24 ? [occupant] : []),
      lookForAtArea: () => []
    };
    const creep: any = {
      id: "newMiner",
      name: "mine_2",
      my: true,
      spawning: false,
      fatigue: 0,
      ticksToLive: 1400,
      memory: { job: "mine:src:s1" },
      room,
      pos: makePos(24, 23),
      store: { energy: 0, getFreeCapacity: () => 0, getCapacity: () => 0 },
      getActiveBodyparts: (p: string) => (p === C.WORK ? 5 : p === C.MOVE ? 1 : 0),
      moveTo: () => {
        moveToCalls++;
        return C.OK;
      },
      move: () => C.OK,
      harvest: () => {
        harvestCalls++;
        return C.OK;
      }
    };
    const sourceNode: any = {
      id: "src:s1",
      kind: "source",
      room: "W0N0",
      x: 25,
      y: 25,
      source: src,
      stores: [park],
      piles: []
    };

    runSourceMining(sourceNode, creep, [occupant, creep]);
    assert.strictEqual(moveToCalls, 0, "should not call moveTo onto occupied equal-strength container");
    assert.strictEqual(harvestCalls, 0, "range 2 from source should not harvest");
  });

  it("link-miner skips tiny partial container withdraw when free <= harvestRate and container exceeds free", () => {
    const cap = 50;
    let creepEnergy = 40;
    let linkEnergy = 0;
    const calls = { transfer: 0, withdraw: 0, harvest: 0 };

    const src = { id: "s1", energy: 3000, pos: makePos(14, 13) };
    const link = {
      id: "lk1",
      pos: makePos(16, 13),
      store: {
        get energy() {
          return linkEnergy;
        },
        getFreeCapacity: () => Math.max(0, 800 - linkEnergy),
        getCapacity: () => 800
      }
    };
    const cont = {
      id: "cont1",
      structureType: C.STRUCTURE_CONTAINER,
      pos: makePos(15, 13),
      store: { energy: 139, getFreeCapacity: () => 2000 - 139 }
    };
    const room: any = { name: "W0N0", lookForAtArea: () => [] };
    const creep: any = {
      id: "miner1",
      name: "m1",
      my: true,
      spawning: false,
      fatigue: 0,
      ticksToLive: 1000,
      memory: { job: "mine:src:s1", arrived: true },
      room,
      pos: makePos(15, 13),
      store: {
        get energy() {
          return creepEnergy;
        },
        getFreeCapacity: () => Math.max(0, cap - creepEnergy),
        getCapacity: () => cap
      },
      getActiveBodyparts: (p: string) => (p === C.WORK ? 5 : p === C.CARRY ? 1 : p === C.MOVE ? 1 : 0),
      transfer: () => {
        calls.transfer++;
        return C.OK;
      },
      withdraw: () => {
        calls.withdraw++;
        return C.OK;
      },
      harvest: () => {
        calls.harvest++;
        return C.OK;
      },
      move: () => C.OK,
      moveTo: () => C.OK
    };
    const sourceNode: any = {
      id: "src:s1",
      kind: "source",
      room: "W0N0",
      x: 14,
      y: 13,
      source: src,
      link,
      stores: [cont],
      piles: []
    };

    runSourceMining(sourceNode, creep, [creep]);
    assert.strictEqual(calls.transfer, 1, "should still flush carried energy to link");
    assert.strictEqual(calls.harvest, 1, "should still harvest source");
    assert.strictEqual(calls.withdraw, 0, "should skip tiny 10e withdraw so next tick drains 40e in one batch");
  });
});

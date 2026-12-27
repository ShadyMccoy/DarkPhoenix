/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { bankSpare } from "../../src/ops/stock";
import { runDigging } from "../../src/ops/ops";
import { savesEnergy } from "../../src/ops/planner";

const graph = (stored: number, energyAvailable: number): any => ({
  roomName: "W0N0",
  rooms: { W0N0: { energyAvailable, energyCapacityAvailable: 2300 } },
  spawnNode: { stores: [{ structureType: "storage", store: { energy: stored } }] }
});

describe("gym 3: shipping energy the spawn does not need", () => {
  it("is what the bank holds after topping up the spawn and extensions", () => {
    assert.equal(bankSpare(graph(500, 2300)), 500);
    assert.equal(bankSpare(graph(2500, 0)), 200);
    assert.isBelow(bankSpare(graph(500, 1000)), 0);
  });

  it("with a mineral crew planned, upgraders wait while a miner's price is not yet in the extensions", () => {
    const op = (kind: string, inputs: object, cost: object): any => ({
      kind,
      id: `${kind}:x`,
      inputs,
      body: { work: 0, carry: 0, move: 0, ...cost },
      score: { gives: [] },
      target: 1,
      priority: 500,
      replaceLead: 0
    });
    const miner = op("mine", { sourceNodeId: "src:x", sourceRate: 10 }, { work: 5, carry: 1, move: 1 });
    const saves = (crew: any, energyAvailable: number): boolean => {
      const g = graph(0, energyAvailable);
      g.rooms.W0N0.creeps = [];
      const world = { ...g, nodes: {}, relayNodes: [], damagedRoads: [], controllerNode: null, terminalNode: null };
      return savesEnergy(world, { ops: [miner, crew], expectedMinedEt: 10 } as any);
    };
    const digger = op("dig", { fuel: 0 }, { work: 16, carry: 6, move: 8 });
    const upgrader = op("upgrade", {}, { work: 10, carry: 1, move: 1 });
    assert.isTrue(saves(digger, 597));
    assert.isFalse(saves(digger, 600), "the miner can be paid");
    assert.isFalse(saves(upgrader, 597));
  });

  let game: unknown;
  before(() => {
    game = (global as any).Game;
    (global as any).Game = { time: 1, cpu: { getUsed: () => 0 } };
  });
  after(() => {
    (global as any).Game = game;
  });

  const withdrawn = (spare: number, atDesk = 0): number => {
    const room = { name: "W0N0" };
    const pos = { x: 1, y: 1, roomName: "W0N0", getRangeTo: () => 1, isNearTo: () => true, inRangeTo: () => true };
    const store = (held: Record<string, number>, free = 1e6): any =>
      Object.defineProperties(
        { ...held },
        { getFreeCapacity: { value: () => free }, getUsedCapacity: { value: () => 0 } }
      );
    const bank: any = { id: "bank", structureType: "storage", room, pos, store: store({ energy: 5000, Z: 0 }) };
    const terminal: any = { id: "desk", structureType: "terminal", room, pos, store: store({ energy: atDesk, Z: 0 }) };
    let took = 0;
    const creep: any = {
      name: "d",
      memory: { job: "dig:x" },
      ticksToLive: 1000,
      room,
      pos,
      store: store({ energy: 0, Z: 0 }, 300),
      getActiveBodyparts: () => 5,
      withdraw: (_: any, __: string, n: number) => ((took = n), 0),
      harvest: () => 0,
      moveTo: () => 0
    };
    const mineral: any = { id: "m", room, pos, mineralType: "Z", mineralAmount: 1000 };
    runDigging(
      {
        mineral: { id: "mineral:m", mineral, extractor: { cooldown: 0 }, x: 1, y: 1, room: "W0N0" } as any,
        to: { id: "terminal:t", terminal } as any,
        hub: { id: "spawn", stores: [bank] } as any,
        dist: 5,
        fuel: 1000,
        spare
      },
      creep
    );
    return took;
  };

  it("the digger takes a load of it and never more than is spare", () => {
    assert.equal(withdrawn(5000), 300);
    assert.equal(withdrawn(120), 120);
    assert.equal(withdrawn(10), 0);
    assert.equal(withdrawn(-800), 0);
  });

  it("and none once the terminal has enough", () => {
    assert.equal(withdrawn(5000, 1000), 0);
  });
});

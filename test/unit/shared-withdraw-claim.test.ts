/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { moveOrWithdraw, takeEnergyAt } from "../../src/ops/defs/shared";
import { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  MOVE,
  OK,
  RESOURCE_ENERGY,
  STRUCTURE_CONTAINER,
  STRUCTURE_LINK
} = constants;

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
    time: 5000,
    cpu: { getUsed: () => 0 },
    creeps: {},
    rooms: {
      W1N1: {
        name: "W1N1",
        lookForAt: () => [],
        lookForAtArea: () => []
      }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
}

function restoreGlobals(): void {
  const g = global as any;
  for (const [k, v] of Object.entries(savedGlobals)) {
    if (v === undefined) delete g[k];
    else g[k] = v;
  }
}

function makeStore(energy: number, cap: number): any {
  const store: any = {
    [RESOURCE_ENERGY]: energy,
    getCapacity: () => cap,
    getUsedCapacity: () => store[RESOURCE_ENERGY],
    getFreeCapacity: () => Math.max(0, cap - store[RESOURCE_ENERGY])
  };
  return store;
}

function makeStruct(type: string, id: string, x: number, y: number, energy: number, cap: number): any {
  return {
    id,
    structureType: type,
    pos: new (global as any).RoomPosition(x, y, "W1N1"),
    cooldown: 0,
    room: (global as any).Game.rooms.W1N1,
    store: makeStore(energy, cap)
  };
}

function makePile(id: string, x: number, y: number, amount: number): any {
  return {
    id,
    resourceType: RESOURCE_ENERGY,
    amount,
    pos: new (global as any).RoomPosition(x, y, "W1N1"),
    room: (global as any).Game.rooms.W1N1
  };
}

function makeHauler(id: string, x: number, y: number, cap = 400): { creep: any; actions: string[] } {
  const actions: string[] = [];
  const parts: { type: string }[] = [];
  for (let i = 0; i < Math.ceil(cap / 50); i++) parts.push({ type: CARRY });
  for (let i = 0; i < Math.ceil(cap / 50); i++) parts.push({ type: MOVE });
  const label = (t: any): string => t?.id ?? t?.structureType ?? "unknown";
  const creep: any = {
    id,
    my: true,
    pos: new (global as any).RoomPosition(x, y, "W1N1"),
    room: (global as any).Game.rooms.W1N1,
    memory: { job: "haul:src1->spawn:W1N1", arrived: true },
    body: parts,
    store: makeStore(0, cap),
    ticksToLive: 1000,
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length,
    withdraw: (t: any) => {
      actions.push(`withdraw:${label(t)}`);
      return OK;
    },
    pickup: (t: any) => {
      actions.push(`pickup:${label(t)}`);
      return OK;
    },
    moveTo: (t: any) => {
      actions.push(`moveTo:${label(t)}`);
      return OK;
    }
  };
  return { creep, actions };
}

describe("shared withdraw per-tick claim", () => {
  before(() => installGlobals());
  after(() => restoreGlobals());
  beforeEach(() => {
    (global as any).Game.time += 1;
  });

  it("prevents a second hauler from withdrawing the same depleted 50e container in the same tick", () => {
    const cont1 = makeStruct(STRUCTURE_CONTAINER, "cont50", 25, 25, 50, 2000);
    const cont2 = makeStruct(STRUCTURE_CONTAINER, "cont200", 27, 25, 200, 2000);
    const node: WorldNode = {
      id: "src1",
      kind: "source",
      room: "W1N1",
      x: 25,
      y: 25,
      stores: [cont1, cont2]
    } as WorldNode;

    const h1 = makeHauler("h1", 24, 25, 400);
    const h2 = makeHauler("h2", 26, 25, 400);

    assert.deepEqual(takeEnergyAt(h1.creep, node, 50), { found: true, took: 50 });
    assert.deepEqual(h1.actions, ["withdraw:cont50"]);

    assert.deepEqual(takeEnergyAt(h2.creep, node, 50), { found: true, took: 200 });
    assert.deepEqual(h2.actions, ["withdraw:cont200"]);
  });

  it("returns found:false for second hauler when only the claimed 50e container exists", () => {
    const cont = makeStruct(STRUCTURE_CONTAINER, "solo50", 25, 25, 50, 2000);
    const node: WorldNode = {
      id: "src1",
      kind: "source",
      room: "W1N1",
      x: 25,
      y: 25,
      stores: [cont]
    } as WorldNode;

    const h1 = makeHauler("h1", 24, 25, 400);
    const h2 = makeHauler("h2", 26, 25, 400);

    assert.deepEqual(takeEnergyAt(h1.creep, node, 50), { found: true, took: 50 });
    assert.deepEqual(h1.actions, ["withdraw:solo50"]);

    assert.deepEqual(takeEnergyAt(h2.creep, node, 50), { found: false, took: 0 });
    assert.deepEqual(h2.actions, []);
  });

  it("clears withdraw claims on Game.time rollover", () => {
    const cont = makeStruct(STRUCTURE_CONTAINER, "rollover50", 25, 25, 50, 2000);
    const node: WorldNode = {
      id: "src1",
      kind: "source",
      room: "W1N1",
      x: 25,
      y: 25,
      stores: [cont]
    } as WorldNode;

    const h1 = makeHauler("h1", 24, 25, 400);
    const h2 = makeHauler("h2", 26, 25, 400);

    assert.deepEqual(takeEnergyAt(h1.creep, node, 50), { found: true, took: 50 });
    (global as any).Game.time += 1;
    assert.deepEqual(takeEnergyAt(h2.creep, node, 50), { found: true, took: 50 });
    assert.deepEqual(h2.actions, ["withdraw:rollover50"]);
  });

  it("allows partial draws from a container until its remaining energy drops below threshold", () => {
    const cont = makeStruct(STRUCTURE_CONTAINER, "cont100", 25, 25, 100, 2000);
    const node: WorldNode = {
      id: "src1",
      kind: "source",
      room: "W1N1",
      x: 25,
      y: 25,
      stores: [cont]
    } as WorldNode;

    const h1 = makeHauler("h1", 24, 25, 50);
    const h2 = makeHauler("h2", 26, 25, 50);
    const h3 = makeHauler("h3", 25, 24, 50);

    assert.deepEqual(takeEnergyAt(h1.creep, node, 50), { found: true, took: 50 });
    assert.deepEqual(takeEnergyAt(h2.creep, node, 50), { found: true, took: 50 });
    assert.deepEqual(takeEnergyAt(h3.creep, node, 50), { found: false, took: 0 });
    assert.deepEqual(h1.actions, ["withdraw:cont100"]);
    assert.deepEqual(h2.actions, ["withdraw:cont100"]);
    assert.deepEqual(h3.actions, []);
  });

  it("only claims energy when adjacent withdraw succeeds, not on moveTo", () => {
    const cont = makeStruct(STRUCTURE_CONTAINER, "farCont50", 25, 25, 50, 2000);
    const node: WorldNode = {
      id: "src1",
      kind: "source",
      room: "W1N1",
      x: 25,
      y: 25,
      stores: [cont]
    } as WorldNode;

    const far = makeHauler("far", 20, 25, 400);
    const near = makeHauler("near", 26, 25, 400);

    assert.deepEqual(takeEnergyAt(far.creep, node, 50), { found: true, took: 0 });
    assert.deepEqual(far.actions, ["moveTo:farCont50"]);

    assert.deepEqual(takeEnergyAt(near.creep, node, 50), { found: true, took: 50 });
    assert.deepEqual(near.actions, ["withdraw:farCont50"]);
  });

  it("shares withdraw claims between moveOrWithdraw and takeEnergyAt, including links", () => {
    const link = makeStruct(STRUCTURE_LINK, "link50", 25, 25, 50, 800);
    const pile = makePile("pile100", 27, 25, 100);
    const node: WorldNode = {
      id: "spawn:W1N1",
      kind: "spawn",
      room: "W1N1",
      x: 25,
      y: 25,
      link,
      linkInflowEt: 20,
      piles: [pile]
    } as WorldNode;

    const h1 = makeHauler("h1", 24, 25, 400);
    const h2 = makeHauler("h2", 26, 25, 400);

    assert.strictEqual(moveOrWithdraw(h1.creep, link, 5), 50);
    assert.deepEqual(h1.actions, ["withdraw:link50"]);

    assert.deepEqual(takeEnergyAt(h2.creep, node, 50), { found: true, took: 100 });
    assert.deepEqual(h2.actions, ["pickup:pile100"]);
  });
});

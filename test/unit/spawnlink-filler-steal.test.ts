/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { pickupTargetAt, takeEnergyAt } from "../../src/ops/defs/shared";
import { runHubKeeper } from "../../src/ops/ops";
import { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  MOVE,
  OK,
  RESOURCE_ENERGY,
  STRUCTURE_CONTAINER,
  STRUCTURE_EXTENSION,
  STRUCTURE_LINK,
  STRUCTURE_STORAGE,
  WORK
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
    time: 1000,
    cpu: { getUsed: () => 0 },
    creeps: {},
    rooms: { W1N1: { name: "W1N1", lookForAtArea: () => [] } },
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
    room: { name: "W1N1", lookForAtArea: () => [] },
    store: makeStore(energy, cap)
  };
}

function makeCreep(opts: {
  x?: number;
  y?: number;
  carried?: number;
  cap?: number;
  work?: number;
  move?: number;
}): { creep: any; actions: string[] } {
  const actions: string[] = [];
  const cap = opts.cap ?? 400;
  const carried = opts.carried ?? 0;
  const parts: { type: string }[] = [];
  for (let i = 0; i < (opts.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < Math.ceil(cap / 50); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (opts.move ?? 1); i++) parts.push({ type: MOVE });
  const label = (t: any): string => t?.id ?? t?.structureType ?? "unknown";
  const creep: any = {
    id: "c1",
    my: true,
    pos: new (global as any).RoomPosition(opts.x ?? 26, opts.y ?? 25, "W1N1"),
    room: { name: "W1N1", lookForAtArea: () => [] },
    memory: { job: "haul:spawn:W1N1->spawn:W1N1", arrived: true },
    body: parts,
    store: makeStore(carried, cap),
    ticksToLive: 1000,
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length,
    withdraw: (t: any) => {
      actions.push(`withdraw:${label(t)}`);
      return OK;
    },
    transfer: (t: any) => {
      actions.push(`transfer:${label(t)}`);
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

describe("FIX-SPAWNLINK-FILLER-STEAL: outbound spawn.link protection", () => {
  before(() => installGlobals());
  after(() => restoreGlobals());

  it("prefers stocked storage over outbound-only spawn.link in takeEnergyAt and pickupTargetAt (even when beside link)", () => {
    const link = makeStruct(STRUCTURE_LINK, "spawnLink", 27, 25, 800, 800);
    const storage = makeStruct(STRUCTURE_STORAGE, "storage", 23, 25, 150000, 1000000);
    const node: WorldNode = {
      id: "spawn:W1N1",
      kind: "spawn",
      room: "W1N1",
      x: 25,
      y: 25,
      link,
      stores: [storage],
      linkInflowEt: 0
    } as WorldNode;

    const { creep, actions } = makeCreep({ x: 26, y: 25 });
    const target = pickupTargetAt(creep, node, 50, 400);
    assert.strictEqual(target, storage);

    const res = takeEnergyAt(creep, node, 50);
    assert.isTrue(res.found);
    assert.deepEqual(actions, ["moveTo:storage"]);

    const adj = makeCreep({ x: 24, y: 25 });
    const adjRes = takeEnergyAt(adj.creep, node, 1);
    assert.deepEqual(adjRes, { found: true, took: 400 });
    assert.deepEqual(adj.actions, ["withdraw:storage"]);
  });

  it("prefers stocked container over outbound-only spawn.link when linkInflowEt is undefined", () => {
    const link = makeStruct(STRUCTURE_LINK, "spawnLink", 27, 25, 400, 800);
    const cont = makeStruct(STRUCTURE_CONTAINER, "hubCont", 25, 27, 1500, 2000);
    const node: WorldNode = {
      id: "spawn:W1N1",
      kind: "spawn",
      room: "W1N1",
      x: 25,
      y: 25,
      link,
      stores: [cont]
    } as WorldNode;

    const { creep, actions } = makeCreep({ x: 26, y: 25 });
    assert.strictEqual(pickupTargetAt(creep, node, 50, 400), cont);
    takeEnergyAt(creep, node, 1);
    assert.deepEqual(actions, ["moveTo:hubCont"]);
  });

  it("makes runHubKeeper draw refill energy from stocked storage instead of outbound spawn.link", () => {
    const link = makeStruct(STRUCTURE_LINK, "spawnLink", 27, 25, 800, 800);
    const storage = makeStruct(STRUCTURE_STORAGE, "storage", 25, 26, 150000, 1000000);
    const ext = makeStruct(STRUCTURE_EXTENSION, "ext1", 24, 24, 0, 50);
    const hubNode: WorldNode = {
      id: "spawn:W1N1",
      kind: "spawn",
      room: "W1N1",
      x: 25,
      y: 25,
      link,
      stores: [storage],
      refills: [ext],
      linkInflowEt: 0
    } as WorldNode;

    const { creep, actions } = makeCreep({ x: 26, y: 25 });
    runHubKeeper(hubNode, undefined, creep);
    assert.deepEqual(actions, ["withdraw:storage"]);
  });

  it("falls back to outbound spawn.link when hub storage is empty, below threshold, or absent", () => {
    const link = makeStruct(STRUCTURE_LINK, "spawnLink", 27, 25, 800, 800);
    const emptyStorage = makeStruct(STRUCTURE_STORAGE, "storage", 25, 26, 0, 1000000);
    const lowStorage = makeStruct(STRUCTURE_STORAGE, "storage", 25, 26, 20, 1000000);

    const emptyNode = {
      id: "spawn:W1N1",
      kind: "spawn",
      room: "W1N1",
      x: 25,
      y: 25,
      link,
      stores: [emptyStorage],
      linkInflowEt: 0
    } as WorldNode;
    const g = global as any;
    const c1 = makeCreep({ x: 26, y: 25 });
    assert.strictEqual(pickupTargetAt(c1.creep, emptyNode, 50, 400), link);
    assert.deepEqual(takeEnergyAt(c1.creep, emptyNode, 50), { found: true, took: 400 });
    assert.deepEqual(c1.actions, ["withdraw:spawnLink"]);

    g.Game.time += 1;
    const lowNode = { ...emptyNode, stores: [lowStorage] } as WorldNode;
    const c2 = makeCreep({ x: 26, y: 25 });
    assert.strictEqual(pickupTargetAt(c2.creep, lowNode, 50, 400), link);
    assert.deepEqual(takeEnergyAt(c2.creep, lowNode, 50), { found: true, took: 400 });
    assert.deepEqual(c2.actions, ["withdraw:spawnLink"]);

    g.Game.time += 1;
    const noStoreNode = { ...emptyNode, stores: [] } as WorldNode;
    const c3 = makeCreep({ x: 26, y: 25 });
    assert.strictEqual(pickupTargetAt(c3.creep, noStoreNode, 50, 400), link);
    assert.deepEqual(takeEnergyAt(c3.creep, noStoreNode, 50), { found: true, took: 400 });
    assert.deepEqual(c3.actions, ["withdraw:spawnLink"]);
  });

  it("still allows spawn.link when inbound links feed it (linkInflowEt > 0)", () => {
    const link = makeStruct(STRUCTURE_LINK, "spawnLink", 27, 25, 800, 800);
    const storage = makeStruct(STRUCTURE_STORAGE, "storage", 25, 26, 150000, 1000000);
    const node: WorldNode = {
      id: "spawn:W1N1",
      kind: "spawn",
      room: "W1N1",
      x: 25,
      y: 25,
      link,
      stores: [storage],
      linkInflowEt: 20
    } as WorldNode;

    const { creep, actions } = makeCreep({ x: 26, y: 25 });
    assert.strictEqual(pickupTargetAt(creep, node, 50, 400), link);
    assert.deepEqual(takeEnergyAt(creep, node, 50), { found: true, took: 400 });
    assert.deepEqual(actions, ["withdraw:spawnLink"]);
  });

  it("leaves controller link selection unchanged", () => {
    const link = makeStruct(STRUCTURE_LINK, "ctrlLink", 27, 25, 400, 800);
    const cont = makeStruct(STRUCTURE_CONTAINER, "ctrlCont", 25, 26, 2000, 2000);
    const node: WorldNode = {
      id: "ctrl:W1N1",
      kind: "controller",
      room: "W1N1",
      x: 25,
      y: 25,
      link,
      stores: [cont],
      linkInflowEt: 0
    } as WorldNode;

    const { creep, actions } = makeCreep({ x: 26, y: 25, work: 10 });
    assert.strictEqual(pickupTargetAt(creep, node, 1, 400), link);
    assert.deepEqual(takeEnergyAt(creep, node, 1), { found: true, took: 400 });
    assert.deepEqual(actions, ["withdraw:ctrlLink"]);
  });
});

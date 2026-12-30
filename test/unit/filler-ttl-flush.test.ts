/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runFilling } from "../../src/ops/ops";
import { WorldNode } from "../../src/ops/types";

const ROOM = "W0N0";
const at = (x: number, y: number) => ({ x, y, roomName: ROOM });

function makeStore(energy: number, capacity: number) {
  return {
    energy,
    getFreeCapacity: () => capacity - energy,
    getCapacity: () => capacity
  };
}

function makeStructure(structureType: string, x: number, y: number, energy: number, capacity: number) {
  return {
    id: `${structureType}_${x}_${y}`,
    structureType,
    pos: at(x, y),
    store: makeStore(energy, capacity)
  };
}

function runTick(opts: {
  ttl: number;
  carried: number;
  carryCap?: number;
  pos: { x: number; y: number };
  bank?: { x: number; y: number };
  depositType?: "storage" | "container";
  bankEnergy?: number;
  bankCap?: number;
  needy?: any[];
  d?: boolean;
}): { intents: string[]; retired: boolean; memory: any } {
  const g = global as any;
  const savedGame = g.Game;
  const savedPos = g.RoomPosition;
  const savedKeys: Record<string, unknown> = {};
  const consts: Record<string, unknown> = {
    RESOURCE_ENERGY: "energy",
    STRUCTURE_SPAWN: "spawn",
    STRUCTURE_STORAGE: "storage",
    STRUCTURE_EXTENSION: "extension",
    STRUCTURE_CONTAINER: "container",
    STRUCTURE_ROAD: "road",
    TERRAIN_MASK_WALL: 1,
    TERRAIN_MASK_SWAMP: 2,
    LOOK_CREEPS: "creep",
    LOOK_STRUCTURES: "structure",
    LOOK_CONSTRUCTION_SITES: "constructionSite",
    CREEP_LIFE_TIME: 1500,
    OK: 0,
    ERR_NO_PATH: -2
  };
  for (const k of Object.keys(consts)) {
    savedKeys[k] = g[k];
    g[k] = consts[k];
  }
  g.Game = { cpu: { getUsed: () => 0 } };
  g.RoomPosition = class {
    public constructor(public x: number, public y: number, public roomName: string) {}
  };

  const bankPos = opts.bank ?? { x: 25, y: 23 };
  const deposit = makeStructure(
    opts.depositType ?? "storage",
    bankPos.x,
    bankPos.y,
    opts.bankEnergy ?? 50000,
    opts.bankCap ?? 1000000
  );
  const intents: string[] = [];
  const memory: any = { d: opts.d ?? opts.carried > 0, arrived: true };
  const pos = opts.pos;
  const creep = {
    id: "fill_1",
    name: "fill_1",
    pos: {
      ...at(pos.x, pos.y),
      getRangeTo: (p: { x: number; y: number }) => Math.max(Math.abs(pos.x - p.x), Math.abs(pos.y - p.y)),
      getDirectionTo: () => 1
    },
    room: {
      name: ROOM,
      getTerrain: () => ({ get: () => 0 }),
      lookForAt: () => []
    },
    memory,
    store: makeStore(opts.carried, opts.carryCap ?? 400),
    ticksToLive: opts.ttl,
    fatigue: 0,
    transfer: (t: any) => {
      intents.push(`transfer ${t.structureType}@${t.pos.x},${t.pos.y}`);
      return 0;
    },
    withdraw: (t: any) => {
      intents.push(`withdraw ${t.structureType}@${t.pos.x},${t.pos.y}`);
      return 0;
    },
    pickup: (t: any) => {
      intents.push(`pickup@${t.pos.x},${t.pos.y}`);
      return 0;
    },
    moveTo: (t: any) => {
      const p = t.pos ?? t;
      intents.push(`moveTo@${p.x},${p.y}`);
      return 0;
    },
    move: () => {
      intents.push("move");
      return 0;
    }
  } as unknown as Creep;
  const hub = {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
    x: 25,
    y: 25,
    bank: bankPos,
    stores: [deposit],
    piles: [],
    refills: opts.needy ?? []
  } as unknown as WorldNode;

  try {
    runFilling(hub, [], new Set(), creep);
    return { intents, retired: Boolean(memory.retired), memory };
  } finally {
    g.Game = savedGame;
    g.RoomPosition = savedPos;
    for (const k of Object.keys(consts)) g[k] = savedKeys[k];
  }
}

describe("filler TTL flush guard", () => {
  it("flushes a dying filler carrying energy to storage when needy targets are unreachable before death", () => {
    const farExt = makeStructure("extension", 20, 35, 0, 50);
    const res = runTick({
      ttl: 5,
      carried: 350,
      pos: { x: 25, y: 27 },
      bank: { x: 25, y: 23 },
      needy: [farExt]
    });
    assert.isFalse(res.retired);
    assert.deepEqual(res.intents, ["moveTo@25,23"]);
  });

  it("flushes a dying filler carrying energy to deposit container when TTL <= distToDeposit + 4 and no needy is adjacent", () => {
    const midExt = makeStructure("extension", 21, 31, 0, 50);
    const res = runTick({
      ttl: 10,
      carried: 300,
      pos: { x: 21, y: 29 },
      bank: { x: 25, y: 23 },
      depositType: "container",
      bankEnergy: 1000,
      bankCap: 2000,
      needy: [midExt]
    });
    assert.isFalse(res.retired);
    assert.deepEqual(res.intents, ["moveTo@25,23"]);
  });

  it("transfers immediately when a dying filler with energy is already adjacent to deposit and needy is unreachable", () => {
    const farExt = makeStructure("extension", 20, 35, 0, 50);
    const res = runTick({
      ttl: 5,
      carried: 350,
      pos: { x: 25, y: 24 },
      bank: { x: 25, y: 23 },
      needy: [farExt]
    });
    assert.isFalse(res.retired);
    assert.deepEqual(res.intents, ["transfer storage@25,23"]);
  });

  it("stops a dying empty filler from withdrawing a fresh load when TTL is too low for a delivery round-trip", () => {
    const farExt = makeStructure("extension", 20, 31, 0, 50);
    const unreachable = runTick({
      ttl: 5,
      carried: 0,
      pos: { x: 25, y: 24 },
      bank: { x: 25, y: 23 },
      needy: [farExt]
    });
    assert.isTrue(unreachable.retired);
    assert.deepEqual(unreachable.intents, []);

    const noRoundTrip = runTick({
      ttl: 12,
      carried: 0,
      pos: { x: 25, y: 24 },
      bank: { x: 25, y: 23 },
      needy: [farExt]
    });
    assert.isTrue(noRoundTrip.retired);
    assert.deepEqual(noRoundTrip.intents, []);
  });

  it("still fills an adjacent needy target first when a dying filler has ttl >= 2", () => {
    const adjExt = makeStructure("extension", 25, 25, 0, 50);
    const close = runTick({
      ttl: 2,
      carried: 400,
      pos: { x: 25, y: 24 },
      bank: { x: 25, y: 23 },
      needy: [adjExt]
    });
    assert.isFalse(close.retired);
    assert.deepEqual(close.intents, ["transfer extension@25,25"]);

    const farExt = makeStructure("extension", 19, 32, 0, 50);
    const adjOut = makeStructure("extension", 25, 29, 0, 50);
    const away = runTick({
      ttl: 5,
      carried: 400,
      pos: { x: 25, y: 28 },
      bank: { x: 25, y: 23 },
      needy: [adjOut, farExt]
    });
    assert.isFalse(away.retired);
    assert.deepEqual(away.intents, ["transfer extension@25,29", "moveTo@25,23"]);
  });

  it("keeps healthy filler behavior unchanged", () => {
    const farExt = makeStructure("extension", 20, 35, 0, 50);
    const loading = runTick({
      ttl: 500,
      carried: 0,
      pos: { x: 25, y: 24 },
      bank: { x: 25, y: 23 },
      needy: [farExt]
    });
    assert.isFalse(loading.retired);
    assert.deepEqual(loading.intents, ["withdraw storage@25,23", "moveTo@20,35"]);

    const delivering = runTick({
      ttl: 500,
      carried: 400,
      pos: { x: 25, y: 27 },
      bank: { x: 25, y: 23 },
      needy: [farExt]
    });
    assert.isFalse(delivering.retired);
    assert.deepEqual(delivering.intents, ["moveTo@20,35"]);
  });
});

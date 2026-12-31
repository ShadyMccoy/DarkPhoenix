/* eslint-disable @typescript-eslint/no-explicit-any */
import { WorldNode } from "../../src/ops/types";
import { assert } from "chai";
import { recycleOp } from "../../src/ops/defs/recycle";
import { runFilling } from "../../src/ops/ops";

const ROOM = "W0N0";
const at = (x: number, y: number) => ({ x, y, roomName: ROOM });

function makeStore(energy: number, capacity: number) {
  return {
    energy,
    getUsedCapacity: () => energy,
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

function makeSpawn(x = 25, y = 25) {
  const recycled: string[] = [];
  return {
    id: `spawn_${x}_${y}`,
    structureType: "spawn",
    pos: at(x, y),
    store: makeStore(300, 300),
    recycled,
    recycleCreep(c: any) {
      recycled.push(c.name);
      return 0;
    }
  };
}

function withGlobals<T>(fn: () => T): T {
  const g = global as any;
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
    CREEP_CORPSE_RATE: 0.2,
    MOVE: "move",
    CARRY: "carry",
    WORK: "work",
    CLAIM: "claim",
    OK: 0,
    ERR_NO_PATH: -2
  };
  for (const k of Object.keys(consts)) {
    savedKeys[k] = g[k];
    g[k] = consts[k];
  }
  const savedGame = g.Game;
  const savedPos = g.RoomPosition;
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    creeps: {},
    map: {
      findRoute: () => [],
      getRoomTerrain: () => ({ get: () => 0 })
    }
  };
  g.RoomPosition = class {
    public constructor(public x: number, public y: number, public roomName: string) {}
  };
  try {
    return fn();
  } finally {
    g.Game = savedGame;
    g.RoomPosition = savedPos;
    for (const k of Object.keys(consts)) g[k] = savedKeys[k];
  }
}

function makeCreep(opts: {
  name?: string;
  ttl: number;
  carried: number;
  carryCap?: number;
  pos: { x: number; y: number };
  room?: string;
  d?: boolean;
  retired?: boolean;
  recycle?: boolean;
  job?: string;
}) {
  const intents: string[] = [];
  const memory: any = {
    job: opts.job ?? `fill:spawn:${ROOM}`,
    d: opts.d ?? opts.carried > 0,
    arrived: true
  };
  if (opts.retired !== undefined) memory.retired = opts.retired;
  if (opts.recycle !== undefined) memory.recycle = opts.recycle;
  const roomName = opts.room ?? ROOM;
  const pos = opts.pos;
  const body = [...Array(4).fill({ type: "carry", hits: 100 }), ...Array(4).fill({ type: "move", hits: 100 })];
  const creep: any = {
    id: opts.name ?? "fill_1",
    name: opts.name ?? "fill_1",
    body,
    pos: {
      x: pos.x,
      y: pos.y,
      roomName,
      getRangeTo: (p: { x: number; y: number }) => Math.max(Math.abs(pos.x - p.x), Math.abs(pos.y - p.y)),
      getDirectionTo: () => 1
    },
    room: {
      name: roomName,
      getTerrain: () => ({ get: () => 0 }),
      lookForAt: () => [],
      find: () => []
    },
    memory,
    store: makeStore(opts.carried, opts.carryCap ?? 200),
    ticksToLive: opts.ttl,
    fatigue: 0,
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length,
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
    },
    suicide: () => {
      intents.push("suicide");
      return 0;
    }
  };
  return { creep: creep as Creep, memory, intents };
}

function makeHub(opts: {
  spawns?: any[];
  bank?: { x: number; y: number };
  needy?: any[];
  bankEnergy?: number;
  bankCap?: number;
}) {
  const bankPos = opts.bank ?? { x: 25, y: 23 };
  const deposit = makeStructure("storage", bankPos.x, bankPos.y, opts.bankEnergy ?? 50000, opts.bankCap ?? 1000000);
  return {
    id: `spawn:${ROOM}`,
    kind: "spawn",
    room: ROOM,
    x: 25,
    y: 25,
    bank: bankPos,
    stores: [deposit],
    spawns: opts.spawns,
    piles: [],
    refills: opts.needy ?? []
  } as unknown as WorldNode;
}

describe("ops filler recycle request", () => {
  it("asks for recycle when a retiring empty filler is in its home room with a spawn", () => {
    withGlobals(() => {
      const spawn = makeSpawn(25, 25);
      const hubIdle = makeHub({ spawns: [spawn], needy: [] });
      const idle = makeCreep({ ttl: 10, carried: 0, pos: { x: 25, y: 24 } });
      runFilling(hubIdle, [], new Set(), idle.creep);
      assert.isTrue(Boolean(idle.memory.retired));
      assert.isTrue(Boolean(idle.memory.recycle));

      const farExt = makeStructure("extension", 20, 31, 0, 50);
      const hubLoad = makeHub({ spawns: [spawn], needy: [farExt] });
      const lowLoad = makeCreep({ ttl: 12, carried: 0, pos: { x: 25, y: 24 } });
      runFilling(hubLoad, [], new Set(), lowLoad.creep);
      assert.isTrue(Boolean(lowLoad.memory.retired));
      assert.isTrue(Boolean(lowLoad.memory.recycle));

      const adjExt = makeStructure("extension", 25, 25, 0, 50);
      const hubLast = makeHub({ spawns: [spawn], needy: [adjExt] });
      const lastTick = makeCreep({ ttl: 2, carried: 0, pos: { x: 25, y: 24 } });
      runFilling(hubLast, [], new Set(), lastTick.creep);
      assert.isTrue(Boolean(lastTick.memory.retired));
      assert.isTrue(Boolean(lastTick.memory.recycle));
    });
  });

  it("finishes flushing energy before asking for recycle", () => {
    withGlobals(() => {
      const spawn = makeSpawn(25, 25);
      const hub = makeHub({ spawns: [spawn], needy: [] });

      const walking = makeCreep({ ttl: 10, carried: 200, pos: { x: 25, y: 27 } });
      runFilling(hub, [], new Set(), walking.creep);
      assert.isNotTrue(walking.memory.retired);
      assert.isNotTrue(walking.memory.recycle);
      assert.deepEqual(walking.intents, ["moveTo@25,23"]);

      const adj = makeCreep({ ttl: 10, carried: 200, pos: { x: 25, y: 24 } });
      runFilling(hub, [], new Set(), adj.creep);
      assert.isNotTrue(adj.memory.retired);
      assert.isNotTrue(adj.memory.recycle);
      assert.deepEqual(adj.intents, ["transfer storage@25,23"]);

      adj.creep.store = makeStore(0, 200) as any;
      (adj.creep as any).ticksToLive = 9;
      runFilling(hub, [], new Set(), adj.creep);
      assert.isTrue(Boolean(adj.memory.retired));
      assert.isTrue(Boolean(adj.memory.recycle));
    });
  });

  it("falls back safely when no spawn exists, outside home room, or not yet retired", () => {
    withGlobals(() => {
      const hubNoSpawns = makeHub({ spawns: undefined, needy: [] });
      const noSpawns = makeCreep({ ttl: 10, carried: 0, pos: { x: 25, y: 24 } });
      runFilling(hubNoSpawns, [], new Set(), noSpawns.creep);
      assert.isTrue(Boolean(noSpawns.memory.retired));
      assert.isNotTrue(noSpawns.memory.recycle);

      const hubEmptySpawns = makeHub({ spawns: [], needy: [] });
      const emptySpawns = makeCreep({ ttl: 10, carried: 0, pos: { x: 25, y: 24 } });
      runFilling(hubEmptySpawns, [], new Set(), emptySpawns.creep);
      assert.isTrue(Boolean(emptySpawns.memory.retired));
      assert.isNotTrue(emptySpawns.memory.recycle);

      const spawn = makeSpawn(25, 25);
      const hubWithSpawn = makeHub({ spawns: [spawn], needy: [] });
      const away = makeCreep({ ttl: 10, carried: 0, pos: { x: 25, y: 24 }, room: "W1N0" });
      runFilling(hubWithSpawn, [], new Set(), away.creep);
      assert.isNotTrue(away.memory.retired);
      assert.isNotTrue(away.memory.recycle);

      const healthy = makeCreep({ ttl: 500, carried: 0, pos: { x: 25, y: 24 } });
      runFilling(hubWithSpawn, [], new Set(), healthy.creep);
      assert.isNotTrue(healthy.memory.retired);
      assert.isNotTrue(healthy.memory.recycle);

      const adjExt = makeStructure("extension", 25, 25, 0, 50);
      const hubClose = makeHub({ spawns: [spawn], needy: [adjExt] });
      const closeTtl = makeCreep({ ttl: 15, carried: 0, pos: { x: 25, y: 24 } });
      runFilling(hubClose, [], new Set(), closeTtl.creep);
      assert.isNotTrue(closeTtl.memory.retired);
      assert.isNotTrue(closeTtl.memory.recycle);

      const revived = makeCreep({ ttl: 15, carried: 0, pos: { x: 25, y: 24 }, retired: true, recycle: true });
      runFilling(hubClose, [], new Set(), revived.creep);
      assert.isUndefined(revived.memory.retired);
      assert.isUndefined(revived.memory.recycle);
    });
  });

  it("defers recycling a retiring filler until its relief is present", () => {
    withGlobals(() => {
      const spawn = makeSpawn(25, 25);
      const hub = makeHub({ spawns: [spawn], needy: [] });
      const filler = makeCreep({ ttl: 20, carried: 0, pos: { x: 25, y: 24 } });
      runFilling(hub, [], new Set(), filler.creep);
      assert.isNotTrue(filler.memory.recycle);

      (filler.creep as any).ticksToLive = 10;
      runFilling(hub, [], new Set(), filler.creep);
      assert.isTrue(Boolean(filler.memory.recycle));

      const creeps: any[] = [filler.creep];
      const graph: any = {
        tick: 1000,
        roomName: ROOM,
        nodes: { [hub.id]: hub },
        spawnNode: hub,
        rooms: { [ROOM]: { creeps, rcl: 7 } }
      };
      const wanted = new Map([[`fill:spawn:${ROOM}`, 1]]);
      recycleOp.run({ graph, sacs: [], onStation: new Map(), wanted }, { spawnNodeId: hub.id, creeps: [] });
      assert.equal(filler.creep.memory.job, `fill:spawn:${ROOM}`);
      assert.deepEqual(spawn.recycled, []);

      creeps.push({
        name: "fill_2",
        spawning: true,
        memory: { job: `fill:spawn:${ROOM}` },
        store: makeStore(0, 200)
      });
      recycleOp.run({ graph, sacs: [], onStation: new Map(), wanted }, { spawnNodeId: hub.id, creeps: [] });
      assert.equal(filler.creep.memory.job, `recycle:${ROOM}`);
      assert.deepEqual(spawn.recycled, ["fill_1"]);
    });
  });
});

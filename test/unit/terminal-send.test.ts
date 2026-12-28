/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { OP_TYPES } from "../../src/ops/kinds";
import { buildNodeGraph } from "../../src/ops/nodes";
import { INTENT_CPU } from "../../src/ops/ops";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installGlobals() {
  const g = global as any;
  const saved: Record<string, any> = {};
  const keys = [
    "Game",
    "Memory",
    "RoomPosition",
    "OK",
    "ERR_NO_PATH",
    "ERR_INVALID_ARGS",
    "FIND_SOURCES",
    "FIND_MY_SPAWNS",
    "FIND_MY_STRUCTURES",
    "FIND_STRUCTURES",
    "FIND_DROPPED_RESOURCES",
    "FIND_MY_CONSTRUCTION_SITES",
    "FIND_HOSTILE_CREEPS",
    "FIND_MINERALS",
    "FIND_EXIT_LEFT",
    "FIND_EXIT_RIGHT",
    "FIND_EXIT_TOP",
    "FIND_EXIT_BOTTOM",
    "RESOURCE_ENERGY",
    "STRUCTURE_SPAWN",
    "STRUCTURE_EXTENSION",
    "STRUCTURE_CONTAINER",
    "STRUCTURE_STORAGE",
    "STRUCTURE_LINK",
    "STRUCTURE_ROAD",
    "STRUCTURE_RAMPART",
    "STRUCTURE_LAB",
    "STRUCTURE_TERMINAL",
    "STRUCTURE_TOWER",
    "STRUCTURE_KEEPER_LAIR",
    "STRUCTURE_INVADER_CORE",
    "TERRAIN_MASK_WALL",
    "TERRAIN_MASK_SWAMP",
    "TERMINAL_COOLDOWN"
  ];
  for (const k of keys) saved[k] = g[k];
  for (const k of keys) {
    if (k !== "Game" && k !== "Memory" && k !== "RoomPosition") g[k] = C[k];
  }
  g.RoomPosition = class MockRoomPosition {
    constructor(public x: number, public y: number, public roomName: string) {}
    getRangeTo(a: any, b?: number) {
      const tx = typeof a === "number" ? a : a.x;
      const ty = typeof a === "number" ? b! : a.y;
      return Math.max(Math.abs(this.x - tx), Math.abs(this.y - ty));
    }
    isEqualTo(a: any, b?: number) {
      return this.getRangeTo(a, b) === 0;
    }
    inRangeTo(a: any, b: number, c?: number) {
      if (typeof a === "number") return this.getRangeTo(a, b) <= c!;
      return this.getRangeTo(a) <= b;
    }
    findClosestByRange() {
      return null;
    }
  };
  g.Memory = { opsPlans: {} };
  return () => {
    for (const k of keys) g[k] = saved[k];
  };
}

function makeRoom(name: string, opts: { terminalEnergy?: number; storageEnergy?: number; withTerminal?: boolean } = {}) {
  const { terminalEnergy = 0, storageEnergy = 50000, withTerminal = true } = opts;
  const pos = (x: number, y: number) => new (global as any).RoomPosition(x, y, name);
  const spawn: any = {
    id: `sp_${name}`,
    name: `Spawn_${name}`,
    structureType: "spawn",
    my: true,
    owner: { username: "me" },
    pos: pos(25, 25),
    isActive: () => true,
    store: { energy: 300, getFreeCapacity: () => 0 }
  };
  const storage: any = {
    id: `st_${name}`,
    structureType: "storage",
    my: true,
    pos: pos(25, 23),
    isActive: () => true,
    store: { energy: storageEnergy, getFreeCapacity: () => 1000000 - storageEnergy }
  };
  const terminal: any = withTerminal
    ? {
        id: `term_${name}`,
        structureType: "terminal",
        my: true,
        pos: pos(23, 23),
        isActive: () => true,
        cooldown: 0,
        store: { energy: terminalEnergy, getFreeCapacity: () => 300000 - terminalEnergy },
        send: () => 0
      }
    : undefined;
  const myStructures = [spawn, storage, ...(terminal ? [terminal] : [])];
  const controller: any = {
    id: `ctrl_${name}`,
    structureType: "controller",
    my: true,
    owner: { username: "me" },
    level: 6,
    progress: 0,
    progressTotal: 1000,
    pos: pos(25, 10)
  };
  const room: any = {
    name,
    controller,
    energyAvailable: 300,
    energyCapacityAvailable: 2300,
    findExitTo: () => C.ERR_NO_PATH,
    find: (t: number) => {
      if (t === C.FIND_MY_SPAWNS) return [spawn];
      if (t === C.FIND_MY_STRUCTURES) return myStructures;
      if (t === C.FIND_STRUCTURES) return [...myStructures, controller];
      return [];
    },
    lookForAt: () => [],
    lookForAtArea: () => []
  };
  return { room, terminal, storage, spawn };
}

describe("TERMINAL-USE infrastructure (send op, terminalTargets, sentTo, terminalNode)", () => {
  let restore: () => void;
  let tick = 100;

  beforeEach(() => {
    restore = installGlobals();
    tick += 1;
  });

  afterEach(() => {
    restore();
  });

  it("OP_TYPES.send computes id and score from TERMINAL_COOLDOWN and INTENT_CPU", () => {
    const sendType = (OP_TYPES as any).send;
    assert.isOk(sendType, "OP_TYPES.send must exist");
    const inputs = { terminalNodeId: "terminal:t1", toRoom: "W5N1", amount: 1000, cost: 125, range: 4 };
    assert.equal(sendType.actor, "structure");
    assert.equal(sendType.id(inputs, "W1N1"), "send:W5N1");
    const score = sendType.score(inputs);
    assert.deepEqual(score.gives, [{ good: "energy", at: "W5N1", rate: 1000 / C.TERMINAL_COOLDOWN }]);
    assert.closeTo(score.energyEt, 125 / C.TERMINAL_COOLDOWN, 1e-9);
    assert.equal(score.spawnPartsEt, 0);
    assert.closeTo(score.cpuPerBody, INTENT_CPU / C.TERMINAL_COOLDOWN, 1e-9);
  });

  it("OP_TYPES.send calls desk.send when ready and skips on cooldown or insufficient energy", () => {
    const sendType = (OP_TYPES as any).send;
    assert.isOk(sendType, "OP_TYPES.send must exist");
    const calls: any[] = [];
    const desk: any = {
      cooldown: 0,
      store: { energy: 1125 },
      send(res: string, amt: number, toRoom: string) {
        calls.push({ res, amt, toRoom });
        return C.OK;
      }
    };
    const ctx: any = {
      graph: { nodes: { "terminal:t1": { id: "terminal:t1", room: "W1N1", terminal: desk } } }
    };
    const inputs = { terminalNodeId: "terminal:t1", toRoom: "W5N1", amount: 1000, cost: 125, range: 4 };
    (global as any).Game = { time: tick, cpu: { getUsed: () => 0 } };

    const sent = sendType.run(ctx, inputs);
    assert.deepEqual(calls, [{ res: "energy", amt: 1000, toRoom: "W5N1" }]);
    assert.equal(sent.gave[0].good, "energy");
    assert.equal(sent.gave[0].at, "W5N1");
    assert.equal(sent.gave[0].amount, 1000);

    desk.cooldown = 5;
    const onCooldown = sendType.run(ctx, inputs);
    assert.equal(calls.length, 1);
    assert.equal(onCooldown.gave[0].amount, 0);

    desk.cooldown = 0;
    desk.store.energy = 1124;
    const short = sendType.run(ctx, inputs);
    assert.equal(calls.length, 1);
    assert.equal(short.gave[0].amount, 0);
  });

  it("terminalNode exposes bufferedEnergy and stores without polluting spawnNode.stores", () => {
    const w1 = makeRoom("W1N1", { terminalEnergy: 12345, storageEnergy: 50000 });
    (global as any).Game = {
      time: tick,
      cpu: { getUsed: () => 0 },
      rooms: { W1N1: w1.room },
      spawns: { Spawn_W1N1: w1.spawn },
      creeps: {},
      constructionSites: {},
      gcl: { level: 10 },
      market: { getAllOrders: () => [], getHistory: () => [] },
      map: {
        describeExits: () => ({}),
        getRoomTerrain: () => ({ get: (x: number, y: number) => (x % 49 === 0 || y % 49 === 0 ? 1 : 0) }),
        getRoomLinearDistance: () => 0
      }
    };
    const graph = buildNodeGraph(w1.room);
    assert.isOk(graph.terminalNode);
    assert.equal(graph.terminalNode!.bufferedEnergy, 12345);
    assert.deepEqual(graph.terminalNode!.stores, [w1.terminal]);
    assert.isFalse(
      (graph.spawnNode!.stores ?? []).some(s => s.structureType === "terminal"),
      "spawnNode.stores must not include terminal so runTeller/runHubKeeper stay untouched"
    );
  });

  it("keeps disconnected owned terminal rooms in terminalTargets and counts send ops in sentTo", () => {
    const w1 = makeRoom("W1N1", { terminalEnergy: 100000, storageEnergy: 500000 });
    const w2 = makeRoom("W2N1", { terminalEnergy: 100000, storageEnergy: 500000 });
    const w5 = makeRoom("W5N1", { terminalEnergy: 0, storageEnergy: 10000 });
    (global as any).Game = {
      time: tick,
      cpu: { getUsed: () => 0 },
      rooms: { W1N1: w1.room, W2N1: w2.room, W5N1: w5.room },
      spawns: { Spawn_W1N1: w1.spawn, Spawn_W2N1: w2.spawn, Spawn_W5N1: w5.spawn },
      creeps: {},
      constructionSites: {},
      gcl: { level: 10 },
      market: { getAllOrders: () => [], getHistory: () => [] },
      map: {
        describeExits: () => ({}),
        getRoomTerrain: () => ({ get: (x: number, y: number) => (x % 49 === 0 || y % 49 === 0 ? 1 : 0) }),
        getRoomLinearDistance: (a: string, b: string) =>
          Math.max(Math.abs(Number(a[1]) - Number(b[1])), Math.abs(Number(a[3]) - Number(b[3])))
      }
    };
    (global as any).Memory = {
      opsPlans: {
        W2N1: {
          ops: [
            {
              kind: "send",
              id: "send:W5N1",
              target: 1,
              inputs: { terminalNodeId: "terminal:term_W2N1", toRoom: "W5N1", amount: 500, cost: 50, range: 3 },
              score: { gives: [{ good: "energy", at: "W5N1", rate: 50 }] }
            }
          ]
        }
      }
    };
    const graph = buildNodeGraph(w1.room) as any;
    assert.isEmpty(graph.banks ?? [], "disconnected rooms should remain cut off from land-walk banks");
    assert.isArray(graph.terminalTargets, "graph.terminalTargets must exist");
    const target = graph.terminalTargets.find((t: any) => t.room === "W5N1");
    assert.isOk(target, "disconnected W5N1 with active terminal must remain visible in terminalTargets");
    assert.equal(target.inflowEt, 50, "W5N1 inflowEt must count planned send ops from W2N1");

    const w5Graph = buildNodeGraph(w5.room);
    assert.equal(w5Graph.spawnNode!.inflowEt, 50, "receiver spawnNode.inflowEt must count send ops from W2N1");
  });
});

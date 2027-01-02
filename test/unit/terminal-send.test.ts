/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { OP_TYPES } from "../../src/ops/kinds";
import { buildNodeGraph } from "../../src/ops/nodes";
import { INTENT_CPU } from "../../src/ops/ops";
import { planRoom } from "../../src/ops/planner";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installGlobals() {
  const g = global as any;
  const saved: Record<string, PropertyDescriptor | undefined> = {};
  const keys = ["Game", "Memory", "RoomPosition", ...Object.keys(C)];
  for (const k of keys) saved[k] = Object.getOwnPropertyDescriptor(global, k);
  for (const k of Object.keys(C)) g[k] = C[k];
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
    for (const k of keys) {
      const desc = saved[k];
      if (desc) Object.defineProperty(global, k, desc);
      else delete g[k];
    }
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
    const w1 = makeRoom("E71S71", { terminalEnergy: 12345, storageEnergy: 50000 });
    (global as any).Game = {
      time: tick,
      cpu: { getUsed: () => 0 },
      rooms: { E71S71: w1.room },
      spawns: { Spawn_E71S71: w1.spawn },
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
    const w1 = makeRoom("W1N7", { terminalEnergy: 100000, storageEnergy: 500000 });
    const w2 = makeRoom("W2N7", { terminalEnergy: 100000, storageEnergy: 500000 });
    const w5 = makeRoom("W5N7", { terminalEnergy: 0, storageEnergy: 10000 });
    (global as any).Game = {
      time: tick,
      cpu: { getUsed: () => 0 },
      rooms: { W1N7: w1.room, W2N7: w2.room, W5N7: w5.room },
      spawns: { Spawn_W1N7: w1.spawn, Spawn_W2N7: w2.spawn, Spawn_W5N7: w5.spawn },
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
    (global as any).Memory = {};
    const { getOpsPlans, resetEphemeralMemory } = require("../../src/ops/ambient");
    resetEphemeralMemory();
    getOpsPlans().W2N7 = {
      ops: [
        {
          kind: "send",
          id: "send:W5N7",
          target: 1,
          inputs: { terminalNodeId: "terminal:term_W2N7", toRoom: "W5N7", amount: 500, cost: 50, range: 3 },
          score: { gives: [{ good: "energy", at: "W5N7", rate: 50 }] }
        }
      ]
    };
    const graph = buildNodeGraph(w1.room) as any;
    assert.isEmpty(graph.banks ?? [], "disconnected rooms should remain cut off from land-walk banks");
    assert.isArray(graph.terminalTargets, "graph.terminalTargets must exist");
    const target = graph.terminalTargets.find((t: any) => t.room === "W5N7");
    assert.isOk(target, "disconnected W5N7 with active terminal must remain visible in terminalTargets");
    assert.equal(target.inflowEt, 50, "W5N7 inflowEt must count planned send ops from W2N7");

    const w5Graph = buildNodeGraph(w5.room);
    assert.equal(w5Graph.spawnNode!.inflowEt, 50, "receiver spawnNode.inflowEt must count send ops from W2N7");
  });

  it("reserves 5000 energy in a mineral-bearing terminal against term-unload, while energy-only terminals still unload", () => {
    const buildTestGraph = (store: Record<string, number>) => {
      const g = global as any;
      g.Game = {
        time: tick,
        cpu: { getUsed: () => 0 },
        rooms: {},
        spawns: {},
        creeps: {},
        constructionSites: {},
        gcl: { level: 10 },
        market: { getAllOrders: () => [], getHistory: () => [] },
        map: {
          describeExits: () => ({}),
          getRoomTerrain: () => ({ get: () => 0 }),
          getRoomLinearDistance: () => 0
        }
      };
      const used = Object.values(store).reduce((s, n) => s + n, 0);
      const stor: any = {
        id: "st_W1N1",
        structureType: "storage",
        my: true,
        pos: new g.RoomPosition(25, 23, "W1N1"),
        store: { energy: 50000, getFreeCapacity: () => 950000 }
      };
      const desk: any = {
        id: "term_W1N1",
        structureType: "terminal",
        my: true,
        cooldown: 0,
        pos: new g.RoomPosition(23, 23, "W1N1"),
        store: { ...store, getFreeCapacity: () => 300000 - used }
      };
      const spawnObj: any = {
        id: "sp_W1N1",
        name: "Spawn_W1N1",
        structureType: "spawn",
        my: true,
        spawning: null,
        pos: new g.RoomPosition(25, 25, "W1N1"),
        store: { energy: 300, getFreeCapacity: () => 0 }
      };
      const spawnNode: any = {
        id: "spawn:W1N1",
        kind: "spawn",
        room: "W1N1",
        x: 25,
        y: 25,
        spots: 8,
        bufferedEnergy: 50000,
        live: true,
        spawns: [spawnObj],
        stores: [stor],
        refills: [],
        piles: [],
        edges: { "terminal:term_W1N1": { dist: 2, steps: 2, roaded: false, tiles: 0 }, "ctrl:c1": { dist: 5, steps: 5, roaded: false, tiles: 0 } }
      };
      const terminalNode: any = {
        id: "terminal:term_W1N1",
        kind: "terminal",
        room: "W1N1",
        x: 23,
        y: 23,
        spots: 8,
        bufferedEnergy: store.energy ?? 0,
        live: true,
        terminal: desk,
        stores: [desk],
        edges: { "spawn:W1N1": { dist: 2, steps: 2, roaded: false, tiles: 0 } }
      };
      const ctrlNode: any = {
        id: "ctrl:c1",
        kind: "controller",
        room: "W1N1",
        x: 25,
        y: 20,
        spots: 8,
        owned: true,
        bufferedEnergy: 0,
        controller: { level: 6, ticksToDowngrade: 20000 },
        edges: {}
      };
      const src1: any = {
        id: "src:s1",
        kind: "source",
        room: "W1N1",
        x: 15,
        y: 25,
        spots: 3,
        sourceCapEt: 10,
        bufferedEnergy: 0,
        live: true,
        edges: { "spawn:W1N1": { dist: 10, steps: 10, roaded: false, tiles: 0 } }
      };
      spawnNode.edges["src:s1"] = { dist: 10, steps: 10, roaded: false, tiles: 0 };
      return {
        tick,
        roomName: "W1N1",
        rooms: { W1N1: { rcl: 6, energyAvailable: 2300, energyCapacityAvailable: 2300, creeps: [] } },
        spawnNode,
        controllerNode: ctrlNode,
        terminalNode,
        sourceNodes: [src1],
        miningRoomOf: { "src:s1": "W1N1" },
        controllerNodes: [ctrlNode],
        relayNodes: [],
        banks: [],
        terminalTargets: [],
        nodes: { "spawn:W1N1": spawnNode, "terminal:term_W1N1": terminalNode, "ctrl:c1": ctrlNode, "src:s1": src1 },
        built: { extension: 40, storage: 1, terminal: 1, tower: 2, container: 2 },
        openSites: [],
        damagedRoads: [],
        raids: {},
        towers: [],
        unseen: [],
        occupiedPositions: new Set(),
        obstaclePositions: new Set(),
        roadPositions: new Set(),
        containerPositions: new Set(),
        hasStorage: true,
        spawnCount: 1
      } as any;
    };

    const withMineral = planRoom(buildTestGraph({ energy: 5000, Z: 4000 }));
    assert.isFalse(
      withMineral.ops.some(
        op => op.kind === "haul" && op.inputs.supply.at === "terminal:term_W1N1" && op.inputs.toNodeId === "spawn:W1N1"
      ),
      "terminal holding minerals (Z: 4000, energy: 5000) must reserve 5000 energy against term-unload"
    );

    const energyOnly = planRoom(buildTestGraph({ energy: 5000 }));
    assert.isTrue(
      energyOnly.ops.some(
        op => op.kind === "haul" && op.inputs.supply.at === "terminal:term_W1N1" && op.inputs.toNodeId === "spawn:W1N1"
      ),
      "energy-only terminal (energy: 5000, no minerals/dig) should still emit term-unload"
    );
  });
});

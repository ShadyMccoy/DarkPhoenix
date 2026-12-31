/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import type { OpOf } from "../../src/ops/contract";
import type { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installConstants(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    market: {
      getAllOrders: () => [],
      getHistory: () => [],
      calcTransactionCost: (amount: number, from: string, to: string) => {
        const range = (g.Game as any).map.getRoomLinearDistance(from, to, true);
        return Math.ceil(amount * (1 - Math.exp(-range / 30)));
      }
    },
    map: {
      getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }),
      getRoomLinearDistance: (a: string, b: string) => {
        const p = (r: string) => {
          const m = /^([WE])(\d+)([NS])(\d+)$/.exec(r)!;
          return {
            x: m[1] === "W" ? -Number(m[2]) - 1 : Number(m[2]),
            y: m[3] === "N" ? -Number(m[4]) - 1 : Number(m[4])
          };
        };
        const pa = p(a);
        const pb = p(b);
        return Math.max(Math.abs(pa.x - pb.x), Math.abs(pa.y - pb.y));
      }
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeDonorGraph(opts: {
  storageEnergy: number;
  donorTermEnergy: number;
  energyAvailable?: number;
  storPos?: [number, number];
  termPos?: [number, number];
  spawnTermEdgeDist: number;
  hasStorage?: boolean;
  targetInflowEt?: number;
  targetRoom?: string;
}): NodeGraph {
  const room = "W0N1";
  const targetRoom = opts.targetRoom ?? "W0N0";
  const budget = 12900;
  const energyAvailable = opts.energyAvailable ?? budget;
  const hasStorage = opts.hasStorage ?? true;
  const [sx, sy] = opts.storPos ?? [31, 20];
  const [tx, ty] = opts.termPos ?? [31, 18];

  const stor: StructureStorage = {
    id: `stor_${room}`,
    structureType: "storage",
    pos: { x: sx, y: sy, roomName: room },
    store: {
      energy: opts.storageEnergy,
      getFreeCapacity: () => Math.max(0, 1000000 - opts.storageEnergy),
      getUsedCapacity: () => opts.storageEnergy
    }
  } as unknown as StructureStorage;

  const donorTerm: StructureTerminal = {
    id: `term_${room}`,
    structureType: "terminal",
    pos: { x: tx, y: ty, roomName: room },
    cooldown: 0,
    store: {
      energy: opts.donorTermEnergy,
      getFreeCapacity: () => Math.max(0, 300000 - opts.donorTermEnergy),
      getUsedCapacity: () => opts.donorTermEnergy
    },
    send: () => 0
  } as unknown as StructureTerminal;

  const targetStor: StructureStorage = {
    id: `stor_${targetRoom}`,
    structureType: "storage",
    pos: { x: 18, y: 23, roomName: targetRoom },
    store: { energy: 0, getFreeCapacity: () => 1000000, getUsedCapacity: () => 0 }
  } as unknown as StructureStorage;

  const targetTerm: StructureTerminal = {
    id: `term_${targetRoom}`,
    structureType: "terminal",
    pos: { x: 18, y: 21, roomName: targetRoom },
    cooldown: 0,
    store: { energy: 0, getFreeCapacity: () => 300000, getUsedCapacity: () => 0 }
  } as unknown as StructureTerminal;

  const spawnNode: WorldNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 29,
    y: 20,
    bufferedEnergy: opts.storageEnergy,
    piles: [],
    stores: hasStorage ? [stor] : [],
    walks: {},
    edges: {}
  } as unknown as WorldNode;

  const terminalNode: WorldNode = {
    id: `terminal:${donorTerm.id}`,
    kind: "terminal",
    room,
    x: tx,
    y: ty,
    bufferedEnergy: opts.donorTermEnergy,
    stores: [donorTerm],
    terminal: donorTerm,
    edges: {}
  } as unknown as WorldNode;
  spawnNode.edges[terminalNode.id] = {
    dist: opts.spawnTermEdgeDist,
    steps: opts.spawnTermEdgeDist,
    roaded: false,
    tiles: 0
  };
  terminalNode.edges[spawnNode.id] = spawnNode.edges[terminalNode.id];

  const ctrlNode: WorldNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    controller: { level: 8, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;
  spawnNode.edges[ctrlNode.id] = { dist: 15, steps: 15, roaded: false, tiles: 0 };
  ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];

  const makeSrc = (n: number, x: number, y: number): WorldNode => ({
    id: `src:${room}:${n}`,
    kind: "source",
    room,
    x,
    y,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    edges: {}
  } as unknown as WorldNode);
  const src1 = makeSrc(1, 18, 20);
  const src2 = makeSrc(2, 40, 20);
  for (const s of [src1, src2]) {
    s.edges[spawnNode.id] = { dist: 8, steps: 8, roaded: true, tiles: 0 };
    s.edges[ctrlNode.id] = { dist: 20, steps: 20, roaded: false, tiles: 0 };
    spawnNode.edges[s.id] = s.edges[spawnNode.id];
    ctrlNode.edges[s.id] = s.edges[ctrlNode.id];
  }

  const targetTermNode: WorldNode = {
    id: `terminal:${targetTerm.id}`,
    kind: "terminal",
    room: targetRoom,
    x: 18,
    y: 21,
    bufferedEnergy: 0,
    stores: [targetTerm],
    terminal: targetTerm,
    inflowEt: opts.targetInflowEt ?? 0,
    edges: {}
  } as unknown as WorldNode;
  const targetBankNode: WorldNode = {
    id: `bank:${targetRoom}`,
    kind: "bank",
    room: targetRoom,
    x: 18,
    y: 23,
    bufferedEnergy: 0,
    inflowEt: opts.targetInflowEt ?? 0,
    stores: [targetStor],
    edges: {}
  } as unknown as WorldNode;
  const targetCtrl: WorldNode = {
    id: `ctrl:${targetRoom}`,
    kind: "controller",
    room: targetRoom,
    x: 18,
    y: 10,
    owned: true,
    bufferedEnergy: 0,
    controller: { level: 7, ticksToDowngrade: 20000 },
    edges: {}
  } as unknown as WorldNode;

  (global as any).Game.rooms = {
    [room]: {
      name: room,
      controller: { my: true, level: 8 },
      ...(hasStorage ? { storage: stor } : {}),
      terminal: donorTerm
    },
    [targetRoom]: {
      name: targetRoom,
      controller: { my: true, level: 7 },
      storage: targetStor,
      terminal: targetTerm
    }
  };

  return {
    tick: 1000,
    roomName: room,
    rooms: { [room]: { rcl: 8, energyAvailable, energyCapacityAvailable: budget, creeps: [] } },
    spawnNode,
    controllerNode: ctrlNode,
    terminalNode,
    sourceNodes: [src1, src2],
    miningRoomOf: { [src1.id]: room, [src2.id]: room },
    controllerNodes: [ctrlNode, targetCtrl],
    relayNodes: [],
    banks: [],
    terminalTargets: [targetTermNode],
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [terminalNode.id]: terminalNode,
      [src1.id]: src1,
      [src2.id]: src2,
      [targetBankNode.id]: targetBankNode,
      [targetTermNode.id]: targetTermNode,
      [targetCtrl.id]: targetCtrl
    },
    built: { extension: 60, storage: hasStorage ? 1 : 0, terminal: 1, tower: 6, container: 5, link: 6 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    containerPositions: new Set(),
    hasStorage,
    spawnCount: 3
  } as unknown as NodeGraph;
}

describe("term-load and term-unload distance and body sizing (TERM-LOAD-DIST-FLOOR)", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    restore?.();
  });

  it("sizes a true d=3 donor with ~17.1 e/t at 3C3M (<= 3C3M), not 6C6M", () => {
    const graph = makeDonorGraph({
      storageEnergy: 0,
      donorTermEnergy: 0,
      storPos: [31, 22],
      termPos: [31, 18],
      spawnTermEdgeDist: 3
    });
    const plan = planRoom(graph);
    const load = plan.ops.find(
      (o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === graph.terminalNode!.id
    );
    assert.exists(load, "expected term-load op");
    assert.equal(load!.inputs.dist, 3);
    assert.isAtMost(load!.body.carry, 3, `expected <= 3C3M at d=3, got ${load!.body.carry}C${load!.body.move}M`);
    assert.isAtMost(load!.body.move, 3, `expected <= 3C3M at d=3, got ${load!.body.carry}C${load!.body.move}M`);
    assert.isAtLeast(load!.body.carry, 2);
    assert.isAtLeast(load!.body.move, 2);
    assert.equal(load!.target, 1);
  });

  it("measures termDist=1 from storage to terminal when cheb<=2 even if spawn->terminal edge is d=3", () => {
    const graph = makeDonorGraph({
      storageEnergy: 40000,
      donorTermEnergy: 0,
      storPos: [31, 20],
      termPos: [31, 18],
      spawnTermEdgeDist: 3
    });
    const plan = planRoom(graph);
    const load = plan.ops.find(
      (o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === graph.terminalNode!.id
    );
    assert.exists(load, "expected term-load op");
    assert.equal(load!.inputs.dist, 1, "storage->terminal cheb=2 shares an adjacent tile so dist=1");
    assert.equal(load!.body.carry, 2, `expected 2C2M at d=1, got ${load!.body.carry}C${load!.body.move}M`);
    assert.equal(load!.body.move, 2, `expected 2C2M at d=1, got ${load!.body.carry}C${load!.body.move}M`);
    assert.equal(load!.target, 1);
  });

  it("uses the same storage->terminal dist=1 for term-unload when cheb<=2 even if spawn->terminal edge is d=3", () => {
    const graph = makeDonorGraph({
      storageEnergy: 500,
      donorTermEnergy: 700,
      energyAvailable: 12000,
      storPos: [31, 20],
      termPos: [31, 18],
      spawnTermEdgeDist: 3,
      targetInflowEt: 200
    });
    const plan = planRoom(graph);
    assert.isFalse(plan.ops.some(o => o.kind === "send"), "test setup must pause send");
    const unload = plan.ops.find(
      (o): o is OpOf<"haul"> =>
        o.kind === "haul" && o.inputs.supply.at === graph.terminalNode!.id && o.inputs.toNodeId === graph.spawnNode!.id
    );
    assert.exists(unload, "expected term-unload op");
    assert.equal(unload!.inputs.dist, 1, "storage->terminal cheb=2 must use dist=1 for term-unload too");
    assert.equal(unload!.body.carry, 2, `expected 2C2M at d=1, got ${unload!.body.carry}C${unload!.body.move}M`);
    assert.equal(unload!.body.move, 2, `expected 2C2M at d=1, got ${unload!.body.carry}C${unload!.body.move}M`);

    const g3 = makeDonorGraph({
      storageEnergy: 500,
      donorTermEnergy: 700,
      energyAvailable: 12000,
      storPos: [31, 22],
      termPos: [31, 18],
      spawnTermEdgeDist: 3,
      targetInflowEt: 200
    });
    const p3 = planRoom(g3);
    const u3 = p3.ops.find(
      (o): o is OpOf<"haul"> =>
        o.kind === "haul" && o.inputs.supply.at === g3.terminalNode!.id && o.inputs.toNodeId === g3.spawnNode!.id
    );
    assert.exists(u3, "expected term-unload op at d=3");
    assert.equal(u3!.inputs.dist, 3);
    assert.isAtMost(u3!.body.carry, 2, `expected <= 2C2M for excess=700 at d=3, got ${u3!.body.carry}C${u3!.body.move}M`);
    assert.isAtMost(u3!.body.move, 2, `expected <= 2C2M for excess=700 at d=3, got ${u3!.body.carry}C${u3!.body.move}M`);
  });

  it("floors small termLoadEt (~5 e/t) directly at 2C2M at both d=1 and d=3", () => {
    const g1 = makeDonorGraph({
      storageEnergy: 40000,
      donorTermEnergy: 0,
      storPos: [31, 20],
      termPos: [31, 18],
      spawnTermEdgeDist: 1,
      targetInflowEt: 128.5
    });
    const p1 = planRoom(g1);
    const l1 = p1.ops.find((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === g1.terminalNode!.id);
    assert.exists(l1, "expected term-load op for ~5 e/t at d=1");
    assert.equal(l1!.body.carry, 2);
    assert.equal(l1!.body.move, 2);
    assert.equal(l1!.target, 1);

    const g3 = makeDonorGraph({
      storageEnergy: 40000,
      donorTermEnergy: 0,
      storPos: [31, 22],
      termPos: [31, 18],
      spawnTermEdgeDist: 3,
      targetInflowEt: 128.5
    });
    const p3 = planRoom(g3);
    const l3 = p3.ops.find((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.toNodeId === g3.terminalNode!.id);
    assert.exists(l3, "expected term-load op for ~5 e/t at d=3");
    assert.equal(l3!.body.carry, 2);
    assert.equal(l3!.body.move, 2);
    assert.equal(l3!.target, 1);
  });
});

function makeHaulerCreep(name: string, job: string, carry: number, move: number, ttl: number): Creep {
  const body = [
    ...Array.from({ length: carry }, () => ({ type: "carry" as BodyPartConstant, hits: 100 })),
    ...Array.from({ length: move }, () => ({ type: "move" as BodyPartConstant, hits: 100 }))
  ];
  return {
    name,
    room: { name: "W0N1" },
    spawning: false,
    ticksToLive: ttl,
    body,
    memory: { job },
    getActiveBodyparts: (t: BodyPartConstant) => body.filter(p => p.type === t && p.hits > 0).length
  } as unknown as Creep;
}

describe("term-unload d<=1 churn guard", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    restore?.();
  });

  it("holds a live healthy d=1 2C2M unloader during a bursty excess spike (2526) instead of spawning a second unloader", () => {
    const graph = makeDonorGraph({
      storageEnergy: 500,
      donorTermEnergy: 2526,
      energyAvailable: 12000,
      storPos: [31, 20],
      termPos: [31, 18],
      spawnTermEdgeDist: 1,
      targetInflowEt: 200
    });
    const unloadId = `haul:${graph.terminalNode!.id}->${graph.spawnNode!.id}`;
    graph.spawnNode!.inflowEt = 51.6;
    graph.rooms[graph.roomName].creeps = [makeHaulerCreep("u_old", unloadId, 2, 2, 993)];
    const plan = planRoom(graph);
    const unload = plan.ops.find(
      (o): o is OpOf<"haul"> =>
        o.kind === "haul" && o.inputs.supply.at === graph.terminalNode!.id && o.inputs.toNodeId === graph.spawnNode!.id
    );
    assert.exists(unload, "expected term-unload op");
    assert.equal(unload!.inputs.dist, 1);
    assert.equal(unload!.body.carry, 2, `expected burst spike to hold live 2C2M, got ${unload!.body.carry}C`);
    assert.equal(unload!.body.move, 2, `expected burst spike to hold live 2C2M, got ${unload!.body.move}M`);
    assert.equal(unload!.target, 1);
  });

  it("sizes d=1 term-unload from steady inflowEt when live unloader is expiring so it does not downsize to 2C2M", () => {
    const graph = makeDonorGraph({
      storageEnergy: 500,
      donorTermEnergy: 357,
      energyAvailable: 12000,
      storPos: [31, 20],
      termPos: [31, 18],
      spawnTermEdgeDist: 1,
      targetInflowEt: 200
    });
    const unloadId = `haul:${graph.terminalNode!.id}->${graph.spawnNode!.id}`;
    graph.spawnNode!.inflowEt = 51.6;
    graph.rooms[graph.roomName].creeps = [makeHaulerCreep("u_exp", unloadId, 3, 3, 20)];
    const plan = planRoom(graph);
    const unload = plan.ops.find(
      (o): o is OpOf<"haul"> =>
        o.kind === "haul" && o.inputs.supply.at === graph.terminalNode!.id && o.inputs.toNodeId === graph.spawnNode!.id
    );
    assert.exists(unload, "expected term-unload op");
    assert.equal(unload!.inputs.dist, 1);
    assert.isAtLeast(unload!.body.carry, 3, `expected >= 3C3M for inflowEt=51.6, got ${unload!.body.carry}C`);
    assert.isAtLeast(unload!.body.move, 3, `expected >= 3C3M for inflowEt=51.6, got ${unload!.body.move}M`);
    assert.equal(unload!.target, 1);
  });

  it("still scales up at d=1 when excess genuinely overflows single-creep throughput (>2x)", () => {
    const graph = makeDonorGraph({
      storageEnergy: 500,
      donorTermEnergy: 6000,
      energyAvailable: 12000,
      storPos: [31, 20],
      termPos: [31, 18],
      spawnTermEdgeDist: 1,
      targetInflowEt: 200
    });
    const unloadId = `haul:${graph.terminalNode!.id}->${graph.spawnNode!.id}`;
    graph.rooms[graph.roomName].creeps = [makeHaulerCreep("u_small", unloadId, 2, 2, 993)];
    const plan = planRoom(graph);
    const unload = plan.ops.find(
      (o): o is OpOf<"haul"> =>
        o.kind === "haul" && o.inputs.supply.at === graph.terminalNode!.id && o.inputs.toNodeId === graph.spawnNode!.id
    );
    assert.exists(unload, "expected term-unload op");
    assert.isAtLeast(unload!.body.carry, 5, `expected genuine overflow (6000) to scale up, got ${unload!.body.carry}C`);
    assert.equal(unload!.target, 1);
  });

  it("scales up a live d=1 2C2M unloader once excess pushes rawUnloadEt past 1.15x haulRate instead of trapping until 2x", () => {
    const graph = makeDonorGraph({
      storageEnergy: 500,
      donorTermEnergy: 3200,
      energyAvailable: 12000,
      storPos: [31, 20],
      termPos: [31, 18],
      spawnTermEdgeDist: 1,
      targetInflowEt: 200
    });
    const unloadId = `haul:${graph.terminalNode!.id}->${graph.spawnNode!.id}`;
    graph.rooms[graph.roomName].creeps = [makeHaulerCreep("u_trap", unloadId, 2, 2, 993)];
    const plan = planRoom(graph);
    const unload = plan.ops.find(
      (o): o is OpOf<"haul"> =>
        o.kind === "haul" && o.inputs.supply.at === graph.terminalNode!.id && o.inputs.toNodeId === graph.spawnNode!.id
    );
    assert.exists(unload, "expected term-unload op");
    assert.isAtLeast(
      unload!.body.carry,
      3,
      `expected excess=3200 (rawUnloadEt=64 > 1.15*50) to scale up past 2C2M, got ${unload!.body.carry}C`
    );
    assert.equal(unload!.target, 1);
  });

  it("still scales normally for far terminals (d=3) even with a live 2C2M creep", () => {
    const graph = makeDonorGraph({
      storageEnergy: 500,
      donorTermEnergy: 2526,
      energyAvailable: 12000,
      storPos: [31, 22],
      termPos: [31, 18],
      spawnTermEdgeDist: 3,
      targetInflowEt: 200
    });
    const unloadId = `haul:${graph.terminalNode!.id}->${graph.spawnNode!.id}`;
    graph.rooms[graph.roomName].creeps = [makeHaulerCreep("u_far", unloadId, 2, 2, 993)];
    const plan = planRoom(graph);
    const unload = plan.ops.find(
      (o): o is OpOf<"haul"> =>
        o.kind === "haul" && o.inputs.supply.at === graph.terminalNode!.id && o.inputs.toNodeId === graph.spawnNode!.id
    );
    assert.exists(unload, "expected term-unload op at d=3");
    assert.equal(unload!.inputs.dist, 3);
    assert.isAbove(unload!.body.carry, 2, `expected d=3 terminal to scale above 2C2M, got ${unload!.body.carry}C`);
  });
});


/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { getOpsPlans, resetEphemeralMemory } from "../../src/ops/ambient";
import { buildNodeGraph } from "../../src/ops/nodes";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, Op, OpPlan, WorldNode } from "../../src/ops/types";

const globals: Record<string, any> = {
  ...C
};

const BASE_EXITS: Record<string, Record<string, string>> = {
  W0N0: { "1": "W0N1", "7": "W1N0" },
  W1N0: { "3": "W0N0", "1": "W1N1" },
  W1N1: { "5": "W1N0", "3": "W0N1" },
  W0N1: { "5": "W0N0", "7": "W1N1" }
};

const FAR_EXITS: Record<string, Record<string, string>> = {
  W0N0: { "1": "W0N1" },
  W0N1: { "5": "W0N0", "7": "W1N1" },
  W1N1: { "3": "W0N1", "7": "W2N1" },
  W2N1: { "3": "W1N1", "7": "W3N1" },
  W3N1: { "3": "W2N1", "7": "W4N1" },
  W4N1: { "3": "W3N1", "5": "W4N0" },
  W4N0: { "1": "W4N1" }
};

function makeTerrain(exitsMap: Record<string, Record<string, string>>) {
  return (name: string) => {
    const ex = exitsMap[name];
    if (!ex) return undefined;
    return {
      get(x: number, y: number): number {
        if (y === 0) return ex["1"] && x >= 20 && x <= 30 ? 0 : 1;
        if (y === 49) return ex["5"] && x >= 20 && x <= 30 ? 0 : 1;
        if (x === 0) return ex["7"] && y >= 20 && y <= 30 ? 0 : 1;
        if (x === 49) return ex["3"] && y >= 20 && y <= 30 ? 0 : 1;
        return 0;
      }
    };
  };
}

function mkRoom(
  name: string,
  opts: {
    owned?: boolean;
    budget?: number;
    spawn?: { x: number; y: number; name: string };
    ctrl?: {
      id: string;
      x: number;
      y: number;
      my?: boolean;
      reservation?: { username: string; ticksToEnd: number };
    };
    sources?: { id: string; x: number; y: number }[];
  }
) {
  const pos = (x: number, y: number) => ({ x, y, roomName: name });
  const mkStore = (energy: number, free: number) => ({
    energy,
    [globals.RESOURCE_ENERGY]: energy,
    getUsedCapacity: () => energy,
    getFreeCapacity: () => free
  });
  const spawnObj = opts.spawn
    ? {
        id: `sp_${opts.spawn.name}`,
        name: opts.spawn.name,
        owner: { username: "me" },
        structureType: "spawn",
        pos: pos(opts.spawn.x, opts.spawn.y),
        store: mkStore(300, 0)
      }
    : undefined;
  const ctrlObj = opts.ctrl
    ? {
        id: opts.ctrl.id,
        my: opts.ctrl.my ?? Boolean(opts.owned),
        owner: opts.owned ? { username: "me" } : undefined,
        reservation: opts.ctrl.reservation,
        level: opts.owned ? 4 : 0,
        progress: 0,
        progressTotal: 1000,
        pos: pos(opts.ctrl.x, opts.ctrl.y)
      }
    : undefined;
  const srcObjs = (opts.sources ?? []).map(s => ({ id: s.id, pos: pos(s.x, s.y), energyCapacity: 3000 }));
  const allStructures = spawnObj ? [spawnObj] : [];
  const myStructures = spawnObj ? [spawnObj] : [];
  return {
    name,
    controller: ctrlObj,
    energyAvailable: opts.budget ?? 1300,
    energyCapacityAvailable: opts.budget ?? 1300,
    getEventLog: () => [],
    lookForAt: () => [],
    find(type: number) {
      if (type === globals.FIND_MY_SPAWNS) return spawnObj ? [spawnObj] : [];
      if (type === globals.FIND_MY_STRUCTURES) return myStructures;
      if (type === globals.FIND_STRUCTURES) return allStructures;
      if (type === globals.FIND_SOURCES) return srcObjs;
      return [];
    }
  };
}

function fakePlan(
  room: string,
  tick: number,
  extra: Partial<OpPlan> & { ops?: Op[] } = {}
): OpPlan {
  return {
    tick,
    room,
    ops: extra.ops ?? [],
    chains: extra.chains ?? [],
    expectedCpEt: 0,
    expectedMinedEt: 0,
    expectedSpawnLoad: 0,
    expectedCpuPerTick: 0,
    ...extra
  };
}

function fakeMineOp(sourceNodeId: string, retiring = false): Op {
  return {
    id: `mine:${sourceNodeId}`,
    kind: "mine",
    room: "W1N0",
    priority: 400,
    replaceLead: 10,
    target: 1,
    inputs: {
      sourceNodeId,
      body: { work: 5, carry: 0, move: 3 },
      count: 1,
      walk: 60,
      sourceRate: 10
    },
    score: {
      ok: true,
      outputEt: 10,
      value: 10,
      consumes: { energyEt: 0.5, spawnPartsEt: 0.01 },
      produces: [],
      cpuPerBody: 0.2
    },
    ...(retiring ? { retiring: true } : {})
  } as unknown as Op;
}

function makeGraphForPlanner(remoteCount: number, spawnCount: number): NodeGraph {
  const room = "W0N0";
  const budget = 1300;
  const spawnNode: WorldNode = {
    id: `spawn:${room}`,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    spots: 8,
    spawnCount,
    bufferedEnergy: 0,
    edges: {}
  } as WorldNode;
  const ctrlNode: WorldNode = {
    id: `ctrl:${room}`,
    kind: "controller",
    room,
    x: 25,
    y: 15,
    spots: 4,
    owned: true,
    controller: { my: true, level: 4, progress: 0, progressTotal: 135000 } as any,
    bufferedEnergy: 0,
    edges: {}
  } as WorldNode;
  const homeSources: WorldNode[] = [
    { id: "src:h0", kind: "source", room, x: 15, y: 25, spots: 2, controllerNodeId: ctrlNode.id, edges: {} } as WorldNode,
    { id: "src:h1", kind: "source", room, x: 35, y: 25, spots: 2, controllerNodeId: ctrlNode.id, edges: {} } as WorldNode
  ];
  const remoteRooms = ["W0N1", "W0S1", "E0N0", "W0N2", "W0S2", "E0N1", "E0S1"];
  const remotes: WorldNode[] = [];
  const remoteCtrls: WorldNode[] = [];
  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode
  };
  for (const s of homeSources) {
    s.edges[spawnNode.id] = { dist: 10, steps: 10, roaded: false, tiles: 0 };
    s.edges[ctrlNode.id] = { dist: 15, steps: 15, roaded: false, tiles: 0 };
    spawnNode.edges[s.id] = s.edges[spawnNode.id];
    ctrlNode.edges[s.id] = s.edges[ctrlNode.id];
    nodes[s.id] = s;
  }
  spawnNode.edges[ctrlNode.id] = { dist: 10, steps: 10, roaded: false, tiles: 0 };
  ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];

  for (let i = 0; i < remoteCount; i++) {
    const rName = remoteRooms[i];
    const dist = 45 + i * 25;
    const rc: WorldNode = {
      id: `ctrl:${rName}`,
      kind: "controller",
      room: rName,
      x: 25,
      y: 25,
      spots: 4,
      owned: false,
      edges: {}
    } as WorldNode;
    rc.edges[spawnNode.id] = { dist: dist + 5, steps: dist + 5, roaded: false, tiles: 0 };
    spawnNode.edges[rc.id] = rc.edges[spawnNode.id];
    remoteCtrls.push(rc);
    nodes[rc.id] = rc;

    const rs: WorldNode = {
      id: `src:r${i}`,
      kind: "source",
      room: rName,
      x: 25,
      y: 35,
      spots: 2,
      controllerNodeId: rc.id,
      sourceCapEt: 5,
      edges: {}
    } as WorldNode;
    rs.edges[spawnNode.id] = { dist, steps: dist, roaded: false, tiles: 0 };
    rs.edges[ctrlNode.id] = { dist: dist + 10, steps: dist + 10, roaded: false, tiles: 0 };
    spawnNode.edges[rs.id] = rs.edges[spawnNode.id];
    ctrlNode.edges[rs.id] = rs.edges[ctrlNode.id];
    remotes.push(rs);
    nodes[rs.id] = rs;
  }

  const sourceNodes = [...homeSources, ...remotes];
  const miningRoomOf: Record<string, string> = {};
  for (const s of sourceNodes) miningRoomOf[s.id] = room;

  (global as any).Game = {
    time: 1000,
    rooms: {
      [room]: { name: room, controller: { my: true, level: 4 } }
    },
    creeps: {},
    spawns: {},
    gcl: { level: 2 },
    cpu: { bucket: 10000, limit: 100, tickLimit: 500, getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: () => 0 }), getRoomStatus: () => ({ status: "normal" }), describeExits: () => ({}) },
    market: { getHistory: () => [], getAllOrders: () => [] }
  };

  return {
    tick: 1000,
    roomName: room,
    rooms: {
      [room]: {
        rcl: 4,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps: []
      }
    },
    spawnNode,
    controllerNode: ctrlNode,
    sourceNodes,
    miningRoomOf,
    controllerNodes: [ctrlNode, ...remoteCtrls],
    relayNodes: [],
    banks: [],
    terminalTargets: [],
    nodes,
    built: { spawn: spawnCount, extension: 20, tower: 1 },
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    occupiedPositions: new Set<number>(),
    obstaclePositions: new Set<number>(),
    containerPositions: new Set<number>(),
    roadPositions: new Set<number>(),
    hasStorage: false,
    spawnCount,
    pending: false
  } as unknown as NodeGraph;
}

describe("SHARD0-ROOM-BALANCE (remote spillover on spawn capacity)", () => {
  const saved: Record<string, any> = {};
  let nextTick = 2000;

  beforeEach(() => {
    for (const k of Object.keys(globals)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = globals[k];
    }
    saved.Game = (global as any).Game;
    saved.Memory = (global as any).Memory;
    resetEphemeralMemory();
    (global as any).Memory = { opsWorld: {}, opsRooms: {} };
  });

  afterEach(() => {
    resetEphemeralMemory();
    for (const k of Object.keys(globals)) {
      if (saved[k] === undefined) delete (global as any)[k];
      else (global as any)[k] = saved[k];
    }
    if (saved.Game === undefined) delete (global as any).Game;
    else (global as any).Game = saved.Game;
    if (saved.Memory === undefined) delete (global as any).Memory;
    else (global as any).Memory = saved.Memory;
  });

  function setupWorld(
    rooms: Record<string, any>,
    exitsMap: Record<string, Record<string, string>> = BASE_EXITS
  ): number {
    const time = nextTick++;
    const spawns: Record<string, any> = {};
    for (const r of Object.values(rooms)) {
      for (const s of r.find(globals.FIND_MY_SPAWNS)) spawns[s.name] = s;
    }
    const terrainFn = makeTerrain(exitsMap);
    (global as any).Memory = { opsWorld: {}, opsRooms: {} };
    (global as any).Game = {
      time,
      rooms,
      creeps: {},
      spawns,
      gcl: { level: 2 },
      cpu: { bucket: 10000, limit: 100, tickLimit: 500, getUsed: () => 0 },
      map: {
        getRoomTerrain: (name: string) => terrainFn(name),
        getRoomStatus: () => ({ status: "normal" }),
        describeExits: (name: string) => exitsMap[name] ?? {},
        findRoute: () => []
      },
      market: {
        getHistory: () => [],
        getAllOrders: () => []
      }
    };
    return time;
  }

  function triangleRooms(remoteCtrlReservation?: { username: string; ticksToEnd: number }) {
    const W0N0 = mkRoom("W0N0", {
      owned: true,
      budget: 1300,
      spawn: { name: "Sp0", x: 25, y: 10 },
      ctrl: { id: "c0", x: 25, y: 20 },
      sources: [{ id: "sHome0", x: 20, y: 20 }]
    });
    const W1N0 = mkRoom("W1N0", {
      owned: true,
      budget: 1300,
      spawn: { name: "Sp1", x: 25, y: 25 },
      ctrl: { id: "c1", x: 25, y: 35 },
      sources: [{ id: "sHome1", x: 20, y: 30 }]
    });
    const W1N1 = mkRoom("W1N1", {
      owned: false,
      ctrl: { id: "c11", x: 25, y: 10 },
      sources: []
    });
    const W0N1 = mkRoom("W0N1", {
      owned: false,
      ctrl: { id: "cR", x: 25, y: 20, reservation: remoteCtrlReservation },
      sources: [{ id: "sR", x: 25, y: 40 }]
    });
    return { W0N0, W1N0, W1N1, W0N1 };
  }

  it("assigns contested remote to closer W0N0 when W0N0 has headroom", () => {
    const rooms = triangleRooms();
    const tick = setupWorld(rooms);
    const plans = getOpsPlans();
    plans.W0N0 = fakePlan("W0N0", tick);
    plans.W1N0 = fakePlan("W1N0", tick);

    const graph = buildNodeGraph(rooms.W0N0 as any);
    assert.equal(graph.miningRoomOf["src:sR"], "W0N0");
  });

  it("spills contested remote to idle W1N0 when W0N0's standing plan declined it for spawn capacity", () => {
    const rooms = triangleRooms();
    const tick = setupWorld(rooms);
    const plans = getOpsPlans();
    plans.W0N0 = fakePlan("W0N0", tick, { declinedSources: ["src:sR"] });
    plans.W1N0 = fakePlan("W1N0", tick);

    const graph = buildNodeGraph(rooms.W0N0 as any);
    assert.equal(graph.miningRoomOf["src:sR"], "W1N0");
  });

  it("keeps contested remote sticky on W1N0 once W1N0 begins mining it (prevents flapping after W0N0 clears declinedSources)", () => {
    const rooms = triangleRooms();
    const tick = setupWorld(rooms);
    const plans = getOpsPlans();
    plans.W0N0 = fakePlan("W0N0", tick);
    plans.W1N0 = fakePlan("W1N0", tick, { ops: [fakeMineOp("src:sR")] });

    const graph = buildNodeGraph(rooms.W0N0 as any);
    assert.equal(graph.miningRoomOf["src:sR"], "W1N0");
  });

  it("never steals an owned/home source even if listed in declinedSources", () => {
    const rooms = triangleRooms();
    const tick = setupWorld(rooms);
    const plans = getOpsPlans();
    plans.W0N0 = fakePlan("W0N0", tick, { declinedSources: ["src:sHome0"] });
    plans.W1N0 = fakePlan("W1N0", tick, { ops: [fakeMineOp("src:sHome0")] });

    const graph = buildNodeGraph(rooms.W0N0 as any);
    assert.equal(graph.miningRoomOf["src:sHome0"], "W0N0");
  });

  it("never steals a source currently mined by the closer owner W0N0", () => {
    const rooms = triangleRooms();
    const tick = setupWorld(rooms);
    const plans = getOpsPlans();
    plans.W0N0 = fakePlan("W0N0", tick, {
      ops: [fakeMineOp("src:sR")],
      declinedSources: ["src:sR"]
    });
    plans.W1N0 = fakePlan("W1N0", tick, { ops: [fakeMineOp("src:sR")] });

    const graph = buildNodeGraph(rooms.W0N0 as any);
    assert.equal(graph.miningRoomOf["src:sR"], "W0N0");
  });

  it("does not spill when W1N0 also declined the source", () => {
    const rooms = triangleRooms();
    const tick = setupWorld(rooms);
    const plans = getOpsPlans();
    plans.W0N0 = fakePlan("W0N0", tick, { declinedSources: ["src:sR"] });
    plans.W1N0 = fakePlan("W1N0", tick, { declinedSources: ["src:sR"] });

    const graph = buildNodeGraph(rooms.W0N0 as any);
    assert.equal(graph.miningRoomOf["src:sR"], "W0N0");
  });

  it("does not spill to a neighbor beyond FAR_ROOMS_APART", () => {
    const rooms = {
      W0N0: mkRoom("W0N0", {
        owned: true,
        budget: 1300,
        spawn: { name: "Sp0", x: 25, y: 10 },
        ctrl: { id: "c0", x: 25, y: 20 },
        sources: [{ id: "sHome0", x: 20, y: 20 }]
      }),
      W0N1: mkRoom("W0N1", {
        owned: false,
        ctrl: { id: "cR", x: 25, y: 20 },
        sources: [{ id: "sR", x: 25, y: 40 }]
      }),
      W1N1: mkRoom("W1N1", { owned: false }),
      W2N1: mkRoom("W2N1", { owned: false }),
      W3N1: mkRoom("W3N1", { owned: false }),
      W4N1: mkRoom("W4N1", { owned: false }),
      W4N0: mkRoom("W4N0", {
        owned: true,
        budget: 1300,
        spawn: { name: "Sp4", x: 25, y: 25 },
        ctrl: { id: "c4", x: 25, y: 35 },
        sources: [{ id: "sHome4", x: 20, y: 30 }]
      })
    };
    const tick = setupWorld(rooms, FAR_EXITS);
    const plans = getOpsPlans();
    plans.W0N0 = fakePlan("W0N0", tick, { declinedSources: ["src:sR"] });
    plans.W4N0 = fakePlan("W4N0", tick);

    const graph = buildNodeGraph(rooms.W0N0 as any);
    assert.equal(graph.miningRoomOf["src:sR"], "W0N0");
  });

  it("does not stick to a retiring op on W1N0 once W0N0 has headroom", () => {
    const rooms = triangleRooms();
    const tick = setupWorld(rooms);
    const plans = getOpsPlans();
    plans.W0N0 = fakePlan("W0N0", tick);
    plans.W1N0 = fakePlan("W1N0", tick, { ops: [fakeMineOp("src:sR", true)] });

    const graph = buildNodeGraph(rooms.W0N0 as any);
    assert.equal(graph.miningRoomOf["src:sR"], "W0N0");
  });

  it("spills heldRemotes consistently with miningRoomOf when W0N0 declined the source", () => {
    const rooms = triangleRooms({ username: "Invader", ticksToEnd: 500 });
    const tick = setupWorld(rooms);
    const plans = getOpsPlans();
    plans.W0N0 = fakePlan("W0N0", tick, { declinedSources: ["src:sR"] });
    plans.W1N0 = fakePlan("W1N0", tick);

    const g1 = buildNodeGraph(rooms.W1N0 as any);
    assert.isTrue(
      (g1.heldRemotes ?? []).some(h => h.room === "W0N1" && h.sourceNodeIds.includes("src:sR")),
      "expected W1N0 heldRemotes to receive spilled remote W0N1"
    );
  });

  it("planRoom records spawn-declined remote sourceNodeIds (deduped, sorted) and omits home/mined sources", () => {
    const satGraph = makeGraphForPlanner(7, 1);
    const satPlan = planRoom(satGraph);
    const minedIds = new Set(
      satPlan.ops
        .filter(o => o.kind === "mine" || o.kind === "work" || o.kind === "breach")
        .map(o => (o.kind === "breach" ? o.inputs.nodeId : o.inputs.sourceNodeId))
    );
    const declined = satPlan.declinedSources ?? [];
    assert.isAbove(declined.length, 0, "saturated 1-spawn RCL4 plan should decline at least one remote source");
    assert.deepEqual(declined, [...new Set(declined)].sort(), "declinedSources must be deduped and sorted");
    for (const id of declined) {
      assert.isFalse(id === "src:h0" || id === "src:h1", `must not decline home source ${id}`);
      assert.isFalse(minedIds.has(id), `must not decline actively mined source ${id}`);
    }

    const wideGraph = makeGraphForPlanner(3, 3);
    const widePlan = planRoom(wideGraph);
    assert.isEmpty(widePlan.declinedSources ?? [], "3-spawn plan with headroom should not decline remote sources");
  });
});

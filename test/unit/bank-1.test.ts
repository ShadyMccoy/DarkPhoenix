/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { PLAN_INTERVAL } from "../../src/ops/kinds";
import { planRoom } from "../../src/ops/planner";
import type { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installEnv(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = {
    time: 50000,
    cpu: { getUsed: () => 0 },
    rooms: {},
    map: {
      getRoomTerrain: () => ({ get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) })
    }
  };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

function makeCreep(
  name: string,
  job: string,
  parts: { work?: number; carry?: number; move?: number },
  ttl = 1200,
  room = "W1N1"
): any {
  const body = Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n as number }, () => ({ type, hits: 100 }))),
    []
  );
  return {
    name,
    body,
    spawning: false,
    ticksToLive: ttl,
    memory: { job, arrived: true },
    pos: { x: 25, y: 24, roomName: room },
    room: { name: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => (parts.carry ?? 0) * 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

interface GraphOpts {
  storageFree: number;
  rcl?: number;
  remoteCount?: number;
  climbingNeighbor?: boolean;
  priorMiningIds?: string[];
  tick?: number;
}

function makeRcl8Graph(opts: GraphOpts): { graph: NodeGraph; sourceIds: string[]; prior?: OpPlan } {
  const room = "W1N1";
  const rcl = opts.rcl ?? 8;
  const capacity = rcl === 8 ? 12900 : 5600;
  const storageCap = 1000000;
  const storageEnergy = Math.max(0, storageCap - opts.storageFree);
  const remoteCount = opts.remoteCount ?? 10;
  const tick = opts.tick ?? 50000;
  const spawnCount = rcl === 8 ? 3 : 2;
  const spawns = Array.from({ length: spawnCount }, (_, i) => ({
    name: `Spawn${i}`,
    spawning: null,
    pos: { x: 25 + i, y: 25, roomName: room }
  }));
  const storage = {
    id: "stor_1",
    structureType: STRUCTURE_STORAGE,
    pos: { x: 25, y: 24, roomName: room },
    store: {
      energy: storageEnergy,
      getUsedCapacity: () => storageEnergy,
      getFreeCapacity: () => opts.storageFree
    }
  };
  const src0Link = {
    id: "link_src0",
    structureType: STRUCTURE_LINK,
    pos: { x: 12, y: 25, roomName: room },
    store: { energy: 400, getUsedCapacity: () => 400, getFreeCapacity: () => 400 },
    cooldown: 0
  };
  const coreLink = {
    id: "link_core",
    structureType: STRUCTURE_LINK,
    pos: { x: 27, y: 25, roomName: room },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 800 },
    cooldown: 0
  };
  const ctrlLink = {
    id: "link_ctrl",
    structureType: STRUCTURE_LINK,
    pos: { x: 25, y: 12, roomName: room },
    store: { energy: 400, getUsedCapacity: () => 400, getFreeCapacity: () => 400 },
    cooldown: 0
  };

  const spawnId = `spawn:${room}`;
  const ctrlId = `ctrl:${room}`;
  const nodes: Record<string, WorldNode> = {};
  const sourceNodes: WorldNode[] = [];
  const controllerNodes: WorldNode[] = [];

  const spawnNode: WorldNode = {
    id: spawnId,
    kind: "spawn",
    room,
    x: 25,
    y: 25,
    spots: 8,
    bufferedEnergy: storageEnergy,
    piles: [],
    stores: [storage] as any,
    spawns: spawns as any,
    link: coreLink as any,
    post: { x: 26, y: 24, roomName: room },
    edges: {},
    walks: Object.fromEntries(spawns.map(s => [s.name, {} as Record<string, number>]))
  } as unknown as WorldNode;

  const ctrlNode: WorldNode = {
    id: ctrlId,
    kind: "controller",
    room,
    x: 25,
    y: 10,
    spots: 3,
    owned: true,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    link: ctrlLink as any,
    controller: { id: "ctrl_home", level: rcl, my: true, progress: 0, progressTotal: 1, ticksToDowngrade: 180000 } as any,
    edges: {}
  } as unknown as WorldNode;

  spawnNode.edges[ctrlId] = { to: ctrlId, dist: 13, steps: 13, roaded: true, swampTiles: 0 };
  ctrlNode.edges[spawnId] = { to: spawnId, dist: 13, steps: 13, roaded: true, swampTiles: 0 };
  for (const s of spawns) spawnNode.walks![s.name][ctrlId] = 13;
  nodes[spawnId] = spawnNode;
  nodes[ctrlId] = ctrlNode;
  controllerNodes.push(ctrlNode);

  const addSource = (id: string, srcRoom: string, x: number, y: number, dist: number, optsSrc?: { link?: any; ctrlId?: string }) => {
    const node: WorldNode = {
      id,
      kind: "source",
      room: srcRoom,
      x,
      y,
      spots: 3,
      bufferedEnergy: 0,
      piles: [],
      stores: [],
      link: optsSrc?.link,
      sourceCapEt: 10,
      controllerNodeId: optsSrc?.ctrlId ?? ctrlId,
      edges: {
        [spawnId]: { to: spawnId, dist, steps: dist, roaded: true, swampTiles: 0 },
        [ctrlId]: { to: ctrlId, dist: dist + 15, steps: dist + 15, roaded: false, swampTiles: 0 }
      }
    } as unknown as WorldNode;
    spawnNode.edges[id] = { to: id, dist, steps: dist, roaded: true, swampTiles: 0 };
    ctrlNode.edges[id] = { to: id, dist: dist + 15, steps: dist + 15, roaded: false, swampTiles: 0 };
    for (const s of spawns) spawnNode.walks![s.name][id] = dist;
    nodes[id] = node;
    sourceNodes.push(node);
  };

  addSource(`src0:${room}`, room, 10, 25, 13, { link: src0Link });
  addSource(`src1:${room}`, room, 40, 25, 15);

  const rooms: NodeGraph["rooms"] = {};
  for (let i = 0; i < remoteCount; i++) {
    const rRoom = `W${2 + Math.floor(i / 2)}N1`;
    const rCtrlId = `ctrl:${rRoom}`;
    if (!nodes[rCtrlId]) {
      const rCtrl: WorldNode = {
        id: rCtrlId,
        kind: "controller",
        room: rRoom,
        x: 25,
        y: 25,
        spots: 3,
        owned: false,
        reservedUntil: tick + 4500,
        bufferedEnergy: 0,
        piles: [],
        stores: [],
        edges: { [spawnId]: { to: spawnId, dist: 35, steps: 35, roaded: false, swampTiles: 0 } }
      } as unknown as WorldNode;
      spawnNode.edges[rCtrlId] = { to: rCtrlId, dist: 35, steps: 35, roaded: false, swampTiles: 0 };
      for (const s of spawns) spawnNode.walks![s.name][rCtrlId] = 35;
      nodes[rCtrlId] = rCtrl;
      controllerNodes.push(rCtrl);
    }
    const dist = 25 + i * 2;
    addSource(`rem${i}:${rRoom}`, rRoom, 15 + (i % 2) * 20, 25, dist, { ctrlId: rCtrlId });
  }

  const banks: WorldNode[] = [];
  if (opts.climbingNeighbor) {
    const nbRoom = "W0N1";
    const nbBank: WorldNode = {
      id: `bank:${nbRoom}`,
      kind: "spawn",
      room: nbRoom,
      x: 25,
      y: 25,
      spots: 4,
      bufferedEnergy: 10000,
      piles: [],
      stores: [],
      edges: {}
    };
    const nbCtrl: WorldNode = {
      id: `ctrl:${nbRoom}`,
      kind: "controller",
      room: nbRoom,
      x: 25,
      y: 10,
      spots: 3,
      owned: true,
      bufferedEnergy: 0,
      piles: [],
      stores: [],
      controller: { level: 7, my: true, ticksToDowngrade: 100000 } as any,
      edges: {}
    };
    spawnNode.edges[nbBank.id] = { to: nbBank.id, dist: 30, steps: 30, roaded: false, swampTiles: 0 };
    nodes[nbBank.id] = nbBank;
    nodes[nbCtrl.id] = nbCtrl;
    controllerNodes.push(nbCtrl);
    banks.push(nbBank);
    rooms[nbRoom] = {
      name: nbRoom,
      rcl: 7,
      rclProgress: 0,
      rclProgressTotal: 1,
      energyAvailable: 5600,
      energyCapacityAvailable: 5600,
      creeps: []
    };
  }

  const creeps = [
    makeCreep("m0", `mine:src0:${room}`, { work: 5, carry: 1, move: 3 }),
    makeCreep("t0", `haul:${spawnId}->${spawnId}`, { carry: 16 }),
    makeCreep("f0", `fill:${spawnId}`, { carry: 8, move: 8 }),
    makeCreep("u0", `upgrade:${ctrlId}`, { work: 15, carry: 2, move: 1 })
  ];
  rooms[room] = {
    name: room,
    rcl,
    rclProgress: 0,
    rclProgressTotal: 1,
    energyAvailable: capacity,
    energyCapacityAvailable: capacity,
    creeps
  };

  const miningRoomOf = Object.fromEntries(sourceNodes.map(s => [s.id, room]));
  const graph: NodeGraph = {
    tick,
    roomName: room,
    nodes,
    spawnNode,
    controllerNode: ctrlNode,
    controllerNodes,
    sourceNodes,
    relayNodes: [],
    terminalTargets: [],
    banks,
    rooms,
    built: { extension: rcl === 8 ? 60 : 50, link: 3, storage: 1, spawn: spawnCount, tower: rcl === 8 ? 6 : 3 },
    openSites: [],
    sites: [],
    damagedRoads: [],
    towers: [],
    raids: {},
    unseen: [],
    miningRoomOf,
    hasStorage: true,
    occupiedPositions: new Set<number>(),
    obstaclePositions: new Set<number>(),
    containerPositions: new Set<number>(),
    roadPositions: new Set<number>()
  } as unknown as NodeGraph;

  const prior: OpPlan | undefined = opts.priorMiningIds
    ? {
        tick: tick - PLAN_INTERVAL,
        room,
        ops: opts.priorMiningIds.map(id => ({
          id: `mine:${id}`,
          kind: "mine",
          room,
          target: 1,
          priority: 400,
          replaceLead: 0,
          inputs: { sourceNodeId: id },
          score: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: 0, gives: [], consumes: { energyEt: 0, spawnPartsEt: 0, cpuPerTick: 0 } }
        })) as any,
        chains: [],
        expectedCpEt: 15,
        expectedMinedEt: opts.priorMiningIds.length * 10,
        expectedSpawnLoad: 0.5,
        expectedCpuPerTick: 1
      }
    : undefined;

  return { graph, sourceIds: sourceNodes.map(s => s.id), prior };
}

function minedIds(plan: OpPlan): string[] {
  return plan.ops.filter(o => o.kind === "mine").map(o => (o.inputs as any).sourceNodeId);
}

describe("BANK-1: smooth life-ahead storage headroom flow budget", () => {
  let restore: () => void;

  before(() => {
    restore = installEnv();
  });

  after(() => {
    restore();
  });

  it("caps RCL8 extra sources proportionally at storageFree = 50,001 instead of admitting all 12", () => {
    const full = makeRcl8Graph({ storageFree: 400000 });
    const nearFull = makeRcl8Graph({ storageFree: 50001 });
    const fullCount = minedIds(planRoom(full.graph)).length;
    const nearFullCount = minedIds(planRoom(nearFull.graph)).length;

    assert.isAtLeast(fullCount, 10, "baseline with 400k free should admit most/all sources");
    assert.isAtLeast(nearFullCount, 2, "50,001 free (~33 e/t over 1,500t) should still admit some extra sources");
    assert.isBelow(
      nearFullCount,
      fullCount,
      `50,001 free must not slam open all ${fullCount} sources (got ${nearFullCount})`
    );
    assert.isAtMost(nearFullCount, 5, `50,001 free should admit only enough sources to fill headroom, got ${nearFullCount}`);
  });

  it("tapers smoothly at storageFree = 20,000 instead of binary 10k/50k cliff behavior", () => {
    const at5k = minedIds(planRoom(makeRcl8Graph({ storageFree: 5000 }).graph)).length;
    const at20kNew = minedIds(planRoom(makeRcl8Graph({ storageFree: 20000 }).graph)).length;
    const at50k = minedIds(planRoom(makeRcl8Graph({ storageFree: 50001 }).graph)).length;
    const allIds = makeRcl8Graph({ storageFree: 20000 }).sourceIds;
    const at20kWasMining = makeRcl8Graph({ storageFree: 20000, priorMiningIds: allIds });
    const at20kKept = minedIds(planRoom(at20kWasMining.graph, at20kWasMining.prior)).length;

    assert.isAbove(at20kNew, at5k, `20k free should taper above 5k (${at5k}), got ${at20kNew}`);
    assert.isBelow(at20kNew, at50k, `20k free should stay below 50,001 (${at50k}), got ${at20kNew}`);
    assert.isBelow(
      at20kKept,
      allIds.length,
      `20k free with all 12 sources previously mining must taper down instead of keeping all ${allIds.length}`
    );
  });

  it("shuts off non-essential banking sources at storageFree = 5,000 while keeping primary source and 15 cp/t", () => {
    const baseline = makeRcl8Graph({ storageFree: 400000 });
    const basePlan = planRoom(baseline.graph);
    const allIds = makeRcl8Graph({ storageFree: 5000 }).sourceIds;
    const { graph, prior } = makeRcl8Graph({ storageFree: 5000, priorMiningIds: allIds });
    const plan = planRoom(graph, prior);
    const mines = minedIds(plan);
    const up = plan.ops.find(o => o.kind === "upgrade");

    assert.deepEqual(mines, [allIds[0]], `expected only primary source at 5k free, got ${mines.join(",")}`);
    assert.exists(up, "upgrader op must remain planned at 5k free");
    assert.equal((up!.inputs as any).crew.body.work, 15, "RCL8 upgrader must stay 15W at 5k free");
    assert.equal(plan.expectedCpEt, basePlan.expectedCpEt, "5k free must not drop RCL8 upgrading supply");
  });

  it("does not throttle donor mining when yieldToClimbing is true", () => {
    const withoutClimb = makeRcl8Graph({ storageFree: 5000, climbingNeighbor: false });
    const withClimb = makeRcl8Graph({ storageFree: 5000, climbingNeighbor: true });
    const throttledCount = minedIds(planRoom(withoutClimb.graph)).length;
    const donorCount = minedIds(planRoom(withClimb.graph)).length;

    assert.equal(throttledCount, 1);
    assert.isAtLeast(donorCount, 8, `donor feeding climbing neighbor must not be capped at 5k free, got ${donorCount}`);
  });

  it("keeps standing source across PLAN_INTERVAL hysteresis band without flapping", () => {
    const base = makeRcl8Graph({ storageFree: 17000 });
    const coldIds = minedIds(planRoom(base.graph));
    const candidate = base.sourceIds[1];
    assert.notInclude(coldIds, candidate, "at 17k free without prior mining, extra source should stay closed");

    const warmAt17k = makeRcl8Graph({ storageFree: 17000, priorMiningIds: [base.sourceIds[0], candidate] });
    const warmIds = minedIds(planRoom(warmAt17k.graph, warmAt17k.prior));
    assert.include(warmIds, candidate, "at 17k free with prior mining, standing source should stay open");

    const warmNextTick = makeRcl8Graph({
      storageFree: 16200,
      tick: 50000 + PLAN_INTERVAL,
      priorMiningIds: warmIds
    });
    const nextIds = minedIds(planRoom(warmNextTick.graph, warmNextTick.prior));
    assert.include(nextIds, candidate, "standing source must not flap across PLAN_INTERVAL drift inside hysteresis");

    const belowBand = makeRcl8Graph({
      storageFree: 13000,
      priorMiningIds: [base.sourceIds[0], candidate]
    });
    assert.notInclude(
      minedIds(planRoom(belowBand.graph, belowBand.prior)),
      candidate,
      "below the hysteresis band, standing extra source should shut off cleanly"
    );
  });

  it("leaves below-RCL8 mining unthrottled at low storageFree", () => {
    const rcl7 = makeRcl8Graph({ storageFree: 5000, rcl: 7 });
    const count = minedIds(planRoom(rcl7.graph)).length;
    assert.isAbove(count, 4, `RCL7 should not be throttled by RCL8 banking cap, got ${count}`);
  });
});

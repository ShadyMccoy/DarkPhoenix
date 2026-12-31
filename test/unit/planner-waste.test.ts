/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { pickSpawn, planRoom } from "../../src/ops/planner";
import { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, ERR_NO_PATH, MOVE, RESOURCE_ENERGY, STRUCTURE_STORAGE, WORK } = constants;

function setupGlobals(): () => void {
  const g = global as any;
  const keys = [...Object.keys(constants), "Game"];
  const saved: Record<string, PropertyDescriptor | undefined> = {};
  for (const k of keys) saved[k] = Object.getOwnPropertyDescriptor(global, k);
  Object.assign(g, constants);
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {
      W1N1: {
        name: "W1N1",
        findExitTo: () => ERR_NO_PATH,
        find: () => []
      }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
  return () => {
    for (const k of keys) {
      const desc = saved[k];
      if (desc) Object.defineProperty(global, k, desc);
      else delete g[k];
    }
  };
}

function makeCreep(
  job: string,
  body: { work?: number; carry?: number; move?: number },
  opts: { room?: string; ttl?: number; spawning?: boolean } = {}
): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: opts.spawning ?? false,
    ticksToLive: opts.ttl ?? 1400,
    room: { name: opts.room ?? "W1N1" },
    body: parts,
    store: { energy: 0, getUsedCapacity: () => 0 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function join(a: WorldNode, b: WorldNode, dist: number, roaded = false): void {
  a.edges[b.id] = { to: b.id, dist, steps: dist, roaded, swampTiles: 0 };
  b.edges[a.id] = { to: a.id, dist, steps: dist, roaded, swampTiles: 0 };
}

function makeNode(
  id: string,
  kind: WorldNode["kind"],
  room: string,
  x: number,
  y: number,
  extra: Partial<WorldNode> = {}
): WorldNode {
  return { id, kind, room, x, y, spots: 3, edges: {}, bufferedEnergy: 0, ...extra };
}

function buildRelayBalanceGraph(opts: { remoteCount: number; relayBDistDelta: number }): {
  graph: NodeGraph;
  relayA: WorldNode;
  relayB: WorldNode;
} {
  const budget = 12900;
  const spawns = [
    { pos: { x: 23, y: 25 } } as any,
    { pos: { x: 23, y: 22 } } as any,
    { pos: { x: 25, y: 21 } } as any
  ];
  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 23, 25, {
    link: { pos: { x: 23, y: 25, roomName: "W1N1" } } as any,
    post: { x: 24, y: 24 },
    spawns,
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 23, y: 23 },
        store: { [RESOURCE_ENERGY]: 80000, getFreeCapacity: () => 920000 }
      } as any
    ],
    bufferedEnergy: 80000
  });
  const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 23, 12, {
    owned: true,
    link: { pos: { x: 23, y: 14, roomName: "W1N1" } } as any,
    controller: { ticksToDowngrade: 50000 } as any
  });
  const relayA = makeNode("relay:24,45", "relay", "W1N1", 24, 45, {
    link: { pos: { x: 24, y: 45, roomName: "W1N1" } } as any
  });
  const relayB = makeNode("relay:23,45", "relay", "W1N1", 23, 45, {
    link: { pos: { x: 23, y: 45, roomName: "W1N1" } } as any
  });
  const homeSrc = makeNode("src:h0", "source", "W1N1", 14, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const rCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4800 });
  const remotes = Array.from({ length: opts.remoteCount }, (_, i) =>
    makeNode(`src:r${i}`, "source", "W0N1", 15 + i * 2, 20, { controllerNodeId: rCtrl.id, sourceCapEt: 10 })
  );

  join(spawn, ctrl, 13, true);
  join(spawn, relayA, 20);
  join(spawn, relayB, 20);
  join(spawn, homeSrc, 9, true);
  join(homeSrc, ctrl, 16, true);
  join(spawn, rCtrl, 52);

  for (const r of remotes) {
    join(r, spawn, 54);
    join(r, ctrl, 64);
    join(r, relayA, 28);
    join(r, relayB, 28 + opts.relayBDistDelta);
  }

  const sources = [homeSrc, ...remotes];
  const nodes: Record<string, WorldNode> = {};
  for (const n of [spawn, ctrl, relayA, relayB, rCtrl, ...sources]) nodes[n.id] = n;

  const graph: NodeGraph = {
    tick: 1000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: Object.fromEntries(sources.map(s => [s.id, "W1N1"])),
    rooms: {
      W1N1: {
        rcl: 8,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps: [
          makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }),
          makeCreep("mine:src:h0", { work: 5, move: 1 }),
          makeCreep("haul:src:h0->spawn:W1N1", { carry: 5, move: 5 }),
          ...remotes.map(r => makeCreep(`mine:${r.id}`, { work: 5, move: 1 }, { room: "W0N1" }))
        ]
      }
    },
    nodes,
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl, rCtrl],
    sourceNodes: sources,
    relayNodes: [relayA, relayB],
    openSites: [],
    sitesById: {},
    built: { spawn: spawns.length, extension: 60, storage: 1, link: 4 },
    hasStorage: true,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
  return { graph, relayA, relayB };
}

function buildRouteHystGraph(opts: { spawnDist: number; ctrlDist: number; s0Roaded?: boolean }): {
  graph: NodeGraph;
  spawn: WorldNode;
  ctrl: WorldNode;
  s0: WorldNode;
  s1: WorldNode;
} {
  const budget = 2300;
  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
    spawns: [{ pos: { x: 25, y: 25 } } as any],
    stores: [],
    bufferedEnergy: 0
  });
  const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 25, 10, {
    owned: true,
    controller: { ticksToDowngrade: 50000 } as any
  });
  const s0 = makeNode("src:h0", "source", "W1N1", 30, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const s1 = makeNode("src:h1", "source", "W1N1", 20, 15, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  join(spawn, ctrl, 15, true);
  join(s0, spawn, 10, opts.s0Roaded ?? false);
  join(s0, ctrl, 20);
  join(s1, spawn, opts.spawnDist);
  join(s1, ctrl, opts.ctrlDist);
  const nodes: Record<string, WorldNode> = {
    [spawn.id]: spawn,
    [ctrl.id]: ctrl,
    [s0.id]: s0,
    [s1.id]: s1
  };
  const graph: NodeGraph = {
    tick: 1000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [s0.id]: "W1N1", [s1.id]: "W1N1" },
    rooms: {
      W1N1: {
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps: [
          makeCreep("fill:spawn:W1N1", { carry: 6, move: 6 }),
          makeCreep(`mine:${s0.id}`, { work: 5, move: 1 }),
          makeCreep(`haul:${s0.id}->${spawn.id}`, { carry: 5, move: 5 }),
          makeCreep(`mine:${s1.id}`, { work: 5, move: 1 }),
          makeCreep(`haul:${s1.id}->${ctrl.id}`, { carry: 8, move: 8 })
        ]
      }
    },
    nodes,
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl],
    sourceNodes: [s0, s1],
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: { spawn: 1, extension: 40, storage: 0, link: 0 },
    hasStorage: false,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
  return { graph, spawn, ctrl, s0, s1 };
}

function makeHaulOp(
  id: string,
  supplyAt: string,
  toNodeId: string,
  body: { work: number; carry: number; move: number },
  priority: number,
  replaceLead: number
): any {
  return {
    id,
    kind: "haul",
    body,
    target: 1,
    priority,
    replaceLead,
    inputs: { supply: { at: supplyAt, good: "energy", rate: 10 }, toNodeId, dist: 2 },
    score: { gives: [{ good: "energy", at: toNodeId, rate: 10 }] }
  };
}

describe("planner-waste: relay load-balance, route hysteresis, and tellerVital spawn guard", () => {
  let restoreGlobals: () => void;

  beforeEach(() => {
    restoreGlobals = setupGlobals();
  });

  afterEach(() => {
    restoreGlobals();
  });

  describe("scoreRelayLeg load balancing", () => {
    it("splits 3 remotes 2/1 across two nearby range-20 relays instead of piling 3/0 onto relayA", () => {
      const { graph, relayA, relayB } = buildRelayBalanceGraph({ remoteCount: 3, relayBDistDelta: 1 });
      const plan = planRoom(graph);
      const remoteHauls = plan.ops.filter(
        (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at.startsWith("src:r")
      );
      const toA = remoteHauls.filter(o => o.inputs.toNodeId === relayA.id).length;
      const toB = remoteHauls.filter(o => o.inputs.toNodeId === relayB.id).length;
      assert.equal(toA + toB, 3, "expected all 3 remotes routed through relays");
      assert.equal(toA, 2, `expected 2 remotes on closer relayA, got ${toA}/${toB}`);
      assert.equal(toB, 1, `expected 1 remote on relayB instead of sitting idle, got ${toA}/${toB}`);
    });

    it("keeps all remotes on the closer relay when the alternate is much farther away", () => {
      const { graph, relayA, relayB } = buildRelayBalanceGraph({ remoteCount: 3, relayBDistDelta: 15 });
      const plan = planRoom(graph);
      const remoteHauls = plan.ops.filter(
        (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at.startsWith("src:r")
      );
      const toA = remoteHauls.filter(o => o.inputs.toNodeId === relayA.id).length;
      const toB = remoteHauls.filter(o => o.inputs.toNodeId === relayB.id).length;
      assert.equal(toA, 3, `expected all 3 remotes on much closer relayA, got ${toA}/${toB}`);
      assert.equal(toB, 0, `expected 0 remotes on distant relayB, got ${toA}/${toB}`);
    });
  });

  describe("route hysteresis (wasDirectCtrl)", () => {
    it("keeps a prior ctrl-routed source sticky across a <0.15 e/t spawn netEt edge and flips back above 0.15 e/t", () => {
      const small = buildRouteHystGraph({ spawnDist: 20, ctrlDist: 38 });
      const baseSmall = planRoom(small.graph);
      const coldS1 = baseSmall.ops.find(
        (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === small.s1.id
      );
      assert.equal(coldS1?.inputs.toNodeId, small.spawn.id, "cold plan without prior routes s1 to spawn");

      const priorSmall: OpPlan = {
        ...baseSmall,
        ops: [
          ...baseSmall.ops.filter(o => !("supply" in o.inputs) || o.inputs.supply.at !== small.s1.id),
          makeHaulOp(`haul:${small.s1.id}->${small.ctrl.id}`, small.s1.id, small.ctrl.id, { work: 0, carry: 12, move: 12 }, 290, 60)
        ]
      };
      const hystSmall = planRoom(small.graph, priorSmall);
      const hystS1 = hystSmall.ops.find(
        (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === small.s1.id
      );
      assert.equal(hystS1?.inputs.toNodeId, small.ctrl.id, "prior ctrl route should stay sticky across <0.15 e/t dip");

      const big = buildRouteHystGraph({ spawnDist: 16, ctrlDist: 42 });
      const baseBig = planRoom(big.graph);
      const priorBig: OpPlan = {
        ...baseBig,
        ops: [
          ...baseBig.ops.filter(o => !("supply" in o.inputs) || o.inputs.supply.at !== big.s1.id),
          makeHaulOp(`haul:${big.s1.id}->${big.ctrl.id}`, big.s1.id, big.ctrl.id, { work: 0, carry: 14, move: 14 }, 290, 60)
        ]
      };
      const hystBig = planRoom(big.graph, priorBig);
      const bigS1 = hystBig.ops.find(
        (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === big.s1.id
      );
      assert.equal(bigS1?.inputs.toNodeId, big.spawn.id, "large >0.15 e/t spawn advantage should still flip back");
    });
  });

  describe("tellerVital spawn protection in pickSpawn", () => {
    function buildPickGraph(opts: { spawns: any[]; tellerTtl: number; tellerSpawning?: boolean; extraOps?: any[] }): {
      graph: any;
      plan: any;
      tellerOp: any;
      longHaulOp: any;
    } {
      const tellerOp = makeHaulOp(
        "haul:spawn:W1N1->spawn:W1N1",
        "spawn:W1N1",
        "spawn:W1N1",
        { work: 0, carry: 16, move: 0 },
        460,
        50
      );
      const longHaulOp = makeHaulOp(
        "haul:src:r0->relay:24,45",
        "src:r0",
        "relay:24,45",
        { work: 0, carry: 22, move: 22 },
        290,
        120
      );
      const creeps = [
        makeCreep(tellerOp.id, { carry: 16, move: 0 }, { ttl: opts.tellerTtl, spawning: opts.tellerSpawning ?? false })
      ];
      const nodes: Record<string, any> = {
        "spawn:W1N1": {
          id: "spawn:W1N1",
          kind: "spawn",
          room: "W1N1",
          post: { x: 26, y: 24 },
          spawns: opts.spawns,
          bufferedEnergy: 50000
        },
        "ctrl:W1N1": { id: "ctrl:W1N1", kind: "controller", room: "W1N1", owned: true, bufferedEnergy: 0 },
        "relay:24,45": { id: "relay:24,45", kind: "relay", room: "W1N1" },
        "src:r0": { id: "src:r0", kind: "source", room: "W0N1" }
      };
      const graph: any = {
        tick: 1000,
        roomName: "W1N1",
        rooms: { W1N1: { creeps, energyAvailable: 12900, energyCapacityAvailable: 12900 } },
        nodes,
        spawnNode: nodes["spawn:W1N1"],
        controllerNode: nodes["ctrl:W1N1"],
        relayNodes: [nodes["relay:24,45"]],
        raids: {},
        hostiles: {},
        towers: [],
        unseen: [],
        damagedRoads: []
      };
      return { graph, plan: { ops: [tellerOp, longHaulOp, ...(opts.extraOps ?? [])] }, tellerOp, longHaulOp };
    }

    it("blocks a 132t remote hauler when only the post-adjacent spawn is idle and teller has 9t slack", () => {
      const spawns = [
        { pos: { x: 25, y: 25 }, spawning: null },
        { pos: { x: 23, y: 22 }, spawning: { remainingTime: 40 } }
      ];
      const { graph, plan } = buildPickGraph({ spawns, tellerTtl: 59 });
      assert.isNull(pickSpawn(graph, plan)?.op, "should hold post-adjacent Spawn1 for 9t instead of starting a 132t hauler");
    });

    it("still allows a short 6t creep on the post-adjacent spawn when duration <= teller slack (9t)", () => {
      const spawns = [
        { pos: { x: 25, y: 25 }, spawning: null },
        { pos: { x: 23, y: 22 }, spawning: { remainingTime: 40 } }
      ];
      const shortOp = makeHaulOp("haul:short->spawn:W1N1", "src:s", "spawn:W1N1", { work: 0, carry: 1, move: 1 }, 280, 10);
      const { graph, plan } = buildPickGraph({ spawns, tellerTtl: 59, extraOps: [shortOp] });
      assert.equal(pickSpawn(graph, plan)?.op?.id, shortOp.id);
    });

    it("allows the 132t remote hauler when another non-post spawn is also idle or teller is already spawning", () => {
      const twoIdle = [
        { pos: { x: 25, y: 25 }, spawning: null },
        { pos: { x: 23, y: 22 }, spawning: null }
      ];
      const g1 = buildPickGraph({ spawns: twoIdle, tellerTtl: 59 });
      assert.equal(pickSpawn(g1.graph, g1.plan)?.op?.id, g1.longHaulOp.id);

      const oneIdleSpawning = [
        { pos: { x: 25, y: 25 }, spawning: null },
        { pos: { x: 23, y: 22 }, spawning: { remainingTime: 40 } }
      ];
      const g2 = buildPickGraph({ spawns: oneIdleSpawning, tellerTtl: 59, tellerSpawning: true });
      assert.equal(pickSpawn(g2.graph, g2.plan)?.op?.id, g2.longHaulOp.id);
    });

    it("protects a MOVE=0 teller in a single-spawn room without earlyVital birth blocking", () => {
      const single = [{ pos: { x: 25, y: 25 }, spawning: null }];
      const { graph, plan } = buildPickGraph({ spawns: single, tellerTtl: 59 });
      assert.isNull(pickSpawn(graph, plan)?.op);
    });
  });
});

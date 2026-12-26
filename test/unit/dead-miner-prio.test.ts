/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { SpawnPick, pickSpawn, planRoom } from "../../src/ops/planner";
import { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";

type Body = { work: number; carry: number; move: number; claim?: number };

const op = (id: string, body: Body, extra: any = {}): any => ({
  id,
  kind: id.split(":")[0],
  body,
  target: 1,
  priority: 100,
  replaceLead: 50,
  inputs: {},
  score: { gives: [] },
  ...extra
});

const creep = (job: string, body: Body, ttl = 1400, energy = 0): any => ({
  memory: { job },
  spawning: false,
  ticksToLive: ttl,
  room: { name: "W1N1" },
  store: { energy, getUsedCapacity: () => energy },
  getActiveBodyparts: (part: string) => (body as any)[part] || 0
});

const haul = (to: string, from: string, body: Body, rate: number, extra: any = {}): any =>
  op(`haul:${from}->${to}`, body, {
    inputs: { supply: { at: from }, toNodeId: to, dist: 31 },
    score: { gives: [{ good: "energy", at: to, rate }] },
    ...extra
  });

const mine = (srcId: string, body: Body, extra: any = {}): any =>
  op(`mine:${srcId}`, body, {
    inputs: { sourceNodeId: srcId, sourceRate: 10 },
    score: { gives: [{ good: "energy", at: srcId, rate: 10 }] },
    ...extra
  });

const MINER_5W: Body = { work: 5, carry: 0, move: 1 };
const HAUL_7C: Body = { work: 0, carry: 7, move: 7 };
const HAUL_13C: Body = { work: 0, carry: 13, move: 13 };
const BUILDER_5W: Body = { work: 5, carry: 5, move: 10 };
const UPGRADER_11W: Body = { work: 11, carry: 1, move: 1 };
const RESERVER_2C: Body = { work: 0, carry: 0, move: 2, claim: 2 };

function ask(
  ops: any[],
  creeps: any[],
  opts: {
    energy?: number;
    capacity?: number;
    nodes?: Record<string, any>;
    bufferedEnergy?: number;
    tick?: number;
  } = {}
): SpawnPick {
  const { energy = 1300, capacity = 1300, bufferedEnergy = 500, tick = 8500 } = opts;
  const nodes: Record<string, any> = {
    "src:s0": { id: "src:s0", kind: "source", room: "W1N1", controllerNodeId: "ctrl:home" },
    "src:s1": { id: "src:s1", kind: "source", room: "W2N1", controllerNodeId: "ctrl:r1" },
    "ctrl:home": { id: "ctrl:home", kind: "controller", room: "W1N1", owned: true },
    "ctrl:r1": { id: "ctrl:r1", kind: "controller", room: "W2N1", owned: false, reservedUntil: 0 },
    ...(opts.nodes ?? {})
  };
  const graph: any = {
    tick,
    roomName: "W1N1",
    rooms: { W1N1: { creeps, energyAvailable: energy, energyCapacityAvailable: capacity } },
    relayNodes: [],
    sourceNodes: [],
    nodes,
    spawnNode: { id: "spawn:W1N1", bufferedEnergy },
    controllerNode: nodes["ctrl:home"],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: []
  };
  const expectedMinedEt = ops.filter(o => o.kind === "mine").length * 10;
  return pickSpawn(graph, { ops, expectedMinedEt } as any)!;
}

describe("RCL4 dead-miner priority and direct-ctrl stability", () => {
  it("revives a dead miner with a live expiring hauler before its hauler, reserves, direct-drop upgraders, and build 2/3", () => {
    const m0 = mine("src:s0", MINER_5W, { priority: 500 });
    const h0 = haul("spawn:W1N1", "src:s0", HAUL_7C, 10, { priority: 400 });
    const m1 = mine("src:s1", MINER_5W, { priority: 410 });
    const h1 = haul("ctrl:home", "src:s1", HAUL_13C, 10, { priority: 310, replaceLead: 100 });
    const h2 = haul("ctrl:home", "src:s2", HAUL_7C, 20, { priority: 350 });
    const res = op("reserve:ctrl:r2", RESERVER_2C, {
      inputs: { controllerNodeId: "ctrl:r2" },
      priority: 380
    });
    const bld = op("build:W1N1:25,23:storage", BUILDER_5W, {
      target: 3,
      priority: 220,
      inputs: { supply: { at: "spawn:W1N1" }, site: { structureType: "storage" } },
      score: { gives: [{ good: "progress", at: "site", rate: 30 }] }
    });
    const up = op("upgrade:ctrl:home", UPGRADER_11W, {
      target: 5,
      priority: 100,
      score: { gives: [{ good: "control", at: "ctrl:home", rate: 55 }] }
    });
    const creeps = [
      creep(m0.id, MINER_5W),
      creep(h0.id, HAUL_7C),
      creep(h1.id, HAUL_13C, 60),
      creep(h2.id, HAUL_7C),
      creep(bld.id, BUILDER_5W),
      creep(bld.id, BUILDER_5W),
      creep(up.id, UPGRADER_11W)
    ];
    const pick = ask([m0, h0, m1, h1, h2, res, bld, up], creeps, {
      nodes: {
        "src:s2": { id: "src:s2", kind: "source", room: "W1N2", controllerNodeId: "ctrl:r2" },
        "ctrl:r2": { id: "ctrl:r2", kind: "controller", room: "W1N2", owned: false, reservedUntil: 0 }
      }
    });
    assert.equal(pick.op?.id, m1.id, `expected dead miner ${m1.id} to win, got ${pick.op?.id} (${pick.rule})`);
    assert.equal(pick.rule, "keep-producers-alive");
  });

  it("revives a dead miner in a reserved remote room via keep-producers-alive even without a live hauler", () => {
    const m0 = mine("src:s0", MINER_5W, { priority: 500 });
    const h0 = haul("spawn:W1N1", "src:s0", HAUL_7C, 10, { priority: 400 });
    const m1 = mine("src:s1", MINER_5W, { priority: 410 });
    const bld = op("build:W1N1:25,23:storage", BUILDER_5W, {
      target: 3,
      priority: 220,
      inputs: { supply: { at: "spawn:W1N1" }, site: { structureType: "storage" } },
      score: { gives: [{ good: "progress", at: "site", rate: 30 }] }
    });
    const creeps = [creep(m0.id, MINER_5W), creep(h0.id, HAUL_7C), creep(bld.id, BUILDER_5W)];
    const pick = ask([m0, h0, m1, bld], creeps, {
      tick: 8500,
      nodes: {
        "ctrl:r1": { id: "ctrl:r1", kind: "controller", room: "W2N1", owned: false, reservedUntil: 9200 }
      }
    });
    assert.equal(pick.op?.id, m1.id, `expected reserved-room dead miner ${m1.id}, got ${pick.op?.id} (${pick.rule})`);
    assert.equal(pick.rule, "keep-producers-alive");
  });

  it("spawns a dead planned 5W miner at capacity>=550 ahead of build have>=1 and more-sink upgraders", () => {
    const m0 = mine("src:s0", MINER_5W, { priority: 500 });
    const h0 = haul("spawn:W1N1", "src:s0", HAUL_7C, 10, { priority: 400 });
    const m1 = mine("src:s1", MINER_5W, { priority: 410 });
    const bld = op("build:W1N1:25,23:storage", BUILDER_5W, {
      target: 3,
      priority: 220,
      inputs: { supply: { at: "spawn:W1N1" }, site: { structureType: "storage" } },
      score: { gives: [{ good: "progress", at: "site", rate: 30 }] }
    });
    const up = op("upgrade:ctrl:home", UPGRADER_11W, {
      target: 5,
      priority: 100,
      score: { gives: [{ good: "control", at: "ctrl:home", rate: 55 }] }
    });
    const creeps = [
      creep(m0.id, MINER_5W),
      creep(h0.id, HAUL_7C),
      creep(bld.id, BUILDER_5W),
      creep(up.id, UPGRADER_11W)
    ];
    const pick = ask([m0, h0, m1, bld, up], creeps, {
      capacity: 1300,
      energy: 1300
    });
    assert.equal(pick.op?.id, m1.id, `expected dead planned miner ${m1.id}, got ${pick.op?.id} (${pick.rule})`);
  });

  it("does not let brand-new unstarted sources block more-sink upgrading when storage bank covers expectedMinedEt", () => {
    const m0 = mine("src:s0", MINER_5W, { priority: 500 });
    const h0 = haul("spawn:W1N1", "src:s0", HAUL_7C, 10, { priority: 400 });
    const m1 = mine("src:s1", MINER_5W, { priority: 410 });
    const up = op("upgrade:ctrl:home", UPGRADER_11W, {
      target: 5,
      priority: 100,
      score: { gives: [{ good: "control", at: "ctrl:home", rate: 55 }] }
    });
    const creeps = [creep(m0.id, MINER_5W), creep(h0.id, HAUL_7C), creep(up.id, UPGRADER_11W)];
    const pick = ask([m0, h0, m1, up], creeps, {
      capacity: 1300,
      energy: 1300,
      bufferedEnergy: 100000
    });
    assert.equal(pick.op?.id, up.id, `expected more-sink upgrader when bank covers inflow, got ${pick.op?.id} (${pick.rule})`);
  });

  it("preserves RCL2 B05/B06 opening build order when capacity<550 and src1 has no live hauler", () => {
    const MINER_2W: Body = { work: 2, carry: 0, move: 1 };
    const HAUL_3C: Body = { work: 0, carry: 3, move: 3 };
    const BUILDER_1W: Body = { work: 1, carry: 2, move: 2 };
    const m0 = mine("src:s0", MINER_2W, { priority: 500, target: 3 });
    const h0 = haul("spawn:W1N1", "src:s0", HAUL_3C, 10, { priority: 400, target: 2 });
    const m1 = mine("src:s1", MINER_2W, { priority: 490, target: 3 });
    const bld = op("build:W1N1:23,27:extension", BUILDER_1W, {
      target: 3,
      priority: 220,
      inputs: { supply: { at: "spawn:W1N1" }, site: { structureType: "extension" } },
      score: { gives: [{ good: "progress", at: "site", rate: 9 }] }
    });
    const creeps = [
      creep(m0.id, MINER_2W),
      creep(m0.id, MINER_2W),
      creep(m0.id, MINER_2W),
      creep(h0.id, HAUL_3C),
      creep(h0.id, HAUL_3C),
      creep(bld.id, BUILDER_1W)
    ];
    const pick = ask([m0, h0, m1, bld], creeps, {
      energy: 300,
      capacity: 300,
      bufferedEnergy: 200,
      nodes: {
        "src:s1": { id: "src:s1", kind: "source", room: "W1N1", controllerNodeId: "ctrl:home" }
      }
    });
    assert.equal(pick.op?.id, bld.id, `RCL2 opening must finish extension builders before brand-new src1, got ${pick.op?.id}`);
  });

  it("keeps a previously direct-ctrl remote source on ctrl during RCL4 buildingSites when spawn has >=8 e/t surplus", () => {
    const mkNode = (
      id: string,
      kind: WorldNode["kind"],
      room: string,
      x: number,
      y: number,
      extra: Partial<WorldNode> = {}
    ): WorldNode => ({
      id,
      kind,
      room,
      x,
      y,
      spots: 3,
      edges: {},
      bufferedEnergy: 0,
      ...extra
    });
    const link = (a: WorldNode, b: WorldNode, dist: number) => {
      a.edges[b.id] = { dist, steps: dist, roaded: false };
      b.edges[a.id] = { dist, steps: dist, roaded: false };
    };
    const spawn = mkNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
      spawns: [{ pos: { x: 25, y: 25 } } as any],
      stores: [],
      walks: {}
    });
    const ctrl = mkNode("ctrl:0015", "controller", "W1N1", 25, 10, { owned: true });
    const rCtrl = mkNode("ctrl:001b", "controller", "W1N2", 25, 35, { owned: false, reservedUntil: 9000 });
    const homes = [0, 1, 2, 3].map(i =>
      mkNode(`src:h${i}`, "source", "W1N1", 10 + i * 5, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 })
    );
    const rem = mkNode("src:001e", "source", "W1N2", 15, 40, { controllerNodeId: rCtrl.id, sourceCapEt: 5 });
    link(spawn, ctrl, 12);
    link(spawn, rCtrl, 30);
    for (const h of homes) {
      link(h, spawn, 14);
      link(h, ctrl, 22);
    }
    link(rem, ctrl, 16);
    link(rem, spawn, 33);

    const nodes: Record<string, WorldNode> = {
      [spawn.id]: spawn,
      [ctrl.id]: ctrl,
      [rCtrl.id]: rCtrl,
      [rem.id]: rem
    };
    for (const h of homes) nodes[h.id] = h;

    const liveCreeps: any[] = [
      ...homes.flatMap(h => [
        { ...creep(`mine:${h.id}`, MINER_5W, 1000), body: Array(6).fill({ type: "work" }) },
        { ...creep(`haul:${h.id}->spawn:W1N1`, HAUL_7C, 1000), body: Array(14).fill({ type: "carry" }) }
      ]),
      { ...creep(`mine:${rem.id}`, MINER_5W, 1000), body: Array(6).fill({ type: "work" }) },
      { ...creep(`haul:${rem.id}->ctrl:0015`, HAUL_7C, 60), body: Array(14).fill({ type: "carry" }) }
    ];

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    Object.assign(global as any, require("@screeps/common/lib/constants"));
    const prevGame = (global as any).Game;
    const prevMem = (global as any).Memory;
    (global as any).Game = {
      cpu: { getUsed: () => 0 },
      map: { getRoomTerrain: () => ({ get: () => 0 }) },
      rooms: {}
    };
    (global as any).Memory = {};
    const makeGraph = (openSites: any[]): NodeGraph =>
      ({
        tick: 8792,
        roomName: "W1N1",
        rooms: {
          W1N1: {
            rcl: 4,
            energyAvailable: 0,
            energyCapacityAvailable: 1300,
            creeps: liveCreeps
          }
        },
        nodes,
        sourceNodes: [...homes, rem],
        controllerNodes: [ctrl, rCtrl],
        relayNodes: [],
        miningRoomOf: Object.fromEntries([...homes, rem].map(s => [s.id, "W1N1"])),
        spawnNode: spawn,
        controllerNode: ctrl,
        hasStorage: false,
        built: { spawn: 1, extension: 20 },
        openSites,
        damagedRoads: [],
        raids: {},
        towers: [],
        unseen: [],
        occupiedPositions: new Set<number>(),
        obstaclePositions: new Set<number>(),
        containerPositions: new Set<number>(),
        roadPositions: new Set<number>()
      } as unknown as NodeGraph);

    try {
      const basePlan: OpPlan = planRoom(makeGraph([]));
      const baseRoute = basePlan.ops.find(
        o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === rem.id
      );
      assert.equal(baseRoute?.inputs.toNodeId, ctrl.id, "expected remote source on ctrl initially");

      const baseBill = basePlan.ops.reduce((s, o) => (o.kind === "spawn" ? s + o.score.energyEt : s), 0);
      const priorWith28Bill: OpPlan = {
        ...basePlan,
        ops: [
          ...basePlan.ops,
          {
            id: "spawn:extra",
            kind: "spawn",
            room: "W1N1",
            inputs: { forId: "extra" },
            score: { gives: [], energyEt: Math.max(0, 27.9 - baseBill), spawnPartsEt: 0.1, cpuPerBody: 0 },
            body: { work: 0, carry: 0, move: 0 },
            target: 1,
            priority: 100,
            replaceLead: 0
          } as any
        ]
      };

      const withSite = planRoom(
        makeGraph([
          {
            id: "st1",
            pos: { x: 25, y: 23, roomName: "W1N1" },
            structureType: "storage",
            progress: 5000,
            progressTotal: 30000
          }
        ]),
        priorWith28Bill
      );
      const routeWithSite = withSite.ops.find(
        o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === rem.id
      );
      assert.equal(
        routeWithSite?.inputs.toNodeId,
        ctrl.id,
        `storage build flipped remote source from ctrl (d=16) to ${routeWithSite?.inputs.toNodeId ?? "evicted"} (d=33) despite 12.1 e/t spawn surplus`
      );
    } finally {
      (global as any).Game = prevGame;
      (global as any).Memory = prevMem;
    }
  });
});

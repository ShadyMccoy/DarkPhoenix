/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom, pickSpawn } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import { Op } from "../../src/ops/contract";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installGlobals() {
  const g = global as any;
  const keys = [
    "FIND_SOURCES",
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
    "STRUCTURE_WALL",
    "STRUCTURE_EXTRACTOR",
    "STRUCTURE_CONTROLLER",
    "RESOURCE_ENERGY",
    "CREEP_LIFE_TIME",
    "CREEP_CLAIM_LIFE_TIME",
    "CREEP_SPAWN_TIME",
    "HARVEST_POWER",
    "UPGRADE_POWER",
    "BUILD_POWER",
    "REPAIR_POWER",
    "CARRY_CAPACITY",
    "BODYPART_COST",
    "CONTROLLER_STRUCTURES",
    "CONTROLLER_LEVELS",
    "SOURCE_ENERGY_CAPACITY",
    "SOURCE_ENERGY_NEUTRAL_CAPACITY",
    "ENERGY_REGEN_TIME",
    "ROAD_DECAY_AMOUNT",
    "ROAD_DECAY_TIME",
    "CONTAINER_DECAY",
    "CONTAINER_DECAY_TIME_OWNED",
    "LINK_CAPACITY",
    "SPAWN_ENERGY_CAPACITY",
    "EXTENSION_ENERGY_CAPACITY",
    "TERRAIN_MASK_WALL",
    "TERRAIN_MASK_SWAMP",
    "WORK",
    "CARRY",
    "MOVE",
    "CLAIM",
    "ATTACK",
    "RANGED_ATTACK",
    "HEAL",
    "TOUGH",
    "BOOSTS",
    "OK",
    "Game",
    "Memory"
  ];
  const saved: Record<string, any> = {};
  for (const k of keys) {
    saved[k] = g[k];
    if (k in C) g[k] = C[k];
  }
  g.Memory = {};
  g.Game = {
    time: 1000,
    rooms: {},
    creeps: {},
    spawns: {},
    map: {
      getRoomTerrain: () => ({ get: () => 0 }),
      getRoomLinearDistance: () => 1
    }
  };
  return () => {
    for (const k of keys) g[k] = saved[k];
  };
}

function makeCreep(name: string, job: string, body: Record<string, number>, ttl: number, spawning = false): any {
  const parts: { type: string; hits: number }[] = [];
  for (const [type, count] of Object.entries(body)) {
    for (let i = 0; i < count; i++) parts.push({ type, hits: 100 });
  }
  return {
    name,
    id: `c_${name}`,
    spawning,
    ticksToLive: ttl,
    body: parts,
    pos: { x: 25, y: 25, roomName: "W7S34" },
    room: { name: "W7S34" },
    memory: { job, opRoom: "W7S34", arrived: true },
    getActiveBodyparts: (t: string) => body[t] ?? 0,
    store: { energy: 0, getFreeCapacity: () => (body.carry ?? 0) * 50, getUsedCapacity: () => 0 }
  };
}

function makeEdge(to: string, dist: number, roaded = false) {
  return { to, dist, steps: dist, roaded, roadCoverage: roaded ? 1 : 0 };
}

function remoteGraph(remoteDist: number, opts?: { remoteSources?: number; budget?: number; rcl?: number; buffered?: number }): NodeGraph {
  const home = "W7S34";
  const remote = "W8S37";
  const budget = opts?.budget ?? 1300;
  const rcl = opts?.rcl ?? 4;
  const nRemote = opts?.remoteSources ?? 1;
  const buffered = opts?.buffered ?? 5000;
  const store = {
    id: "st1",
    structureType: C.STRUCTURE_STORAGE,
    pos: { x: 25, y: 26, roomName: home },
    store: { energy: buffered, getFreeCapacity: () => 1000000 - buffered, getUsedCapacity: () => buffered }
  };
  const spawnNode: WorldNode = {
    id: `spawn:${home}`,
    kind: "spawn",
    room: home,
    x: 25,
    y: 25,
    spots: 8,
    bufferedEnergy: buffered,
    stores: [store] as any,
    spawns: [{ id: "sp1", name: "Spawn1", pos: { x: 25, y: 25, roomName: home }, spawning: null, store: { energy: 300 } }] as any,
    edges: {},
    walks: {}
  };
  const ctrlNode: WorldNode = {
    id: `ctrl:${home}`,
    kind: "controller",
    room: home,
    x: 25,
    y: 8,
    spots: 8,
    owned: true,
    bufferedEnergy: 0,
    controller: { id: "ctrl_h", my: true, level: rcl, progress: 0, progressTotal: 135000, ticksToDowngrade: 50000 } as any,
    edges: {},
    walks: {}
  };
  const s0: WorldNode = {
    id: "src:h0",
    kind: "source",
    room: home,
    x: 32,
    y: 25,
    spots: 2,
    bufferedEnergy: 1000,
    sourceCapEt: 10,
    controllerNodeId: ctrlNode.id,
    stores: [{ id: "c0", structureType: C.STRUCTURE_CONTAINER, pos: { x: 31, y: 25, roomName: home }, store: { energy: 1000 } }] as any,
    edges: {},
    walks: {}
  };
  const rCtrl: WorldNode = {
    id: `ctrl:${remote}`,
    kind: "controller",
    room: remote,
    x: 25,
    y: 25,
    spots: 2,
    owned: false,
    reservedUntil: 1500,
    bufferedEnergy: 0,
    edges: {},
    walks: {}
  };
  const nodes: Record<string, WorldNode> = {
    [spawnNode.id]: spawnNode,
    [ctrlNode.id]: ctrlNode,
    [s0.id]: s0,
    [rCtrl.id]: rCtrl
  };
  const sourceNodes: WorldNode[] = [s0];
  spawnNode.edges[ctrlNode.id] = makeEdge(ctrlNode.id, 17, true);
  ctrlNode.edges[spawnNode.id] = makeEdge(spawnNode.id, 17, true);
  spawnNode.edges[s0.id] = makeEdge(s0.id, 7, true);
  s0.edges[spawnNode.id] = makeEdge(spawnNode.id, 7, true);
  s0.edges[ctrlNode.id] = makeEdge(ctrlNode.id, 20, false);
  spawnNode.edges[rCtrl.id] = makeEdge(rCtrl.id, remoteDist, false);
  rCtrl.edges[spawnNode.id] = makeEdge(spawnNode.id, remoteDist, false);
  spawnNode.walks = { sp1: { [ctrlNode.id]: 17, [s0.id]: 7, [rCtrl.id]: remoteDist } };

  for (let i = 0; i < nRemote; i++) {
    const rs: WorldNode = {
      id: `src:r${i}`,
      kind: "source",
      room: remote,
      x: 10 + i * 5,
      y: 25,
      spots: 2,
      bufferedEnergy: 1000,
      sourceCapEt: 5,
      controllerNodeId: rCtrl.id,
      stores: [],
      edges: {},
      walks: {}
    };
    rs.edges[spawnNode.id] = makeEdge(spawnNode.id, remoteDist, false);
    rs.edges[ctrlNode.id] = makeEdge(ctrlNode.id, remoteDist + 15, false);
    spawnNode.edges[rs.id] = makeEdge(rs.id, remoteDist, false);
    spawnNode.walks!.sp1[rs.id] = remoteDist;
    nodes[rs.id] = rs;
    sourceNodes.push(rs);
  }

  return {
    tick: 1000,
    roomName: home,
    rooms: {
      [home]: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: 135000,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps: []
      }
    },
    built: { spawn: 1, extension: rcl >= 5 ? 30 : 20, storage: 1, container: 1, road: 30 },
    openSites: [],
    nodes,
    sourceNodes,
    controllerNodes: [ctrlNode, rCtrl],
    controllerNode: ctrlNode,
    spawnNode,
    relayNodes: [],
    hasStorage: true,
    roadPositions: new Set<number>(),
    containerPositions: new Set<number>(),
    occupiedPositions: new Set<number>(),
    obstaclePositions: new Set<number>(),
    damagedRoads: [],
    raids: {},
    hostiles: [],
    towers: [],
    banks: [],
    terminalTargets: [],
    unseen: [],
    miningRoomOf: Object.fromEntries(sourceNodes.map(s => [s.id, home]))
  } as unknown as NodeGraph;
}

describe("remote distance economics & bridge starvation (REMOTE-DIST-ROAD)", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => restore());

  it("rejects a single-source reserved remote at d=153 whose net after REMOTE_LOSS and claimEt is <= 0", () => {
    const graph = remoteGraph(153, { remoteSources: 1, budget: 1300, rcl: 4 });
    const plan = planRoom(graph);
    const remoteMines = plan.ops.filter(op => op.kind === "mine" && op.inputs.sourceNodeId === "src:r0");
    assert.equal(remoteMines.length, 0, `expected d=153 single-source reserved remote rejected, got: ${plan.chains.join(" | ")}`);
  });

  it("still admits a healthy reserved remote at d=60", () => {
    const graph = remoteGraph(60, { remoteSources: 1, budget: 1300, rcl: 4 });
    const plan = planRoom(graph);
    const remoteMines = plan.ops.filter(op => op.kind === "mine" && op.inputs.sourceNodeId === "src:r0");
    assert.equal(remoteMines.length, 1, `expected d=60 reserved remote admitted, got: ${plan.chains.join(" | ")}`);
  });

  it("does not let remote multi-hauler replacement churn starve a missing spawn->ctrl bridge hauler", () => {
    const home = "W7S34";
    const graph = remoteGraph(125, { remoteSources: 2, budget: 1300, rcl: 4, buffered: 5000 });
    const [, mine0] = makeCrewedOp(
      "mine",
      home,
      { spawnNodeId: `spawn:${home}`, sourceNodeId: "src:h0", body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 7, sourceRate: 10 },
      { priority: 500, replaceLead: 60 }
    );
    const [, haul0] = makeCrewedOp(
      "roadHaul",
      home,
      {
        spawnNodeId: `spawn:${home}`,
        supply: flow("energy", "src:h0", 10),
        toNodeId: `spawn:${home}`,
        body: { work: 0, carry: 4, move: 2 },
        count: 1,
        walk: 7,
        dist: 7,
        tiles: 7
      },
      { priority: 400, replaceLead: 30 }
    );
    const [, fill] = makeCrewedOp(
      "fill",
      home,
      {
        spawnNodeId: `spawn:${home}`,
        supply: flow("energy", `spawn:${home}`, 20),
        body: { work: 0, carry: 8, move: 8 },
        count: 1,
        walk: 1,
        dist: 6
      },
      { priority: 480, replaceLead: 60 }
    );
    const [, rMine] = makeCrewedOp(
      "mine",
      home,
      { spawnNodeId: `spawn:${home}`, sourceNodeId: "src:r0", body: { work: 5, carry: 0, move: 3 }, count: 1, walk: 125, sourceRate: 10 },
      { priority: 490, replaceLead: 290 }
    );
    const [, rHaul] = makeCrewedOp(
      "haul",
      home,
      {
        spawnNodeId: `spawn:${home}`,
        supply: flow("energy", "src:r0", 10),
        toNodeId: `spawn:${home}`,
        body: { work: 0, carry: 13, move: 13 },
        count: 4,
        walk: 125,
        dist: 126
      },
      { priority: 390, replaceLead: 214 }
    );
    const [, bridge] = makeCrewedOp(
      "roadHaul",
      home,
      {
        spawnNodeId: `spawn:${home}`,
        supply: flow("energy", `spawn:${home}`, 15),
        toNodeId: `ctrl:${home}`,
        body: { work: 0, carry: 6, move: 3 },
        count: 1,
        walk: 1,
        dist: 18,
        tiles: 17
      },
      { priority: 200, replaceLead: 40 }
    );
    const [, up] = makeCrewedOp(
      "upgrade",
      home,
      {
        spawnNodeId: `spawn:${home}`,
        supply: flow("energy", `ctrl:${home}`, 15),
        controllerNodeId: `ctrl:${home}`,
        body: { work: 8, carry: 2, move: 5 },
        count: 2,
        walk: 17,
        dist: 0,
        eachCap: 8
      },
      { priority: 100, replaceLead: 80 }
    );
    graph.rooms[home].creeps = [
      makeCreep("m0", mine0.id, { work: 5, move: 1 }, 900),
      makeCreep("h0", haul0.id, { carry: 4, move: 2 }, 900),
      makeCreep("f0", fill.id, { carry: 8, move: 8 }, 900),
      makeCreep("rm0", rMine.id, { work: 5, move: 3 }, 900),
      makeCreep("rh0", rHaul.id, { carry: 13, move: 13 }, 900),
      makeCreep("rh1", rHaul.id, { carry: 13, move: 13 }, 800),
      makeCreep("rh2", rHaul.id, { carry: 13, move: 13 }, 700),
      makeCreep("rh3", rHaul.id, { carry: 13, move: 13 }, 150),
      makeCreep("u0", up.id, { work: 8, carry: 2, move: 5 }, 900)
    ];
    const plan = {
      tick: 1000,
      room: home,
      ops: [mine0, haul0, fill, rMine, rHaul, bridge, up] as Op[],
      chains: [],
      expectedCpEt: 15,
      expectedMinedEt: 20,
      expectedSpawnLoad: 0.2,
      expectedCpuPerTick: 1
    };
    const pick = pickSpawn(graph, plan);
    assert.isOk(pick?.op);
    assert.equal(
      pick!.op!.id,
      bridge.id,
      `expected missing bridge ${bridge.id} ahead of 4th remote hauler replacement, got ${pick!.op!.id} (${pick!.rule})`
    );
    assert.equal(pick!.rule, "bridge-before-extra-haul");
  });

  it("never preempts the first hauler (have=0), a dead miner, or when bank buffer is below one bridge load", () => {
    const home = "W7S34";
    const mkScenario = (buffered: number, creeps: any[]) => {
      const graph = remoteGraph(125, { remoteSources: 1, budget: 1300, rcl: 4, buffered });
      const [, mine0] = makeCrewedOp(
        "mine",
        home,
        { spawnNodeId: `spawn:${home}`, sourceNodeId: "src:h0", body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 7, sourceRate: 10 },
        { priority: 500, replaceLead: 60 }
      );
      const [, haul0] = makeCrewedOp(
        "roadHaul",
        home,
        {
          spawnNodeId: `spawn:${home}`,
          supply: flow("energy", "src:h0", 10),
          toNodeId: `spawn:${home}`,
          body: { work: 0, carry: 4, move: 2 },
          count: 1,
          walk: 7,
          dist: 7,
          tiles: 7
        },
        { priority: 400, replaceLead: 30 }
      );
      const [, fill] = makeCrewedOp(
        "fill",
        home,
        {
          spawnNodeId: `spawn:${home}`,
          supply: flow("energy", `spawn:${home}`, 20),
          body: { work: 0, carry: 8, move: 8 },
          count: 1,
          walk: 1,
          dist: 6
        },
        { priority: 480, replaceLead: 60 }
      );
      const [, rMine] = makeCrewedOp(
        "mine",
        home,
        { spawnNodeId: `spawn:${home}`, sourceNodeId: "src:r0", body: { work: 5, carry: 0, move: 3 }, count: 1, walk: 125, sourceRate: 10 },
        { priority: 490, replaceLead: 290 }
      );
      const [, rHaul] = makeCrewedOp(
        "haul",
        home,
        {
          spawnNodeId: `spawn:${home}`,
          supply: flow("energy", "src:r0", 10),
          toNodeId: `spawn:${home}`,
          body: { work: 0, carry: 13, move: 13 },
          count: 4,
          walk: 125,
          dist: 126
        },
        { priority: 390, replaceLead: 214 }
      );
      const [, bridge] = makeCrewedOp(
        "roadHaul",
        home,
        {
          spawnNodeId: `spawn:${home}`,
          supply: flow("energy", `spawn:${home}`, 15),
          toNodeId: `ctrl:${home}`,
          body: { work: 0, carry: 6, move: 3 },
          count: 1,
          walk: 1,
          dist: 18,
          tiles: 17
        },
        { priority: 200, replaceLead: 40 }
      );
      graph.rooms[home].creeps = creeps;
      return {
        pick: pickSpawn(graph, {
          tick: 1000,
          room: home,
          ops: [mine0, haul0, fill, rMine, rHaul, bridge] as Op[],
          chains: [],
          expectedCpEt: 15,
          expectedMinedEt: 20,
          expectedSpawnLoad: 0.2,
          expectedCpuPerTick: 1
        }),
        rMine,
        rHaul
      };
    };

    const base = [
      makeCreep("m0", "mine:src:h0", { work: 5, move: 1 }, 900),
      makeCreep("h0", `roadHaul:src:h0->spawn:${home}`, { carry: 4, move: 2 }, 900),
      makeCreep("f0", `fill:spawn:${home}`, { carry: 8, move: 8 }, 900)
    ];

    const firstHauler = mkScenario(5000, [
      ...base,
      makeCreep("rm0", "mine:src:r0", { work: 5, move: 3 }, 900)
    ]);
    assert.equal(firstHauler.pick?.op?.id, firstHauler.rHaul.id);
    assert.equal(firstHauler.pick?.rule, "keep-producers-alive");

    const deadMiner = mkScenario(5000, [
      ...base,
      makeCreep("rh0", `haul:src:r0->spawn:${home}`, { carry: 13, move: 13 }, 900),
      makeCreep("rh1", `haul:src:r0->spawn:${home}`, { carry: 13, move: 13 }, 150)
    ]);
    assert.equal(deadMiner.pick?.op?.id, deadMiner.rMine.id);
    assert.equal(deadMiner.pick?.rule, "keep-producers-alive");

    const emptyBank = mkScenario(100, [
      ...base,
      makeCreep("rm0", "mine:src:r0", { work: 5, move: 3 }, 900),
      makeCreep("rh0", `haul:src:r0->spawn:${home}`, { carry: 13, move: 13 }, 900),
      makeCreep("rh1", `haul:src:r0->spawn:${home}`, { carry: 13, move: 13 }, 150)
    ]);
    assert.equal(emptyBank.pick?.op?.id, emptyBank.rHaul.id);
    assert.equal(emptyBank.pick?.rule, "keep-producers-alive");
  });
});

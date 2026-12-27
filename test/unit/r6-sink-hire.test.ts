/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { pickSpawn, planRoom } from "../../src/ops/planner";
import { upgraderBody } from "../../src/sizing";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  CLAIM,
  ERR_NO_PATH,
  FIND_EXIT_BOTTOM,
  FIND_EXIT_RIGHT,
  MOVE,
  RESOURCE_ENERGY,
  STRUCTURE_ROAD,
  STRUCTURE_STORAGE,
  WORK
} = constants;

type Body = { work?: number; carry?: number; move?: number; claim?: number };

const op = (id: string, body: Body, extra: any = {}): any => ({
  id,
  kind: id.split(":")[0],
  body: { work: body.work ?? 0, carry: body.carry ?? 0, move: body.move ?? 0, ...(body.claim ? { claim: body.claim } : {}) },
  target: 1,
  priority: 100,
  replaceLead: 50,
  inputs: {},
  score: { gives: [] },
  ...extra
});

const creep = (job: string, body: Body, ttl = 1400): any => {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  for (let i = 0; i < (body.claim ?? 0); i++) parts.push({ type: CLAIM });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: ttl,
    room: { name: "W1N1" },
    body: parts,
    store: { energy: 0, getUsedCapacity: () => 0 },
    getActiveBodyparts: (part: string) => (body as any)[part] || 0
  };
};

const makeNode = (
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

const join = (a: WorldNode, b: WorldNode, dist: number, roaded = false): void => {
  a.edges[b.id] = { to: b.id, dist, steps: dist, roaded, swampTiles: 0 };
  b.edges[a.id] = { to: a.id, dist, steps: dist, roaded, swampTiles: 0 };
};

const MINER_5W: Body = { work: 5, carry: 0, move: 1 };
const HAUL_8C: Body = { carry: 8, move: 8 };
const FILL_8C: Body = { carry: 8, move: 8 };
const BUILD_5W: Body = { work: 5, carry: 6, move: 10 };
const RESERVER_2C: Body = { move: 2, claim: 2 };
const REPAIR_2W: Body = { work: 2, carry: 4, move: 6 };

function rcl6Scenario(opts: {
  ctrlLinkEnergy?: number;
  relayEnergy?: number;
  directCtrlRate?: number;
  spawnBuffered?: number;
  creeps?: any[];
  extraOps?: any[];
}) {
  const {
    ctrlLinkEnergy = 720,
    relayEnergy = 800,
    directCtrlRate = 30,
    spawnBuffered = 400,
    extraOps = []
  } = opts;
  const upBody = upgraderBody(2300)!;
  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
    bufferedEnergy: spawnBuffered,
    spawns: [{ pos: { x: 25, y: 25 } } as any],
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 23 },
        store: { [RESOURCE_ENERGY]: spawnBuffered, getFreeCapacity: () => 1000000 - spawnBuffered }
      } as any
    ]
  });
  const ctrl = makeNode("ctrl:000c", "controller", "W1N1", 24, 12, {
    owned: true,
    link: { pos: { x: 23, y: 14, roomName: "W1N1" }, store: { [RESOURCE_ENERGY]: ctrlLinkEnergy } } as any,
    controller: { ticksToDowngrade: 50000 } as any
  });
  const relay = makeNode("relay:60da", "relay", "W1N1", 47, 12, {
    link: { pos: { x: 47, y: 12, roomName: "W1N1" }, store: { [RESOURCE_ENERGY]: relayEnergy } } as any,
    bufferedEnergy: relayEnergy
  });
  const s0 = makeNode("src:s0", "source", "W1N1", 10, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const r1 = makeNode("src:r1", "source", "W0N1", 6, 12, { controllerNodeId: "ctrl:r1", sourceCapEt: 10 });
  const rCtrl = makeNode("ctrl:r1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4000 });

  const m0 = op("mine:src:s0", MINER_5W, { priority: 500, inputs: { sourceNodeId: s0.id, sourceRate: 10 } });
  const h0 = op("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }, {
    priority: 400,
    inputs: { supply: { at: s0.id }, toNodeId: spawn.id, dist: 15 },
    score: { gives: [{ good: "energy", at: spawn.id, rate: 10 }] }
  });
  const fill = op("fill:spawn:W1N1", FILL_8C, {
    priority: 480,
    inputs: { supply: { at: spawn.id } },
    score: { gives: [{ good: "energy", at: spawn.id, rate: 10 }] }
  });
  const m1 = op("mine:src:r1", MINER_5W, {
    priority: 490,
    replaceLead: 248,
    inputs: { sourceNodeId: r1.id, sourceRate: 10 }
  });
  const h1 = op("haul:src:r1->relay:60da", HAUL_8C, {
    priority: 390,
    replaceLead: 95,
    inputs: { supply: { at: r1.id }, toNodeId: relay.id, dist: 12 },
    score: { gives: [{ good: "energy", at: relay.id, rate: 10 }] }
  });
  const wire = op("link:relay:60da->ctrl:000c", { work: 0, carry: 0, move: 0 }, {
    priority: 440,
    inputs: { supply: { at: relay.id, rate: directCtrlRate }, toNodeId: ctrl.id, range: 24 },
    score: { gives: [{ good: "energy", at: ctrl.id, rate: directCtrlRate * 0.97 }] }
  });
  const up = op("upgrade:ctrl:000c", upBody, {
    target: 4,
    priority: 100,
    replaceLead: 211,
    inputs: { supply: { at: ctrl.id } },
    score: { gives: [{ good: "control", at: ctrl.id, rate: 49.4 }] }
  });

  const baseCreeps = opts.creeps ?? [
    creep(m0.id, MINER_5W),
    creep(h0.id, { carry: 8, move: 4 }),
    creep(fill.id, FILL_8C),
    creep(m1.id, MINER_5W, 1400),
    creep(h1.id, HAUL_8C, 60),
    creep(up.id, upBody, 1200),
    creep(up.id, upBody, 1300),
    creep(up.id, upBody, 1350)
  ];

  const graph: any = {
    tick: 1000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    rooms: { W1N1: { rcl: 6, creeps: baseCreeps, energyAvailable: 2300, energyCapacityAvailable: 2300 } },
    relayNodes: [relay],
    sourceNodes: [s0, r1],
    nodes: {
      [spawn.id]: spawn,
      [ctrl.id]: ctrl,
      [relay.id]: relay,
      [s0.id]: s0,
      [r1.id]: r1,
      [rCtrl.id]: rCtrl
    },
    spawnNode: spawn,
    controllerNode: ctrl,
    damagedRoads: []
  };

  return { graph, ops: [m0, h0, fill, m1, h1, wire, ...extraOps, up], up };
}

describe("V2-R6-CTRL-LINK-JAM: backpressure sink hire and stranded relay drain", () => {
  let savedGlobals: { prevGame: any };

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    savedGlobals = { prevGame: g.Game };
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      rooms: {
        W1N1: {
          name: "W1N1",
          findExitTo: (rn: string) => (rn === "W0N1" ? FIND_EXIT_RIGHT : rn === "W1N0" ? FIND_EXIT_BOTTOM : ERR_NO_PATH),
          find: () => []
        }
      },
      map: {
        getRoomTerrain: () => ({
          get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
        })
      }
    };
  });

  afterEach(() => {
    (global as any).Game = savedGlobals.prevGame;
  });

  it("prioritizes incomplete upgrade renewal over expiring haulers and full-relay haulers when ctrlLink and relays back up", () => {
    const { graph, ops, up } = rcl6Scenario({ ctrlLinkEnergy: 721, relayEnergy: 800 });
    const pick = pickSpawn(graph, { ops, expectedMinedEt: 20 } as any)!;
    assert.equal(pick.op?.id, up.id, `expected ${up.id} under backpressure, got ${pick.op?.id} (${pick.rule})`);
  });

  it("still keeps fillers and truly dead non-full-relay miners ahead of upgrade under backpressure", () => {
    const upBody = upgraderBody(2300)!;
    const { graph: fillGraph, ops: fillOps } = rcl6Scenario({
      ctrlLinkEnergy: 721,
      relayEnergy: 800,
      creeps: [
        creep("mine:src:s0", MINER_5W),
        creep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
        creep("fill:spawn:W1N1", FILL_8C, 20),
        creep("mine:src:r1", MINER_5W),
        creep("haul:src:r1->relay:60da", HAUL_8C),
        creep("upgrade:ctrl:000c", upBody, 1200),
        creep("upgrade:ctrl:000c", upBody, 1300),
        creep("upgrade:ctrl:000c", upBody, 1350)
      ]
    });
    const fillPick = pickSpawn(fillGraph, { ops: fillOps, expectedMinedEt: 20 } as any)!;
    assert.equal(fillPick.op?.id, "fill:spawn:W1N1", `expected expiring filler first, got ${fillPick.op?.id}`);

    const { graph: deadGraph, ops: deadOps } = rcl6Scenario({
      ctrlLinkEnergy: 721,
      relayEnergy: 800,
      creeps: [
        creep("mine:src:s0", MINER_5W),
        creep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
        creep("fill:spawn:W1N1", FILL_8C),
        creep("haul:src:r1->relay:60da", HAUL_8C),
        creep("upgrade:ctrl:000c", upBody, 1200),
        creep("upgrade:ctrl:000c", upBody, 1300),
        creep("upgrade:ctrl:000c", upBody, 1350)
      ]
    });
    const deadPick = pickSpawn(deadGraph, { ops: deadOps, expectedMinedEt: 20 } as any)!;
    assert.equal(deadPick.op?.id, "mine:src:r1", `expected dead miner mine:src:r1 first, got ${deadPick.op?.id}`);
  });

  it("prioritizes upgrade 3/4 ahead of one-of-each-sink (reserve, road build, repair, bridge haul) when ctrlLink or relay is backed up", () => {
    const upBody = upgraderBody(2300)!;
    const reserve = op("reserve:ctrl:r1", RESERVER_2C, {
      priority: 380,
      inputs: { controllerNodeId: "ctrl:r1" }
    });
    const roadBuild = op("build:W0N1:20,34:road", BUILD_5W, {
      target: 2,
      priority: 220,
      inputs: { supply: { at: "spawn:W1N1" }, site: { structureType: STRUCTURE_ROAD } },
      score: { gives: [{ good: "progress", at: "site", rate: 25 }] }
    });
    const repair = op("repair:W1N1", REPAIR_2W, {
      priority: 120,
      inputs: { supply: { at: "spawn:W1N1" } }
    });
    const bridge = op("roadHaul:spawn:W1N1->ctrl:000c", { carry: 6, move: 3 }, {
      priority: 200,
      inputs: { supply: { at: "spawn:W1N1" }, toNodeId: "ctrl:000c", dist: 15 },
      score: { gives: [{ good: "energy", at: "ctrl:000c", rate: 10 }] }
    });
    const { graph, ops, up } = rcl6Scenario({
      ctrlLinkEnergy: 200,
      relayEnergy: 780,
      extraOps: [reserve, roadBuild, repair, bridge],
      creeps: [
        creep("mine:src:s0", MINER_5W),
        creep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
        creep("fill:spawn:W1N1", FILL_8C),
        creep("mine:src:r1", MINER_5W),
        creep("haul:src:r1->relay:60da", HAUL_8C),
        creep("upgrade:ctrl:000c", upBody, 1200),
        creep("upgrade:ctrl:000c", upBody, 1300),
        creep("upgrade:ctrl:000c", upBody, 1350)
      ]
    });
    graph.damagedRoads = [{ hits: 1000, hitsMax: 5000 }];
    const pick = pickSpawn(graph, { ops, expectedMinedEt: 20 } as any)!;
    assert.equal(pick.op?.id, up.id, `expected ${up.id} over one-of-each-sink, got ${pick.op?.id} (${pick.rule})`);
  });

  it("prioritizes upgrade 3/4 ahead of build even when staffedDirectCtrlEt <= staffedUpEt + 6", () => {
    const upBody = upgraderBody(2300)!;
    const roadBuild = op("build:W0N1:19,34:road", BUILD_5W, {
      target: 2,
      priority: 220,
      inputs: { supply: { at: "spawn:W1N1" }, site: { structureType: STRUCTURE_ROAD } },
      score: { gives: [{ good: "progress", at: "site", rate: 25 }] }
    });
    const { graph, ops, up } = rcl6Scenario({
      ctrlLinkEnergy: 716,
      relayEnergy: 698,
      directCtrlRate: 29.4,
      extraOps: [roadBuild],
      creeps: [
        creep("mine:src:s0", MINER_5W),
        creep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
        creep("fill:spawn:W1N1", FILL_8C),
        creep("mine:src:r1", MINER_5W),
        creep("haul:src:r1->relay:60da", HAUL_8C),
        creep(roadBuild.id, BUILD_5W),
        creep("upgrade:ctrl:000c", upBody, 1200),
        creep("upgrade:ctrl:000c", upBody, 1300),
        creep("upgrade:ctrl:000c", upBody, 1350)
      ]
    });
    const pick = pickSpawn(graph, { ops, expectedMinedEt: 20 } as any)!;
    assert.equal(pick.op?.id, up.id, `expected ${up.id} over build under backpressure, got ${pick.op?.id} (${pick.rule})`);
  });

  it("emits a retiring drain link for a stranded non-empty relay with no active source legs", () => {
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
      spawns: [{ pos: { x: 25, y: 25 } } as any],
      stores: [
        {
          structureType: STRUCTURE_STORAGE,
          pos: { x: 25, y: 23 },
          store: { [RESOURCE_ENERGY]: 1000, getFreeCapacity: () => 999000 }
        } as any
      ],
      bufferedEnergy: 1000
    });
    const ctrl = makeNode("ctrl:000c", "controller", "W1N1", 24, 12, {
      owned: true,
      link: { pos: { x: 23, y: 14, roomName: "W1N1" }, store: { [RESOURCE_ENERGY]: 0 } } as any,
      controller: { ticksToDowngrade: 50000 } as any
    });
    const strandedRelay = makeNode("relay:53c9", "relay", "W1N1", 24, 47, {
      link: { pos: { x: 24, y: 47, roomName: "W1N1" }, store: { [RESOURCE_ENERGY]: 781 } } as any,
      bufferedEnergy: 781
    });
    const emptyRelay = makeNode("relay:empty", "relay", "W1N1", 47, 12, {
      link: { pos: { x: 47, y: 12, roomName: "W1N1" }, store: { [RESOURCE_ENERGY]: 0 } } as any,
      bufferedEnergy: 0
    });
    const s0 = makeNode("src:s0", "source", "W1N1", 15, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
    join(s0, spawn, 10, true);
    join(s0, ctrl, 20, false);
    join(spawn, ctrl, 14, true);

    const creeps = [
      creep("mine:src:s0", MINER_5W),
      creep("roadHaul:src:s0->spawn:W1N1", { carry: 6, move: 3 }),
      creep("fill:spawn:W1N1", FILL_8C)
    ];
    const graph: NodeGraph = {
      tick: 1000,
      roomName: "W1N1",
      raids: {},
      hostiles: {},
      towers: [],
      unseen: [],
      rooms: { W1N1: { rcl: 6, energyAvailable: 2300, energyCapacityAvailable: 2300, creeps } },
      nodes: {
        [spawn.id]: spawn,
        [ctrl.id]: ctrl,
        [strandedRelay.id]: strandedRelay,
        [emptyRelay.id]: emptyRelay,
        [s0.id]: s0
      },
      sourceNodes: [s0],
      miningRoomOf: { [s0.id]: "W1N1" },
      controllerNodes: [ctrl],
      relayNodes: [strandedRelay, emptyRelay],
      spawnNode: spawn,
      controllerNode: ctrl,
      hasStorage: true,
      built: { extension: 40, link: 3, storage: 1, spawn: 1 },
      openSites: [],
      damagedRoads: [],
      occupiedPositions: new Set<number>(),
      obstaclePositions: new Set<number>(),
      containerPositions: new Set<number>(),
      roadPositions: new Set<number>()
    } as unknown as NodeGraph;

    const plan = planRoom(graph);
    const drain = plan.ops.find(o => o.kind === "link" && o.inputs.supply.at === strandedRelay.id);
    const emptyWire = plan.ops.find(o => o.kind === "link" && o.inputs.supply.at === emptyRelay.id);
    assert.exists(drain, "expected retiring drain link op for stranded 781e relay");
    assert.isTrue(drain!.retiring, "expected drain link op to be marked retiring");
    assert.equal(drain!.inputs.toNodeId, ctrl.id);
    assert.isUndefined(emptyWire, "must not emit drain link op for empty idle relay");
  });

  it("does not preempt producers or reserves when live upgraders already exceed target or relays are empty after a shot", () => {
    const upBody = upgraderBody(2300)!;
    const reserve = op("reserve:ctrl:r1", RESERVER_2C, { priority: 380, inputs: { controllerNodeId: "ctrl:r1" } });
    const { graph: overGraph, ops: overOps } = rcl6Scenario({
      ctrlLinkEnergy: 720,
      relayEnergy: 800,
      extraOps: [reserve],
      creeps: [
        creep("mine:src:s0", MINER_5W),
        creep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
        creep("fill:spawn:W1N1", FILL_8C),
        creep("mine:src:r1", MINER_5W),
        creep("haul:src:r1->relay:60da", HAUL_8C),
        creep("upgrade:ctrl:000c", upBody, 1200),
        creep("upgrade:ctrl:000c", upBody, 1300),
        creep("upgrade:ctrl:000c", upBody, 1350),
        creep("upgrade:ctrl:000c", upBody, 1400),
        creep("upgrade:ctrl:000c", upBody, 1450)
      ]
    });
    const overPick = pickSpawn(overGraph, { ops: overOps, expectedMinedEt: 20 } as any)!;
    assert.equal(overPick.op?.id, "reserve:ctrl:r1", "5 live upgraders on target=4 should not trigger backpressure");

    const { graph: drainedGraph, ops: drainedOps } = rcl6Scenario({
      ctrlLinkEnergy: 720,
      relayEnergy: 200,
      creeps: [
        creep("mine:src:s0", MINER_5W),
        creep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
        creep("fill:spawn:W1N1", FILL_8C),
        creep("mine:src:r1", MINER_5W, 180),
        creep("haul:src:r1->relay:60da", HAUL_8C),
        creep("upgrade:ctrl:000c", upBody, 1200),
        creep("upgrade:ctrl:000c", upBody, 1300),
        creep("upgrade:ctrl:000c", upBody, 1350)
      ]
    });
    const drainedPick = pickSpawn(drainedGraph, { ops: drainedOps, expectedMinedEt: 20 } as any)!;
    assert.equal(
      drainedPick.op?.id,
      "mine:src:r1",
      "drained relay after a shot should not treat ctrlLink alone as a jam"
    );
  });

  it("keeps expiring non-relay miners alive when 4/4 upgraders are still alive, while full-relay haulers yield", () => {
    const upBody = upgraderBody(2300)!;
    const { graph, ops, up } = rcl6Scenario({
      ctrlLinkEnergy: 720,
      relayEnergy: 800,
      creeps: [
        creep("mine:src:s0", MINER_5W),
        creep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
        creep("fill:spawn:W1N1", FILL_8C),
        creep("mine:src:r1", MINER_5W, 180),
        creep("haul:src:r1->relay:60da", HAUL_8C),
        creep("upgrade:ctrl:000c", upBody, 100),
        creep("upgrade:ctrl:000c", upBody, 1200),
        creep("upgrade:ctrl:000c", upBody, 1300),
        creep("upgrade:ctrl:000c", upBody, 1350)
      ]
    });
    const minerFirst = pickSpawn(graph, { ops, expectedMinedEt: 20 } as any)!;
    assert.equal(
      minerFirst.op?.id,
      "mine:src:r1",
      `expected expiring miner to renew when all 4 upgraders are still alive, got ${minerFirst.op?.id}`
    );

    const { graph: relayGraph, ops: relayOps } = rcl6Scenario({
      ctrlLinkEnergy: 720,
      relayEnergy: 800,
      creeps: [
        creep("mine:src:s0", MINER_5W),
        creep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
        creep("fill:spawn:W1N1", FILL_8C),
        creep("mine:src:r1", MINER_5W),
        creep("haul:src:r1->relay:60da", HAUL_8C, 60),
        creep("upgrade:ctrl:000c", upBody, 100),
        creep("upgrade:ctrl:000c", upBody, 1200),
        creep("upgrade:ctrl:000c", upBody, 1300),
        creep("upgrade:ctrl:000c", upBody, 1350)
      ]
    });
    const upBeforeFullRelay = pickSpawn(relayGraph, { ops: relayOps, expectedMinedEt: 20 } as any)!;
    assert.equal(
      upBeforeFullRelay.op?.id,
      up.id,
      `expected upgrade to renew ahead of full-relay hauler, got ${upBeforeFullRelay.op?.id}`
    );
  });

  it("defers miners with >80t TTL under upUrgent (3/4 live) while immediately renewing nearly-dead miners (<=80t TTL)", () => {
    const upBody = upgraderBody(2300)!;
    const { graph: farGraph, ops: farOps, up } = rcl6Scenario({
      ctrlLinkEnergy: 720,
      relayEnergy: 800,
      creeps: [
        creep("mine:src:s0", MINER_5W),
        creep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
        creep("fill:spawn:W1N1", FILL_8C),
        creep("mine:src:r1", MINER_5W, 180),
        creep("haul:src:r1->relay:60da", HAUL_8C),
        creep("upgrade:ctrl:000c", upBody, 1200),
        creep("upgrade:ctrl:000c", upBody, 1300),
        creep("upgrade:ctrl:000c", upBody, 1350)
      ]
    });
    const farPick = pickSpawn(farGraph, { ops: farOps, expectedMinedEt: 20 } as any)!;
    assert.equal(farPick.op?.id, up.id, `expected urgent 3/4 upgrade ahead of 180t-TTL miner, got ${farPick.op?.id}`);

    const { graph: nearGraph, ops: nearOps } = rcl6Scenario({
      ctrlLinkEnergy: 720,
      relayEnergy: 800,
      creeps: [
        creep("mine:src:s0", MINER_5W),
        creep("roadHaul:src:s0->spawn:W1N1", { carry: 8, move: 4 }),
        creep("fill:spawn:W1N1", FILL_8C),
        creep("mine:src:r1", MINER_5W, 60),
        creep("haul:src:r1->relay:60da", HAUL_8C),
        creep("upgrade:ctrl:000c", upBody, 1200),
        creep("upgrade:ctrl:000c", upBody, 1300),
        creep("upgrade:ctrl:000c", upBody, 1350)
      ]
    });
    const nearPick = pickSpawn(nearGraph, { ops: nearOps, expectedMinedEt: 20 } as any)!;
    assert.equal(
      nearPick.op?.id,
      "mine:src:r1",
      `expected nearly-dead 60t-TTL miner to spawn immediately, got ${nearPick.op?.id}`
    );
  });
});

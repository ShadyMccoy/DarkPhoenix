/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { makeCrewedOp } from "../../src/ops/kinds";
import { pickSpawn, planRoom } from "../../src/ops/planner";
import type { NodeGraph, Site, WorldNode } from "../../src/ops/types";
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

function makeCreep(
  name: string,
  job: string,
  parts: { work?: number; carry?: number; move?: number },
  room = "W1N2",
  ttl = 1400
): any {
  const body = Object.entries(parts).reduce<any[]>(
    (all, [type, n]) => all.concat(Array.from({ length: n as number }, () => ({ type, hits: 100 }))),
    []
  );
  return {
    name,
    room: { name: room },
    pos: { x: 25, y: 20, roomName: room },
    body,
    spawning: false,
    ticksToLive: ttl,
    memory: { job },
    store: { energy: 0, getUsedCapacity: () => 0, getFreeCapacity: () => (parts.carry ?? 0) * 50 },
    getActiveBodyparts: (type: string) => body.filter(p => p.type === type).length
  };
}

function makeStorage(roomName: string, energy: number): StructureStorage {
  return {
    id: `stor_${roomName}`,
    structureType: "storage",
    pos: { x: 26, y: 26, roomName },
    store: {
      energy,
      getFreeCapacity: () => Math.max(0, 1000000 - energy),
      getUsedCapacity: () => energy
    }
  } as unknown as StructureStorage;
}

function makeTerminal(roomName: string, energy: number): StructureTerminal {
  return {
    id: `term_${roomName}`,
    structureType: "terminal",
    pos: { x: 24, y: 26, roomName },
    cooldown: 0,
    store: {
      energy,
      getFreeCapacity: () => Math.max(0, 300000 - energy),
      getUsedCapacity: () => energy
    }
  } as unknown as StructureTerminal;
}

function makeSource(id: string, x: number, y: number, room: string): WorldNode {
  return {
    id,
    kind: "source",
    room,
    x,
    y,
    spots: 3,
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    sourceCapEt: 10,
    controllerNodeId: `ctrl:${room}`,
    edges: {}
  } as unknown as WorldNode;
}

describe("planner guards", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    restore?.();
  });

  it("(a) caps covered road build ops at maxBuilders and uses sizedBody instead of borrowed creepBody(alive[0])", () => {
    const room = "W1N2";
    const budget = 12900;
    const stor = makeStorage(room, 14000);
    const spawnNode: WorldNode = {
      id: `spawn:${room}`,
      kind: "spawn",
      room,
      x: 25,
      y: 25,
      bufferedEnergy: 14000,
      piles: [],
      stores: [stor],
      walks: {},
      edges: {}
    } as unknown as WorldNode;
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
    const src1 = makeSource(`src:${room}:1`, 14, 21, room);
    const src2 = makeSource(`src:${room}:2`, 36, 36, room);
    for (const s of [src1, src2]) {
      const d = Math.max(Math.abs(s.x - 25), Math.abs(s.y - 25));
      s.edges[spawnNode.id] = { dist: d, steps: d, roaded: false, tiles: 0 };
      s.edges[ctrlNode.id] = { dist: 20, steps: 20, roaded: false, tiles: 0 };
      spawnNode.edges[s.id] = s.edges[spawnNode.id];
      ctrlNode.edges[s.id] = s.edges[ctrlNode.id];
    }

    const buildJob = `build:${room}:src:${room}:1->spawn:${room}:road`;
    const creeps = [
      makeCreep("m1", `mine:${src1.id}`, { work: 5, move: 1 }, room),
      makeCreep("h1", `haul:${src1.id}->${spawnNode.id}`, { carry: 5, move: 5 }, room),
      makeCreep("up_borrowed", buildJob, { work: 15, carry: 2, move: 1 }, room),
      makeCreep("b_real", buildJob, { work: 8, carry: 10, move: 9 }, room)
    ];

    (global as any).Game.rooms = {
      [room]: { name: room, controller: { my: true, level: 8 }, storage: stor }
    };

    const graph = {
      tick: 1000,
      roomName: room,
      rooms: { [room]: { rcl: 8, energyAvailable: budget, energyCapacityAvailable: budget, creeps } },
      spawnNode,
      controllerNode: ctrlNode,
      sourceNodes: [src1, src2],
      miningRoomOf: { [src1.id]: room, [src2.id]: room },
      controllerNodes: [ctrlNode],
      relayNodes: [],
      banks: [],
      terminalTargets: [],
      nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [src1.id]: src1, [src2.id]: src2 },
      built: {
        spawn: 3,
        extension: 60,
        storage: 1,
        tower: 6,
        container: 5,
        link: 6,
        terminal: 1,
        lab: 10,
        extractor: 1,
        nuker: 1,
        observer: 1,
        powerSpawn: 1,
        factory: 1
      },
      openSites: [
        {
          id: "site_road_0",
          structureType: STRUCTURE_ROAD,
          pos: { x: 15, y: 22, roomName: room },
          progress: 100,
          progressTotal: 300
        }
      ],
      damagedRoads: [],
      raids: {},
      towers: [],
      unseen: [],
      occupiedPositions: new Set(),
      obstaclePositions: new Set(),
      roadPositions: new Set(),
      containerPositions: new Set(),
      hasStorage: true,
      spawnCount: 3
    } as unknown as NodeGraph;

    const plan = planRoom(graph, undefined);
    const buildOps = plan.ops.filter(o => o.kind === "build");
    const roadOp = buildOps[0];
    assert.exists(roadOp, `expected a build op (chains: ${plan.chains.join(" | ")})`);
    assert.equal(roadOp.id, buildJob, `expected road route op ${buildJob}, got ${roadOp.id}`);
    assert.isAbove(roadOp.inputs.site.tiles?.length ?? 0, 1, "expected multi-tile road site");
    assert.isAtMost(roadOp.target, 1, `covered road build op ratcheted target to ${roadOp.target}`);
    assert.isFalse(
      roadOp.body.work === 15 && roadOp.body.carry === 2 && roadOp.body.move === 1,
      `covered road build op adopted borrowed upgrader template ${roadOp.body.work}W${roadOp.body.carry}C${roadOp.body.move}M`
    );
    assert.isAtLeast(
      roadOp.body.move,
      Math.ceil((roadOp.body.work + roadOp.body.carry) / 2),
      `expected properly-moved sizedBody, got ${roadOp.body.work}W${roadOp.body.carry}C${roadOp.body.move}M`
    );
  });

  it("(b) counts an already-assigned capable builder on a road or <=300 progressLeft site without replacing it", () => {
    const makeGraph = (creeps: any[]) => {
      const hub = { id: "spawn:W0N0", kind: "spawn", room: "W0N0", x: 25, y: 25, edges: {}, bufferedEnergy: 5000 };
      const ctrl = { id: "ctrl:W0N0", kind: "controller", room: "W0N0", x: 25, y: 10, edges: {}, bufferedEnergy: 0 };
      return {
        tick: 1,
        roomName: "W0N0",
        nodes: { [hub.id]: hub, [ctrl.id]: ctrl },
        spawnNode: hub,
        controllerNode: ctrl,
        sourceNodes: [],
        relayNodes: [],
        damagedRoads: [],
        openSites: [],
        raids: {},
        miningRoomOf: {},
        rooms: { W0N0: { creeps, energyAvailable: 1300, energyCapacityAvailable: 1300, rcl: 4 } }
      } as unknown as NodeGraph;
    };

    const roadOps = makeCrewedOp(
      "build",
      "W0N0",
      {
        spawnNodeId: "spawn:W0N0",
        supply: { good: "energy", at: "spawn:W0N0", rate: 10 } as any,
        site: {
          id: "W0N0:spawn:W0N0->ctrl:c0:road",
          room: "W0N0",
          x: 25,
          y: 11,
          structureType: STRUCTURE_ROAD,
          cost: 300,
          gainEt: 1,
          why: "road",
          tiles: [{ x: 25, y: 11, cost: 300 }]
        } as unknown as Site,
        body: { work: 2, carry: 6, move: 8 },
        count: 1,
        walk: 14,
        dist: 14
      },
      { priority: 190, replaceLead: 40 }
    );
    const roadBuildOp = roadOps.find(o => o.kind === "build")!;
    const build1 = makeCreep("build_1", roadBuildOp.id, { work: 2, carry: 1, move: 3 }, "W0N0");
    assert.isNull(
      pickSpawn(makeGraph([build1]), { tick: 1, room: "W0N0", ops: roadOps, chains: [], expectedCpEt: 0, expectedMinedEt: 20, expectedSpawnLoad: 0, expectedCpuPerTick: 0 }),
      "capable 2W1C3M road builder on a 300-progress road tile must count as staffed"
    );

    const upBorrowed = makeCreep("up_borrowed", roadBuildOp.id, { work: 15, carry: 2, move: 1 }, "W0N0");
    const pickBorrowed = pickSpawn(makeGraph([upBorrowed]), {
      tick: 1,
      room: "W0N0",
      ops: roadOps,
      chains: [],
      expectedCpEt: 0,
      expectedMinedEt: 20,
      expectedSpawnLoad: 0,
      expectedCpuPerTick: 0
    });
    assert.isNotNull(pickBorrowed, "slow 15W2C1M parked upgrader must not suppress spawning a real road builder");

    const labOps = makeCrewedOp(
      "build",
      "W0N0",
      {
        spawnNodeId: "spawn:W0N0",
        supply: { good: "energy", at: "spawn:W0N0", rate: 10 } as any,
        site: {
          id: "site-lab",
          room: "W0N0",
          x: 20,
          y: 20,
          structureType: STRUCTURE_LAB,
          cost: 50000,
          gainEt: 1,
          why: "lab"
        } as unknown as Site,
        body: { work: 2, carry: 6, move: 8 },
        count: 1,
        walk: 5,
        dist: 5
      },
      { priority: 220, replaceLead: 40 }
    );
    const labBuildOp = labOps.find(o => o.kind === "build")!;
    const labTiny = makeCreep("build_1", labBuildOp.id, { work: 2, carry: 1, move: 3 }, "W0N0");
    assert.isNotNull(
      pickSpawn(makeGraph([labTiny]), {
        tick: 1,
        room: "W0N0",
        ops: labOps,
        chains: [],
        expectedCpEt: 0,
        expectedMinedEt: 20,
        expectedSpawnLoad: 0,
        expectedCpuPerTick: 0
      }),
      "non-road 50k lab site must still require jobDesignStaff"
    );
  });

  it("(c) sizes dist=1 term-unload at least 2C2M with target=1 even when excess/50 <= 25", () => {
    const room = "W0N0";
    const budget = 12900;
    const stor = makeStorage(room, 500);
    const term = makeTerminal(room, 700);
    const spawnNode: WorldNode = {
      id: `spawn:${room}`,
      kind: "spawn",
      room,
      x: 16,
      y: 23,
      bufferedEnergy: 500,
      piles: [],
      stores: [stor],
      walks: {},
      edges: {}
    } as unknown as WorldNode;
    const terminalNode: WorldNode = {
      id: `terminal:${term.id}`,
      kind: "terminal",
      room,
      x: 18,
      y: 21,
      bufferedEnergy: 700,
      stores: [term],
      terminal: term,
      edges: {}
    } as unknown as WorldNode;
    spawnNode.edges[terminalNode.id] = { dist: 1, steps: 1, roaded: false, tiles: 0 };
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
    const src1 = makeSource(`src:${room}:1`, 14, 21, room);
    src1.edges[spawnNode.id] = { dist: 5, steps: 5, roaded: true, tiles: 0 };
    spawnNode.edges[src1.id] = src1.edges[spawnNode.id];
    (global as any).Game.rooms = {
      [room]: { name: room, controller: { my: true, level: 8 }, storage: stor, terminal: term }
    };
    const graph = {
      tick: 1000,
      roomName: room,
      rooms: { [room]: { rcl: 8, energyAvailable: 12000, energyCapacityAvailable: budget, creeps: [] } },
      spawnNode,
      controllerNode: ctrlNode,
      terminalNode,
      sourceNodes: [src1],
      miningRoomOf: { [src1.id]: room },
      controllerNodes: [ctrlNode],
      relayNodes: [],
      banks: [],
      terminalTargets: [],
      nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [terminalNode.id]: terminalNode, [src1.id]: src1 },
      built: { extension: 60, storage: 1, terminal: 1, tower: 6, container: 5 },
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
      spawnCount: 3
    } as unknown as NodeGraph;

    const plan = planRoom(graph);
    const unload = plan.ops.find(
      o => o.kind === "haul" && o.inputs.supply.at === terminalNode.id && o.inputs.toNodeId === spawnNode.id
    );
    assert.exists(unload, "expected term-unload op for excess=700");
    assert.isAtLeast(unload!.body.carry, 2, `dist=1 term-unload undersized to ${unload!.body.carry}C`);
    assert.isAtLeast(unload!.body.move, 2, `dist=1 term-unload undersized to ${unload!.body.move}M`);
    assert.equal(unload!.target, 1, "low-excess term-unload must still hire only 1 hauler");
  });

  it("(d) caps bridgeTopUp count to living upgrader burn instead of chOut when upgraders are under-staffed", () => {
    const room = "W1N0";
    const budget = 1800;
    const stor = makeStorage(room, 300000);
    const spawnLink = { id: "sl", pos: { x: 27, y: 25, roomName: room }, store: { energy: 800 } } as any;
    const ctrlLink = { id: "cl", pos: { x: 25, y: 5, roomName: room }, store: { energy: 650 } } as any;
    const spawnNode: WorldNode = {
      id: `spawn:${room}`,
      kind: "spawn",
      room,
      x: 25,
      y: 25,
      bufferedEnergy: 300000,
      piles: [],
      stores: [stor],
      link: spawnLink,
      post: { x: 26, y: 24 },
      spawns: [{ pos: { x: 25, y: 25 } } as any],
      walks: {},
      edges: {}
    } as unknown as WorldNode;
    const ctrlNode: WorldNode = {
      id: `ctrl:${room}`,
      kind: "controller",
      room,
      x: 25,
      y: 3,
      owned: true,
      bufferedEnergy: 3505,
      piles: [],
      stores: [],
      link: ctrlLink,
      controller: { level: 5, ticksToDowngrade: 20000 },
      edges: {}
    } as unknown as WorldNode;
    spawnNode.edges[ctrlNode.id] = { dist: 20, steps: 20, roaded: true, tiles: 0 };
    ctrlNode.edges[spawnNode.id] = spawnNode.edges[ctrlNode.id];
    const src1 = makeSource(`src:${room}:1`, 25, 40, room);
    src1.edges[spawnNode.id] = { dist: 15, steps: 15, roaded: true, tiles: 0 };
    spawnNode.edges[src1.id] = src1.edges[spawnNode.id];
    const creeps = [
      makeCreep("f0", `fill:${spawnNode.id}`, { carry: 8, move: 8 }, room),
      makeCreep("m0", `mine:${src1.id}`, { work: 5, move: 3 }, room),
      makeCreep("h0", `roadHaul:${src1.id}->${spawnNode.id}`, { carry: 8, move: 4 }, room),
      makeCreep("b0", `roadHaul:${spawnNode.id}->${ctrlNode.id}`, { carry: 24, move: 12 }, room),
      ...Array.from({ length: 5 }, (_, i) => makeCreep(`u${i}`, `upgrade:${ctrlNode.id}`, { work: 15, carry: 1, move: 3 }, room)),
      makeCreep("u5", `upgrade:${ctrlNode.id}`, { work: 5, carry: 1, move: 3 }, room)
    ];
    (global as any).Game.rooms = {
      [room]: { name: room, controller: { my: true, level: 5 }, storage: stor }
    };
    const graph = {
      tick: 600,
      roomName: room,
      rooms: { [room]: { rcl: 5, energyAvailable: budget, energyCapacityAvailable: budget, creeps } },
      spawnNode,
      controllerNode: ctrlNode,
      sourceNodes: [src1],
      miningRoomOf: { [src1.id]: room },
      controllerNodes: [ctrlNode],
      relayNodes: [],
      banks: [],
      terminalTargets: [],
      nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [src1.id]: src1 },
      built: { extension: 30, storage: 1, link: 2, container: 1 },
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
    } as unknown as NodeGraph;

    const plan = planRoom(graph);
    const bridgeHaul = plan.ops.find(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === spawnNode.id && o.inputs.toNodeId === ctrlNode.id
    );
    assert.exists(bridgeHaul, `expected bridgeTopUp haul op (chains: ${plan.chains.join(" | ")})`);
    assert.isAtMost(
      bridgeHaul!.target,
      2,
      `bridgeTopUp requested ${bridgeHaul!.target} full haulers while upgraders are at 80W (expected <= 2)`
    );
  });
});

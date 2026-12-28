/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  ERR_NO_PATH,
  FIND_EXIT_RIGHT,
  MOVE,
  RESOURCE_ENERGY,
  STRUCTURE_STORAGE,
  WORK
} = constants;

function exitTilesFor(dir: number): RoomPosition[] {
  const out: RoomPosition[] = [];
  if (dir === FIND_EXIT_RIGHT) for (let y = 1; y <= 48; y++) out.push({ x: 49, y } as RoomPosition);
  return out;
}

function makeCreep(job: string, body: { work?: number; carry?: number; move?: number }, room = "W1N1"): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: 1400,
    room: { name: room },
    body: parts,
    store: { energy: 0 },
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

function buildGraph(rcl: 7 | 8, linkRange: number): NodeGraph {
  const budget = rcl === 8 ? 12900 : 5600;
  const spawns =
    rcl === 8
      ? [{ pos: { x: 23, y: 25 } } as any, { pos: { x: 23, y: 22 } } as any, { pos: { x: 25, y: 21 } } as any]
      : [{ pos: { x: 23, y: 25 } } as any, { pos: { x: 23, y: 22 } } as any];
  const spawnLinkX = 23;
  const spawnLinkY = 25;
  const relayX = spawnLinkX + linkRange;
  const relayY = 25;

  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 23, 25, {
    link: { pos: { x: spawnLinkX, y: spawnLinkY, roomName: "W1N1" } } as any,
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
  // Omit ctrl.link at RCL7 so both RCL7 and RCL8 route through spawnLink (exact same dest branch, no ctrlLink cap interference).
  const ctrl = makeNode("ctrl:W1N1", "controller", "W1N1", 23, 12, {
    owned: true,
    ...(rcl === 8 ? { link: { pos: { x: 23, y: 14, roomName: "W1N1" } } as any } : {}),
    controller: { ticksToDowngrade: 50000 } as any
  });
  const relay = makeNode(`relay:${relayX},${relayY}`, "relay", "W1N1", relayX, relayY, {
    link: { pos: { x: relayX, y: relayY, roomName: "W1N1" } } as any
  });
  const homeSrc = makeNode("src:h0", "source", "W1N1", 14, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const rCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4800 });
  const r0 = makeNode("src:r0", "source", "W0N1", 15, 20, { controllerNodeId: rCtrl.id, sourceCapEt: 10 });
  const r1 = makeNode("src:r1", "source", "W0N1", 18, 30, { controllerNodeId: rCtrl.id, sourceCapEt: 10 });
  const r2 = makeNode("src:r2", "source", "W0N1", 22, 25, { controllerNodeId: rCtrl.id, sourceCapEt: 10 });

  join(spawn, ctrl, 13, true);
  join(spawn, relay, linkRange);
  join(spawn, homeSrc, 9, true);
  join(homeSrc, ctrl, 16, true);
  join(spawn, rCtrl, 52);

  for (const r of [r0, r1, r2]) {
    join(r, spawn, 54);
    join(r, ctrl, 64);
    join(r, relay, 30);
  }

  const sources = [homeSrc, r0, r1, r2];
  const nodes: Record<string, WorldNode> = {};
  for (const n of [spawn, ctrl, relay, rCtrl, ...sources]) nodes[n.id] = n;

  return {
    tick: 1000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { "src:h0": "W1N1", "src:r0": "W1N1", "src:r1": "W1N1", "src:r2": "W1N1" },
    rooms: {
      W1N1: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable: budget,
        energyCapacityAvailable: budget,
        creeps: [
          makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }),
          makeCreep("mine:src:h0", { work: 5, move: 1 }),
          makeCreep("haul:src:h0->spawn:W1N1", { carry: 5, move: 5 }),
          makeCreep("mine:src:r0", { work: 5, move: 1 }, "W0N1"),
          makeCreep("mine:src:r1", { work: 5, move: 1 }, "W0N1"),
          makeCreep("mine:src:r2", { work: 5, move: 1 }, "W0N1")
        ]
      }
    },
    nodes,
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl, rCtrl],
    sourceNodes: sources,
    relayNodes: [relay],
    openSites: [],
    sitesById: {},
    built: { spawn: spawns.length, extension: rcl === 8 ? 60 : 50, storage: 1, link: rcl === 8 ? 3 : 2 },
    hasStorage: true,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
}

describe("R8-RELAY-CAP-090: RCL8 uses 0.90 relay link utilization cap while RCL7 stays at 0.8", () => {
  let prevGame: any;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    g.Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      rooms: {
        W1N1: {
          name: "W1N1",
          findExitTo: (rn: string) => (rn === "W0N1" ? FIND_EXIT_RIGHT : ERR_NO_PATH),
          find: (dir: number) => exitTilesFor(dir)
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
    (global as any).Game = prevGame;
  });

  function relayedRemoteIds(rcl: 7 | 8, linkRange: number): string[] {
    const plan = planRoom(buildGraph(rcl, linkRange));
    return plan.ops
      .filter(
        (o): o is OpOf<"haul"> =>
          (o.kind === "haul" || o.kind === "roadHaul") &&
          o.inputs.toNodeId === `relay:${23 + linkRange},25` &&
          o.inputs.supply.at.startsWith("src:r")
      )
      .map(o => o.inputs.supply.at)
      .sort();
  }

  it("at linkRange=24 (physCap=33.33 e/t), RCL8 admits all 3x10 e/t sources (0.90x=30.00) while RCL7 admits only 2 (0.8x=26.67)", () => {
    assert.deepEqual(
      relayedRemoteIds(7, 24),
      ["src:r0", "src:r1"],
      "RCL7 cap 0.8 * (800/24) = 26.67 e/t must admit only 2 of 3 remote 10 e/t sources"
    );
    assert.deepEqual(
      relayedRemoteIds(8, 24),
      ["src:r0", "src:r1", "src:r2"],
      "RCL8 cap 0.90 * (800/24) = 30.00 e/t must admit all 3 remote 10 e/t sources"
    );
  });

  it("at linkRange=25 (physCap=32.00 e/t), RCL8 still enforces the 0.90 cap (0.90x=28.80 < 30)", () => {
    assert.deepEqual(
      relayedRemoteIds(8, 25),
      ["src:r0", "src:r1"],
      "RCL8 cap 0.90 * (800/25) = 28.80 e/t must reject the 3rd remote 10 e/t source"
    );
  });

  it("at RCL8 with two competing range-22 relays, prefers <=0.8 headroom over closer 0.8..0.9 overflow and still uses overflow when needed", () => {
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
    // Two relays at linkRange=22 from spawnLink(23,25): softCap=0.8*(800/22)=29.09, maxCap=0.9*(800/22)=32.73.
    const relayA = makeNode("relay:24,47", "relay", "W1N1", 24, 47, {
      link: { pos: { x: 24, y: 47, roomName: "W1N1" } } as any
    });
    const relayB = makeNode("relay:23,47", "relay", "W1N1", 23, 47, {
      link: { pos: { x: 23, y: 47, roomName: "W1N1" } } as any
    });
    const homeSrc = makeNode("src:h0", "source", "W1N1", 14, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
    const rCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4800 });
    // Five 10 e/t remotes all 1 tile closer to relayA (dist=29) than relayB (dist=30):
    // First 2 fill relayA to 20 e/t (<=29.09), next 2 prefer relayB (<=29.09) over closer relayA overflow,
    // and the 5th overflows onto relayA (30 <= 32.73) since neither relay has <=0.8 headroom left.
    const remotes = [0, 1, 2, 3, 4].map(i =>
      makeNode(`src:r${i}`, "source", "W0N1", 15 + i * 2, 20, { controllerNodeId: rCtrl.id, sourceCapEt: 10 })
    );

    join(spawn, ctrl, 13, true);
    join(spawn, relayA, 22);
    join(spawn, relayB, 22);
    join(spawn, homeSrc, 9, true);
    join(homeSrc, ctrl, 16, true);
    join(spawn, rCtrl, 52);

    for (const r of remotes) {
      join(r, spawn, 54);
      join(r, ctrl, 64);
      join(r, relayA, 29);
      join(r, relayB, 30);
    }

    const sources = [homeSrc, ...remotes];
    const nodes: Record<string, WorldNode> = {};
    for (const n of [spawn, ctrl, relayA, relayB, rCtrl, ...sources]) nodes[n.id] = n;

    const plan = planRoom({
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
            ...remotes.map(r => makeCreep(`mine:${r.id}`, { work: 5, move: 1 }, "W0N1"))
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
    });

    const remoteHauls = plan.ops.filter(
      (o): o is OpOf<"haul"> =>
        (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at.startsWith("src:r")
    );
    const toA = remoteHauls.filter(o => o.inputs.toNodeId === relayA.id).map(o => o.inputs.supply.at);
    const toB = remoteHauls.filter(o => o.inputs.toNodeId === relayB.id).map(o => o.inputs.supply.at);

    assert.equal(
      toB.length,
      2,
      `expected 2 remotes routed to relayB (<=0.8 headroom) instead of piling onto closer relayA; toA=${toA}, toB=${toB}`
    );
    assert.equal(
      toA.length,
      3,
      `expected 3 remotes routed to closer relayA (2 under 0.8 + 1 overflow in 0.8..0.9); toA=${toA}, toB=${toB}`
    );
  });
});

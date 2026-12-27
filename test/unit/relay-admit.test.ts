/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { haulerBodyFor } from "../../src/sizing";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const {
  CARRY,
  CLAIM,
  ERR_NO_PATH,
  FIND_EXIT_BOTTOM,
  FIND_EXIT_LEFT,
  FIND_EXIT_RIGHT,
  FIND_EXIT_TOP,
  MOVE,
  RESOURCE_ENERGY,
  STRUCTURE_STORAGE,
  WORK
} = constants;

function setupGlobals(): { prevGame: any } {
  const g = global as any;
  Object.assign(g, constants);
  return { prevGame: g.Game };
}

function exitTilesFor(dir: number): RoomPosition[] {
  const out: RoomPosition[] = [];
  if (dir === FIND_EXIT_TOP) for (let x = 1; x <= 48; x++) out.push({ x, y: 0 } as RoomPosition);
  if (dir === FIND_EXIT_BOTTOM) for (let x = 1; x <= 48; x++) out.push({ x, y: 49 } as RoomPosition);
  if (dir === FIND_EXIT_LEFT) for (let y = 1; y <= 48; y++) out.push({ x: 0, y } as RoomPosition);
  if (dir === FIND_EXIT_RIGHT) for (let y = 1; y <= 48; y++) out.push({ x: 49, y } as RoomPosition);
  return out;
}

function makeCreep(job: string, body: { work?: number; carry?: number; move?: number; claim?: number }, room = "W1N1"): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  for (let i = 0; i < (body.claim ?? 0); i++) parts.push({ type: CLAIM });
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
  return {
    id,
    kind,
    room,
    x,
    y,
    spots: 3,
    edges: {},
    bufferedEnergy: 0,
    ...extra
  };
}

function toMap<T>(items: T[], keyOf: (item: T) => string): Record<string, T> {
  const out: Record<string, T> = {};
  for (const item of items) out[keyOf(item)] = item;
  return out;
}

function ownerMap(sources: WorldNode[], room = "W1N1"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of sources) out[s.id] = room;
  return out;
}

function mockGame(exitMap: Record<string, number>): void {
  (global as any).Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {
      W1N1: {
        name: "W1N1",
        findExitTo: (rn: string) => exitMap[rn] ?? ERR_NO_PATH,
        find: (dir: number) => exitTilesFor(dir)
      }
    },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
}

describe("RELAY-ADMIT: relay-aware source admission, relay selectivity, and ctrlLinkRelayCapEt", () => {
  let saved: { prevGame: any };

  beforeEach(() => {
    saved = setupGlobals();
  });

  afterEach(() => {
    (global as any).Game = saved.prevGame;
  });

  it("admits additional remote sources once standing relays shrink earlier hauler spawn load (RCL6 1-spawn)", () => {
    mockGame({ W0N1: FIND_EXIT_RIGHT, W2N1: FIND_EXIT_LEFT, W1N2: FIND_EXIT_TOP });
    const budget = 2300;

    function buildRcl6(withRelays: boolean, reservedUntil = 4800) {
      const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
        spawns: [{ pos: { x: 25, y: 25 } } as any],
        stores: [
          {
            structureType: STRUCTURE_STORAGE,
            pos: { x: 24, y: 24 },
            store: { [RESOURCE_ENERGY]: 250, getFreeCapacity: () => 999750 }
          } as any
        ],
        bufferedEnergy: 250
      });
      const ctrl = makeNode("ctrl:0015", "controller", "W1N1", 25, 10, {
        owned: true,
        link: { pos: { x: 23, y: 12, roomName: "W1N1" } } as any,
        controller: { ticksToDowngrade: 50000 } as any
      });
      const rEast = makeNode("relay:east", "relay", "W1N1", 47, 10, {
        link: { pos: { x: 47, y: 10, roomName: "W1N1" } } as any
      });
      const rWest = makeNode("relay:west", "relay", "W1N1", 2, 10, {
        link: { pos: { x: 2, y: 10, roomName: "W1N1" } } as any
      });

      const homeSrcs = [
        makeNode("src:h0", "source", "W1N1", 10, 10, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
        makeNode("src:h1", "source", "W1N1", 40, 10, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
        makeNode("src:h2", "source", "W1N1", 10, 40, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
        makeNode("src:h3", "source", "W1N1", 40, 40, { controllerNodeId: ctrl.id, sourceCapEt: 10 })
      ];
      const nCtrl = makeNode("ctrl:W1N2", "controller", "W1N2", 25, 25, { owned: false, reservedUntil });
      const eCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil });
      const wCtrl = makeNode("ctrl:W2N1", "controller", "W2N1", 25, 25, { owned: false, reservedUntil });
      const nSrcs = [
        makeNode("src:n0", "source", "W1N2", 10, 40, { controllerNodeId: nCtrl.id, sourceCapEt: 10 }),
        makeNode("src:n1", "source", "W1N2", 40, 40, { controllerNodeId: nCtrl.id, sourceCapEt: 10 })
      ];
      const eSrcs = [
        makeNode("src:e0", "source", "W0N1", 10, 10, { controllerNodeId: eCtrl.id, sourceCapEt: 10 }),
        makeNode("src:e1", "source", "W0N1", 10, 14, { controllerNodeId: eCtrl.id, sourceCapEt: 10 })
      ];
      const wSrcs = [
        makeNode("src:w0", "source", "W2N1", 40, 10, { controllerNodeId: wCtrl.id, sourceCapEt: 10 }),
        makeNode("src:w1", "source", "W2N1", 40, 14, { controllerNodeId: wCtrl.id, sourceCapEt: 10 }),
        makeNode("src:w2", "source", "W2N1", 40, 18, { controllerNodeId: wCtrl.id, sourceCapEt: 10 })
      ];

      join(spawn, ctrl, 12, true);
      join(spawn, homeSrcs[0], 14, true);
      join(homeSrcs[0], ctrl, 15, true);
      join(spawn, homeSrcs[1], 14, true);
      join(homeSrcs[1], ctrl, 12, true);
      join(spawn, homeSrcs[2], 16, true);
      join(homeSrcs[2], ctrl, 27, true);
      join(spawn, homeSrcs[3], 17, true);
      join(homeSrcs[3], ctrl, 27, true);
      join(spawn, nCtrl, 35);
      join(spawn, eCtrl, 35);
      join(spawn, wCtrl, 35);
      for (const s of nSrcs) {
        join(s, spawn, 33);
        join(s, ctrl, 16);
      }
      for (const s of eSrcs) {
        join(s, spawn, 35);
        join(s, ctrl, 31);
        join(s, rEast, 11);
      }
      for (const s of wSrcs) {
        join(s, spawn, 35);
        join(s, ctrl, 31);
        join(s, rWest, 10);
      }

      const sources = [...homeSrcs, ...nSrcs, ...eSrcs, ...wSrcs];
      const relays = withRelays ? [rEast, rWest] : [];
      const creeps: any[] = [makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 })];
      for (const s of homeSrcs) {
        creeps.push(makeCreep(`mine:${s.id}`, { work: 5, move: 1 }));
        creeps.push(makeCreep(`roadHaul:${s.id}->${spawn.id}`, { carry: 8, move: 4 }));
      }
      const graph: NodeGraph = {
        tick: 1000,
        roomName: "W1N1",
        miningRoomOf: ownerMap(sources),
        rooms: {
          W1N1: {
            rcl: 6,
            rclProgress: 0,
            rclProgressTotal: 1000000,
            energyAvailable: budget,
            energyCapacityAvailable: budget,
            creeps
          }
        },
        nodes: toMap([spawn, ctrl, nCtrl, eCtrl, wCtrl, ...relays, ...sources], n => n.id),
        spawnNode: spawn,
        controllerNode: ctrl,
        controllerNodes: [ctrl, nCtrl, eCtrl, wCtrl],
        sourceNodes: sources,
        relayNodes: relays,
        openSites: [],
        sitesById: {},
        built: { spawn: 1, extension: 40, storage: 1, link: withRelays ? 3 : 1 },
        hasStorage: true,
        containerPositions: new Set(),
        labPositions: [],
        occupiedPositions: new Set(),
        obstaclePositions: new Set(),
        roadPositions: new Set(),
        damagedRoads: [],
        raids: {},
        towers: [],
        unseen: []
      };
      return planRoom(graph);
    }

    const noRelay = buildRcl6(false);
    const withRelay = buildRcl6(true);
    const minesOf = (p: ReturnType<typeof planRoom>) => p.ops.filter(o => o.kind === "mine").length;

    assert.isAbove(
      minesOf(withRelay),
      minesOf(noRelay),
      `standing relays should free spawn load during source admission so more sources are mined (${minesOf(noRelay)} -> ${minesOf(withRelay)})`
    );
    assert.isDefined(
      withRelay.ops.find(o => o.kind === "mine" && o.inputs.sourceNodeId === "src:w2"),
      "11th source src:w2 (relayed via west relay) should be admitted at RCL6"
    );

    const lowBank = buildRcl6(true, 2499);
    const highBank = buildRcl6(true, 2501);
    assert.equal(
      minesOf(lowBank),
      minesOf(highBank),
      `crossing 1500t reserve threshold should not oscillate admitted mine count (${minesOf(lowBank)} vs ${minesOf(highBank)})`
    );
  });

  it("skips zero-savings relays (d=30 vs d=32) and routes genuine diagonal relay sources (d=20 vs d=32)", () => {
    mockGame({ W0N1: FIND_EXIT_RIGHT, W2N1: FIND_EXIT_LEFT });
    const budget = 5600;
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
      spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 25, y: 27 } } as any],
      stores: [
        {
          structureType: STRUCTURE_STORAGE,
          pos: { x: 24, y: 24 },
          store: { [RESOURCE_ENERGY]: 40000, getFreeCapacity: () => 960000 }
        } as any
      ],
      bufferedEnergy: 40000
    });
    const ctrl = makeNode("ctrl:0015", "controller", "W1N1", 25, 10, {
      owned: true,
      link: { pos: { x: 23, y: 12, roomName: "W1N1" } } as any,
      controller: { ticksToDowngrade: 50000 } as any
    });
    const rEast = makeNode("relay:47,10", "relay", "W1N1", 47, 10, {
      link: { pos: { x: 47, y: 10, roomName: "W1N1" } } as any
    });
    const h0 = makeNode("src:h0", "source", "W1N1", 10, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
    const h1 = makeNode("src:h1", "source", "W1N1", 25, 39, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
    const eCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4800 });
    const neCtrl = makeNode("ctrl:W0N2", "controller", "W0N2", 25, 25, { owned: false, reservedUntil: 4800 });
    const s0007 = makeNode("src:0007", "source", "W0N1", 10, 10, { controllerNodeId: eCtrl.id, sourceCapEt: 10 });
    const s0009 = makeNode("src:0009", "source", "W0N1", 10, 40, { controllerNodeId: eCtrl.id, sourceCapEt: 10 });
    const s000e = makeNode("src:000e", "source", "W0N2", 10, 40, { controllerNodeId: neCtrl.id, sourceCapEt: 10 });

    join(spawn, ctrl, 12, true);
    join(spawn, h0, 14, true);
    join(h0, ctrl, 18);
    join(spawn, h1, 14, true);
    join(h1, ctrl, 28);
    join(spawn, eCtrl, 40);
    join(spawn, neCtrl, 40);
    join(s0007, spawn, 35);
    join(s0007, ctrl, 31);
    join(s0007, rEast, 11);
    join(s0009, spawn, 35);
    join(s0009, ctrl, 31);
    join(s0009, rEast, 29);
    join(s000e, spawn, 35);
    join(s000e, ctrl, 31);
    join(s000e, rEast, 19);

    const sources = [h0, h1, s0007, s0009, s000e];
    const graph: NodeGraph = {
      tick: 1000,
      roomName: "W1N1",
      miningRoomOf: ownerMap(sources),
      rooms: {
        W1N1: {
          rcl: 7,
          rclProgress: 0,
          rclProgressTotal: 1000000,
          energyAvailable: budget,
          energyCapacityAvailable: budget,
          creeps: [
            makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }),
            makeCreep("mine:src:h0", { work: 5, move: 1 }),
            makeCreep("roadHaul:src:h0->spawn:W1N1", { carry: 8, move: 4 })
          ]
        }
      },
      nodes: toMap([spawn, ctrl, rEast, eCtrl, neCtrl, ...sources], n => n.id),
      spawnNode: spawn,
      controllerNode: ctrl,
      controllerNodes: [ctrl, eCtrl, neCtrl],
      sourceNodes: sources,
      relayNodes: [rEast],
      openSites: [],
      sitesById: {},
      built: { spawn: 2, extension: 50, storage: 1, link: 2 },
      hasStorage: true,
      containerPositions: new Set(),
      labPositions: [],
      occupiedPositions: new Set(),
      obstaclePositions: new Set(),
      roadPositions: new Set(),
      damagedRoads: [],
      raids: {},
      towers: [],
      unseen: []
    };

    const plan = planRoom(graph);
    const haulOf = (id: string) =>
      plan.ops.find((o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === id);

    assert.equal(haulOf("src:0007")?.inputs.toNodeId, rEast.id, "0007 (d=12 vs 32) should relay");
    assert.equal(
      haulOf("src:0009")?.inputs.toNodeId,
      ctrl.id,
      "0009 (d=30 vs 32, zero spawn savings) should stay direct instead of stealing relay slot"
    );
    assert.equal(
      haulOf("src:000e")?.inputs.toNodeId,
      rEast.id,
      "000e (diagonal d=20 vs 32) should claim the second slot on relay(47,10)"
    );
    assert.deepEqual(
      haulOf("src:000e")?.body,
      haulerBodyFor(10, 23, budget, false, false),
      "000e relayed hauler should resize to 10C10M"
    );
  });

  it("does not artificially cap relays at 50% of ctrlLinkSharedCapEt when spawnLink is present (RCL7)", () => {
    mockGame({ W0N1: FIND_EXIT_RIGHT, W2N1: FIND_EXIT_LEFT });
    const budget = 5600;
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
      link: { pos: { x: 23, y: 25, roomName: "W1N1" } } as any,
      post: { x: 24, y: 25 },
      spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 25, y: 27 } } as any],
      stores: [
        {
          structureType: STRUCTURE_STORAGE,
          pos: { x: 24, y: 24 },
          store: { [RESOURCE_ENERGY]: 30000, getFreeCapacity: () => 970000 }
        } as any
      ],
      bufferedEnergy: 30000
    });
    const ctrl = makeNode("ctrl:0015", "controller", "W1N1", 25, 10, {
      owned: true,
      link: { pos: { x: 23, y: 12, roomName: "W1N1" } } as any,
      controller: { ticksToDowngrade: 50000 } as any
    });
    const rEast = makeNode("relay:47,10", "relay", "W1N1", 47, 10, {
      link: { pos: { x: 47, y: 10, roomName: "W1N1" } } as any
    });
    const rWest = makeNode("relay:2,10", "relay", "W1N1", 2, 10, {
      link: { pos: { x: 2, y: 10, roomName: "W1N1" } } as any
    });

    const homeSrcs = [
      makeNode("src:h0", "source", "W1N1", 10, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
      makeNode("src:h1", "source", "W1N1", 40, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
      makeNode("src:h2", "source", "W1N1", 15, 35, { controllerNodeId: ctrl.id, sourceCapEt: 10 })
    ];
    const eCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4800 });
    const wCtrl = makeNode("ctrl:W2N1", "controller", "W2N1", 25, 25, { owned: false, reservedUntil: 4800 });
    const eSrcs = [
      makeNode("src:e0", "source", "W0N1", 10, 10, { controllerNodeId: eCtrl.id, sourceCapEt: 10 }),
      makeNode("src:e1", "source", "W0N1", 10, 14, { controllerNodeId: eCtrl.id, sourceCapEt: 10 })
    ];
    const wSrcs = [
      makeNode("src:w0", "source", "W2N1", 40, 10, { controllerNodeId: wCtrl.id, sourceCapEt: 10 }),
      makeNode("src:w1", "source", "W2N1", 40, 14, { controllerNodeId: wCtrl.id, sourceCapEt: 10 }),
      makeNode("src:w2", "source", "W2N1", 40, 18, { controllerNodeId: wCtrl.id, sourceCapEt: 10 })
    ];

    join(spawn, ctrl, 12, true);
    for (const h of homeSrcs) {
      join(h, spawn, 14, true);
      join(h, ctrl, 25);
    }
    join(spawn, eCtrl, 40);
    join(spawn, wCtrl, 40);
    for (const s of eSrcs) {
      join(s, spawn, 42);
      join(s, ctrl, 31);
      join(s, rEast, 11);
    }
    for (const s of wSrcs) {
      join(s, spawn, 42);
      join(s, ctrl, 31);
      join(s, rWest, 10);
    }

    const sources = [...homeSrcs, ...eSrcs, ...wSrcs];
    const creeps: any[] = [
      makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }),
      makeCreep("haul:spawn:W1N1->spawn:W1N1", { carry: 6 }),
      ...Array.from({ length: 8 }, () => makeCreep(`upgrade:${ctrl.id}`, { work: 15, carry: 1, move: 1 }))
    ];
    for (const s of homeSrcs) {
      creeps.push(makeCreep(`mine:${s.id}`, { work: 5, move: 1 }));
      creeps.push(makeCreep(`roadHaul:${s.id}->${spawn.id}`, { carry: 8, move: 4 }));
    }

    const graph: NodeGraph = {
      tick: 1000,
      roomName: "W1N1",
      miningRoomOf: ownerMap(sources),
      rooms: {
        W1N1: {
          rcl: 7,
          rclProgress: 0,
          rclProgressTotal: 1000000,
          energyAvailable: budget,
          energyCapacityAvailable: budget,
          creeps
        }
      },
      nodes: toMap([spawn, ctrl, rEast, rWest, eCtrl, wCtrl, ...sources], n => n.id),
      spawnNode: spawn,
      controllerNode: ctrl,
      controllerNodes: [ctrl, eCtrl, wCtrl],
      sourceNodes: sources,
      relayNodes: [rEast, rWest],
      openSites: [],
      sitesById: {},
      built: { spawn: 2, extension: 50, storage: 1, link: 4 },
      hasStorage: true,
      containerPositions: new Set(),
      labPositions: [],
      occupiedPositions: new Set(),
      obstaclePositions: new Set(),
      roadPositions: new Set(),
      damagedRoads: [],
      raids: {},
      towers: [],
      unseen: []
    };

    const plan = planRoom(graph);
    const westLink = plan.ops.find(
      (o): o is OpOf<"link"> => o.kind === "link" && o.inputs.supply.at === rWest.id && o.inputs.toNodeId === ctrl.id
    );
    const spawnLink = plan.ops.find(
      (o): o is OpOf<"link"> => o.kind === "link" && o.inputs.supply.at === spawn.id && o.inputs.toNodeId === ctrl.id
    );
    const totalCtrlLinkIn = plan.ops
      .filter((o): o is OpOf<"link"> => o.kind === "link" && o.inputs.toNodeId === ctrl.id)
      .reduce((s, o) => s + o.inputs.supply.rate, 0);

    assert.isDefined(westLink, "expected west relay link to ctrl");
    assert.isAbove(
      westLink!.inputs.supply.rate,
      10,
      `west relay stranded at ${westLink!.inputs.supply.rate.toFixed(1)} e/t by artificial 50% ctrlLinkRelayCapEt`
    );
    assert.isDefined(spawnLink, "spawnLink->ctrlLink should remain active alongside relays");
    assert.isAtMost(totalCtrlLinkIn, 60 + 1e-6, "aggregate ctrlLink inflow must stay within ctrlLinkSharedCapEt");
  });
});

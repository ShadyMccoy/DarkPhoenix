/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
import { rateOf } from "../../src/ops/flow";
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
  STRUCTURE_ROAD,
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

describe("MS-LINK-PLANNER: ctrlLink budget, src->spawn link tender, and RCL4 route stability", () => {
  let saved: { prevGame: any };

  beforeEach(() => {
    saved = setupGlobals();
  });

  afterEach(() => {
    (global as any).Game = saved.prevGame;
  });

  it("caps aggregate ctrlLink inflow when 2 relays saturate ctrlLink and keeps bridge haul staffed", () => {
    mockGame({ W0N1: FIND_EXIT_RIGHT, W2N1: FIND_EXIT_LEFT });

    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
      link: { pos: { x: 23, y: 25, roomName: "W1N1" } } as any,
      post: { x: 24, y: 25 },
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
    const rEast = makeNode("relay:east", "relay", "W1N1", 47, 10, {
      link: { pos: { x: 47, y: 10, roomName: "W1N1" } } as any
    });
    const rWest = makeNode("relay:west", "relay", "W1N1", 2, 10, {
      link: { pos: { x: 2, y: 10, roomName: "W1N1" } } as any
    });

    const homeSrcs = [
      makeNode("src:h0", "source", "W1N1", 10, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
      makeNode("src:h1", "source", "W1N1", 40, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
      makeNode("src:h2", "source", "W1N1", 15, 35, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
      makeNode("src:h3", "source", "W1N1", 35, 35, { controllerNodeId: ctrl.id, sourceCapEt: 10 })
    ];
    const eastCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4800 });
    const westCtrl = makeNode("ctrl:W2N1", "controller", "W2N1", 25, 25, { owned: false, reservedUntil: 4800 });
    const eastSrcs = [
      makeNode("src:e0", "source", "W0N1", 8, 10, { controllerNodeId: eastCtrl.id, sourceCapEt: 10 }),
      makeNode("src:e1", "source", "W0N1", 8, 14, { controllerNodeId: eastCtrl.id, sourceCapEt: 10 })
    ];
    const westSrcs = [
      makeNode("src:w0", "source", "W2N1", 42, 10, { controllerNodeId: westCtrl.id, sourceCapEt: 10 }),
      makeNode("src:w1", "source", "W2N1", 42, 14, { controllerNodeId: westCtrl.id, sourceCapEt: 10 }),
      makeNode("src:w2", "source", "W2N1", 42, 18, { controllerNodeId: westCtrl.id, sourceCapEt: 10 })
    ];

    join(spawn, ctrl, 16, true);
    for (const s of homeSrcs) {
      join(s, spawn, 14, true);
      join(s, ctrl, 25, false);
    }
    for (const s of eastSrcs) {
      join(s, spawn, 45, false);
      join(s, ctrl, 34, false);
      join(s, rEast, 12, false);
    }
    for (const s of westSrcs) {
      join(s, spawn, 45, false);
      join(s, ctrl, 34, false);
      join(s, rWest, 12, false);
    }
    join(spawn, eastCtrl, 45, false);
    join(spawn, westCtrl, 45, false);

    const allNodes = [spawn, ctrl, rEast, rWest, eastCtrl, westCtrl, ...homeSrcs, ...eastSrcs, ...westSrcs];
    const creeps: any[] = [
      makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }),
      makeCreep("haul:spawn:W1N1->spawn:W1N1", { carry: 6 }),
      ...Array.from({ length: 10 }, () => makeCreep(`upgrade:${ctrl.id}`, { work: 15, carry: 1, move: 1 }))
    ];
    for (const s of [...homeSrcs, ...eastSrcs, ...westSrcs]) {
      creeps.push(makeCreep(`mine:${s.id}`, { work: 5, move: 3 }));
    }
    for (const s of homeSrcs) creeps.push(makeCreep(`roadHaul:${s.id}->${spawn.id}`, { carry: 8, move: 4 }));
    for (const s of eastSrcs) creeps.push(makeCreep(`haul:${s.id}->${rEast.id}`, { carry: 8, move: 8 }));
    for (const s of westSrcs) creeps.push(makeCreep(`haul:${s.id}->${rWest.id}`, { carry: 8, move: 8 }));

    const allSrcs = [...homeSrcs, ...eastSrcs, ...westSrcs];
    const graph: NodeGraph = {
      tick: 1000,
      roomName: "W1N1",
      rooms: { W1N1: { rcl: 7, energyAvailable: 5600, energyCapacityAvailable: 5600, creeps } },
      nodes: toMap(allNodes, n => n.id),
      sourceNodes: allSrcs,
      miningRoomOf: ownerMap(allSrcs),
      controllerNodes: [ctrl, eastCtrl, westCtrl],
      relayNodes: [rEast, rWest],
      spawnNode: spawn,
      controllerNode: ctrl,
      hasStorage: true,
      built: { extension: 50, link: 4, storage: 1, spawn: 2 },
      openSites: [],
      damagedRoads: [],
      raids: {},
      towers: [],
      unseen: [],
      occupiedPositions: new Set<number>(),
      obstaclePositions: new Set<number>(),
      containerPositions: new Set<number>(),
      roadPositions: new Set<number>()
    } as unknown as NodeGraph;

    const plan = planRoom(graph);
    const ctrlLinks = plan.ops.filter(o => o.kind === "link" && o.inputs.toNodeId === ctrl.id);
    const totalCtrlLinkIn = ctrlLinks.reduce((s, o) => s + o.inputs.supply.rate, 0);
    const bridgeHauls = plan.ops.filter(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === spawn.id && o.inputs.toNodeId === ctrl.id
    );
    const bridgeHaulEt = bridgeHauls.reduce((s, o) => s + rateOf(o.score, "energy"), 0);

    assert.isAtLeast(
      ctrlLinks.filter(o => o.inputs.supply.at.startsWith("relay:")).length,
      2,
      "expected both relays to target ctrlLink"
    );
    assert.isDefined(
      ctrlLinks.find(o => o.inputs.supply.at === spawn.id),
      "expected spawnLink->ctrlLink to remain active so ctrlNode.linkFed stays true"
    );
    assert.isAtMost(
      totalCtrlLinkIn,
      60 + 1e-6,
      `ctrlLink oversubscribed at ${totalCtrlLinkIn.toFixed(1)} e/t across ${ctrlLinks.map(o => `${o.id}(${o.inputs.supply.rate.toFixed(1)})`).join(", ")}`
    );
    assert.isAtLeast(
      bridgeHaulEt,
      15,
      `bridge haul starved (${bridgeHaulEt.toFixed(1)} e/t) while 2 relays share ctrlLink`
    );
  });

  it("caps aggregate relay inflow into a single ctrlLink when 3 relays exceed sustainable drain", () => {
    mockGame({ W0N1: FIND_EXIT_RIGHT, W2N1: FIND_EXIT_LEFT, W1N2: FIND_EXIT_TOP });

    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
      spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 25, y: 27 } } as any],
      stores: [
        {
          structureType: STRUCTURE_STORAGE,
          pos: { x: 24, y: 24 },
          store: { [RESOURCE_ENERGY]: 20000, getFreeCapacity: () => 980000 }
        } as any
      ],
      bufferedEnergy: 20000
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
    const rNorth = makeNode("relay:north", "relay", "W1N1", 25, 2, {
      link: { pos: { x: 25, y: 2, roomName: "W1N1" } } as any
    });

    const homeSrcs = [
      makeNode("src:h0", "source", "W1N1", 10, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
      makeNode("src:h1", "source", "W1N1", 40, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
      makeNode("src:h2", "source", "W1N1", 15, 35, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
      makeNode("src:h3", "source", "W1N1", 35, 35, { controllerNodeId: ctrl.id, sourceCapEt: 10 })
    ];
    const eastCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4800 });
    const westCtrl = makeNode("ctrl:W2N1", "controller", "W2N1", 25, 25, { owned: false, reservedUntil: 4800 });
    const northCtrl = makeNode("ctrl:W1N2", "controller", "W1N2", 25, 25, { owned: false, reservedUntil: 4800 });
    const eastSrcs = [
      makeNode("src:e0", "source", "W0N1", 8, 10, { controllerNodeId: eastCtrl.id, sourceCapEt: 10 }),
      makeNode("src:e1", "source", "W0N1", 8, 14, { controllerNodeId: eastCtrl.id, sourceCapEt: 10 })
    ];
    const westSrcs = [
      makeNode("src:w0", "source", "W2N1", 42, 10, { controllerNodeId: westCtrl.id, sourceCapEt: 10 }),
      makeNode("src:w1", "source", "W2N1", 42, 14, { controllerNodeId: westCtrl.id, sourceCapEt: 10 }),
      makeNode("src:w2", "source", "W2N1", 42, 18, { controllerNodeId: westCtrl.id, sourceCapEt: 10 })
    ];
    const northSrcs = [
      makeNode("src:n0", "source", "W1N2", 22, 42, { controllerNodeId: northCtrl.id, sourceCapEt: 10 }),
      makeNode("src:n1", "source", "W1N2", 28, 42, { controllerNodeId: northCtrl.id, sourceCapEt: 10 })
    ];

    join(spawn, ctrl, 12, true);
    for (const s of homeSrcs) {
      join(s, spawn, 14, true);
      join(s, ctrl, 25, false);
    }
    for (const s of eastSrcs) {
      join(s, spawn, 45, false);
      join(s, ctrl, 34, false);
      join(s, rEast, 12, false);
    }
    for (const s of westSrcs) {
      join(s, spawn, 45, false);
      join(s, ctrl, 34, false);
      join(s, rWest, 12, false);
    }
    for (const s of northSrcs) {
      join(s, spawn, 40, false);
      join(s, ctrl, 22, false);
      join(s, rNorth, 10, false);
    }
    join(spawn, eastCtrl, 45, false);
    join(spawn, westCtrl, 45, false);
    join(spawn, northCtrl, 40, false);

    const allNodes = [
      spawn,
      ctrl,
      rEast,
      rWest,
      rNorth,
      eastCtrl,
      westCtrl,
      northCtrl,
      ...homeSrcs,
      ...eastSrcs,
      ...westSrcs,
      ...northSrcs
    ];
    const creeps: any[] = [makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 })];
    for (const s of homeSrcs) {
      creeps.push(makeCreep(`mine:${s.id}`, { work: 5, move: 3 }));
      creeps.push(makeCreep(`roadHaul:${s.id}->${spawn.id}`, { carry: 8, move: 4 }));
    }

    const allSrcs = [...homeSrcs, ...eastSrcs, ...westSrcs, ...northSrcs];
    const graph: NodeGraph = {
      tick: 1000,
      roomName: "W1N1",
      rooms: { W1N1: { rcl: 7, energyAvailable: 5600, energyCapacityAvailable: 5600, creeps } },
      nodes: toMap(allNodes, n => n.id),
      sourceNodes: allSrcs,
      miningRoomOf: ownerMap(allSrcs),
      controllerNodes: [ctrl, eastCtrl, westCtrl, northCtrl],
      relayNodes: [rEast, rWest, rNorth],
      spawnNode: spawn,
      controllerNode: ctrl,
      hasStorage: true,
      built: { extension: 50, link: 4, storage: 1, spawn: 2 },
      openSites: [],
      damagedRoads: [],
      raids: {},
      towers: [],
      unseen: [],
      occupiedPositions: new Set<number>(),
      obstaclePositions: new Set<number>(),
      containerPositions: new Set<number>(),
      roadPositions: new Set<number>()
    } as unknown as NodeGraph;

    const plan = planRoom(graph);
    const relayLinksToCtrl = plan.ops.filter(o => o.kind === "link" && o.inputs.toNodeId === ctrl.id);
    const totalRelayIn = relayLinksToCtrl.reduce((s, o) => s + o.inputs.supply.rate, 0);
    assert.isAtMost(
      totalRelayIn,
      60 + 1e-6,
      `3 relays oversubscribed ctrlLink at ${totalRelayIn.toFixed(1)} e/t`
    );
  });

  it("picks link:src->spawn over roadHaul on a d=14 source link when spawnLink already has a teller", () => {
    mockGame({});

    const makeGraph = (rcl: number, budget: number, srcBuffered: number): NodeGraph => {
      const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
        link: { pos: { x: 23, y: 25, roomName: "W1N1" } } as any,
        post: { x: 24, y: 25 },
        spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 25, y: 27 } } as any],
        stores: [
          {
            structureType: STRUCTURE_STORAGE,
            pos: { x: 24, y: 24 },
            store: { [RESOURCE_ENERGY]: 50000, getFreeCapacity: () => 950000 }
          } as any
        ],
        bufferedEnergy: 50000
      });
      const ctrl = makeNode("ctrl:0015", "controller", "W1N1", 25, 10, {
        owned: true,
        link: { pos: { x: 23, y: 12, roomName: "W1N1" } } as any,
        controller: { ticksToDowngrade: 50000 } as any
      });
      const src = makeNode("src:0016", "source", "W1N1", 10, 10, {
        controllerNodeId: ctrl.id,
        sourceCapEt: 10,
        link: { pos: { x: 8, y: 9, roomName: "W1N1" } } as any,
        bufferedEnergy: srcBuffered
      });
      join(spawn, ctrl, 12, true);
      join(src, spawn, 14, true);
      join(src, ctrl, 16, false);

      const creeps = [
        makeCreep(`mine:${src.id}`, { work: 5, carry: 1, move: 3 }),
        makeCreep("haul:spawn:W1N1->spawn:W1N1", { carry: 6 }),
        makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 })
      ];

      return {
        tick: 1000,
        roomName: "W1N1",
        rooms: { W1N1: { rcl, energyAvailable: budget, energyCapacityAvailable: budget, creeps } },
        nodes: { [spawn.id]: spawn, [ctrl.id]: ctrl, [src.id]: src },
        sourceNodes: [src],
        miningRoomOf: { [src.id]: "W1N1" },
        controllerNodes: [ctrl],
        relayNodes: [],
        spawnNode: spawn,
        controllerNode: ctrl,
        hasStorage: true,
        built: { extension: rcl === 8 ? 60 : 50, link: 3, storage: 1, spawn: 2 },
        openSites: [],
        damagedRoads: [],
        raids: {},
        towers: [],
        unseen: [],
        occupiedPositions: new Set<number>(),
        obstaclePositions: new Set<number>(),
        containerPositions: new Set<number>(),
        roadPositions: new Set<number>()
      } as unknown as NodeGraph;
    };

    for (const [rcl, budget, buf] of [
      [7, 5600, 0],
      [7, 5600, 500],
      [8, 12900, 0],
      [8, 12900, 500]
    ]) {
      const plan = planRoom(makeGraph(rcl, budget, buf));
      const srcLink = plan.ops.find(o => o.kind === "link" && o.inputs.supply.at === "src:0016");
      const srcHaul = plan.ops.find(
        o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src:0016"
      );
      assert.isDefined(
        srcLink,
        `RCL${rcl} buf=${buf}: expected link:src:0016->spawn:W1N1 instead of ${srcHaul?.id ?? "none"}`
      );
      assert.isUndefined(srcHaul, `RCL${rcl} buf=${buf}: unexpected hauler ${srcHaul?.id} beside standing source link`);
    }
  });

  it("keeps a previously direct-ctrl remote source on ctrl across spawn-bill jitter with storage or active sites", () => {
    mockGame({ W1N2: FIND_EXIT_TOP });

    const makeGraph = (withSite: boolean, bankEnergy: number): NodeGraph => {
      const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
        spawns: [{ pos: { x: 25, y: 25 } } as any],
        stores: [
          {
            structureType: STRUCTURE_STORAGE,
            pos: { x: 24, y: 24 },
            store: { [RESOURCE_ENERGY]: bankEnergy, getFreeCapacity: () => 1000000 - bankEnergy }
          } as any
        ],
        bufferedEnergy: bankEnergy
      });
      const ctrl = makeNode("ctrl:0015", "controller", "W1N1", 25, 10, {
        owned: true,
        controller: { ticksToDowngrade: 50000 } as any
      });
      const northCtrl = makeNode("ctrl:W1N2", "controller", "W1N2", 25, 25, { owned: false, reservedUntil: 4800 });
      const srcs = [
        makeNode("src:h0", "source", "W1N1", 10, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
        makeNode("src:h1", "source", "W1N1", 40, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
        makeNode("src:h2", "source", "W1N1", 15, 35, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
        makeNode("src:001e", "source", "W1N2", 10, 40, { controllerNodeId: northCtrl.id, sourceCapEt: 10 })
      ];
      join(spawn, ctrl, 15, true);
      for (const s of srcs.slice(0, 3)) {
        join(s, spawn, 14, true);
        join(s, ctrl, 26, false);
      }
      join(srcs[3], spawn, 38, false);
      join(srcs[3], ctrl, 22, false);
      join(spawn, northCtrl, 42, false);

      const creeps = [makeCreep("fill:spawn:W1N1", { carry: 6, move: 6 })];
      for (const s of srcs.slice(0, 3)) {
        creeps.push(makeCreep(`mine:${s.id}`, { work: 5, move: 3 }));
        creeps.push(makeCreep(`roadHaul:${s.id}->${spawn.id}`, { carry: 6, move: 3 }));
      }
      creeps.push(makeCreep("mine:src:001e", { work: 5, move: 3 }));
      creeps.push(makeCreep(`haul:src:001e->${ctrl.id}`, { carry: 12, move: 12 }));

      return {
        tick: 12000,
        roomName: "W1N1",
        rooms: { W1N1: { rcl: 4, energyAvailable: 1300, energyCapacityAvailable: 1300, creeps } },
        nodes: toMap([spawn, ctrl, northCtrl, ...srcs], n => n.id),
        sourceNodes: srcs,
        miningRoomOf: ownerMap(srcs),
        controllerNodes: [ctrl, northCtrl],
        relayNodes: [],
        spawnNode: spawn,
        controllerNode: ctrl,
        hasStorage: true,
        built: { extension: 20, storage: 1, spawn: 1 },
        openSites: withSite
          ? [
              {
                id: "road1",
                structureType: STRUCTURE_ROAD,
                pos: { x: 20, y: 20, roomName: "W1N1" },
                progress: 0,
                progressTotal: 300
              } as any
            ]
          : [],
        damagedRoads: [],
        raids: {},
        towers: [],
        unseen: [],
        occupiedPositions: new Set<number>(),
        obstaclePositions: new Set<number>(),
        containerPositions: new Set<number>(),
        roadPositions: new Set<number>()
      } as unknown as NodeGraph;
    };

    const withPriorBill = (base: OpPlan, extraBillEt: number): OpPlan => ({
      ...base,
      ops: [
        ...base.ops,
        {
          id: "spawn:other",
          kind: "spawn",
          room: "W1N1",
          inputs: { forId: "other" },
          score: { gives: [], energyEt: extraBillEt, spawnPartsEt: 0.1, cpuPerBody: 0 },
          body: { work: 0, carry: 0, move: 0 },
          target: 1,
          priority: 100,
          replaceLead: 0
        } as any
      ]
    });

    const baseline: OpPlan = planRoom(makeGraph(false, 6000));
    const baseRoute = baseline.ops.find(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src:001e"
    );
    assert.equal(baseRoute?.inputs.toNodeId, "ctrl:0015", "expected src:001e to route to ctrl initially");

    const baseBill = baseline.ops.reduce((s, o) => (o.kind === "spawn" ? s + o.score.energyEt : s), 0);
    const withStorageJitter: OpPlan = planRoom(
      makeGraph(false, 6000),
      withPriorBill(baseline, Math.max(0, 32 - baseBill))
    );
    const storageRoute = withStorageJitter.ops.find(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "src:001e"
    );
    assert.equal(
      storageRoute?.inputs.toNodeId,
      "ctrl:0015",
      `storage bankedEt>=2 lost hysteresis and flipped src:001e from ctrl to ${storageRoute?.inputs.toNodeId ?? "none"}`
    );
  });

  it("preserves full single-sender spawnLink capacity when open and caps cramped ctrlLink rooms to adjacent drain", () => {
    const runSingleSender = (cramped: boolean): OpPlan => {
      (global as any).Game = {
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
            get: (x: number, y: number) => {
              if (x === 0 || x === 49 || y === 0 || y === 49) return 1;
              if (cramped && Math.max(Math.abs(x - 25), Math.abs(y - 12)) === 1) {
                return (x === 24 && y === 12) || (x === 26 && y === 12) ? 0 : 1;
              }
              return 0;
            }
          })
        }
      };

      const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
        link: { pos: { x: 27, y: 25, roomName: "W1N1" } } as any,
        post: { x: 26, y: 24 },
        spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 25, y: 27 } } as any],
        stores: [
          {
            structureType: STRUCTURE_STORAGE,
            pos: { x: 25, y: 23 },
            store: { [RESOURCE_ENERGY]: 100000, getFreeCapacity: () => 900000 }
          } as any
        ],
        bufferedEnergy: 100000
      });
      const ctrl = makeNode("ctrl:0015", "controller", "W1N1", 25, 10, {
        owned: true,
        link: { pos: { x: 25, y: 12, roomName: "W1N1" } } as any,
        controller: { ticksToDowngrade: 50000 } as any
      });
      const src = makeNode("src:h0", "source", "W1N1", 25, 40, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
      join(spawn, ctrl, 15, true);
      join(src, spawn, 15, true);
      join(src, ctrl, 30, false);

      const creeps = [
        makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }),
        makeCreep("haul:spawn:W1N1->spawn:W1N1", { carry: 6 }),
        makeCreep(`mine:${src.id}`, { work: 5, move: 3 }),
        makeCreep(`roadHaul:${src.id}->${spawn.id}`, { carry: 8, move: 4 }),
        ...Array.from({ length: 6 }, () => makeCreep(`upgrade:${ctrl.id}`, { work: 15, carry: 1, move: 1 }))
      ];

      return planRoom({
        tick: 1000,
        roomName: "W1N1",
        rooms: { W1N1: { rcl: 7, energyAvailable: 5600, energyCapacityAvailable: 5600, creeps } },
        nodes: toMap([spawn, ctrl, src], n => n.id),
        sourceNodes: [src],
        miningRoomOf: { [src.id]: "W1N1" },
        controllerNodes: [ctrl],
        relayNodes: [],
        spawnNode: spawn,
        controllerNode: ctrl,
        hasStorage: true,
        built: { extension: 50, link: 2, storage: 1, spawn: 2 },
        openSites: [],
        damagedRoads: [],
        raids: {},
        towers: [],
        unseen: [],
        occupiedPositions: new Set<number>(),
        obstaclePositions: new Set<number>(),
        containerPositions: new Set<number>(),
        roadPositions: new Set<number>()
      } as unknown as NodeGraph);
    };

    const openPlan = runSingleSender(false);
    const openLink = openPlan.ops.find(
      o => o.kind === "link" && o.inputs.supply.at === "spawn:W1N1" && o.inputs.toNodeId === "ctrl:0015"
    );
    assert.isDefined(openLink);
    assert.isAtLeast(
      openLink!.inputs.supply.rate,
      60,
      `open single-sender spawnLink throttled to ${openLink!.inputs.supply.rate.toFixed(1)} e/t`
    );

    const crampedPlan = runSingleSender(true);
    const crampedLink = crampedPlan.ops.find(
      o => o.kind === "link" && o.inputs.supply.at === "spawn:W1N1" && o.inputs.toNodeId === "ctrl:0015"
    );
    const crampedTopUp = crampedPlan.ops.find(
      o => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs.supply.at === "spawn:W1N1" && o.inputs.toNodeId === "ctrl:0015"
    );
    assert.isDefined(crampedLink);
    assert.isAtMost(
      crampedLink!.inputs.supply.rate,
      30 + 1e-6,
      `2-spot cramped ctrlLink allowed ${crampedLink!.inputs.supply.rate.toFixed(1)} e/t (> 30 e/t)`
    );
    assert.isDefined(crampedTopUp, "expected supplemental bridgeTopUp haul when ctrlLink is cramped to 2 spots");
  });
});

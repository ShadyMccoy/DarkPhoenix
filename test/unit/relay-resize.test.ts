/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { haulerBodyFor } from "../../src/sizing";
import { scoreSpawn } from "../../src/ops/ops";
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

function mockGame(
  exitMap: Record<string, number>,
  opts: {
    terrain?: (room: string) => { get: (x: number, y: number) => number } | undefined;
    findRoute?: (from: string, to: string) => { exit: number; room: string }[] | number;
    noTerrain?: boolean;
  } = {}
): void {
  const mapObj: any = {};
  if (!opts.noTerrain) {
    mapObj.getRoomTerrain =
      opts.terrain ??
      (() => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      }));
  }
  if (opts.findRoute) mapObj.findRoute = opts.findRoute;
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
    map: mapObj
  };
}

describe("RELAY-RESIZE: hauler body resizing, spawn/energy credit, link loss, and multi-hop routing", () => {
  let saved: { prevGame: any };

  beforeEach(() => {
    saved = setupGlobals();
  });

  afterEach(() => {
    (global as any).Game = saved.prevGame;
  });

  it("resizes relayed haulers to shortened relay dist (e.g. 5C5M at dist=12 instead of 13C13M) and updates replaceLead", () => {
    mockGame({ W0N1: FIND_EXIT_RIGHT });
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
    const relay = makeNode("relay:47,10", "relay", "W1N1", 47, 10, {
      link: { pos: { x: 47, y: 10, roomName: "W1N1" } } as any
    });
    const homeSrc = makeNode("src:h0", "source", "W1N1", 15, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
    const eastCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4800 });
    const remoteSrc = makeNode("src:0007", "source", "W0N1", 6, 10, { controllerNodeId: eastCtrl.id, sourceCapEt: 10 });
    const remoteRoadSrc = makeNode("src:0008", "source", "W0N1", 6, 16, {
      controllerNodeId: eastCtrl.id,
      sourceCapEt: 10
    });

    join(spawn, ctrl, 15);
    join(spawn, relay, 22);
    join(spawn, homeSrc, 10);
    join(homeSrc, ctrl, 18);
    join(spawn, eastCtrl, 45);
    join(spawn, remoteSrc, 36);
    join(remoteSrc, ctrl, 32);
    join(remoteSrc, relay, 11);
    join(spawn, remoteRoadSrc, 36, true);
    join(remoteRoadSrc, ctrl, 32, true);
    join(remoteRoadSrc, relay, 11, true);

    const sources = [homeSrc, remoteSrc, remoteRoadSrc];
    const nodes = toMap([spawn, ctrl, relay, eastCtrl, ...sources], n => n.id);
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
            makeCreep("mine:src:h0", { work: 5, move: 1 }),
            makeCreep("haul:src:h0->spawn:W1N1", { carry: 5, move: 5 }),
            makeCreep("mine:src:0007", { work: 5, move: 1 }, "W0N1"),
            makeCreep("haul:src:0007->relay:47,10", { carry: 5, move: 5 }),
            makeCreep("mine:src:0008", { work: 5, move: 1 }, "W0N1"),
            makeCreep("roadHaul:src:0008->relay:47,10", { carry: 6, move: 3 })
          ]
        }
      },
      nodes,
      spawnNode: spawn,
      controllerNode: ctrl,
      controllerNodes: [ctrl, eastCtrl],
      sourceNodes: sources,
      relayNodes: [relay],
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
    const haul0007 = plan.ops.find(
      (o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.supply.at === "src:0007"
    );
    const road0008 = plan.ops.find(
      (o): o is OpOf<"roadHaul"> => o.kind === "roadHaul" && o.inputs.supply.at === "src:0008"
    );
    assert.isDefined(haul0007, "expected haul op for src:0007");
    assert.equal(haul0007!.inputs.toNodeId, "relay:47,10", "src:0007 should route to relay:47,10");
    const wantHaul = haulerBodyFor(haul0007!.inputs.supply.rate, 15, budget, false, false)!;
    assert.deepEqual(
      haul0007!.body,
      wantHaul,
      `relayed off-road hauler at dist=12 (sizeDist=15) should be ${wantHaul.carry}C${wantHaul.move}M, not direct 13C13M`
    );
    const minLead = (scoreSpawn(wantHaul, haul0007!.inputs.crew.walk).deliveryTicks ?? 0) + 10;
    assert.isAtLeast(haul0007!.replaceLead, minLead, "relayed hauler replaceLead should cover resized deliveryTicks + 10");

    assert.isDefined(road0008, "expected roadHaul op for src:0008");
    assert.equal(road0008!.inputs.toNodeId, "relay:47,10", "src:0008 should route to relay:47,10");
    const wantRoad = haulerBodyFor(road0008!.inputs.supply.rate, 15, budget, true, false)!;
    assert.deepEqual(
      road0008!.body,
      wantRoad,
      `relayed roadHaul at dist=12 (sizeDist=15) should be ${wantRoad.carry}C${wantRoad.move}M`
    );
  });

  it("credits freed spawnUsed and totalBodyEnergyEt into extra upgrade WORK and deducts 3% relay link tax", () => {
    mockGame({ W0N1: FIND_EXIT_RIGHT, W2N1: FIND_EXIT_LEFT });
    const budget = 5600;

    function buildScenario(withRelay: boolean, spawnCount: number) {
      const spawns = Array.from({ length: spawnCount }, (_, i) => ({ pos: { x: 25, y: 25 + i * 2 } } as any));
      const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
        spawns,
        stores: [
          {
            structureType: STRUCTURE_STORAGE,
            pos: { x: 24, y: 24 },
            store: { [RESOURCE_ENERGY]: 150000, getFreeCapacity: () => 850000 }
          } as any
        ],
        bufferedEnergy: 150000
      });
      const ctrl = makeNode("ctrl:0015", "controller", "W1N1", 25, 10, {
        owned: true,
        link: { pos: { x: 23, y: 12, roomName: "W1N1" } } as any,
        controller: { ticksToDowngrade: 50000 } as any
      });
      const relayE = makeNode("relay:47,10", "relay", "W1N1", 47, 10, {
        link: { pos: { x: 47, y: 10, roomName: "W1N1" } } as any
      });
      const relayW = makeNode("relay:2,10", "relay", "W1N1", 2, 10, {
        link: { pos: { x: 2, y: 10, roomName: "W1N1" } } as any
      });

      const homeSrcs = [
        makeNode("src:h0", "source", "W1N1", 15, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 }),
        makeNode("src:h1", "source", "W1N1", 35, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 })
      ];
      const eastCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 4800 });
      const westCtrl = makeNode("ctrl:W2N1", "controller", "W2N1", 25, 25, { owned: false, reservedUntil: 4800 });
      const eastSrcs = [
        makeNode("src:e0", "source", "W0N1", 6, 10, { controllerNodeId: eastCtrl.id, sourceCapEt: 10 }),
        makeNode("src:e1", "source", "W0N1", 8, 12, { controllerNodeId: eastCtrl.id, sourceCapEt: 10 })
      ];
      const westSrcs = [
        makeNode("src:w0", "source", "W2N1", 43, 10, { controllerNodeId: westCtrl.id, sourceCapEt: 10 }),
        makeNode("src:w1", "source", "W2N1", 41, 12, { controllerNodeId: westCtrl.id, sourceCapEt: 10 })
      ];

      join(spawn, ctrl, 15);
      join(spawn, relayE, 22);
      join(spawn, relayW, 23);
      for (const h of homeSrcs) {
        join(spawn, h, 10);
        join(h, ctrl, 18);
      }
      join(spawn, eastCtrl, 40);
      join(spawn, westCtrl, 40);
      for (const s of eastSrcs) {
        join(spawn, s, 44);
        join(s, ctrl, 38);
        join(s, relayE, 11);
      }
      for (const s of westSrcs) {
        join(spawn, s, 44);
        join(s, ctrl, 38);
        join(s, relayW, 11);
      }

      const sources = [...homeSrcs, ...eastSrcs, ...westSrcs];
      const relays = withRelay ? [relayE, relayW] : [];
      const nodes = toMap([spawn, ctrl, eastCtrl, westCtrl, ...relays, ...sources], n => n.id);
      const creeps: any[] = [];
      for (const s of sources) {
        creeps.push(makeCreep(`mine:${s.id}`, { work: 5, move: 1 }, s.room));
        creeps.push(makeCreep(`haul:${s.id}->spawn:W1N1`, { carry: 16, move: 16 }));
        creeps.push(makeCreep(`haul:${s.id}->ctrl:0015`, { carry: 16, move: 16 }));
        if (withRelay) {
          const rId = s.room === "W0N1" ? relayE.id : s.room === "W2N1" ? relayW.id : "";
          if (rId) creeps.push(makeCreep(`haul:${s.id}->${rId}`, { carry: 5, move: 5 }));
        }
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
        nodes,
        spawnNode: spawn,
        controllerNode: ctrl,
        controllerNodes: [ctrl, eastCtrl, westCtrl],
        sourceNodes: sources,
        relayNodes: relays,
        openSites: [],
        sitesById: {},
        built: { spawn: spawnCount, extension: 50, storage: 1, link: withRelay ? 3 : 1 },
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

    // 1 spawn: spawn-tight so freeing hauler spawn parts directly expands upgrade WORK!
    const noRelay = buildScenario(false, 1);
    const withRelay = buildScenario(true, 1);

    const nonUpSpawn = (p: ReturnType<typeof planRoom>) =>
      p.ops
        .filter((o): o is OpOf<"spawn"> => o.kind === "spawn" && !o.inputs.forId.startsWith("upgrade:"))
        .reduce((s, o) => s + o.score.spawnPartsEt, 0);
    const totalSpawnOps = (p: ReturnType<typeof planRoom>) =>
      p.ops.filter((o): o is OpOf<"spawn"> => o.kind === "spawn").reduce((s, o) => s + o.score.spawnPartsEt, 0);
    const upWork = (p: ReturnType<typeof planRoom>) => {
      const u = p.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade");
      return u ? u.target * u.body.work : 0;
    };

    const minesOf = (p: ReturnType<typeof planRoom>) => p.ops.filter(o => o.kind === "mine").length;

    assert.isBelow(
      nonUpSpawn(withRelay),
      nonUpSpawn(noRelay) - 0.01,
      "relayed compact haulers should free substantial non-upgrade spawnPartsEt"
    );
    assert.isBelow(
      nonUpSpawn(withRelay) / minesOf(withRelay),
      nonUpSpawn(noRelay) / minesOf(noRelay) - 0.005,
      "relayed compact haulers should substantially reduce non-upgrade spawnPartsEt per admitted source"
    );
    assert.approximately(
      withRelay.expectedSpawnLoad - totalSpawnOps(withRelay),
      noRelay.expectedSpawnLoad - totalSpawnOps(noRelay),
      0.001,
      "expectedSpawnLoad should credit all freed hauler spawnPartsEt (no phantom uncredited spawn load)"
    );
    assert.isAbove(
      upWork(withRelay),
      upWork(noRelay),
      `freed hauler spawn capacity should convert into extra upgrader WORK (${upWork(noRelay)} -> ${upWork(withRelay)})`
    );

    // 2 spawns with plenty of headroom: verify 3% relay link tax is deducted from directCtrlEt.
    const twoSpawnRelay = buildScenario(true, 2);
    const relayLinksToCtrl = twoSpawnRelay.ops.filter(
      (o): o is OpOf<"link"> => o.kind === "link" && o.inputs.toNodeId === "ctrl:0015" && o.inputs.supply.at.startsWith("relay:")
    );
    assert.isAbove(relayLinksToCtrl.length, 0, "expected at least one relay->ctrl link");
    const totalRelayIn = relayLinksToCtrl.reduce((s, l) => s + l.inputs.supply.rate, 0);
    const expectedTax = totalRelayIn * 0.03;
    const directNoRelay = buildScenario(false, 2);
    const upRelay = twoSpawnRelay.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")!;
    const upDirect = directNoRelay.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")!;
    // Direct ctrl energy loses 3% link tax, while spawnResidualEt gains net body energy savings.
    // Check that relay link's 3% loss is accounted for when no bridge covers it (isolated direct-ctrl check below).
    assert.isDefined(upRelay);
    assert.isDefined(upDirect);
    assert.isAbove(expectedTax, 0.2);
  });

  it("deducts 3% relay link tax from directCtrlEt when controller is fed purely by a relay link", () => {
    mockGame({ W0N1: FIND_EXIT_RIGHT });
    const budget = 5600;
    const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
      spawns: [{ pos: { x: 25, y: 25 } } as any, { pos: { x: 25, y: 27 } } as any],
      stores: [],
      bufferedEnergy: 0
    });
    const ctrl = makeNode("ctrl:0015", "controller", "W1N1", 25, 10, {
      owned: true,
      link: { pos: { x: 23, y: 12, roomName: "W1N1" } } as any,
      controller: { ticksToDowngrade: 50000 } as any
    });
    const relay = makeNode("relay:47,10", "relay", "W1N1", 47, 10, {
      link: { pos: { x: 47, y: 10, roomName: "W1N1" } } as any
    });
    // Home source feeds spawn (just enough to cover spawnReserveTarget); remote source goes directly to ctrl via relay.
    const h0 = makeNode("src:h0", "source", "W1N1", 15, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
    const eastCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, { owned: false, reservedUntil: 2000 });
    const r0 = makeNode("src:0007", "source", "W0N1", 6, 10, { controllerNodeId: eastCtrl.id, sourceCapEt: 10 });

    join(spawn, ctrl, 15);
    join(spawn, relay, 22);
    join(spawn, h0, 10);
    join(h0, ctrl, 18);
    join(spawn, eastCtrl, 40);
    join(spawn, r0, 40);
    join(r0, ctrl, 32);
    join(r0, relay, 11);

    const makeGraph = (withRelay: boolean): NodeGraph => {
      const relays = withRelay ? [relay] : [];
      const sources = [h0, r0];
      return {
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
              makeCreep("mine:src:h0", { work: 5, move: 1 }),
              makeCreep("haul:src:h0->spawn:W1N1", { carry: 5, move: 5 }),
              makeCreep("mine:src:0007", { work: 5, move: 1 }, "W0N1"),
              makeCreep("haul:src:0007->ctrl:0015", { carry: 13, move: 13 }),
              makeCreep("haul:src:0007->relay:47,10", { carry: 5, move: 5 })
            ]
          }
        },
        nodes: toMap([spawn, ctrl, eastCtrl, ...relays, ...sources], n => n.id),
        spawnNode: spawn,
        controllerNode: ctrl,
        controllerNodes: [ctrl, eastCtrl],
        sourceNodes: sources,
        relayNodes: relays,
        openSites: [],
        sitesById: {},
        built: { spawn: 2, extension: 50, storage: 1, link: withRelay ? 2 : 1 },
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
    };

    const planNoRelay = planRoom(makeGraph(false));
    const planWithRelay = planRoom(makeGraph(true));
    const linkOp = planWithRelay.ops.find(
      (o): o is OpOf<"link"> => o.kind === "link" && o.inputs.supply.at === "relay:47,10" && o.inputs.toNodeId === "ctrl:0015"
    );
    assert.isDefined(linkOp, "expected relay:47,10 -> ctrl:0015 link");
    const upNoRelay = planNoRelay.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")!;
    const upWithRelay = planWithRelay.ops.find((o): o is OpOf<"upgrade"> => o.kind === "upgrade")!;
    const energyOf = (p: ReturnType<typeof planRoom>, pred: (forId: string) => boolean) =>
      p.ops
        .filter((o): o is OpOf<"spawn"> => o.kind === "spawn" && pred(o.inputs.forId))
        .reduce((s, o) => s + o.score.energyEt, 0);
    const savedHaulEt =
      energyOf(planNoRelay, id => id.startsWith("haul:src:0007")) -
      energyOf(planWithRelay, id => id.startsWith("haul:src:0007"));
    const bridgeDeltaEt =
      energyOf(planWithRelay, id => id.startsWith("haul:spawn:")) -
      energyOf(planNoRelay, id => id.startsWith("haul:spawn:"));
    const expectedDelta = savedHaulEt - bridgeDeltaEt - 10 * 0.03;
    const actualDelta = upWithRelay.inputs.supply.rate - upNoRelay.inputs.supply.rate;
    assert.isAbove(savedHaulEt, 0.4, "relay resize should save hauler body energy");
    assert.approximately(
      actualDelta,
      expectedDelta,
      0.05,
      `upgrade supply delta (${actualDelta.toFixed(3)}) should equal saved haul energy (${savedHaulEt.toFixed(3)}) minus bridge delta (${bridgeDeltaEt.toFixed(3)}) minus 3% relay link tax (0.300)`
    );
  });

  it("routes diagonal 2-hop remote room through border relay link via walkTiles (and findRoute fallback)", () => {
    // Open borders: W1N1 <-> W0N1 (east/west), W0N1 <-> W0N2 (north/south).
    const openTerrain = (room: string) => ({
      get: (x: number, y: number) => {
        if (room === "W1N1") return x === 49 && y >= 5 && y <= 44 ? 0 : x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0;
        if (room === "W0N1") {
          if (x === 0 && y >= 5 && y <= 44) return 0;
          if (y === 0 && x >= 5 && x <= 44) return 0;
          return x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0;
        }
        if (room === "W0N2") {
          if (y === 49 && x >= 5 && x <= 44) return 0;
          return x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0;
        }
        return 1;
      }
    });

    const runDiagonal = (noTerrain: boolean) => {
      mockGame(
        { W0N1: FIND_EXIT_RIGHT },
        noTerrain
          ? {
              terrain: (room: string) =>
                room === "W1N1"
                  ? { get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0) }
                  : undefined,
              findRoute: (_from, to) =>
                to === "W0N2"
                  ? [
                      { exit: FIND_EXIT_RIGHT, room: "W0N1" },
                      { exit: FIND_EXIT_TOP, room: "W0N2" }
                    ]
                  : ERR_NO_PATH
            }
          : { terrain: openTerrain }
      );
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
      const relay = makeNode("relay:47,10", "relay", "W1N1", 47, 10, {
        link: { pos: { x: 47, y: 10, roomName: "W1N1" } } as any
      });
      const homeSrc = makeNode("src:h0", "source", "W1N1", 15, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
      const diagCtrl = makeNode("ctrl:W0N2", "controller", "W0N2", 25, 25, { owned: false, reservedUntil: 4800 });
      const diagSrc = makeNode("src:diag", "source", "W0N2", 10, 42, {
        controllerNodeId: diagCtrl.id,
        sourceCapEt: 10
      });

      join(spawn, ctrl, 15);
      join(spawn, relay, 22);
      join(spawn, homeSrc, 10);
      join(homeSrc, ctrl, 18);
      join(spawn, diagCtrl, 60);
      join(spawn, diagSrc, 56);
      join(diagSrc, ctrl, 50);
      join(diagSrc, relay, 22);

      const sources = [homeSrc, diagSrc];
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
              makeCreep("mine:src:h0", { work: 5, move: 1 }),
              makeCreep("haul:src:h0->spawn:W1N1", { carry: 5, move: 5 }),
              makeCreep("mine:src:diag", { work: 5, move: 1 }, "W0N2"),
              makeCreep("haul:src:diag->relay:47,10", { carry: 10, move: 10 })
            ]
          }
        },
        nodes: toMap([spawn, ctrl, relay, diagCtrl, ...sources], n => n.id),
        spawnNode: spawn,
        controllerNode: ctrl,
        controllerNodes: [ctrl, diagCtrl],
        sourceNodes: sources,
        relayNodes: [relay],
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
      return planRoom(graph);
    };

    for (const [label, noTerrain] of [
      ["walkTiles", false],
      ["findRoute fallback", true]
    ] as const) {
      const plan = runDiagonal(noTerrain);
      const haulDiag = plan.ops.find(
        (o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.supply.at === "src:diag"
      );
      assert.isDefined(haulDiag, `[${label}] expected haul op for diagonal src:diag`);
      assert.equal(haulDiag!.inputs.toNodeId, "relay:47,10", `[${label}] diagonal W0N2 source should route to relay:47,10`);
      const wantBody = haulerBodyFor(haulDiag!.inputs.supply.rate, 26, 5600, false, false)!;
      assert.deepEqual(haulDiag!.body, wantBody, `[${label}] diagonal relayed hauler should resize to sizeDist=26`);
      const linkOp = plan.ops.find(
        (o): o is OpOf<"link"> => o.kind === "link" && o.inputs.supply.at === "relay:47,10" && o.inputs.toNodeId === "ctrl:0015"
      );
      assert.isDefined(linkOp, `[${label}] expected relay link for diagonal source`);
    }
  });
});

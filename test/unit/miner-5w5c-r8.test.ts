/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BODY_PART_LIMIT, SOURCE_RATE, bodyCost, partCount } from "../../src/primitives";
import { carryingMinerBody } from "../../src/sizing";
import { planRoom } from "../../src/ops/planner";
import { runHauling, runSourceMining } from "../../src/ops/ops";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, MOVE, OK, RESOURCE_ENERGY, STRUCTURE_STORAGE, WORK } = constants;

function setupGlobals(): { prevGame: any } {
  const g = global as any;
  Object.assign(g, constants);
  return { prevGame: g.Game };
}

function makeRoom(areaCreeps: any[] = []): any {
  return {
    name: "W1N1",
    lookForAt: () => [],
    lookForAtArea: () => areaCreeps.map(creep => ({ creep }))
  };
}

function makeCreep(opts: {
  name: string;
  job: string;
  x: number;
  y: number;
  work: number;
  carry: number;
  move: number;
  energy: number;
  ttl?: number;
  room?: any;
  arrived?: boolean;
}): { creep: any; transfers: any[]; drops: number; harvests: number; moves: any[] } {
  const transfers: any[] = [];
  const moves: any[] = [];
  let drops = 0;
  let harvests = 0;
  const capacity = opts.carry * 50;
  const room = opts.room ?? makeRoom();
  const creep: any = {
    id: opts.name,
    name: opts.name,
    my: true,
    spawning: false,
    fatigue: 0,
    ticksToLive: opts.ttl ?? 1400,
    pos: { x: opts.x, y: opts.y, roomName: "W1N1" },
    room,
    memory: { job: opts.job, arrived: opts.arrived ?? true },
    store: {
      [RESOURCE_ENERGY]: opts.energy,
      getFreeCapacity: () => Math.max(0, capacity - opts.energy),
      getCapacity: () => capacity
    },
    getActiveBodyparts: (type: string) =>
      type === WORK ? opts.work : type === CARRY ? opts.carry : type === MOVE ? opts.move : 0,
    transfer: (target: any, resource: string) => {
      transfers.push({ target, resource });
      return OK;
    },
    drop: () => {
      drops++;
      return OK;
    },
    harvest: () => {
      harvests++;
      return OK;
    },
    moveTo: (target: any) => {
      moves.push(target);
      return OK;
    }
  };
  return { creep, transfers, drops, harvests, moves };
}

function makeSourceNode(room: any): WorldNode {
  return {
    id: "src:s1",
    kind: "source",
    room: "W1N1",
    x: 20,
    y: 20,
    spots: 2,
    edges: {},
    bufferedEnergy: 0,
    piles: [],
    stores: [],
    source: { id: "s1", energy: 3000, pos: { x: 20, y: 20, roomName: "W1N1" } } as any
  };
}

function makeSpawnNode(): WorldNode {
  return {
    id: "spawn:W1N1",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    spots: 4,
    edges: {},
    bufferedEnergy: 0,
    piles: [],
    stores: []
  };
}

describe("MINER-5W5C-R8", () => {
  let prevGame: any;
  let prevRoomPos: any;

  beforeEach(() => {
    prevGame = setupGlobals().prevGame;
    prevRoomPos = (global as any).RoomPosition;
    (global as any).RoomPosition = class {
      public x: number;
      public y: number;
      public roomName: string;
      public constructor(x: number, y: number, roomName: string) {
        this.x = x;
        this.y = y;
        this.roomName = roomName;
      }
    };
    (global as any).Game = {
      time: 1000,
      cpu: { getUsed: () => 0 },
      map: {
        getRoomTerrain: () => ({ get: () => 0 })
      }
    };
  });

  afterEach(() => {
    (global as any).Game = prevGame;
    (global as any).RoomPosition = prevRoomPos;
  });

  it("carryingMinerBody supports carryParts = 5 as 5W5C1M while keeping default 1C", () => {
    const def = carryingMinerBody(12900);
    assert.deepEqual(def, { work: 5, carry: 1, move: 1 });
    assert.equal(bodyCost(def!), 600);

    const fiveC = carryingMinerBody(12900, SOURCE_RATE, 5);
    assert.deepEqual(fiveC, { work: 5, carry: 5, move: 1 });
    assert.equal(bodyCost(fiveC!), 800);
    assert.isAtMost(partCount(fiveC!), BODY_PART_LIMIT);

    assert.isNull(carryingMinerBody(399, SOURCE_RATE, 5));
    assert.deepEqual(carryingMinerBody(400, SOURCE_RATE, 5), { work: 1, carry: 5, move: 1 });
    assert.isNull(carryingMinerBody(10000, SOURCE_RATE, 50));
  });

  it("bulk handoff applies strictly to carryParts > 1 and preserves 1C behavior", () => {
    const room = makeRoom();
    const srcNode = makeSourceNode(room);

    const runCase = (opts: {
      minerCarry: number;
      minerEnergy: number;
      minerTtl?: number;
      haulerEnergy: number;
      haulerCarry?: number;
      haulerTtl?: number;
    }) => {
      const m = makeCreep({
        name: "m1",
        job: `mine:${srcNode.id}`,
        x: 21,
        y: 20,
        work: 5,
        carry: opts.minerCarry,
        move: 1,
        energy: opts.minerEnergy,
        ttl: opts.minerTtl,
        room
      });
      const h = makeCreep({
        name: "h1",
        job: `haul:${srcNode.id}->spawn:W1N1`,
        x: 22,
        y: 20,
        work: 0,
        carry: opts.haulerCarry ?? 10,
        move: opts.haulerCarry ?? 10,
        energy: opts.haulerEnergy,
        ttl: opts.haulerTtl,
        room
      });
      runSourceMining(srcNode, m.creep, [m.creep, h.creep], []);
      return m.transfers.length;
    };

    assert.equal(runCase({ minerCarry: 5, minerEnergy: 150, haulerEnergy: 0 }), 0, "holds partial load");
    assert.equal(runCase({ minerCarry: 5, minerEnergy: 240, haulerEnergy: 0 }), 1, "transfers nearFull");
    assert.equal(
      runCase({ minerCarry: 5, minerEnergy: 150, haulerCarry: 10, haulerEnergy: 350 }),
      1,
      "transfers when carried >= takerFree"
    );
    assert.equal(runCase({ minerCarry: 5, minerEnergy: 100, minerTtl: 2, haulerEnergy: 0 }), 1, "transfers when dying");
    assert.equal(
      runCase({ minerCarry: 5, minerEnergy: 100, haulerEnergy: 0, haulerTtl: 150 }),
      1,
      "transfers when takerTtl <= 150"
    );

    assert.equal(
      runCase({ minerCarry: 1, minerEnergy: 30, minerTtl: 2, haulerEnergy: 0, haulerTtl: 100 }),
      0,
      "1C miner must NOT trigger bulk handoff before nearFull"
    );
    assert.equal(
      runCase({ minerCarry: 1, minerEnergy: 40, haulerEnergy: 0 }),
      1,
      "1C miner still transfers when nearFull"
    );
  });

  it("hauler steps beside a CARRY > 1 miner when source has no pile yet, but not a 1C miner", () => {
    const fiveC = makeCreep({
      name: "m5",
      job: "mine:src:s1",
      x: 21,
      y: 20,
      work: 5,
      carry: 5,
      move: 1,
      energy: 100
    });
    const room5 = makeRoom([fiveC.creep]);
    const src5 = makeSourceNode(room5);
    const hauler5 = makeCreep({
      name: "h5",
      job: "haul:src:s1->spawn:W1N1",
      x: 23,
      y: 20,
      work: 0,
      carry: 10,
      move: 10,
      energy: 0,
      room: room5
    });
    runHauling(src5, makeSpawnNode(), hauler5.creep);
    assert.equal(hauler5.moves.length, 1);
    assert.equal(hauler5.moves[0], fiveC.creep, "steps directly toward CARRY > 1 miner");

    const oneC = makeCreep({
      name: "m1",
      job: "mine:src:s1",
      x: 21,
      y: 20,
      work: 5,
      carry: 1,
      move: 1,
      energy: 20
    });
    const room1 = makeRoom([oneC.creep]);
    const src1 = makeSourceNode(room1);
    const hauler1 = makeCreep({
      name: "h1",
      job: "haul:src:s1->spawn:W1N1",
      x: 22,
      y: 20,
      work: 0,
      carry: 10,
      move: 10,
      energy: 0,
      room: room1
    });
    runHauling(src1, makeSpawnNode(), hauler1.creep);
    assert.equal(hauler1.moves.length, 0, "1C miner keeps default range-2 fallback");

    let areaCalls = 0;
    const farRoom: any = {
      name: "W1N1",
      lookForAt: () => [],
      lookForAtArea: () => {
        areaCalls++;
        return [{ creep: fiveC.creep }];
      }
    };
    const farHauler = makeCreep({
      name: "hfar",
      job: "haul:src:s1->spawn:W1N1",
      x: 25,
      y: 20,
      work: 0,
      carry: 10,
      move: 10,
      energy: 0,
      room: farRoom
    });
    runHauling(src5, makeSpawnNode(), farHauler.creep);
    assert.equal(areaCalls, 0, "must not call lookForAtArea when range > 4");
  });

  it("planner gates 5W5C1M on spawnCount >= 3 at RCL8 with budget >= 10000", () => {
    const planWithSpawns = (spawnCount: number) => {
      const spawns = Array.from({ length: spawnCount }, (_, i) => ({ pos: { x: 25 - i * 2, y: 25 } } as any));
      const spawn: WorldNode = {
        ...makeSpawnNode(),
        spawns,
        stores: [
          {
            structureType: STRUCTURE_STORAGE,
            pos: { x: 24, y: 24 },
            store: { [RESOURCE_ENERGY]: 50000, getFreeCapacity: () => 950000 }
          } as any
        ],
        bufferedEnergy: 50000
      };
      const ctrl: WorldNode = {
        id: "ctrl:W1N1",
        kind: "controller",
        room: "W1N1",
        x: 25,
        y: 10,
        spots: 3,
        edges: {},
        bufferedEnergy: 0,
        owned: true,
        controller: { ticksToDowngrade: 150000 } as any
      };
      const src: WorldNode = {
        ...makeSourceNode(makeRoom()),
        controllerNodeId: ctrl.id,
        sourceCapEt: 10
      };
      const join = (a: WorldNode, b: WorldNode, dist: number) => {
        a.edges[b.id] = { to: b.id, dist, steps: dist, roaded: false, swampTiles: 0 };
        b.edges[a.id] = { to: a.id, dist, steps: dist, roaded: false, swampTiles: 0 };
      };
      join(spawn, src, 12);
      join(spawn, ctrl, 15);
      join(src, ctrl, 15);

      const graph: NodeGraph = {
        tick: 1000,
        roomName: "W1N1",
        raids: {},
        hostiles: {},
        towers: [],
        unseen: [],
        miningRoomOf: { [src.id]: "W1N1" },
        rooms: {
          W1N1: {
            rcl: 8,
            rclProgress: 0,
            rclProgressTotal: 0,
            energyAvailable: 12900,
            energyCapacityAvailable: 12900,
            creeps: []
          }
        },
        nodes: { [spawn.id]: spawn, [ctrl.id]: ctrl, [src.id]: src },
        spawnNode: spawn,
        controllerNode: ctrl,
        controllerNodes: [ctrl],
        sourceNodes: [src],
        relayNodes: [],
        openSites: [],
        sitesById: {},
        built: { spawn: spawnCount, extension: 60, storage: 1 },
        hasStorage: true,
        containerPositions: new Set(),
        labPositions: [],
        occupiedPositions: new Set(),
        obstaclePositions: new Set(),
        roadPositions: new Set(),
        damagedRoads: []
      };
      return planRoom(graph).ops.find(o => o.kind === "mine");
    };

    const twoSpawns = planWithSpawns(2);
    assert.isDefined(twoSpawns);
    assert.deepEqual((twoSpawns as any).inputs.crew.body, { work: 5, carry: 1, move: 1 });

    const threeSpawns = planWithSpawns(3);
    assert.isDefined(threeSpawns);
    assert.deepEqual((threeSpawns as any).inputs.crew.body, { work: 5, carry: 5, move: 1 });
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BUILD_POWER, HARVEST_POWER, loadedTripTicks } from "../../src/primitives";
import { runBuilding } from "../../src/ops/defs/build";
import { haulRun } from "../../src/ops/defs/haul";
import { runSourceMining } from "../../src/ops/defs/mine";
import { roadHaulOp } from "../../src/ops/defs/roadHaul";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";

const posAt = (x: number, y: number, roomName = ROOM): any => ({
  x,
  y,
  roomName,
  getRangeTo: (a: any, b?: number) =>
    Math.max(Math.abs(x - (typeof a === "number" ? a : a.x)), Math.abs(y - (typeof a === "number" ? b! : a.y))),
  inRangeTo: (a: any, r: number) => Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= r,
  isNearTo: (a: any) => Math.max(Math.abs(x - (a.pos ? a.pos.x : a.x)), Math.abs(y - (a.pos ? a.pos.y : a.y))) <= 1,
  getDirectionTo: (a: any) => {
    const tx = a.pos ? a.pos.x : a.x;
    const ty = a.pos ? a.pos.y : a.y;
    const dx = Math.sign(tx - x);
    const dy = Math.sign(ty - y);
    if (dx === 0 && dy === -1) return C.TOP;
    if (dx === 1 && dy === -1) return C.TOP_RIGHT;
    if (dx === 1 && dy === 0) return C.RIGHT;
    if (dx === 1 && dy === 1) return C.BOTTOM_RIGHT;
    if (dx === 0 && dy === 1) return C.BOTTOM;
    if (dx === -1 && dy === 1) return C.BOTTOM_LEFT;
    if (dx === -1 && dy === 0) return C.LEFT;
    if (dx === -1 && dy === -1) return C.TOP_LEFT;
    return 0;
  }
});

const parts = (type: string, count: number, boost?: string, hits = 100): any[] =>
  Array.from({ length: count }, () => ({ type, hits, ...(boost ? { boost } : {}) }));

const makeRoom = (name = ROOM): any => ({
  name,
  lookForAt: () => [],
  lookForAtArea: () => [],
  getTerrain: () => ({ get: () => 0 }),
  find: () => []
});

const makeCreep = (
  id: string,
  x: number,
  y: number,
  body: any[],
  opts: {
    energy?: number;
    capacity?: number;
    ttl?: number;
    fatigue?: number;
    memory?: Record<string, any>;
    room?: any;
    onMove?: (dir: any) => number;
    onMoveTo?: (...args: any[]) => void;
    onHarvest?: () => number;
    onBuild?: () => number;
    onTransfer?: () => number;
    onWithdraw?: () => number;
    onPickup?: () => number;
  } = {}
): any => {
  const energy = opts.energy ?? 0;
  const capacity = opts.capacity ?? 200;
  const room = opts.room ?? makeRoom(ROOM);
  return {
    id,
    name: id,
    my: true,
    spawning: false,
    ticksToLive: opts.ttl ?? 1000,
    fatigue: opts.fatigue ?? 0,
    memory: opts.memory ?? {},
    pos: posAt(x, y, room.name),
    room,
    body,
    store: {
      energy,
      getFreeCapacity: () => Math.max(0, capacity - energy),
      getCapacity: () => capacity,
      getUsedCapacity: () => energy
    },
    getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
    move: (dir: any) => (opts.onMove ? opts.onMove(dir) : C.OK),
    moveTo: (...args: any[]) => {
      opts.onMoveTo?.(...args);
      return C.OK;
    },
    harvest: () => (opts.onHarvest ? opts.onHarvest() : C.OK),
    build: () => (opts.onBuild ? opts.onBuild() : C.OK),
    transfer: () => (opts.onTransfer ? opts.onTransfer() : C.OK),
    withdraw: () => (opts.onWithdraw ? opts.onWithdraw() : C.OK),
    pickup: () => (opts.onPickup ? opts.onPickup() : C.OK),
    drop: () => C.OK
  };
};

describe("boost runtime parity", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const constantKeys = Object.keys(C);

  before(() => {
    for (const k of constantKeys) saved[k] = g[k];
    saved.Game = g.Game;
    saved.RoomPosition = g.RoomPosition;
  });

  beforeEach(() => {
    Object.assign(g, C);
    g.RoomPosition = class {
      constructor(public x: number, public y: number, public roomName: string) {}
    };
    g.Game = {
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {},
      map: { getRoomTerrain: () => ({ get: () => 0 }), findRoute: () => [] }
    };
  });

  afterEach(() => {
    for (const k of constantKeys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
    if (saved.Game === undefined) delete g.Game;
    else g.Game = saved.Game;
    if (saved.RoomPosition === undefined) delete g.RoomPosition;
    else g.RoomPosition = saved.RoomPosition;
  });

  describe("haulRun MOVE boosts (ZO / ZHO2 / XZHO2)", () => {
    const makeGraph = (fromX = 10, toX = 31): any => {
      const from = {
        id: "src1",
        kind: "source",
        room: ROOM,
        x: fromX,
        y: 10,
        edges: {},
        spots: 1,
        live: true,
        bufferedEnergy: 1000,
        piles: [{ id: "p1", pos: posAt(fromX, 10), amount: 1000 }]
      };
      const to = {
        id: "hub",
        kind: "spawn",
        room: ROOM,
        x: toX,
        y: 10,
        edges: {},
        spots: 1,
        live: true,
        bufferedEnergy: 0,
        stores: []
      };
      return {
        roomName: ROOM,
        rooms: { [ROOM]: { creeps: [] } },
        nodes: { src1: from, hub: to },
        spawnNode: to,
        controllerNode: null,
        labNode: null
      };
    };

    const haulInput = (dist = 21): any => ({
      supply: { good: "energy", at: "src1", rate: 10 },
      toNodeId: "hub",
      dist
    });

    it("keeps ZO / ZHO2 / XZHO2 haulers active when boosted TTL covers loadedTicks and retires when it does not", () => {
      const cases = [
        { boost: "ZO", carry: 2, move: 1, mult: 2, roaded: false, tiles: 0 },
        { boost: "ZHO2", carry: 3, move: 1, mult: 3, roaded: false, tiles: 0 },
        { boost: "XZHO2", carry: 4, move: 1, mult: 4, roaded: false, tiles: 0 },
        { boost: "ZO", carry: 4, move: 1, mult: 2, roaded: true, tiles: 20 },
        { boost: "ZHO2", carry: 6, move: 1, mult: 3, roaded: true, tiles: 20 },
        { boost: "XZHO2", carry: 8, move: 1, mult: 4, roaded: true, tiles: 20 },
        { boost: "ZO", carry: 2, move: 1, mult: 2, roaded: true, tiles: 20 }
      ];

      const graph = makeGraph(10, 31);
      for (const tc of cases) {
        const steps = tc.roaded ? tc.tiles : 20;
        const boostedTrip = loadedTripTicks(0, tc.carry, tc.move * tc.mult, steps, tc.roaded);
        const body = [...parts("carry", tc.carry), ...parts("move", tc.move, tc.boost)];
        const input = haulInput(21);

        const stay = makeCreep("stay", 10, 10, body, {
          energy: 0,
          capacity: tc.carry * 50,
          ttl: boostedTrip + 1,
          memory: {}
        });
        if (tc.roaded) roadHaulOp.run({ graph } as any, { ...input, tiles: tc.tiles }, stay);
        else haulRun(graph, input, stay, false, 0);
        assert.isNotTrue(
          stay.memory.retired,
          `${tc.boost} roaded=${tc.roaded} ${tc.carry}C:${tc.move}M should stay active at ttl=${boostedTrip + 1}`
        );

        const retire = makeCreep("retire", 10, 10, body, {
          energy: 0,
          capacity: tc.carry * 50,
          ttl: boostedTrip,
          memory: {}
        });
        if (tc.roaded) roadHaulOp.run({ graph } as any, { ...input, tiles: tc.tiles }, retire);
        else haulRun(graph, input, retire, false, 0);
        assert.isTrue(
          retire.memory.retired,
          `${tc.boost} roaded=${tc.roaded} ${tc.carry}C:${tc.move}M should retire at ttl=${boostedTrip}`
        );
      }
    });

    it("accounts for fatigue wait cleared at 2 * effectiveMove per tick", () => {
      const graph = makeGraph(10, 31);
      const input = haulInput(21);
      const boostedBody = [...parts("carry", 2), ...parts("move", 1, "ZO")];
      const baseTrip = loadedTripTicks(0, 2, 2, 20, false);

      const stays = makeCreep("wStay", 10, 10, boostedBody, {
        energy: 0,
        capacity: 100,
        fatigue: 12,
        ttl: baseTrip + 3 + 1
      });
      haulRun(graph, input, stays, false, 0);
      assert.isNotTrue(stays.memory.retired, "12 fatigue / (2 * 2) = 3t wait -> ttl=base+4 stays active");

      const retires = makeCreep("wRetire", 10, 10, boostedBody, {
        energy: 0,
        capacity: 100,
        fatigue: 12,
        ttl: baseTrip + 3
      });
      haulRun(graph, input, retires, false, 0);
      assert.isTrue(retires.memory.retired, "12 fatigue / (2 * 2) = 3t wait -> ttl=base+3 retires");
    });

    it("scales emptyPace in roundTripTicks for ZO-boosted haulers with WORK parts", () => {
      const graph = makeGraph(10, 31);
      const input = haulInput(21);
      const body = [...parts("work", 4), ...parts("carry", 2), ...parts("move", 1, "ZO")];
      const effMove = 2;
      const steps = 20;
      const loaded = loadedTripTicks(4, 2, effMove, steps, false);
      const emptyPace = Math.ceil(4 / effMove);
      const rt = loaded + steps * emptyPace;

      const stay = makeCreep("rtStay", 20, 10, body, {
        energy: 0,
        capacity: 100,
        ttl: rt + 1
      });
      haulRun(graph, input, stay, false, 0);
      assert.isNotTrue(stay.memory.retired, `roundTripTicks=${rt} should keep ttl=${rt + 1} active`);

      const retire = makeCreep("rtRetire", 20, 10, body, {
        energy: 0,
        capacity: 100,
        ttl: rt
      });
      haulRun(graph, input, retire, false, 0);
      assert.isTrue(retire.memory.retired, `roundTripTicks=${rt} should retire ttl=${rt}`);
    });

    it("handles mixed and damaged MOVE boosts and preserves exact unboosted parity", () => {
      const graph = makeGraph(10, 31);
      const input = haulInput(21);

      const mixedBody = [...parts("carry", 3), ...parts("move", 1, "ZO"), ...parts("move", 1)];
      const mixedTrip = loadedTripTicks(0, 3, 3, 20, false);
      const mixedStay = makeCreep("mStay", 10, 10, mixedBody, { ttl: mixedTrip + 1 });
      haulRun(graph, input, mixedStay, false, 0);
      assert.isNotTrue(mixedStay.memory.retired);
      const mixedRetire = makeCreep("mRetire", 10, 10, mixedBody, { ttl: mixedTrip });
      haulRun(graph, input, mixedRetire, false, 0);
      assert.isTrue(mixedRetire.memory.retired);

      const damagedBody = [
        ...parts("carry", 2),
        ...parts("move", 1, "XZHO2", 0),
        ...parts("move", 1)
      ];
      const damagedTrip = loadedTripTicks(0, 2, 1, 20, false);
      const damagedRetire = makeCreep("dRetire", 10, 10, damagedBody, { ttl: damagedTrip });
      haulRun(graph, input, damagedRetire, false, 0);
      assert.isTrue(damagedRetire.memory.retired);

      const plainBody = [...parts("carry", 2), ...parts("move", 1)];
      const plainTrip = loadedTripTicks(0, 2, 1, 20, false);
      const plainStay = makeCreep("pStay", 10, 10, plainBody, { ttl: plainTrip + 1 });
      haulRun(graph, input, plainStay, false, 0);
      assert.isNotTrue(plainStay.memory.retired);
      const plainRetire = makeCreep("pRetire", 10, 10, plainBody, { ttl: plainTrip });
      haulRun(graph, input, plainRetire, false, 0);
      assert.isTrue(plainRetire.memory.retired);

      const boostedBody = [...parts("carry", 2), ...parts("move", 1, "ZO")];
      delete g.BOOSTS;
      const noBoostRetire = makeCreep("nbRetire", 10, 10, boostedBody, { ttl: plainTrip });
      haulRun(graph, input, noBoostRetire, false, 0);
      assert.isTrue(noBoostRetire.memory.retired);
    });
  });

  describe("runSourceMining WORK harvest boosts (UO / UHO2 / XUHO2)", () => {
    const makeSourceNode = (energy: number, link?: any): any => ({
      id: "src1",
      kind: "source",
      room: ROOM,
      x: 10,
      y: 10,
      edges: {},
      spots: 1,
      live: true,
      bufferedEnergy: 0,
      source: { id: "s1", energy, pos: posAt(10, 10), room: makeRoom(ROOM) },
      link
    });

    it("scales reported harvest energy by UO / UHO2 / XUHO2 and caps at src.energy", () => {
      const cases = [
        { boost: "UO", work: 1, energy: 100, expected: HARVEST_POWER * 3 },
        { boost: "UHO2", work: 1, energy: 100, expected: HARVEST_POWER * 5 },
        { boost: "XUHO2", work: 1, energy: 100, expected: HARVEST_POWER * 7 },
        { boost: "UO", work: 2, energy: 9, expected: 9 },
        { boost: "XUHO2", work: 2, energy: 20, expected: 20 }
      ];

      for (const tc of cases) {
        g.Game.time += 1;
        const creep = makeCreep("m", 10, 11, [...parts("work", tc.work, tc.boost), ...parts("move", 1)]);
        const report = runSourceMining(makeSourceNode(tc.energy), creep);
        assert.equal(report.gave[0].amount, tc.expected, `${tc.boost} ${tc.work}W @ ${tc.energy}e`);
      }
    });

    it("handles mixed/damaged WORK boosts and link-miner batching", () => {
      g.Game.time += 1;
      const mixed = makeCreep("mMix", 10, 11, [
        ...parts("work", 1, "UO"),
        ...parts("work", 1),
        ...parts("work", 1, "XUHO2", 0),
        ...parts("move", 1)
      ]);
      assert.equal(runSourceMining(makeSourceNode(100), mixed).gave[0].amount, HARVEST_POWER * 3 + HARVEST_POWER);

      g.Game.time += 1;
      let transferred = 0;
      const link = {
        id: "l1",
        pos: posAt(10, 12),
        store: { energy: 0, getFreeCapacity: () => 800 }
      };
      const linkMiner = makeCreep(
        "mLink",
        10,
        11,
        [...parts("work", 2, "UO"), ...parts("carry", 1), ...parts("move", 1)],
        {
          energy: 40,
          capacity: 50,
          onTransfer: () => {
            transferred++;
            return C.OK;
          }
        }
      );
      const linkReport = runSourceMining(makeSourceNode(100, link), linkMiner);
      assert.equal(linkReport.gave[0].amount, 12);
      assert.equal(transferred, 1, "10 free <= 12 boosted harvestRate must flush to link before harvesting");
    });

    it("preserves exact unboosted parity and falls back when BOOSTS is missing", () => {
      g.Game.time += 1;
      const plain = makeCreep("mPlain", 10, 11, [...parts("work", 5), ...parts("move", 1)]);
      assert.equal(runSourceMining(makeSourceNode(100), plain).gave[0].amount, 10);

      g.Game.time += 1;
      const capped = makeCreep("mCap", 10, 11, [...parts("work", 5), ...parts("move", 1)]);
      assert.equal(runSourceMining(makeSourceNode(7), capped).gave[0].amount, 7);

      g.Game.time += 1;
      const boosted = makeCreep("mNoTable", 10, 11, [...parts("work", 2, "XUHO2"), ...parts("move", 1)]);
      delete g.BOOSTS;
      assert.equal(runSourceMining(makeSourceNode(100), boosted).gave[0].amount, 4);
    });

    it("compares boosted harvest power in container-parking yield so UO relief does not stall", () => {
      const container = {
        id: "c1",
        structureType: C.STRUCTURE_CONTAINER,
        pos: posAt(10, 11),
        store: { energy: 0, getFreeCapacity: () => 2000 }
      };
      const makeParkNode = (): any => ({
        ...makeSourceNode(100),
        stores: [container]
      });
      const makeParkRoom = (creeps: any[]): any => ({
        ...makeRoom(ROOM),
        lookForAt: (type: string, x: number, y: number) =>
          type === C.LOOK_CREEPS ? creeps.filter(c => c.pos.x === x && c.pos.y === y) : [],
        lookForAtArea: (type: string, top: number, left: number, bottom: number, right: number) =>
          type === C.LOOK_CREEPS
            ? creeps
                .filter(c => c.pos.y >= top && c.pos.y <= bottom && c.pos.x >= left && c.pos.x <= right)
                .map(c => ({ x: c.pos.x, y: c.pos.y, creep: c }))
            : []
      });

      const strongerCases = [
        { reliefWork: 2, reliefBoost: "UO", reliefPower: 12, occWork: 5 },
        { reliefWork: 3, reliefBoost: "UO", reliefPower: 18, occWork: 7 }
      ];
      for (const tc of strongerCases) {
        g.Game.time += 1;
        let reliefMovedTo: any = undefined;
        let occMovedDir: any = undefined;
        const creeps: any[] = [];
        const room = makeParkRoom(creeps);
        const occ = makeCreep("occ", 10, 11, [...parts("work", tc.occWork), ...parts("move", 1)], {
          room,
          memory: { job: "mine:src1", arrived: true },
          onMove: dir => {
            occMovedDir = dir;
            return C.OK;
          }
        });
        const relief = makeCreep(
          "relief",
          11,
          11,
          [...parts("work", tc.reliefWork, tc.reliefBoost), ...parts("move", 1)],
          {
            room,
            memory: { job: "mine:src1" },
            onMoveTo: target => {
              reliefMovedTo = target;
            }
          }
        );
        creeps.push(occ, relief);

        const reliefReport = runSourceMining(makeParkNode(), relief);
        assert.equal(
          reliefMovedTo,
          container,
          `${tc.reliefWork}W(${tc.reliefBoost})=${tc.reliefPower} should advance onto container held by plain ${tc.occWork}W=${tc.occWork * 2}`
        );
        assert.equal(reliefReport.gave[0].amount, tc.reliefPower);

        const occReport = runSourceMining(makeParkNode(), occ);
        assert.equal(
          occMovedDir,
          C.RIGHT,
          `plain ${tc.occWork}W occupant should yield toward ${tc.reliefWork}W(${tc.reliefBoost}) relief miner`
        );
        assert.isUndefined(occ.memory.arrived);
        assert.equal(occReport.gave[0].amount, 0);
      }

      g.Game.time += 1;
      let weakMovedTo: any = undefined;
      let strongOccMoved = false;
      const weakCreeps: any[] = [];
      const weakRoom = makeParkRoom(weakCreeps);
      const strongOcc = makeCreep("occ5", 10, 11, [...parts("work", 5), ...parts("move", 1)], {
        room: weakRoom,
        memory: { job: "mine:src1", arrived: true },
        onMove: () => {
          strongOccMoved = true;
          return C.OK;
        }
      });
      const weakRelief = makeCreep("weak1", 11, 11, [...parts("work", 1, "UO"), ...parts("move", 1)], {
        room: weakRoom,
        memory: { job: "mine:src1" },
        onMoveTo: target => {
          weakMovedTo = target;
        }
      });
      weakCreeps.push(strongOcc, weakRelief);

      const weakReport = runSourceMining(makeParkNode(), weakRelief);
      assert.isUndefined(weakMovedTo, "1W(UO)=6 must NOT displace plain 5W=10 on container");
      assert.equal(weakReport.gave[0].amount, 0);

      const strongOccReport = runSourceMining(makeParkNode(), strongOcc);
      assert.isFalse(strongOccMoved, "plain 5W=10 must NOT yield to 1W(UO)=6 on container");
      assert.isTrue(strongOcc.memory.arrived);
      assert.equal(strongOccReport.gave[0].amount, 10);
    });

    it("compares boosted harvest power in strongerBeside on link spots", () => {
      const link = {
        id: "l1",
        pos: posAt(9, 12),
        store: { energy: 0, getFreeCapacity: () => 800 }
      };
      const makeLinkRoom = (creeps: any[]): any => ({
        ...makeRoom(ROOM),
        lookForAtArea: (type: string, top: number, left: number, bottom: number, right: number) =>
          type === C.LOOK_CREEPS
            ? creeps
                .filter(c => c.pos.y >= top && c.pos.y <= bottom && c.pos.x >= left && c.pos.x <= right)
                .map(c => ({ x: c.pos.x, y: c.pos.y, creep: c }))
            : []
      });

      const strongerCases = [
        { reliefWork: 2, reliefBoost: "UO", occWork: 5 },
        { reliefWork: 3, reliefBoost: "UO", occWork: 7 }
      ];
      for (const tc of strongerCases) {
        g.Game.time += 1;
        let occMovedDir: any = undefined;
        const creeps: any[] = [];
        const room = makeLinkRoom(creeps);
        const occ = makeCreep(
          "occLink",
          10,
          11,
          [...parts("work", tc.occWork), ...parts("carry", 1), ...parts("move", 1)],
          {
            room,
            energy: 0,
            capacity: 50,
            memory: { job: "mine:src1", arrived: true },
            onMove: dir => {
              occMovedDir = dir;
              return C.OK;
            }
          }
        );
        const relief = makeCreep(
          "reliefLink",
          11,
          11,
          [...parts("work", tc.reliefWork, tc.reliefBoost), ...parts("carry", 1), ...parts("move", 1)],
          {
            room,
            energy: 0,
            capacity: 50,
            memory: { job: "mine:src1" }
          }
        );
        creeps.push(occ, relief);

        const occReport = runSourceMining(makeSourceNode(100, link), occ);
        assert.equal(
          occMovedDir,
          C.RIGHT,
          `plain ${tc.occWork}W link occupant should yield toward ${tc.reliefWork}W(${tc.reliefBoost}) relief miner`
        );
        assert.isUndefined(occ.memory.arrived);
        assert.equal(occReport.gave[0].amount, 0);
      }

      g.Game.time += 1;
      let strongOccMoved = false;
      const weakCreeps: any[] = [];
      const weakRoom = makeLinkRoom(weakCreeps);
      const strongOcc = makeCreep("occLink5", 10, 11, [...parts("work", 5), ...parts("carry", 1), ...parts("move", 1)], {
        room: weakRoom,
        energy: 0,
        capacity: 50,
        memory: { job: "mine:src1", arrived: true },
        onMove: () => {
          strongOccMoved = true;
          return C.OK;
        }
      });
      const weakRelief = makeCreep(
        "weakLink1",
        11,
        11,
        [...parts("work", 1, "UO"), ...parts("carry", 1), ...parts("move", 1)],
        {
          room: weakRoom,
          energy: 0,
          capacity: 50,
          memory: { job: "mine:src1" }
        }
      );
      weakCreeps.push(strongOcc, weakRelief);

      const strongOccReport = runSourceMining(makeSourceNode(100, link), strongOcc);
      assert.isFalse(strongOccMoved, "plain 5W=10 link occupant must NOT yield to 1W(UO)=6");
      assert.isTrue(strongOcc.memory.arrived);
      assert.equal(strongOccReport.gave[0].amount, 10);
    });
  });

  describe("runBuilding WORK build boosts (LH / LH2O / XLH2O)", () => {
    const makeSupply = (): any => ({
      id: "hub",
      kind: "spawn",
      room: ROOM,
      x: 5,
      y: 10,
      edges: {},
      spots: 1,
      live: true,
      bufferedEnergy: 1000,
      stores: [{ id: "st", pos: posAt(5, 10), store: { energy: 1000, getFreeCapacity: () => 1000 } }]
    });

    const makeSite = (remaining: number, progressTotal = 1000): any => ({
      id: "site1",
      structureType: "extension",
      progress: progressTotal - remaining,
      progressTotal,
      pos: posAt(10, 10)
    });

    it("scales reported progress by LH / LH2O / XLH2O with engine floor-once behavior", () => {
      const cases = [
        { boost: "LH", work: 1, energy: 50, rem: 1000, expectedProg: 7, expectedLeft: 45 },
        { boost: "LH", work: 2, energy: 50, rem: 1000, expectedProg: 15, expectedLeft: 40 },
        { boost: "LH", work: 3, energy: 50, rem: 1000, expectedProg: 22, expectedLeft: 35 },
        { boost: "LH2O", work: 1, energy: 50, rem: 1000, expectedProg: 9, expectedLeft: 45 },
        { boost: "LH2O", work: 2, energy: 50, rem: 1000, expectedProg: 18, expectedLeft: 40 },
        { boost: "XLH2O", work: 2, energy: 50, rem: 1000, expectedProg: 20, expectedLeft: 40 }
      ];

      for (const tc of cases) {
        let movedBack = false;
        const creep = makeCreep(
          "b",
          10,
          11,
          [...parts("work", tc.work, tc.boost), ...parts("carry", 1), ...parts("move", 1)],
          {
            energy: tc.energy,
            capacity: 50,
            memory: { d: true },
            onMoveTo: () => {
              movedBack = true;
            }
          }
        );
        const report = runBuilding(makeSupply(), makeSite(tc.rem), "site1", creep);
        assert.equal(report.gave[0].amount, tc.expectedProg, `${tc.boost} ${tc.work}W progress`);
        assert.equal(movedBack, tc.expectedLeft === 0, `${tc.boost} ${tc.work}W supply return`);
      }
    });

    it("keeps energy spent accurate on sipping and near-completion ticks", () => {
      let movedOnSip = false;
      const sipping = makeCreep("bSip", 10, 11, [...parts("work", 2, "XLH2O"), ...parts("carry", 1), ...parts("move", 1)], {
        energy: 6,
        capacity: 50,
        memory: { d: true },
        onMoveTo: () => {
          movedOnSip = true;
        }
      });
      assert.equal(runBuilding(makeSupply(), makeSite(1000), "site1", sipping).gave[0].amount, 12);
      assert.isTrue(movedOnSip, "6 energy spent leaves 0 and returns to supply");

      let movedOnAlmostDone = false;
      const almostDone = makeCreep(
        "bRem",
        10,
        11,
        [...parts("work", 2, "XLH2O"), ...parts("carry", 1), ...parts("move", 1)],
        {
          energy: 10,
          capacity: 50,
          memory: { d: true },
          onMoveTo: () => {
            movedOnAlmostDone = true;
          }
        }
      );
      assert.equal(runBuilding(makeSupply(), makeSite(12), "site1", almostDone).gave[0].amount, 12);
      assert.isFalse(movedOnAlmostDone, "12 prog at 2x spends 6 energy (<= 10), leaving 4 energy");

      let movedOnExactDone = false;
      const exactDone = makeCreep(
        "bExact",
        10,
        11,
        [...parts("work", 2, "XLH2O"), ...parts("carry", 1), ...parts("move", 1)],
        {
          energy: 6,
          capacity: 50,
          memory: { d: true },
          onMoveTo: () => {
            movedOnExactDone = true;
          }
        }
      );
      assert.equal(runBuilding(makeSupply(), makeSite(12), "site1", exactDone).gave[0].amount, 12);
      assert.isTrue(movedOnExactDone, "12 prog at 2x with 6 energy spends all 6 and returns to supply");
    });

    it("handles mixed/damaged WORK boosts and preserves exact unboosted parity", () => {
      const mixed = makeCreep(
        "bMix",
        10,
        11,
        [
          ...parts("work", 1),
          ...parts("work", 1, "XLH2O"),
          ...parts("work", 1, "LH2O", 0),
          ...parts("carry", 1),
          ...parts("move", 1)
        ],
        { energy: 6, capacity: 50, memory: { d: true } }
      );
      assert.equal(runBuilding(makeSupply(), makeSite(1000), "site1", mixed).gave[0].amount, 11);

      let plainReturned = false;
      const plain = makeCreep("bPlain", 10, 11, [...parts("work", 2), ...parts("carry", 1), ...parts("move", 1)], {
        energy: 10,
        capacity: 50,
        memory: { d: true },
        onMoveTo: () => {
          plainReturned = true;
        }
      });
      assert.equal(runBuilding(makeSupply(), makeSite(1000), "site1", plain).gave[0].amount, 2 * BUILD_POWER);
      assert.isTrue(plainReturned);

      const boosted = makeCreep(
        "bNoTable",
        10,
        11,
        [...parts("work", 2, "XLH2O"), ...parts("carry", 1), ...parts("move", 1)],
        { energy: 50, capacity: 50, memory: { d: true } }
      );
      delete g.BOOSTS;
      assert.equal(runBuilding(makeSupply(), makeSite(1000), "site1", boosted).gave[0].amount, 10);
    });
  });
});

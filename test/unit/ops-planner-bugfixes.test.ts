/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runPioneer, runRepair, runWork } from "../../src/ops/ops";
import { pickSpawn, planRoom } from "../../src/ops/planner";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

const g = global as any;

const makeRoom = (name: string) => ({
  name,
  find: () => []
});

const makeCreep = (
  roomName: string,
  x: number,
  y: number,
  energy: number,
  cap: number,
  extra: Record<string, any> = {}
) => {
  const calls = { upgraded: 0, harvested: 0, repaired: 0, withdrawn: 0, moved: [] as any[] };
  const creep: any = {
    name: extra.name ?? "c",
    ticksToLive: 1400,
    spawning: false,
    room: makeRoom(roomName),
    pos: {
      x,
      y,
      roomName,
      getRangeTo: (t: any) => Math.max(Math.abs(x - t.x), Math.abs(y - t.y))
    },
    store: {
      [g.RESOURCE_ENERGY]: energy,
      getCapacity: () => cap,
      getFreeCapacity: () => cap - energy,
      getUsedCapacity: () => energy
    },
    memory: { job: extra.job ?? "work:src:a", d: extra.d ?? true },
    getActiveBodyparts: (part: string) => (extra.parts?.[part] ?? (part === g.WORK ? 2 : part === g.MOVE ? 2 : 0)),
    upgradeController: () => {
      calls.upgraded++;
      return g.OK;
    },
    harvest: () => {
      calls.harvested++;
      return g.OK;
    },
    repair: () => {
      calls.repaired++;
      return g.OK;
    },
    withdraw: () => {
      calls.withdrawn++;
      return g.OK;
    },
    moveTo: (target: any, opts?: any) => {
      calls.moved.push({ x: target.x, y: target.y, roomName: target.roomName, opts });
      return g.OK;
    },
    transfer: () => g.OK,
    pickup: () => g.OK
  };
  return { creep, calls };
};

describe("ops-planner-bugfixes", () => {
  const oldGame = g.Game;
  const oldRoomPosition = g.RoomPosition;
  const oldConstants: Record<string, any> = {};
  const addedConstants: string[] = [];

  before(() => {
    for (const [name, value] of Object.entries(constants)) {
      if (name in g) oldConstants[name] = g[name];
      else addedConstants.push(name);
      g[name] = value;
    }
    g.RoomPosition = function (this: any, x: number, y: number, roomName: string) {
      this.x = x;
      this.y = y;
      this.roomName = roomName;
    };
  });

  beforeEach(() => {
    g.Game = {
      ...oldGame,
      time: 100,
      cpu: { getUsed: () => 0 },
      rooms: {},
      map: {
        findRoute: () => [],
        describeExits: () => null,
        getRoomTerrain: () => ({ get: () => 0 })
      }
    };
  });

  after(() => {
    g.Game = oldGame;
    g.RoomPosition = oldRoomPosition;
    for (const [name, value] of Object.entries(oldConstants)) g[name] = value;
    for (const name of addedConstants) delete g[name];
  });

  describe("near() checks roomName", () => {
    it("runWork does not call upgradeController when creep is at matching (x,y) in a different room", () => {
      const { creep, calls } = makeCreep("W2N1", 25, 10, 50, 50);
      const ctrl = { pos: { x: 25, y: 10, roomName: "W1N1" }, level: 2 };
      const sourceNode: any = { id: "src:a", kind: "source", room: "W1N1", x: 15, y: 25, edges: {} };
      const spawnNode: any = { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, edges: {}, refills: [] };
      const ctrlNode: any = { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 25, y: 10, edges: {}, controller: ctrl };
      runWork(sourceNode, spawnNode, ctrlNode, creep);
      assert.equal(calls.upgraded, 0);
      assert.isAtLeast(calls.moved.length, 1);
      assert.equal(calls.moved[0].roomName, "W1N1");
    });

    it("runWork still upgrades when target.pos omits roomName (legacy unit-test mock)", () => {
      const { creep, calls } = makeCreep("W1N1", 25, 10, 50, 50);
      const ctrl = { pos: { x: 25, y: 10 }, level: 2 };
      const sourceNode: any = { id: "src:a", kind: "source", room: "W1N1", x: 15, y: 25, edges: {} };
      const spawnNode: any = { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, edges: {}, refills: [] };
      const ctrlNode: any = { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 25, y: 10, edges: {}, controller: ctrl };
      runWork(sourceNode, spawnNode, ctrlNode, creep);
      assert.equal(calls.upgraded, 1);
    });

    it("runPioneer does not harvest when creep is at matching (x,y) in a different room", () => {
      const { creep, calls } = makeCreep("W2N1", 15, 25, 0, 50, { d: false });
      const sourceNode: any = {
        id: "src:a",
        kind: "source",
        room: "W1N1",
        x: 15,
        y: 25,
        edges: {},
        source: { pos: { x: 15, y: 25, roomName: "W1N1" } }
      };
      runPioneer(sourceNode, undefined, creep);
      assert.equal(calls.harvested, 0);
      assert.isAtLeast(calls.moved.length, 1);
      assert.equal(calls.moved[0].roomName, "W1N1");
    });
  });

  describe("runRepair larder cross-room guard", () => {
    it("does not select a remote container as a larder via Infinity <= Infinity from a third room", () => {
      const { creep, calls } = makeCreep("W3N1", 25, 25, 0, 100, { d: false, job: "repair:W1N1" });
      const supplyNode: any = {
        id: "spawn:W1N1",
        kind: "spawn",
        room: "W1N1",
        x: 25,
        y: 25,
        edges: {},
        stores: [],
        piles: []
      };
      const containerTarget: any = {
        id: "cont1",
        structureType: g.STRUCTURE_CONTAINER,
        pos: { x: 38, y: 18, roomName: "W2N1" },
        hits: 50000,
        hitsMax: 250000,
        store: { [g.RESOURCE_ENERGY]: 2000 }
      };
      runRepair(supplyNode, containerTarget, creep);
      assert.isAtLeast(calls.moved.length, 1);
      assert.equal(calls.moved[0].roomName, "W1N1");
      assert.equal(calls.withdrawn, 0);
    });
  });

  describe("worldCheb cross-room repair distance", () => {
    const planRepairDist = (homeRoom: string, hx: number, hy: number, roadRoom: string, rx: number, ry: number) => {
      const spawnNode: any = {
        id: `spawn:${homeRoom}`,
        kind: "spawn",
        room: homeRoom,
        x: hx,
        y: hy,
        spots: 8,
        edges: {},
        bufferedEnergy: 10000
      };
      const ctrlNode: any = {
        id: `ctrl:${homeRoom}`,
        kind: "controller",
        room: homeRoom,
        x: 25,
        y: 10,
        spots: 3,
        owned: true,
        edges: { [spawnNode.id]: { to: spawnNode.id, dist: 15, steps: 15 } },
        bufferedEnergy: 0
      };
      const srcNode: any = {
        id: `src:${homeRoom}`,
        kind: "source",
        room: homeRoom,
        x: 15,
        y: 25,
        spots: 1,
        controllerNodeId: ctrlNode.id,
        sourceRate: 10,
        edges: { [spawnNode.id]: { to: spawnNode.id, dist: 10, steps: 10 } },
        bufferedEnergy: 0
      };
      spawnNode.edges[srcNode.id] = { to: srcNode.id, dist: 10, steps: 10 };
      spawnNode.edges[ctrlNode.id] = { to: ctrlNode.id, dist: 15, steps: 15 };
      const miner = {
        memory: { job: `mine:${srcNode.id}` },
        body: [],
        spawning: false,
        ticksToLive: 1400,
        room: { name: homeRoom },
        store: { energy: 0, getUsedCapacity: () => 0 },
        getActiveBodyparts: (part: string) => (part === g.WORK ? 5 : part === g.MOVE ? 1 : 0)
      };
      const hauler = {
        memory: { job: `haul:${srcNode.id}->${spawnNode.id}` },
        body: [],
        spawning: false,
        ticksToLive: 1400,
        room: { name: homeRoom },
        store: { energy: 0, getUsedCapacity: () => 0 },
        getActiveBodyparts: (part: string) => (part === g.CARRY ? 6 : part === g.MOVE ? 6 : 0)
      };
      const graph: any = {
        tick: 1000,
        roomName: homeRoom,
        miningRoomOf: { [srcNode.id]: homeRoom },
        raids: {},
        hostiles: {},
        towers: [],
        unseen: [],
        rooms: {
          [homeRoom]: {
            rcl: 4,
            rclProgress: 0,
            rclProgressTotal: 10000,
            energyAvailable: 1300,
            energyCapacityAvailable: 1300,
            creeps: [miner, hauler]
          }
        },
        nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [srcNode.id]: srcNode },
        spawnNode,
        controllerNode: ctrlNode,
        controllerNodes: [ctrlNode],
        sourceNodes: [srcNode],
        relayNodes: [],
        mineralNode: null,
        terminalNode: null,
        labNode: null,
        openSites: [],
        sitesById: {},
        built: {},
        hasStorage: true,
        containerPositions: new Set(),
        occupiedPositions: new Set(),
        obstaclePositions: new Set(),
        roadPositions: new Set(),
        damagedRoads: [
          {
            structureType: g.STRUCTURE_ROAD,
            hits: 1000,
            hitsMax: 5000,
            pos: { x: rx, y: ry, roomName: roadRoom }
          }
        ]
      };
      const plan = planRoom(graph);
      const repair = plan.ops.find((o: any) => o.kind === "repair") as any;
      return repair?.inputs?.dist;
    };

    it("computes W1N1(25,25) -> W2N1(25,25) as 50 instead of 1", () => {
      assert.equal(planRepairDist("W1N1", 25, 25, "W2N1", 25, 25), 50);
    });

    it("computes W0N1(49,25) -> E0N1(0,25) across the meridian as 1", () => {
      assert.equal(planRepairDist("W0N1", 49, 25, "E0N1", 0, 25), 1);
    });
  });

  describe("hasDeadHomeMine and reserve-early guard", () => {
    const mkOp = (id: string, body: any, priority: number, inputs: object = {}, extra: object = {}): any => ({
      id,
      kind: id.split(":")[0],
      body,
      target: 1,
      priority,
      replaceLead: 0,
      inputs,
      score: { gives: [] },
      ...extra
    });
    const mkCrew = (job: string, body: any, ttl = 1400): any => ({
      memory: { job },
      spawning: false,
      ticksToLive: ttl,
      room: { name: "W1N1" },
      store: { energy: 0, getUsedCapacity: () => 0 },
      getActiveBodyparts: (part: string) => body[part] || 0
    });
    const M5 = { work: 5, carry: 0, move: 1 };
    const H6 = { work: 0, carry: 6, move: 6 };
    const F4 = { work: 0, carry: 4, move: 4 };
    const B5 = { work: 5, carry: 5, move: 10 };
    const R2 = { work: 0, carry: 0, move: 2, claim: 2 };
    const R3 = { work: 0, carry: 0, move: 3, claim: 3 };
    const UP = { work: 12, carry: 1, move: 2 };

    const ask = (
      ops: any[],
      creeps: any[],
      energy: number,
      capacity: number,
      reservedUntil = 13800,
      colony?: any
    ) => {
      const nodes: Record<string, any> = {
        "src:h0": { id: "src:h0", kind: "source", room: "W1N1", controllerNodeId: "ctrl:home" },
        "src:h1": { id: "src:h1", kind: "source", room: "W1N1", controllerNodeId: "ctrl:home" },
        "src:r1": { id: "src:r1", kind: "source", room: "W2N1", controllerNodeId: "ctrl:r1" },
        "ctrl:home": { id: "ctrl:home", kind: "controller", room: "W1N1", owned: true, bufferedEnergy: 2000 },
        "ctrl:r1": { id: "ctrl:r1", kind: "controller", room: "W2N1", owned: false, reservedUntil },
        "spawn:W1N1": { id: "spawn:W1N1", bufferedEnergy: 1000 }
      };
      const graph: any = {
        tick: 10000,
        roomName: "W1N1",
        colony,
        rooms: { W1N1: { creeps, energyAvailable: energy, energyCapacityAvailable: capacity } },
        relayNodes: [],
        raids: {},
        hostiles: {},
        towers: [],
        unseen: [],
        nodes,
        spawnNode: nodes["spawn:W1N1"],
        controllerNode: nodes["ctrl:home"],
        damagedRoads: []
      };
      return pickSpawn(graph, { ops, expectedMinedEt: 20 } as any);
    };

    const m0 = mkOp("mine:src:h0", M5, 500, { sourceNodeId: "src:h0", sourceRate: 10 });
    const h0 = mkOp(
      "haul:src:h0->spawn:W1N1",
      H6,
      400,
      { supply: { at: "src:h0" }, toNodeId: "spawn:W1N1", dist: 15 },
      { score: { gives: [{ good: "energy", at: "spawn:W1N1", rate: 10 }] } }
    );
    const m1 = mkOp("mine:src:h1", M5, 490, { sourceNodeId: "src:h1", sourceRate: 10 });
    const r1 = mkOp("mine:src:r1", M5, 480, { sourceNodeId: "src:r1", sourceRate: 10 });
    const fill = mkOp("fill:spawn:W1N1", F4, 390, { supply: { at: "spawn:W1N1" }, toNodeId: "spawn:W1N1" });
    const towerBuild = mkOp("build:W1N1:25,20:tower", B5, 220, {
      supply: { at: "spawn:W1N1" },
      site: { structureType: g.STRUCTURE_TOWER, room: "W1N1" }
    });
    const spawnBuild = mkOp("build:W2N1:25,25:spawn", B5, 220, {
      supply: { at: "spawn:W1N1" },
      site: { structureType: g.STRUCTURE_SPAWN, room: "W2N1" }
    });
    const up = mkOp("upgrade:ctrl:home", UP, 100, { supply: { at: "ctrl:home" } }, {
      score: { gives: [{ good: "control", at: "ctrl:home", rate: 12 }] }
    });

    it("holds non-settling build (tower) behind a dead home mine", () => {
      const pick = ask([m0, h0, fill, m1, towerBuild], [mkCrew(m0.id, M5), mkCrew(h0.id, H6), mkCrew(fill.id, F4)], 1800, 1800);
      assert.equal(pick?.op?.id, m1.id);
    });

    it("does not hold build behind a dead remote mine when home mines are alive", () => {
      const pick = ask(
        [m0, h0, fill, r1, towerBuild],
        [mkCrew(m0.id, M5), mkCrew(h0.id, H6), mkCrew(fill.id, F4)],
        1800,
        1800,
        0
      );
      assert.equal(pick?.op?.id, towerBuild.id);
    });

    it("still allows settling spawn build even when a home mine is dead", () => {
      const pick = ask(
        [m0, h0, fill, m1, spawnBuild],
        [mkCrew(m0.id, M5), mkCrew(h0.id, H6), mkCrew(fill.id, F4)],
        1800,
        1800,
        0,
        { room: "W2N1", controllerNodeId: "ctrl:r1", owned: true }
      );
      assert.equal(pick?.op?.id, spawnBuild.id);
    });

    it("blocks reserve-early when spawning would drain energy reserved for a due miner", () => {
      const res2 = mkOp(
        "reserve:ctrl:r1",
        R2,
        380,
        { controllerNodeId: "ctrl:r1", crew: { walk: 40, body: R2, rate: 0, spawnNodeId: "spawn:W1N1" } },
        { target: 0, replaceLead: 55 }
      );
      const dueMiner = mkCrew(m0.id, M5, 30);
      const pickBlocked = ask(
        [m0, h0, fill, r1, up, res2],
        [dueMiner, mkCrew(h0.id, H6), mkCrew(fill.id, F4), mkCrew(r1.id, M5), mkCrew(up.id, UP)],
        1800,
        1800
      );
      assert.isNull(pickBlocked?.op ?? null);

      const res3 = mkOp(
        "reserve:ctrl:r1",
        R3,
        380,
        { controllerNodeId: "ctrl:r1", crew: { walk: 40, body: R3, rate: 0, spawnNodeId: "spawn:W1N1" } },
        { target: 0, replaceLead: 55 }
      );
      const pickOk = ask(
        [m0, h0, fill, r1, up, res3],
        [dueMiner, mkCrew(h0.id, H6), mkCrew(fill.id, F4), mkCrew(r1.id, M5), mkCrew(up.id, UP)],
        5600,
        5600
      );
      assert.equal(pickOk?.op?.id, res3.id);
      assert.equal(pickOk?.rule, "reserve-early");
    });
  });
});

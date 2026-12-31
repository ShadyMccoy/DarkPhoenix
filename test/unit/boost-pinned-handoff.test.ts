/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import {
  boostDemandNeedsReplan,
  boostMinTtl,
  pinnedBoostStale,
  reactOp,
  stepBoost
} from "../../src/ops/defs/react";
import type { BoostRequest } from "../../src/ops/labs";
import type { WorldNode } from "../../src/ops/types";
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
  isNearTo: (a: any) => Math.max(Math.abs(x - (a.pos ? a.pos.x : a.x)), Math.abs(y - (a.pos ? a.pos.y : a.y))) <= 1
});

const makeStore = (contents: Record<string, number>, cap = 5000): any => {
  const used = Object.values(contents).reduce((s, v) => s + (v || 0), 0);
  return {
    ...contents,
    getFreeCapacity: () => Math.max(0, cap - used),
    getCapacity: () => cap,
    getUsedCapacity: (r?: string) => (r ? contents[r] ?? 0 : used)
  };
};

const haulerBody = (carry: number, move: number, opts: { carryBoost?: string; moveBoost?: string; damagedCarry?: number } = {}): any[] => [
  ...Array.from({ length: carry }, (_, idx) => ({
    type: C.CARRY,
    hits: idx < (opts.damagedCarry ?? 0) ? 0 : 100,
    ...(opts.carryBoost ? { boost: opts.carryBoost } : {})
  })),
  ...Array.from({ length: move }, () => ({
    type: C.MOVE,
    hits: 100,
    ...(opts.moveBoost ? { boost: opts.moveBoost } : {})
  }))
];

const minerBody = (work: number, carry: number, move: number): any[] => [
  ...Array.from({ length: work }, () => ({ type: C.WORK, hits: 100 })),
  ...Array.from({ length: carry }, () => ({ type: C.CARRY, hits: 100 })),
  ...Array.from({ length: move }, () => ({ type: C.MOVE, hits: 100 }))
];

const makeCreep = (
  id: string,
  job: string,
  body: any[],
  opts: { x?: number; y?: number; ttl?: number; spawning?: boolean; moveTo?: () => number } = {}
): any => ({
  id,
  name: id,
  my: true,
  spawning: opts.spawning ?? false,
  ticksToLive: opts.spawning ? undefined : opts.ttl ?? 1000,
  fatigue: 0,
  memory: { job },
  pos: posAt(opts.x ?? 32, opts.y ?? 28),
  room: {
    name: ROOM,
    lookForAt: () => [],
    lookForAtArea: () => [],
    getTerrain: () => ({ get: () => 0 })
  },
  body,
  store: makeStore({}, 1000),
  getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
  moveTo: opts.moveTo ?? (() => C.OK)
});

const makeLab = (
  id: string,
  x: number,
  y: number,
  mineralType: string | null,
  store: Record<string, number>,
  boostCalls: { creepId: string; parts?: number }[] = []
): any => ({
  id,
  pos: posAt(x, y),
  room: {
    name: ROOM,
    lookForAt: () => [],
    getTerrain: () => ({ get: () => 0 })
  },
  mineralType,
  cooldown: 0,
  store: makeStore(store, 5000),
  runReaction: () => C.OK,
  boostCreep: (creep: any, parts?: number) => {
    boostCalls.push({ creepId: creep.id, parts });
    return C.OK;
  }
});

const makeLabCtx = (creeps: any[], labs: any[], terminalStore: Record<string, number>): { ctx: any; labNode: WorldNode } => {
  const terminal: any = {
    id: "term1",
    pos: posAt(34, 29),
    store: makeStore(terminalStore, 300000)
  };
  const labNode: WorldNode = {
    id: `lab:${ROOM}`,
    kind: "labs",
    room: ROOM,
    x: 33,
    y: 27,
    labs,
    terminal,
    posts: [{ x: 33, y: 28 }]
  };
  const graph: any = {
    roomName: ROOM,
    rooms: { [ROOM]: { creeps } },
    nodes: { [labNode.id]: labNode },
    controllerNode: { id: `ctrl:${ROOM}`, kind: "controller", room: ROOM, x: 25, y: 10 }
  };
  return {
    ctx: { graph, sacs: [], onStation: new Map() },
    labNode
  };
};

const reactOps = (boost?: BoostRequest): any[] => [
  {
    kind: "react",
    inputs: {
      labNodeId: `lab:${ROOM}`,
      goal: { target: "OH", batch: 500 },
      rate: 1,
      ...(boost ? { boost } : {})
    }
  }
];

describe("boost pinned handoff", () => {
  const savedGlobals: Record<string, any> = {};
  const KEYS = ["BOOSTS", "REACTIONS", "REACTION_TIME", "CARRY", "MOVE", "WORK", "OK", "RESOURCE_ENERGY", "LAB_BOOST_ENERGY", "LAB_BOOST_MINERAL", "FIND_MY_CREEPS", "LOOK_CREEPS", "LOOK_STRUCTURES", "TERRAIN_MASK_WALL"];

  before(() => {
    for (const k of KEYS) savedGlobals[k] = (global as any)[k];
    (global as any).BOOSTS = C.BOOSTS;
    (global as any).REACTIONS = C.REACTIONS;
    (global as any).REACTION_TIME = C.REACTION_TIME;
    (global as any).CARRY = C.CARRY;
    (global as any).MOVE = C.MOVE;
    (global as any).WORK = C.WORK;
    (global as any).OK = C.OK;
    (global as any).RESOURCE_ENERGY = C.RESOURCE_ENERGY;
    (global as any).LAB_BOOST_ENERGY = C.LAB_BOOST_ENERGY;
    (global as any).LAB_BOOST_MINERAL = C.LAB_BOOST_MINERAL;
    (global as any).FIND_MY_CREEPS = C.FIND_MY_CREEPS;
    (global as any).LOOK_CREEPS = C.LOOK_CREEPS;
    (global as any).LOOK_STRUCTURES = C.LOOK_STRUCTURES;
    (global as any).TERRAIN_MASK_WALL = C.TERRAIN_MASK_WALL;
  });

  after(() => {
    for (const k of KEYS) (global as any)[k] = savedGlobals[k];
  });

  describe("pinnedBoostStale", () => {
    it("fires when pinned creep finishes boosting, takes damage below parts, dies, or drops to/below boostMinTtl", () => {
      const ops = reactOps({ mineral: "KH", creepId: "h1", parts: 23 });
      const boosted = makeCreep("h1", "haul:src:a->spawn:W0N0", haulerBody(23, 12, { carryBoost: "KH" }));
      assert.isTrue(pinnedBoostStale(100, 101, ops, [boosted]));

      const damaged = makeCreep("h1", "haul:src:a->spawn:W0N0", haulerBody(23, 12, { damagedCarry: 1 }));
      assert.isTrue(pinnedBoostStale(100, 101, ops, [damaged]));

      assert.isTrue(pinnedBoostStale(100, 101, ops, []));

      const minTtl = boostMinTtl("KH");
      const atMin = makeCreep("h1", "haul:src:a->spawn:W0N0", haulerBody(23, 12), { ttl: minTtl });
      assert.isTrue(pinnedBoostStale(100, 101, ops, [atMin]));
      const belowMin = makeCreep("h1", "haul:src:a->spawn:W0N0", haulerBody(23, 12), { ttl: minTtl - 1 });
      assert.isTrue(pinnedBoostStale(100, 101, ops, [belowMin]));
    });

    it("does not fire while pinned creep still needs boosting or is spawning", () => {
      const ops = reactOps({ mineral: "KH", creepId: "h1", parts: 23 });
      const waiting = makeCreep("h1", "haul:src:a->spawn:W0N0", haulerBody(23, 12), { ttl: boostMinTtl("KH") + 1 });
      assert.isFalse(pinnedBoostStale(100, 101, ops, [waiting]));

      const spawning = makeCreep("h1", "haul:src:a->spawn:W0N0", haulerBody(23, 12), { spawning: true });
      assert.isFalse(pinnedBoostStale(100, 101, ops, [spawning]));
    });

    it("prevents replan loops when cached tick is current or when no creepId is pinned", () => {
      const pinnedOps = reactOps({ mineral: "KH", creepId: "h1", parts: 23 });
      assert.isFalse(pinnedBoostStale(100, 100, pinnedOps, []));
      assert.isFalse(pinnedBoostStale(101, 100, pinnedOps, []));

      const unpinnedOps = reactOps({ mineral: "KH", parts: 23 });
      assert.isFalse(pinnedBoostStale(100, 101, unpinnedOps, []));

      const noBoostOps = reactOps(undefined);
      assert.isFalse(pinnedBoostStale(100, 101, noBoostOps, []));
      assert.isFalse(pinnedBoostStale(100, 101, [], []));
    });
  });

  describe("boostDemandNeedsReplan", () => {
    const mineOp = (id: string, minerals: ResourceConstant[]) => ({
      id,
      kind: "mine",
      inputs: { boost: { minerals } }
    });
    const reactOpEntry = (boost: { mineral: ResourceConstant; creepId?: string; parts: number } | undefined) => ({
      id: `react:lab:${ROOM}`,
      kind: "react",
      inputs: { boost }
    });
    const makeLabNodeFor = (store: Record<string, number>, labs: StructureLab[] = []) => {
      const { labNode } = makeLabCtx([], labs.length ? labs : [makeLab("l0", 33, 27, null, { energy: 1000 })], store);
      return labNode;
    };

    it("fires when a spawning creep on a boosted op needs a boost and react has none or is absent", () => {
      const spawningMiner = makeCreep("m1", "mine:src:s1", minerBody(4, 2), { spawning: true });
      const labNode = makeLabNodeFor({ energy: 10000, UO: 120 });
      assert.isTrue(
        boostDemandNeedsReplan(100, 101, [mineOp("mine:src:s1", ["UO"]), reactOpEntry(undefined)], [spawningMiner], labNode)
      );
      assert.isTrue(boostDemandNeedsReplan(100, 101, [mineOp("mine:src:s1", ["UO"])], [spawningMiner], labNode));
    });

    it("does not fire when stock or energy is insufficient, or when cachedTick is current", () => {
      const spawningMiner = makeCreep("m1", "mine:src:s1", minerBody(4, 2), { spawning: true });
      const lowMineral = makeLabNodeFor({ energy: 10000, UO: 90 });
      const lowEnergy = makeLabNodeFor({ energy: 10, UO: 1000 }, [makeLab("l0", 33, 27, null, { energy: 10 })]);
      const ops = [mineOp("mine:src:s1", ["UO"]), reactOpEntry(undefined)];
      assert.isFalse(boostDemandNeedsReplan(100, 101, ops, [spawningMiner], lowMineral));
      assert.isFalse(boostDemandNeedsReplan(100, 101, ops, [spawningMiner], lowEnergy));

      const okLab = makeLabNodeFor({ energy: 10000, UO: 1000 });
      assert.isFalse(boostDemandNeedsReplan(101, 101, ops, [spawningMiner], okLab));
    });

    it("does not fire when react already prepares the boost or while another eligible creep still needs the active one", () => {
      const spawningMiner = makeCreep("m1", "mine:src:s1", minerBody(4, 2), { spawning: true });
      const waitingHauler = makeCreep("h1", "haul:src:s1->spawn:W0N0", haulerBody(6, 3), { ttl: 1200 });
      const labNode = makeLabNodeFor({ energy: 10000, UO: 1000, KH: 1000 });
      const ops = [
        mineOp("mine:src:s1", ["UO"]),
        mineOp("haul:src:s1->spawn:W0N0", ["KH"]),
        reactOpEntry({ mineral: "KH", parts: 6 })
      ];
      // Already preparing UO -> false
      assert.isFalse(
        boostDemandNeedsReplan(
          100,
          101,
          [mineOp("mine:src:s1", ["UO"]), reactOpEntry({ mineral: "UO", parts: 4 })],
          [spawningMiner],
          labNode
        )
      );
      // Hauler still needs KH -> do not yank lab away mid-load
      assert.isFalse(boostDemandNeedsReplan(100, 101, ops, [spawningMiner, waitingHauler], labNode));
      // Once hauler is boosted, switch immediately to spawning miner's UO
      const boostedHauler = makeCreep("h1", "haul:src:s1->spawn:W0N0", haulerBody(6, 3, { carryBoost: "KH" }), {
        ttl: 1200
      });
      assert.isTrue(boostDemandNeedsReplan(100, 101, ops, [spawningMiner, boostedHauler], labNode));
    });
  });

  describe("reactOp.prepare pinned handoff", () => {
    it("keeps boostLab and holds waiting same-size hauler without boosting wrong creep when pinned creep finishes", () => {
      const boostCalls: { creepId: string; parts?: number }[] = [];
      const lab = makeLab("l0", 33, 27, "KH", { KH: 1500, energy: 1000 }, boostCalls);
      const tender = makeCreep("t1", `react:lab:${ROOM}`, minerBody(0, 4, 2), { x: 33, y: 28 });
      const done = makeCreep("h1", "haul:src:a->spawn:W0N0", haulerBody(23, 12, { carryBoost: "KH" }), { x: 32, y: 27 });
      const waiting = makeCreep("h2", "haul:src:b->spawn:W0N0", haulerBody(23, 12), { x: 32, y: 28 });
      const { ctx, labNode } = makeLabCtx([tender, done, waiting], [lab], { energy: 10000, KH: 3000 });

      reactOp.prepare(ctx, {
        labNodeId: labNode.id,
        goal: null,
        rate: 1,
        boost: { mineral: "KH", creepId: "h1", parts: 23 },
        crew: { good: "crew", at: labNode.id, rate: 1, body: { work: 0, carry: 4, move: 2 }, walk: 5, arrivalTtl: 1400, deliveryTicks: 20, spawnNodeId: `spawn:${ROOM}` }
      } as any);

      assert.equal(labNode.labPlan?.boostLab, "l0");
      assert.isUndefined(labNode.labPlan?.boostFor);
      assert.deepEqual(boostCalls, []);
      assert.isTrue(stepBoost(waiting, { minerals: ["KH", "ZO"], labNode }, labNode.labs, labNode.posts));
    });

    it("keeps boostLab and does not partial-boost a smaller hauler when pinned larger hauler finishes", () => {
      const boostCalls: { creepId: string; parts?: number }[] = [];
      const lab = makeLab("l0", 33, 27, "KH", { KH: 1500, energy: 1000 }, boostCalls);
      const tender = makeCreep("t1", `react:lab:${ROOM}`, minerBody(0, 4, 2), { x: 33, y: 28 });
      const done = makeCreep("h1", "haul:src:a->spawn:W0N0", haulerBody(31, 16, { carryBoost: "KH" }), { x: 32, y: 27 });
      const smaller = makeCreep("h2", "haul:src:b->spawn:W0N0", haulerBody(11, 6), { x: 32, y: 28 });
      const { ctx, labNode } = makeLabCtx([tender, done, smaller], [lab], { energy: 10000, KH: 3000 });

      reactOp.prepare(ctx, {
        labNodeId: labNode.id,
        goal: null,
        rate: 1,
        boost: { mineral: "KH", creepId: "h1", parts: 31 },
        crew: { good: "crew", at: labNode.id, rate: 1, body: { work: 0, carry: 4, move: 2 }, walk: 5, arrivalTtl: 1400, deliveryTicks: 20, spawnNodeId: `spawn:${ROOM}` }
      } as any);

      assert.equal(labNode.labPlan?.boostLab, "l0");
      assert.isUndefined(labNode.labPlan?.boostFor);
      assert.deepEqual(boostCalls, []);
      assert.isTrue(stepBoost(smaller, { minerals: ["KH", "ZO"], labNode }, labNode.labs, labNode.posts));
    });

    it("keeps boostLab when pinned creep died and another eligible hauler is waiting", () => {
      const boostCalls: { creepId: string; parts?: number }[] = [];
      const lab = makeLab("l0", 33, 27, "KH", { KH: 1500, energy: 1000 }, boostCalls);
      const tender = makeCreep("t1", `react:lab:${ROOM}`, minerBody(0, 4, 2), { x: 33, y: 28 });
      const waiting = makeCreep("h2", "haul:src:b->spawn:W0N0", haulerBody(23, 12), { x: 32, y: 28 });
      const { ctx, labNode } = makeLabCtx([tender, waiting], [lab], { energy: 10000, KH: 3000 });

      reactOp.prepare(ctx, {
        labNodeId: labNode.id,
        goal: null,
        rate: 1,
        boost: { mineral: "KH", creepId: "h1", parts: 23 },
        crew: { good: "crew", at: labNode.id, rate: 1, body: { work: 0, carry: 4, move: 2 }, walk: 5, arrivalTtl: 1400, deliveryTicks: 20, spawnNodeId: `spawn:${ROOM}` }
      } as any);

      assert.equal(labNode.labPlan?.boostLab, "l0");
      assert.isUndefined(labNode.labPlan?.boostFor);
      assert.deepEqual(boostCalls, []);
    });

    it("drops boostLab when pinned creep finishes and no other eligible hauler is waiting", () => {
      const lab = makeLab("l0", 33, 27, "KH", { KH: 1500, energy: 1000 });
      const tender = makeCreep("t1", `react:lab:${ROOM}`, minerBody(0, 30, 15), { x: 33, y: 28 });
      const filler = makeCreep("f1", `fill:spawn:${ROOM}`, minerBody(0, 30, 15), { x: 30, y: 28 });
      const miner = makeCreep("m1", "mine:src:a", minerBody(5, 1, 1), { x: 31, y: 28 });
      const done = makeCreep("h1", "haul:src:a->spawn:W0N0", haulerBody(23, 12, { carryBoost: "KH" }), { x: 32, y: 27 });
      const expiring = makeCreep("h2", "haul:src:b->spawn:W0N0", haulerBody(23, 12), { x: 32, y: 28, ttl: boostMinTtl("KH") });
      const { ctx, labNode } = makeLabCtx([tender, filler, miner, done, expiring], [lab], { energy: 10000, KH: 3000 });

      reactOp.prepare(ctx, {
        labNodeId: labNode.id,
        goal: null,
        rate: 1,
        boost: { mineral: "KH", creepId: "h1", parts: 23 },
        crew: { good: "crew", at: labNode.id, rate: 1, body: { work: 0, carry: 4, move: 2 }, walk: 5, arrivalTtl: 1400, deliveryTicks: 20, spawnNodeId: `spawn:${ROOM}` }
      } as any);

      assert.isUndefined(labNode.labPlan?.boostLab);
    });

    it("sends no more creeps to the lab than there are doses, the youngest first, and the rest keep working", () => {
      const going = (stock: number): string[] => {
        const lab = makeLab("l0", 33, 27, "KH", { KH: 100, energy: 1000 });
        const tender = makeCreep("t1", `react:lab:${ROOM}`, minerBody(0, 4, 2), { x: 33, y: 28 });
        const job = "haul:src:a->spawn:W0N0";
        const haulers = [
          makeCreep("old", job, haulerBody(20, 10), { x: 20, y: 28, ttl: 700 }),
          makeCreep("young", job, haulerBody(20, 10), { x: 12, y: 28, ttl: 1400 })
        ];
        const { ctx, labNode } = makeLabCtx([tender, ...haulers], [lab], { energy: 10000, KH: stock - 100 });
        reactOp.prepare(ctx, {
          labNodeId: labNode.id,
          goal: null,
          rate: 1,
          boost: { mineral: "KH", parts: 20 },
          crew: { good: "crew", at: labNode.id, rate: 1, body: { work: 0, carry: 4, move: 2 }, walk: 5, arrivalTtl: 1400, deliveryTicks: 20, spawnNodeId: `spawn:${ROOM}` }
        } as any);
        return haulers
          .filter(h => stepBoost(h, { minerals: ["KH"], labNode }, labNode.labs, labNode.posts))
          .map(h => h.id);
      };
      assert.deepEqual(going(600), ["young"]);
      assert.deepEqual(going(1100), ["young"]);
      assert.deepEqual(going(1200), ["old", "young"]);
    });

    it("still boosts only the pinned creep while it needs boosting", () => {
      const boostCalls: { creepId: string; parts?: number }[] = [];
      const lab = makeLab("l0", 33, 27, "KH", { KH: 1500, energy: 1000 }, boostCalls);
      const tender = makeCreep("t1", `react:lab:${ROOM}`, minerBody(0, 4, 2), { x: 33, y: 28 });
      const pinned = makeCreep("h1", "haul:src:a->spawn:W0N0", haulerBody(13, 7), { x: 32, y: 27 });
      const other = makeCreep("h2", "haul:src:b->spawn:W0N0", haulerBody(23, 12), { x: 33, y: 26 });
      const { ctx, labNode } = makeLabCtx([tender, pinned, other], [lab], { energy: 10000, KH: 3000 });

      reactOp.prepare(ctx, {
        labNodeId: labNode.id,
        goal: null,
        rate: 1,
        boost: { mineral: "KH", creepId: "h1", parts: 13 },
        crew: { good: "crew", at: labNode.id, rate: 1, body: { work: 0, carry: 4, move: 2 }, walk: 5, arrivalTtl: 1400, deliveryTicks: 20, spawnNodeId: `spawn:${ROOM}` }
      } as any);

      assert.equal(labNode.labPlan?.boostLab, "l0");
      assert.equal(labNode.labPlan?.boostFor, "h1");
      assert.deepEqual(boostCalls, [{ creepId: "h1", parts: 13 }]);
    });
  });
});

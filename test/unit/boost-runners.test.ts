/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import {
  BOOST_MIN_TTL,
  boostMinTtl,
  nextBoostMineral,
  reactOp,
  stepBoost,
  unboostedParts,
  unboostedWorkParts
} from "../../src/ops/defs/react";
import { runUpgrading, upgradeOp } from "../../src/ops/defs/upgrade";
import { mineOp, runSourceMining } from "../../src/ops/defs/mine";
import { haulOp, haulRun, runHauling } from "../../src/ops/defs/haul";
import { roadHaulOp } from "../../src/ops/defs/roadHaul";
import { huntOp, runHunting } from "../../src/ops/defs/hunt";
import { buildOp, runBuilding } from "../../src/ops/defs/build";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const ROOM = "W0N0";
const OTHER_ROOM = "W1N0";

const posAt = (x: number, y: number, roomName = ROOM): any => ({
  x,
  y,
  roomName,
  getRangeTo: (a: any, b?: number) =>
    Math.max(Math.abs(x - (typeof a === "number" ? a : a.x)), Math.abs(y - (typeof a === "number" ? b! : a.y))),
  inRangeTo: (a: any, r: number) => Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= r,
  isNearTo: (a: any) => Math.max(Math.abs(x - (a.pos ? a.pos.x : a.x)), Math.abs(y - (a.pos ? a.pos.y : a.y))) <= 1,
  getDirectionTo: () => 1,
  findClosestByPath: (arr: any[]) => arr[0] ?? null,
  findClosestByRange: () => null
});

const makeBody = (counts: Partial<Record<string, number>>, boosts: Partial<Record<string, string>> = {}): any[] => {
  const parts: any[] = [];
  for (const [type, n] of Object.entries(counts)) {
    for (let i = 0; i < (n ?? 0); i++) {
      parts.push({ type, hits: 100, ...(boosts[type] ? { boost: boosts[type] } : {}) });
    }
  }
  return parts;
};

const makeLab = (
  id: string,
  x: number,
  y: number,
  opts: {
    mineralType?: string | null;
    store?: Record<string, number>;
    room?: any;
    cooldown?: number;
    boostCreep?: (creep: any, count?: number) => number;
  } = {}
): any => ({
  id,
  pos: posAt(x, y),
  mineralType: opts.mineralType ?? null,
  store: opts.store ?? {},
  cooldown: opts.cooldown ?? 0,
  room: opts.room,
  boostCreep: opts.boostCreep ?? (() => C.OK),
  runReaction: () => C.OK
});

const makeRoom = (name = ROOM, creeps: any[] = []): any => ({
  name,
  getTerrain: () => ({ get: () => 0 }),
  lookForAt: () => [],
  lookForAtArea: () => [],
  find: (type: number) => (type === C.FIND_MY_CREEPS ? creeps : [])
});

const makeCreep = (
  id: string,
  x: number,
  y: number,
  body: any[],
  opts: {
    roomName?: string;
    room?: any;
    ttl?: number;
    spawning?: boolean;
    energy?: number;
    capacity?: number;
    memory?: Record<string, any>;
    moves?: any[][];
  } = {}
): any => {
  const roomName = opts.roomName ?? ROOM;
  const energy = opts.energy ?? 0;
  const capacity = opts.capacity ?? 200;
  const moves = opts.moves ?? [];
  return {
    id,
    name: id,
    my: true,
    spawning: opts.spawning ?? false,
    ticksToLive: opts.ttl ?? 1200,
    fatigue: 0,
    hits: body.length * 100,
    hitsMax: body.length * 100,
    memory: opts.memory ?? {},
    pos: posAt(x, y, roomName),
    room: opts.room ?? makeRoom(roomName),
    body,
    store: {
      energy,
      getCapacity: () => capacity,
      getFreeCapacity: () => Math.max(0, capacity - energy),
      getUsedCapacity: () => energy
    },
    getActiveBodyparts: (part: string) => body.filter(p => p.type === part && p.hits > 0).length,
    moveTo: (...args: any[]) => {
      moves.push(args);
      return C.OK;
    },
    move: () => C.OK,
    harvest: () => C.OK,
    pickup: () => C.OK,
    withdraw: () => C.OK,
    transfer: () => C.OK,
    drop: () => C.OK,
    build: () => C.OK,
    upgradeController: () => C.OK,
    attack: () => C.OK,
    heal: () => C.OK
  };
};

const makeLabNode = (labs: any[], opts: { boostLab?: string; boostReady?: boolean; boostFor?: string; termStore?: Record<string, number> } = {}): any => ({
  id: "lab:W0N0",
  kind: "lab",
  room: ROOM,
  x: 10,
  y: 10,
  edges: {},
  spots: 2,
  live: true,
  bufferedEnergy: 0,
  labs,
  posts: [
    { x: 11, y: 11 },
    { x: 12, y: 11 }
  ],
  terminal: { id: "term", pos: posAt(10, 11), store: opts.termStore ?? { energy: 5000, GH: 1000, UO: 1000, KH: 1000, ZO: 1000, UH: 1000, LH: 1000 } },
  labPlan: opts.boostLab
    ? {
        make: null,
        reactions: [],
        orders: [],
        boostLab: opts.boostLab,
        boostReady: opts.boostReady ?? true,
        boostFor: opts.boostFor
      }
    : undefined
});

describe("boost runners (Boost Slice 2)", () => {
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
      x: number;
      y: number;
      roomName: string;
      constructor(x: number, y: number, roomName: string) {
        this.x = x;
        this.y = y;
        this.roomName = roomName;
      }
    };
    g.Game = {
      time: 500,
      cpu: { getUsed: () => 0 },
      rooms: { [ROOM]: makeRoom(ROOM), [OTHER_ROOM]: makeRoom(OTHER_ROOM) },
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

  describe("unboostedParts and boostMinTtl", () => {
    it("counts unboosted living parts across WORK, CARRY, MOVE, ATTACK and skips dead/boosted", () => {
      const body = [
        { type: C.WORK, hits: 100 },
        { type: C.WORK, hits: 100, boost: "GH" },
        { type: C.WORK, hits: 0 },
        { type: C.CARRY, hits: 100 },
        { type: C.CARRY, hits: 100 },
        { type: C.MOVE, hits: 100 },
        { type: C.MOVE, hits: 100, boost: "ZO" },
        { type: C.ATTACK, hits: 100 },
        { type: C.ATTACK, hits: 100 },
        { type: C.ATTACK, hits: 0 }
      ];
      const creep = makeCreep("c1", 20, 20, body);
      assert.equal(unboostedParts(creep, C.WORK), 1);
      assert.equal(unboostedWorkParts(creep), 1);
      assert.equal(unboostedParts(creep, C.CARRY), 2);
      assert.equal(unboostedParts(creep, C.MOVE), 1);
      assert.equal(unboostedParts(creep, C.ATTACK), 2);

      const spawning = makeCreep("c2", 20, 20, [{ type: C.WORK, hits: 0 }, { type: C.CARRY, hits: 0 }], { spawning: true });
      assert.equal(unboostedParts(spawning, C.WORK), 1);
      assert.equal(unboostedWorkParts(spawning), 1);
      assert.equal(unboostedParts(spawning, C.CARRY), 1);
    });

    it("rejects dying creeps at ttl <= 420 and allows fresh creeps", () => {
      assert.isAtLeast(BOOST_MIN_TTL, 420);
      assert.isAtLeast(boostMinTtl(), 420);
      assert.isAtLeast(boostMinTtl("GH"), 420);
      assert.isAtMost(boostMinTtl("GH"), 600);
      assert.isAtLeast(boostMinTtl("KH"), 420);
      assert.isAtLeast(boostMinTtl("ZO"), 420);

      const dying = makeCreep("dying", 20, 20, makeBody({ work: 4 }), { ttl: 420 });
      assert.isNull(nextBoostMineral(dying, { mineral: "GH" }));
      const fresh = makeCreep("fresh", 20, 20, makeBody({ work: 4 }), { ttl: 1200 });
      assert.equal(nextBoostMineral(fresh, { mineral: "GH" }), "GH");
    });
  });

  describe("nextBoostMineral and stepBoost", () => {
    it("boosts multi-compound creeps sequentially (KH then ZO) and releases once done", () => {
      const posts = [
        { x: 11, y: 11 },
        { x: 12, y: 11 }
      ];
      const labKH = makeLab("labKH", 10, 10, {
        mineralType: "KH",
        store: { KH: 300, energy: 200 },
        room: makeRoom(ROOM)
      });
      const labZO = makeLab("labZO", 30, 30, {
        mineralType: "ZO",
        store: { ZO: 300, energy: 200 },
        room: makeRoom(ROOM)
      });
      const labs = [labKH, labZO];
      const boost = { minerals: ["KH", "ZO"] as ResourceConstant[] };

      const moves1: any[][] = [];
      const plain = makeCreep("h1", 20, 20, makeBody({ carry: 4, move: 4 }), { moves: moves1 });
      assert.equal(nextBoostMineral(plain, boost), "KH");
      assert.isTrue(stepBoost(plain, boost, labs, posts, { next: true, ready: true }));
      assert.isAbove(moves1.length, 0);
      const firstTarget = moves1[0];
      const firstDistToKH = Math.max(
        Math.abs((firstTarget[0]?.pos?.x ?? firstTarget[0]) - labKH.pos.x),
        Math.abs((firstTarget[0]?.pos?.y ?? firstTarget[1]) - labKH.pos.y)
      );
      assert.isAtMost(firstDistToKH, 1);

      const moves2: any[][] = [];
      const halfBoosted = makeCreep("h1", 20, 20, makeBody({ carry: 4, move: 4 }, { carry: "KH" }), { moves: moves2 });
      assert.equal(nextBoostMineral(halfBoosted, boost), "ZO");
      assert.isTrue(stepBoost(halfBoosted, boost, labs, posts, { next: true, ready: true }));
      assert.isAbove(moves2.length, 0);
      const secondTarget = moves2[0];
      const secondDistToZO = Math.max(
        Math.abs((secondTarget[0]?.pos?.x ?? secondTarget[0]) - labZO.pos.x),
        Math.abs((secondTarget[0]?.pos?.y ?? secondTarget[1]) - labZO.pos.y)
      );
      assert.isAtMost(secondDistToZO, 1);

      const moves3: any[][] = [];
      const fullBoosted = makeCreep("h1", 20, 20, makeBody({ carry: 4, move: 4 }, { carry: "KH", move: "ZO" }), {
        moves: moves3
      });
      assert.isNull(nextBoostMineral(fullBoosted, boost));
      assert.isFalse(stepBoost(fullBoosted, boost, labs, posts, { next: true, ready: true }));
      assert.lengthOf(moves3, 0);
    });

    it("returns false for dying creep, spawning creep, or missing matching lab", () => {
      const labKH = makeLab("labKH", 10, 10, { mineralType: "KH", store: { KH: 300, energy: 200 }, room: makeRoom(ROOM) });
      const boost = { minerals: ["KH", "ZO"] as ResourceConstant[] };

      const dying = makeCreep("d1", 20, 20, makeBody({ carry: 4, move: 4 }), { ttl: 420 });
      assert.isFalse(stepBoost(dying, boost, [labKH], [], { next: true, ready: true }));

      const spawning = makeCreep("s1", 20, 20, makeBody({ carry: 4, move: 4 }), { spawning: true });
      assert.equal(nextBoostMineral(spawning, boost), "KH");
      assert.isFalse(stepBoost(spawning, boost, [labKH], [], { next: true, ready: true }));

      const needZO = makeCreep("z1", 20, 20, makeBody({ carry: 4, move: 4 }, { carry: "KH" }));
      assert.isFalse(stepBoost(needZO, boost, [labKH], [], { next: true, ready: true }));
    });

    it("preserves FIX-LAB-JAM tile rules by never parking on tender posts when another tile is open", () => {
      const posts = [
        { x: 11, y: 11 },
        { x: 12, y: 11 }
      ];
      const room = {
        name: ROOM,
        getTerrain: () => ({ get: () => 0 }),
        lookForAt: (type: string, x: number, y: number) =>
          type === C.LOOK_STRUCTURES && x === 10 && y === 10 ? [{ structureType: C.STRUCTURE_LAB }] : [],
        lookForAtArea: () => [],
        find: () => []
      };
      const labKH = makeLab("labKH", 10, 10, { mineralType: "KH", store: { KH: 300, energy: 200 }, room });
      const moves: any[][] = [];
      const onPost = makeCreep("h1", 11, 11, makeBody({ carry: 4, move: 4 }), { room, moves });
      assert.isTrue(stepBoost(onPost, { minerals: ["KH"] }, [labKH], posts, { next: true, ready: true }));
      assert.isAbove(moves.length, 0);
      assert.notDeepEqual(moves[0].slice(0, 2), [11, 11]);
    });

    it("reactOp.prepare matches non-WORK boosts (CARRY, MOVE, ATTACK) and protects upgrade-only WORK boosts", () => {
      const makeCtx = (node: any, creeps: any[]): any => ({
        graph: {
          roomName: ROOM,
          nodes: { [node.id]: node },
          controllerNode: { id: "ctrl:W0N0" },
          rooms: { [ROOM]: { creeps } }
        }
      });
      const baseCrew = { rate: 1, body: { work: 0, carry: 4, move: 4 }, walk: 5, arrivalTtl: 1000, deliveryTicks: 20, spawnNodeId: "spawn" };

      const boostedCalls: string[] = [];
      const lab = makeLab("l1", 10, 10, {
        mineralType: "KH",
        store: { KH: 600, energy: 400 },
        room: makeRoom(ROOM),
        boostCreep: c => {
          boostedCalls.push(c.id);
          return C.OK;
        }
      });
      const node = makeLabNode([lab]);
      const tender = makeCreep("t1", 11, 11, makeBody({ carry: 2, move: 2 }), { memory: { job: "react:lab:W0N0" } });
      const hauler = makeCreep("h1", 10, 11, makeBody({ carry: 4, move: 4 }), { memory: { job: "haul:s->hub" } });
      reactOp.prepare!(makeCtx(node, [tender, hauler]), {
        crew: baseCrew as any,
        labNodeId: node.id,
        goal: null,
        rate: 0,
        boost: { mineral: "KH", creepId: "h1", parts: 4 }
      });
      assert.deepEqual(boostedCalls, ["h1"]);

      const hunterCalls: string[] = [];
      const labUH = makeLab("lUH", 10, 10, {
        mineralType: "UH",
        store: { UH: 600, energy: 400 },
        room: makeRoom(ROOM),
        boostCreep: c => {
          hunterCalls.push(c.id);
          return C.OK;
        }
      });
      const nodeUH = makeLabNode([labUH]);
      const hunter = makeCreep("hunt1", 10, 11, makeBody({ attack: 4, move: 4 }), { memory: { job: "hunt:W1N1" } });
      reactOp.prepare!(makeCtx(nodeUH, [tender, hunter]), {
        crew: baseCrew as any,
        labNodeId: nodeUH.id,
        goal: null,
        rate: 0,
        boost: { mineral: "UH", parts: 4 }
      });
      assert.deepEqual(hunterCalls, ["hunt1"]);

      const ghCalls: string[] = [];
      const labGH = makeLab("lGH", 10, 10, {
        mineralType: "GH",
        store: { GH: 600, energy: 400 },
        room: makeRoom(ROOM),
        boostCreep: c => {
          ghCalls.push(c.id);
          return C.OK;
        }
      });
      const nodeGH = makeLabNode([labGH]);
      const miner = makeCreep("m1", 10, 11, makeBody({ work: 4, move: 2 }), { memory: { job: "mine:src1" } });
      reactOp.prepare!(makeCtx(nodeGH, [tender, miner]), {
        crew: baseCrew as any,
        labNodeId: nodeGH.id,
        goal: null,
        rate: 0,
        boost: { mineral: "GH", parts: 4 }
      });
      assert.deepEqual(ghCalls, []);
    });
  });

  describe("wired runners route to boost lab when boost is supplied and stay identical when omitted", () => {
    const baseLabSetup = (mineral: string) => {
      const lab = makeLab("lab1", 10, 10, {
        mineralType: mineral,
        store: { [mineral]: 600, energy: 400 },
        room: makeRoom(ROOM)
      });
      return makeLabNode([lab], { boostLab: "lab1", boostReady: true, boostFor: "c1" });
    };

    const dummyCrew: any = { rate: 1, body: { work: 2, carry: 2, move: 2 }, walk: 5, arrivalTtl: 1000, deliveryTicks: 20, spawnNodeId: "spawn" };

    it("upgrade routes to boost lab with minerals[] and upgrades normally without boost", () => {
      const ctrl = { id: "ctrlObj", level: 6, my: true, pos: posAt(25, 10) };
      const ctrlNode: any = { id: "ctrl", kind: "controller", room: ROOM, x: 25, y: 10, edges: {}, spots: 8, live: true, bufferedEnergy: 0, controller: ctrl };
      const labNode = baseLabSetup("GH");

      const boostMoves: any[][] = [];
      const boosted = makeCreep("c1", 25, 12, makeBody({ work: 4, carry: 2, move: 2 }), { energy: 50, memory: { d: true }, moves: boostMoves });
      const boostRep = runUpgrading(ctrlNode, ctrlNode, boosted, null, { minerals: ["GH"], labNode });
      assert.equal(boostRep.gave[0].amount, 0);
      assert.isAbove(boostMoves.length, 0);

      const plainMoves: any[][] = [];
      const plain = makeCreep("c1", 25, 12, makeBody({ work: 4, carry: 2, move: 2 }), { energy: 50, memory: { d: true }, moves: plainMoves });
      const plainRep = runUpgrading(ctrlNode, ctrlNode, plain);
      assert.equal(plainRep.gave[0].amount, 4);
      assert.lengthOf(plainMoves, 0);

      const opMoves: any[][] = [];
      const opCreep = makeCreep("c1", 25, 12, makeBody({ work: 4, carry: 2, move: 2 }), { energy: 50, memory: { d: true }, moves: opMoves });
      const opRep = upgradeOp.run(
        { graph: { roomName: ROOM, nodes: { ctrl: ctrlNode, [labNode.id]: labNode }, labNode, spawnNode: null } } as any,
        { crew: dummyCrew, supply: { good: "energy", at: "ctrl", rate: 10 }, dist: 1, controllerNodeId: "ctrl", eachCap: 10, boost: { minerals: ["GH"] } } as any,
        opCreep
      );
      assert.equal(opRep?.gave[0].amount, 0);
      assert.isAbove(opMoves.length, 0);
    });

    it("mine routes to boost lab with boost and harvests normally without boost", () => {
      const src = { id: "srcObj", energy: 3000, pos: posAt(35, 35) };
      const srcNode: any = { id: "src", kind: "source", room: ROOM, x: 35, y: 35, edges: {}, spots: 3, live: true, bufferedEnergy: 0, source: src };
      const labNode = baseLabSetup("UO");

      const boostMoves: any[][] = [];
      const cBoost = makeCreep("c1", 34, 35, makeBody({ work: 2, carry: 1, move: 1 }), { moves: boostMoves });
      const bRep = runSourceMining(srcNode, cBoost, [], [], srcNode.id, { mineral: "UO", labNode });
      assert.equal(bRep.gave[0].amount, 0);
      assert.isAbove(boostMoves.length, 0);

      const plainMoves: any[][] = [];
      const cPlain = makeCreep("c1", 34, 35, makeBody({ work: 2, carry: 1, move: 1 }), { moves: plainMoves });
      const pRep = runSourceMining(srcNode, cPlain);
      assert.isAbove(pRep.gave[0].amount, 0);
      assert.lengthOf(plainMoves, 0);

      const opMoves: any[][] = [];
      const cOp = makeCreep("c1", 34, 35, makeBody({ work: 2, carry: 1, move: 1 }), { moves: opMoves });
      const opRep = mineOp.run(
        { graph: { roomName: ROOM, nodes: { src: srcNode, [labNode.id]: labNode }, labNode, rooms: { [ROOM]: { creeps: [cOp] } } } } as any,
        { crew: dummyCrew, sourceNodeId: "src", sourceRate: 10, boost: { mineral: "UO", labNodeId: labNode.id } } as any,
        cOp
      );
      assert.equal(opRep?.gave[0].amount, 0);
      assert.isAbove(opMoves.length, 0);
    });

    it("haul and roadHaul route sequentially to boost labs and haul normally without boost", () => {
      const fromNode: any = { id: "src", kind: "source", room: ROOM, x: 35, y: 35, edges: {}, spots: 3, live: true, bufferedEnergy: 500 };
      const toNode: any = { id: "hub", kind: "spawn", room: ROOM, x: 25, y: 25, edges: {}, spots: 4, live: true, bufferedEnergy: 0, refills: [] };
      const labKH = makeLab("labKH", 10, 10, { mineralType: "KH", store: { KH: 600, energy: 400 }, room: makeRoom(ROOM) });
      const labNode = makeLabNode([labKH], { boostLab: "labKH", boostReady: true, boostFor: "c1" });

      const boostMoves: any[][] = [];
      const cBoost = makeCreep("c1", 25, 25, makeBody({ carry: 4, move: 4 }), { energy: 200, memory: { d: true }, moves: boostMoves });
      const bRep = runHauling(fromNode, toNode, cBoost, 10, 20, 0, { minerals: ["KH", "ZO"], labNode });
      assert.equal(bRep.gave[0].amount, 0);
      assert.isAbove(boostMoves.length, 0);

      const cPlain = makeCreep("c1", 25, 25, makeBody({ carry: 4, move: 4 }), { energy: 200, memory: { d: true } });
      const pRep = runHauling(fromNode, toNode, cPlain, 10, 20, 0);
      assert.equal(pRep.gave[0].amount, 200);

      const graph: any = { roomName: ROOM, nodes: { src: fromNode, hub: toNode, [labNode.id]: labNode }, labNode };
      const haulMoves: any[][] = [];
      const cHaul = makeCreep("c1", 25, 25, makeBody({ carry: 4, move: 4 }), { energy: 200, memory: { d: true }, moves: haulMoves });
      const hRep = haulOp.run(
        { graph } as any,
        { crew: dummyCrew, supply: { good: "energy", at: "src", rate: 10 }, toNodeId: "hub", dist: 10, boost: { minerals: ["KH", "ZO"] } } as any,
        cHaul
      );
      assert.equal(hRep?.gave[0].amount, 0);
      assert.isAbove(haulMoves.length, 0);

      const roadMoves: any[][] = [];
      const cRoad = makeCreep("c1", 25, 25, makeBody({ carry: 4, move: 2 }), { energy: 200, memory: { d: true }, moves: roadMoves });
      const rRep = roadHaulOp.run(
        { graph } as any,
        { crew: dummyCrew, supply: { good: "energy", at: "src", rate: 10 }, toNodeId: "hub", dist: 10, tiles: 10, boost: { minerals: ["KH", "ZO"] } } as any,
        cRoad
      );
      assert.equal(rRep?.gave[0].amount, 0);
      assert.isAbove(roadMoves.length, 0);

      const cRoadPlain = makeCreep("c1", 25, 25, makeBody({ carry: 4, move: 2 }), { energy: 200, memory: { d: true } });
      const rpRep = haulRun(graph, { supply: { at: "src" }, toNodeId: "hub", dist: 10 }, cRoadPlain, true, 10);
      assert.equal(rpRep?.gave[0].amount, 200);
    });

    it("hunt routes to boost lab in home room and hunts normally without boost", () => {
      const labNode = baseLabSetup("UH");
      const boostMoves: any[][] = [];
      const cBoost = makeCreep("c1", 25, 25, makeBody({ attack: 4, move: 4 }), { moves: boostMoves });
      const bRep = runHunting(OTHER_ROOM, undefined, cBoost, { mineral: "UH", labNode });
      assert.equal(bRep.gave[0].amount, 0);
      assert.isAbove(boostMoves.length, 0);
      const tx = boostMoves[0][0]?.pos?.x ?? boostMoves[0][0];
      const ty = boostMoves[0][0]?.pos?.y ?? boostMoves[0][1];
      assert.isAtMost(Math.max(Math.abs(tx - 10), Math.abs(ty - 10)), 1);

      const opMoves: any[][] = [];
      const cOp = makeCreep("c1", 25, 25, makeBody({ attack: 4, move: 4 }), { moves: opMoves });
      huntOp.run(
        { graph: { roomName: ROOM, nodes: { [labNode.id]: labNode }, labNode, dens: {} } } as any,
        { crew: dummyCrew, room: OTHER_ROOM, lairs: 2, boost: { mineral: "UH" } } as any,
        cOp
      );
      assert.isAbove(opMoves.length, 0);

      const plainMoves: any[][] = [];
      const cPlain = makeCreep("c1", 25, 25, makeBody({ attack: 4, move: 4 }), { moves: plainMoves });
      runHunting(OTHER_ROOM, undefined, cPlain);
      assert.isAbove(plainMoves.length, 0);
      assert.equal(plainMoves[0][0]?.roomName, OTHER_ROOM);
    });

    it("build routes to boost lab when boost is supplied and builds normally without boost", () => {
      const site: any = {
        id: "site1",
        structureType: C.STRUCTURE_EXTENSION,
        progress: 0,
        progressTotal: 3000,
        pos: posAt(25, 25)
      };
      const supplyNode: any = { id: "hub", kind: "spawn", room: ROOM, x: 25, y: 25, edges: {}, spots: 4, live: true, bufferedEnergy: 0 };
      const labNode = baseLabSetup("LH");

      const boostMoves: any[][] = [];
      const cBoost = makeCreep("c1", 25, 24, makeBody({ work: 4, carry: 2, move: 2 }), { energy: 100, memory: { d: true }, moves: boostMoves });
      const bRep = runBuilding(supplyNode, site, site.id, cBoost, { mineral: "LH", labNode });
      assert.equal(bRep.gave[0].amount, 0);
      assert.isAbove(boostMoves.length, 0);

      const plainMoves: any[][] = [];
      const cPlain = makeCreep("c1", 25, 24, makeBody({ work: 4, carry: 2, move: 2 }), { energy: 100, memory: { d: true }, moves: plainMoves });
      const pRep = runBuilding(supplyNode, site, site.id, cPlain);
      assert.equal(pRep.gave[0].amount, 20);
      assert.lengthOf(plainMoves, 0);

      const opMoves: any[][] = [];
      const cOp = makeCreep("c1", 25, 24, makeBody({ work: 4, carry: 2, move: 2 }), { energy: 100, memory: { d: true }, moves: opMoves });
      const opRep = buildOp.run(
        {
          graph: {
            roomName: ROOM,
            nodes: { hub: supplyNode, [labNode.id]: labNode },
            labNode,
            openSites: [site]
          }
        } as any,
        {
          crew: dummyCrew,
          supply: { good: "energy", at: "hub", rate: 10 },
          dist: 1,
          site: { id: "site1", room: ROOM, x: 25, y: 25, structureType: C.STRUCTURE_EXTENSION },
          boost: { mineral: "LH" }
        } as any,
        cOp
      );
      assert.equal(opRep?.gave[0].amount, 0);
      assert.isAbove(opMoves.length, 0);
    });
  });
});

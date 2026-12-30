import { assert } from "chai";
import type { Crew, RunContext } from "../../src/ops/contract";
import { breachOp, runBreach as defRunBreach, salvageOf as defSalvageOf, scoreBreach as defScoreBreach } from "../../src/ops/defs/breach";
import {
  FUEL_LOAD,
  haulMineralOp,
  runMineralHauling as defRunMineralHauling,
  scoreHaulMineral as defScoreHaulMineral
} from "../../src/ops/defs/haulMineral";
import { huntOp, runHunting as defRunHunting, scoreHunt as defScoreHunt } from "../../src/ops/defs/hunt";
import { minHaulOp, runMinHaul as defRunMinHaul, scoreMinHaul as defScoreMinHaul } from "../../src/ops/defs/minHaul";
import {
  mineMineralOp,
  mineralStepTile,
  runMineralMining as defRunMineralMining,
  scoreMineMineral as defScoreMineMineral,
  stepMineralTo
} from "../../src/ops/defs/mineMineral";
import {
  BOOST_MIN_TTL as defBoostMinTtl,
  labWorld as defLabWorld,
  moveToBoostLab as defMoveToBoostLab,
  prepareLabs as defPrepareLabs,
  reactOp,
  runTending as defRunTending,
  scoreReact as defScoreReact,
  tryBoostCreep as defTryBoostCreep,
  unboostedWorkParts as defUnboostedWorkParts
} from "../../src/ops/defs/react";
import {
  STEPS,
  bodyAmort,
  isMineJob,
  isObstacle,
  isStationaryCreep,
  near,
  nearest,
  roadMoveOpts,
  storageOf
} from "../../src/ops/defs/shared";
import { BODILESS, OP_TYPES, makeCrewedOp, makeOp, prepareOp, runOp, scoreAt, typeOf } from "../../src/ops/kinds";
import {
  BOOST_MIN_TTL,
  labWorld,
  moveToBoostLab,
  prepareLabs,
  runBreach,
  runHunting,
  runMinHaul,
  runMineralHauling,
  runMineralMining,
  runTending,
  salvageOf,
  scoreBreach,
  scoreHaulMineral,
  scoreHunt,
  scoreMinHaul,
  scoreMineMineral,
  scoreReact,
  tryBoostCreep,
  unboostedWorkParts
} from "../../src/ops/ops";
import type { Den, NodeGraph, OpsBodyShape, WorldNode } from "../../src/ops/types";

Object.assign(global, require("@screeps/common/lib/constants"));

class FakeRoomPosition {
  x: number;
  y: number;
  roomName: string;
  constructor(x: number, y: number, roomName: string) {
    this.x = x;
    this.y = y;
    this.roomName = roomName;
  }
  getDirectionTo(target: { x: number; y: number }): DirectionConstant {
    const dx = Math.sign(target.x - this.x);
    const dy = Math.sign(target.y - this.y);
    if (dx === 0 && dy === -1) return TOP;
    if (dx === 1 && dy === -1) return TOP_RIGHT;
    if (dx === 1 && dy === 0) return RIGHT;
    if (dx === 1 && dy === 1) return BOTTOM_RIGHT;
    if (dx === 0 && dy === 1) return BOTTOM;
    if (dx === -1 && dy === 1) return BOTTOM_LEFT;
    if (dx === -1 && dy === 0) return LEFT;
    return TOP_LEFT;
  }
}

class FakeCostMatrix {
  data = new Map<string, number>();
  set(x: number, y: number, v: number): void {
    this.data.set(`${x},${y}`, v);
  }
  get(x: number, y: number): number {
    return this.data.get(`${x},${y}`) ?? 0;
  }
}

function withEnv(fakeGame: any, fakeMemory: any, fn: () => void): void {
  const prevGame = (global as any).Game;
  const prevMemory = (global as any).Memory;
  const prevPos = (global as any).RoomPosition;
  const prevPF = (global as any).PathFinder;
  const prevBoosts = (global as any).BOOSTS;
  (global as any).Game = fakeGame;
  (global as any).Memory = fakeMemory;
  (global as any).RoomPosition = FakeRoomPosition;
  (global as any).PathFinder = {
    CostMatrix: FakeCostMatrix,
    search: (origin: FakeRoomPosition, _goals: unknown, _opts: unknown) => ({
      path: [new FakeRoomPosition(origin.x + 1, origin.y, origin.roomName)]
    })
  };
  (global as any).BOOSTS = {
    work: {
      GH: { upgradeController: 1.5 },
      XGH2O: { upgradeController: 2 }
    }
  };
  try {
    fn();
  } finally {
    if (prevGame === undefined) delete (global as any).Game;
    else (global as any).Game = prevGame;
    if (prevMemory === undefined) delete (global as any).Memory;
    else (global as any).Memory = prevMemory;
    if (prevPos === undefined) delete (global as any).RoomPosition;
    else (global as any).RoomPosition = prevPos;
    if (prevPF === undefined) delete (global as any).PathFinder;
    else (global as any).PathFinder = prevPF;
    if (prevBoosts === undefined) delete (global as any).BOOSTS;
    else (global as any).BOOSTS = prevBoosts;
  }
}

function makeStore(contents: Record<string, number>, capacity = 1000): any {
  const data = { ...contents };
  const store: any = new Proxy(data, {
    get(target, prop) {
      if (prop === "getCapacity") return () => capacity;
      if (prop === "getUsedCapacity") return (r?: string) => (r ? target[r] ?? 0 : Object.values(target).reduce((s, n) => s + (n ?? 0), 0));
      if (prop === "getFreeCapacity")
        return (r?: string) => {
          const used = r ? target[r] ?? 0 : Object.values(target).reduce((s, n) => s + (n ?? 0), 0);
          return Math.max(0, capacity - used);
        };
      if (typeof prop === "string") return target[prop] ?? 0;
      return undefined;
    }
  });
  return store;
}

function makeCreep(
  id: string,
  roomName: string,
  x: number,
  y: number,
  opts: {
    body?: { type: BodyPartConstant; hits?: number; boost?: string }[];
    store?: Record<string, number>;
    capacity?: number;
    memory?: Record<string, unknown>;
    ticksToLive?: number;
    fatigue?: number;
    hits?: number;
    hitsMax?: number;
    spawning?: boolean;
    my?: boolean;
    name?: string;
    room?: any;
  } = {}
): { creep: Creep; calls: Record<string, any[]> } {
  const calls: Record<string, any[]> = {
    move: [],
    moveTo: [],
    harvest: [],
    pickup: [],
    withdraw: [],
    transfer: [],
    suicide: [],
    dismantle: [],
    attack: [],
    heal: []
  };
  const body = (opts.body ?? [{ type: MOVE, hits: 100 }]).map(p => ({ type: p.type, hits: p.hits ?? 100, boost: p.boost }));
  const room =
    opts.room ??
    ({
      name: roomName,
      find: () => [],
      lookForAt: () => []
    } as any);
  const creep: any = {
    id,
    name: opts.name ?? id,
    my: opts.my ?? true,
    spawning: opts.spawning ?? false,
    fatigue: opts.fatigue ?? 0,
    hits: opts.hits ?? 100,
    hitsMax: opts.hitsMax ?? 100,
    ticksToLive: opts.ticksToLive ?? 1000,
    pos: new FakeRoomPosition(x, y, roomName),
    room,
    body,
    store: makeStore(opts.store ?? {}, opts.capacity ?? 100),
    memory: { ...(opts.memory ?? {}) },
    getActiveBodyparts: (type: BodyPartConstant) => body.filter(p => p.type === type && p.hits > 0).length,
    move: (dir: DirectionConstant) => {
      calls.move.push(dir);
      return OK;
    },
    moveTo: (...args: any[]) => {
      calls.moveTo.push(args);
      return OK;
    },
    harvest: (target: any) => {
      calls.harvest.push(target);
      return OK;
    },
    pickup: (target: any) => {
      calls.pickup.push(target);
      return OK;
    },
    withdraw: (...args: any[]) => {
      calls.withdraw.push(args);
      return OK;
    },
    transfer: (...args: any[]) => {
      calls.transfer.push(args);
      return OK;
    },
    suicide: () => {
      calls.suicide.push(true);
      return OK;
    },
    dismantle: (target: any) => {
      calls.dismantle.push(target);
      return OK;
    },
    attack: (target: any) => {
      calls.attack.push(target);
      return OK;
    },
    heal: (target: any) => {
      calls.heal.push(target);
      return OK;
    }
  };
  return { creep, calls };
}

function makeCrew(at: string, body: OpsBodyShape, rate = 1, arrivalTtl = 1000): Crew {
  return {
    good: "crew",
    at,
    rate,
    body,
    walk: 10,
    arrivalTtl,
    deliveryTicks: 20,
    spawnNodeId: "sp:W0N0"
  };
}

function makeCtx(
  nodes: Record<string, WorldNode>,
  opts: {
    roomName?: string;
    spawnNode?: WorldNode;
    controllerNode?: WorldNode;
    creeps?: Creep[];
    dens?: Record<string, Den>;
  } = {}
): RunContext {
  const roomName = opts.roomName ?? "W0N0";
  return {
    graph: {
      tick: 100,
      roomName,
      nodes,
      spawnNode: opts.spawnNode,
      controllerNode: opts.controllerNode ?? null,
      hostiles: {},
      dens: opts.dens,
      rooms: {
        [roomName]: {
          rcl: 8,
          energyAvailable: 1000,
          energyCapacityAvailable: 1000,
          creeps: opts.creeps ?? [],
          spawns: [],
          extensions: [],
          containers: [],
          links: [],
          towers: [],
          labs: []
        }
      }
    } as unknown as NodeGraph,
    sacs: [],
    onStation: new Map()
  };
}

function makeGame(rooms: Record<string, any> = {}, time = 100): any {
  return {
    time,
    cpu: { getUsed: () => 1.5 },
    rooms,
    map: {
      findRoute: () => [{ exit: FIND_EXIT_RIGHT, room: "W1N0" }],
      describeExits: () => ({ [FIND_EXIT_RIGHT]: "W1N0" }),
      getRoomTerrain: () => ({ get: () => 0 })
    }
  };
}

describe("OP-DEFS slice 4", () => {
  beforeEach(() => {
    mineralStepTile.clear();
  });

  it("wires OP_TYPES, typeOf, BODILESS, and ops.ts re-exports to the exact extracted symbols", () => {
    assert.strictEqual(OP_TYPES.mineMineral, mineMineralOp);
    assert.strictEqual(OP_TYPES.haulMineral, haulMineralOp);
    assert.strictEqual(OP_TYPES.minHaul, minHaulOp);
    assert.strictEqual(OP_TYPES.react, reactOp);
    assert.strictEqual(OP_TYPES.breach, breachOp);
    assert.strictEqual(OP_TYPES.hunt, huntOp);

    assert.strictEqual(typeOf("mineMineral"), mineMineralOp);
    assert.strictEqual(typeOf("haulMineral"), haulMineralOp);
    assert.strictEqual(typeOf("minHaul"), minHaulOp);
    assert.strictEqual(typeOf("react"), reactOp);
    assert.strictEqual(typeOf("breach"), breachOp);
    assert.strictEqual(typeOf("hunt"), huntOp);

    for (const kind of ["mineMineral", "haulMineral", "minHaul", "react", "breach", "hunt"] as const) {
      assert.strictEqual(OP_TYPES[kind].actor, "creep");
      assert.notInclude(BODILESS, kind);
    }

    assert.strictEqual(runMineralMining, defRunMineralMining);
    assert.strictEqual(scoreMineMineral, defScoreMineMineral);
    assert.strictEqual(runMineralHauling, defRunMineralHauling);
    assert.strictEqual(scoreHaulMineral, defScoreHaulMineral);
    assert.strictEqual(runMinHaul, defRunMinHaul);
    assert.strictEqual(scoreMinHaul, defScoreMinHaul);
    assert.strictEqual(BOOST_MIN_TTL, defBoostMinTtl);
    assert.strictEqual(unboostedWorkParts, defUnboostedWorkParts);
    assert.strictEqual(scoreReact, defScoreReact);
    assert.strictEqual(tryBoostCreep, defTryBoostCreep);
    assert.strictEqual(moveToBoostLab, defMoveToBoostLab);
    assert.strictEqual(labWorld, defLabWorld);
    assert.strictEqual(prepareLabs, defPrepareLabs);
    assert.strictEqual(runTending, defRunTending);
    assert.strictEqual(salvageOf, defSalvageOf);
    assert.strictEqual(scoreBreach, defScoreBreach);
    assert.strictEqual(runBreach, defRunBreach);
    assert.strictEqual(scoreHunt, defScoreHunt);
    assert.strictEqual(runHunting, defRunHunting);

    assert.deepEqual(mineMineralOp.traits, { domain: "mineral", boundary: true });
    assert.deepEqual(haulMineralOp.traits, { domain: "mineral", carriesOre: true });
    assert.deepEqual(minHaulOp.traits, { domain: "mineral", carriesOre: true });
    assert.deepEqual(reactOp.traits, { domain: "mineral", carriesOre: true });
    assert.deepEqual(breachOp.traits, { domain: "defense" });
    assert.deepEqual(huntOp.traits, { domain: "defense" });
  });

  it("exports shared helpers cleanly from defs/shared.ts", () => {
    assert.strictEqual(STEPS["0,-1"], TOP);
    assert.strictEqual(STEPS["-1,-1"], TOP_LEFT);
    assert.isTrue(isObstacle(STRUCTURE_WALL));
    assert.isFalse(isObstacle(STRUCTURE_ROAD));
    assert.isTrue(isMineJob("mine:s1"));
    assert.isTrue(isMineJob("mineMineral:m1"));
    assert.isFalse(isMineJob("haul:s1->sp1"));

    const c = makeCreep("c1", "W0N0", 10, 10, {
      body: [
        { type: WORK, hits: 100 },
        { type: CARRY, hits: 100 },
        { type: MOVE, hits: 100 }
      ],
      store: { energy: 0 }
    }).creep;
    assert.isTrue(near(c, { pos: new FakeRoomPosition(11, 11, "W0N0") }));
    assert.isFalse(near(c, { pos: new FakeRoomPosition(11, 11, "W1N0") }));
    assert.equal(nearest(c, [{ pos: new FakeRoomPosition(15, 10, "W0N0") }, { pos: new FakeRoomPosition(11, 10, "W0N0") }])?.dist, 1);
    assert.isFalse(isStationaryCreep(c));
    assert.isTrue(isStationaryCreep(makeCreep("c2", "W0N0", 10, 10, { memory: { arrived: true, job: "mineMineral:m1" } }).creep));
    const store = { structureType: STRUCTURE_STORAGE, store: makeStore({ energy: 100 }, 5000) } as unknown as StructureStorage;
    assert.strictEqual(storageOf({ id: "sp1", kind: "spawn", room: "W0N0", x: 1, y: 1, stores: [store] }), store);
    assert.deepEqual(bodyAmort({ work: 1, carry: 1, move: 1 }, 100), { energyEt: 2, spawnPartsEt: 0.03 });
    assert.deepEqual(roadMoveOpts(c, 5, 0), { reusePath: 5 });
    const light = makeCreep("c3", "W0N0", 10, 10, {
      body: [
        { type: CARRY, hits: 100 },
        { type: MOVE, hits: 100 }
      ],
      store: { energy: 0 }
    }).creep;
    assert.deepEqual(roadMoveOpts(light, 5, 0), { reusePath: 5, ignoreRoads: true, plainCost: 2, swampCost: 2 });
    assert.deepEqual(roadMoveOpts(c, 5, 50), { reusePath: 5, plainCost: 5, swampCost: 25 });
  });

  it("handles mineMineral descriptor, score, makeCrewedOp, stepMineralTo, and runOp parity", () => {
    const body: OpsBodyShape = { work: 4, carry: 0, move: 2 };
    const inputs = {
      mineralNodeId: "min:W0N0",
      mineralRate: 0.5,
      crew: makeCrew("min:W0N0", body, 1, 1400)
    };
    assert.equal(mineMineralOp.id(inputs, "W0N0"), "mineMineral:min:W0N0");
    assert.equal(mineMineralOp.station(inputs), "min:W0N0");
    const sc = mineMineralOp.score(inputs);
    assert.equal(sc.gives[0].good, "mineral");
    assert.equal(sc.gives[0].at, "min:W0N0");
    assert.equal(sc.gives[0].rate, Math.min(0.5, scoreMineMineral(body, 1400).outputEt));
    assert.isFalse(scoreMineMineral(body, 0).ok);

    const [hire, op] = makeCrewedOp(
      "mineMineral",
      "W0N0",
      { spawnNodeId: "sp:W0N0", body, count: 1, walk: 10, mineralNodeId: "min:W0N0", mineralRate: 0.5 },
      { priority: 3, replaceLead: 20 }
    );
    assert.equal(hire.inputs.forId, op.id);
    assert.isNull(runOp(op, makeCtx({}), makeCreep("m1", "W0N0", 10, 10).creep));

    const parkPos = new FakeRoomPosition(11, 10, "W0N0");
    const mineralPos = new FakeRoomPosition(10, 10, "W0N0");
    const room = {
      name: "W0N0",
      find: () => [],
      lookForAt: () => []
    };
    const node: WorldNode = {
      id: "min:W0N0",
      kind: "mineral",
      room: "W0N0",
      x: 10,
      y: 10,
      mineral: { id: "mobj", pos: mineralPos, mineralAmount: 500 } as any,
      extractor: { cooldown: 0 } as any,
      stores: [{ structureType: STRUCTURE_CONTAINER, pos: parkPos, store: makeStore({}, 2000) } as any]
    };
    withEnv(makeGame({ W0N0: room }, 10), {}, () => {
      const { creep, calls } = makeCreep("m1", "W0N0", 11, 10, {
        body: [
          { type: WORK, hits: 100 },
          { type: WORK, hits: 100 },
          { type: MOVE, hits: 100 }
        ],
        ticksToLive: 900,
        room
      });
      const rep = runOp(op, makeCtx({ "min:W0N0": node }), creep);
      assert.deepEqual(rep?.gave, [{ good: "mineral", at: "min:W0N0", amount: 2 }]);
      assert.equal(rep?.deliveredTtl, 900);
      assert.lengthOf(calls.harvest, 1);

      const stuck = makeCreep("m2", "W0N0", 14, 10, { body: [{ type: MOVE, hits: 100 }], room });
      stepMineralTo(stuck.creep, { x: 10, y: 10, roomName: "W0N0" }, { reusePath: 5 });
      assert.lengthOf(stuck.calls.moveTo, 1);
      stepMineralTo(stuck.creep, { x: 10, y: 10, roomName: "W0N0" }, { reusePath: 5 });
      assert.lengthOf(stuck.calls.move, 1);
      assert.isTrue(mineralStepTile.has("m2"));
    });
  });

  it("handles haulMineral descriptor, score, shared mineralStepTile clearing, errand, and runOp parity", () => {
    const body: OpsBodyShape = { work: 0, carry: 2, move: 2 };
    const inputs = {
      supply: { good: "mineral" as const, at: "min:W0N0", rate: 2 },
      toNodeId: "term:W0N0",
      dist: 4,
      fuel: 1000,
      crew: makeCrew("min:W0N0", body, 1, 1200)
    };
    assert.equal(haulMineralOp.id(inputs, "W0N0"), "haulMineral:min:W0N0->term:W0N0");
    assert.equal(haulMineralOp.station(inputs), "min:W0N0");
    const sc = haulMineralOp.score(inputs);
    assert.equal(sc.gives[0].good, "mineral");
    assert.equal(sc.gives[0].at, "term:W0N0");
    assert.equal(sc.takes?.[0].at, "min:W0N0");
    assert.isFalse(scoreHaulMineral(body, 4, 0, 2).ok);

    const op = makeOp("haulMineral", "W0N0", inputs, { priority: 2, replaceLead: 10 });
    assert.isNull(runOp(op, makeCtx({}), makeCreep("h1", "W0N0", 10, 10).creep));

    const storage = {
      structureType: STRUCTURE_STORAGE,
      pos: new FakeRoomPosition(20, 20, "W0N0"),
      store: makeStore({ energy: 50000 }, 100000)
    } as any;
    const terminal = {
      structureType: STRUCTURE_TERMINAL,
      pos: new FakeRoomPosition(21, 20, "W0N0"),
      store: makeStore({ energy: 100 }, 300000)
    } as any;
    const from: WorldNode = {
      id: "min:W0N0",
      kind: "mineral",
      room: "W0N0",
      x: 10,
      y: 10,
      mineralType: RESOURCE_HYDROGEN,
      mineralAmount: 500,
      bufferedMineral: 100
    };
    const to: WorldNode = {
      id: "term:W0N0",
      kind: "terminal",
      room: "W0N0",
      x: 21,
      y: 20,
      stores: [storage],
      terminal
    };
    const spawnNode: WorldNode = {
      id: "sp:W0N0",
      kind: "spawn",
      room: "W0N0",
      x: 19,
      y: 20,
      stores: [storage]
    };
    withEnv(makeGame({ W0N0: { controller: { level: 8 } } }), {}, () => {
      mineralStepTile.set("h1", { pos: 100, tick: 99 });
      const { creep, calls } = makeCreep("h1", "W0N0", 20, 21, {
        body: [
          { type: CARRY, hits: 100 },
          { type: CARRY, hits: 100 },
          { type: MOVE, hits: 100 },
          { type: MOVE, hits: 100 }
        ],
        store: { [RESOURCE_HYDROGEN]: 100 },
        capacity: 100,
        memory: { d: true }
      });
      const rep = runOp(op, makeCtx({ "min:W0N0": from, "term:W0N0": to }, { spawnNode }), creep);
      assert.isFalse(mineralStepTile.has("h1"));
      assert.deepEqual(rep?.gave, [{ good: "mineral", at: "term:W0N0", amount: 100 }]);
      assert.lengthOf(calls.transfer, 1);
      assert.equal(creep.memory.fetch, RESOURCE_ENERGY);
      assert.isAtLeast(FUEL_LOAD, 1);
    });
  });

  it("handles minHaul descriptor, score, and runOp parity", () => {
    const body: OpsBodyShape = { work: 0, carry: 2, move: 2 };
    const inputs = {
      terminalNodeId: "term:W0N0",
      dist: 4,
      resources: [RESOURCE_OXYGEN],
      fuel: 1000,
      crew: makeCrew("term:W0N0", body, 1, 1000)
    };
    assert.equal(minHaulOp.id(inputs, "W0N0"), "minHaul:term:W0N0");
    assert.equal(minHaulOp.station(inputs), "term:W0N0");
    assert.equal(minHaulOp.score(inputs).gives[0].rate, scoreMinHaul(body, 4, 1000, Infinity).outputEt);
    assert.equal(minHaulOp.score({ ...inputs, resources: [], fuel: 0 }).gives[0].rate, 0);
    assert.isFalse(scoreMinHaul(body, 4, 0, Infinity).ok);

    const op = makeOp("minHaul", "W0N0", inputs, { priority: 2, replaceLead: 10 });
    assert.isNull(runOp(op, makeCtx({}), makeCreep("mh1", "W0N0", 10, 10).creep));

    const storage = {
      structureType: STRUCTURE_STORAGE,
      pos: new FakeRoomPosition(10, 10, "W0N0"),
      store: makeStore({ [RESOURCE_OXYGEN]: 200, energy: 5000 }, 100000)
    } as any;
    const terminal = {
      structureType: STRUCTURE_TERMINAL,
      pos: new FakeRoomPosition(14, 10, "W0N0"),
      store: makeStore({ energy: 0 }, 300000)
    } as any;
    const hub: WorldNode = { id: "sp:W0N0", kind: "spawn", room: "W0N0", x: 10, y: 10, stores: [storage] };
    const to: WorldNode = { id: "term:W0N0", kind: "terminal", room: "W0N0", x: 14, y: 10, terminal };
    withEnv(makeGame(), {}, () => {
      const { creep, calls } = makeCreep("mh1", "W0N0", 11, 10, {
        body: [
          { type: CARRY, hits: 100 },
          { type: CARRY, hits: 100 },
          { type: MOVE, hits: 100 },
          { type: MOVE, hits: 100 }
        ],
        capacity: 100,
        ticksToLive: 500
      });
      const rep = runOp(op, makeCtx({ "term:W0N0": to }, { spawnNode: hub }), creep);
      assert.deepEqual(rep?.gave, [{ good: "mineral", at: "term:W0N0", amount: 0 }]);
      assert.deepEqual(calls.withdraw[0], [storage, RESOURCE_OXYGEN, 100]);
    });
  });

  it("handles react descriptor, score, prepare, runOp, and boost helpers parity", () => {
    const body: OpsBodyShape = { work: 0, carry: 2, move: 2 };
    const inputs = {
      labNodeId: "lab:W0N0",
      goal: { target: "OH" as MineralCompoundConstant, batch: 500 },
      rate: 0.5,
      boost: { mineral: "GH" as ResourceConstant, parts: 2, creepId: "up1" },
      crew: makeCrew("lab:W0N0", body, 1, 1200)
    };
    assert.equal(reactOp.id(inputs, "W0N0"), "react:lab:W0N0");
    assert.equal(reactOp.station(inputs), "lab:W0N0");
    assert.equal(reactOp.score(inputs).gives[0].good, "compound");
    assert.equal(reactOp.score(inputs).gives[0].rate, Math.min(0.5, scoreReact(body, 1200, 0.5).outputEt));
    assert.isFalse(scoreReact(body, 0, 0.5).ok);

    const op = makeOp("react", "W0N0", inputs, { priority: 2, replaceLead: 10 });
    const ctrl: WorldNode = { id: "ctrl:W0N0", kind: "controller", room: "W0N0", x: 30, y: 30 };
    const boostedLab: any = {
      id: "l1",
      pos: new FakeRoomPosition(10, 10, "W0N0"),
      mineralType: "GH",
      cooldown: 0,
      store: makeStore({ energy: 1000, GH: 1000 }, 5000),
      runReaction: () => OK,
      boostCreep: () => OK
    };
    const terminal: any = {
      id: "t1",
      pos: new FakeRoomPosition(11, 10, "W0N0"),
      store: makeStore({ energy: 1000, H: 1000, O: 1000 }, 300000)
    };
    const labNode: WorldNode = {
      id: "lab:W0N0",
      kind: "labs",
      room: "W0N0",
      x: 10,
      y: 10,
      labs: [boostedLab],
      terminal,
      posts: [{ x: 10, y: 11 }]
    };
    const tender = makeCreep("td1", "W0N0", 10, 11, {
      memory: { job: "react:lab:W0N0" },
      ticksToLive: 800
    });
    const upgrader = makeCreep("up1", "W0N0", 10, 11, {
      memory: { job: "upgrade:ctrl:W0N0" },
      ticksToLive: 800,
      body: [
        { type: WORK, hits: 100 },
        { type: WORK, hits: 100 },
        { type: MOVE, hits: 100 }
      ]
    });
    withEnv(makeGame(), {}, () => {
      assert.equal(unboostedWorkParts(upgrader.creep), 2);
      assert.isNull(tryBoostCreep(boostedLab, upgrader.creep, "GH" as ResourceConstant, 0));
      assert.equal(tryBoostCreep(boostedLab, upgrader.creep, "GH" as ResourceConstant, 2), OK);
      assert.isTrue(moveToBoostLab(upgrader.creep, boostedLab));
      assert.isNotNull(labWorld(labNode, [tender.creep]));

      prepareOp(op, makeCtx({ "lab:W0N0": labNode }, { controllerNode: ctrl, creeps: [tender.creep, upgrader.creep] }));
      assert.isDefined(labNode.labPlan);
      assert.equal(labNode.labPlan?.boostLab, "l1");

      labNode.labPlan = {
        make: "OH",
        reactions: [{ lab: "l1", from: ["l1", "l1"] }],
        orders: [],
        boostReady: true,
        boostLab: "l1"
      };
      const rep = runOp(op, makeCtx({ "lab:W0N0": labNode }, { creeps: [tender.creep] }), tender.creep);
      assert.equal(rep?.deliveredTtl, 800);
      assert.equal(rep?.gave[0].good, "compound");
      assert.isAbove(rep?.gave[0].amount ?? 0, 0);
      assert.lengthOf(labNode.labPlan.reactions, 0);
    });
  });

  it("handles breach descriptor, score, salvageOf, and runOp parity", () => {
    const body: OpsBodyShape = { work: 4, carry: 0, move: 4 };
    const inputs = {
      sourceNodeId: "src:W1N0",
      wall: { x: 10, y: 10 },
      crew: makeCrew("src:W1N0", body, 2, 1000)
    };
    assert.equal(breachOp.id(inputs, "W0N0"), "breach:src:W1N0");
    assert.equal(breachOp.station(inputs), "src:W1N0");
    const sc = breachOp.score(inputs);
    assert.equal(sc.gives[0].good, "damage");
    assert.equal(sc.gives[0].rate, 2 * scoreBreach(body).outputEt);
    assert.equal(sc.gives[1].good, "energy");
    assert.equal(sc.gives[1].rate, 2 * salvageOf(scoreBreach(body).outputEt));

    const op = makeOp("breach", "W0N0", inputs, { priority: 1, replaceLead: 10 });
    assert.isNull(runOp(op, makeCtx({}), makeCreep("b1", "W1N0", 11, 10).creep));

    const wall = { structureType: STRUCTURE_WALL, hits: 120 };
    const room = {
      name: "W1N0",
      find: () => [],
      lookForAt: () => [wall]
    };
    const source: WorldNode = { id: "src:W1N0", kind: "source", room: "W1N0", x: 9, y: 10 };
    withEnv(makeGame({ W1N0: room }), {}, () => {
      const { creep, calls } = makeCreep("b1", "W1N0", 11, 10, {
        body: [
          { type: WORK, hits: 100 },
          { type: WORK, hits: 100 },
          { type: WORK, hits: 100 },
          { type: WORK, hits: 100 },
          { type: MOVE, hits: 100 }
        ],
        ticksToLive: 777,
        room
      });
      const rep = runOp(op, makeCtx({ "src:W1N0": source }), creep);
      assert.lengthOf(calls.dismantle, 1);
      assert.equal(rep?.deliveredTtl, 777);
      assert.deepEqual(rep?.gave, [
        { good: "damage", at: "src:W1N0", amount: 120 },
        { good: "energy", at: "src:W1N0", amount: salvageOf(120) }
      ]);
    });
  });

  it("handles hunt descriptor, score, scoreAt flowCap, and runOp parity", () => {
    const body: OpsBodyShape = { work: 0, carry: 0, move: 5, attack: 4, heal: 1 };
    const inputs = {
      room: "W5N5",
      lairs: 3,
      crew: makeCrew("W5N5", body, 2, 1000)
    };
    assert.equal(huntOp.id(inputs, "W0N0"), "hunt:W5N5");
    assert.equal(huntOp.station(inputs), "W5N5");
    const cap = scoreHunt(3).outputEt;
    assert.equal(huntOp.score(inputs).gives[0].rate, cap);
    assert.isFalse(scoreHunt(0).ok);

    const op = makeOp("hunt", "W0N0", inputs, { priority: 1, replaceLead: 10 });
    assert.equal(scoreAt(op, [body]).gives[0].rate, cap);
    assert.equal(scoreAt(op, []).gives[0].rate, 0);

    const lair = { id: "lair1", pos: new FakeRoomPosition(10, 10, "W5N5"), ticksToSpawn: 0 } as any;
    const keeper = makeCreep("k1", "W5N5", 11, 10, {
      name: "Keeperlair1",
      my: false,
      hits: 100,
      hitsMax: 5000,
      body: [{ type: ATTACK, hits: 100 }]
    }).creep;
    const den: Den = { lairs: [lair], keepers: [keeper], hops: [[0]] };

    withEnv(makeGame(), { opsRooms: {} }, () => {
      const hunter = makeCreep("hu1", "W5N5", 10, 10, {
        body: [
          { type: ATTACK, hits: 100 },
          { type: ATTACK, hits: 100 },
          { type: ATTACK, hits: 100 },
          { type: ATTACK, hits: 100 },
          { type: HEAL, hits: 100 },
          { type: MOVE, hits: 100 },
          { type: MOVE, hits: 100 },
          { type: MOVE, hits: 100 },
          { type: MOVE, hits: 100 },
          { type: MOVE, hits: 100 }
        ],
        hits: 1000,
        hitsMax: 1000,
        ticksToLive: 650
      });
      const rep = runOp(op, makeCtx({}, { dens: { W5N5: den } }), hunter.creep);
      assert.equal(rep?.deliveredTtl, 650);
      assert.deepEqual(rep?.gave, [{ good: "damage", at: "W5N5", amount: 100 }]);
      assert.lengthOf(hunter.calls.attack, 1);
      assert.equal(hunter.creep.memory.lair, "lair1");
    });

    withEnv(
      makeGame({ W0N0: { find: () => [{ pos: new FakeRoomPosition(20, 20, "W0N0") }] } }, 101),
      { opsRooms: { W5N5: { raid: { until: 200 } } } },
      () => {
      const hunter = makeCreep("hu2", "W5N5", 10, 10, {
        hits: 500,
        hitsMax: 1000,
        memory: { arrived: true, opRoom: "W0N0" },
        room: {
          name: "W5N5",
          find: (type: number) => (type === FIND_EXIT_RIGHT ? [new FakeRoomPosition(49, 25, "W5N5")] : []),
          lookForAt: () => []
        }
      });
      const rep = runOp(op, makeCtx({}, { dens: { W5N5: den } }), hunter.creep);
      assert.deepEqual(rep?.gave, [{ good: "damage", at: "W5N5", amount: 0 }]);
      assert.isFalse(hunter.creep.memory.arrived);
      assert.lengthOf(hunter.calls.heal, 1);
      assert.lengthOf(hunter.calls.moveTo, 1);
    });
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { pickSpawn, planRoom } from "../../src/ops/planner";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import type { OpOf } from "../../src/ops/contract";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { CARRY, MOVE, WORK } = constants;

type Body = { work?: number; carry?: number; move?: number };

function makeCreep(job: string, body: Body, room = "W0N0", ttl = 1400): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: ttl,
    room: { name: room },
    body: parts,
    store: { energy: 0 },
    getActiveBodyparts: (type: string) => parts.filter(p => p.type === type).length
  };
}

function makeOp(id: string, body: Body, target: number, extra: any = {}): any {
  return {
    id,
    kind: id.split(":")[0],
    body: { work: body.work ?? 0, carry: body.carry ?? 0, move: body.move ?? 0 },
    target,
    priority: 400,
    replaceLead: 0,
    inputs: {},
    score: { gives: [] },
    ...extra
  };
}

function haulOp(src: string, carry: number, target: number, dist: number, rate = 10): any {
  return makeOp(`haul:${src}->spawn`, { carry, move: carry }, target, {
    priority: 400,
    inputs: { supply: { at: src, rate }, toNodeId: "spawn", dist },
    score: { gives: [{ good: "energy", at: "spawn", rate }] }
  });
}

function pickFor(ops: any[], creeps: any[], cap = 550): string | undefined {
  const graph: any = {
    roomName: "W0N0",
    rooms: { W0N0: { creeps, rcl: 2, energyAvailable: cap, energyCapacityAvailable: cap } },
    relayNodes: [],
    nodes: { s1: { id: "s1", kind: "source", room: "W0N0" } },
    spawnNode: { id: "spawn", bufferedEnergy: 0 },
    controllerNode: { id: "ctrl" }
  };
  const pick = pickSpawn(graph, { ops } as any);
  return pick?.op?.id;
}

function openingGraph(dist: number, creeps: any[]): NodeGraph {
  const spawn: WorldNode = {
    id: "spawn:W0N0",
    kind: "spawn",
    room: "W0N0",
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    spawns: [{ id: "sp1" } as any],
    walks: { sp1: { "src:s1": dist, "ctrl:c1": 10 } }
  };
  const src: WorldNode = {
    id: "src:s1",
    kind: "source",
    room: "W0N0",
    x: 25,
    y: 25,
    spots: 3,
    edges: {},
    bufferedEnergy: 0,
    controllerNodeId: "ctrl:c1"
  };
  const ctrl: WorldNode = {
    id: "ctrl:c1",
    kind: "controller",
    room: "W0N0",
    x: 25,
    y: 15,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    owned: true,
    controller: { ticksToDowngrade: 20000 } as any
  };
  const join = (a: WorldNode, b: WorldNode, d: number): void => {
    a.edges[b.id] = { to: b.id, dist: d, steps: d, roaded: false, swampTiles: 0 };
    b.edges[a.id] = { to: a.id, dist: d, steps: d, roaded: false, swampTiles: 0 };
  };
  join(src, spawn, dist);
  join(src, ctrl, dist + 5);
  join(spawn, ctrl, 10);
  return {
    roomName: "W0N0",
    tick: 250,
    rooms: {
      W0N0: {
        name: "W0N0",
        rcl: 1,
        energyAvailable: 100,
        energyCapacityAvailable: 300,
        creeps
      }
    },
    nodes: { [spawn.id]: spawn, [src.id]: src, [ctrl.id]: ctrl },
    spawnNode: spawn,
    controllerNode: ctrl,
    sourceNodes: [src],
    relayNodes: [],
    miningRoomOf: { [src.id]: "W0N0" },
    openSites: [],
    damagedRoads: [],
    raids: {},
    towers: [],
    unseen: [],
    built: {},
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    containerPositions: new Set(),
    roadPositions: new Set()
  } as any;
}

describe("OPEN-6a: opening haul sizing and designStaff remainder drops", () => {
  let prevGame: any;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    g.Game = { rooms: {}, map: {} };
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  describe("hauler carry saturation in pickSpawn", () => {
    const miner = makeCreep("mine:s1", { work: 5, move: 1 });
    const mineOp = makeOp("mine:s1", { work: 5, move: 1 }, 1, {
      priority: 500,
      inputs: { sourceNodeId: "s1", sourceRate: 10 }
    });

    it("does not over-buy a 3C3M when 8x1C1M + 2x3C3M (14C) already covers a 14C route (W3N5)", () => {
      const haul = haulOp("s1", 3, 5, 35, 10);
      const creeps = [
        miner,
        ...Array.from({ length: 8 }, () => makeCreep(haul.id, { carry: 1, move: 1 })),
        ...Array.from({ length: 2 }, () => makeCreep(haul.id, { carry: 3, move: 3 }))
      ];
      assert.isUndefined(pickFor([mineOp, haul], creeps, 300), "14C already delivers 10 e/t at d=35");
    });

    it("does not over-buy a 3C3M when 6x1C1M + 1x2C2M (8C) already covers a 7C route (W23N3)", () => {
      const haul = haulOp("s1", 3, 3, 17, 10);
      const creeps = [
        miner,
        ...Array.from({ length: 6 }, () => makeCreep(haul.id, { carry: 1, move: 1 })),
        makeCreep(haul.id, { carry: 2, move: 2 })
      ];
      assert.isUndefined(pickFor([mineOp, haul], creeps, 300), "8C already delivers >10 e/t at d=17");
    });

    it("does not over-buy a 5C5M when 3x3C3M (9C) already covers a 7C route (W23N3 ext=4)", () => {
      const haul = haulOp("s1", 5, 2, 17, 10);
      const creeps = [miner, ...Array.from({ length: 3 }, () => makeCreep(haul.id, { carry: 3, move: 3 }))];
      assert.isUndefined(pickFor([mineOp, haul], creeps, 500), "9C already delivers >10 e/t at d=17");
    });

    it("does not over-buy a 5C5M when 6x3C3M (18C) already covers an 18C route (W3N5 ext=4)", () => {
      const haul = haulOp("s1", 5, 4, 45, 10);
      const creeps = [miner, ...Array.from({ length: 6 }, () => makeCreep(haul.id, { carry: 3, move: 3 }))];
      assert.isUndefined(pickFor([mineOp, haul], creeps, 500), "18C already delivers 10 e/t at d=45");
    });

    it("still buys a hauler when living CARRY is below route flow (9C on a 10C route)", () => {
      const haul = haulOp("s1", 5, 2, 25, 10);
      const creeps = [miner, ...Array.from({ length: 3 }, () => makeCreep(haul.id, { carry: 3, move: 3 }))];
      assert.equal(pickFor([mineOp, haul], creeps, 500), haul.id, "9C on a 10C route must not leave 1 e/t rotting");
    });

    it("preserves single-body container margin (target=1: 1x2C2M still upgrades to 1x3C3M)", () => {
      const haul = haulOp("s1", 3, 1, 5, 10);
      const creeps = [miner, makeCreep(haul.id, { carry: 2, move: 2 })];
      assert.equal(pickFor([mineOp, haul], creeps, 500), haul.id, "single-body sizeDist margin must be respected");
    });

    it("derates off-road 2C:1M haulers on an unpaved haul op so they cannot falsely saturate it", () => {
      const haul = haulOp("s1", 5, 2, 20, 10);
      const creeps = [miner, ...Array.from({ length: 4 }, () => makeCreep(haul.id, { carry: 2, move: 1 }))];
      assert.equal(pickFor([mineOp, haul], creeps, 500), haul.id, "2C1M creeps off-road move at half pace loaded");
    });

    it("still upgrades an under-sized 3W miner to 5W1M", () => {
      const haul = haulOp("s1", 5, 1, 12, 10);
      const creeps = [makeCreep("mine:s1", { work: 3, carry: 1, move: 1 }), makeCreep(haul.id, { carry: 5, move: 5 })];
      assert.equal(pickFor([mineOp, haul], creeps, 550), mineOp.id, "6 e/t miner must still upgrade to 10 e/t");
    });
  });

  describe("staffedCarry inflow in openingHaulBudget", () => {
    it("keeps 1C1M at cold start with 0 haulers so the first survival chain leaves immediately", () => {
      const graph = openingGraph(34, [makeCreep("mine:src:s1", { work: 2, move: 1 })]);
      const plan = planRoom(graph);
      const haul = plan.ops.find((o): o is OpOf<"haul"> => o.kind === "haul" && o.inputs.supply.at === "src:s1");
      assert.isDefined(haul);
      assert.equal(haul!.body.carry, 1, "first hauler with 0 inflow must stay 1C1M");
    });

    it("graduates smoothly 1C1M -> 2C2M -> 3C3M from actual CARRY instead of jumping on raw headcount", () => {
      const dist = 34;
      const haulId = "haul:src:s1->spawn:W0N0";
      const cold = openingGraph(dist, [makeCreep("mine:src:s1", { work: 2, move: 1 })]);
      const prior1 = planRoom(cold);
      const eightSmall = openingGraph(dist, [
        makeCreep("mine:src:s1", { work: 2, move: 1 }),
        makeCreep("mine:src:s1", { work: 2, carry: 1, move: 1 }),
        ...Array.from({ length: 8 }, () => makeCreep(haulId, { carry: 1, move: 1 }))
      ]);
      const step2 = planRoom(eightSmall, prior1);
      const haul2 = step2.ops.find((o): o is OpOf<"haul"> => o.id === haulId);
      assert.equal(haul2?.body.carry, 2, "8x1C1M (~5.7 e/t hauled) should step to 2C2M");

      const step2Repeat = planRoom(eightSmall, step2);
      const haul2Repeat = step2Repeat.ops.find((o): o is OpOf<"haul"> => o.id === haulId);
      assert.equal(
        haul2Repeat?.body.carry,
        2,
        "8x1C1M against prior target=7x2C must stay 2C2M instead of jumping to 3C3M on raw headcount"
      );

      const fourteenCarry = openingGraph(dist, [
        makeCreep("mine:src:s1", { work: 2, move: 1 }),
        makeCreep("mine:src:s1", { work: 2, carry: 1, move: 1 }),
        ...Array.from({ length: 8 }, () => makeCreep(haulId, { carry: 1, move: 1 })),
        ...Array.from({ length: 3 }, () => makeCreep(haulId, { carry: 2, move: 2 }))
      ]);
      const step3 = planRoom(fourteenCarry, step2Repeat);
      const haul3 = step3.ops.find((o): o is OpOf<"haul"> => o.id === haulId);
      assert.equal(haul3?.body.carry, 3, "14C full inflow (~10 e/t) graduates cleanly to 3C3M");
    });
  });
});

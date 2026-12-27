/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { planRoom } from "../../src/ops/planner";
import { NodeGraph, OpPlan, WorldNode } from "../../src/ops/types";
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
  STRUCTURE_EXTENSION,
  STRUCTURE_LINK,
  STRUCTURE_ROAD,
  STRUCTURE_STORAGE,
  STRUCTURE_TOWER,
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

function mockGame(exitMap: Record<string, number>): void {
  (global as any).Game = {
    time: 31521,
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

function makeCreep(
  job: string,
  body: { work?: number; carry?: number; move?: number; claim?: number },
  ttl = 1400
): any {
  const parts: { type: string }[] = [];
  for (let i = 0; i < (body.work ?? 0); i++) parts.push({ type: WORK });
  for (let i = 0; i < (body.carry ?? 0); i++) parts.push({ type: CARRY });
  for (let i = 0; i < (body.move ?? 0); i++) parts.push({ type: MOVE });
  for (let i = 0; i < (body.claim ?? 0); i++) parts.push({ type: CLAIM });
  return {
    name: `${job}_${Math.random().toString(36).slice(2, 7)}`,
    memory: { job },
    spawning: false,
    ticksToLive: ttl,
    room: { name: "W1N1" },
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
  return { id, kind, room, x, y, spots: 3, edges: {}, bufferedEnergy: 0, ...extra };
}

function toMap<T>(items: T[], keyOf: (item: T) => string): Record<string, T> {
  const out: Record<string, T> = {};
  for (const item of items) out[keyOf(item)] = item;
  return out;
}

function buildRcl6NineSourceColony(opts: {
  storageEnergy?: number;
  energyAvailable?: number;
  openSites?: any[];
  reservedTicksLeft?: number;
  expiringTtl?: number;
} = {}) {
  const {
    storageEnergy = 0,
    energyAvailable = 1600,
    openSites = [],
    reservedTicksLeft = 3000,
    expiringTtl = 1400
  } = opts;
  const tick = 31521;
  const budget = 2300;
  const spawn = makeNode("spawn:W1N1", "spawn", "W1N1", 25, 25, {
    spawns: [{ pos: { x: 25, y: 25 } } as any],
    stores: [
      {
        structureType: STRUCTURE_STORAGE,
        pos: { x: 25, y: 23 },
        store: { [RESOURCE_ENERGY]: storageEnergy, getFreeCapacity: () => 1000000 - storageEnergy }
      } as any
    ],
    bufferedEnergy: storageEnergy
  });
  const ctrl = makeNode("ctrl:000c", "controller", "W1N1", 24, 12, {
    owned: true,
    link: { pos: { x: 23, y: 14, roomName: "W1N1" } } as any,
    controller: { ticksToDowngrade: 50000 } as any
  });
  const rEast = makeNode("relay:47,12", "relay", "W1N1", 47, 12, {
    link: { pos: { x: 47, y: 12, roomName: "W1N1" } } as any
  });
  const rSouth = makeNode("relay:24,47", "relay", "W1N1", 24, 47, {
    link: { pos: { x: 24, y: 47, roomName: "W1N1" } } as any
  });

  const nCtrl = makeNode("ctrl:W1N2", "controller", "W1N2", 25, 25, {
    owned: false,
    reservedUntil: tick + reservedTicksLeft
  });
  const eCtrl = makeNode("ctrl:W0N1", "controller", "W0N1", 25, 25, {
    owned: false,
    reservedUntil: tick + reservedTicksLeft
  });
  const sCtrl = makeNode("ctrl:W1N0", "controller", "W1N0", 25, 25, {
    owned: false,
    reservedUntil: tick + reservedTicksLeft
  });
  const wCtrl = makeNode("ctrl:W2N1", "controller", "W2N1", 25, 25, {
    owned: false,
    reservedUntil: tick + reservedTicksLeft
  });
  const neCtrl = makeNode("ctrl:W0N2", "controller", "W0N2", 25, 25, {
    owned: false,
    reservedUntil: tick + reservedTicksLeft
  });

  const s0 = makeNode("src:000d", "source", "W1N1", 15, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const s1 = makeNode("src:000e", "source", "W1N1", 40, 25, { controllerNodeId: ctrl.id, sourceCapEt: 10 });
  const s2 = makeNode("src:0012", "source", "W1N2", 12, 42, { controllerNodeId: nCtrl.id, sourceCapEt: 10 });
  const s3 = makeNode("src:0013", "source", "W1N2", 38, 42, { controllerNodeId: nCtrl.id, sourceCapEt: 10 });
  const s4 = makeNode("src:0004", "source", "W0N1", 8, 12, { controllerNodeId: eCtrl.id, sourceCapEt: 10 });
  const s5 = makeNode("src:000a", "source", "W1N0", 25, 22, { controllerNodeId: sCtrl.id, sourceCapEt: 10 });
  const s6 = makeNode("src:0017", "source", "W2N1", 40, 25, { controllerNodeId: wCtrl.id, sourceCapEt: 10 });
  const s7 = makeNode("src:0007", "source", "W0N2", 10, 38, { controllerNodeId: neCtrl.id, sourceCapEt: 10 });
  const s8 = makeNode("src:0005", "source", "W0N1", 34, 34, { controllerNodeId: eCtrl.id, sourceCapEt: 10 });

  join(spawn, ctrl, 10, true);
  join(s0, spawn, 10, true);
  join(s0, ctrl, 18);
  join(s1, spawn, 20, true);
  join(s1, ctrl, 25);
  join(s2, spawn, 39);
  join(s2, ctrl, 33);
  join(s3, spawn, 47);
  join(s3, ctrl, 34);
  join(s4, spawn, 37);
  join(s4, ctrl, 35);
  join(s4, rEast, 15);
  join(s5, spawn, 43);
  join(s5, ctrl, 54);
  join(s5, rSouth, 29);
  join(s6, spawn, 47);
  join(s6, ctrl, 44);
  join(s7, spawn, 46);
  join(s7, ctrl, 46);
  join(s7, rEast, 34);
  join(s8, spawn, 65);
  join(s8, ctrl, 58);

  join(spawn, nCtrl, 40);
  join(spawn, eCtrl, 40);
  join(spawn, sCtrl, 40);
  join(spawn, wCtrl, 44);
  join(spawn, neCtrl, 46);

  const sources = [s0, s1, s2, s3, s4, s5, s6, s7, s8];
  const creeps: any[] = [
    makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }, expiringTtl),
    makeCreep("fill:spawn:W1N1", { carry: 8, move: 8 }),
    makeCreep(`mine:${s0.id}`, { work: 5, move: 1 }),
    makeCreep(`roadHaul:${s0.id}->${spawn.id}`, { carry: 6, move: 3 }),
    makeCreep(`mine:${s1.id}`, { work: 5, move: 1 }),
    makeCreep(`roadHaul:${s1.id}->${spawn.id}`, { carry: 10, move: 5 }),
    makeCreep(`mine:${s2.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s2.id}->${spawn.id}`, { carry: 16, move: 16 }, expiringTtl),
    makeCreep(`mine:${s3.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s3.id}->${ctrl.id}`, { carry: 14, move: 14 }),
    makeCreep(`mine:${s4.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s4.id}->${rEast.id}`, { carry: 8, move: 8 }),
    makeCreep(`mine:${s5.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s5.id}->${rSouth.id}`, { carry: 14, move: 14 }),
    makeCreep(`mine:${s6.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s6.id}->${ctrl.id}`, { carry: 18, move: 18 }),
    makeCreep(`mine:${s7.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s7.id}->${rEast.id}`, { carry: 16, move: 16 }),
    makeCreep(`mine:${s8.id}`, { work: 5, move: 1 }),
    makeCreep(`haul:${s8.id}->${ctrl.id}`, { carry: 12, move: 12 }),
    makeCreep(`haul:${s8.id}->${ctrl.id}`, { carry: 12, move: 12 })
  ];

  const miningRoomOf: Record<string, string> = {};
  for (const s of sources) miningRoomOf[s.id] = "W1N1";

  const graph: NodeGraph = {
    tick,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf,
    rooms: {
      W1N1: {
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 1000000,
        energyAvailable,
        energyCapacityAvailable: budget,
        creeps
      }
    },
    nodes: toMap([spawn, ctrl, rEast, rSouth, nCtrl, eCtrl, sCtrl, wCtrl, neCtrl, ...sources], n => n.id),
    spawnNode: spawn,
    controllerNode: ctrl,
    controllerNodes: [ctrl, nCtrl, eCtrl, sCtrl, wCtrl, neCtrl],
    sourceNodes: sources,
    relayNodes: [rEast, rSouth],
    openSites,
    sitesById: {},
    built: { spawn: 1, extension: 40, storage: 1, link: 3, tower: 1 },
    hasStorage: true,
    containerPositions: new Set(),
    labPositions: [],
    occupiedPositions: new Set(),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };

  return { graph, spawn, ctrl, s3, s6, s8 };
}

function mineIds(plan: OpPlan): string[] {
  return plan.ops
    .filter((o): o is OpOf<"mine"> => o.kind === "mine" && !o.retiring)
    .map(o => o.inputs.sourceNodeId);
}

function haulTo(plan: OpPlan, srcId: string): string | undefined {
  return plan.ops.find(
    (o): o is OpOf<"haul"> => (o.kind === "haul" || o.kind === "roadHaul") && !o.retiring && o.inputs.supply.at === srcId
  )?.inputs.toNodeId;
}

describe("R6-UNLINKED-EVICT: transient tower/road sites and post-build 9th-source re-admission", () => {
  let saved: { prevGame: any };

  beforeEach(() => {
    saved = setupGlobals();
    mockGame({
      W0N1: FIND_EXIT_RIGHT,
      W2N1: FIND_EXIT_LEFT,
      W1N2: FIND_EXIT_TOP,
      W1N0: FIND_EXIT_BOTTOM,
      W0N2: FIND_EXIT_RIGHT
    });
  });

  afterEach(() => {
    (global as any).Game = saved.prevGame;
  });

  function warmSteadyNinePlan(): { plan: OpPlan; col: ReturnType<typeof buildRcl6NineSourceColony> } {
    const seed = buildRcl6NineSourceColony({ storageEnergy: 0, energyAvailable: 1600, reservedTicksLeft: 1000 });
    const seedPlan = planRoom(seed.graph);
    const col = buildRcl6NineSourceColony({ storageEnergy: 0, energyAvailable: 1600, reservedTicksLeft: 3000 });
    const steadyPlan = planRoom(col.graph, seedPlan);
    return { plan: steadyPlan, col };
  }

  it("does not drop r6UnlinkedCtrl or evict the 9th source on a transient tower site", () => {
    const { plan: basePlan, col: base } = warmSteadyNinePlan();
    assert.include(mineIds(basePlan), base.s8.id, "baseline steady RCL6 should mine all 9 sources including 0005");
    assert.equal(haulTo(basePlan, base.s3.id), base.ctrl.id, "baseline 0013 should route ->ctrl");
    assert.equal(haulTo(basePlan, base.s6.id), base.ctrl.id, "baseline 0017 should route ->ctrl");

    const withTower = buildRcl6NineSourceColony({
      storageEnergy: 0,
      energyAvailable: 1600,
      openSites: [
        {
          id: "siteTower",
          structureType: STRUCTURE_TOWER,
          pos: { x: 22, y: 25, roomName: "W1N1" },
          progress: 0,
          progressTotal: 5000
        } as any
      ]
    });
    const towerPlan = planRoom(withTower.graph, basePlan);
    assert.equal(
      haulTo(towerPlan, withTower.s3.id),
      withTower.ctrl.id,
      "transient tower site must not flip 0013 from ->ctrl to ->spawn"
    );
    assert.equal(
      haulTo(towerPlan, withTower.s6.id),
      withTower.ctrl.id,
      "transient tower site must not flip 0017 from ->ctrl to ->spawn"
    );
    assert.include(
      mineIds(towerPlan),
      withTower.s8.id,
      "transient tower site must not evict 9th source 0005"
    );
  });

  it("does not drop r6UnlinkedCtrl or evict the 9th source on transient road sites", () => {
    const seed = buildRcl6NineSourceColony({ storageEnergy: 0, energyAvailable: 1600, reservedTicksLeft: 1200 });
    const seedPlan = planRoom(seed.graph);
    const basePlan = planRoom(seed.graph, seedPlan);
    assert.include(mineIds(basePlan), seed.s8.id, "baseline steady RCL6 should mine all 9 sources");

    const withRoads = buildRcl6NineSourceColony({
      storageEnergy: 0,
      energyAvailable: 1600,
      reservedTicksLeft: 1200,
      openSites: [
        {
          id: "siteRoad1",
          structureType: STRUCTURE_ROAD,
          pos: { x: 27, y: 18, roomName: "W1N1" },
          progress: 0,
          progressTotal: 300
        } as any,
        {
          id: "siteRoad2",
          structureType: STRUCTURE_ROAD,
          pos: { x: 28, y: 17, roomName: "W1N1" },
          progress: 0,
          progressTotal: 300
        } as any
      ]
    });
    const roadPlan = planRoom(withRoads.graph, basePlan);
    assert.equal(
      haulTo(roadPlan, withRoads.s3.id),
      withRoads.ctrl.id,
      "transient road sites must not flip 0013 from ->ctrl to ->spawn"
    );
    assert.include(
      mineIds(roadPlan),
      withRoads.s8.id,
      "transient road sites must not evict 9th source 0005"
    );
  });

  it("re-admits the 9th source once a heavy build clears even when all 2C reserves are target=0 and wasMining=false", () => {
    const heavy = buildRcl6NineSourceColony({
      storageEnergy: 0,
      energyAvailable: 1600,
      reservedTicksLeft: 3000,
      openSites: [
        {
          id: "siteLink",
          structureType: STRUCTURE_LINK,
          pos: { x: 2, y: 12, roomName: "W1N1" },
          progress: 0,
          progressTotal: 5000
        } as any
      ]
    });
    const heavyPlan = planRoom(heavy.graph);
    assert.notInclude(
      mineIds(heavyPlan),
      heavy.s8.id,
      "heavy link site should prioritize spawn reserve (8 mines during heavy capex)"
    );

    const steady = buildRcl6NineSourceColony({
      storageEnergy: 0,
      energyAvailable: 1600,
      reservedTicksLeft: 3000,
      openSites: []
    });
    const recoveredPlan = planRoom(steady.graph, heavyPlan);
    assert.equal(haulTo(recoveredPlan, steady.s3.id), steady.ctrl.id, "0013 should return to ->ctrl after heavy site clears");
    assert.equal(haulTo(recoveredPlan, steady.s6.id), steady.ctrl.id, "0017 should return to ->ctrl after heavy site clears");
    assert.include(
      mineIds(recoveredPlan),
      steady.s8.id,
      "9th source 0005 must re-admit once heavy site clears even with wasMining=false and all 2C reserves at target=0"
    );

    const nextPlan = planRoom(steady.graph, recoveredPlan);
    assert.include(mineIds(nextPlan), steady.s8.id, "9th source must stay stable on subsequent tick (no period-2 flip-flop)");
    assert.equal(haulTo(nextPlan, steady.s3.id), steady.ctrl.id, "0013 must remain stable on ->ctrl");
    assert.equal(haulTo(nextPlan, steady.s6.id), steady.ctrl.id, "0017 must remain stable on ->ctrl");
  });

  it("still applies heavy build reserve for extension sites so core buildout is not starved", () => {
    const { plan: basePlan } = warmSteadyNinePlan();

    const withExt = buildRcl6NineSourceColony({
      storageEnergy: 0,
      energyAvailable: 1600,
      openSites: [
        {
          id: "siteExt",
          structureType: STRUCTURE_EXTENSION,
          pos: { x: 22, y: 24, roomName: "W1N1" },
          progress: 0,
          progressTotal: 3000
        } as any
      ]
    });
    withExt.graph.built.extension = 39;
    const extPlan = planRoom(withExt.graph, basePlan);
    assert.equal(
      haulTo(extPlan, withExt.s3.id),
      withExt.spawn.id,
      "extension site should keep full spawn build reserve (0013 -> spawn)"
    );
  });
});

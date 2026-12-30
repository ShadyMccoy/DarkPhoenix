/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { amount, flowOf } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { bookPlan, bookRun, openLedger, reconcile } from "../../src/ops/ledger";
import { scoreHaulMineral, scoreMineMineral } from "../../src/ops/ops";
import { planRoom } from "../../src/ops/planner";
import { offeredSites, Survey } from "../../src/ops/sites";
import { NodeGraph, WorldNode } from "../../src/ops/types";
import { BODY_PART_LIMIT, EXTRACTOR_PERIOD, bodyCost, partCount } from "../../src/primitives";
import { mineralMinerBody } from "../../src/sizing";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

function setupGlobals(): { prevGame: any } {
  const g = global as any;
  Object.assign(g, constants);
  const prevGame = g.Game;
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: { W1N1: { name: "W1N1" } },
    map: {
      getRoomTerrain: () => ({
        get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
      })
    }
  };
  return { prevGame };
}

const working = (job: string): any => ({
  name: job,
  memory: { job },
  spawning: false,
  ticksToLive: 1400,
  room: { name: "W1N1" },
  pos: { x: 15, y: 24, roomName: "W1N1" },
  body: [],
  store: { energy: 0, getCapacity: () => 50, getFreeCapacity: () => 50, getUsedCapacity: () => 0 },
  getActiveBodyparts: () => 5
});
const STAFF = [working("mine:src:s1"), working("haul:src:s1->spawn:W1N1")];

function makeGraph(opts: {
  rcl?: number;
  spawns?: number;
  extensions?: number;
  storageEnergy?: number;
  storageFree?: number;
  hasExtractor?: boolean;
  hasMinContainer?: boolean;
  mineralAmount?: number;
  mineralStock?: number;
  hasStorage?: boolean;
  creeps?: any[];
}): NodeGraph {
  const {
    rcl = 8,
    spawns = 3,
    extensions = 60,
    storageEnergy = 100000,
    storageFree = 800000,
    hasExtractor = true,
    hasMinContainer = true,
    mineralAmount = 70000,
    mineralStock = 0,
    hasStorage = true,
    creeps = STAFF
  } = opts;
  const storageObj: any = hasStorage
    ? {
        structureType: constants.STRUCTURE_STORAGE,
        pos: { x: 25, y: 23, roomName: "W1N1" },
        store: {
          energy: storageEnergy,
          H: mineralStock,
          getFreeCapacity: () => storageFree
        }
      }
    : null;
  const minContainer: any = hasMinContainer
    ? {
        structureType: constants.STRUCTURE_CONTAINER,
        pos: { x: 36, y: 13, roomName: "W1N1" },
        store: { H: 0, energy: 0, getFreeCapacity: () => 2000 }
      }
    : null;
  const spawnNode: WorldNode = {
    id: "spawn:W1N1",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    spots: 8,
    edges: {},
    bufferedEnergy: storageEnergy,
    live: true,
    spawns: Array.from({ length: spawns }, (_, i) => ({
      name: i === 0 ? "Spawn1" : `W1N1-spawn${i + 1}`,
      pos: { x: 25, y: 25, roomName: "W1N1" }
    })) as any,
    stores: storageObj ? [storageObj] : [],
    refills: []
  };
  const ctrlNode: WorldNode = {
    id: "ctrl:c1",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 10,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    live: true,
    owned: true,
    controller: { id: "c1", level: rcl, ticksToDowngrade: 20000 } as any
  };
  const srcNode: WorldNode = {
    id: "src:s1",
    kind: "source",
    room: "W1N1",
    x: 15,
    y: 25,
    spots: 5,
    edges: {},
    bufferedEnergy: 500,
    live: true,
    controllerNodeId: ctrlNode.id,
    sourceCapEt: 10
  };
  const minNode: WorldNode = {
    id: "min:m1",
    kind: "mineral",
    room: "W1N1",
    x: 37,
    y: 13,
    spots: 8,
    edges: {},
    bufferedEnergy: 0,
    bufferedMineral: 0,
    live: true,
    mineralType: "H" as MineralConstant,
    mineralAmount,
    mineralStock,
    mineral: { id: "m1", mineralType: "H", mineralAmount, pos: { x: 37, y: 13, roomName: "W1N1" } } as any,
    extractor: hasExtractor
      ? ({ id: "e1", cooldown: 0, pos: { x: 37, y: 13, roomName: "W1N1" } } as any)
      : undefined,
    stores: minContainer ? [minContainer] : []
  };
  const join = (a: WorldNode, b: WorldNode, dist: number): void => {
    a.edges[b.id] = { to: b.id, dist, steps: dist, roaded: false, swampTiles: 0 };
    b.edges[a.id] = { to: a.id, dist, steps: dist, roaded: false, swampTiles: 0 };
  };
  join(spawnNode, ctrlNode, 12);
  join(spawnNode, srcNode, 10);
  join(spawnNode, minNode, 12);

  const cap = rcl >= 8 ? 12900 : rcl >= 7 ? 5600 : 2300;
  return {
    tick: 1000,
    roomName: "W1N1",
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [srcNode.id]: "W1N1" },
    rooms: {
      W1N1: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: 1000,
        energyAvailable: cap,
        energyCapacityAvailable: cap,
        creeps
      }
    },
    nodes: {
      [spawnNode.id]: spawnNode,
      [ctrlNode.id]: ctrlNode,
      [srcNode.id]: srcNode,
      [minNode.id]: minNode
    },
    spawnNode,
    controllerNode: ctrlNode,
    mineralNode: minNode,
    controllerNodes: [ctrlNode],
    sourceNodes: [srcNode],
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: { extension: extensions, storage: hasStorage ? 1 : 0, extractor: hasExtractor ? 1 : 0, container: hasMinContainer ? 1 : 0 },
    hasStorage,
    containerPositions: new Set(hasMinContainer ? [36 * 50 + 13] : []),
    occupiedPositions: new Set([37 * 50 + 13]),
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
}

describe("mineral harvest (Tier 0)", () => {
  let prevGame: any;
  beforeEach(() => {
    prevGame = setupGlobals().prevGame;
  });
  afterEach(() => {
    (global as any).Game = prevGame;
  });

  it("offers extractor at RCL8 with storage and spare capacity, and mineral container once extractor stands", () => {
    const emptyPlacement = {
      extensions: [],
      sacs: [],
      sourceContainers: {},
      controllerContainer: null,
      controllerLink: null,
      sourceLinks: {},
      spawnLink: null,
      storage: { structureType: "storage", x: 25, y: 23, score: 1, forNodeId: "spawn:W1N1" },
      tellerPost: null,
      terminal: null,
      spawns: [],
      towers: [],
      computeCpu: 0
    } as any;

    const noExt = offeredSites({
      graph: makeGraph({ hasExtractor: false, hasMinContainer: false }),
      placement: emptyPlacement,
      ops: [],
      budget: 12900
    } as Survey);
    assert.isTrue(noExt.some(s => s.structureType === constants.STRUCTURE_EXTRACTOR), "expected extractor site offer");
    assert.isFalse(
      noExt.some(s => s.structureType === constants.STRUCTURE_CONTAINER && s.forNodeId === "min:m1"),
      "mineral container must wait until extractor stands"
    );

    const standing = makeGraph({ hasExtractor: true, hasMinContainer: false });
    const { ops } = planRoom(standing);
    const withExt = offeredSites({ graph: standing, placement: emptyPlacement, ops, budget: 12900 } as Survey);
    const unwanted = offeredSites({ graph: standing, placement: emptyPlacement, ops: [], budget: 12900 } as Survey);
    assert.isFalse(
      unwanted.some(s => s.structureType === constants.STRUCTURE_CONTAINER && s.forNodeId === "min:m1"),
      "a container for ore nobody mines"
    );
    assert.isTrue(
      withExt.some(s => s.structureType === constants.STRUCTURE_CONTAINER && s.forNodeId === "min:m1"),
      "expected mineral container site offer once extractor stands"
    );
  });

  it("does not offer extractor at RCL6/7 with low storage energy or missing extensions", () => {
    const emptyPlacement = {
      extensions: [],
      sacs: [],
      sourceContainers: {},
      controllerContainer: null,
      controllerLink: null,
      sourceLinks: {},
      spawnLink: null,
      storage: null,
      tellerPost: null,
      terminal: null,
      spawns: [],
      towers: [],
      computeCpu: 0
    } as any;
    const rcl6 = offeredSites({
      graph: makeGraph({ rcl: 6, spawns: 1, extensions: 40, storageEnergy: 100, hasExtractor: false }),
      placement: emptyPlacement,
      ops: [],
      budget: 2300
    } as Survey);
    assert.isFalse(rcl6.some(s => s.structureType === constants.STRUCTURE_EXTRACTOR), "RCL6 low-storage should not offer extractor");

    const rcl7 = offeredSites({
      graph: makeGraph({ rcl: 7, spawns: 2, extensions: 45, storageEnergy: 800, hasExtractor: false }),
      placement: emptyPlacement,
      ops: [],
      budget: 5600
    } as Survey);
    assert.isFalse(rcl7.some(s => s.structureType === constants.STRUCTURE_EXTRACTOR), "RCL7 low-storage should not offer extractor");
  });

  it("plans mineMineral and haulMineral when extractor stands with spare capacity, and stops on cap/depletion/full storage", () => {
    const ready = planRoom(makeGraph({}));
    assert.isTrue(ready.ops.some(o => o.kind === "mineMineral"), "expected mineMineral op");
    assert.isTrue(ready.ops.some(o => o.kind === "haulMineral"), "expected haulMineral op");

    const depleted = planRoom(makeGraph({ mineralAmount: 0 }));
    assert.isFalse(depleted.ops.some(o => o.kind === "mineMineral"), "must not mine depleted mineral");

    const capped = planRoom(makeGraph({ mineralStock: 50000 }));
    assert.isFalse(capped.ops.some(o => o.kind === "mineMineral"), "must stop at RAW_MINERAL_CREDIT_CAP");

    const fullStorage = planRoom(makeGraph({ storageFree: 500 }));
    assert.isFalse(fullStorage.ops.some(o => o.kind === "mineMineral"), "must stop when storage near full");
  });

  it("sizes mineralMinerBody within budget and BODY_PART_LIMIT", () => {
    assert.isNull(mineralMinerBody(149));
    assert.deepEqual(mineralMinerBody(2300), { work: 20, carry: 0, move: 5 });
    assert.deepEqual(mineralMinerBody(5600), { work: 40, carry: 0, move: 10 });
    assert.deepEqual(mineralMinerBody(12900), { work: 40, carry: 0, move: 10 });
    for (let b = 150; b <= 12900; b += 250) {
      const m = mineralMinerBody(b)!;
      assert.isAtMost(bodyCost(m), b);
      assert.isAtMost(partCount(m), BODY_PART_LIMIT);
    }
  });

  it("scores and reconciles mineMineral and haulMineral under the op contract", () => {
    const mScore = scoreMineMineral({ work: 40, carry: 0, move: 10 }, 1452);
    assert.isTrue(mScore.ok);
    assert.closeTo(mScore.outputEt, 40 / EXTRACTOR_PERIOD, 1e-9);
    assert.isBelow(mScore.consumes.cpuPerTick, 0.1);

    const hScore = scoreHaulMineral({ work: 0, carry: 6, move: 6 }, 13, 1480, mScore.outputEt);
    assert.isTrue(hScore.ok);
    assert.closeTo(hScore.outputEt, mScore.outputEt, 1e-9);

    const [, mineMin] = makeCrewedOp(
      "mineMineral",
      "W1N1",
      { spawnNodeId: "spawn:W1N1", mineralNodeId: "min:m1", mineralRate: mScore.outputEt, body: { work: 40, carry: 0, move: 10 }, count: 1, walk: 12 },
      { priority: 80, replaceLead: 100 }
    );
    const [, haulMin] = makeCrewedOp(
      "haulMineral",
      "W1N1",
      { spawnNodeId: "spawn:W1N1", supply: flowOf(mineMin.score, "mineral"), toNodeId: "spawn:W1N1", body: { work: 0, carry: 6, move: 6 }, count: 1, walk: 12, dist: 13, fuel: 0 },
      { priority: 75, replaceLead: 50 }
    );
    const ledger = openLedger(0, 8, 0);
    const onStation = new Map([
      [mineMin.id, [mineMin.body]],
      [haulMin.id, [haulMin.body]]
    ]);
    for (let t = 0; t < 60; t++) {
      bookPlan(ledger, [mineMin, haulMin], 0, onStation);
      if (t % 6 === 0) bookRun(ledger, mineMin, { gave: [amount("mineral", "min:m1", 40)], cpu: 0.2 });
      if (t === 30 || t === 59) bookRun(ledger, haulMin, { gave: [amount("mineral", "spawn:W1N1", 200)], cpu: 0.2 });
    }
    const vars = reconcile(ledger);
    const vm = vars.find(v => v.id === mineMin.id)!;
    const vh = vars.find(v => v.id === haulMin.id)!;
    assert.equal(vm.good, "mineral");
    assert.closeTo(vm.actual, 400 / 60, 1e-6);
    assert.equal(vh.good, "mineral");
    assert.closeTo(vh.actual, 400 / 60, 1e-6);
  });
});

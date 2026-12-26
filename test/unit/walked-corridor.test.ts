/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { Op } from "../../src/ops/contract";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { Offer, STRATEGIES, Survey, walkedCorridor } from "../../src/ops/sites";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

const HOME = "W9N9";
const REMOTE = "W10N9";

const rim = (x: number, y: number): number => (y === 0 || y === 49 ? C.TERRAIN_MASK_WALL : 0);

function setupGlobals(extra: (room: string, x: number, y: number) => number = () => 0) {
  const terrain = (room: string, x: number, y: number): number => rim(x, y) || extra(room, x, y);
  const g = global as any;
  const names = [
    "Game",
    "CONTROLLER_STRUCTURES",
    "STRUCTURE_ROAD",
    "STRUCTURE_EXTENSION",
    "STRUCTURE_SPAWN",
    "STRUCTURE_CONTAINER",
    "STRUCTURE_STORAGE",
    "TERRAIN_MASK_WALL",
    "TERRAIN_MASK_SWAMP",
    "ERR_NO_PATH",
    "ERR_INVALID_ARGS",
    "LOOK_STRUCTURES"
  ];
  const saved: Record<string, any> = {};
  for (const n of names) saved[n] = g[n];
  for (const n of names.slice(1)) g[n] = C[n];
  const remote = {
    findExitTo: () => C.FIND_EXIT_RIGHT,
    find: () => Array.from({ length: 48 }, (_, i) => ({ x: 49, y: i + 1 })),
    lookForAt: () => []
  };
  g.Game = {
    rooms: { [REMOTE]: remote },
    map: { getRoomTerrain: (room: string) => ({ get: (x: number, y: number) => terrain(room, x, y) }) }
  };
  return () => {
    for (const n of names) g[n] = saved[n];
  };
}

function haulOps(spawnEnergyEt: number): Op[] {
  const [hire, op] = makeCrewedOp(
    "haul",
    HOME,
    {
      spawnNodeId: "spawn",
      supply: flow("energy", "rs", 10),
      toNodeId: "spawn",
      body: { work: 0, carry: 6, move: 6 },
      count: 1,
      walk: 0,
      dist: 60
    },
    { priority: 1, replaceLead: 0 }
  );
  (hire as any).score = { ...hire.score, energyEt: spawnEnergyEt };
  return [hire, op];
}

function survey(rcl: number, extensions: number, haulEt = 4): Survey {
  const spawn = { id: "spawn", kind: "spawn", room: HOME, x: 25, y: 25, stores: [], spawns: [{}] };
  const rs = { id: "rs", kind: "source", room: REMOTE, x: 10, y: 25 };
  return {
    graph: {
      roomName: HOME,
      rooms: { [HOME]: { rcl, energyCapacityAvailable: 1300 } },
      built: { road: 0, extension: extensions, container: 5, storage: 1, spawn: 1, link: 2 },
      openSites: [],
      nodes: { spawn, rs },
      sourceNodes: [rs],
      controllerNode: undefined,
      spawnNode: spawn,
      hasStorage: true,
      roadPositions: new Set<number>(),
      containerPositions: new Set<number>(),
      occupiedPositions: new Set<number>()
    },
    placement: {
      extensions: [],
      sourceContainers: {},
      controllerContainer: null,
      controllerLink: null,
      sourceLinks: {},
      spawnLink: null,
      storage: null,
      spawns: []
    },
    ops: haulOps(haulEt),
    budget: 800
  } as unknown as Survey;
}

const corridorOffers = (s: Survey): Offer[] =>
  STRATEGIES.reduce<Offer[]>((all, strategy) => all.concat(strategy(s)), []).filter(o =>
    o.why.endsWith("walked corridor")
  );

describe("walked cross-room corridor (L2)", () => {
  it("walks the same tiles whichever end it starts from, across the border and off the exits", () => {
    const restore = setupGlobals();
    try {
      const a = { room: REMOTE, x: 10, y: 25 };
      const b = { room: HOME, x: 25, y: 25 };
      const there = walkedCorridor(a, b)!;
      const back = walkedCorridor(b, a)!;
      assert.deepEqual(there, back);
      assert.isAtLeast(there.length, 55);
      assert.isTrue(there.some(t => t.room === REMOTE) && there.some(t => t.room === HOME));
      for (const t of there) {
        assert.isAbove(t.x, 0);
        assert.isBelow(t.x, 49);
        assert.isAbove(t.y, 0);
        assert.isBelow(t.y, 49);
      }
    } finally {
      restore();
    }
  });

  it("follows the walk, not a line to the nearest exit, when the exit lies off the way", () => {
    const restore = setupGlobals((room, x, y) => (room === REMOTE && x > 30 && y > 30 ? C.TERRAIN_MASK_WALL : 0));
    try {
      const path = walkedCorridor({ room: REMOTE, x: 10, y: 45 }, { room: HOME, x: 25, y: 10 })!;
      assert.isAbove(path.length, 0);
      assert.isFalse(path.some(t => t.room === REMOTE && t.x > 30 && t.y > 30));
      assert.isTrue(path.some(t => t.room === REMOTE && t.y < 45 && t.x > 10));
    } finally {
      restore();
    }
  });

  it("offers no plain remote or home tile while an extension is still unbuilt", () => {
    const restore = setupGlobals();
    try {
      assert.lengthOf(corridorOffers(survey(4, 19)), 0);
    } finally {
      restore();
    }
  });

  it("offers no corridor at all for a room with several spawns", () => {
    const restore = setupGlobals();
    try {
      assert.lengthOf(corridorOffers(survey(7, C.CONTROLLER_STRUCTURES.extension[7])), 0);
    } finally {
      restore();
    }
  });

  it("offers nothing for a corridor that takes longer than the payback window to repay", () => {
    const restore = setupGlobals();
    try {
      assert.lengthOf(corridorOffers(survey(4, C.CONTROLLER_STRUCTURES.extension[4], 1.5)), 0);
    } finally {
      restore();
    }
  });

  it("offers the whole walked path, remote and home legs, once every extension stands", () => {
    const restore = setupGlobals();
    try {
      const s = survey(4, C.CONTROLLER_STRUCTURES.extension[4]);
      const offers = corridorOffers(s);
      const path = walkedCorridor({ room: REMOTE, x: 10, y: 25 }, { room: HOME, x: 25, y: 25 })!;
      const walked = new Set(path.map(t => `${t.room}:${t.x},${t.y}`));
      assert.isAtLeast(path.length, 25);
      assert.equal(offers.length, path.length);
      for (const o of offers) assert.isTrue(walked.has(`${o.room ?? HOME}:${o.x},${o.y}`));
      assert.isAbove(offers.filter(o => o.room === REMOTE).length, 10);
      assert.isAbove(offers.filter(o => o.room === undefined).length, 10);
      assert.closeTo(offers[0].gainEt, (0.25 * 4) / path.length, 1e-9);
    } finally {
      restore();
    }
  });
});

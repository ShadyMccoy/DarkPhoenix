/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { computeBestRelaySpot } from "../../src/ops/placement";
import { Survey, bestSite } from "../../src/ops/sites";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  CONTROLLER_STRUCTURES,
  ERR_INVALID_ARGS,
  ERR_NO_PATH,
  FIND_EXIT_BOTTOM,
  FIND_EXIT_LEFT,
  FIND_EXIT_RIGHT,
  FIND_EXIT_TOP,
  SOURCE_ENERGY_CAPACITY
} = require("@screeps/common/lib/constants");

function plainTerrain() {
  return {
    get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 0 : 0)
  };
}

function exitTilesFor(dir: number): RoomPosition[] {
  const out: RoomPosition[] = [];
  if (dir === FIND_EXIT_TOP) for (let x = 1; x <= 48; x++) out.push({ x, y: 0 } as RoomPosition);
  if (dir === FIND_EXIT_BOTTOM) for (let x = 1; x <= 48; x++) out.push({ x, y: 49 } as RoomPosition);
  if (dir === FIND_EXIT_LEFT) for (let y = 1; y <= 48; y++) out.push({ x: 0, y } as RoomPosition);
  if (dir === FIND_EXIT_RIGHT) for (let y = 1; y <= 48; y++) out.push({ x: 49, y } as RoomPosition);
  return out;
}

function makeHaul(fromId: string, toId: string, body: { work: number; carry: number; move: number }, dist: number, rate = 10, kind: "haul" | "roadHaul" = "haul") {
  return makeCrewedOp(
    kind,
    "W1N1",
    {
      spawnNodeId: "spawn",
      supply: flow("energy", fromId, rate),
      toNodeId: toId,
      dist,
      count: 1,
      body,
      walk: 0
    },
    { priority: 200, replaceLead: 0 }
  );
}

describe("MS-LINK-WASTE: source link pricing and multi-hop relay legs", () => {
  let prevRooms: any;
  let prevMap: any;

  beforeEach(() => {
    (global as any).CONTROLLER_STRUCTURES = CONTROLLER_STRUCTURES;
    (global as any).ERR_INVALID_ARGS = ERR_INVALID_ARGS;
    (global as any).ERR_NO_PATH = ERR_NO_PATH;
    (global as any).FIND_EXIT_TOP = FIND_EXIT_TOP;
    (global as any).FIND_EXIT_BOTTOM = FIND_EXIT_BOTTOM;
    (global as any).FIND_EXIT_LEFT = FIND_EXIT_LEFT;
    (global as any).FIND_EXIT_RIGHT = FIND_EXIT_RIGHT;
    (global as any).SOURCE_ENERGY_CAPACITY = SOURCE_ENERGY_CAPACITY;
    prevRooms = Game.rooms;
    prevMap = Game.map;
  });

  afterEach(() => {
    (Game as any).rooms = prevRooms;
    (Game as any).map = prevMap;
  });

  it("does not let a close home source link steal a slot from a relay scoring > 0.25 e/t", () => {
    (Game as any).rooms = {
      W1N1: {
        name: "W1N1",
        findExitTo: (rn: string) => (rn === "W2N1" ? FIND_EXIT_LEFT : ERR_NO_PATH),
        find: (dir: number) => exitTilesFor(dir)
      }
    };
    (Game as any).map = {
      getRoomTerrain: () => plainTerrain()
    };

    const ctrl = { id: "ctrl", kind: "controller", room: "W1N1", x: 25, y: 10, link: { pos: { x: 23, y: 12 } } };
    const spawn = { id: "spawn", kind: "spawn", room: "W1N1", x: 25, y: 25, stores: [{ structureType: "storage" }] };
    const closeHome = { id: "src:home", kind: "source", room: "W1N1", x: 10, y: 10 };
    const westRemote = { id: "src:west", kind: "source", room: "W2N1", x: 40, y: 10 };

    const survey = {
      graph: {
        roomName: "W1N1",
        rooms: { W1N1: { rcl: 6, energyCapacityAvailable: 2300 } },
        built: { link: 2, storage: 1 },
        openSites: [],
        raids: {},
        nodes: { ctrl, spawn, "src:home": closeHome, "src:west": westRemote },
        sourceNodes: [closeHome, westRemote],
        controllerNode: ctrl,
        spawnNode: spawn,
        hasStorage: true,
        containerPositions: new Set<number>(),
        occupiedPositions: new Set<number>(),
        roadPositions: new Set<number>()
      },
      placement: {
        extensions: [],
        sourceContainers: {},
        controllerContainer: null,
        controllerLink: null,
        sourceLinks: {
          "src:home": { structureType: "link", x: 8, y: 9, forNodeId: "src:home", score: 1 }
        },
        spawnLink: null,
        storage: null,
        spawns: [],
        towers: []
      },
      ops: [
        ...makeHaul("src:home", "spawn", { work: 0, carry: 6, move: 3 }, 15, 10, "roadHaul"),
        ...makeHaul("src:west", "ctrl", { work: 0, carry: 12, move: 12 }, 35, 10, "haul")
      ],
      budget: 2300
    } as unknown as Survey;

    const chosen = bestSite(survey);
    assert.isNotNull(chosen);
    assert.equal(chosen!.structureType, "link");
    assert.equal(chosen!.why, "relay shortens remote hauls", "close 6C3M home source link stole slot from west relay");
    assert.isAbove(chosen!.gainEt, 0.25);
  });

  it("skips a home source link whose haul cost does not exceed the 3% link tax", () => {
    (Game as any).rooms = {
      W1N1: {
        name: "W1N1",
        findExitTo: () => ERR_NO_PATH,
        find: () => []
      }
    };
    (Game as any).map = {
      getRoomTerrain: () => plainTerrain()
    };

    const ctrl = { id: "ctrl", kind: "controller", room: "W1N1", x: 25, y: 10, link: { pos: { x: 23, y: 12 } } };
    const spawn = { id: "spawn", kind: "spawn", room: "W1N1", x: 25, y: 25, stores: [] };
    const closeHome = { id: "src:close", kind: "source", room: "W1N1", x: 18, y: 25 };

    const survey = {
      graph: {
        roomName: "W1N1",
        rooms: { W1N1: { rcl: 6, energyCapacityAvailable: 2300 } },
        built: { link: 1, storage: 0 },
        openSites: [],
        raids: {},
        nodes: { ctrl, spawn, "src:close": closeHome },
        sourceNodes: [closeHome],
        controllerNode: ctrl,
        spawnNode: spawn,
        hasStorage: false,
        containerPositions: new Set<number>(),
        occupiedPositions: new Set<number>(),
        roadPositions: new Set<number>()
      },
      placement: {
        extensions: [],
        sourceContainers: {},
        controllerContainer: null,
        controllerLink: null,
        sourceLinks: {
          "src:close": { structureType: "link", x: 16, y: 25, forNodeId: "src:close", score: 1 }
        },
        spawnLink: null,
        storage: null,
        spawns: [],
        towers: []
      },
      ops: [...makeHaul("src:close", "spawn", { work: 0, carry: 4, move: 2 }, 7, 10, "roadHaul")],
      budget: 2300
    } as unknown as Survey;

    const chosen = bestSite(survey);
    assert.notEqual(chosen?.structureType, "link", "money-losing source link should not be offered");
  });

  it("includes diagonal/2-hop remote hauls in relayLegs via walkTiles entry tile", () => {
    (Game as any).rooms = {
      W1N1: {
        name: "W1N1",
        findExitTo: () => ERR_NO_PATH,
        find: () => []
      }
    };
    (Game as any).map = {
      getRoomTerrain: () => plainTerrain()
    };

    const ctrl = { id: "ctrl", kind: "controller", room: "W1N1", x: 25, y: 10, link: { pos: { x: 23, y: 12 } } };
    const spawn = { id: "spawn", kind: "spawn", room: "W1N1", x: 25, y: 25 };
    const swDiag = { id: "src:w2n0", kind: "source", room: "W2N0", x: 40, y: 10 };
    const seDiag = { id: "src:w0n0", kind: "source", room: "W0N0", x: 10, y: 10 };

    const survey = {
      graph: {
        roomName: "W1N1",
        rooms: { W1N1: { rcl: 7, energyCapacityAvailable: 5600 } },
        built: { link: 1, storage: 1 },
        openSites: [],
        raids: {},
        nodes: { ctrl, spawn, "src:w2n0": swDiag, "src:w0n0": seDiag },
        sourceNodes: [swDiag, seDiag],
        controllerNode: ctrl,
        spawnNode: spawn,
        hasStorage: true,
        containerPositions: new Set<number>(),
        occupiedPositions: new Set<number>(),
        roadPositions: new Set<number>()
      },
      placement: {
        extensions: [],
        sourceContainers: {},
        controllerContainer: null,
        controllerLink: null,
        sourceLinks: {},
        spawnLink: null,
        storage: null,
        spawns: [],
        towers: []
      },
      ops: [
        ...makeHaul("src:w2n0", "ctrl", { work: 0, carry: 20, move: 20 }, 40, 10, "haul"),
        ...makeHaul("src:w0n0", "ctrl", { work: 0, carry: 20, move: 20 }, 40, 10, "haul")
      ],
      budget: 5600
    } as unknown as Survey;

    const chosen = bestSite(survey);
    assert.isNotNull(chosen, "diagonal 2-hop remote hauls must produce a relay offer");
    assert.equal(chosen!.structureType, "link");
    assert.equal(chosen!.why, "relay shortens remote hauls");
    assert.isAbove(chosen!.gainEt, 0.25);
  });

  it("falls back to Game.map.findRoute for diagonal rooms when terrain is unavailable, and guards cleanly when unmocked", () => {
    (Game as any).rooms = {
      W3N3: {
        name: "W3N3",
        findExitTo: () => ERR_NO_PATH,
        find: (dir: number) => exitTilesFor(dir)
      }
    };
    const ctrl = { id: "ctrl", kind: "controller", room: "W3N3", x: 25, y: 10, link: { pos: { x: 23, y: 12 } } };
    const spawn = { id: "spawn", kind: "spawn", room: "W3N3", x: 25, y: 25 };
    const diag = { id: "src:diag", kind: "source", room: "W4N2", x: 40, y: 10 };

    const makeSurvey = () =>
      ({
        graph: {
          roomName: "W3N3",
          rooms: { W3N3: { rcl: 7, energyCapacityAvailable: 5600 } },
          built: { link: 1, storage: 1 },
          openSites: [],
          raids: {},
          nodes: { ctrl, spawn, "src:diag": diag },
          sourceNodes: [diag],
          controllerNode: ctrl,
          spawnNode: spawn,
          hasStorage: true,
          containerPositions: new Set<number>(),
          occupiedPositions: new Set<number>(),
          roadPositions: new Set<number>()
        },
        placement: {
          extensions: [],
          sourceContainers: {},
          controllerContainer: null,
          controllerLink: null,
          sourceLinks: {},
          spawnLink: null,
          storage: null,
          spawns: [],
          towers: []
        },
        ops: makeCrewedOp(
          "haul",
          "W3N3",
          {
            spawnNodeId: "spawn",
            supply: flow("energy", "src:diag", 15),
            toNodeId: "ctrl",
            dist: 40,
            count: 1,
            body: { work: 0, carry: 25, move: 25 },
            walk: 0
          },
          { priority: 200, replaceLead: 0 }
        ),
        budget: 5600
      } as unknown as Survey);

    (Game as any).map = {
      getRoomTerrain: () => plainTerrain(),
      findRoute: () => [{ exit: FIND_EXIT_LEFT, room: "W4N3" }]
    };
    const origGetTerrain = Game.map.getRoomTerrain;
    (Game as any).map.getRoomTerrain = (rn: string) => {
      if (rn === "W3N3") return plainTerrain();
      throw new Error("missing terrain");
    };
    const viaRoute = bestSite(makeSurvey());
    assert.isNotNull(viaRoute, "should fall back to Game.map.findRoute when multi-hop terrain fails");
    assert.equal(viaRoute!.why, "relay shortens remote hauls");

    (Game as any).map.getRoomTerrain = origGetTerrain;
    delete (Game as any).map.findRoute;
    const origRooms = (Game as any).rooms.W3N3;
    (Game as any).rooms.W3N3 = { ...origRooms, findExitTo: () => ERR_NO_PATH };
    (Game as any).map.getRoomTerrain = (rn: string) => (rn === "W3N3" ? plainTerrain() : undefined);
    assert.isNull(bestSite(makeSurvey()), "should return null cleanly without throwing when both walkTiles and findRoute are unavailable");
  });

  it("combines multiple legs entering the same exit tile without double-counting flow past link cap", () => {
    (Game as any).map = {
      getRoomTerrain: () => plainTerrain()
    };
    const graph = {
      roomName: "W1N1",
      occupiedPositions: new Set<number>(),
      spawnNode: { id: "spawn", kind: "spawn", room: "W1N1", x: 25, y: 25 },
      controllerNode: { id: "ctrl", kind: "controller", room: "W1N1", x: 25, y: 10 },
      sourceNodes: []
    } as any;

    const single = computeBestRelaySpot(graph, [
      { entryX: 1, entryY: 25, destId: "ctrl", destX: 25, destY: 10, destLinkX: 23, destLinkY: 12, flowEt: 10 }
    ]);
    const doubled = computeBestRelaySpot(graph, [
      { entryX: 1, entryY: 25, destId: "ctrl", destX: 25, destY: 10, destLinkX: 23, destLinkY: 12, flowEt: 10 },
      { entryX: 1, entryY: 25, destId: "ctrl", destX: 25, destY: 10, destLinkX: 23, destLinkY: 12, flowEt: 10 }
    ]);
    const merged = computeBestRelaySpot(graph, [
      { entryX: 1, entryY: 25, destId: "ctrl", destX: 25, destY: 10, destLinkX: 23, destLinkY: 12, flowEt: 20 }
    ]);

    assert.isNotNull(single);
    assert.isNotNull(doubled);
    assert.isNotNull(merged);
    assert.closeTo(doubled!.score, merged!.score, 0.005, "two identical 10 e/t legs must match one 20 e/t leg");
    assert.isAbove(doubled!.score, single!.score);
    assert.closeTo(doubled!.score, single!.score * 2, 0.03);
  });
});

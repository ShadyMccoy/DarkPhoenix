/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { Op } from "../../src/ops/contract";
import { flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { Offer, STRATEGIES, Survey } from "../../src/ops/sites";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function setupGlobals(
  terrains: Record<string, (x: number, y: number) => number>,
  rooms: Record<string, any> = {}
) {
  const g = global as any;
  const keys = [
    "Game",
    "CONTROLLER_STRUCTURES",
    "EXTENSION_ENERGY_CAPACITY",
    "STRUCTURE_ROAD",
    "STRUCTURE_EXTENSION",
    "STRUCTURE_CONTAINER",
    "STRUCTURE_STORAGE",
    "STRUCTURE_LINK",
    "STRUCTURE_SPAWN",
    "TERRAIN_MASK_WALL",
    "TERRAIN_MASK_SWAMP",
    "ERR_NO_PATH",
    "ERR_INVALID_ARGS",
    "LOOK_STRUCTURES",
    "SOURCE_ENERGY_CAPACITY"
  ];
  const saved: Record<string, any> = {};
  for (const k of keys) saved[k] = g[k];
  for (const k of keys) {
    if (k !== "Game") g[k] = C[k];
  }
  g.Game = {
    rooms,
    map: {
      getRoomTerrain: (name: string) => ({
        get: terrains[name] ?? (() => 0)
      })
    }
  };
  return () => {
    for (const k of keys) g[k] = saved[k];
  };
}

function makeHaulOps(fromId: string, toId: string, spawnEnergyEt: number, dist = 15): [Op, Op] {
  const [hire, op] = makeCrewedOp(
    "roadHaul",
    "W1N1",
    {
      spawnNodeId: "spawn",
      supply: flow("energy", fromId, 10),
      toNodeId: toId,
      body: { work: 0, carry: 6, move: 3 },
      count: 1,
      walk: 0,
      dist,
      tiles: dist
    },
    { priority: 1, replaceLead: 0 }
  );
  (hire as any).score = { ...hire.score, energyEt: spawnEnergyEt };
  return [hire, op];
}

function allRoadOffers(survey: Survey): Offer[] {
  return STRATEGIES.flatMap(s => s(survey)).filter(o => o.structureType === C.STRUCTURE_ROAD);
}

function allLinkOffers(survey: Survey): Offer[] {
  return STRATEGIES.flatMap(s => s(survey)).filter(o => o.structureType === C.STRUCTURE_LINK);
}

function makeSurvey(opts: {
  roomName?: string;
  controllerLink?: { x: number; y: number } | null;
  sourceLinks?: Record<string, { x: number; y: number }>;
  spawnLink?: { x: number; y: number } | null;
  roadPositions?: Set<number>;
  occupiedPositions?: Set<number>;
  ops: Op[];
  remoteSource?: { id: string; room: string; x: number; y: number };
}): Survey {
  const roomName = opts.roomName ?? "W1N1";
  const spawn = { id: "spawn", kind: "spawn", room: roomName, x: 23, y: 23, stores: [{ structureType: C.STRUCTURE_STORAGE, pos: { x: 23, y: 23 } }], spawns: [{}] };
  const ctrl = { id: "ctrl", kind: "controller", room: roomName, x: 25, y: 10, stores: [] };
  const src = { id: "src1", kind: "source", room: roomName, x: 10, y: 25, sourceCapEt: 10 };
  const sourceNodes: any[] = [src];
  const nodes: Record<string, any> = { spawn, ctrl, src1: src };
  if (opts.remoteSource) {
    const r = { ...opts.remoteSource, kind: "source", sourceCapEt: 10 };
    sourceNodes.push(r);
    nodes[r.id] = r;
  }
  const sourceLinks: Record<string, any> = {};
  for (const [id, p] of Object.entries(opts.sourceLinks ?? {})) {
    sourceLinks[id] = { structureType: C.STRUCTURE_LINK, x: p.x, y: p.y, forNodeId: id, score: 1 };
  }
  return {
    graph: {
      roomName,
      rooms: { [roomName]: { rcl: 5, energyCapacityAvailable: 1800 } },
      built: { road: opts.roadPositions?.size ?? 0, extension: 20, container: 3, storage: 1, spawn: 1, link: 0 },
      openSites: [],
      raids: {},
      nodes,
      sourceNodes,
      controllerNode: ctrl,
      spawnNode: spawn,
      relayNodes: [],
      hasStorage: true,
      containerPositions: new Set<number>(),
      occupiedPositions: opts.occupiedPositions ?? new Set<number>(),
      roadPositions: opts.roadPositions ?? new Set<number>()
    },
    placement: {
      extensions: [],
      sourceContainers: {},
      controllerContainer: null,
      controllerLink: opts.controllerLink
        ? { structureType: C.STRUCTURE_LINK, x: opts.controllerLink.x, y: opts.controllerLink.y, forNodeId: "ctrl", score: 1 }
        : null,
      sourceLinks,
      spawnLink: opts.spawnLink
        ? { structureType: C.STRUCTURE_LINK, x: opts.spawnLink.x, y: opts.spawnLink.y, forNodeId: "spawn", score: 1 }
        : null,
      storage: null,
      tellerPost: null,
      terminal: null,
      spawns: [],
      towers: []
    },
    ops: opts.ops,
    budget: 1800
  } as unknown as Survey;
}

describe("roads never block planned link spots", () => {
  it("excludes controllerLink (including W1N1 23,12) and sourceLinks on direct haul corridors", () => {
    const restore = setupGlobals({ W1N1: () => 0 });
    try {
      const ctrlSpot = { x: 23, y: 12 };
      const srcSpot = { x: 12, y: 25 };
      const spawnSpot = { x: 23, y: 25 };
      const ops = [
        ...makeHaulOps("src1", "ctrl", 1.5, 22),
        ...makeHaulOps("src1", "spawn", 1.2, 13),
        ...makeHaulOps("spawn", "ctrl", 1.2, 13)
      ];
      const survey = makeSurvey({
        controllerLink: ctrlSpot,
        sourceLinks: { src1: srcSpot },
        spawnLink: spawnSpot,
        ops
      });
      const roads = allRoadOffers(survey);
      assert.isAbove(roads.length, 0, "expected road offers along the corridors");
      const hitCtrl = roads.find(r => r.x === ctrlSpot.x && r.y === ctrlSpot.y);
      const hitSrc = roads.find(r => r.x === srcSpot.x && r.y === srcSpot.y);
      const hitSpawn = roads.find(r => r.x === spawnSpot.x && r.y === spawnSpot.y);
      assert.isUndefined(hitCtrl, `roads offered a road on controllerLink (${ctrlSpot.x},${ctrlSpot.y})`);
      assert.isUndefined(hitSrc, `roads offered a road on sourceLink (${srcSpot.x},${srcSpot.y})`);
      assert.isUndefined(hitSpawn, `roads offered a road on spawnLink (${spawnSpot.x},${spawnSpot.y})`);
    } finally {
      restore();
    }
  });

  it("still offers links when only a road stands on the link spot, and blocks when a non-road structure stands there", () => {
    const ctrlSpot = { x: 23, y: 12 };
    const srcSpot = { x: 12, y: 25 };
    const spawnSpot = { x: 23, y: 25 };
    const roadTile = (p: { x: number; y: number }) => p.x * 50 + p.y;
    const structuresByTile: Record<string, { structureType: string }[]> = {
      "23,12": [{ structureType: C.STRUCTURE_ROAD }],
      "12,25": [{ structureType: C.STRUCTURE_ROAD }, { structureType: C.STRUCTURE_CONTAINER }],
      "23,25": [{ structureType: C.STRUCTURE_ROAD }]
    };
    const restore = setupGlobals(
      { W1N1: () => 0 },
      {
        W1N1: {
          lookForAt: (_type: string, x: number, y: number) => structuresByTile[`${x},${y}`] ?? []
        }
      }
    );
    try {
      const roadOnly = new Set([roadTile(ctrlSpot), roadTile(srcSpot), roadTile(spawnSpot)]);
      const survey = makeSurvey({
        controllerLink: ctrlSpot,
        sourceLinks: { src1: srcSpot },
        spawnLink: spawnSpot,
        roadPositions: roadOnly,
        occupiedPositions: roadOnly,
        ops: [...makeHaulOps("src1", "ctrl", 1.5, 22), ...makeHaulOps("src1", "spawn", 1.2, 13)]
      });
      const offers = allLinkOffers(survey);
      assert.exists(
        offers.find(o => o.x === ctrlSpot.x && o.y === ctrlSpot.y),
        "controllerLink should still be offered when only a road stands on (23,12)"
      );
      assert.exists(
        offers.find(o => o.x === spawnSpot.x && o.y === spawnSpot.y),
        "spawnLink should still be offered when only a road stands on (23,25)"
      );
      assert.isUndefined(
        offers.find(o => o.x === srcSpot.x && o.y === srcSpot.y),
        "sourceLink must stay blocked when a container shares the tile with a road"
      );
    } finally {
      restore();
    }
  });

  it("keeps remoteRoads scoped to remote rooms and never targets home link spots", () => {
    const remoteRoom = {
      findExitTo: () => C.FIND_EXIT_RIGHT,
      find: () => [{ x: 49, y: 12 }],
      lookForAt: () => []
    };
    const restore = setupGlobals(
      { W1N1: () => 0, W2N1: () => C.TERRAIN_MASK_SWAMP },
      { W2N1: remoteRoom }
    );
    try {
      const ctrlSpot = { x: 23, y: 12 };
      const remoteHaul = makeCrewedOp(
        "haul",
        "W1N1",
        {
          spawnNodeId: "spawn",
          supply: flow("energy", "rsrc", 10),
          toNodeId: "spawn",
          body: { work: 0, carry: 6, move: 6 },
          count: 1,
          walk: 0,
          dist: 30
        },
        { priority: 1, replaceLead: 0 }
      );
      (remoteHaul[0] as any).score = { ...remoteHaul[0].score, energyEt: 1.5 };
      const survey = makeSurvey({
        controllerLink: ctrlSpot,
        remoteSource: { id: "rsrc", room: "W2N1", x: 30, y: 12 },
        ops: remoteHaul
      });
      const roads = allRoadOffers(survey);
      assert.isAbove(roads.length, 0);
      for (const r of roads) {
        assert.equal(r.room, "W2N1");
      }
    } finally {
      restore();
    }
  });
});

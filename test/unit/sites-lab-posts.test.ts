/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { computeRoomPlacement } from "../../src/ops/placement";
import { offeredSites } from "../../src/ops/sites";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const C: Record<string, any> = require("@screeps/common/lib/constants");

function makeGraph(posts: { x: number; y: number }[]) {
  const room = "W1N0";
  return {
    roomName: room,
    tick: 100,
    rooms: {
      [room]: {
        rcl: 7,
        rclProgress: 0,
        rclProgressTotal: 1_000_000,
        energyAvailable: 5600,
        energyCapacityAvailable: 5600,
        creeps: []
      }
    },
    nodes: {
      "src:1": { id: "src:1", kind: "source", room, x: 10, y: 10, spots: 3, edges: {} },
      "ctrl:1": { id: "ctrl:1", kind: "controller", room, x: 20, y: 12, spots: 3, edges: {} }
    },
    sourceNodes: [{ id: "src:1", kind: "source", room, x: 10, y: 10, spots: 3, edges: {} }],
    controllerNode: { id: "ctrl:1", kind: "controller", room, x: 20, y: 12, spots: 3, edges: {} },
    spawnNode: { id: "spawn:1", kind: "spawn", room, x: 26, y: 26, spawns: [{ pos: { x: 26, y: 26 } }], stores: [], edges: { "src:1": { dist: 20 } } },
    terminalNode: { id: "term:1", kind: "terminal", room, x: 29, y: 28, edges: {} },
    labNode: {
      id: "lab:1",
      kind: "lab",
      room,
      x: 29,
      y: 29,
      labs: [
        { pos: { x: 28, y: 28 } },
        { pos: { x: 28, y: 30 } },
        { pos: { x: 29, y: 30 } },
        { pos: { x: 30, y: 28 } },
        { pos: { x: 30, y: 29 } },
        { pos: { x: 30, y: 30 } }
      ],
      posts
    },
    labPositions: [
      { x: 28, y: 28 },
      { x: 28, y: 30 },
      { x: 29, y: 30 },
      { x: 30, y: 28 },
      { x: 30, y: 29 },
      { x: 30, y: 30 }
    ],
    built: { extension: 50, tower: 0, spawn: 1 },
    openSites: [],
    occupiedPositions: new Set<number>([26 * 50 + 26, 29 * 50 + 28, 28 * 50 + 28, 28 * 50 + 30, 29 * 50 + 30, 30 * 50 + 28, 30 * 50 + 29, 30 * 50 + 30]),
    obstaclePositions: new Set<number>(),
    containerPositions: new Set<number>(),
    roadPositions: new Set<number>(),
    hasStorage: true,
    miningRoomOf: { "src:1": room },
    raids: {}
  };
}

describe("sites and placement protect lab tender posts", () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setG = (k: string, v: any): void => {
    if (!saved.has(k)) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };

  beforeEach(() => {
    for (const [k, v] of Object.entries(C)) setG(k, v);
    setG("Game", {
      time: 100,
      rooms: {},
      cpu: { getUsed: () => 0 },
      map: {
        getRoomTerrain: () => ({
          get: (x: number, y: number) => (x === 0 || x === 49 || y === 0 || y === 49 ? 1 : 0)
        })
      }
    });
  });

  afterEach(() => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
    saved.clear();
  });

  it("computeRoomPlacement never places towers, extensions, spawns, links, containers, or storage on labNode.posts", () => {
    const posts = [
      { x: 28, y: 29 },
      { x: 29, y: 29 }
    ];
    const postKeys = new Set(posts.map(p => p.x * 50 + p.y));
    const graph = makeGraph(posts);
    const placement = computeRoomPlacement(graph as any);
    const all = [
      ...placement.towers,
      ...placement.extensions,
      ...(placement.spawns ?? []),
      ...(placement.storage ? [placement.storage] : []),
      ...(placement.spawnLink ? [placement.spawnLink] : []),
      ...(placement.controllerLink ? [placement.controllerLink] : []),
      ...(placement.controllerContainer ? [placement.controllerContainer] : []),
      ...Object.values(placement.sourceContainers),
      ...Object.values(placement.sourceLinks)
    ];
    for (const s of all) {
      assert.isFalse(postKeys.has(s.x * 50 + s.y), `${s.structureType} placed on lab post (${s.x},${s.y})`);
    }
  });

  it("offeredSites skips precomputed tower, extension, and spawn spots colliding with labNode.posts", () => {
    const posts = [
      { x: 28, y: 29 },
      { x: 29, y: 29 }
    ];
    const graph = makeGraph(posts);
    graph.built.extension = 49;
    const placement: any = {
      towers: [
        { structureType: C.STRUCTURE_TOWER, x: 28, y: 29, score: 10, forNodeId: "spawn:1" },
        { structureType: C.STRUCTURE_TOWER, x: 25, y: 24, score: 8, forNodeId: "spawn:1" }
      ],
      extensions: [
        { structureType: C.STRUCTURE_EXTENSION, x: 29, y: 29, score: 10, forNodeId: "spawn:1" },
        { structureType: C.STRUCTURE_EXTENSION, x: 24, y: 24, score: 8, forNodeId: "spawn:1" }
      ],
      spawns: [
        { structureType: C.STRUCTURE_SPAWN, x: 28, y: 29, score: 10, forNodeId: "spawn:1" },
        { structureType: C.STRUCTURE_SPAWN, x: 24, y: 26, score: 8, forNodeId: "spawn:1" }
      ],
      storage: null,
      spawnLink: null,
      controllerLink: null,
      controllerContainer: null,
      sourceContainers: {},
      sourceLinks: {},
      sacs: [],
      trunk: []
    };
    const ops: any[] = [
      {
        id: "m1",
        kind: "mine",
        inputs: { sourceNodeId: "src:1" },
        score: { gives: [{ good: "energy", at: "src:1", rate: 20 }], takes: [], energyEt: 1, spawnPartsEt: 1 }
      }
    ];
    const sites = offeredSites({ graph: graph as any, placement, ops, budget: 5600 } as any);
    const extSite = sites.find(s => s.structureType === C.STRUCTURE_EXTENSION);
    assert.isDefined(extSite);
    assert.deepEqual({ x: extSite!.x, y: extSite!.y }, { x: 24, y: 24 });

    graph.built.extension = 50;
    const grownSites = offeredSites({ graph: graph as any, placement, ops, budget: 5600 } as any);
    const towerSite = grownSites.find(s => s.structureType === C.STRUCTURE_TOWER);
    assert.isDefined(towerSite);
    assert.deepEqual({ x: towerSite!.x, y: towerSite!.y }, { x: 25, y: 24 });
  });
});

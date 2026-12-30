/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { computeLabSite } from "../../src/ops/labSite";
import { offeredSites } from "../../src/ops/sites";

const constants: Record<string, any> = {
  TERRAIN_MASK_WALL: 1,
  TERRAIN_MASK_SWAMP: 2,
  STRUCTURE_SPAWN: "spawn",
  STRUCTURE_EXTENSION: "extension",
  STRUCTURE_ROAD: "road",
  STRUCTURE_CONTAINER: "container",
  STRUCTURE_STORAGE: "storage",
  STRUCTURE_TOWER: "tower",
  STRUCTURE_LINK: "link",
  STRUCTURE_EXTRACTOR: "extractor",
  STRUCTURE_TERMINAL: "terminal",
  STRUCTURE_LAB: "lab",
  RESOURCE_ENERGY: "energy",
  CONTROLLER_STRUCTURES: {
    spawn: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 2, 8: 3 },
    extension: { 1: 0, 2: 5, 3: 10, 4: 20, 5: 30, 6: 40, 7: 50, 8: 60 },
    road: { 1: 2500, 2: 2500, 3: 2500, 4: 2500, 5: 2500, 6: 2500, 7: 2500, 8: 2500 },
    container: { 1: 5, 2: 5, 3: 5, 4: 5, 5: 5, 6: 5, 7: 5, 8: 5 },
    storage: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 1, 6: 1, 7: 1, 8: 1 },
    tower: { 1: 0, 2: 0, 3: 1, 4: 1, 5: 2, 6: 2, 7: 3, 8: 6 },
    link: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 2, 6: 3, 7: 4, 8: 6 },
    extractor: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 1, 7: 1, 8: 1 },
    terminal: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 1, 7: 1, 8: 1 },
    lab: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 3, 7: 6, 8: 10 }
  },
  BODYPART_COST: { move: 50, work: 100, carry: 50, attack: 80, ranged_attack: 150, heal: 250, tough: 10, claim: 600 },
  CREEP_LIFE_TIME: 1500,
  SOURCE_ENERGY_CAPACITY: 3000,
  ENERGY_REGEN_TIME: 300,
  INVADERS_ENERGY_GOAL: 100000
};

function installGlobals(roomName: string) {
  const g = global as any;
  const saved: Record<string, any> = {};
  for (const [k, v] of Object.entries(constants)) {
    saved[k] = g[k];
    g[k] = v;
  }
  saved.Game = g.Game;
  g.Game = {
    time: 1000,
    rooms: { [roomName]: { name: roomName, controller: { my: true, level: 6 }, lookForAt: () => [] } },
    map: {
      getRoomTerrain: () => ({ get: () => 0 }),
      getRoomLinearDistance: () => 0
    }
  };
  return () => {
    for (const [k, v] of Object.entries(saved)) g[k] = v;
  };
}

let roomSeq = 0;
const nextRoom = (): string => `E${40 + roomSeq++}N40`;

function makeFixture(
  roomName: string,
  opts: {
    terminalPosition?: { x: number; y: number };
    placementTerminal?: { x: number; y: number };
    storage?: { x: number; y: number };
    spawn?: { x: number; y: number };
    spawns?: { x: number; y: number }[];
    labPositions?: { x: number; y: number }[];
    obstaclePositions?: number[];
    extensions?: { x: number; y: number }[];
    spawnLink?: { x: number; y: number } | null;
    controllerLink?: { x: number; y: number } | null;
    sourceLinks?: Record<string, { x: number; y: number }>;
  } = {}
) {
  const spawnPos = opts.spawn ?? { x: 25, y: 25 };
  const storagePos = opts.storage ?? { x: 25, y: 23 };
  const pTermPos = opts.placementTerminal ?? { x: 28, y: 25 };
  const spawnNode: any = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: spawnPos.x,
    y: spawnPos.y,
    edges: {},
    spawns: [{ id: "sp1", name: "Spawn1", pos: { x: spawnPos.x, y: spawnPos.y, roomName } }],
    stores: []
  };
  const ctrlNode: any = {
    id: `ctrl:${roomName}`,
    kind: "controller",
    room: roomName,
    x: 25,
    y: 10,
    edges: {},
    stores: []
  };
  const srcNode: any = {
    id: `src:${roomName}`,
    kind: "source",
    room: roomName,
    x: 14,
    y: 21,
    edges: {},
    stores: []
  };
  const graph: any = {
    tick: 1000,
    roomName,
    raids: {},
    hostiles: {},
    towers: [],
    unseen: [],
    miningRoomOf: { [srcNode.id]: roomName },
    rooms: {
      [roomName]: {
        rcl: 6,
        rclProgress: 0,
        rclProgressTotal: 1000,
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        creeps: []
      }
    },
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [srcNode.id]: srcNode },
    spawnNode,
    controllerNode: ctrlNode,
    mineralNode: null,
    terminalNode: null,
    labNode: null,
    controllerNodes: [ctrlNode],
    sourceNodes: [srcNode],
    relayNodes: [],
    openSites: [],
    sitesById: {},
    built: { spawn: 1, extension: 40, tower: 2, storage: 1, terminal: 0, lab: 0, link: 0, container: 0 },
    hasStorage: true,
    terminalPosition: opts.terminalPosition,
    labPositions: opts.labPositions ?? [],
    containerPositions: new Set(),
    occupiedPositions: new Set(),
    obstaclePositions: new Set(opts.obstaclePositions ?? []),
    roadPositions: new Set(),
    damagedRoads: []
  };
  const placement: any = {
    extensions: (opts.extensions ?? []).map(p => ({ structureType: "extension", ...p, score: 1, forNodeId: spawnNode.id })),
    sacs: [],
    sourceContainers: {},
    controllerContainer: null,
    controllerLink: opts.controllerLink ? { structureType: "link", ...opts.controllerLink, score: 1, forNodeId: ctrlNode.id } : null,
    sourceLinks: Object.fromEntries(
      Object.entries(opts.sourceLinks ?? {}).map(([k, p]) => [
        k,
        { structureType: "link", ...p, score: 1, forNodeId: srcNode.id }
      ])
    ),
    spawnLink: opts.spawnLink ? { structureType: "link", ...opts.spawnLink, score: 1, forNodeId: spawnNode.id } : null,
    storage: { structureType: "storage", x: storagePos.x, y: storagePos.y, score: 1, forNodeId: spawnNode.id },
    tellerPost: { x: 24, y: 24 },
    terminal: { structureType: "terminal", x: pTermPos.x, y: pTermPos.y, score: 1, forNodeId: spawnNode.id },
    spawns: (opts.spawns ?? []).map(p => ({ structureType: "spawn", ...p, score: 1, forNodeId: spawnNode.id })),
    towers: [
      { structureType: "tower", x: 27, y: 27, score: 1, forNodeId: spawnNode.id },
      { structureType: "tower", x: 28, y: 27, score: 1, forNodeId: spawnNode.id }
    ],
    computeCpu: 0
  };
  return { graph, placement };
}

describe("labSite siteCache keying", () => {
  it("does not poison cache when called before terminalPosition exists", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const early = makeFixture(roomName);
      const earlySite = computeLabSite(early.graph, early.placement)!;
      assert.isOk(earlySite);

      const stood = { x: earlySite.terminal.x + 6, y: earlySite.terminal.y + 4 };
      const later = makeFixture(roomName, { terminalPosition: stood });
      const laterSite = computeLabSite(later.graph, later.placement)!;
      assert.isOk(laterSite);
      assert.deepEqual(laterSite.terminal, stood);
    } finally {
      restore();
    }
  });

  it("recomputes when offeredSites/labTiles warms cache before terminalPosition is set", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const early = makeFixture(roomName);
      offeredSites({ graph: early.graph, placement: early.placement, ops: [], budget: 2300 });
      const earlySite = computeLabSite(early.graph, early.placement)!;
      assert.isOk(earlySite);

      const stood = { x: earlySite.terminal.x + 5, y: earlySite.terminal.y + 5 };
      const later = makeFixture(roomName, { terminalPosition: stood });
      const laterSite = computeLabSite(later.graph, later.placement)!;
      assert.isOk(laterSite);
      assert.deepEqual(laterSite.terminal, stood);
    } finally {
      restore();
    }
  });

  it("recomputes when terminalPosition changes", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const firstPos = { x: 30, y: 25 };
      const secondPos = { x: 35, y: 30 };
      const first = makeFixture(roomName, { terminalPosition: firstPos });
      const second = makeFixture(roomName, { terminalPosition: secondPos });

      assert.deepEqual(computeLabSite(first.graph, first.placement)!.terminal, firstPos);
      assert.deepEqual(computeLabSite(second.graph, second.placement)!.terminal, secondPos);
    } finally {
      restore();
    }
  });

  it("recomputes when placement storage anchor changes", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const first = makeFixture(roomName, { storage: { x: 25, y: 23 } });
      const second = makeFixture(roomName, { storage: { x: 38, y: 38 }, spawn: { x: 38, y: 36 } });
      const s1 = computeLabSite(first.graph, first.placement)!;
      const s2 = computeLabSite(second.graph, second.placement)!;
      assert.isOk(s1);
      assert.isOk(s2);
      assert.notDeepEqual(s1.terminal, s2.terminal);
    } finally {
      restore();
    }
  });

  it("recomputes when graph.labPositions changes without moving anchors", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const termPos = { x: 31, y: 25 };
      const first = makeFixture(roomName, { terminalPosition: termPos });
      const s1 = computeLabSite(first.graph, first.placement)!;
      const inFirst = new Set(s1.labs.map(l => l.x * 50 + l.y));
      const extra: { x: number; y: number }[] = [];
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== 2) continue;
          const p = { x: termPos.x + dx, y: termPos.y + dy };
          if (!inFirst.has(p.x * 50 + p.y)) extra.push(p);
        }
      }
      assert.isNotEmpty(extra);
      const added = extra[0];
      const second = makeFixture(roomName, { terminalPosition: termPos, labPositions: [added] });
      const s2 = computeLabSite(second.graph, second.placement)!;
      assert.isOk(s2);
      assert.isTrue(s2.labs.some(l => l.x === added.x && l.y === added.y));
    } finally {
      restore();
    }
  });

  it("recomputes when graph.obstaclePositions changes without moving anchors", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const termPos = { x: 32, y: 25 };
      const first = makeFixture(roomName, { terminalPosition: termPos });
      const s1 = computeLabSite(first.graph, first.placement)!;
      const blocked = s1.labs[0];
      const second = makeFixture(roomName, {
        terminalPosition: termPos,
        obstaclePositions: [blocked.x * 50 + blocked.y]
      });
      const s2 = computeLabSite(second.graph, second.placement)!;
      assert.isOk(s2);
      assert.isFalse(s2.labs.some(l => l.x === blocked.x && l.y === blocked.y));
    } finally {
      restore();
    }
  });

  it("recomputes when placement.extensions changes without moving anchors", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const termPos = { x: 33, y: 25 };
      const first = makeFixture(roomName, { terminalPosition: termPos });
      const s1 = computeLabSite(first.graph, first.placement)!;
      const blocked = s1.labs[0];
      const second = makeFixture(roomName, { terminalPosition: termPos, extensions: [blocked] });
      const s2 = computeLabSite(second.graph, second.placement)!;
      assert.isOk(s2);
      assert.isFalse(s2.labs.some(l => l.x === blocked.x && l.y === blocked.y));
    } finally {
      restore();
    }
  });

  it("recomputes when spawnLink, controllerLink, or sourceLinks change without moving anchors", () => {
    for (const kind of ["spawnLink", "controllerLink", "sourceLinks"] as const) {
      const roomName = nextRoom();
      const restore = installGlobals(roomName);
      try {
        const termPos = { x: 34, y: 25 };
        const first = makeFixture(roomName, { terminalPosition: termPos });
        const s1 = computeLabSite(first.graph, first.placement)!;
        const blocked = s1.labs[0];
        const linkOpt =
          kind === "spawnLink"
            ? { spawnLink: blocked }
            : kind === "controllerLink"
            ? { controllerLink: blocked }
            : { sourceLinks: { s1: blocked } };
        const second = makeFixture(roomName, { terminalPosition: termPos, ...linkOpt });
        const s2 = computeLabSite(second.graph, second.placement)!;
        assert.isOk(s2, kind);
        assert.isFalse(
          s2.labs.some(l => l.x === blocked.x && l.y === blocked.y),
          `${kind} should invalidate siteCache`
        );
      } finally {
        restore();
      }
    }
  });

  it("returns cached result object when key matches regardless of input ordering", () => {
    const roomName = nextRoom();
    const restore = installGlobals(roomName);
    try {
      const a = makeFixture(roomName, {
        terminalPosition: { x: 31, y: 25 },
        spawns: [
          { x: 20, y: 20 },
          { x: 22, y: 22 }
        ],
        labPositions: [
          { x: 30, y: 25 },
          { x: 30, y: 24 }
        ],
        obstaclePositions: [10 * 50 + 10, 5 * 50 + 5],
        extensions: [
          { x: 18, y: 18 },
          { x: 17, y: 17 }
        ],
        sourceLinks: {
          a: { x: 12, y: 12 },
          b: { x: 13, y: 13 }
        }
      });
      const b = makeFixture(roomName, {
        terminalPosition: { x: 31, y: 25 },
        spawns: [
          { x: 22, y: 22 },
          { x: 20, y: 20 }
        ],
        labPositions: [
          { x: 30, y: 24 },
          { x: 30, y: 25 }
        ],
        obstaclePositions: [5 * 50 + 5, 10 * 50 + 10],
        extensions: [
          { x: 17, y: 17 },
          { x: 18, y: 18 }
        ],
        sourceLinks: {
          other: { x: 13, y: 13 },
          first: { x: 12, y: 12 }
        }
      });
      assert.strictEqual(computeLabSite(a.graph, a.placement), computeLabSite(b.graph, b.placement));
    } finally {
      restore();
    }
  });
});

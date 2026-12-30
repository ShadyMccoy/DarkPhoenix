/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";
import { Survey, bestSite, offeredSites, paybackTicks } from "../../src/ops/sites";
import { CREEP_LIFE, bodyCost } from "../../src/primitives";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { loadPlacement, realRooms, layout, range } = require("../../scripts/lab-layouts");

interface Tile {
  x: number;
  y: number;
}

const key = (t: Tile): number => t.x * 50 + t.y;
const strKey = (t: Tile): string => `${t.x},${t.y}`;

const constants: Record<string, any> = {
  OK: 0,
  ERR_NO_PATH: -2,
  ERR_INVALID_ARGS: -10,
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
  STRUCTURE_OBSERVER: "observer",
  RESOURCE_ENERGY: "energy",
  OBSERVER_RANGE: 10,
  EXTENSION_ENERGY_CAPACITY: { 0: 50, 1: 50, 2: 50, 3: 50, 4: 50, 5: 50, 6: 50, 7: 100, 8: 200 },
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
    lab: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 3, 7: 6, 8: 10 },
    observer: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 1 }
  },
  CREEP_LIFE_TIME: 1500,
  INVADERS_ENERGY_GOAL: 100000,
  SOURCE_ENERGY_CAPACITY: 3000,
  ENERGY_REGEN_TIME: 300,
  BODYPART_COST: { move: 50, work: 100, carry: 50, attack: 80, ranged_attack: 150, heal: 250, tough: 10, claim: 600 },
  LOOK_STRUCTURES: "structure",
  MOVE: "move",
  WORK: "work",
  CARRY: "carry"
};

function parseRoomCoords(name: string): { x: number; y: number } | null {
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name);
  if (!m) return null;
  const x = m[1] === "E" ? Number(m[2]) : -Number(m[2]) - 1;
  const y = m[3] === "N" ? Number(m[4]) : -Number(m[4]) - 1;
  return { x, y };
}

function linearDistance(a: string, b: string): number {
  const ca = parseRoomCoords(a);
  const cb = parseRoomCoords(b);
  if (!ca || !cb) return Infinity;
  return Math.max(Math.abs(ca.x - cb.x), Math.abs(ca.y - cb.y));
}

function installGlobals(terrainFn: (x: number, y: number) => number = () => 0) {
  const g = global as any;
  const saved: Record<string, any> = {};
  for (const [k, v] of Object.entries(constants)) {
    saved[k] = g[k];
    g[k] = v;
  }
  saved.Game = g.Game;
  saved.RoomPosition = g.RoomPosition;
  g.RoomPosition = class {
    constructor(public x: number, public y: number, public roomName: string) {}
  };
  g.Game = {
    time: 1000,
    cpu: { getUsed: () => 0 },
    rooms: {
      W1N1: {
        name: "W1N1",
        lookForAt: () => []
      }
    },
    map: {
      getRoomTerrain: () => ({ get: terrainFn }),
      getRoomLinearDistance: (a: string, b: string) => linearDistance(a, b)
    }
  };
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  };
}

let roomSeq = 0;

function makePlacement(opts?: {
  walls?: Set<string>;
  swamps?: Set<string>;
  occupied?: Tile[];
  obstacles?: Tile[];
  mineral?: Tile;
}): RoomPlacement {
  const roomName = `E${++roomSeq}S99`;
  const walls = opts?.walls ?? new Set<string>();
  const swamps = opts?.swamps ?? new Set<string>();
  const restore = installGlobals((x, y) => {
    const k = `${x},${y}`;
    if (walls.has(k)) return 1;
    if (swamps.has(k)) return 2;
    return 0;
  });
  try {
    return computeRoomPlacement({
      roomName,
      spawnNode: { id: "spawn", room: roomName, x: 25, y: 25, stores: [], spawns: [{ pos: { x: 25, y: 25 } }] },
      controllerNode: { id: "ctrl", room: roomName, x: 25, y: 8 },
      sourceNodes: [{ id: "s1", room: roomName, x: 40, y: 25 }],
      mineralNode: opts?.mineral ? { id: "min", room: roomName, ...opts.mineral } : null,
      occupiedPositions: new Set((opts?.occupied ?? []).map(key)),
      obstaclePositions: new Set((opts?.obstacles ?? []).map(key)),
      containerPositions: new Set<number>()
    } as any);
  } finally {
    restore();
  }
}

function makeSurvey(opts: {
  rcl?: number;
  extensions?: number;
  builtObserver?: number;
  openObserver?: boolean;
  observerSpot?: Tile | null;
  observerOccupied?: boolean;
  unseen?: string[];
  standingTowers?: number;
  raided?: boolean;
}): Survey {
  const {
    rcl = 8,
    extensions = 60,
    builtObserver = 0,
    openObserver = false,
    observerSpot = { x: 13, y: 25 },
    observerOccupied = false,
    unseen = ["W11N1"],
    standingTowers = 2,
    raided = false
  } = opts;
  const roomName = "W1N1";
  const cap = rcl >= 8 ? 12900 : rcl >= 7 ? 5600 : 2300;
  const spawnNode: any = {
    id: `spawn:${roomName}`,
    kind: "spawn",
    room: roomName,
    x: 25,
    y: 25,
    edges: {},
    spawns: [{ id: "sp1", name: "Spawn1", pos: { x: 25, y: 25, roomName } }],
    stores: [
      {
        structureType: "storage",
        pos: { x: 25, y: 23, roomName },
        store: { energy: 50000, getFreeCapacity: () => 950000 }
      }
    ],
    link: { id: "lnkSpawn" }
  };
  const ctrlNode: any = {
    id: `ctrl:${roomName}`,
    kind: "controller",
    room: roomName,
    x: 25,
    y: 10,
    edges: {},
    stores: [{ structureType: "container", pos: { x: 25, y: 11, roomName } }],
    link: { id: "lnkCtrl" }
  };
  const srcNode: any = {
    id: "src:s1",
    kind: "source",
    room: roomName,
    x: 15,
    y: 25,
    edges: {},
    stores: [{ structureType: "container", pos: { x: 16, y: 25, roomName } }],
    link: { id: "lnkSrc" },
    sourceCapEt: 10
  };
  const towerSpots = [
    { structureType: "tower", x: 27, y: 27, score: 1, forNodeId: spawnNode.id },
    { structureType: "tower", x: 28, y: 27, score: 1, forNodeId: spawnNode.id },
    { structureType: "tower", x: 29, y: 27, score: 1, forNodeId: spawnNode.id }
  ];
  const occupied = new Set<number>(towerSpots.slice(0, standingTowers).map(key));
  if (observerOccupied && observerSpot) occupied.add(key(observerSpot));
  const openSites =
    openObserver && observerSpot
      ? [{ structureType: "observer", pos: { x: observerSpot.x, y: observerSpot.y, roomName } }]
      : [];
  const graph: any = {
    tick: 1000,
    roomName,
    raids: raided ? { [roomName]: { hostiles: 1, dps: 30, hp: 1000 } } : {},
    hostiles: {},
    towers: [],
    unseen,
    miningRoomOf: { [srcNode.id]: roomName },
    rooms: {
      [roomName]: {
        rcl,
        rclProgress: 0,
        rclProgressTotal: 1000,
        energyAvailable: cap,
        energyCapacityAvailable: cap,
        creeps: []
      }
    },
    nodes: { [spawnNode.id]: spawnNode, [ctrlNode.id]: ctrlNode, [srcNode.id]: srcNode },
    spawnNode,
    controllerNode: ctrlNode,
    mineralNode: null,
    controllerNodes: [ctrlNode],
    sourceNodes: [srcNode],
    relayNodes: [],
    openSites,
    sitesById: {},
    built: {
      spawn: rcl >= 8 ? 3 : 2,
      extension: extensions,
      tower: standingTowers,
      storage: 1,
      container: 2,
      observer: builtObserver
    },
    hasStorage: true,
    containerPositions: new Set([25 * 50 + 11, 16 * 50 + 25]),
    occupiedPositions: occupied,
    obstaclePositions: new Set(),
    roadPositions: new Set(),
    damagedRoads: []
  };
  const placement: any = {
    extensions: [],
    sacs: [],
    sourceContainers: {},
    controllerContainer: null,
    controllerLink: null,
    sourceLinks: {},
    spawnLink: null,
    storage: { structureType: "storage", x: 25, y: 23, score: 1, forNodeId: spawnNode.id },
    tellerPost: null,
    terminal: null,
    spawns: [],
    towers: towerSpots,
    ...(observerSpot ? { observer: observerSpot } : {}),
    computeCpu: 0
  };
  const ops: any[] = [
    {
      id: `mine:${srcNode.id}`,
      kind: "mine",
      inputs: { sourceNodeId: srcNode.id },
      score: { ok: true, energyEt: 0, spawnPartsEt: 0, gives: [{ good: "energy", at: srcNode.id, rate: 140 }] }
    }
  ];
  return { graph, placement, ops, budget: cap } as Survey;
}

describe("observer placement (O1 OBS-PLACE-BUILD)", () => {
  it("picks an open non-wall tile clear of every placed structure, sac, source, controller, mineral, and occupied/obstacle tile", () => {
    const walls = new Set<string>(["13,25", "13,24", "13,26"]);
    const occupied: Tile[] = [{ x: 14, y: 25 }, { x: 15, y: 25 }];
    const obstacles: Tile[] = [{ x: 14, y: 24 }];
    const mineral: Tile = { x: 12, y: 20 };
    const p = makePlacement({ walls, occupied, obstacles, mineral });
    assert.isOk(p.observer, "placement.observer must be chosen");
    const obs = p.observer!;
    assert.isAtLeast(obs.x, 2);
    assert.isAtMost(obs.x, 47);
    assert.isAtLeast(obs.y, 2);
    assert.isAtMost(obs.y, 47);
    assert.isFalse(walls.has(strKey(obs)), "must not sit on a wall");

    const forbidden = new Set<string>([
      "25,25",
      "25,8",
      "40,25",
      ...occupied.map(strKey),
      ...obstacles.map(strKey),
      ...p.extensions.map(strKey),
      ...p.towers.map(strKey),
      ...p.spawns.map(strKey),
      ...Object.values(p.sourceContainers).map(strKey),
      ...Object.values(p.sourceLinks).map(strKey)
    ]);
    for (const sac of p.sacs) {
      for (const t of sac.path) forbidden.add(strKey(t));
      for (const t of sac.extensions) forbidden.add(strKey(t));
    }
    for (const t of [p.controllerContainer, p.controllerLink, p.spawnLink, p.storage, p.tellerPost, p.terminal]) {
      if (t) forbidden.add(strKey(t));
    }
    assert.isFalse(forbidden.has(strKey(obs)), "must not overlap any placed structure or sac tile");
    assert.isAbove(range(obs, mineral), 1, "must stay clear of mineral adjacent container tiles");
    assert.isAbove(range(obs, { x: 40, y: 25 }), 2);
    assert.isAbove(range(obs, { x: 25, y: 8 }), 3);
    for (const s of p.spawns) assert.isAbove(range(obs, s), 1, "must stay outside extra spawn 1-ring");
  });

  it("prefers plain ground over swamp and is deterministic", () => {
    const swamps = new Set<string>();
    for (let x = 2; x <= 47; x++) {
      for (let y = 2; y <= 47; y++) swamps.add(`${x},${y}`);
    }
    swamps.delete("38,15");
    const p = makePlacement({ swamps });
    assert.deepEqual(p.observer, { x: 38, y: 15 });
    const p2 = makePlacement({ swamps });
    assert.deepEqual(p2.observer, p.observer);
  });

  it("real rooms keep 10 labs and observer stays clear of labSite tiles", function () {
    this.timeout(30000);
    const g = global as any;
    const savedGame = g.Game;
    const hasGame = Object.prototype.hasOwnProperty.call(g, "Game");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const screepsConstKeys = Object.keys(require("@screeps/common/lib/constants"));
    const savedConst: Record<string, { present: boolean; value: any }> = {};
    for (const k of [...screepsConstKeys, "TERRAIN_MASK_WALL", "TERRAIN_MASK_SWAMP"]) {
      savedConst[k] = { present: Object.prototype.hasOwnProperty.call(g, k), value: g[k] };
    }
    try {
      const place = loadPlacement();
      const rooms: any[] = realRooms();
      assert.isAtLeast(rooms.length, 30);
      for (const room of rooms) {
        const made = layout(place, room);
        const p = made.placement;
        assert.isOk(p.observer, `${room.room}: observer missing`);
        const obs = p.observer!;
        assert.notEqual(room.terrain[obs.y][obs.x], "#", `${room.room}: observer on wall`);
        const labTiles = [p.labSite.terminal, ...p.labSite.labs, ...p.labSite.posts, ...p.labSite.access];
        assert.isFalse(
          labTiles.some((t: Tile) => t.x === obs.x && t.y === obs.y),
          `${room.room}: observer collides with labSite`
        );
        const withObs = layout(place, room, { spawn: made.spawn, obstacles: [obs] }).placement;
        assert.lengthOf(withObs.labs, 10, `${room.room}: adding observer shrank 10-lab fit`);
      }
      const cramped = [
        { room: "W17N2", spawn: { x: 7, y: 43 } },
        { room: "W1N6", spawn: { x: 24, y: 11 } },
        { room: "W29N7", spawn: { x: 13, y: 23 } },
        { room: "W21N9", spawn: { x: 11, y: 34 } },
        { room: "W17N2", spawn: { x: 16, y: 26 } }
      ];
      for (const { room: name, spawn } of cramped) {
        const room = rooms.find(r => r.room === name);
        const made = layout(place, room, { spawn });
        assert.isOk(made.placement.observer, `${name} ${strKey(spawn)}: observer missing`);
        const withObs = layout(place, room, { spawn, obstacles: [made.placement.observer] }).placement;
        assert.isAtLeast(withObs.labs.length, 7, `${name} ${strKey(spawn)}: observer broke cramped lab fit`);
      }
    } finally {
      if (hasGame) g.Game = savedGame;
      else delete g.Game;
      for (const [k, s] of Object.entries(savedConst)) {
        if (s.present) g[k] = s.value;
        else delete g[k];
      }
    }
  });
});

describe("observer strategy (O1 OBS-PLACE-BUILD)", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installGlobals();
  });
  afterEach(() => {
    restore();
  });

  it("offers nothing below RCL 8", () => {
    for (const rcl of [1, 2, 3, 4, 5, 6, 7]) {
      const offers = offeredSites(makeSurvey({ rcl, extensions: 60, unseen: ["W2N1"] }));
      assert.isFalse(offers.some(s => s.structureType === "observer"), `RCL ${rcl} must not offer observer`);
    }
  });

  it("offers nothing while RCL 8 extensions are below 60", () => {
    const offers = offeredSites(makeSurvey({ rcl: 8, extensions: 59, unseen: ["W2N1"] }));
    assert.isFalse(offers.some(s => s.structureType === "observer"));
  });

  it("offers nothing when an observer is already built, already queued as a site, missing spot, or tile is occupied", () => {
    assert.isFalse(offeredSites(makeSurvey({ builtObserver: 1 })).some(s => s.structureType === "observer"));
    assert.isFalse(offeredSites(makeSurvey({ openObserver: true })).some(s => s.structureType === "observer"));
    assert.isFalse(offeredSites(makeSurvey({ observerSpot: null })).some(s => s.structureType === "observer"));
    assert.isFalse(offeredSites(makeSurvey({ observerOccupied: true })).some(s => s.structureType === "observer"));
  });

  it("offers nothing when no same-shard unseen room is within OBSERVER_RANGE (10)", () => {
    assert.isFalse(offeredSites(makeSurvey({ unseen: [] })).some(s => s.structureType === "observer"));
    assert.isFalse(offeredSites(makeSurvey({ unseen: ["W12N1"] })).some(s => s.structureType === "observer"));
    assert.isFalse(offeredSites(makeSurvey({ unseen: ["shard1/W2N1"] })).some(s => s.structureType === "observer"));
    assert.isFalse(offeredSites(makeSurvey({ unseen: ["W1N1"] })).some(s => s.structureType === "observer"));
    assert.isFalse(
      offeredSites(makeSurvey({ unseen: ["shard1/W2N1", "W12N1", "W1N12"] })).some(s => s.structureType === "observer")
    );
  });

  it("offers placement.observer with cost 8000 and avoided-scout gainEt at RCL 8 with full extensions and unseen room at range <= 10", () => {
    const expectedGain = bodyCost({ work: 0, carry: 0, move: 1 }) / CREEP_LIFE;
    const survey = makeSurvey({
      rcl: 8,
      extensions: 60,
      observerSpot: { x: 13, y: 25 },
      unseen: ["shard1/W2N1", "W11N1"]
    });
    const obs = offeredSites(survey).find(s => s.structureType === "observer");
    assert.isOk(obs);
    assert.equal(obs!.x, 13);
    assert.equal(obs!.y, 25);
    assert.equal(obs!.cost, 8000);
    assert.closeTo(obs!.gainEt, expectedGain, 1e-9);
    assert.closeTo(paybackTicks(obs!), 8000 / expectedGain, 1e-3);
    assert.equal(bestSite(survey)?.structureType, "observer");
  });

  it("never outranks a higher-priority structure like a tower", () => {
    const survey = makeSurvey({ rcl: 8, extensions: 60, standingTowers: 1, unseen: ["W2N1"] });
    const all = offeredSites(survey);
    assert.isTrue(all.some(s => s.structureType === "observer"));
    assert.isTrue(all.some(s => s.structureType === "tower"));
    assert.equal(bestSite(survey, all)?.structureType, "tower");
  });
});

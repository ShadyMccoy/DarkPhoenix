/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, objects, opsBot, plan, SimObject } from "../sim/opsWorld";
import { computeRoomPlacement, RoomPlacement } from "../../src/ops/placement";
import { SPAWN_RATE } from "../../src/primitives";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CONTROLLER_STRUCTURES } = require("@screeps/common/lib/constants");

const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 8 };

const RCL7_SOURCES = [
  { x: 4, y: 10 },
  { x: 4, y: 22 },
  { x: 4, y: 34 },
  { x: 4, y: 44 },
  { x: 45, y: 10 },
  { x: 45, y: 22 },
  { x: 45, y: 34 },
  { x: 45, y: 44 },
  { x: 12, y: 45 },
  { x: 24, y: 45 },
  { x: 36, y: 45 },
  { x: 38, y: 4 }
];

const HOME_SOURCES = [
  { x: 18, y: 38 },
  { x: 32, y: 38 }
];
const WEST_SOURCES = [
  { x: 4, y: 6 },
  { x: 4, y: 14 },
  { x: 4, y: 22 },
  { x: 4, y: 30 },
  { x: 14, y: 6 }
];
const EAST_SOURCES = [
  { x: 45, y: 6 },
  { x: 45, y: 14 },
  { x: 45, y: 22 },
  { x: 45, y: 30 },
  { x: 35, y: 6 }
];

function terrainWithExits(opts: { west?: boolean; east?: boolean; baffle?: boolean }): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (y === 0 || y === 49) return "#";
      if (x === 0) return opts.west && y >= 15 && y <= 35 ? "." : "#";
      if (x === 49) return opts.east && y >= 15 && y <= 35 ? "." : "#";
      if (opts.baffle && x === 25 && y <= 43) return "#";
      return ".";
    }).join("")
  );
}

function layoutFor(roomName: string, terrain: string[], sources: { x: number; y: number }[]): RoomPlacement {
  const g = global as any;
  const saved = g.Game;
  g.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x: number, y: number) => (terrain[y][x] === "#" ? 1 : 0) }) }
  };
  try {
    return computeRoomPlacement({
      roomName,
      spawnNode: { id: "spawn", ...SPAWN, room: roomName, stores: [], spawns: [{ pos: SPAWN }] },
      controllerNode: { id: "ctrl", ...CTRL, room: roomName },
      sourceNodes: sources.map((s, i) => ({ id: `s${i}`, room: roomName, ...s })),
      occupiedPositions: new Set<number>(),
      obstaclePositions: new Set<number>(),
      containerPositions: new Set<number>(),
      openSites: []
    } as any);
  } finally {
    g.Game = saved;
  }
}

interface RunMetrics {
  layout: RoomPlacement;
  spawnsBuilt: SimObject[];
  spawnsUsed: Set<string>;
  spawnsRefilled: Set<string>;
  maxConcurrentSpawning: number;
  steadyCpEt: number;
  steadyPartsEt: number;
  steadyHarvestEt: number;
  plannedMines: number;
  sacTilesClear: boolean;
  errors: string[];
}

function estateObjects(lay: RoomPlacement, rcl: number, sources: { x: number; y: number }[], wiredSources: number) {
  const exts = CONTROLLER_STRUCTURES.extension[rcl];
  const extCap = rcl === 8 ? 200 : 100;
  const sourceLinks = Object.values(lay.sourceLinks).slice(0, wiredSources);
  return [
    { type: "controller", ...CTRL, owned: true, level: rcl, progress: 0 },
    ...sources.map(s => ({ type: "source", ...s })),
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "storage", x: lay.storage!.x, y: lay.storage!.y, energy: 250000 },
    { type: "link", x: lay.controllerLink!.x, y: lay.controllerLink!.y, energy: 0 },
    { type: "link", x: lay.spawnLink!.x, y: lay.spawnLink!.y, energy: 0 },
    ...sourceLinks.map(l => ({ type: "link", x: l.x, y: l.y, energy: 0 })),
    ...lay.towers.slice(0, CONTROLLER_STRUCTURES.tower[rcl]).map(t => ({ type: "tower", x: t.x, y: t.y, energy: 1000 })),
    ...lay.extensions.slice(0, exts).map(t => ({
      type: "extension",
      x: t.x,
      y: t.y,
      level: rcl,
      energy: extCap
    }))
  ];
}

function runRcl7Stress(botFile: string, blockExtraSpawns: boolean, ticks = 2400, steadyFrom = 900): RunMetrics {
  const room = "W0N0";
  const lay = layoutFor(`rcl7-layout-${blockExtraSpawns}`, BORDERED_TERRAIN, RCL7_SOURCES);
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(room, BORDERED_TERRAIN, estateObjects(lay, 7, RCL7_SOURCES, 2));
  return measureRun(sim, room, lay, blockExtraSpawns, ticks, steadyFrom);
}

function runRcl8Stress(botFile: string, blockExtraSpawns: boolean, ticks = 2400, steadyFrom = 1100): RunMetrics {
  const room = "W1N0";
  const homeTerrain = terrainWithExits({ west: true, east: true });
  const lay = layoutFor(`rcl8-layout-${blockExtraSpawns}`, homeTerrain, HOME_SOURCES);
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(room, homeTerrain, estateObjects(lay, 8, HOME_SOURCES, 0));
  sim.addRoom("W2N0", terrainWithExits({ east: true, baffle: true }), [
    { type: "controller", x: 35, y: 8, owned: false, level: 0 },
    ...WEST_SOURCES.map(s => ({ type: "source", ...s }))
  ]);
  sim.addRoom("W0N0", terrainWithExits({ west: true, baffle: true }), [
    { type: "controller", x: 15, y: 8, owned: false, level: 0 },
    ...EAST_SOURCES.map(s => ({ type: "source", ...s }))
  ]);
  return measureRun(sim, room, lay, blockExtraSpawns, ticks, steadyFrom);
}

function measureRun(
  sim: any,
  home: string,
  lay: RoomPlacement,
  blockExtraSpawns: boolean,
  ticks: number,
  steadyFrom: number
): RunMetrics {
  let steadyCp = 0;
  let steadySpawnTicks = 0;
  let maxConcurrentSpawning = 0;
  const spawningTicksByName = new Map<string, { counted: number; needTime: number }>();
  const spawnsUsed = new Set<string>();
  const spawnsRefilled = new Set<string>();

  sim.onCreepAction = (_creep: any, action: string, delta: number) => {
    if (sim.gameTime > steadyFrom && action === "upgradeController") steadyCp -= delta;
  };

  const sources: any[] = [];
  let homeController: any = null;
  for (const id in sim.roomObjects) {
    const o = sim.roomObjects[id];
    if (!o) continue;
    if (o.type === "source") sources.push(o);
    else if (o.room === home && o.type === "controller") homeController = o;
  }
  const prevSourceEnergy = new Float64Array(sources.length);
  const prevSpawnEnergy = new Map<string, number>();
  let steadyHarvest = 0;

  for (let t = 1; t <= ticks; t++) {
    prevSpawnEnergy.clear();
    for (const id in sim.roomObjects) {
      const o = sim.roomObjects[id];
      if (!o) continue;
      if (blockExtraSpawns && o.type === "constructionSite" && o.structureType === "spawn") {
        delete sim.roomObjects[id];
        continue;
      }
      if (o.room === home && o.type === "spawn") prevSpawnEnergy.set(o.name, o.store.energy);
    }
    if (t > steadyFrom) {
      for (let si = 0; si < sources.length; si++) prevSourceEnergy[si] = sources[si].energy;
    }

    sim.tick();

    if (homeController) {
      homeController.progress = 0;
      homeController.downgradeTime = sim.gameTime + 100000;
    }
    if (t > steadyFrom) {
      for (let si = 0; si < sources.length; si++) {
        const cur = sources[si].energy;
        if (cur < prevSourceEnergy[si]) steadyHarvest += prevSourceEnergy[si] - cur;
      }
    }
    let busy = 0;
    for (const id in sim.roomObjects) {
      const o = sim.roomObjects[id];
      if (!o) continue;
      if (o.room === home && o.type === "spawn") {
        if (o.spawning) {
          busy++;
          spawnsUsed.add(o.name);
          const name: string = o.spawning.name;
          let st = spawningTicksByName.get(name);
          if (!st) {
            st = { counted: 0, needTime: o.spawning.needTime };
            spawningTicksByName.set(name, st);
          }
          if (st.counted < st.needTime) {
            st.counted++;
            if (t > steadyFrom) steadySpawnTicks++;
          }
        }
        const before = prevSpawnEnergy.get(o.name);
        if (before !== undefined && o.store.energy > before + 5) spawnsRefilled.add(o.name);
      }
    }
    if (busy > maxConcurrentSpawning) maxConcurrentSpawning = busy;
  }

  const spawnsBuilt = objects(sim).filter(o => o.room === home && o.type === "spawn");
  const sacTiles = new Set<string>();
  for (const sac of lay.sacs) {
    for (const p of sac.path) sacTiles.add(`${p.x},${p.y}`);
    for (const e of sac.extensions) sacTiles.add(`${e.x},${e.y}`);
  }
  const sacTilesClear = spawnsBuilt
    .filter(s => s.x !== SPAWN.x || s.y !== SPAWN.y)
    .every(s => !sacTiles.has(`${s.x},${s.y}`));

  const window = Math.max(1, ticks - steadyFrom);
  const ops = plan(sim, home)?.ops ?? [];
  return {
    layout: lay,
    spawnsBuilt,
    spawnsUsed,
    spawnsRefilled,
    maxConcurrentSpawning,
    steadyCpEt: steadyCp / window,
    steadyPartsEt: (steadySpawnTicks * SPAWN_RATE) / window,
    steadyHarvestEt: steadyHarvest / window,
    plannedMines: ops.filter((o: any) => o.kind === "mine").length,
    sacTilesClear,
    errors: [...sim.errors, ...sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"))]
  };
}

describe("ops multi-spawn placement and throughput", function () {
  this.timeout(360000);
  const bot = opsBot("ops-multi-spawn");

  let rcl7Multi: RunMetrics;
  let rcl7Single: RunMetrics;
  let rcl8Multi: RunMetrics;
  let rcl8Single: RunMetrics;

  before(() => {
    rcl7Multi = runRcl7Stress(bot.file, false);
    rcl7Single = runRcl7Stress(bot.file, true);
    rcl8Multi = runRcl8Stress(bot.file, false);
    rcl8Single = runRcl8Stress(bot.file, true);
  });

  it("unsaturated RCL7 colony with 2 sources stays at 1 spawn", () => {
    const room = "W5N0";
    const lay = layoutFor("rcl7-2src-layout", BORDERED_TERRAIN, HOME_SOURCES);
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(room, BORDERED_TERRAIN, estateObjects(lay, 7, HOME_SOURCES, 2));
    for (let t = 0; t < 800; t++) {
      sim.tick();
      for (const o of objects(sim)) {
        if (o.type === "controller") o.progress = 0;
      }
    }
    const spawnsAndSites = objects(sim).filter(
      o => o.type === "spawn" || (o.type === "constructionSite" && o.structureType === "spawn")
    );
    assert.lengthOf(spawnsAndSites, 1, "built an extra spawn when 1 spawn was nowhere near saturated");
    assert.deepEqual(sim.errors, []);
  });

  it("RCL7 12-source stress builds Spawn2 on its reserved sac-safe tile, refills it, and outperforms 1 spawn", () => {
    assert.deepEqual(rcl7Multi.errors, []);
    assert.equal(rcl7Multi.spawnsBuilt.length, CONTROLLER_STRUCTURES.spawn[7], "expected 2 standing spawns at RCL7");
    assert.isTrue(rcl7Multi.sacTilesClear, "extra spawn overlapped a sac lane or extension");

    const reserved = rcl7Multi.layout.spawns[0];
    assert.isTrue(
      rcl7Multi.spawnsBuilt.some(s => s.x === reserved.x && s.y === reserved.y),
      `Spawn2 did not land on placement.spawns[0] (${reserved.x},${reserved.y})`
    );
    assert.equal(rcl7Multi.spawnsRefilled.size, 2, `not all spawns were refilled: ${[...rcl7Multi.spawnsRefilled]}`);
    assert.equal(rcl7Multi.spawnsUsed.size, 2, `not all spawns spawned creeps: ${[...rcl7Multi.spawnsUsed]}`);
    assert.equal(rcl7Multi.maxConcurrentSpawning, 2, "both spawns never ran in parallel");
    assert.isAbove(
      rcl7Multi.steadyPartsEt,
      SPAWN_RATE,
      `steady parts/t ${rcl7Multi.steadyPartsEt.toFixed(3)} did not break 1-spawn ceiling ${SPAWN_RATE.toFixed(3)}`
    );
    assert.isAbove(
      rcl7Multi.steadyCpEt,
      rcl7Single.steadyCpEt * 1.25,
      `2-spawn RCL7 CP/t (${rcl7Multi.steadyCpEt.toFixed(1)}) did not beat 1-spawn (${rcl7Single.steadyCpEt.toFixed(1)})`
    );
  });

  it("RCL8 12-source stress builds Spawn2 and Spawn3, refills all 3, and unlocks >=95 e/t (>1.6x) harvest throughput", () => {
    assert.deepEqual(rcl8Multi.errors, []);
    assert.equal(rcl8Multi.spawnsBuilt.length, CONTROLLER_STRUCTURES.spawn[8], "expected 3 standing spawns at RCL8");
    assert.isTrue(rcl8Multi.sacTilesClear, "extra spawn overlapped a sac lane or extension");

    for (const spot of rcl8Multi.layout.spawns) {
      assert.isTrue(
        rcl8Multi.spawnsBuilt.some(s => s.x === spot.x && s.y === spot.y),
        `missing standing spawn on reserved spot (${spot.x},${spot.y})`
      );
    }
    assert.equal(rcl8Multi.spawnsRefilled.size, 3, `not all 3 spawns were refilled: ${[...rcl8Multi.spawnsRefilled]}`);
    assert.equal(rcl8Multi.spawnsUsed.size, 3, `not all 3 spawns spawned creeps: ${[...rcl8Multi.spawnsUsed]}`);
    assert.equal(rcl8Multi.maxConcurrentSpawning, 3, "all 3 spawns never ran in parallel");
    assert.isAbove(
      rcl8Multi.steadyPartsEt,
      SPAWN_RATE * 1.5,
      `3-spawn steady parts/t ${rcl8Multi.steadyPartsEt.toFixed(3)} did not exceed 1.5x 1-spawn cap`
    );
    assert.isAbove(
      rcl8Multi.plannedMines,
      rcl8Single.plannedMines + 4,
      `3-spawn RCL8 mined ${rcl8Multi.plannedMines}/12 sources vs ${rcl8Single.plannedMines}/12 on 1 spawn`
    );
    assert.isAtLeast(
      rcl8Multi.steadyHarvestEt,
      95,
      `3-spawn RCL8 harvest (${rcl8Multi.steadyHarvestEt.toFixed(1)} e/t) dropped below 95 e/t floor`
    );
    assert.isAtLeast(
      rcl8Multi.steadyCpEt,
      15,
      `3-spawn RCL8 CP/t (${rcl8Multi.steadyCpEt.toFixed(2)}) dropped below the 15 CP/t cap`
    );
    // haulerFleetFor raised 1-spawn single from 43.5 to 56.5 e/t, making 1.8x demand 85% of the 12-source ceiling during ramp.
    assert.isAbove(
      rcl8Multi.steadyHarvestEt,
      rcl8Single.steadyHarvestEt * 1.6,
      `3-spawn RCL8 harvest (${rcl8Multi.steadyHarvestEt.toFixed(1)} e/t) did not beat 1-spawn (${rcl8Single.steadyHarvestEt.toFixed(1)} e/t)`
    );
  });
});

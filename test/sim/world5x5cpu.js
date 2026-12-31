/**
 * Large 5x5 CPU scaling & profiling world (25 rooms, 38 sources).
 *
 * Reuses terrain/exit/mineral specs from world5x5.js, but populates all 13
 * checkerboard hub rooms as owned colonies (with spawns) and leaves the 12
 * interstitial rooms as claimable/reservable remotes.
 *
 * Layout (W4..W0 west-to-east, N4..N0 north-to-south):
 *   W4N4* | W3N4  | W2N4* | W1N4  | W0N4*
 *   W4N3  | W3N3* | W2N3  | W1N3* | W0N3
 *   W4N2* | W3N2  | W2N2* | W1N2  | W0N2*
 *   W4N1  | W3N1* | W2N1  | W1N1* | W0N1
 *   W4N0* | W3N0  | W2N0* | W1N0  | W0N0*
 *   (* = owned hub room, 2 sources, spawn, mineral; 13 total)
 */
"use strict";

const { makeGrid5x5, specFor, HOME_5X5 } = require("./world5x5");

const HUB_ROOMS = [];
const REMOTE_ROOMS = [];
for (let rx = 0; rx < 5; rx++) {
  for (let ry = 0; ry < 5; ry++) {
    const name = `W${rx}N${ry}`;
    if ((rx + ry) % 2 === 0) HUB_ROOMS.push(name);
    else REMOTE_ROOMS.push(name);
  }
}

const ALL_ROOMS = [...HUB_ROOMS, ...REMOTE_ROOMS];

const DEFAULT_SPAWN = [25, 25];

function spawnPosFor(spec) {
  return spec.spawn || DEFAULT_SPAWN;
}

function add5x5cpu(sim, opts = {}) {
  const level = opts.level !== undefined ? opts.level : 5;
  const spawnEnergy = opts.spawnEnergy !== undefined ? opts.spawnEnergy : 300;
  const owned = opts.owned ? new Set(opts.owned) : new Set(HUB_ROOMS);
  const home = opts.home || HOME_5X5;
  const rooms = [];

  for (let rx = 0; rx < 5; rx++) {
    for (let ry = 0; ry < 5; ry++) {
      const spec = specFor(rx, ry);
      const isOwned = owned.has(spec.name);
      const isHome = spec.name === home;
      const terrain = makeGrid5x5(rx, ry);
      const objects = [
        {
          type: "controller",
          x: spec.controller[0],
          y: spec.controller[1],
          owned: isOwned,
          level: isOwned ? level : 0,
          progress: 0
        },
        ...spec.sources.map(([x, y]) => ({
          type: "source",
          x,
          y,
          energy: isOwned ? 3000 : 1500,
          energyCapacity: isOwned ? 3000 : 1500
        }))
      ];
      if (isOwned) {
        const [sx, sy] = spawnPosFor(spec);
        objects.push({
          type: "spawn",
          name: isHome ? "Spawn1" : `Spawn_${spec.name}`,
          x: sx,
          y: sy,
          energy: spawnEnergy
        });
      }
      if (spec.mineral) {
        objects.push({ type: "mineral", ...spec.mineral });
      }
      sim.addRoom(spec.name, terrain, objects);
      rooms.push(spec.name);
    }
  }
  return rooms;
}

function world5x5cpuStats(opts = {}) {
  const owned = opts.owned ? new Set(opts.owned) : new Set(HUB_ROOMS);
  let totalSources = 0;
  const minerals = {};
  for (let rx = 0; rx < 5; rx++) {
    for (let ry = 0; ry < 5; ry++) {
      const spec = specFor(rx, ry);
      totalSources += spec.sources.length;
      if (spec.mineral) {
        const m = spec.mineral.mineralType;
        minerals[m] = (minerals[m] || 0) + 1;
      }
    }
  }
  return {
    home: opts.home || HOME_5X5,
    roomCount: ALL_ROOMS.length,
    ownedCount: owned.size,
    remoteCount: ALL_ROOMS.length - owned.size,
    totalSources,
    minerals,
    ownedRooms: [...owned].sort()
  };
}

module.exports = { add5x5cpu, world5x5cpuStats, HOME_5X5, HUB_ROOMS, REMOTE_ROOMS, ALL_ROOMS };

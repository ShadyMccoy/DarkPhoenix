/**
 * scripts/scenario-kit/rooms.js — the room builders every scenario tool shares.
 *
 * Single source of truth for "what does a scenario room look like" — investigate.js,
 * test-scenarios.js, and the ops-scenarios unit test all build rooms from here instead
 * of carrying their own copies.
 */
"use strict";

/** Fresh 50x50 bordered terrain (all open, walled on the four edges). */
function borderedTerrainArray() {
  const terrain = Array(2500).fill(".");
  for (let i = 0; i < 50; i++) {
    terrain[i] = terrain[i * 50] = terrain[i * 50 + 49] = terrain[2450 + i] = "#";
  }
  return terrain;
}

/** Economic room: source + container/storage/link/spawn/tower scaled by distance/rcl. */
function makeEconomicRoom({ distance, rcl, energy = 0 }) {
  const terrain = borderedTerrainArray();

  const objects = [
    { type: "controller", x: 25, y: 25, level: rcl, owned: true },
    { type: "source", x: 10, y: 10, energy: 3000 },
  ];

  const storageX = Math.min(25 + distance, 48);
  if (rcl >= 4) {
    objects.push({ type: "storage", x: storageX, y: 25, energy });
  } else if (rcl >= 2) {
    objects.push({ type: "container", x: storageX, y: 25, energy });
  }

  if (rcl >= 5 && distance >= 10) {
    objects.push({ type: "link", x: 10, y: 11 });
    objects.push({ type: "link", x: storageX, y: 24 });
  }

  if (rcl >= 3) {
    objects.push({ type: "spawn", x: 25, y: 24, energy: 300, name: "Spawn1" });
  }

  if (rcl >= 7) {
    objects.push({ type: "tower", x: 25, y: 26 });
  }

  return { terrain: terrain.join(""), objects };
}

/**
 * Traffic room: an N-wide corridor with `workers` work/move creeps and one
 * carry/move hauler, all walking toward x=45.
 *
 * Movement is driven by src/ops/main.ts's scenario-only `memory.moveGoal`
 * handling, but FastSim.addRoom silently drops a `memory` field on object
 * specs (makeRoomObject only copies the fields it knows about per type) — so
 * this intentionally returns objects WITHOUT memory. Callers must set
 * `sim.memoryData.creeps[...]` themselves after addRoom; use
 * `trafficMemoryFor` below to do that consistently.
 */
function makeTrafficRoom({ workers, corridorWidth, corridorY, haulerX }, roomName = "") {
  const terrain = Array(2500).fill("#");

  const corridorStart = Math.max(1, corridorY - Math.floor(corridorWidth / 2));
  const corridorEnd = Math.min(48, corridorStart + corridorWidth - 1);
  for (let y = corridorStart; y <= corridorEnd; y++) {
    for (let x = 1; x <= 48; x++) {
      terrain[y * 50 + x] = ".";
    }
  }
  terrain[24 * 50 + 25] = ".";

  const prefix = roomName ? `${roomName}_` : "";
  const objects = [{ type: "controller", x: 25, y: 24, level: 7, owned: true }];

  const spacing = Math.floor(35 / (workers + 1));
  for (let i = 0; i < workers; i++) {
    const x = 10 + (i + 1) * spacing;
    objects.push({ type: "creep", name: `${prefix}worker${i}`, x, y: corridorY, body: ["work", "move"] });
  }

  objects.push({ type: "creep", name: `${prefix}hauler`, x: haulerX, y: corridorY, body: ["carry", "move"] });

  return { terrain: terrain.join(""), objects };
}

/** Memory entries (for sim.memoryData.creeps) matching a makeTrafficRoom room added as `roomName`. */
function trafficMemoryFor({ workers, corridorY }, roomName) {
  const goal = { x: 45, y: corridorY };
  const prefix = roomName ? `${roomName}_` : "";
  const creeps = {};
  for (let i = 0; i < workers; i++) creeps[`${prefix}worker${i}`] = { moveGoal: goal, goalRoom: roomName };
  creeps[`${prefix}hauler`] = { moveGoal: goal, goalRoom: roomName };
  return creeps;
}

module.exports = { borderedTerrainArray, makeEconomicRoom, makeTrafficRoom, trafficMemoryFor };

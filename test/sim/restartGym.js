/**
 * Cold restart: every creep is dead, the bank and the extensions are empty, the buildings stand.
 * One room a case, side by side in one world. How long until the room is itself again?
 */
"use strict";

const { runGymStrip } = require("./gymStrip");
const { makeOwnedRoomObjects } = require("./expandGyms");

const TICKS = 2500;
/** Harvest is judged over the last stretch, once the room has had time to come back. */
const LATE = 500;

const RESTART_CASES = [
  { name: "extensions empty", rcl: 4 },
  { name: "extensions empty", rcl: 5 },
  { name: "extensions empty", rcl: 6 },
  { name: "extensions empty", rcl: 7 },
  { name: "extensions empty", rcl: 8 },
  { name: "extensions full", rcl: 6, full: true },
  { name: "spawn empty too", rcl: 6, spawnEnergy: 0 }
];

const WALKABLE = new Set(["container", "road", "creep"]);

/** A creep never reaches a container under an extension, so such a room says nothing about the bot. */
function assertLegal(objects) {
  const seen = new Map();
  for (const o of objects) {
    const at = `${o.x},${o.y}`;
    const other = seen.get(at);
    if (other && !(WALKABLE.has(o.type) && WALKABLE.has(other) && o.type !== other)) {
      throw new Error(`${o.type} and ${other} both stand on ${at}`);
    }
    seen.set(at, o.type);
  }
  return objects;
}

function restartRoom(c, room) {
  const estate = makeOwnedRoomObjects(room, { rcl: c.rcl, storageEnergy: 0, spawnEnergy: c.spawnEnergy });
  return assertLegal([
    ...estate.map(o => (o.type === "extension" && !c.full ? { ...o, energy: 0 } : o)),
    ...[[27, 27], [28, 27]].slice(0, c.rcl >= 5 ? 2 : 1).map(([x, y]) => ({ type: "tower", x, y, energy: 1000 })),
    ...[[15, 22], [35, 36]].map(([x, y]) => ({ type: "container", x, y, energy: 0 }))
  ]);
}

function runRestartGym(botFile, { cases = RESTART_CASES, ticks = TICKS, buildRoom = restartRoom } = {}) {
  const seen = cases.map(() => ({ fullAt: null, workAt: null, minedBefore: 0 }));
  return runGymStrip({
    botFile,
    cases,
    ticks,
    buildRoom: (c, _, room) => buildRoom(c, room),
    onTick: (sim, t, state, indexOf) => {
      const short = cases.map(c => t === 1 && Boolean(c.full));
      for (const o of Object.values(sim.roomObjects)) {
        if (o && (o.type === "extension" || o.type === "spawn")) {
          if ((o.store.energy || 0) < o.storeCapacityResource.energy) short[indexOf(o)] = true;
        }
      }
      cases.forEach((_, i) => {
        if (!short[i] && seen[i].fullAt === null) seen[i].fullAt = t;
        if (state[i].burned + state[i].built > 0 && seen[i].workAt === null) seen[i].workAt = t;
        if (t === ticks - LATE) seen[i].minedBefore = sim.getEnergyAudit(`W${i}N0`).harvested;
      });
    },
    summarize: (c, i, base, state) => ({
      fullAt: seen[i].fullAt,
      workAt: seen[i].workAt,
      lateMinedEt: (base.harvestedEt * ticks - seen[i].minedBefore) / LATE,
      work: state.burned + state.built
    })
  });
}

module.exports = { RESTART_CASES, TICKS, restartRoom, assertLegal, runRestartGym };

/** An A x B open world: four sources a room, one spawn, and a GCL that lets the account own `gcl` rooms. */
"use strict";

const C = require("@screeps/common/lib/constants");

const SOURCES = [[10, 10], [40, 10], [10, 40], [40, 40]];
const TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

/** The room nearest the middle, the higher one of two. */
const middle = (cols, rows) => `W${Math.floor(cols / 2)}N${Math.floor(rows / 2)}`;

const setGcl = (sim, level) => {
  sim.user.gcl = C.GCL_MULTIPLY * Math.pow(level - 1, C.GCL_POW);
};

/** `claim` turns on the bot's switch for claiming rooms. `draw` 0 is the plain layout; 1 and 2 nudge every source by a tile. */
function addGrid(sim, cols, rows, { home = middle(cols, rows), gcl = 1, draw = 0, level = 1, extra = [], claim = false } = {}) {
  const nudge = (v, i) => (draw ? v + ((draw * (i + 1)) % 3) - 1 : v);
  const rooms = [];
  for (let rx = 0; rx < cols; rx++) {
    for (let ry = 0; ry < rows; ry++) {
      const name = `W${rx}N${ry}`;
      const own = name === home;
      sim.addRoom(name, TERRAIN, [
        { type: "controller", x: 25, y: 10, owned: own, level: own ? level : 0, progress: 0 },
        ...SOURCES.map(([x, y], i) => ({ type: "source", x: nudge(x, i), y: nudge(y, i + 1) })),
        ...(own ? [{ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 }, ...extra] : [])
      ]);
      rooms.push(name);
    }
  }
  setGcl(sim, gcl);
  sim.memoryData.claimRooms = claim;
  return { rooms, home };
}

const ownedRooms = sim =>
  Object.values(sim.roomObjects)
    .filter(o => o && o.type === "controller" && o.user)
    .map(o => o.room);
const roomsWithSpawn = sim => [
  ...new Set(
    Object.values(sim.roomObjects)
      .filter(o => o && o.type === "spawn")
      .map(o => o.room)
  )
];

module.exports = { addGrid, setGcl, ownedRooms, roomsWithSpawn };

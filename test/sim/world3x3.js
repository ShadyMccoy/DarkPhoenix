/** The 3x3 open world the audit runs: four sources a room, one spawn in the centre. */
"use strict";

const HOME = "W1N1";

function add3x3(sim) {
  const terrain = Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
  );
  const sources = [[10, 10], [40, 10], [10, 40], [40, 40]];

  const rooms = [];
  for (let rx = 0; rx < 3; rx++) {
    for (let ry = 0; ry < 3; ry++) {
      const name = `W${rx}N${ry}`;
      const home = name === HOME;
      const objects = [
        { type: "controller", x: 25, y: 10, owned: home, level: home ? 1 : 0, progress: 0 },
        ...sources.map(([x, y]) => ({ type: "source", x, y }))
      ];
      if (home) objects.push({ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 });
      sim.addRoom(name, terrain, objects);
      rooms.push(name);
    }
  }
  return rooms;
}

module.exports = { add3x3, HOME };

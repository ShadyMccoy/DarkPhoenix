/**
 * Realistic 3x3 learning-zone benchmark world (3x3-v2):
 *   - 14 sources total across 9 rooms (2 home + four 2-source remotes + four 1-source remotes)
 *   - Real-world-ish terrain: ~15-25% walls, swamp belts, split-exit ridges, chokepoints, and 1 home mineral
 *   - Guaranteed symmetric room exits and sealed outer 3x3 perimeter
 */
"use strict";

const HOME = "W1N1";
/** The corner room with two sources, for runs that start in a corner. */
const CORNER = "W0N2";
const CORNER_SPAWN = [27, 30];
/** The south-east 2x2 of the map: home, two rooms with two sources and one with a single source. */
const QUAD = ["W1N1", "W0N1", "W1N0", "W0N0"];
/** Every other room of the map, like the dark squares of a board: ours, with the corners and the centre left to mine. */
const GRID = ["W1N2", "W2N1", "W0N1", "W1N0"];
const HOME_SPAWNS = { W1N1: [25, 25], [CORNER]: CORNER_SPAWN, W1N2: [26, 19], W0N1: [29, 20], W1N0: [29, 31], W2N1: [17, 16] };
const MAX_HARVEST_ET = 14 * 10; // 14 sources * 10 e/t reserved ceiling

// Shared exit spans between adjacent rooms in the 3x3 (inclusive [a, b] coordinates on border).
// Screeps coords: W increases West (x=0), N increases North (y=0).
// Grid layout:
//   W2N2 | W1N2 | W0N2
//   W2N1 | W1N1 | W0N1
//   W2N0 | W1N0 | W0N0
const HORIZ_EXITS = {
  // Between ry=2 (bottom y=49) and ry=1 (top y=0)
  "W2N2-W2N1": [[16, 26]],
  "W1N2-W1N1": [[14, 22], [30, 38]],
  "W0N2-W0N1": [[18, 30]],
  // Between ry=1 (bottom y=49) and ry=0 (top y=0)
  "W2N1-W2N0": [[20, 30]],
  "W1N1-W1N0": [[14, 24], [30, 38]],
  "W0N1-W0N0": [[16, 28]]
};

const VERT_EXITS = {
  // Between rx+1 (right x=49) and rx (left x=0) -> Wait: W2 is West of W1!
  // So W2's right border (x=49) touches W1's left border (x=0).
  "W2N2-W1N2": [[20, 32]],
  "W1N2-W0N2": [[18, 30]],
  "W2N1-W1N1": [[21, 29]], // single mid-west exit into W2N1 chokepoint
  "W1N1-W0N1": [[10, 18], [32, 40]], // split east exits around W0N1 ridge
  "W2N0-W1N0": [[18, 30]],
  "W1N0-W0N0": [[16, 28]]
};

const ROOM_SPECS = {
  W1N1: {
    home: true,
    controller: [24, 12],
    spawn: [25, 25],
    sources: [[14, 21], [39, 36]],
    mineral: { x: 37, y: 13, mineralType: "H", mineralAmount: 70000, density: 3 },
    walls: [
      // Corner massing
      [1, 1, 9, 8], [40, 1, 48, 8], [1, 41, 9, 48], [40, 41, 48, 48],
      // Semi-constrained controller pocket (north/west contour, open south/east)
      [19, 8, 28, 9], [19, 10, 20, 14],
      // Partial terrain bend shielding the far SE source (39,36)
      [32, 31, 35, 36], [35, 31, 40, 32],
      // Small west flank rocks
      [6, 15, 9, 20], [7, 30, 10, 36]
    ],
    swamps: [
      // Light swamp pockets (~7-9%)
      [11, 24, 16, 28], [28, 37, 36, 42], [32, 16, 37, 21]
    ]
  },
  W1N2: {
    // North cardinal: 2-source plain/light-walls (prime relay-link candidate)
    controller: [25, 14],
    sources: [[15, 34], [35, 26]],
    walls: [
      [1, 1, 10, 9], [39, 1, 48, 9], [22, 24, 27, 31], [1, 38, 8, 46], [42, 36, 48, 46]
    ],
    swamps: [[18, 18, 24, 22]]
  },
  W1N0: {
    // South cardinal: 2-source with swamp belt across north/middle (~18% swamp)
    controller: [25, 38],
    sources: [[16, 16], [34, 28]],
    walls: [
      [1, 38, 10, 48], [40, 38, 48, 48], [24, 18, 27, 25], [3, 18, 7, 28]
    ],
    swamps: [
      [10, 4, 40, 12], [18, 13, 32, 17], [26, 24, 38, 33]
    ]
  },
  W0N1: {
    // East cardinal: 2-source split by vertical ridge (tests exit choice & traffic)
    controller: [38, 12],
    sources: [[14, 14], [34, 34]],
    walls: [
      [21, 16, 24, 34], [38, 20, 46, 27], [4, 22, 9, 30], [38, 40, 47, 47]
    ],
    swamps: [[12, 26, 20, 34], [27, 14, 34, 20]]
  },
  W2N1: {
    // West cardinal: 1-source behind a 2-tile chokepoint corridor (tests 1-src reserve ROI & traffic)
    controller: [12, 12],
    sources: [[26, 25]],
    walls: [
      [34, 12, 37, 23], [34, 26, 37, 38], // leaves 2-tile choke at y=24..25
      [1, 1, 10, 8], [1, 38, 12, 48], [14, 28, 20, 36]
    ],
    swamps: [[28, 14, 33, 22]]
  },
  W0N2: {
    // NE corner: 2-source diagonal (prime 2-hop relay candidate)
    controller: [36, 12],
    sources: [[14, 34], [32, 18]],
    walls: [[1, 1, 10, 12], [38, 34, 48, 48], [20, 20, 26, 26]],
    swamps: [[14, 18, 19, 28]]
  },
  W2N2: {
    // NW corner: 1-source swampy diagonal (tests CPU-price cutoff)
    controller: [14, 14],
    sources: [[30, 32]],
    walls: [[1, 1, 10, 10], [1, 34, 14, 46], [22, 16, 28, 22]],
    swamps: [[22, 26, 38, 40], [32, 18, 42, 28]]
  },
  W0N0: {
    // SE corner: 1-source ridge diagonal
    controller: [36, 36],
    sources: [[18, 18]],
    walls: [[36, 1, 48, 14], [1, 36, 14, 48], [24, 22, 30, 30]],
    swamps: [[12, 24, 20, 32]]
  },
  W2N0: {
    // SW corner: 1-source distant marginal remote
    controller: [14, 36],
    sources: [[22, 22]],
    walls: [[1, 1, 14, 12], [1, 38, 12, 48], [28, 12, 34, 20], [28, 28, 36, 36]],
    swamps: [[16, 28, 26, 34]]
  }
};

function makeGrid(rx, ry, spec, present = Object.keys(ROOM_SPECS)) {
  const g = Array.from({ length: 50 }, () => Array(50).fill("."));

  // Seal entire outer border first, then carve symmetric exits for adjacent rooms of the world
  for (let i = 0; i < 50; i++) {
    g[0][i] = "#";
    g[49][i] = "#";
    g[i][0] = "#";
    g[i][49] = "#";
  }

  const name = `W${rx}N${ry}`;
  const north = ry < 2 ? `W${rx}N${ry + 1}` : null;
  const south = ry > 0 ? `W${rx}N${ry - 1}` : null;
  const west = rx < 2 ? `W${rx + 1}N${ry}` : null;
  const east = rx > 0 ? `W${rx - 1}N${ry}` : null;

  const carveRow = (y, spans) => {
    for (const [a, b] of spans || []) {
      for (let x = a; x <= b; x++) g[y][x] = ".";
    }
  };
  const carveCol = (x, spans) => {
    for (const [a, b] of spans || []) {
      for (let y = a; y <= b; y++) g[y][x] = ".";
    }
  };

  const open = neighbour => neighbour && present.includes(neighbour);
  if (open(north)) carveRow(0, HORIZ_EXITS[`${north}-${name}`]);
  if (open(south)) carveRow(49, HORIZ_EXITS[`${name}-${south}`]);
  if (open(west)) carveCol(0, VERT_EXITS[`${west}-${name}`]);
  if (open(east)) carveCol(49, VERT_EXITS[`${name}-${east}`]);

  const fillRect = (rects, ch) => {
    for (const [x0, y0, x1, y1] of rects || []) {
      for (let y = Math.max(1, y0); y <= Math.min(48, y1); y++) {
        for (let x = Math.max(1, x0); x <= Math.min(48, x1); x++) {
          g[y][x] = ch;
        }
      }
    }
  };

  fillRect(spec.swamps, "~");
  fillRect(spec.walls, "#");

  // Guarantee clean walkable pockets around key points (preserve border walls)
  const clearAround = ([cx, cy], r = 2) => {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 2 && x <= 47 && y >= 2 && y <= 47 && g[y][x] === "#") g[y][x] = ".";
      }
    }
  };
  for (const s of spec.sources) clearAround(s, 2);
  if (spec.spawn) clearAround(spec.spawn, 4);
  if (spec.mineral) clearAround([spec.mineral.x, spec.mineral.y], 1);
  // Keep controller's own tile and south/east adjacency walkable while preserving its north/west pocket wall
  const [cx, cy] = spec.controller;
  for (let dy = -1; dy <= 2; dy++) {
    for (let dx = -1; dx <= 2; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      if (x >= 2 && x <= 47 && y >= 2 && y <= 47 && g[y][x] === "#") g[y][x] = ".";
    }
  }

  return g.map(row => row.join(""));
}

function add3x3v2(sim, opts = {}) {
  const spawnEnergy = opts.spawnEnergy !== undefined ? opts.spawnEnergy : 300;
  const homeRoom = opts.home || HOME;
  const homeSpawn = HOME_SPAWNS[homeRoom];
  if (!homeSpawn) throw new Error(`3x3-v2 can start in ${Object.keys(HOME_SPAWNS).join(", ")}, not ${homeRoom}`);
  const claimed = opts.claimed || [homeRoom];
  const settled = opts.settled || [homeRoom];
  const present = opts.rooms || Object.keys(ROOM_SPECS);
  if (!present.includes(homeRoom)) throw new Error(`home ${homeRoom} is not in the world`);
  const rooms = [];
  for (let rx = 0; rx < 3; rx++) {
    for (let ry = 0; ry < 3; ry++) {
      const name = `W${rx}N${ry}`;
      if (!present.includes(name)) continue;
      const spec = ROOM_SPECS[name];
      const isHome = name === homeRoom;
      const terrain = makeGrid(rx, ry, spec, present);
      const objects = [
        {
          type: "controller",
          x: spec.controller[0],
          y: spec.controller[1],
          owned: claimed.includes(name),
          level: settled.includes(name) ? opts.homeLevel || 1 : claimed.includes(name) ? 1 : 0,
          progress: 0
        },
        ...spec.sources.map(([x, y]) => ({ type: "source", x, y }))
      ];
      if (settled.includes(name)) {
        const [x, y] = HOME_SPAWNS[name];
        objects.push({ type: "spawn", name: isHome ? "Spawn1" : `Spawn_${name}`, x, y, energy: spawnEnergy });
      }
      if (spec.mineral) {
        objects.push({ type: "mineral", ...spec.mineral });
      }
      sim.addRoom(name, terrain, objects);
      rooms.push(name);
    }
  }
  return rooms;
}

function worldStats() {
  let sources = 0;
  const perRoom = {};
  for (let rx = 0; rx < 3; rx++) {
    for (let ry = 0; ry < 3; ry++) {
      const name = `W${rx}N${ry}`;
      const spec = ROOM_SPECS[name];
      const grid = makeGrid(rx, ry, spec);
      let walls = 0;
      let swamps = 0;
      for (const row of grid) {
        for (const ch of row) {
          if (ch === "#") walls++;
          else if (ch === "~") swamps++;
        }
      }
      sources += spec.sources.length;
      perRoom[name] = {
        sources: spec.sources.length,
        wallPct: Number(((100 * walls) / 2500).toFixed(1)),
        swampPct: Number(((100 * swamps) / 2500).toFixed(1))
      };
    }
  }
  return { home: HOME, totalSources: sources, maxHarvestEt: MAX_HARVEST_ET, perRoom };
}

module.exports = { add3x3v2, makeGrid, worldStats, HOME, CORNER, QUAD, GRID, MAX_HARVEST_ET, ROOM_SPECS };

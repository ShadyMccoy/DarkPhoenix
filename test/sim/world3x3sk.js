/**
 * 3x3 gym world: 6 RCL 5 owned rooms on the left and middle columns,
 * and 3 Source Keeper (SK) rooms on the right column.
 *
 * Screeps coords: W increases West (x=0), N increases North (y=0).
 *   W2N2 (RCL5, H) | W1N2 (RCL5, L) | W0N2 (SK, X)
 *   W2N1 (RCL5, O) | W1N1 (RCL5, K) | W0N1 (SK, H)
 *   W2N0 (RCL5, U) | W1N0 (RCL5, Z) | W0N0 (SK, O)
 *
 * Every room has a mineral with a real Screeps density (1..4).
 * SK rooms have no controller, 3 keeper sources (4000 cap), 4 staggered
 * keeper lairs (one per source plus one guarding the mineral), and an
 * unowned extractor on the mineral tile — matching real Screeps SK rooms.
 */
"use strict";

const C = require("@screeps/common/lib/constants");
const { seatController } = require("./controllerRock");

const HOME = "W1N1";
const OWNED_ROOMS = ["W2N2", "W2N1", "W2N0", "W1N2", "W1N1", "W1N0"];
const SK_ROOMS = ["W0N2", "W0N1", "W0N0"];

const HORIZ_EXITS = {
  "W2N2-W2N1": [[16, 28]],
  "W1N2-W1N1": [[14, 22], [30, 38]],
  "W0N2-W0N1": [[18, 30]],
  "W2N1-W2N0": [[18, 30]],
  "W1N1-W1N0": [[14, 24], [30, 38]],
  "W0N1-W0N0": [[16, 28]]
};

const VERT_EXITS = {
  "W2N2-W1N2": [[20, 32]],
  "W1N2-W0N2": [[18, 30]],
  "W2N1-W1N1": [[20, 30]],
  "W1N1-W0N1": [[12, 20], [30, 38]],
  "W2N0-W1N0": [[18, 30]],
  "W1N0-W0N0": [[16, 28]]
};

const ROOM_SPECS = {
  W2N2: {
    sk: false,
    controller: [14, 14],
    spawn: [24, 24],
    sources: [[14, 34], [35, 16]],
    mineral: { x: 38, y: 36, mineralType: "H", density: 3 },
    walls: [
      [1, 1, 9, 9], [40, 1, 48, 8], [1, 40, 9, 48], [41, 40, 48, 48],
      [20, 14, 25, 18]
    ],
    swamps: [[16, 22, 22, 28], [28, 30, 34, 36]]
  },
  W2N1: {
    sk: false,
    controller: [12, 13],
    spawn: [25, 25],
    sources: [[15, 28], [34, 36]],
    mineral: { x: 38, y: 12, mineralType: "O", density: 2 },
    walls: [
      [1, 1, 9, 8], [1, 39, 10, 48], [41, 39, 48, 48],
      [19, 12, 22, 19], [31, 19, 36, 24]
    ],
    swamps: [[12, 30, 20, 36], [28, 12, 33, 18]]
  },
  W2N0: {
    sk: false,
    controller: [14, 36],
    spawn: [24, 24],
    sources: [[16, 16], [36, 34]],
    mineral: { x: 39, y: 13, mineralType: "U", density: 3 },
    walls: [
      [1, 1, 10, 9], [1, 39, 10, 48], [40, 39, 48, 48],
      [26, 28, 31, 33]
    ],
    swamps: [[14, 22, 22, 28], [28, 14, 34, 20]]
  },
  W1N2: {
    sk: false,
    controller: [25, 14],
    spawn: [26, 22],
    sources: [[15, 34], [35, 28]],
    mineral: { x: 10, y: 12, mineralType: "L", density: 2 },
    walls: [
      [1, 1, 7, 9], [40, 1, 48, 9], [1, 38, 8, 46], [42, 38, 48, 46],
      [21, 29, 25, 34]
    ],
    swamps: [[18, 18, 22, 23]]
  },
  W1N1: {
    sk: false,
    controller: [24, 12],
    spawn: [25, 25],
    sources: [[14, 21], [37, 36]],
    mineral: { x: 38, y: 13, mineralType: "K", density: 4 },
    walls: [
      [1, 1, 8, 8], [41, 1, 48, 8], [1, 41, 8, 48], [41, 41, 48, 48],
      [19, 8, 26, 9], [31, 31, 34, 35]
    ],
    swamps: [[11, 26, 16, 31], [28, 37, 34, 42]]
  },
  W1N0: {
    sk: false,
    controller: [25, 38],
    spawn: [26, 26],
    sources: [[16, 16], [35, 30]],
    mineral: { x: 11, y: 39, mineralType: "Z", density: 3 },
    walls: [
      [1, 41, 8, 48], [41, 41, 48, 48], [3, 18, 7, 26],
      [22, 16, 26, 21]
    ],
    swamps: [[12, 8, 36, 12], [28, 22, 35, 27]]
  },
  W0N2: {
    sk: true,
    sources: [[14, 12], [36, 14], [16, 38]],
    lairs: [[17, 9], [33, 11], [19, 35], [33, 33]],
    mineral: { x: 36, y: 36, mineralType: "X", density: 3 },
    walls: [
      [1, 1, 8, 8], [41, 1, 48, 8], [41, 41, 48, 48],
      [24, 20, 29, 25]
    ],
    swamps: [[18, 24, 23, 30]]
  },
  W0N1: {
    sk: true,
    sources: [[14, 10], [38, 25], [14, 40]],
    lairs: [[17, 7], [35, 22], [17, 37], [29, 13]],
    mineral: { x: 26, y: 16, mineralType: "H", density: 3 },
    walls: [
      [42, 1, 48, 8], [42, 41, 48, 48],
      [22, 26, 27, 32]
    ],
    swamps: [[14, 20, 20, 28], [28, 32, 35, 39]]
  },
  W0N0: {
    sk: true,
    sources: [[16, 14], [38, 18], [34, 38]],
    lairs: [[19, 11], [35, 15], [31, 35], [17, 33]],
    mineral: { x: 14, y: 36, mineralType: "O", density: 2 },
    walls: [
      [41, 1, 48, 8], [1, 41, 8, 48], [41, 41, 48, 48],
      [23, 21, 28, 26]
    ],
    swamps: [[12, 22, 19, 29], [26, 10, 32, 14]]
  }
};

function makeGrid(rx, ry, spec, present = Object.keys(ROOM_SPECS)) {
  const g = Array.from({ length: 50 }, () => Array(50).fill("."));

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
  for (const l of spec.lairs || []) clearAround(l, 1);

  const anchors = [
    ...(spec.controller ? [{ type: "controller", x: spec.controller[0], y: spec.controller[1] }] : []),
    ...spec.sources.map(([x, y]) => ({ type: "source", x, y })),
    ...(spec.spawn ? [{ type: "spawn", x: spec.spawn[0], y: spec.spawn[1] }] : []),
    ...(spec.mineral ? [{ type: "mineral", x: spec.mineral.x, y: spec.mineral.y }] : []),
    ...(spec.lairs || []).map(([x, y]) => ({ type: "keeperLair", x, y }))
  ];
  return seatController(g.map(row => row.join("")), anchors);
}

/** Stagger lairs a quarter cycle apart so keepers do not all die of age on the same tick. */
function staggeredLairs(lairs, offset = 0) {
  let due = 1 - C.ENERGY_REGEN_TIME / 4 + offset;
  return lairs.map(([x, y]) => ({
    type: "keeperLair",
    x,
    y,
    nextSpawnTime: (due += C.ENERGY_REGEN_TIME / 4)
  }));
}

function buildSeededInfra(spec, terrain, level, spawnEnergy, name) {
  const [sx, sy] = spec.spawn;
  const used = new Set([`${sx},${sy}`]);
  const mark = (x, y) => used.add(`${x},${y}`);
  const free = (x, y) => x >= 2 && x <= 47 && y >= 2 && y <= 47 && terrain[y][x] !== "#" && !used.has(`${x},${y}`);

  const storPos = [sx + 2, sy];
  const termPos = level >= 8 ? [sx + 3, sy + 1] : [sx + 3, sy + 2];
  const posts =
    level >= 8
      ? [
          [sx + 3, sy + 2],
          [sx + 2, sy + 3]
        ]
      : [
          [sx + 3, sy + 3],
          [sx + 2, sy + 3]
        ];
  const labSpots =
    level >= 8
      ? [
          [sx + 2, sy + 1],
          [sx + 2, sy + 2],
          [sx + 3, sy + 3],
          [sx + 4, sy + 1],
          [sx + 4, sy + 2],
          [sx + 4, sy + 3],
          [sx + 1, sy + 2],
          [sx + 1, sy + 3],
          [sx + 1, sy + 4],
          [sx + 2, sy + 4]
        ]
      : [
          [sx + 2, sy + 2],
          [sx + 2, sy + 4],
          [sx + 3, sy + 4],
          [sx + 4, sy + 2],
          [sx + 4, sy + 3],
          [sx + 4, sy + 4]
        ];
  mark(...storPos);
  mark(...termPos);
  for (const p of posts) mark(...p);
  for (const l of labSpots) mark(...l);
  if (level >= 8) {
    mark(sx + 3, sy + 4);
    mark(sx + 4, sy + 4);
    mark(sx + 5, sy + 3);
    mark(sx + 5, sy + 2);
  }
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) mark(sx + dx, sy + dy);
  }

  const out = [{ type: "storage", x: storPos[0], y: storPos[1], store: { energy: 50000 } }];
  if (level >= 6) {
    out.push({
      type: "terminal",
      x: termPos[0],
      y: termPos[1],
      store: { energy: 5000, [spec.mineral.mineralType]: 2000 }
    });
    const maxLabs = Math.min(level >= 8 ? 10 : level >= 7 ? 6 : 3, C.CONTROLLER_STRUCTURES.lab[level] || 0);
    for (let i = 0; i < maxLabs; i++) {
      const [lx, ly] = labSpots[i];
      out.push({ type: "lab", x: lx, y: ly });
    }
  }
  if (level >= 7 && free(sx - 2, sy)) {
    mark(sx - 2, sy);
    out.push({ type: "spawn", name: `Spawn2_${name}`, x: sx - 2, y: sy, energy: spawnEnergy });
  }
  if (level >= 8 && free(sx - 2, sy + 2)) {
    mark(sx - 2, sy + 2);
    out.push({ type: "spawn", name: `Spawn3_${name}`, x: sx - 2, y: sy + 2, energy: spawnEnergy });
  }

  const extCap = C.CONTROLLER_STRUCTURES.extension[level] || 0;
  const eCap = C.EXTENSION_ENERGY_CAPACITY[level] || 50;
  const nearAnchor = (x, y) =>
    Math.max(Math.abs(x - spec.controller[0]), Math.abs(y - spec.controller[1])) <= 3 ||
    spec.sources.some(([qx, qy]) => Math.max(Math.abs(x - qx), Math.abs(y - qy)) <= 2);
  let placed = 0;
  for (let dx = -3; dx >= -11 && placed < extCap; dx -= 2) {
    for (let dy = -6; dy <= 6 && placed < extCap; dy += 2) {
      const x = sx + dx;
      const y = sy + dy;
      if (!free(x, y) || nearAnchor(x, y)) continue;
      mark(x, y);
      out.push({ type: "extension", x, y, energy: eCap, level });
      placed++;
    }
  }
  for (let r = 4; r <= 14 && placed < extCap; r++) {
    for (let dy = -r; dy <= r && placed < extCap; dy++) {
      for (let dx = -r; dx <= r && placed < extCap; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || (dx + dy) % 2 !== 0) continue;
        const x = sx + dx;
        const y = sy + dy;
        if (!free(x, y) || nearAnchor(x, y)) continue;
        mark(x, y);
        out.push({ type: "extension", x, y, energy: eCap, level });
        placed++;
      }
    }
  }
  return out;
}

function add3x3sk(sim, opts = {}) {
  const level = opts.level !== undefined ? opts.level : 5;
  const spawnEnergy = opts.spawnEnergy !== undefined ? opts.spawnEnergy : 300;
  const homeRoom = opts.home || HOME;
  const seeded = Boolean(opts.seeded);
  const rooms = [];

  for (let rx = 0; rx < 3; rx++) {
    for (let ry = 0; ry < 3; ry++) {
      const name = `W${rx}N${ry}`;
      const spec = ROOM_SPECS[name];
      const terrain = makeGrid(rx, ry, spec);
      const mineral = {
        type: "mineral",
        x: spec.mineral.x,
        y: spec.mineral.y,
        mineralType: spec.mineral.mineralType,
        density: spec.mineral.density,
        mineralAmount: C.MINERAL_DENSITY[spec.mineral.density]
      };

      const objects = [];
      if (spec.sk) {
        objects.push(
          ...spec.sources.map(([x, y]) => ({
            type: "source",
            x,
            y,
            energy: C.SOURCE_ENERGY_KEEPER_CAPACITY,
            energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY
          })),
          ...staggeredLairs(spec.lairs, ry * 25),
          mineral,
          // SK rooms ship with an unowned extractor on the mineral tile.
          { type: "extractor", x: spec.mineral.x, y: spec.mineral.y }
        );
      } else {
        const isHome = name === homeRoom;
        objects.push(
          { type: "controller", x: spec.controller[0], y: spec.controller[1], owned: true, level, progress: 0 },
          ...spec.sources.map(([x, y]) => ({ type: "source", x, y })),
          {
            type: "spawn",
            name: isHome ? "Spawn1" : `Spawn_${name}`,
            x: spec.spawn[0],
            y: spec.spawn[1],
            energy: spawnEnergy
          },
          mineral
        );
        if (seeded) objects.push(...buildSeededInfra(spec, terrain, level, spawnEnergy, name));
      }

      sim.addRoom(name, terrain, objects);
      rooms.push(name);
    }
  }
  return rooms;
}

function worldStats() {
  const perRoom = {};
  let sources = 0;
  let lairs = 0;
  const minerals = {};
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
      lairs += (spec.lairs || []).length;
      const m = spec.mineral.mineralType;
      minerals[m] = (minerals[m] || 0) + 1;
      perRoom[name] = {
        sk: spec.sk,
        sources: spec.sources.length,
        lairs: (spec.lairs || []).length,
        mineral: m,
        density: spec.mineral.density,
        mineralAmount: C.MINERAL_DENSITY[spec.mineral.density],
        wallPct: Number(((100 * walls) / 2500).toFixed(1)),
        swampPct: Number(((100 * swamps) / 2500).toFixed(1))
      };
    }
  }
  return { home: HOME, owned: OWNED_ROOMS, sk: SK_ROOMS, totalSources: sources, totalLairs: lairs, minerals, perRoom };
}

module.exports = { add3x3sk, makeGrid, worldStats, HOME, OWNED_ROOMS, SK_ROOMS, ROOM_SPECS, HORIZ_EXITS, VERT_EXITS };

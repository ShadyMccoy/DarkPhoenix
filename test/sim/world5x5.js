/**
 * Realistic 5x5 frontier world (25 rooms, 38 sources) for long multi-colony research runs.
 *
 * Layout (W4..W0 west-to-east, N4..N0 north-to-south):
 *   - Center home room: W2N2 (2 sources, Spawn1, H mineral)
 *   - 13 two-source hub rooms (center + 4 inner diagonals + 4 cardinals + 4 corners)
 *   - 12 one-source interstitial rooms with varied swamps, walls, and chokepoints
 *   - Guaranteed symmetric borders across all adjacent rooms and sealed outer 5x5 perimeter
 */
"use strict";

const { seatController } = require("./controllerRock");

const HOME_5X5 = "W2N2";
const HUB_MINERALS = {
  W2N2: "H",
  W1N3: "O",
  W3N3: "U",
  W1N1: "L",
  W3N1: "K",
  W0N4: "Z",
  W4N4: "X",
  W0N0: "H",
  W4N0: "O",
  W2N4: "U",
  W2N0: "L",
  W0N2: "K",
  W4N2: "Z"
};

function isTwoSource(rx, ry) {
  return (rx + ry) % 2 === 0;
}

function exitSpansFor(ax, ay, bx, by) {
  const hash = (ax * 7 + ay * 13 + bx * 19 + by * 29) & 3;
  if (hash === 0) return [[12, 20], [30, 38]];
  if (hash === 1) return [[18, 30]];
  if (hash === 2) return [[14, 24]];
  return [[24, 34]];
}

function specFor(rx, ry) {
  const name = `W${rx}N${ry}`;
  const twoSrc = isTwoSource(rx, ry);
  const home = name === HOME_5X5;
  const variant = (rx * 3 + ry * 5) % 4;

  const controller = home
    ? [24, 12]
    : variant === 0
      ? [24, 12]
      : variant === 1
        ? [36, 14]
        : variant === 2
          ? [14, 36]
          : [25, 38];

  const sources = twoSrc
    ? variant % 2 === 0
      ? [[14, 21], [37, 35]]
      : [[15, 34], [35, 18]]
    : variant % 2 === 0
      ? [[24, 25]]
      : [[18, 22]];

  const walls = [
    [1, 1, 8, 8],
    [41, 1, 48, 8],
    [1, 41, 8, 48],
    [41, 41, 48, 48]
  ];
  if (variant === 1) walls.push([21, 18, 24, 31]);
  else if (variant === 2) walls.push([18, 22, 28, 25]);
  else if (variant === 3) walls.push([30, 16, 33, 28]);
  else walls.push([19, 8, 27, 9]);

  const swamps =
    variant === 0
      ? [[11, 25, 16, 30], [30, 36, 37, 41]]
      : variant === 1
        ? [[12, 10, 36, 15], [26, 28, 35, 35]]
        : variant === 2
          ? [[20, 26, 34, 34]]
          : [[14, 16, 21, 27], [30, 15, 38, 22]];

  const mineralType = HUB_MINERALS[name];
  const mineral = mineralType ? { x: 37, y: 13, mineralType, mineralAmount: 70000, density: 3 } : null;

  return {
    name,
    home,
    controller,
    spawn: home ? [25, 25] : null,
    sources,
    walls,
    swamps,
    mineral
  };
}

function makeGrid5x5(rx, ry) {
  const spec = specFor(rx, ry);
  const g = Array.from({ length: 50 }, () => Array(50).fill("."));

  for (let i = 0; i < 50; i++) {
    g[0][i] = "#";
    g[49][i] = "#";
    g[i][0] = "#";
    g[i][49] = "#";
  }

  const carveRow = (y, spans) => {
    for (const [a, b] of spans) for (let x = a; x <= b; x++) g[y][x] = ".";
  };
  const carveCol = (x, spans) => {
    for (const [a, b] of spans) for (let y = a; y <= b; y++) g[y][x] = ".";
  };

  if (ry < 4) carveRow(0, exitSpansFor(rx, ry + 1, rx, ry));
  if (ry > 0) carveRow(49, exitSpansFor(rx, ry, rx, ry - 1));
  if (rx < 4) carveCol(0, exitSpansFor(rx + 1, ry, rx, ry));
  if (rx > 0) carveCol(49, exitSpansFor(rx, ry, rx - 1, ry));

  const fillRect = (rects, ch) => {
    for (const [x0, y0, x1, y1] of rects) {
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

  return seatController(g.map(r => r.join("")), [
    { type: "controller", x: spec.controller[0], y: spec.controller[1] },
    ...spec.sources.map(([x, y]) => ({ type: "source", x, y })),
    ...(spec.spawn ? [{ type: "spawn", x: spec.spawn[0], y: spec.spawn[1] }] : []),
    ...(spec.mineral ? [{ type: "mineral", ...spec.mineral }] : [])
  ]);
}

function add5x5(sim, opts = {}) {
  const spawnEnergy = opts.spawnEnergy !== undefined ? opts.spawnEnergy : 300;
  const rooms = [];
  for (let rx = 0; rx < 5; rx++) {
    for (let ry = 0; ry < 5; ry++) {
      const spec = specFor(rx, ry);
      const terrain = makeGrid5x5(rx, ry);
      const objects = [
        {
          type: "controller",
          x: spec.controller[0],
          y: spec.controller[1],
          owned: spec.home,
          level: spec.home ? opts.homeLevel || 1 : 0,
          progress: 0
        },
        ...spec.sources.map(([x, y]) => ({
          type: "source",
          x,
          y,
          energy: spec.home ? 3000 : 1500,
          energyCapacity: spec.home ? 3000 : 1500
        }))
      ];
      if (spec.home) {
        objects.push({ type: "spawn", name: "Spawn1", x: spec.spawn[0], y: spec.spawn[1], energy: spawnEnergy });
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

function world5x5Stats() {
  let totalSources = 0;
  let twoSourceRooms = 0;
  const perRoom = {};
  for (let rx = 0; rx < 5; rx++) {
    for (let ry = 0; ry < 5; ry++) {
      const spec = specFor(rx, ry);
      const grid = makeGrid5x5(rx, ry);
      let walls = 0;
      let swamps = 0;
      for (const row of grid) {
        for (const ch of row) {
          if (ch === "#") walls++;
          else if (ch === "~") swamps++;
        }
      }
      totalSources += spec.sources.length;
      if (spec.sources.length >= 2) twoSourceRooms += 1;
      perRoom[spec.name] = {
        sources: spec.sources.length,
        wallPct: Number(((100 * walls) / 2500).toFixed(1)),
        swampPct: Number(((100 * swamps) / 2500).toFixed(1))
      };
    }
  }
  return {
    home: HOME_5X5,
    roomCount: 25,
    twoSourceRooms,
    totalSources,
    maxHarvestEt: totalSources * 10,
    perRoom
  };
}

module.exports = { add5x5, makeGrid5x5, specFor, world5x5Stats, HOME_5X5, MAX_HARVEST_5X5_ET: 380 };

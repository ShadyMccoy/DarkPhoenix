/**
 * Large checkerboard CPU scaling world with ~50% of the map owned (50 or 100+ owned colonies).
 *
 * Presets:
 *   - owned=50  -> 10x10 grid (100 rooms: 50 owned hub colonies [50%], 50 unowned remote rooms [50%])
 *   - owned=100 -> 20x10 grid (200 rooms: 100 owned hub colonies [50%], 100 unowned remote rooms [50%])
 *   - custom width x height checkerboard (or explicit ownedCount)
 *
 * By default (`seeded: true`), each owned colony starts at RCL 5 with a standing spawn, 20 extensions,
 * storage, source containers, and an active 6-creep working crew so CPU profiling and Op CPU Budget
 * reconciliation can run immediately without a 1500-tick pre-bake.
 */
"use strict";

const { seatController } = require("./controllerRock");

const RAW_MINERALS = ["H", "O", "U", "L", "K", "Z", "X"];

function gridForOwned(targetOwned) {
  if (targetOwned === 50) return { width: 10, height: 10 };
  if (targetOwned === 100) return { width: 20, height: 10 };
  const totalRooms = Math.max(4, targetOwned * 2);
  const height = Math.max(2, Math.floor(Math.sqrt(totalRooms)));
  const width = Math.max(2, Math.ceil(totalRooms / height));
  return { width, height };
}

function exitSpansFor(ax, ay, bx, by) {
  const hash = (ax * 7 + ay * 13 + bx * 19 + by * 29) & 3;
  if (hash === 0) return [[12, 20], [30, 38]];
  if (hash === 1) return [[18, 30]];
  if (hash === 2) return [[14, 24]];
  return [[24, 34]];
}

function specForCell(rx, ry, width, height) {
  const name = `W${rx}N${ry}`;
  const isCheckerHub = (rx + ry) % 2 === 0;
  const variant = (rx * 3 + ry * 5) % 4;

  const controller =
    variant === 0 ? [24, 12] : variant === 1 ? [36, 14] : variant === 2 ? [14, 36] : [25, 38];

  const sources = isCheckerHub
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
  if (variant === 1) walls.push([21, 18, 23, 29]);
  else if (variant === 2) walls.push([18, 22, 24, 23]);
  else if (variant === 3) walls.push([30, 16, 32, 26]);
  else walls.push([19, 8, 26, 9]);

  const swamps =
    variant === 0
      ? [[11, 25, 16, 30], [30, 36, 37, 41]]
      : variant === 1
        ? [[12, 10, 28, 13], [27, 29, 34, 34]]
        : variant === 2
          ? [[20, 27, 33, 33]]
          : [[14, 16, 20, 26], [33, 15, 38, 21]];

  const mineralType = RAW_MINERALS[(rx * 5 + ry * 3) % RAW_MINERALS.length];
  const mineral = { x: 38, y: 12, mineralType, mineralAmount: 70000, density: 3 };

  return {
    name,
    rx,
    ry,
    width,
    height,
    isCheckerHub,
    variant,
    controller,
    spawn: [25, 25],
    sources,
    walls,
    swamps,
    mineral
  };
}

function makeRoomTerrain(spec) {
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

  if (spec.ry < spec.height - 1) carveRow(0, exitSpansFor(spec.rx, spec.ry + 1, spec.rx, spec.ry));
  if (spec.ry > 0) carveRow(49, exitSpansFor(spec.rx, spec.ry, spec.rx, spec.ry - 1));
  if (spec.rx < spec.width - 1) carveCol(0, exitSpansFor(spec.rx + 1, spec.ry, spec.rx, spec.ry));
  if (spec.rx > 0) carveCol(49, exitSpansFor(spec.rx, spec.ry, spec.rx - 1, spec.ry));

  for (const [x1, y1, x2, y2] of spec.swamps) {
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        if (x > 0 && x < 49 && y > 0 && y < 49) g[y][x] = "~";
      }
    }
  }
  for (const [x1, y1, x2, y2] of spec.walls) {
    for (let y = y1; y <= y2; y++) {
      for (let x = x1; x <= x2; x++) {
        if (x > 0 && x < 49 && y > 0 && y < 49) g[y][x] = "#";
      }
    }
  }

  const clearAround = (cx, cy, r) => {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x > 0 && x < 49 && y > 0 && y < 49) g[y][x] = ".";
      }
    }
  };

  clearAround(spec.controller[0], spec.controller[1], 3);
  for (const [sx, sy] of spec.sources) clearAround(sx, sy, 2);
  clearAround(spec.spawn[0], spec.spawn[1], 4);
  clearAround(spec.mineral.x, spec.mineral.y, 2);
  seatController(g, spec.controller, spec.spawn);

  return g.map(row => row.join(""));
}

function findFreeNear(terrainRows, blocked, cx, cy, minR, maxR, count) {
  const spots = [];
  for (let r = minR; r <= maxR && spots.length < count; r++) {
    for (let dy = -r; dy <= r && spots.length < count; dy++) {
      for (let dx = -r; dx <= r && spots.length < count; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x < 2 || x > 47 || y < 2 || y > 47) continue;
        if ((dx + dy) % 2 !== 0 && r > 1) continue;
        const key = x * 50 + y;
        if (blocked.has(key)) continue;
        if (terrainRows[y][x] === "#") continue;
        blocked.add(key);
        spots.push([x, y]);
      }
    }
  }
  return spots;
}

function extensionCountForLevel(level) {
  if (level >= 8) return 60;
  if (level === 7) return 50;
  if (level === 6) return 40;
  if (level === 5) return 30;
  if (level === 4) return 20;
  if (level === 3) return 10;
  if (level === 2) return 5;
  return 0;
}

function addEmpireCpuWorld(sim, opts = {}) {
  const targetOwned = opts.ownedCount !== undefined ? opts.ownedCount : 50;
  const dims =
    opts.width && opts.height
      ? { width: opts.width, height: opts.height }
      : gridForOwned(targetOwned);
  const { width, height } = dims;
  const baseLevel = opts.level !== undefined ? opts.level : 5;
  const mixedRcl = Boolean(opts.mixedRcl);
  const seeded = opts.seeded !== undefined ? Boolean(opts.seeded) : true;
  const scouted = opts.scouted !== undefined ? Boolean(opts.scouted) : true;

  const checkerHubs = [];
  const otherCells = [];
  for (let rx = 0; rx < width; rx++) {
    for (let ry = 0; ry < height; ry++) {
      const cell = specForCell(rx, ry, width, height);
      if (cell.isCheckerHub) checkerHubs.push(cell);
      else otherCells.push(cell);
    }
  }

  const orderedCandidates = [...checkerHubs, ...otherCells];
  const desiredOwned = Math.min(orderedCandidates.length, Math.max(1, targetOwned));
  const ownedSet = new Set(orderedCandidates.slice(0, desiredOwned).map(c => c.name));

  const rooms = [];
  const ownedRooms = [];
  const remoteRooms = [];
  const minerals = {};
  let totalSources = 0;
  let totalCreeps = 0;

  sim.memoryData.opsWorld = sim.memoryData.opsWorld || {};
  sim.memoryData.opsRooms = sim.memoryData.opsRooms || {};
  sim.memoryData.creeps = sim.memoryData.creeps || {};

  let ownedIdx = 0;
  for (let rx = 0; rx < width; rx++) {
    for (let ry = 0; ry < height; ry++) {
      const spec = specForCell(rx, ry, width, height);
      const isOwned = ownedSet.has(spec.name);
      const level = isOwned
        ? mixedRcl
          ? [3, 4, 5, 5, 6, 7][ownedIdx % 6]
          : baseLevel
        : 0;
      if (isOwned) ownedIdx++;

      const terrainRows = makeRoomTerrain(spec);
      const ctrlId = `ctrl_${spec.name}`;
      const objects = [
        {
          _id: ctrlId,
          type: "controller",
          x: spec.controller[0],
          y: spec.controller[1],
          owned: isOwned,
          level,
          progress: 0
        }
      ];

      const blocked = new Set([
        spec.controller[0] * 50 + spec.controller[1],
        spec.spawn[0] * 50 + spec.spawn[1],
        spec.mineral.x * 50 + spec.mineral.y
      ]);

      const sourceIds = [];
      spec.sources.forEach(([sx, sy], si) => {
        const sid = `src_${spec.name}_${si}`;
        sourceIds.push({ id: sid, x: sx, y: sy });
        blocked.add(sx * 50 + sy);
        objects.push({
          _id: sid,
          type: "source",
          x: sx,
          y: sy,
          energy: isOwned ? 3000 : 1500,
          energyCapacity: isOwned ? 3000 : 1500
        });
      });
      totalSources += spec.sources.length;

      objects.push({ type: "mineral", ...spec.mineral });
      minerals[spec.mineral.mineralType] = (minerals[spec.mineral.mineralType] || 0) + 1;

      if (isOwned) {
        ownedRooms.push(spec.name);
        const [spx, spy] = spec.spawn;
        objects.push({
          type: "spawn",
          name: ownedRooms.length === 1 ? "Spawn1" : `Spawn_${spec.name}`,
          x: spx,
          y: spy,
          energy: 300
        });

        if (seeded) {
          if (level >= 4) {
            const [stoSpot] = findFreeNear(terrainRows, blocked, spx, spy, 2, 3, 1);
            if (stoSpot) {
              objects.push({
                type: "storage",
                x: stoSpot[0],
                y: stoSpot[1],
                store: { energy: 50000 }
              });
            }
          }

          const extTarget = Math.min(20, extensionCountForLevel(level));
          const extCap = level >= 8 ? 200 : level === 7 ? 100 : 50;
          const extSpots = findFreeNear(terrainRows, blocked, spx, spy, 2, 8, extTarget);
          for (const [ex, ey] of extSpots) {
            objects.push({
              type: "extension",
              x: ex,
              y: ey,
              energy: extCap,
              energyCapacity: extCap
            });
          }

          const containerSpots = [];
          for (const src of sourceIds) {
            const [cSpot] = findFreeNear(terrainRows, blocked, src.x, src.y, 1, 1, 1);
            if (cSpot) {
              containerSpots.push({ src, x: cSpot[0], y: cSpot[1] });
              objects.push({
                type: "container",
                x: cSpot[0],
                y: cSpot[1],
                store: { energy: 1200 }
              });
            }
          }

          // Seed active creeps so steady-state op execution runs from early ticks.
          containerSpots.forEach(({ x, y }, ci) => {
            const cname = `m_${spec.name}_${ci}`;
            objects.push({
              type: "creep",
              name: cname,
              x,
              y,
              body: ["work", "work", "work", "work", "work", "move"],
              energy: 0
            });
            sim.memoryData.creeps[cname] = { opRoom: spec.name };
            totalCreeps++;
          });

          const crewSpots = findFreeNear(terrainRows, blocked, spx, spy, 1, 4, 4);
          const crewDefs = [
            { prefix: "h0", body: ["carry", "carry", "carry", "carry", "carry", "carry", "move", "move", "move"], energy: 150 },
            { prefix: "h1", body: ["carry", "carry", "carry", "carry", "carry", "carry", "move", "move", "move"], energy: 0 },
            { prefix: "f0", body: ["carry", "carry", "carry", "carry", "move", "move"], energy: 100 },
            { prefix: "u0", body: ["work", "work", "work", "work", "carry", "carry", "move", "move", "move"], energy: 100 }
          ];
          crewDefs.forEach((def, di) => {
            const spot = crewSpots[di];
            if (!spot) return;
            const cname = `${def.prefix}_${spec.name}`;
            objects.push({
              type: "creep",
              name: cname,
              x: spot[0],
              y: spot[1],
              body: def.body,
              energy: def.energy
            });
            sim.memoryData.creeps[cname] = { opRoom: spec.name };
            totalCreeps++;
          });
        }
      } else {
        remoteRooms.push(spec.name);
      }

      sim.addRoom(spec.name, terrainRows, objects);
      rooms.push(spec.name);

      if (scouted || isOwned) {
        const obsCtrlId = `ctrl:${ctrlId}`;
        sim.memoryData.opsWorld[obsCtrlId] = {
          kind: "controller",
          room: spec.name,
          x: spec.controller[0],
          y: spec.controller[1],
          spots: 5,
          ...(isOwned ? { owned: true } : {})
        };
        for (const src of sourceIds) {
          sim.memoryData.opsWorld[`src:${src.id}`] = {
            kind: "source",
            room: spec.name,
            x: src.x,
            y: src.y,
            spots: 3,
            controllerNodeId: obsCtrlId,
            energyCapacity: isOwned ? 3000 : 1500
          };
        }
        sim.memoryData.opsRooms[spec.name] = {
          seen: 1,
          mineral: {
            x: spec.mineral.x,
            y: spec.mineral.y,
            type: spec.mineral.mineralType,
            density: spec.mineral.density
          }
        };
      }
    }
  }

  return {
    width,
    height,
    roomCount: rooms.length,
    ownedCount: ownedRooms.length,
    remoteCount: remoteRooms.length,
    ownedRatio: rooms.length > 0 ? ownedRooms.length / rooms.length : 0,
    totalSources,
    totalCreeps,
    minerals,
    rooms,
    ownedRooms,
    remoteRooms
  };
}

module.exports = {
  RAW_MINERALS,
  gridForOwned,
  specForCell,
  makeRoomTerrain,
  addEmpireCpuWorld
};

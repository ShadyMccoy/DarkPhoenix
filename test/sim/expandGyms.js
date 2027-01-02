/**
 * Atomic multi-room expansion & inter-colony coordination micro-gyms.
 *
 * Each case builds a small, self-contained 1-to-4 room cluster in its own isolated FastSim
 * instance (no cross-case GCL/terminal/Memory bleed), runs with zero hardcoded creep memory
 * assumptions, and collects colony-wide Global ΔGCL, CPU-net value, bootstrap milestones,
 * terminal flows/anti-ping-pong telemetry, and territory stats.
 */
"use strict";

const C = require("@screeps/common/lib/constants");
const { FastSim } = require("./fastSim");
const { ROOM_SPECS, makeGrid } = require("./world3x3v2");
const {
  DEFAULT_CPU_PRICE,
  DEFAULT_RCL8_CP_WEIGHT,
  bankEnergyOf,
  ownedRoomsOf,
  colonyBankEnergyOf,
  colonyNonEnergyStockOf,
  resourceCredit,
  splitColonyGcl,
  colonyWeightedGcl,
  colonyNetGcl,
  colonyNetWeightedGcl,
  colonyGclSensitivity,
  colonyWeightedSensitivity
} = require("./profit");

const { lair, keeperSource } = require("./keeperGym");

const EXTENSION_COUNTS = { 1: 0, 2: 5, 3: 10, 4: 20, 5: 30, 6: 40, 7: 50, 8: 60 };
const EXTENSION_SIZE = { 7: 100, 8: 200 };
const SPAWN_COUNTS = { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 2, 8: 3 };
const TOWER_COUNTS = { 1: 0, 2: 0, 3: 1, 4: 1, 5: 2, 6: 2, 7: 3, 8: 6 };
const LAB_OFFSETS_6 = [
  [1, 0],
  [2, 0],
  [1, 2],
  [0, 0],
  [0, 1],
  [0, 2]
];

function staggeredLairs(objects) {
  let due = 1 - C.ENERGY_REGEN_TIME / 4;
  return objects.map(o => (o.type === "keeperLair" ? { ...o, nextSpawnTime: (due += C.ENERGY_REGEN_TIME / 4) } : o));
}

function parseRoomCoord(name) {
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(name);
  if (!m) throw new Error(`Invalid room name: ${name}`);
  const x = m[1] === "W" ? -Number(m[2]) - 1 : Number(m[2]);
  const y = m[3] === "N" ? -Number(m[4]) - 1 : Number(m[4]);
  return { x, y };
}

function formatRoomCoord(x, y) {
  return `${x < 0 ? `W${-x - 1}` : `E${x}`}${y < 0 ? `N${-y - 1}` : `S${y}`}`;
}

/** Build a 50x50 room grid with symmetric exits only toward rooms present in `allRooms`. */
function makeClusterTerrain(roomName, allRooms, opts = {}) {
  const roomSet = new Set(allRooms);
  const { x: rx, y: ry } = parseRoomCoord(roomName);
  const g = Array.from({ length: 50 }, () => Array(50).fill("."));

  for (let i = 0; i < 50; i++) {
    g[0][i] = "#";
    g[49][i] = "#";
    g[i][0] = "#";
    g[i][49] = "#";
  }

  const exitSpan = opts.exitSpan || [20, 30];
  const carveRow = y => {
    for (let x = exitSpan[0]; x <= exitSpan[1]; x++) g[y][x] = ".";
  };
  const carveCol = x => {
    for (let y = exitSpan[0]; y <= exitSpan[1]; y++) g[y][x] = ".";
  };

  if (roomSet.has(formatRoomCoord(rx, ry - 1))) carveRow(0);
  if (roomSet.has(formatRoomCoord(rx, ry + 1))) carveRow(49);
  if (roomSet.has(formatRoomCoord(rx - 1, ry))) carveCol(0);
  if (roomSet.has(formatRoomCoord(rx + 1, ry))) carveCol(49);

  if (opts.swampBelt) {
    for (let y = 16; y <= 34; y++) {
      for (let x = 6; x <= 43; x++) {
        if (g[y][x] === ".") g[y][x] = "~";
      }
    }
  }
  if (opts.verticalSwamp) {
    const [x0, x1] = opts.verticalSwamp;
    for (let y = 1; y <= 48; y++) {
      for (let x = Math.max(1, x0); x <= Math.min(48, x1); x++) {
        if (g[y][x] === ".") g[y][x] = "~";
      }
    }
  }
  if (opts.walls) {
    for (const [x0, y0, x1, y1] of opts.walls) {
      for (let y = Math.max(1, y0); y <= Math.min(48, y1); y++) {
        for (let x = Math.max(1, x0); x <= Math.min(48, x1); x++) {
          g[y][x] = "#";
        }
      }
    }
  }
  return g.map(r => r.join(""));
}

function makeExtensionSpots(count, rcl) {
  const cap = EXTENSION_SIZE[rcl] || 50;
  const spots = [];
  for (let y = 29; y <= 37; y += 2) {
    for (let x = 5; x <= 21; x += 2) spots.push({ x, y });
    for (let x = 29; x <= 45; x += 2) spots.push({ x, y });
  }
  for (let y = 17; y <= 21; y += 2) {
    for (let x = 5; x <= 17; x += 2) spots.push({ x, y });
    for (let x = 33; x <= 45; x += 2) spots.push({ x, y });
  }
  spots.sort((a, b) => Math.abs(a.x - 25) + Math.abs(a.y - 25) - (Math.abs(b.x - 25) + Math.abs(b.y - 25)));
  return spots.slice(0, count).map(s => ({ type: "extension", ...s, level: rcl, energy: cap }));
}

/** Build a clean, ready-to-run owned room at the requested RCL (full spawns, extensions, storage, links, optional terminal). */
function makeOwnedRoomObjects(roomName, cfg = {}) {
  const rcl = cfg.rcl || 1;
  const sources = cfg.sources || [[14, 21], [36, 36]];
  const ctrlPos = cfg.controller || [25, 10];
  const objects = [
    { type: "controller", x: ctrlPos[0], y: ctrlPos[1], owned: true, level: rcl, progress: cfg.progress || 0 },
    ...sources.map(([x, y]) => ({ type: "source", x, y }))
  ];

  const spawnCount = cfg.spawns !== undefined ? cfg.spawns : SPAWN_COUNTS[rcl] || 1;
  const spawnCoords = [[25, 25], [23, 25], [27, 25]];
  for (let i = 0; i < spawnCount; i++) {
    const [sx, sy] = spawnCoords[i];
    objects.push({
      type: "spawn",
      name: `Spawn_${roomName}_${i + 1}`,
      x: sx,
      y: sy,
      energy: cfg.spawnEnergy !== undefined ? cfg.spawnEnergy : 300
    });
  }

  if (cfg.spawnSite) {
    const [sx, sy] = Array.isArray(cfg.spawnSite) ? cfg.spawnSite : [25, 25];
    objects.push({
      type: "constructionSite",
      structureType: "spawn",
      name: `Spawn_${roomName}_1`,
      x: sx,
      y: sy,
      progress: cfg.spawnSiteProgress || 0
    });
  }

  const extCount = cfg.extensions !== undefined ? cfg.extensions : EXTENSION_COUNTS[rcl] || 0;
  if (extCount > 0) objects.push(...makeExtensionSpots(extCount, rcl));

  if ((cfg.storage !== false && rcl >= 4) || cfg.storageEnergy !== undefined) {
    objects.push({ type: "storage", x: 26, y: 26, energy: cfg.storageEnergy || 0 });
  }
  if (cfg.terminal || cfg.terminalEnergy !== undefined) {
    const [tx, ty] = cfg.terminalPos || (cfg.labs ? [31, 26] : [24, 26]);
    objects.push({ type: "terminal", x: tx, y: ty, energy: cfg.terminalEnergy || 0, store: cfg.terminalStore || {} });
  }
  if (cfg.labs) {
    const labCount = typeof cfg.labs === "number" ? cfg.labs : 3;
    for (const [dx, dy] of LAB_OFFSETS_6.slice(0, labCount)) {
      objects.push({ type: "lab", x: 29 + dx, y: 24 + dy });
    }
  }
  if (cfg.links !== false && rcl >= 5) {
    objects.push({ type: "link", x: 25, y: 23, energy: 0 });
    objects.push({ type: "link", x: 23, y: 12, energy: 0 });
  }
  if (cfg.ctrlContainer !== false && rcl >= 3) {
    objects.push({ type: "container", x: 25, y: 12, energy: cfg.ctrlContainerEnergy || 0 });
  }
  if (cfg.towers) {
    const tCount = typeof cfg.towers === "number" ? cfg.towers : TOWER_COUNTS[rcl] || 0;
    for (let i = 0; i < tCount; i++) {
      objects.push({ type: "tower", x: 45, y: 4 + 2 * i, energy: 1000 });
    }
  }
  if (cfg.mineral) {
    objects.push({ type: "mineral", ...cfg.mineral });
  }
  return objects;
}

function makeUnownedRoomObjects(cfg = {}) {
  const sources = cfg.sources || [[14, 22], [36, 34]];
  const ctrlPos = cfg.controller || [25, 10];
  return [
    { type: "controller", x: ctrlPos[0], y: ctrlPos[1], owned: false, level: 0, progress: 0 },
    ...sources.map(([x, y]) => ({ type: "source", x, y, energy: 1500, energyCapacity: 1500 }))
  ];
}

/** Suite 1: Atomic Claim -> Spawn1 -> Handover mechanics (seconds per case). */
const EXPAND_CASES = [
  {
    id: "claim-1hop",
    suite: "expand",
    ticks: 600,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "RCL4 mother claims adjacent 2-src room",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 4, storageEnergy: 20000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeUnownedRoomObjects());
    }
  },
  {
    id: "claim-2hop",
    suite: "expand",
    ticks: 900,
    gclLevel: 30,
    targetRoom: "W1N3",
    motherRooms: ["W1N1"],
    desc: "RCL5 mother claims 2-hop target across swamp room",
    setup: sim => {
      const rooms = ["W1N1", "W1N2", "W1N3"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 5, storageEnergy: 50000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms, { swampBelt: true }), makeUnownedRoomObjects({ sources: [[14, 25]] }));
      sim.addRoom("W1N3", makeClusterTerrain("W1N3", rooms), makeUnownedRoomObjects());
    }
  },
  {
    id: "spawn-place",
    suite: "expand",
    ticks: 200,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "Freshly owned spawnless room places Spawn1 cleanly",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 5, storageEnergy: 40000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 1, spawns: 0, extensions: 0, storage: false, links: false, ctrlContainer: false }));
    }
  },
  {
    id: "boot-early-r3",
    suite: "expand",
    ticks: 2000,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "RCL3 mother (800e) bootstraps child Spawn1 via local harvest",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 3 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 1, spawns: 0, extensions: 0, storage: false, links: false, ctrlContainer: false, spawnSite: [25, 25] }));
    }
  },
  {
    id: "boot-early-r5",
    suite: "expand",
    ticks: 2000,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "RCL5 mother (1800e, 50k stor) bootstraps child Spawn1",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 5, storageEnergy: 50000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 1, spawns: 0, extensions: 0, storage: false, links: false, ctrlContainer: false, spawnSite: [25, 25] }));
    }
  },
  {
    id: "boot-high-r8",
    suite: "expand",
    ticks: 1200,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "RCL8 mother (3sp, 200k stor) power-bootstraps child Spawn1",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 8, storageEnergy: 200000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 1, spawns: 0, extensions: 0, storage: false, links: false, ctrlContainer: false, spawnSite: [25, 25] }));
    }
  },
  {
    id: "boot-multi-3x8",
    suite: "expand",
    ticks: 1200,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1", "W0N1", "W2N2"],
    desc: "3x RCL8 mothers coordinate child Spawn1 bootstrap",
    setup: sim => {
      const rooms = ["W1N1", "W0N1", "W2N2", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 8, storageEnergy: 200000, terminal: true, terminalEnergy: 50000 }));
      sim.addRoom("W0N1", makeClusterTerrain("W0N1", rooms), makeOwnedRoomObjects("W0N1", { rcl: 8, storageEnergy: 200000, terminal: true, terminalEnergy: 50000 }));
      sim.addRoom("W2N2", makeClusterTerrain("W2N2", rooms), makeOwnedRoomObjects("W2N2", { rcl: 8, storageEnergy: 200000, terminal: true, terminalEnergy: 50000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 1, spawns: 0, extensions: 0, storage: false, links: false, ctrlContainer: false, spawnSite: [25, 25] }));
    }
  },
  {
    id: "handover",
    suite: "expand",
    ticks: 1500,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "Fresh Spawn1 child becomes self-sustaining & takes local sources",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 5, storageEnergy: 50000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 1, spawns: 1, extensions: 0, storage: false, links: false, ctrlContainer: false }));
    }
  },
  {
    id: "claim-shed-gcl3",
    suite: "expand",
    ticks: 900,
    gclLevel: 3,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "GCL3 (3/3 full, all 2-src): ops-scores & sheds swampy W2N1 for W1N2",
    setup: sim => {
      const rooms = ["W1N1", "W0N1", "W2N1", "W1N2"];
      sim.addRoom(
        "W1N1",
        makeClusterTerrain("W1N1", rooms),
        makeOwnedRoomObjects("W1N1", { rcl: 4, storageEnergy: 20000 })
      );
      sim.addRoom(
        "W0N1",
        makeClusterTerrain("W0N1", rooms),
        makeOwnedRoomObjects("W0N1", {
          rcl: 1,
          spawns: 0,
          extensions: 0,
          storage: false,
          links: false,
          ctrlContainer: false,
          sources: [[8, 20], [8, 32]],
          controller: [14, 10]
        })
      );
      sim.addRoom(
        "W2N1",
        makeClusterTerrain("W2N1", rooms, { verticalSwamp: [15, 44] }),
        makeOwnedRoomObjects("W2N1", {
          rcl: 1,
          spawns: 0,
          extensions: 0,
          storage: false,
          links: false,
          ctrlContainer: false,
          sources: [[8, 20], [8, 35]],
          controller: [8, 10]
        })
      );
      sim.addRoom(
        "W1N2",
        makeClusterTerrain("W1N2", rooms, { walls: [[1, 24, 42, 24]] }),
        makeUnownedRoomObjects({
          sources: [[20, 42], [30, 42]],
          controller: [10, 8]
        })
      );
    }
  },
  {
    id: "plus1-1x8-3x3",
    suite: "expand",
    ticks: 2000,
    gclLevel: 2,
    motherRooms: ["W1N1"],
    desc: "1x RCL8 in 3x3-v2 at GCL 2 (R+1): single-mother expansion reference",
    setup: sim => add3x3PlusOneWorld(sim, { rcl8Rooms: ["W1N1"] })
  },
  {
    id: "plus1-2x8-3x3",
    suite: "expand",
    ticks: 2000,
    gclLevel: 3,
    motherRooms: ["W1N1", "W0N1"],
    desc: "2x RCL8 in 3x3-v2 at GCL 3 (R+1): coordinate 2 mothers to pump new room",
    setup: sim => add3x3PlusOneWorld(sim, { rcl8Rooms: ["W1N1", "W0N1"] })
  },
  {
    id: "plus1-3x8-3x3",
    suite: "expand",
    ticks: 2000,
    gclLevel: 4,
    motherRooms: ["W1N1", "W0N1", "W1N0"],
    desc: "3x RCL8 in 3x3-v2 at GCL 4 (R+1): coordinate 3 mothers to pump new room",
    setup: sim => add3x3PlusOneWorld(sim, { rcl8Rooms: ["W1N1", "W0N1", "W1N0"] })
  },
  {
    id: "plus1-shed-2x8-3x3",
    suite: "expand",
    ticks: 2000,
    gclLevel: 3,
    motherRooms: ["W1N1", "W0N1"],
    desc: "2x RCL8 + weak 1-src W2N0 at GCL 3: shed W2N0 & coordinate 2x8 pump",
    setup: sim => add3x3PlusOneWorld(sim, { rcl8Rooms: ["W1N1", "W0N1"], extraOwned: { W2N0: { rcl: 1 } } })
  },
  {
    id: "lend-unboosted-r4",
    suite: "expand",
    ticks: 1000,
    gclLevel: 2,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "RCL8 (3sp, 200k, no labs/term) beside spawn-capped 1sp RCL4 (200k)",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 8, storageEnergy: 200000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 4, storageEnergy: 200000 }));
    }
  },
  {
    id: "lend-sk-hunter-r6",
    suite: "expand",
    ticks: 600,
    gclLevel: 2,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    skRoom: "W1N3",
    desc: "RCL8 (3sp, 6 labs, UH/LO) beside 1sp RCL6 (no labs) bordering W1N3 SK",
    setup: sim => {
      const rooms = ["W1N1", "W1N2", "W1N3"];
      sim.addRoom(
        "W1N1",
        makeClusterTerrain("W1N1", rooms),
        makeOwnedRoomObjects("W1N1", {
          rcl: 8,
          storageEnergy: 200000,
          terminal: true,
          terminalEnergy: 20000,
          terminalStore: { UH: 3000, LO: 3000 },
          labs: 6
        })
      );
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 6, storageEnergy: 100000 }));
      sim.addRoom(
        "W1N3",
        makeClusterTerrain("W1N3", rooms),
        staggeredLairs([
          keeperSource(10, 12),
          lair(13, 9),
          keeperSource(38, 25),
          lair(35, 28),
          keeperSource(12, 38),
          lair(15, 35),
          { type: "mineral", x: 25, y: 25, mineralType: "X" },
          { type: "extractor", x: 25, y: 25 },
          lair(28, 22)
        ])
      );
    }
  }
];

/**
 * Seed the realistic 9-room, 14-source `3x3-v2` world with `rcl8Rooms` as full RCL 8 powerhouses
 * (3 spawns, 60 extensions, 250k storage, 80k terminal, core+controller links) and optional `extraOwned`
 * passive RCL 1 claim-mines so `gclLevel = R + 1` leaves exactly 1 claim slot (or 1 after shedding).
 */
function add3x3PlusOneWorld(sim, { rcl8Rooms = ["W1N1"], extraOwned = {}, storageEnergy = 250000, terminalEnergy = 80000 } = {}) {
  const rcl8Set = new Set(rcl8Rooms);
  for (let rx = 0; rx < 3; rx++) {
    for (let ry = 0; ry < 3; ry++) {
      const name = `W${rx}N${ry}`;
      const spec = ROOM_SPECS[name];
      const rows = makeGrid(rx, ry, spec).map(r => r.split(""));
      if (rcl8Set.has(name)) {
        const objs = makeOwnedRoomObjects(name, {
          rcl: 8,
          sources: spec.sources,
          controller: spec.controller,
          storageEnergy,
          terminal: true,
          terminalEnergy,
          links: false
        });
        const [cx, cy] = spec.controller;
        const clx = cx <= 25 ? cx + 2 : cx - 2;
        const cly = cy <= 25 ? cy + 2 : cy - 2;
        objs.push({ type: "link", x: 25, y: 23, energy: 0 });
        objs.push({ type: "link", x: clx, y: cly, energy: 0 });
        for (const o of objs) {
          if (o.type === "controller" || o.type === "source") continue;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const x = o.x + dx;
              const y = o.y + dy;
              if (x >= 2 && x <= 47 && y >= 2 && y <= 47 && rows[y][x] === "#") rows[y][x] = ".";
            }
          }
        }
        if (spec.mineral) objs.push({ type: "mineral", ...spec.mineral });
        sim.addRoom(name, rows.map(r => r.join("")), objs);
      } else if (extraOwned[name]) {
        const cfg = extraOwned[name];
        const objs = [
          { type: "controller", x: spec.controller[0], y: spec.controller[1], owned: true, level: cfg.rcl || 1, progress: 0 },
          ...spec.sources.map(([x, y]) => ({ type: "source", x, y }))
        ];
        if (spec.mineral) objs.push({ type: "mineral", ...spec.mineral });
        sim.addRoom(name, rows.map(r => r.join("")), objs);
      } else {
        const objs = [
          { type: "controller", x: spec.controller[0], y: spec.controller[1], owned: false, level: 0, progress: 0 },
          ...spec.sources.map(([x, y]) => ({ type: "source", x, y, energy: 1500, energyCapacity: 1500 }))
        ];
        if (spec.mineral) objs.push({ type: "mineral", ...spec.mineral });
        sim.addRoom(name, rows.map(r => r.join("")), objs);
      }
    }
  }
}

/** Suite 2: Power-leveling, Terminals, Anti-Ping-Pong & Territory Partitioning. */
const FEED_CASES = [
  {
    id: "feed-preterm",
    suite: "feed",
    ticks: 2000,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "RCL8 mother feeds adjacent RCL3 child past 15 CP/t cap",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 8, storageEnergy: 400000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 3 }));
    }
  },
  {
    id: "term-build",
    suite: "feed",
    ticks: 1500,
    gclLevel: 30,
    targetRoom: "W1N1",
    motherRooms: ["W1N1"],
    desc: "RCL6 room places and builds Terminal on teller diamond",
    setup: sim => {
      const rooms = ["W1N1"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 6, storageEnergy: 100000, terminal: false }));
    }
  },
  {
    id: "term-1to1-d1",
    suite: "feed",
    ticks: 1500,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "RCL8 (500k) beams via Terminal to adjacent RCL6 (10k)",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 8, storageEnergy: 500000, terminal: true, terminalEnergy: 100000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 6, storageEnergy: 10000, terminal: true, terminalEnergy: 0 }));
    }
  },
  {
    id: "term-1to1-d4",
    suite: "feed",
    ticks: 1500,
    gclLevel: 30,
    targetRoom: "W5N1",
    motherRooms: ["W1N1"],
    desc: "RCL8 (500k) beams across dist=4 to RCL6 (10k)",
    setup: sim => {
      const rooms = ["W1N1", "W5N1"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 8, storageEnergy: 500000, terminal: true, terminalEnergy: 100000 }));
      sim.addRoom("W5N1", makeClusterTerrain("W5N1", rooms), makeOwnedRoomObjects("W5N1", { rcl: 6, storageEnergy: 10000, terminal: true, terminalEnergy: 0 }));
    }
  },
  {
    id: "term-3to1",
    suite: "feed",
    ticks: 1500,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1", "W0N1", "W4N2"],
    desc: "3x RCL8 donors (dist 1,2,3) funnel into 1 RCL6 child",
    setup: sim => {
      const rooms = ["W1N1", "W0N1", "W4N2", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 8, storageEnergy: 400000, terminal: true, terminalEnergy: 100000 }));
      sim.addRoom("W0N1", makeClusterTerrain("W0N1", rooms), makeOwnedRoomObjects("W0N1", { rcl: 8, storageEnergy: 400000, terminal: true, terminalEnergy: 100000 }));
      sim.addRoom("W4N2", makeClusterTerrain("W4N2", rooms), makeOwnedRoomObjects("W4N2", { rcl: 8, storageEnergy: 400000, terminal: true, terminalEnergy: 100000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 6, storageEnergy: 10000, terminal: true, terminalEnergy: 0 }));
    }
  },
  {
    id: "term-nopong",
    suite: "feed",
    ticks: 1000,
    gclLevel: 30,
    targetRoom: "W1N2",
    motherRooms: ["W1N1", "W1N2"],
    desc: "Near-equal RCL6 pair (200k vs 215k) sends zero energy",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 6, storageEnergy: 200000, terminal: true, terminalEnergy: 50000 }));
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeOwnedRoomObjects("W1N2", { rcl: 6, storageEnergy: 215000, terminal: true, terminalEnergy: 50000 }));
    }
  },
  {
    id: "territory-split",
    suite: "feed",
    ticks: 2000,
    gclLevel: 30,
    targetRoom: "W2N1",
    motherRooms: ["W1N1", "W3N1"],
    desc: "2x RCL5 rooms share border 2-src & 1-src remotes cleanly",
    setup: sim => {
      const rooms = ["W1N1", "W2N1", "W3N1", "W2N2"];
      sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 5, storageEnergy: 50000 }));
      sim.addRoom("W3N1", makeClusterTerrain("W3N1", rooms), makeOwnedRoomObjects("W3N1", { rcl: 5, storageEnergy: 50000 }));
      sim.addRoom("W2N1", makeClusterTerrain("W2N1", rooms), makeUnownedRoomObjects({ sources: [[10, 25], [40, 25]] }));
      sim.addRoom("W2N2", makeClusterTerrain("W2N2", rooms), makeUnownedRoomObjects({ sources: [[25, 35]] }));
    }
  },
  {
    id: "rcl5-aid-by-r7",
    suite: "feed",
    ticks: 2000,
    gclLevel: 2,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "Adjacent RCL7 (250k, no terminal) aids near-RCL6 1-src RCL5 (85%, 5k)",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom(
        "W1N1",
        makeClusterTerrain("W1N1", rooms),
        makeOwnedRoomObjects("W1N1", { rcl: 7, storageEnergy: 250000, towers: true })
      );
      sim.addRoom(
        "W1N2",
        makeClusterTerrain("W1N2", rooms),
        makeOwnedRoomObjects("W1N2", {
          rcl: 5,
          progress: Math.round(C.CONTROLLER_LEVELS[5] * 0.85),
          storageEnergy: 5000,
          sources: [[14, 21]],
          towers: true
        })
      );
    }
  },
  {
    id: "rcl5-aid-by-r6",
    suite: "feed",
    ticks: 2000,
    gclLevel: 2,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "Adjacent RCL6 (180k, no terminal) aids near-RCL6 1-src RCL5 (85%, 5k)",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom(
        "W1N1",
        makeClusterTerrain("W1N1", rooms),
        makeOwnedRoomObjects("W1N1", { rcl: 6, storageEnergy: 180000, towers: true })
      );
      sim.addRoom(
        "W1N2",
        makeClusterTerrain("W1N2", rooms),
        makeOwnedRoomObjects("W1N2", {
          rcl: 5,
          progress: Math.round(C.CONTROLLER_LEVELS[5] * 0.85),
          storageEnergy: 5000,
          sources: [[14, 21]],
          towers: true
        })
      );
    }
  },
  {
    id: "rcl5-aid-by-r5",
    suite: "feed",
    ticks: 2000,
    gclLevel: 2,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "Rich 2-src RCL5 (150k) aids poor near-RCL6 1-src RCL5 (85%, 5k)",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom(
        "W1N1",
        makeClusterTerrain("W1N1", rooms),
        makeOwnedRoomObjects("W1N1", { rcl: 5, storageEnergy: 150000, towers: true })
      );
      sim.addRoom(
        "W1N2",
        makeClusterTerrain("W1N2", rooms),
        makeOwnedRoomObjects("W1N2", {
          rcl: 5,
          progress: Math.round(C.CONTROLLER_LEVELS[5] * 0.85),
          storageEnergy: 5000,
          sources: [[14, 21]],
          towers: true
        })
      );
    }
  },
  {
    id: "rcl4-aid-by-r6",
    suite: "feed",
    ticks: 2000,
    gclLevel: 2,
    targetRoom: "W1N2",
    motherRooms: ["W1N1"],
    desc: "Adjacent RCL6 (180k, no terminal) aids near-RCL5 1-src RCL4 (85%, 5k)",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      sim.addRoom(
        "W1N1",
        makeClusterTerrain("W1N1", rooms),
        makeOwnedRoomObjects("W1N1", { rcl: 6, storageEnergy: 180000, towers: true })
      );
      sim.addRoom(
        "W1N2",
        makeClusterTerrain("W1N2", rooms),
        makeOwnedRoomObjects("W1N2", {
          rcl: 4,
          progress: Math.round(C.CONTROLLER_LEVELS[4] * 0.85),
          storageEnergy: 5000,
          sources: [[14, 21]],
          towers: true
        })
      );
    }
  },
  {
    id: "rcl5-nopong",
    suite: "feed",
    ticks: 1500,
    gclLevel: 2,
    targetRoom: "W1N2",
    motherRooms: ["W1N1", "W1N2"],
    desc: "Near-equal 2-src RCL5 pair (60k vs 70k, both 20%) sends zero energy",
    setup: sim => {
      const rooms = ["W1N1", "W1N2"];
      const progress = Math.round(C.CONTROLLER_LEVELS[5] * 0.2);
      sim.addRoom(
        "W1N1",
        makeClusterTerrain("W1N1", rooms),
        makeOwnedRoomObjects("W1N1", { rcl: 5, progress, storageEnergy: 60000, towers: true })
      );
      sim.addRoom(
        "W1N2",
        makeClusterTerrain("W1N2", rooms),
        makeOwnedRoomObjects("W1N2", { rcl: 5, progress, storageEnergy: 70000, towers: true })
      );
    }
  },
  {
    id: "rcl5-2hop-r8",
    suite: "feed",
    ticks: 2000,
    gclLevel: 2,
    targetRoom: "W1N3",
    motherRooms: ["W1N1"],
    desc: "RCL8 (350k, no terminal) 2 hops away aids near-RCL6 1-src RCL5 (85%, 5k)",
    setup: sim => {
      const rooms = ["W1N1", "W1N2", "W1N3"];
      sim.addRoom(
        "W1N1",
        makeClusterTerrain("W1N1", rooms),
        makeOwnedRoomObjects("W1N1", { rcl: 8, storageEnergy: 350000, towers: true })
      );
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeUnownedRoomObjects({ sources: [] }));
      sim.addRoom(
        "W1N3",
        makeClusterTerrain("W1N3", rooms),
        makeOwnedRoomObjects("W1N3", {
          rcl: 5,
          progress: Math.round(C.CONTROLLER_LEVELS[5] * 0.85),
          storageEnergy: 5000,
          sources: [[14, 21]],
          towers: true
        })
      );
    }
  },
  {
    id: "haul-vs-term-d2",
    suite: "feed",
    ticks: 1000,
    gclLevel: 2,
    targetRoom: "W1N3",
    motherRooms: ["W1N1"],
    desc: "RCL6 (180k/50k, term) at d=2 from climbing RCL6 (85%, 5k/0, term): shipShare(2) vs haul",
    setup: sim => {
      const rooms = ["W1N1", "W1N2", "W1N3"];
      sim.addRoom(
        "W1N1",
        makeClusterTerrain("W1N1", rooms),
        makeOwnedRoomObjects("W1N1", { rcl: 6, storageEnergy: 180000, terminal: true, terminalEnergy: 50000 })
      );
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeUnownedRoomObjects({ sources: [] }));
      sim.addRoom(
        "W1N3",
        makeClusterTerrain("W1N3", rooms),
        makeOwnedRoomObjects("W1N3", {
          rcl: 6,
          progress: Math.round(C.CONTROLLER_LEVELS[6] * 0.85),
          storageEnergy: 5000,
          terminal: true,
          terminalEnergy: 0
        })
      );
    }
  },
  {
    id: "haul-full-term-d2",
    suite: "feed",
    ticks: 1000,
    gclLevel: 2,
    targetRoom: "W1N3",
    motherRooms: ["W1N1"],
    desc: "RCL6 (180k/50k, term) at d=2 from climbing RCL6 (85%, 5k, full term H:300k): haul fallback",
    setup: sim => {
      const rooms = ["W1N1", "W1N2", "W1N3"];
      sim.addRoom(
        "W1N1",
        makeClusterTerrain("W1N1", rooms),
        makeOwnedRoomObjects("W1N1", { rcl: 6, storageEnergy: 180000, terminal: true, terminalEnergy: 50000 })
      );
      sim.addRoom("W1N2", makeClusterTerrain("W1N2", rooms), makeUnownedRoomObjects({ sources: [] }));
      sim.addRoom(
        "W1N3",
        makeClusterTerrain("W1N3", rooms),
        makeOwnedRoomObjects("W1N3", {
          rcl: 6,
          progress: Math.round(C.CONTROLLER_LEVELS[6] * 0.85),
          storageEnergy: 5000,
          terminal: true,
          terminalEnergy: 0,
          terminalStore: { H: C.TERMINAL_CAPACITY }
        })
      );
    }
  }
];

const ALL_CASES = [...EXPAND_CASES, ...FEED_CASES];

function findCase(id) {
  return ALL_CASES.find(c => c.id === id) || null;
}

/** Run one multi-room cluster gym case in an isolated FastSim and return rich telemetry. */
function runClusterCase(
  caseSpec,
  { botFile, ticks, cpuPrice = DEFAULT_CPU_PRICE, rcl8CpWeight = caseSpec.rcl8CpWeight ?? DEFAULT_RCL8_CP_WEIGHT } = {}
) {
  const runTicks = ticks !== undefined ? ticks : caseSpec.ticks;
  const sim = new FastSim({
    botFile,
    gclLevel: caseSpec.gclLevel || 30,
    logConsole: false,
    audit: true
  });
  caseSpec.setup(sim);

  const rooms = Object.keys(sim.rooms);
  let activeTarget = caseSpec.targetRoom || null;
  const ownedStartNames = ownedRoomsOf(sim.roomObjects)
    .map(r => r.room)
    .sort();
  const ownedStartSet = new Set(ownedStartNames);
  const gclStart = (sim.users.bot && sim.users.bot.gcl) || 0;
  const bankStart = colonyBankEnergyOf(sim.roomObjects);
  const stockStart = colonyNonEnergyStockOf(sim.roomObjects);
  const donorRooms = (caseSpec.motherRooms || []).filter(r => r !== activeTarget);
  const donorBankStart =
    donorRooms.length > 0 ? donorRooms.reduce((s, r) => s + bankEnergyOf(sim.roomObjects, r), 0) : null;
  const targetBankStart = activeTarget ? bankEnergyOf(sim.roomObjects, activeTarget) : null;
  const targetCtrlStart = activeTarget
    ? Object.values(sim.roomObjects).find(o => o && o.room === activeTarget && o.type === "controller")
    : null;
  const targetRclStart = targetCtrlStart ? targetCtrlStart.level || 0 : 0;

  const terminalFlows = {};
  const seenPairs = new Set();
  let reverseSends = 0;
  let terminalSends = 0;
  let terminalEnergySends = 0;
  let terminalSentEnergy = 0;
  let terminalTax = 0;

  sim.onTerminalSend = ev => {
    terminalSends += 1;
    terminalTax += ev.cost || 0;
    if (ev.resourceType === "energy") {
      terminalEnergySends += 1;
      terminalSentEnergy += ev.amount || 0;
    }
    const fwd = `${ev.from}->${ev.to}`;
    const rev = `${ev.to}->${ev.from}`;
    terminalFlows[fwd] = (terminalFlows[fwd] || 0) + (ev.amount || 0);
    if (seenPairs.has(rev)) reverseSends += 1;
    seenPairs.add(fwd);
  };

  const haulFlows = {};
  const seenHaulPairs = new Set();
  let reverseHaul = 0;
  let haulDrops = 0;
  let haulSentEnergy = 0;
  const landHaulRe = /^haul:spawn:([WE]\d+[NS]\d+)->(?:bank|spawn):([WE]\d+[NS]\d+)$/;

  sim.onCreepAction = (creep, action, delta) => {
    if ((action !== "transfer" && action !== "drop") || !(delta < 0)) return;
    const job = ((sim.memoryData.creeps || {})[creep.name] || {}).job || "";
    const m = landHaulRe.exec(job);
    if (!m || m[1] === m[2] || creep.room !== m[2]) return;
    const delivered = -delta;
    haulDrops += 1;
    haulSentEnergy += delivered;
    const fwd = `${m[1]}->${m[2]}`;
    const rev = `${m[2]}->${m[1]}`;
    haulFlows[fwd] = (haulFlows[fwd] || 0) + delivered;
    if (seenHaulPairs.has(rev)) reverseHaul += 1;
    seenHaulPairs.add(fwd);
  };

  let tClaimed = null;
  let tUnclaimed = null;
  let tSpawnSite = null;
  let tSpawnBuilt = null;
  let tChildOwnCreep = null;
  let tTargetLevelUp = null;
  let claimerSpawns = 0;
  let reserverSpawns = 0;
  let huntersSpawned = 0;
  let skKills = 0;
  let donorSpawnBusySum = 0;
  let donorSpawnTicks = 0;
  let targetSpawnBusySum = 0;
  let targetSpawnTicks = 0;
  const skRoom = caseSpec.skRoom || null;
  const donorSet = new Set(donorRooms);
  const seenSpawned = new Set();
  const lentIds = new Set();
  const lentBoostedIds = new Set();
  const lentHunterIds = new Set();

  const t0 = Date.now();
  let wallMsTotal = 0;

  for (let i = 1; i <= runTicks; i++) {
    const keepersBefore = skRoom
      ? Object.values(sim.roomObjects)
          .filter(o => o && o.room === skRoom && o.type === "creep" && o.user === "3")
          .map(o => o._id)
      : null;
    const res = sim.tick();
    wallMsTotal += (res && res.wallMs) || 0;
    if (keepersBefore) {
      for (const kid of keepersBefore) {
        if (!sim.roomObjects[kid]) skKills += 1;
      }
    }

    let dBusy = 0;
    let dTotal = 0;
    let tBusy = 0;
    let tTotal = 0;
    for (const id in sim.roomObjects) {
      const o = sim.roomObjects[id];
      if (!o) continue;
      if (o.type === "spawn") {
        if (donorSet.has(o.room)) {
          dTotal += 1;
          if (o.spawning) dBusy += 1;
        }
        if (activeTarget && o.room === activeTarget) {
          tTotal += 1;
          if (o.spawning) tBusy += 1;
        }
      }
      if (o.type === "creep") {
        const mem = (sim.memoryData.creeps || {})[o.name] || {};
        const job = mem.job || "";
        if (mem.lendTo) {
          lentIds.add(o._id);
          const hasBoost = Array.isArray(o.body) && o.body.some(p => Boolean(p.boost));
          if (mem.lendCompound || hasBoost) lentBoostedIds.add(o._id);
          if (
            mem.lendKind === "hunt" ||
            job.startsWith("hunt:") ||
            (Array.isArray(o.body) && o.body.some(p => p.type === "attack" || p.type === "heal"))
          ) {
            lentHunterIds.add(o._id);
          }
        }
        if (o.spawning && !seenSpawned.has(o._id)) {
          seenSpawned.add(o._id);
          if (job.startsWith("hunt:")) huntersSpawned += 1;
          if (Array.isArray(o.body) && o.body.some(p => p.type === "claim")) {
            if (job.startsWith("reserve:")) reserverSpawns += 1;
            else claimerSpawns += 1;
          }
        }
      }
      if (tUnclaimed === null && o.type === "controller" && ownedStartSet.has(o.room) && o.user !== "bot") {
        tUnclaimed = i;
      }
      if (!activeTarget && o.type === "controller" && o.user === "bot" && !ownedStartSet.has(o.room)) {
        activeTarget = o.room;
      }
      if (activeTarget && o.room === activeTarget) {
        if (tClaimed === null && o.type === "controller" && o.user === "bot") tClaimed = i;
        if (
          tTargetLevelUp === null &&
          targetRclStart >= 1 &&
          o.type === "controller" &&
          o.user === "bot" &&
          (o.level || 0) > targetRclStart
        ) {
          tTargetLevelUp = i;
        }
        if (tSpawnSite === null && ((o.type === "constructionSite" && o.structureType === "spawn") || o.type === "spawn")) {
          tSpawnSite = i;
        }
        if (tSpawnBuilt === null && o.type === "spawn") tSpawnBuilt = i;
        if (tChildOwnCreep === null && o.type === "spawn" && o.spawning) tChildOwnCreep = i;
      }
    }
    if (dTotal > 0) {
      donorSpawnBusySum += dBusy / dTotal;
      donorSpawnTicks += 1;
    }
    if (tTotal > 0) {
      targetSpawnBusySum += tBusy / tTotal;
      targetSpawnTicks += 1;
    }
  }

  const elapsedMs = Date.now() - t0;
  const gclEnd = (sim.users.bot && sim.users.bot.gcl) || 0;
  const gclDelta = gclEnd - gclStart;
  const intentCpu = sim.intentCpuTotal || 0;
  const bankEnd = colonyBankEnergyOf(sim.roomObjects);
  const stockEnd = colonyNonEnergyStockOf(sim.roomObjects);
  const mineralCredit = resourceCredit(stockStart, stockEnd);
  const bankDelta = bankEnd - bankStart;
  const donorBankEnd =
    donorRooms.length > 0 ? donorRooms.reduce((s, r) => s + bankEnergyOf(sim.roomObjects, r), 0) : null;
  const targetBankEnd = activeTarget ? bankEnergyOf(sim.roomObjects, activeTarget) : null;

  let harvested = 0;
  let built = 0;
  let rot = 0;
  let rclCpRaw = 0;
  for (const r of rooms) {
    const a = sim.getEnergyAudit(r);
    harvested += a.harvested || 0;
    built += a.built || 0;
    rot += a.pileDecay || 0;
    rclCpRaw += a.upgraded || 0;
  }

  const netGcl = colonyNetGcl({ gclDelta, built, mineralCredit, bankDelta, intentCpu, cpuPrice });
  const sens = colonyGclSensitivity({ gclDelta, built, mineralCredit, bankDelta, intentCpu, ticks: runTicks });
  const { subRcl8Cp, rcl8Cp } = splitColonyGcl({ gclDelta, rclCpDelta: rclCpRaw });
  const weightedGcl = colonyWeightedGcl({ gclDelta, rclCpDelta: subRcl8Cp, rcl8CpWeight });
  const netWeightedGcl = colonyNetWeightedGcl({
    gclDelta,
    rclCpDelta: subRcl8Cp,
    rcl8CpWeight,
    built,
    mineralCredit,
    bankDelta,
    intentCpu,
    cpuPrice
  });
  const weightedSens = colonyWeightedSensitivity({
    gclDelta,
    rclCpDelta: subRcl8Cp,
    rcl8CpWeight,
    built,
    mineralCredit,
    bankDelta,
    intentCpu,
    ticks: runTicks
  });

  const ownedEnd = ownedRoomsOf(sim.roomObjects);
  const ownedRoomNamesEnd = ownedEnd.map(r => r.room).sort();
  const ownedEndSet = new Set(ownedRoomNamesEnd);
  const shedRooms = ownedStartNames.filter(r => !ownedEndSet.has(r));
  const newlyClaimedRooms = ownedRoomNamesEnd.filter(r => !ownedStartSet.has(r));
  if (!activeTarget && newlyClaimedRooms.length > 0) activeTarget = newlyClaimedRooms[0];

  const targetAudit = activeTarget ? sim.getEnergyAudit(activeTarget) : {};
  const skAudit = skRoom ? sim.getEnergyAudit(skRoom) : {};
  const targetMeta = activeTarget ? ownedEnd.find(r => r.room === activeTarget) || null : null;
  const targetCtrlEnd = activeTarget
    ? Object.values(sim.roomObjects).find(o => o && o.room === activeTarget && o.type === "controller")
    : null;
  const targetSources = activeTarget
    ? Object.values(sim.roomObjects).filter(o => o && o.room === activeTarget && o.type === "source").length
    : 0;
  const denom = Math.max(1, runTicks);
  const lentCreeps = lentIds.size;
  const lentBoosted = lentBoostedIds.size;

  return {
    id: caseSpec.id,
    suite: caseSpec.suite,
    desc: caseSpec.desc,
    ticks: runTicks,
    elapsedMs,
    gclDelta,
    gclPerTick: Number((gclDelta / denom).toFixed(2)),
    rclCpDelta: subRcl8Cp,
    rclCpPerTick: Number((subRcl8Cp / denom).toFixed(2)),
    rcl8CpDelta: rcl8Cp,
    rcl8CpPerTick: Number((rcl8Cp / denom).toFixed(2)),
    rcl8CpWeight,
    weightedGcl: Math.round(weightedGcl),
    weightedGclPerTick: Number((weightedGcl / denom).toFixed(2)),
    intentCpu: Number(intentCpu.toFixed(1)),
    intentCpuPerTick: Number((intentCpu / denom).toFixed(2)),
    netGcl: Math.round(netGcl),
    netGclPerTick: Number((netGcl / denom).toFixed(2)),
    netWeightedGcl: Math.round(netWeightedGcl),
    netWeightedGclPerTick: Number((netWeightedGcl / denom).toFixed(2)),
    byCpuPrice: sens.perTick,
    byCpuPriceWeighted: weightedSens.perTick,
    harvestEt: Number((harvested / denom).toFixed(2)),
    builtTotal: Math.round(built),
    rotEt: Number((rot / denom).toFixed(2)),
    wallMsPerTick: Number((wallMsTotal / denom).toFixed(2)),
    bankStart,
    bankEnd,
    bufDelta: bankEnd - bankStart,
    donorRooms,
    donorBankStart,
    donorBankEnd,
    targetBankStart,
    targetBankEnd,
    ownedRoomsStart: ownedStartNames,
    ownedRoomsEnd: ownedEnd.length,
    ownedRoomNamesEnd,
    newlyClaimedRooms,
    shedRooms,
    tUnclaimed,
    totalSpawnsEnd: ownedEnd.reduce((s, r) => s + r.spawns, 0),
    terminalsEnd: ownedEnd.filter(r => r.hasTerminal).length,
    rclsEnd: ownedEnd.map(r => `${r.room}:R${r.level}`).join(","),
    targetRoom: activeTarget,
    targetSources,
    claimed: Boolean(targetMeta),
    tClaimed,
    tTargetLevelUp,
    tSpawnSite,
    tSpawnBuilt,
    tChildOwnCreep,
    targetRclStart,
    targetRclEnd: targetMeta ? targetMeta.level : 0,
    targetRclProgEnd: targetCtrlEnd ? targetCtrlEnd.progress || 0 : 0,
    targetSpawnsEnd: targetMeta ? targetMeta.spawns : 0,
    targetHasTerminal: targetMeta ? targetMeta.hasTerminal : false,
    targetHarvestEt: Number(((targetAudit.harvested || 0) / denom).toFixed(2)),
    targetBuilt: Math.round(targetAudit.built || 0),
    targetUpgraded: Math.round(targetAudit.upgraded || 0),
    targetUpPerTick: Number(((targetAudit.upgraded || 0) / denom).toFixed(2)),
    donorSpawnBusyPct: donorSpawnTicks > 0 ? Number(((100 * donorSpawnBusySum) / donorSpawnTicks).toFixed(1)) : null,
    targetSpawnBusyPct: targetSpawnTicks > 0 ? Number(((100 * targetSpawnBusySum) / targetSpawnTicks).toFixed(1)) : null,
    lentCreeps,
    lentUnboosted: lentCreeps - lentBoosted,
    lentBoosted,
    lentHunters: lentHunterIds.size,
    huntersSpawned,
    skRoom,
    skKills,
    skHarvestEt: Number(((skAudit.harvested || 0) / denom).toFixed(2)),
    claimerSpawns,
    reserverSpawns,
    terminalSends,
    terminalEnergySends,
    terminalSentEnergy,
    terminalAvgEnergySend: terminalEnergySends > 0 ? Math.round(terminalSentEnergy / terminalEnergySends) : 0,
    terminalTax,
    reverseSends,
    terminalFlows,
    haulDrops,
    haulSentEnergy,
    reverseHaul,
    haulFlows,
    errors: sim.errors.length
  };
}

module.exports = {
  EXPAND_CASES,
  FEED_CASES,
  ALL_CASES,
  findCase,
  add3x3PlusOneWorld,
  makeClusterTerrain,
  makeOwnedRoomObjects,
  makeUnownedRoomObjects,
  runClusterCase
};

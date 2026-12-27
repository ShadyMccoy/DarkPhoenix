/**
 * Atomic multi-room expansion & inter-colony coordination micro-gyms.
 *
 * Each case builds a small, self-contained 1-to-4 room cluster in its own isolated FastSim
 * instance (no cross-case GCL/terminal/Memory bleed), runs with zero hardcoded creep memory
 * assumptions, and collects colony-wide Global ΔGCL, CPU-net value, bootstrap milestones,
 * terminal flows/anti-ping-pong telemetry, and territory stats.
 */
"use strict";

const { FastSim } = require("./fastSim");
const {
  DEFAULT_CPU_PRICE,
  ownedRoomsOf,
  colonyBankEnergyOf,
  colonyNonEnergyStockOf,
  resourceCredit,
  colonyNetGcl,
  colonyGclSensitivity
} = require("./profit");

const EXTENSION_COUNTS = { 1: 0, 2: 5, 3: 10, 4: 20, 5: 30, 6: 40, 7: 50, 8: 60 };
const EXTENSION_SIZE = { 7: 100, 8: 200 };
const SPAWN_COUNTS = { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 2, 8: 3 };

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
    objects.push({ type: "terminal", x: 24, y: 26, energy: cfg.terminalEnergy || 0, store: cfg.terminalStore || {} });
  }
  if (cfg.links !== false && rcl >= 5) {
    objects.push({ type: "link", x: 25, y: 23, energy: 0 });
    objects.push({ type: "link", x: 23, y: 12, energy: 0 });
  }
  if (cfg.ctrlContainer !== false && rcl >= 3) {
    objects.push({ type: "container", x: 25, y: 12, energy: cfg.ctrlContainerEnergy || 0 });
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
  }
];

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
  }
];

const ALL_CASES = [...EXPAND_CASES, ...FEED_CASES];

function findCase(id) {
  return ALL_CASES.find(c => c.id === id) || null;
}

/** Run one multi-room cluster gym case in an isolated FastSim and return rich telemetry. */
function runClusterCase(caseSpec, { botFile, ticks, cpuPrice = DEFAULT_CPU_PRICE } = {}) {
  const runTicks = ticks !== undefined ? ticks : caseSpec.ticks;
  const sim = new FastSim({
    botFile,
    gclLevel: caseSpec.gclLevel || 30,
    logConsole: false,
    audit: true
  });
  caseSpec.setup(sim);

  const rooms = Object.keys(sim.rooms);
  const targetRoom = caseSpec.targetRoom;
  const ownedStartNames = ownedRoomsOf(sim.roomObjects)
    .map(r => r.room)
    .sort();
  const ownedStartSet = new Set(ownedStartNames);
  const gclStart = (sim.users.bot && sim.users.bot.gcl) || 0;
  const bankStart = colonyBankEnergyOf(sim.roomObjects);
  const stockStart = colonyNonEnergyStockOf(sim.roomObjects);

  const terminalFlows = {};
  const seenPairs = new Set();
  let reverseSends = 0;
  let terminalSends = 0;
  let terminalSentEnergy = 0;
  let terminalTax = 0;

  sim.onTerminalSend = ev => {
    terminalSends += 1;
    terminalTax += ev.cost || 0;
    if (ev.resourceType === "energy") terminalSentEnergy += ev.amount || 0;
    const fwd = `${ev.from}->${ev.to}`;
    const rev = `${ev.to}->${ev.from}`;
    terminalFlows[fwd] = (terminalFlows[fwd] || 0) + (ev.amount || 0);
    if (seenPairs.has(rev)) reverseSends += 1;
    seenPairs.add(fwd);
  };

  let tClaimed = null;
  let tUnclaimed = null;
  let tSpawnSite = null;
  let tSpawnBuilt = null;
  let tChildOwnCreep = null;
  let claimerSpawns = 0;
  const seenSpawned = new Set();

  const t0 = Date.now();
  let wallMsTotal = 0;

  for (let i = 1; i <= runTicks; i++) {
    const res = sim.tick();
    wallMsTotal += (res && res.wallMs) || 0;

    for (const id in sim.roomObjects) {
      const o = sim.roomObjects[id];
      if (!o) continue;
      if (o.type === "creep" && o.spawning && !seenSpawned.has(o._id)) {
        seenSpawned.add(o._id);
        if (Array.isArray(o.body) && o.body.some(p => p.type === "claim")) claimerSpawns += 1;
      }
      if (tUnclaimed === null && o.type === "controller" && ownedStartSet.has(o.room) && o.user !== "bot") {
        tUnclaimed = i;
      }
      if (targetRoom && o.room === targetRoom) {
        if (tClaimed === null && o.type === "controller" && o.user === "bot") tClaimed = i;
        if (tSpawnSite === null && ((o.type === "constructionSite" && o.structureType === "spawn") || o.type === "spawn")) {
          tSpawnSite = i;
        }
        if (tSpawnBuilt === null && o.type === "spawn") tSpawnBuilt = i;
        if (tChildOwnCreep === null && o.type === "spawn" && o.spawning) tChildOwnCreep = i;
      }
    }
  }

  const elapsedMs = Date.now() - t0;
  const gclEnd = (sim.users.bot && sim.users.bot.gcl) || 0;
  const gclDelta = gclEnd - gclStart;
  const intentCpu = sim.intentCpuTotal || 0;
  const bankEnd = colonyBankEnergyOf(sim.roomObjects);
  const stockEnd = colonyNonEnergyStockOf(sim.roomObjects);
  const mineralCredit = resourceCredit(stockStart, stockEnd);
  const netGcl = colonyNetGcl({ gclDelta, mineralCredit, intentCpu, cpuPrice });
  const sens = colonyGclSensitivity({ gclDelta, mineralCredit, intentCpu, ticks: runTicks });

  let harvested = 0;
  let built = 0;
  let rot = 0;
  for (const r of rooms) {
    const a = sim.getEnergyAudit(r);
    harvested += a.harvested || 0;
    built += a.built || 0;
    rot += a.pileDecay || 0;
  }

  const targetAudit = targetRoom ? sim.getEnergyAudit(targetRoom) : {};
  const ownedEnd = ownedRoomsOf(sim.roomObjects);
  const ownedRoomNamesEnd = ownedEnd.map(r => r.room).sort();
  const ownedEndSet = new Set(ownedRoomNamesEnd);
  const shedRooms = ownedStartNames.filter(r => !ownedEndSet.has(r));
  const targetMeta = ownedEnd.find(r => r.room === targetRoom) || null;
  const denom = Math.max(1, runTicks);

  return {
    id: caseSpec.id,
    suite: caseSpec.suite,
    desc: caseSpec.desc,
    ticks: runTicks,
    elapsedMs,
    gclDelta,
    gclPerTick: Number((gclDelta / denom).toFixed(2)),
    intentCpu: Number(intentCpu.toFixed(1)),
    intentCpuPerTick: Number((intentCpu / denom).toFixed(2)),
    netGcl: Math.round(netGcl),
    netGclPerTick: Number((netGcl / denom).toFixed(2)),
    byCpuPrice: sens.perTick,
    harvestEt: Number((harvested / denom).toFixed(2)),
    builtTotal: Math.round(built),
    rotEt: Number((rot / denom).toFixed(2)),
    wallMsPerTick: Number((wallMsTotal / denom).toFixed(2)),
    bankStart,
    bankEnd,
    bufDelta: bankEnd - bankStart,
    ownedRoomsStart: ownedStartNames,
    ownedRoomsEnd: ownedEnd.length,
    ownedRoomNamesEnd,
    shedRooms,
    tUnclaimed,
    totalSpawnsEnd: ownedEnd.reduce((s, r) => s + r.spawns, 0),
    terminalsEnd: ownedEnd.filter(r => r.hasTerminal).length,
    rclsEnd: ownedEnd.map(r => `${r.room}:R${r.level}`).join(","),
    claimed: Boolean(targetMeta),
    tClaimed,
    tSpawnSite,
    tSpawnBuilt,
    tChildOwnCreep,
    targetRclEnd: targetMeta ? targetMeta.level : 0,
    targetSpawnsEnd: targetMeta ? targetMeta.spawns : 0,
    targetHasTerminal: targetMeta ? targetMeta.hasTerminal : false,
    targetHarvestEt: Number(((targetAudit.harvested || 0) / denom).toFixed(2)),
    targetBuilt: Math.round(targetAudit.built || 0),
    targetUpgraded: Math.round(targetAudit.upgraded || 0),
    claimerSpawns,
    terminalSends,
    terminalSentEnergy,
    terminalTax,
    reverseSends,
    terminalFlows,
    errors: sim.errors.length
  };
}

module.exports = {
  EXPAND_CASES,
  FEED_CASES,
  ALL_CASES,
  findCase,
  makeClusterTerrain,
  makeOwnedRoomObjects,
  makeUnownedRoomObjects,
  runClusterCase
};

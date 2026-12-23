/**
 * scripts/repro-relay-tiebreak.js — Minimal, fast repro for the
 * `computeBestRelaySpot` tie-break quirk on an open west border.
 *
 * Root cause isolated:
 *   `planner.ts` picks the room entry tile via
 *   `new RoomPosition(destN.x, destN.y, room).findClosestByRange(FIND_EXIT_LEFT)`.
 *   On an open west border every tile (0, 1..47) ties on Chebyshev range (35)
 *   to `destN=(35,12)`, so `findClosestByRange` returns the first border tile
 *   `(0, 1)`. `computeBestRelaySpot` then scores tiles against `(0, 1)` and
 *   picks the corner `(2, 2)` instead of the corridor `(2, 12)`.
 *
 * Usage:
 *   node scripts/repro-relay-tiebreak.js [botFile] [ticks]
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");

const BOT_FILE = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const TICKS = Number(process.argv[3] || 120);

const openTerrain = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
const euclid = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

function run() {
  const t0 = Date.now();
  const homeObjs = [
    { type: "controller", x: 35, y: 12, owned: true, level: 5, progress: 0 },
    { type: "link", x: 33, y: 12 }, // controllerLink
    { type: "spawn", name: "Spawn1", x: 35, y: 25, energy: 300 },
    { type: "storage", x: 35, y: 23, energy: 2000 },
    { type: "source", x: 31, y: 25 },
    { type: "container", x: 32, y: 25, energy: 2000 }
  ];
  let placed = 0;
  for (let r = 2; r <= 8 && placed < 30; r++) {
    for (let x = 35 - r; x <= 35 + r && placed < 30; x++) {
      for (let y = 25 - r; y <= 25 + r && placed < 30; y++) {
        if (Math.max(Math.abs(x - 35), Math.abs(y - 25)) !== r || (x + y) % 2 !== 0) continue;
        if (x <= 1 || x >= 48 || y <= 1 || y >= 48) continue;
        if (homeObjs.some(o => o.x === x && o.y === y)) continue;
        homeObjs.push({ type: "extension", x, y, energy: 50 });
        placed++;
      }
    }
  }
  const remoteSources = [
    { x: 42, y: 10 },
    { x: 42, y: 18 }
  ];
  const remoteObjs = [
    { type: "controller", x: 25, y: 25, owned: false, level: 0, progress: 0 },
    { type: "source", x: 42, y: 10 },
    { type: "container", x: 43, y: 10, energy: 1000 },
    { type: "source", x: 42, y: 18 },
    { type: "container", x: 43, y: 18, energy: 1000 }
  ];

  const sim = new FastSim({ botFile: BOT_FILE, logConsole: false, audit: true });
  sim.addRoom("W1N1", openTerrain, homeObjs);
  sim.addRoom("W2N1", openTerrain, remoteObjs);
  sim.run(TICKS);
  const elapsedMs = Date.now() - t0;

  // Read planned link site from [ops] line and/or actual construction sites.
  const opsLines = sim.consoleLines.filter(l => l.startsWith("[ops]"));
  const lastOps = opsLines[opsLines.length - 1] || "";
  const m = lastOps.match(/site:\s*link@\((\d+),(\d+)\)\s*score=([\d.-]+)/);
  const site = m
    ? { x: Number(m[1]), y: Number(m[2]), score: Number(m[3]) }
    : Object.values(sim.roomObjects)
        .filter(o => o.type === "constructionSite" && o.structureType === "link" && o.room === "W1N1")
        .map(o => ({ x: o.x, y: o.y, score: NaN }))[0] || null;

  const destLink = { x: 33, y: 12 };
  const ideal = { x: 2, y: 12 };
  const bogusExit = { x: 0, y: 1 };
  const corridorExit = { x: 0, y: 12 };

  // Estimate combined Chebyshev walk distance from both W2N1 sources to relay via west exit (x=49 in W2N1 == x=0 in W1N1).
  const totalLegDist = spot =>
    remoteSources.reduce((acc, s) => {
      const exitY = Math.max(1, Math.min(48, Math.round((s.y + spot.y) / 2)));
      return acc + cheb(s.x, s.y, 49, exitY) + 1 + cheb(0, exitY, spot.x, spot.y);
    }, 0);

  console.log(`\n=== Relay Tie-Break Min-Repro (${path.basename(BOT_FILE)}, ${TICKS}t, ${elapsedMs}ms) ===`);
  if (!site) {
    console.log("[MISS] No relay link site chosen.");
    if (lastOps) console.log(`   ${lastOps}`);
    return;
  }

  const distToIdeal = cheb(site.x, site.y, ideal.x, ideal.y);
  const offCorridorY = Math.abs(site.y - ideal.y);
  const status = offCorridorY <= 2 ? "OK   " : "QUIRK";
  const actualWalk = totalLegDist(site);
  const idealWalk = totalLegDist(ideal);

  console.log(
    `[${status}] chosen=link@(${site.x},${site.y}) score=${Number.isNaN(site.score) ? "n/a" : site.score.toFixed(2)} | ` +
      `ideal=(${ideal.x},${ideal.y}) | offY=${offCorridorY} chebFromIdeal=${distToIdeal}`
  );
  console.log(
    `   toDestLink: cheb=${cheb(site.x, site.y, destLink.x, destLink.y)} euclid=${euclid(site.x, site.y, destLink.x, destLink.y).toFixed(2)} ` +
      `(ideal: cheb=${cheb(ideal.x, ideal.y, destLink.x, destLink.y)} euclid=${euclid(ideal.x, ideal.y, destLink.x, destLink.y).toFixed(2)})`
  );
  console.log(
    `   toBogusExit(0,1)=${euclid(site.x, site.y, bogusExit.x, bogusExit.y).toFixed(2)} vs ` +
      `toCorridorExit(0,12)=${euclid(site.x, site.y, corridorExit.x, corridorExit.y).toFixed(2)}`
  );
  console.log(
    `   estHaulDist(2 srcs, 1-way): chosen=${actualWalk}t vs ideal=${idealWalk}t (delta=${actualWalk - idealWalk >= 0 ? "+" : ""}${actualWalk - idealWalk}t)`
  );
  if (lastOps) console.log(`   ops: ${lastOps}`);
}

run();

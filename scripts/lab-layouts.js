#!/usr/bin/env node
/**
 * The bot's own base layout in every captured real room: how many labs fit, how
 * far they sit from the bank, and what they cost the extensions.
 *
 *   node scripts/lab-layouts.js [--map W2N6] [--src other/src]
 *
 * Map letters: S spawn, B bank, K core link, t teller's post, T terminal, L lab,
 * p lab tender's posts, e extension, s source, C controller, - lab walkway.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");

const ROOT = path.resolve(__dirname, "..");
const ROOMS = path.join(ROOT, "test/fixtures/real-rooms");
const option = name => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function loadPlacement(src = path.join(ROOT, "src")) {
  const entry = ["placement", "labSite"].filter(f => fs.existsSync(path.resolve(src, `ops/${f}.ts`)))
    .map(f => `export * from "./${f}";`).join("\n");
  const { outputFiles } = buildSync({
    stdin: { contents: entry, resolveDir: path.resolve(src, "ops") }, bundle: true, platform: "node", format: "cjs", write: false
  });
  const loaded = { exports: {} };
  new Function("module", "exports", "require", outputFiles[0].text)(loaded, loaded.exports, require);
  const { computeRoomPlacement, computeLabSite } = loaded.exports;
  return graph => {
    const placement = computeRoomPlacement(graph);
    const t0 = Game.cpu.getUsed();
    const labSite = computeLabSite ? computeLabSite(graph, placement) : null;
    const labs = { labSite, labs: labSite ? labSite.labs : [], labCpu: Game.cpu.getUsed() - t0 };
    return { ...placement, ...labs, terminal: labSite ? labSite.terminal : placement.terminal };
  };
}

/** The open spot closest to the room's sources and controller; `slack` walls allowed near it. */
function spawnSpot(terrain, points, slack = 4) {
  const wall = (x, y) => terrain[y][x] === "#";
  let best = null;
  for (let x = 6; x < 44; x++) {
    for (let y = 6; y < 44; y++) {
      let walls = 0;
      for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) if (wall(x + i, y + j)) walls++;
      const walks = points.map(p => range(p, { x, y }));
      if (walls > slack || Math.min(...walks) < 5) continue;
      const score = walks.reduce((a, b) => a + b, 0) + walls;
      if (!best || score < best.score) best = { x, y, score };
    }
  }
  return best || (slack < 40 ? spawnSpot(terrain, points, slack + 8) : null);
}

function realRooms() {
  return fs.readdirSync(ROOMS).filter(f => f.endsWith(".json")).map(f => JSON.parse(fs.readFileSync(path.join(ROOMS, f))))
    .filter(r => r.objects.some(o => o.type === "controller"));
}

function layout(place, { room, shard, terrain, objects }, standing = {}) {
  Object.assign(global, require("@screeps/common/lib/constants"), { TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2 });
  const sources = objects.filter(o => o.type === "source");
  const controller = objects.find(o => o.type === "controller");
  const spawn = standing.spawn || spawnSpot(terrain, [...sources, controller]);
  const at = (x, y) => (x < 0 || y < 0 || x > 49 || y > 49 ? "#" : terrain[y][x]);
  global.Game = {
    cpu: { getUsed: () => Number(process.hrtime.bigint()) / 1e6 },
    map: { getRoomTerrain: () => ({ get: (x, y) => ({ "#": 1, "~": 2 })[at(x, y)] || 0 }) }
  };
  const roomName = `${shard}-${room}-${layout.calls = (layout.calls || 0) + 1}`;
  const obstacles = (standing.obstacles || []).map(t => t.x * 50 + t.y);
  const placement = place({
    roomName,
    spawnNode: { id: "spawn", room: roomName, ...spawn, stores: standing.stores || [], link: standing.link },
    controllerNode: { id: "ctrl", room: roomName, x: controller.x, y: controller.y },
    sourceNodes: sources.map((s, i) => ({ id: `s${i}`, room: roomName, x: s.x, y: s.y })),
    occupiedPositions: new Set([...sources.map(s => s.x * 50 + s.y), ...obstacles]),
    obstaclePositions: new Set(obstacles),
    containerPositions: new Set(),
    labPositions: standing.labs,
    terminalPosition: standing.terminal
  });
  delete global.Game;
  return { placement, spawn, sources, controller };
}

/** Walk from the bank to each of the first 60 extensions, averaged. */
const extensionWalk = p => {
  const walks = [];
  for (const sac of p.sacs) for (const e of sac.extensions) walks.push(sac.path.findIndex(t => range(t, e) <= 1) + 1);
  const first = walks.slice(0, 60);
  return first.length ? first.reduce((a, b) => a + b, 0) / first.length : NaN;
};

function draw(terrain, { placement: p, spawn, sources, controller }) {
  const grid = terrain.map(r => [...r].map(c => (c === "." ? " " : c === "#" ? "█" : c)));
  const put = (c, ...tiles) => tiles.forEach(t => t && (grid[t.y][t.x] = c));
  if (p.labSite) put("-", ...p.labSite.access);
  put("e", ...p.extensions.slice(0, 60));
  put("S", spawn, ...p.spawns);
  put("s", ...sources);
  put("C", controller);
  put("B", p.storage); put("K", p.spawnLink); put("t", p.tellerPost); put("T", p.terminal);
  if (p.labSite) { put("L", ...p.labs); put("p", ...p.labSite.posts); }
  const all = [spawn, p.storage, p.terminal, ...p.extensions.slice(0, 60), ...(p.labs || [])].filter(Boolean);
  const [x0, x1, y0, y1] = [Math.min(...all.map(t => t.x)), Math.max(...all.map(t => t.x)), Math.min(...all.map(t => t.y)), Math.max(...all.map(t => t.y))];
  return grid.slice(Math.max(0, y0 - 2), y1 + 3).map(r => r.slice(Math.max(0, x0 - 2), x1 + 3).join("")).join("\n");
}

module.exports = { loadPlacement, realRooms, layout, draw, spawnSpot, range };

if (require.main === module) {
  const place = loadPlacement();
  const other = option("--src") && loadPlacement(option("--src"));
  const wanted = option("--map");
  for (const room of realRooms()) {
    if (wanted && wanted !== "all" && !wanted.split(",").includes(room.room)) continue;
    const made = layout(place, room);
    const p = made.placement;
    const was = other && layout(other, room).placement;
    const away = p.terminal ? range(p.terminal, p.storage) : 0;
    const kind = !p.labs.length ? "none" : p.tellerPost && range(p.terminal, p.tellerPost) === 1 ? "core" : "detached";
    console.log(
      `${room.shard}-${room.room}`.padEnd(15), `labs ${String(p.labs.length).padStart(2)} ${kind.padEnd(8)}`, `bank->terminal ${away}`,
      `ext ${p.extensions.length}${was ? ` (was ${was.extensions.length})` : ""}`,
      `walk ${extensionWalk(p).toFixed(1)}${was ? ` (was ${extensionWalk(was).toFixed(1)})` : ""}`,
      `spawns ${p.spawns.length}${was ? `/${was.spawns.length}` : ""}`, `cpu ${p.computeCpu.toFixed(0)}ms${was ? ` (was ${was.computeCpu.toFixed(0)})` : ""}`
    );
    if (wanted) console.log(draw(room.terrain, made), "\n");
  }
}

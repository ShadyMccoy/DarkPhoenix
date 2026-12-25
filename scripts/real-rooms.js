/**
 * Run a bot from a cold start in captured real rooms and report where the energy went, per tick.
 *
 *   npm run build:ops && node scripts/real-rooms.js [bot.js] [ticks]     default dist/ops-main.js, 4000
 *
 * Four homes, each alone at RCL4 with 20 full extensions among its captured neighbours.
 * One draw each: small changes can swing a room a lot.
 */
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");
const { FastSim } = require("../test/sim/fastSim");

const ROOT = path.resolve(__dirname, "..");
const HOMES = { W43N23: "shard1", W1N4: "shard3", W3N5: "shard3", W2N6: "shard3" };
const NEIGHBOURS = {
  shard1: ["W42N22", "W42N23", "W42N24", "W43N22", "W43N23", "W43N24", "W44N22", "W44N23"],
  shard3: ["W1N4", "W1N5", "W1N6", "W2N4", "W2N5", "W2N6", "W3N4", "W3N5", "W3N6"]
};
const LEVEL = 4;
const EXTENSIONS = 20;

const reach = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** The bot's own extension layout, so the room starts as the bot would have built it. */
function placementModule() {
  const { outputFiles } = buildSync({
    entryPoints: [path.join(ROOT, "src/ops/placement.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false
  });
  const loaded = { exports: {} };
  new Function("module", "exports", "require", outputFiles[0].text)(loaded, loaded.exports, require);
  return loaded.exports;
}

/** The open spot closest to the room's sources and controller. */
function spawnSpot(terrain, points) {
  const wall = (x, y) => x < 1 || y < 1 || x > 48 || y > 48 || terrain[y][x] === "#";
  let best = null;
  for (let x = 6; x < 44; x++) {
    for (let y = 6; y < 44; y++) {
      let walls = 0;
      for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) if (wall(x + i, y + j)) walls++;
      const walks = points.map(p => reach(p, { x, y }));
      if (walls > 4 || Math.min(...walks) < 5) continue;
      const score = walks.reduce((a, b) => a + b, 0) + walls;
      if (!best || score < best.score) best = { x, y, score };
    }
  }
  return best;
}

function furnish(room, terrain, points) {
  const spawn = spawnSpot(terrain, points);
  const controller = points.find(p => p.type === "controller");
  const sources = points.filter(p => p.type === "source");
  const at = (x, y) => (x < 0 || y < 0 || x > 49 || y > 49 ? "#" : terrain[y][x]);
  Object.assign(global, require("@screeps/common/lib/constants"), { TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2 });
  global.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x, y) => ({ "#": 1, "~": 2 }[at(x, y)] || 0) }) }
  };
  const { extensions } = placementModule().computeRoomPlacement({
    roomName: room,
    spawnNode: { id: "spawn", x: spawn.x, y: spawn.y, stores: [] },
    controllerNode: { id: "ctrl", x: controller.x, y: controller.y },
    sourceNodes: sources.map((s, i) => ({ id: `s${i}`, room, x: s.x, y: s.y })),
    occupiedPositions: new Set(sources.map(s => s.x * 50 + s.y)),
    containerPositions: new Set()
  });
  delete global.Game;
  if (extensions.length < EXTENSIONS) throw new Error(`${room} fits only ${extensions.length} extensions`);
  return [
    { type: "spawn", name: `S${room}`, x: spawn.x, y: spawn.y, energy: 300 },
    ...extensions.slice(0, EXTENSIONS).map(e => ({ type: "extension", x: e.x, y: e.y, energy: 50 }))
  ];
}

function runHome(botFile, home, ticks) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const rooms = NEIGHBOURS[HOMES[home]];
  for (const room of rooms) {
    const file = path.join(ROOT, `test/fixtures/real-rooms/${HOMES[home]}-${room}.json`);
    const { terrain, objects } = JSON.parse(fs.readFileSync(file));
    const owned = room === home;
    const points = objects
      .filter(o => o.type === "source" || o.type === "controller")
      .map(o => (o.type === "controller" ? { ...o, owned, level: owned ? LEVEL : 0, progress: 0 } : { ...o }));
    sim.addRoom(room, terrain, owned ? [...points, ...furnish(room, terrain, points)] : points);
  }
  sim.resetAudit();
  for (let i = 0; i < ticks; i++) sim.tick();
  const sum = key => rooms.reduce((n, room) => n + (sim.getEnergyAudit(room)[key] || 0), 0) / ticks;
  const [upgraded, built] = [sum("upgraded"), sum("built")];
  return {
    room: home,
    mined: sum("harvested"),
    progress: upgraded + built,
    upgraded,
    built,
    bodies: sum("spawnedTotal"),
    rot: sum("pileDecay"),
    errors: sim.errors.length
  };
}

function runAll(bot, ticks) {
  const one = home =>
    new Promise((ok, fail) =>
      execFile("node", [__filename, bot, String(ticks), home], (err, out) =>
        err ? fail(err) : ok(JSON.parse(out.trim().split("\n").pop()))
      )
    );
  return Promise.all(Object.keys(HOMES).map(one));
}

const [bot = path.join(ROOT, "dist/ops-main.js"), ticks = "4000", home] = process.argv.slice(2);
if (home) {
  console.log(JSON.stringify(runHome(path.resolve(bot), home, +ticks)));
} else {
  runAll(path.resolve(bot), +ticks)
    .then(rows => {
      const round = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "number" ? +v.toFixed(1) : v]));
      console.table(rows.map(round));
    })
    .catch(e => {
      console.error(e);
      process.exit(1);
    });
}

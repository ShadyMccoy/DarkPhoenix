/**
 * How many upgraders a room's layout can seat, and what they do to the way in. No simulation: terrain and the bot's own
 * placement in, one line per captured room out.
 *
 *   node scripts/upgrade-seats.js [W1N4,W2N6]
 *
 *   seats   tiles within 3 of the controller that touch its link or container
 *   bank    of the tiles within 3 of the controller, those that touch the storage: they need no hauler
 *   trip@n  ticks from the storage to the controller's link and back with the n seats nearest the spawn taken; "shut" when
 *           no way is left
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { buildSync } = require("esbuild");

const ROOT = path.resolve(__dirname, "..");
const ROOMS = path.join(ROOT, "test/fixtures/real-rooms");
const REACH = 3;
const CROWDS = [0, 2, 4, 6, 8];
const EXTENSIONS = 50;

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const key = p => p.x * 50 + p.y;
const around = (p, r) => {
  const out = [];
  for (let x = p.x - r; x <= p.x + r; x++)
    for (let y = p.y - r; y <= p.y + r; y++) if (x > 0 && y > 0 && x < 49 && y < 49 && range(p, { x, y }) > 0) out.push({ x, y });
  return out;
};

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

/** The room as the bot would have built it: its spawn spot, and its layout around that. */
function layout(placement, fixture) {
  const { room, terrain, objects } = fixture;
  const cell = (x, y) => (x < 0 || y < 0 || x > 49 || y > 49 ? "#" : terrain[y][x]);
  Object.assign(global, require("@screeps/common/lib/constants"), { TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2 });
  global.Game = {
    cpu: { getUsed: () => 0 },
    map: { getRoomTerrain: () => ({ get: (x, y) => ({ "#": 1, "~": 2 }[cell(x, y)] || 0) }) }
  };
  const controller = objects.find(o => o.type === "controller");
  const sources = objects.filter(o => o.type === "source");
  if (!controller || !sources.length) return null;
  const spawn = placement.planSpawnSpot(room, [...sources, controller]);
  if (!spawn) return null;
  const plan = placement.computeRoomPlacement({
    roomName: room,
    spawnNode: { id: "spawn", x: spawn.x, y: spawn.y, stores: [] },
    controllerNode: { id: "ctrl", x: controller.x, y: controller.y },
    sourceNodes: sources.map((s, i) => ({ id: `s${i}`, room, x: s.x, y: s.y })),
    occupiedPositions: new Set(sources.map(key)),
    containerPositions: new Set()
  });
  return { room, cell, controller, sources, spawn, plan };
}

function survey({ room, cell, controller, sources, spawn, plan }) {
  const { storage, controllerLink, controllerContainer, spawnLink, terminal } = plan;
  const solid = new Set(
    [controller, spawn, ...sources, storage, controllerLink, spawnLink, terminal, ...plan.extensions.slice(0, EXTENSIONS)]
      .filter(Boolean)
      .map(key)
  );
  const open = p => cell(p.x, p.y) !== "#" && !solid.has(key(p));
  const walk = (starts, taken) => {
    const dist = new Map(starts.map(p => [key(p), 0]));
    for (let i = 0, queue = [...starts]; i < queue.length; i++)
      for (const n of around(queue[i], 1))
        if (open(n) && !taken.has(key(n)) && !dist.has(key(n))) {
          dist.set(key(n), dist.get(key(queue[i])) + 1);
          queue.push(n);
        }
    return dist;
  };
  const near = around(controller, REACH).filter(open);
  const feeds = [controllerLink, controllerContainer].filter(Boolean);
  const fromSpawn = walk(around(spawn, 1).filter(open), new Set());
  const seats = near
    .filter(p => feeds.some(f => range(p, f) <= 1) && fromSpawn.has(key(p)))
    .sort((a, b) => fromSpawn.get(key(a)) - fromSpawn.get(key(b)));
  const trip = crowd => {
    if (!storage || !controllerLink) return null;
    const taken = new Set(seats.slice(0, crowd).map(key));
    const free = p => open(p) && !taken.has(key(p));
    const dist = walk(around(storage, 1).filter(free), taken);
    const ends = around(controllerLink, 1).filter(p => dist.has(key(p)));
    return ends.length ? 2 * Math.min(...ends.map(p => dist.get(key(p)))) + 2 : Infinity;
  };
  return {
    room,
    toCtrl: range(spawn, controller),
    bankToCtrl: storage ? range(storage, controller) : NaN,
    seats: seats.length,
    bank: storage ? near.filter(p => range(p, storage) <= 1).length : 0,
    shared: Boolean(controllerLink && range(controllerLink, spawn) <= 3),
    trips: CROWDS.map(n => (n <= seats.length ? trip(n) : null))
  };
}

module.exports = { placementModule, layout, survey };

if (require.main === module) {
  const only = process.argv[2] && process.argv[2].split(",");
  const placement = placementModule();
  const rows = [];
  for (const file of fs.readdirSync(ROOMS).filter(f => f.endsWith(".json"))) {
    const fixture = JSON.parse(fs.readFileSync(path.join(ROOMS, file)));
    if (only && !only.includes(fixture.room)) continue;
    const found = layout(placement, fixture);
    if (found) rows.push(survey(found));
  }
  const cells = r => [
    r.room.padEnd(8),
    String(r.toCtrl).padStart(10),
    String(r.bankToCtrl).padStart(9),
    String(r.seats).padStart(5),
    String(r.bank).padStart(4),
    (r.shared ? "yes" : "").padStart(6),
    ...r.trips.map(t => (t === null ? "-" : t === Infinity ? "shut" : String(t)).padStart(6))
  ];
  console.log(["room    ", "spawn-ctrl", "bank-ctrl", "seats", "bank", "shared", ...CROWDS.map(n => `trip@${n}`)].join(" "));
  for (const r of rows.sort((a, b) => a.toCtrl - b.toCtrl)) console.log(cells(r).join(" "));
}

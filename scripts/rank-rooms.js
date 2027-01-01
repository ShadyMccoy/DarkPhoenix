#!/usr/bin/env node
/**
 * Rank the rooms near a player's own by what each would earn as a level 8 base, by the bot's own planner.
 *
 *   npm run rank:rooms                              the owner of SCREEPS_TOKEN, shard0, rooms up to 2 away
 *   npm run rank:rooms -- --player NAME --shard shard1 --near 3 --top 15
 *   npm run rank:rooms -- --saved                   the rooms as read last time, without asking the server
 *
 * alone: energy per tick with all other own rooms given up. adds: only what they do not get already.
 * Rank: the mean of the two. Reads only. Terrain never changes, so it is asked for once and kept in records/.
 * With SCREEPS_TOKEN the sources mined now come from the bot's Memory; without it, only those in own rooms count.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { execFile } = require("child_process");
require("../test/register-esbuild");
const constants = require("@screeps/common/lib/constants");
Object.assign(global, constants);
const { catches, near, rankRooms } = require("../src/ops/roomRank");
const { effectiveWorth } = require("../src/ops/trade");
const { creditWorth, median } = require("../src/ops/worth");
const { MINERAL_DENSITY } = constants;

const API = "https://screeps.com/api/";
const SIDE_BY_SIDE = 6;
/** Rooms this far from a candidate may still hold sources for it. */
const AROUND = 2;
const INVADER = "2";
const token = process.env.SCREEPS_TOKEN;

const option = (name, fallback) => {
  const i = process.argv.indexOf("--" + name);
  return i < 0 ? fallback : process.argv[i + 1];
};
const SHARD = option("shard", process.env.SCREEPS_SHARD || "shard0");
const NEAR = Number(option("near", 2));
const TOP = Number(option("top", 25));
const FILE = path.join(__dirname, "..", "records", `rooms-${SHARD}.json`);
const sleep = ms => new Promise(ok => setTimeout(ok, ms));

/** curl, because Node's own fetch does not go through the proxy of a cloud session. The token goes in by stdin. */
function ask(endpoint, secret) {
  return new Promise((ok, no) => {
    const args = ["-sS", "-m", "60", "-w", "\n%{http_code}", "-K", "-", API + endpoint];
    const child = execFile("curl", args, { maxBuffer: 1 << 28 }, (err, out) => {
      if (err) return no(new Error(`${endpoint}: ${err.message}`));
      const cut = out.lastIndexOf("\n");
      ok({ code: Number(out.slice(cut + 1)), text: out.slice(0, cut) });
    });
    child.stdin.end(secret ? `header = "X-Token: ${token}"\n` : "");
  });
}

async function get(endpoint, secret = false) {
  for (let tries = 0; tries < 5; tries++) {
    const { code, text } = await ask(endpoint, secret);
    if (code === 429) {
      await sleep(5000 * (tries + 1));
      continue;
    }
    const reply = code === 200 ? JSON.parse(text) : {};
    if (reply.ok !== 1) throw new Error(`${endpoint}: HTTP ${code} ${text.slice(0, 120)}`);
    return reply;
  }
  throw new Error(`${endpoint}: the server keeps saying to slow down`);
}

async function each(list, work) {
  const queue = [...list];
  await Promise.all(
    Array.from({ length: SIDE_BY_SIDE }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    })
  );
}

function within(rooms, far) {
  const found = new Set();
  const name = (x, y) => `${x < 0 ? `W${-x - 1}` : `E${x}`}${y < 0 ? `N${-y - 1}` : `S${y}`}`;
  for (const room of rooms) {
    const [, h, a, v, b] = /^([WE])(\d+)([NS])(\d+)$/.exec(room);
    const x = h === "W" ? -a - 1 : +a;
    const y = v === "N" ? -b - 1 : +b;
    for (let dx = -far; dx <= far; dx++) for (let dy = -far; dy <= far; dy++) found.add(name(x + dx, y + dy));
  }
  return [...found];
}

function landOf(terrain, objects, me) {
  const of = type => objects.filter(o => o.type === type);
  const spot = o => o && { x: o.x, y: o.y };
  const [controller] = of("controller");
  const [mineral] = of("mineral");
  const holder = controller && (controller.user || (controller.reservation && controller.reservation.user));
  return {
    terrain,
    owner: !holder || holder === INVADER ? undefined : controller.user === me ? "us" : holder === me ? undefined : "them",
    controller: spot(controller),
    sources: of("source").map(s => ({ id: s._id, x: s.x, y: s.y })),
    lairs: of("keeperLair").length,
    mineral: mineral && { ...spot(mineral), type: mineral.mineralType, amount: MINERAL_DENSITY[mineral.density] },
    spawn: spot(of("spawn").find(s => s.user === me))
  };
}

/** The usual prices as the bot reads them, for those with a token; others get the fixed worths. */
async function readPrices(resources) {
  const prices = {};
  if (token) {
    await each(["energy", ...resources], async resource => {
      const { stats = [] } = await get(`game/market/stats?resourceType=${resource}&shard=${SHARD}`, true);
      prices[resource] = median(stats.map(day => day.avgPrice));
    });
  }
  return { usual: resource => prices[resource] ?? null, bids: () => [] };
}

async function readWorld() {
  const player = option("player", undefined);
  if (!player && !token) throw new Error("name a player with --player, or set SCREEPS_TOKEN");
  const me = player ? (await get(`user/find?username=${encodeURIComponent(player)}`)).user._id : (await get("auth/me", true))._id;
  const ours = (await get(`user/rooms?id=${me}`)).shards[SHARD] || [];
  if (ours.length === 0) throw new Error(`no rooms on ${SHARD}`);
  const known = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")).world : {};
  const world = {};
  await each(within(ours, NEAR + AROUND), async room => {
    const terrain = known[room]
      ? known[room].terrain
      : ((await get(`game/room-terrain?room=${room}&shard=${SHARD}&encoded=1`)).terrain[0] || {}).terrain;
    if (!terrain) return;
    world[room] = landOf(terrain, (await get(`game/room-objects?room=${room}&shard=${SHARD}`)).objects, me);
  });
  const minerals = Object.values(world).flatMap(land => land.mineral || []);
  const prices = await readPrices(new Set(minerals.map(m => m.type)));
  if (creditWorth(prices) !== null) {
    for (const mineral of minerals) mineral.worth = effectiveWorth(mineral.type, prices);
  }
  let caught = {};
  if (token && !player) {
    const { data } = await get(`user/memory?shard=${SHARD}`, true);
    const text = data && data.startsWith("gz:") ? zlib.gunzipSync(Buffer.from(data.slice(3), "base64")).toString() : data;
    caught = catches((text && JSON.parse(text).opsPlans) || {}, ours);
  }
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ at: new Date().toISOString(), ours, caught, world }));
  return { ours, caught, world };
}

function show(rows) {
  const cell = (v, n) => String(v).padStart(n);
  console.log("rank  room    score  alone   adds    ore  sources  spawns   cpu  claim from    keeper rooms");
  rows.forEach((r, i) => {
    if (i >= TOP) return;
    const nums = [r.score, r.alone, r.adds, r.ore].map(n => cell(n.toFixed(1), 7)).join("");
    const load = cell(Math.round(r.spawnLoad * 100) + "%", 8);
    const claim = (r.ours ? "" : r.claim ? `${r.claim.from} ${r.claim.walk}` : "no way").padEnd(12);
    const name = (r.room + (r.ours ? "*" : "")).padEnd(6);
    console.log(`${cell(i + 1, 4)}  ${name}${nums}${cell(r.sources, 9)}${load}${cell(r.cpu.toFixed(1), 6)}  ${claim}  ${r.keepers.join(" ")}`);
  });
  console.log("claim from: the nearest own room a claimer can walk from, and how far.");
  console.log("* ours. Energy per tick after all crews but the upgraders. ore, sources, spawns, cpu, keeper rooms: of `alone`.");
}

async function main() {
  const { ours, caught, world } = process.argv.includes("--saved") ? JSON.parse(fs.readFileSync(FILE, "utf8")) : await readWorld();
  const names = Object.keys(world).filter(n => ours.some(o => near(o, n) <= NEAR));
  show(rankRooms(world, caught, names));
}

main().catch(err => {
  console.error("rank-rooms: " + err.message);
  process.exit(1);
});

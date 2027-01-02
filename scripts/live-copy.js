#!/usr/bin/env node
/**
 * Copies the live world into a FastSim snapshot, to measure CPU on (see scripts/bench-cpu.js). It only reads.
 *
 *   node scripts/live-copy.js [shard0]      writes test/fixtures/snapshots/live-<shard>.json (not tracked)
 *
 * Needs SCREEPS_TOKEN. It takes one request per known room, about 10 minutes for 200 rooms, and reads the Memory
 * twice, which has its own small daily allowance. The rooms are not all from one tick.
 */
"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const shard = process.argv[2] || "shard0";
const OUT = path.resolve(__dirname, `../test/fixtures/snapshots/live-${shard}.json`);
const PAUSE = 600;
const RETRY = 15000;
const TRIES = 6;
/** Rooms looked at this long before the last plan are taken to be still in sight. */
const IN_SIGHT = 30;

const sleep = ms => new Promise(done => setTimeout(done, ms));

function get(call) {
  const out = execFileSync(
    "curl",
    ["-sS", "--compressed", "-m", "60", "-K", "-", "-w", "\n%{http_code}", `https://screeps.com/api/${call}`],
    { input: `header = "X-Token: ${process.env.SCREEPS_TOKEN}"\n`, encoding: "utf8", maxBuffer: 1 << 28 }
  );
  const end = out.lastIndexOf("\n");
  if (out.slice(end + 1) !== "200") throw new Error(`${out.slice(end + 1)} ${out.slice(0, 150)}`);
  return JSON.parse(out.slice(0, end));
}

async function getAll(rooms, callOf) {
  const got = {};
  for (const room of rooms) {
    for (let tries = 1; !got[room]; tries++) {
      try {
        got[room] = get(callOf(room));
      } catch (e) {
        if (tries === TRIES) throw e;
        console.log(`${room}: ${e.message}`);
        await sleep(RETRY);
      }
    }
    await sleep(PAUSE);
  }
  return got;
}

const readMemory = () =>
  JSON.parse(zlib.gunzipSync(Buffer.from(get(`user/memory?shard=${shard}`).data.slice(3), "base64")).toString());

const coordinates = room => {
  const m = /^([WE])(\d+)([NS])(\d+)$/.exec(room);
  return m && [m[1] === "W" ? -m[2] - 1 : +m[2], m[3] === "N" ? -m[4] - 1 : +m[4]];
};
const nameOf = (x, y) => `${x < 0 ? `W${-x - 1}` : `E${x}`}${y < 0 ? `N${-y - 1}` : `S${y}`}`;

async function main() {
  if (!process.env.SCREEPS_TOKEN) throw new Error("set SCREEPS_TOKEN");
  const me = get("auth/me");
  const first = readMemory();
  const known = Object.keys(first.opsRooms).filter(coordinates);
  const planTicks = first.opsPlans ? Object.values(first.opsPlans).map(p => p.tick) : [];
  const planned = planTicks.length
    ? Math.max(...planTicks)
    : first.lastTick !== undefined
    ? first.lastTick
    : Math.max(0, ...known.map(r => first.opsRooms[r].seen || 0));
  const inSight = new Set(known.filter(r => first.opsRooms[r].seen >= planned - IN_SIGHT));
  for (const { lr } of Object.values(first.creeps)) if (coordinates(lr || "")) inSight.add(lr);
  const objectsOf = room => `game/room-objects?room=${room}&shard=${shard}`;
  const seen = [...inSight];
  const half = seen.length >> 1;
  console.log(`${seen.length} rooms in sight, ${known.length} known`);

  // Memory is read halfway, so that no room is more than half the time away from it.
  const objects = await getAll(seen.slice(0, half), objectsOf);
  const memoryData = readMemory();
  const gameTime = get(`game/time?shard=${shard}`).time;
  Object.assign(objects, await getAll(seen.slice(half), objectsOf));
  Object.assign(
    objects,
    await getAll(
      known.filter(r => !inSight.has(r)),
      objectsOf
    )
  );

  const around = new Set(known);
  for (const room of known) {
    const [x, y] = coordinates(room);
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1]
    ])
      around.add(nameOf(x + dx, y + dy));
  }
  const terrain = await getAll([...around], r => `game/room-terrain?room=${r}&shard=${shard}&encoded=1`);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(snapshotOf(me, gameTime, memoryData, objects, terrain)));
  console.log(OUT);
}

function snapshotOf(me, gameTime, memoryData, objects, terrain) {
  const bot = { _id: "bot", username: me.username, cpu: me.cpu, gcl: me.gcl, power: 0, money: me.money || 0 };
  const users = {
    bot: { ...bot, resources: {}, rooms: [] },
    2: { _id: "2", username: "Invader" },
    3: { _id: "3", username: "Source Keeper" }
  };
  const [rooms, roomInfo, roomObjects, terrainStrings, terrainBase64] = [{}, {}, {}, {}, {}];
  for (const [
    room,
    {
      terrain: [found]
    }
  ] of Object.entries(terrain)) {
    if (!found) continue;
    rooms[room] = { _id: room, status: "normal" };
    roomInfo[room] = {};
    terrainStrings[room] = found.terrain;
    terrainBase64[room] = Buffer.from(Uint8Array.from(found.terrain, c => +c)).toString("base64");
  }
  const mine = id => (id === me._id ? "bot" : id);
  const creeps = new Set();
  for (const [room, { objects: here, users: names = {} }] of Object.entries(objects)) {
    if (!rooms[room]) continue;
    for (const o of here) {
      if (o.user && !users[mine(o.user)]) users[o.user] = { _id: o.user, username: (names[o.user] || {}).username };
      for (const owned of [o, o.reservation, o.sign]) if (owned && owned.user) owned.user = mine(owned.user);
      if (o.type === "creep" && o.user === "bot") {
        // One that crossed a border meanwhile is seen twice, one born meanwhile has no memory.
        if (creeps.has(o.name) || (!memoryData.creeps[o.name] && !o.spawning)) continue;
        creeps.add(o.name);
      }
      roomObjects[o._id] = o;
    }
  }
  const world = { rooms, roomObjects, roomInfo, terrainStrings, terrainBase64, memoryData };
  return { version: 1, gameTime, nextId: 1, user: users.bot, users, ...world };
}

main().catch(e => {
  console.error(e.message);
  process.exit(1);
});

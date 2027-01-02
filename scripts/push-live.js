#!/usr/bin/env node
/**
 * Build the bot and put it on the live Screeps branch. Run it only when the owner asks for that push.
 *
 *   npm run push-live -- --dry     build, compare with the live code, upload nothing
 *   npm run push-live              build, upload, read it back, check that the bot ticks
 *
 * Needs SCREEPS_TOKEN. Same build and same upload as `push-main`, but sent with curl: the axios inside
 * rollup-plugin-screeps cannot get through the proxy of a Claude cloud session.
 */
"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const ROOT = path.resolve(__dirname, "..");
const API = "https://screeps.com/api/";
const BRANCH = "main";
const SHARD = process.env.SCREEPS_SHARD || "shard0";
const token = process.env.SCREEPS_TOKEN;

const fail = why => {
  console.error("push-live: " + why);
  process.exit(1);
};
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
const sleep = ms => new Promise(ok => setTimeout(ok, ms));

function call(endpoint, bodyFile) {
  const args = ["-sS", "--fail-with-body", "-m", "60", "-K", "-"];
  if (bodyFile) args.push("-H", "Content-Type: application/json", "--data-binary", "@" + bodyFile);
  const out = execFileSync("curl", [...args, API + endpoint], {
    input: `header = "X-Token: ${token}"\n`,
    encoding: "utf8",
    maxBuffer: 1 << 28
  });
  const reply = JSON.parse(out);
  if (reply.ok !== 1) throw new Error(`${endpoint}: ${out.slice(0, 200)}`);
  return reply;
}

function build() {
  execFileSync(process.execPath, [require.resolve("rollup/dist/bin/rollup"), "-c", "--silent"], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, DEST: "" }
  });
  const read = f => fs.readFileSync(path.join(ROOT, "dist", f), "utf8");
  return { main: read("main.js"), "main.js.map": read("main.js.map.js") };
}

/** Some sources have Windows line endings; they mean the same to JavaScript, so they do not count as a difference. */
const plain = code => String(code).replace(/\r\n/g, "\n");
const isLive = modules => {
  const live = call("user/code?branch=" + BRANCH).modules;
  return Object.keys(modules).every(name => plain(live[name]) === plain(modules[name]));
};

/** The last tick recorded in Memory (or legacy ledger max tick during rollout). */
function lastTicks() {
  const { data } = call("user/memory?shard=" + SHARD);
  const text = data && data.startsWith("gz:") ? zlib.gunzipSync(Buffer.from(data.slice(3), "base64")).toString() : data;
  const mem = (text && JSON.parse(text)) || {};
  if (typeof mem.lastTick === "number") return { shard: mem.lastTick };
  const ledgers = mem.opsLedger || {};
  return Object.fromEntries(Object.entries(ledgers).map(([room, l]) => [room, l.start + l.ticks]));
}

async function main() {
  const dry = process.argv.includes("--dry");
  if (!token) fail("set SCREEPS_TOKEN");
  if (!dry && git("status", "--porcelain")) fail("commit first: what goes live must be a commit");

  const active = call("user/branches").list.filter(b => b.activeWorld).map(b => b.branch);
  if (!active.includes(BRANCH)) fail(`the active Screeps branch is ${active}, not ${BRANCH}`);

  const modules = build();
  console.log(`built ${git("log", "-1", "--format=%h %s")}`);
  if (isLive(modules)) return console.log("this build is already live, nothing to upload");
  if (dry) return console.log("this build differs from the live code; dry run, nothing uploaded");

  const body = path.join(ROOT, "dist", "upload.json");
  fs.writeFileSync(body, JSON.stringify({ branch: BRANCH, modules, _hash: Date.now() }));
  call("user/code", body);
  fs.unlinkSync(body);
  await sleep(3000);
  if (!isLive(modules)) fail("uploaded, but the server does not hold this build");
  console.log("live: the server holds exactly this build");

  await sleep(12000);
  const before = lastTicks();
  await sleep(15000);
  const after = lastTicks();
  const ticking = Object.keys(after).filter(room => after[room] > (before[room] || 0));
  if (!ticking.length) fail("the code is up, but no room's ledger moved in 15s: look at the Screeps console now");
  console.log("ticking: " + ticking.join(", "));
}

main().catch(e => fail(`${e.message} ${e.stdout || ""}`.split(token).join("<token>")));

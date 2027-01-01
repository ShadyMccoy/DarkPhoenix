#!/usr/bin/env node
/**
 * Watch a sim: runs it, records it, and opens the replay in the browser.
 *
 *   npm run watch                        what there is to watch, and the page of replays so far
 *   npm run watch coldstart              one of the scenarios below
 *   npm run watch reel                   all of them, a few at a time
 *   node scripts/watch.js test ops-two-rooms [-- -g "part of a test name"]
 *   node scripts/watch.js gym keeper [-- "RCL7 near"]
 *   node scripts/watch.js snap some/snapshot.json
 *
 *   --ticks <n>    Ticks to record of each world
 *   --from <n>     Ticks to run before recording starts
 *   --every <n>    Record one tick in n: a time lapse of a long run
 *   --bot <file>   Another bundle, to compare; the working tree is built and used otherwise
 *   --name <name>  Name of the replay. The same name again replaces it, so name the ones to keep
 *   --worlds <n>   Worlds to record of a gym or test (default 12)
 *   --no-open      Leave the browser alone
 *
 * Give options through node, not npm: PowerShell drops the `--` npm needs. Words after `--` go to the gym or to
 * mocha. Replays are in replays/, one self-contained file each.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execSync } = require("child_process");
const { DIR, writeLibrary } = require("../test/sim/recorder");

const ROOT = path.resolve(__dirname, "..");
const FIXTURES = path.join(ROOT, "test/fixtures");
const BUILT = path.join(ROOT, "dist/ops-main.js");
const WORLD_TESTS = ["test/world", "test/backlog", "test/scenarios"];
const AT_ONCE = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 3)));
/** Gyms whose first argument is not the bot to run. */
const NO_BOT_ARG = new Set(["filler", "ms12", "phalanx", "towers"]);

const SCENARIOS = {
  coldstart: { title: "Cold start, 2x2 from one spawn", ticks: 3000 },
  timelapse: { title: "Cold start, time lapse of 20,000 ticks", ticks: 20000, every: 20 },
  midgame: { title: "2x2 mid-game, 45% of the way to level 8", snap: "race/2x2/stage-44.97.json", ticks: 1500 },
  lategame: { title: "2x2 late game, 88% of the way to level 8", snap: "race/2x2/stage-87.57.json", ticks: 1500 },
  "3x3-7888": { title: "3x3 at levels 7/8/8/8, terminals feeding the last room", snap: "watch/3x3-7888.json", ticks: 1500 },
  labs: { title: "Ten labs making XGH2O, close up", ticks: 3000, labs: true },
  keeper: { title: "Mining a source keeper room", keeper: "RCL7 near", ticks: 2000, from: 500 },
  raid: { title: "Two healers and a boosted raider attack a level 7 room", raid: "home RCL7: boosted melee, 2 healers", ticks: 300 },
  "raid-remote": { title: "Five raiders in a remote mining room", raid: "remote: party of five", ticks: 300 },
  restart: { title: "Rooms coming back from no creeps and no energy", gym: ["restart"], ticks: 1500, worlds: 1 },
  expand: { title: "Claiming and starting a new room", gym: ["expand", "--case", "boot-early-r5"], ticks: 3000, worlds: 1 }
};

function parse(argv) {
  const cut = argv.indexOf("--");
  const own = cut < 0 ? argv : argv.slice(0, cut);
  const options = { rest: cut < 0 ? [] : argv.slice(cut + 1), words: [], open: true };
  const numbers = ["ticks", "from", "every", "worlds", "batch"];
  const texts = ["bot", "name", "room", "target"];
  for (let i = 0; i < own.length; i++) {
    const key = own[i].replace(/^--/, "");
    if (own[i] === "--no-open") options.open = false;
    else if (own[i] === "--record-one") options.one = true;
    else if (!own[i].startsWith("--")) options.words.push(own[i]);
    else if (numbers.includes(key) || texts.includes(key)) {
      const value = own[++i];
      if (value === undefined || (numbers.includes(key) && !(Number(value) >= 0))) throw new Error(`${own[i - 1]} needs a ${numbers.includes(key) ? "number" : "value"}`);
      options[key] = numbers.includes(key) ? Number(value) : value;
    } else throw new Error(`Unknown option ${own[i]}. What a gym or test should get goes after --`);
  }
  return options;
}

function findTest(word) {
  const files = WORLD_TESTS.flatMap(d => fs.readdirSync(path.join(ROOT, d)).filter(f => f.endsWith(".test.ts")).map(f => `${d}/${f}`));
  const short = f => path.basename(f, ".test.ts");
  const wanted = short(word);
  const exact = files.filter(f => short(f) === wanted || short(f) === `ops-${wanted}`);
  const found = exact.length ? exact : files.filter(f => short(f).includes(wanted));
  if (found.length === 1) return found[0];
  throw new Error(found.length ? `Which one? ${found.map(short).join(", ")}` : `No world test is called ${word}`);
}

function findGym(name) {
  const gyms = fs.readdirSync(__dirname).filter(f => /^gym-.*\.js$/.test(f)).map(f => f.slice(4, -3));
  if (!gyms.includes(name)) throw new Error(`No gym is called ${name}. There are: ${gyms.join(", ")}`);
  return `scripts/gym-${name}.js`;
}

/** What to run for one replay: node arguments, and the environment that makes FastSim record itself. */
function plan(kind, target, options) {
  const scenario = SCENARIOS[kind] || {};
  const pick = key => (options[key] !== undefined ? options[key] : scenario[key]);
  const gym = scenario.gym || (kind === "gym" && [target, ...options.rest]);
  const bot = path.resolve(options.bot || BUILT);
  const suffix = target ? `-${path.basename(target).replace(/\.(test\.ts|json)$/, "")}` : "";
  const name = (options.name || `${kind}${suffix}`).replace(/[^\w.-]+/g, "-");
  const record = {
    REPLAY_NAME: name, REPLAY_TITLE: scenario.title || "", REPLAY_TICKS: pick("ticks") || 3000, REPLAY_FROM: pick("from") || 0,
    REPLAY_EVERY: pick("every") || 1, REPLAY_WORLDS: pick("worlds") || 12
  };
  if (gym) return { name, record, args: [findGym(gym[0]), ...(NO_BOT_ARG.has(gym[0]) ? [] : [bot]), ...gym.slice(1)] };
  if (kind === "test") {
    return { name, record, args: ["node_modules/mocha/bin/_mocha", "--opts", "test/mocha-central.opts", findTest(target), ...options.rest] };
  }
  const passed = ["ticks", "from", "every", "room", "target", "batch"].flatMap(k => (pick(k) === undefined ? [] : [`--${k}`, String(pick(k))]));
  return { name, args: ["scripts/watch.js", "--record-one", kind, ...(target ? [target] : []), "--name", name, "--bot", bot, ...passed] };
}

function run(job, quiet) {
  const claims = fs.mkdtempSync(path.join(os.tmpdir(), "replay-"));
  const env = { ...process.env, ...job.record, REPLAY_CLAIMS: claims, REPLAY_DIR: DIR };
  return new Promise(resolve => {
    const child = spawn(process.execPath, job.args, { cwd: ROOT, env, stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit" });
    let out = "";
    if (quiet) for (const stream of [child.stdout, child.stderr]) stream.on("data", text => { out += text; });
    child.on("close", code => {
      const worlds = job.record ? fs.readdirSync(claims).length : 1;
      fs.rmSync(claims, { recursive: true });
      resolve({ job, code, worlds, out });
    });
  });
}

/** One world this script builds itself. */
function recordOne([kind, target], options) {
  const { ticks = 3000, from = 0, every = 1, name, bot } = options;
  if (SCENARIOS[kind] && SCENARIOS[kind].labs) {
    const { room, target: product, batch } = options;
    return require("./watch/labs").recordLabs({ name, dir: DIR, ticks, room, target: product, batch });
  }
  const { FastSim } = require("../test/sim/fastSim");
  const { recordAll } = require("../test/sim/recorder");
  const { raid, keeper, title: heading } = SCENARIOS[kind] || {};
  const replay = { REPLAY_NAME: name, REPLAY_TITLE: heading, REPLAY_DIR: DIR, REPLAY_TICKS: ticks, REPLAY_FROM: from, REPLAY_EVERY: every };
  if (raid) {
    const { CASES, grow, play } = require("../test/sim/raidGym");
    const spec = CASES.find(c => c.name === raid);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "raid-"));
    const [start] = grow(spec.colony, bot, dir, [1200]);
    recordAll(FastSim, replay);
    play(start, bot, from + ticks, spec);
    return fs.rmSync(dir, { recursive: true });
  }
  if (keeper) {
    const { CASES, labelOf, runKeeperCase } = require("../test/sim/keeperGym");
    recordAll(FastSim, replay);
    return runKeeperCase({ botFile: bot }, CASES.find(c => labelOf(c) === keeper), { warm: from, ticks, draw: 0 });
  }
  const { Recorder } = require("../test/sim/recorder");
  const { add3x3v2, HOME, QUAD } = require("../test/sim/world3x3v2");
  const { title, snap } = kind === "snap" ? { title: path.basename(target, ".json"), snap: path.resolve(target) } : SCENARIOS[kind];
  const settings = { botFile: bot, logConsole: false, audit: true };
  const sim = snap ? FastSim.loadSnapshot(path.resolve(FIXTURES, snap), settings) : new FastSim({ ...settings, gclLevel: 30 });
  if (!snap) add3x3v2(sim, { home: HOME, rooms: QUAD });
  sim.run(from);
  const recorder = new Recorder(sim, { name, title: title + (options.bot === BUILT ? "" : ` (${path.basename(bot)})`), dir: DIR, ticks, every });
  while (!recorder.done) {
    sim.tick();
    recorder.afterTick();
  }
  console.log(`${name}: ${ticks} ticks, ${recorder.errorCount} bot errors, ${recorder.sends.length} terminal sends`);
}

function open(file) {
  const [command, args] = process.platform === "win32" ? ["explorer.exe", [file]] : [process.platform === "darwin" ? "open" : "xdg-open", [file]];
  spawn(command, args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
}

function help() {
  const lines = Object.entries(SCENARIOS).map(([name, s]) => `  ${name.padEnd(12)}${s.title}`);
  console.log(["npm run watch <name>", ...lines, `  ${"reel".padEnd(12)}All of these except the time lapse`, "",
    "Any gym or world test can be watched too:", "  node scripts/watch.js gym <name>", "  node scripts/watch.js test <name>", "  node scripts/watch.js snap <file>", "",
    "The other options are described at the top of scripts/watch.js.", ""].join("\n"));
}

async function main() {
  const options = parse(process.argv.slice(2));
  const [kind, target] = options.words;
  if (options.one) return recordOne(options.words, options);
  const finish = (file, text) => {
    console.log(`${text}\n${file}`);
    if (options.open) open(file);
  };
  if (!kind) {
    help();
    return finish(writeLibrary(), "All replays:");
  }
  const reel = kind === "reel";
  if (!reel && !SCENARIOS[kind] && !(["gym", "test", "snap"].includes(kind) && target)) {
    help();
    throw new Error(`Nothing to watch called ${options.words.join(" ")}`);
  }
  const names = reel ? Object.keys(SCENARIOS).filter(n => n !== "timelapse") : [kind];
  const jobs = names.map(n => plan(n, target, options));
  if (!options.bot) execSync("npm run -s build:ops:fast", { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
  else if (!fs.existsSync(options.bot)) throw new Error(`No bundle at ${options.bot}`);

  let failed = false;
  const queue = [...jobs];
  const work = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { code, worlds, out } = await run(job, reel);
      const good = code === 0 || (!reel && worlds > 0);
      if (code !== 0) failed = true;
      if (reel) console.log(`${job.name}: ${code === 0 ? "recorded" : `ended with code ${code}`}, ${worlds} world(s)`);
      if (reel && !good) console.log(out.split("\n").slice(-12).join("\n"));
      if (worlds === 0) console.log(`${job.name}: no FastSim world ran, so there is nothing to watch`);
      job.worlds = worlds;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  const library = writeLibrary();
  const file = path.join(DIR, `${jobs[0].name}.html`);
  const one = jobs.length === 1 && jobs[0].worlds === 1 && fs.existsSync(file);
  if (jobs.some(j => j.worlds > 0)) finish(one ? file : library, "Ready to watch:");
  if (failed) process.exitCode = 1;
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});

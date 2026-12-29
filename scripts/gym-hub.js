/**
 * Why a spawn waits for energy: the bank is empty, or the energy is there and not yet carried to the extensions.
 *
 *   npm run gym:hub                                build, run every room (about half a minute)
 *   node scripts/gym-hub.js [bot.js] [options]
 *
 *   --only <cause>         dry, starved, walk, lanes or real (test/sim/hubGym.js says what each is)
 *   --float <n>            Lend every bank n energy, paid back from what comes in: the most a reserve of n can do
 *   --draws <n>            Starts per room, each a little different (default 1)
 *
 * Shares are of all ticks after the warm-up. A bot is better only if points a tick (cp/t) hold up when the waits fall.
 */
"use strict";

const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { printTable } = require("../test/sim/gymStrip");
const { CASES, runHubRoom } = require("../test/sim/hubGym");

function parse(argv) {
  const out = { bot: path.resolve(__dirname, "../dist/ops-main.js"), only: null, float: 0, draws: 1 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--only") out.only = argv[++i];
    else if (argv[i] === "--float") out.float = Number(argv[++i]);
    else if (argv[i] === "--draws") out.draws = Number(argv[++i]);
    else if (argv[i].startsWith("--")) throw new Error(`unknown option ${argv[i]}; the header of scripts/gym-hub.js lists them`);
    else out.bot = path.resolve(argv[i]);
  }
  if (out.only && !CASES.some(c => c.cause === out.only)) throw new Error("--only is dry, starved, walk, lanes or real");
  return out;
}

const runOne = (bot, id, float, draw) =>
  new Promise((resolve, reject) =>
    execFile("node", [__filename, "--one", bot, id, String(float), String(draw)], { maxBuffer: 1 << 24 }, (err, out, errOut) =>
      err ? reject(new Error(errOut || err.message)) : resolve(JSON.parse(out.trim().split("\n").pop()))
    )
  );

async function main() {
  const { bot, only, float, draws } = parse(process.argv.slice(2));
  require("./stale-bundle")(bot);
  const cases = CASES.filter(c => !only || c.cause === only);
  const slowestFirst = [...cases].sort((a, b) => Number(Boolean(b.world)) - Number(Boolean(a.world)));
  const queue = slowestFirst.flatMap(c => Array.from({ length: draws }, (_, draw) => [c.id, draw]));
  const rows = [];
  const started = Date.now();
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) rows.push(await runOne(bot, job[0], float, job[1]));
  };
  await Promise.all(Array.from({ length: Math.min(4, os.cpus().length) }, worker));
  const means = cases.map(c => {
    const mine = rows.filter(r => r.id === c.id);
    const mean = k => mine.reduce((n, r) => n + r[k], 0) / mine.length;
    return {
      ...mine[0],
      ...Object.fromEntries(["idle", "empty", "carrying", "saving", "cpEt"].map(k => [k, mean(k)])),
      errors: mine.reduce((n, r) => n + r.errors, 0)
    };
  });
  const pct = k => r => `${(100 * r[k]).toFixed(1)}%`;
  printTable(
    `why the spawn waits (${draws} draws, float ${float}, ${((Date.now() - started) / 1000).toFixed(0)}s)`,
    [
      { header: "room", width: 4, value: r => r.id },
      { header: "cause", width: 8, value: r => r.cause },
      { header: "", width: 21, value: r => r.label },
      { header: "bank empty", width: 11, value: pct("empty") },
      { header: "not carried", width: 12, value: pct("carrying") },
      { header: "saving up", width: 10, value: pct("saving") },
      { header: "idle", width: 7, value: pct("idle") },
      { header: "cp/t", width: 6, value: r => r.cpEt.toFixed(1) },
      { header: "errors", width: 7, value: r => r.errors }
    ],
    means
  );
}

if (process.argv[2] === "--one") {
  const [bot, id, float, draw] = process.argv.slice(3);
  console.log(JSON.stringify(runHubRoom(bot, CASES.find(c => c.id === id), { float: Number(float), draw: Number(draw) })));
} else {
  main().catch(err => {
    console.error(err.message);
    process.exit(1);
  });
}

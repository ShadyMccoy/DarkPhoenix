/**
 * Does each link of one room supporting another do its task? (test/sim/links.js)
 *
 *   npm run gym:links
 *   node scripts/gym-links.js [bot] [--case carry-1,absorb-6]
 *   node scripts/gym-links.js [bot] --boost
 */
"use strict";

const path = require("path");
const { execFile } = require("child_process");
const { LINKS, BOOST_LINKS, runLink } = require("../test/sim/links");

const args = process.argv.slice(2);
const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

if (flag("--one")) {
  console.log(JSON.stringify(runLink(flag("--one"), path.resolve(args[0]))));
} else {
  const bot = path.resolve(args[0] && !args[0].startsWith("--") ? args[0] : path.resolve(__dirname, "../dist/ops-main.js"));
  require("./stale-bundle")(bot);
  const only = flag("--case");
  const pool = args.includes("--boost")
    ? BOOST_LINKS
    : only
    ? [...LINKS, ...BOOST_LINKS]
    : LINKS;
  const ids = pool.map(l => l.id).filter(id => !only || only.split(",").includes(id));
  const results = {};
  const queue = [...ids];
  const started = Date.now();
  const worker = () => {
    const id = queue.shift();
    if (!id) return Promise.resolve();
    return new Promise((resolve, reject) => {
      execFile("node", [__filename, bot, "--one", id], { maxBuffer: 1 << 24 }, (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || err.message));
        results[id] = JSON.parse(stdout.trim().split("\n").pop());
        resolve(worker());
      });
    });
  };
  Promise.all(Array.from({ length: 4 }, worker))
    .then(() => {
      for (const id of ids) {
        const r = results[id];
        const errors = r.errors ? `  ERRORS ${r.errors}` : "";
        console.log(`${r.ok ? "ok  " : "FAIL"} ${id.padEnd(20)} ${r.ask.padEnd(50)} ${r.reading}${errors}`);
      }
      console.log(`${ids.filter(id => results[id].ok).length}/${ids.length} links work, ${((Date.now() - started) / 1000).toFixed(0)}s`);
    })
    .catch(err => {
      console.error(err);
      process.exit(1);
    });
}

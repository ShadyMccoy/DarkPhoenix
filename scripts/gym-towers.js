#!/usr/bin/env node
/**
 * Which way of aiming clears a raid soonest, with nothing but towers and raiders in the room.
 *
 *   npm run gym:towers             every rung
 *   npm run gym:towers -- healer   only rungs whose name holds the word
 *   npm run gym:towers -- --count  the same raids on one, two, three and six towers
 *
 * `live` is the rule in src/ops/ops.ts. A better one clears the rungs with healers sooner and is no slower on
 * the rest; then see that the colony gains too: node scripts/gym-invaders.js dist/ops-main.js home --starts 3
 */
"use strict";

const { fork } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { buildSync } = require("esbuild");
const { baitsOf, LIMIT, RULES, RUNGS, TOWER_STEPS, climb, towersOf } = require("../test/sim/towerRange");
const LADDER = process.argv.includes("--count") ? TOWER_STEPS : RUNGS;
const { printTable } = require("../test/sim/gymStrip");

if (process.send) {
  process.on("message", ({ rung, rule, bot }) => process.send(climb(LADDER[rung], rule, bot)));
} else {
  main().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}

async function main() {
  const word = process.argv.slice(2).find(a => !a.startsWith("--")) || "";
  const rungs = LADDER.filter(r => r.name.includes(word));
  if (rungs.length === 0) throw new Error(`no rung holds "${word}": ${LADDER.map(r => r.name).join(" | ")}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gym-towers-"));
  try {
    const bot = path.join(dir, "bot.js");
    const entry = path.resolve(__dirname, "../test/sim/towerRules.ts");
    buildSync({ entryPoints: [entry], bundle: true, platform: "node", format: "cjs", outfile: bot });
    const jobs = rungs.flatMap(r => RULES.map(rule => ({ rung: LADDER.indexOf(r), rule, bot })));
    const done = new Map();
    const queue = [...jobs];
    const worker = () =>
      new Promise((resolve, reject) => {
        const child = fork(__filename, process.argv.slice(2));
        let job;
        const next = () => {
          job = queue.shift();
          if (job) child.send(job);
          else child.disconnect();
        };
        child.on("message", result => {
          done.set(`${job.rung} ${job.rule}`, result);
          next();
        });
        child.on("exit", code => (code ? reject(new Error(`rung ${job && job.rung}, ${job && job.rule} failed`)) : resolve()));
        next();
      });
    const started = Date.now();
    await Promise.all(Array.from({ length: Math.max(1, os.cpus().length - 1) }, worker));
    const seconds = ((Date.now() - started) / 1000).toFixed(0);

    const table = (title, cell) => {
      printTable(
        `\n${title}`,
        [
          { header: "rung", width: 32, value: r => r.name },
          { header: "towers", width: 6, value: towersOf },
          ...RULES.map(rule => ({ header: rule, width: 10, value: r => cell(done.get(`${LADDER.indexOf(r)} ${rule}`), r) }))
        ],
        rungs
      );
    };
    console.log(`tower range: ${seconds}s`);
    table(`raids not beaten in ${LIMIT} ticks`, (r, rung) => (r.stuck ? `${r.stuck}/${baitsOf(rung).length}` : "."));
    table(`ticks until the raid is dead, those counted as ${LIMIT}`, r => r.ticks.toFixed(0));
    table("tower energy spent", r => r.spent.toFixed(0));
    table("hits the raid landed", r => r.took.toFixed(0));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

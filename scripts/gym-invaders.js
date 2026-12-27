#!/usr/bin/env node
/**
 * What an NPC raid costs the colony it meets.
 *
 *   npm run gym:invaders                       build, run every case
 *   node scripts/gym-invaders.js [bot] [word]  only cases whose name holds `word`
 *     --starts 3   each raid at three ages of the colony: mean loss, and the worst
 *     --long       no single raids: 6,000 ticks of raids the colony's own mining brings on, 4 times as often
 *
 * `lost` is points made plus energy and creep life in hand, short of the same colony left alone.
 * `drift` is how far two undisturbed runs of that colony end apart: a loss no bigger says nothing.
 * `stopped` counts ticks in which the bot's loop threw.
 */
"use strict";

const { fork } = require("child_process");
const os = require("os");
const path = require("path");
const { CASES, SEASONS, RAID_TICKS, SEASON_TICKS, STARTS, runColony } = require("../test/sim/raidGym");
const { printTable } = require("../test/sim/gymStrip");

const args = process.argv.slice(2);
const long = args.includes("--long");
const at = args.indexOf("--starts");
const starts = STARTS.slice(0, at < 0 ? 1 : Number(args[at + 1]));
if (starts.length === 0) throw new Error(`--starts takes 1 to ${STARTS.length}`);
const [bot, word = ""] = args.filter((a, i) => !a.startsWith("--") && !(at >= 0 && i === at + 1));
const BOT = path.resolve(bot || path.resolve(__dirname, "../dist/ops-main.js"));
const ticks = long ? SEASON_TICKS : RAID_TICKS;
const cases = (long ? SEASONS : CASES).filter(c => c.name.includes(word));

const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
const percent = (lost, of) => `${((100 * lost) / Math.max(1, of)).toFixed(1)}%`;

function report(done, seconds) {
  const rows = cases.map(c => ({ ...c, runs: done.filter(r => r.name === c.name) }));
  const over = (r, f) => mean(r.runs.map(f));
  const losses = r => r.runs.map(run => (100 * run.lost) / run.calm.worth);
  const columns = [
    { header: "case", width: 42, value: r => r.name },
    long
      ? { header: "raids", width: 6, value: r => r.runs.map(run => run.raids.length).join(",") }
      : { header: "raid ends", width: 24, value: r => r.runs.map(run => (run.goneAt ? `${run.end} ${run.goneAt}` : run.end)).join(", ") },
    { header: "lost", width: 8, value: r => `${mean(losses(r)).toFixed(1)}%` },
    { header: "worst", width: 8, value: r => `${Math.max(...losses(r)).toFixed(1)}%` },
    { header: "drift", width: 7, value: r => percent(Math.max(...r.runs.map(run => run.drift)), over(r, run => run.calm.worth)) },
    { header: "unmined", width: 8, value: r => percent(over(r, run => run.lostMined), over(r, run => run.calm.mined)) },
    { header: "killed", width: 12, value: r => `${Math.round(over(r, run => run.killed))} (${Math.round(over(r, run => run.killedEnergy))}e)` },
    { header: "guards", width: 7, value: r => `${Math.round(over(r, run => run.guards))}e` },
    { header: "razed", width: 6, value: r => Math.round(over(r, run => run.razed)) },
    { header: "stopped", width: 8, value: r => Math.round(over(r, run => run.stopped)) }
  ];
  if (starts.length > 1 && !long) columns[1].width = 42;
  const title = `invader gym, ${path.basename(BOT)}: ${ticks} ticks from the raid, ${starts.length} start(s), ${seconds.toFixed(0)}s`;
  printTable(title, columns, rows);
  if (!long) return;
  for (const r of rows) {
    const parties = r.runs[0].raids.map(x => `t+${x.tick - starts[0]} ${x.room} ${x.party.map(p => (p.boosted ? "+" : "") + p.kind).join(" ")}`);
    console.log(`${r.name}: ${parties.join(" | ") || "none came"}`);
  }
}

if (process.send) {
  process.on("message", ({ names, start }) => {
    const mine = cases.filter(c => names.includes(c.name));
    process.send(runColony(mine[0].colony, mine, BOT, ticks, [start]));
  });
} else {
  const queue = [];
  for (const start of starts) {
    // The colonies with remotes take the longest, and they are listed last.
    if (long) for (const c of cases) queue.push({ names: [c.name], start });
    else {
      for (const colony of [...new Set(cases.map(c => c.colony))].reverse()) {
        queue.push({ names: cases.filter(c => c.colony === colony).map(c => c.name), start });
      }
    }
  }
  if (queue.length === 0) throw new Error(`no case called "${word}"`);
  const done = [];
  const started = Date.now();
  const next = worker => {
    const job = queue.shift();
    if (job) worker.send(job);
    else worker.disconnect();
  };
  let live = Math.min(queue.length, Math.max(1, Math.min(3, os.cpus().length - 1)));
  for (let i = live; i > 0; i--) {
    const worker = fork(__filename, args);
    worker.on("message", rows => {
      done.push(...rows);
      next(worker);
    });
    worker.on("exit", code => {
      if (code) process.exitCode = 1;
      if (--live === 0 && !process.exitCode) report(done, (Date.now() - started) / 1000);
    });
    next(worker);
  }
}

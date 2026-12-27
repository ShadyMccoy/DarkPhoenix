#!/usr/bin/env node
/**
 * What an NPC raid costs the colony it meets.
 *
 *   npm run gym:invaders                                 build, run every case
 *   node scripts/gym-invaders.js [bot] [word] [ticks]    only cases whose name holds `word`
 *
 * Each row is one raid against the same colony left alone from the same tick: energy not mined and
 * control + construction points not made. `stopped` counts ticks in which the bot's loop threw.
 */
"use strict";

const { fork } = require("child_process");
const os = require("os");
const path = require("path");

const BOT = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const WORD = process.argv[3] || "";
const { CASES, RAID_TICKS, runColony } = require("../test/sim/raidGym");
const { printTable } = require("../test/sim/gymStrip");
const TICKS = Number(process.argv[4] || RAID_TICKS);
const cases = CASES.filter(c => c.name.includes(WORD));

if (process.send) {
  process.on("message", colony => process.send(runColony(colony, cases, BOT, TICKS)));
} else {
  // The remote colony is the longest, and it is listed last.
  const queue = [...new Set(cases.map(c => c.colony))].reverse();
  const rows = [];
  const started = Date.now();
  let failed = false;
  const report = () => {
    if (failed) return;
    rows.sort((a, b) => cases.findIndex(c => c.name === a.name) - cases.findIndex(c => c.name === b.name));
    const share = (lost, calm) => `${Math.round((100 * lost) / Math.max(1, calm))}%`;
    printTable(`invader gym, ${TICKS} ticks from the raid, ${path.basename(BOT)}, ${((Date.now() - started) / 1000).toFixed(0)}s`, [
      { header: "case", width: 52, value: r => r.name },
      { header: "raid", width: 8, value: r => r.end },
      { header: "after", width: 6, value: r => r.goneAt || "-" },
      { header: "mined lost", width: 13, value: r => `${r.lostMined} ${share(r.lostMined, r.calm.mined).padStart(4)}` },
      { header: "made lost", width: 13, value: r => `${r.lostMade} ${share(r.lostMade, r.calm.made).padStart(4)}` },
      { header: "crew killed", width: 12, value: r => `${r.killed} (${Math.round(r.killedEnergy)}e)` },
      { header: "guards", width: 7, value: r => `${r.guards}e` },
      { header: "razed", width: 6, value: r => r.razed },
      { header: "stopped", width: 8, value: r => r.stopped }
    ], rows);
  };
  const next = worker => {
    const colony = queue.shift();
    if (colony) worker.send(colony);
    else worker.disconnect();
  };
  const workers = Math.min(queue.length, Math.max(1, Math.min(3, os.cpus().length - 1)));
  let live = workers;
  for (let i = 0; i < workers; i++) {
    const worker = fork(__filename, process.argv.slice(2));
    worker.on("message", done => {
      rows.push(...done);
      next(worker);
    });
    worker.on("exit", code => {
      if (code) {
        failed = true;
        process.exitCode = 1;
      }
      if (--live === 0) report();
    });
    next(worker);
  }
}

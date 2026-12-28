/**
 * How fast does a room with standing buildings, no creeps and no energy come back?
 *
 *   npm run gym:restart
 *   node scripts/gym-restart.js [bot]
 */
"use strict";

const path = require("path");
const { printTable } = require("../test/sim/gymStrip");
const { runRestartGym, TICKS } = require("../test/sim/restartGym");

const bot = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const { rooms, errors } = runRestartGym(bot);
printTable(
  `cold restart, ${TICKS} ticks, ${errors.length} errors`,
  [
    { header: "room", width: 24, value: r => r.label },
    { header: "full at", width: 8, value: r => r.fullAt || "never" },
    { header: "works at", width: 9, value: r => r.workAt || "never" },
    { header: "mined/t late", width: 13, value: r => r.lateMinedEt.toFixed(1) },
    { header: "CP + built", width: 11, value: r => Math.round(r.work) }
  ],
  rooms,
  { showBodies: Boolean(process.env.BODIES) }
);

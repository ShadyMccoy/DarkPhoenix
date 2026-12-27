/**
 * Freeze the 3x3 world at a tick, so a scenario can start where a run went wrong.
 *
 *   npm run build:ops && node scripts/snapshot-3x3.js 2601
 */
"use strict";

const path = require("path");
const { FastSim } = require("../test/sim/fastSim");
const { add3x3 } = require("../test/sim/world3x3");

const tick = Number(process.argv[2]);
const sim = new FastSim({ botFile: path.resolve(__dirname, "../dist/ops-main.js"), logConsole: false });
sim.memoryData.claimRooms = false;
add3x3(sim);
sim.run(tick);
const file = sim.saveSnapshot(path.resolve(__dirname, `../test/fixtures/3x3-t${tick}.json`));
console.log(`wrote ${path.relative(process.cwd(), file)}`);

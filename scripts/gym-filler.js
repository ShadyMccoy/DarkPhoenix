"use strict";

const { printTable } = require("../test/sim/gymStrip");
const { FILLER_CASES, runFillerStrip } = require("../test/sim/fillerStrip");

const TICKS = Number(process.argv[2] || 500);
const t0 = Date.now();
const base = runFillerStrip(FILLER_CASES, TICKS, { oracle: false });
const oracle = runFillerStrip(FILLER_CASES, TICKS, { oracle: true });
const elapsed = Date.now() - t0;

const pct = x => `${Math.round(100 * x)}%`;
const rows = base.rooms.map((r, i) => {
  const o = oracle.rooms[i];
  return { ...r, oBusy: o.spawnBusy, oDrained: o.drainedEt, idleGap: r.spawnIdleLow - o.spawnIdleLow };
});

printTable(
  `filler strip (${TICKS}t, ${elapsed}ms, errs base=${base.errors.length} oracle=${oracle.errors.length})`,
  [
    { header: "room", width: 18, value: r => r.label },
    { header: "dem", width: 5, value: r => r.demandEt.toFixed(0) },
    { header: "fill/t", width: 6, value: r => r.filledEt.toFixed(1) },
    { header: "spn/t", width: 6, value: r => r.drainedEt.toFixed(1) },
    { header: "ora/t", width: 6, value: r => r.oDrained.toFixed(1) },
    { header: "busy", width: 5, value: r => pct(r.spawnBusy) },
    { header: "oBusy", width: 5, value: r => pct(r.oBusy) },
    { header: "idLow", width: 5, value: r => pct(r.spawnIdleLow) },
    { header: "gap", width: 5, value: r => pct(r.idleGap) },
    { header: "avgW", width: 5, value: r => r.avgWait.toFixed(1) },
    { header: "maxW", width: 4, value: r => `${r.maxWait}t` },
    { header: "plan", width: 8, value: r => `${r.planWant}x${r.planBody}` }
  ],
  rows
);

if (base.errors.length) console.log("BASE ERRORS:", base.errors.slice(0, 5));
if (oracle.errors.length) console.log("ORACLE ERRORS:", oracle.errors.slice(0, 5));

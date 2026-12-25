/**
 * What each room of the 1x10 strips does with banked energy.
 *
 *   npm run gym:stock                              build, run both strips
 *   node scripts/gym-stock.js [bot] [up|build] [ticks]
 */
"use strict";

const path = require("path");
const { runStrip, UPGRADE_ROOMS, BUILD_ROOMS } = require("../test/sim/strip");

const BOT = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
const WHICH = process.argv[3] || "both";
const TICKS = Number(process.argv[4] || 2000);

const pad = (cells, widths) => cells.map((c, i) => (i ? String(c).padStart(widths[i]) : String(c).padEnd(widths[i]))).join(" ");

if (WHICH !== "build") {
  const { rooms, errors } = runStrip(BOT, UPGRADE_ROOMS, TICKS);
  const w = [34, 8, 9, 7, 8, 8, 7, 7];
  console.log(`upgrade strip, ${TICKS} ticks, ${errors.length} errors`);
  console.log(pad(["room", "CP/tick", "left", "spent", "WORK", "first", "spawn", "rot"], w));
  for (const r of rooms) {
    console.log(
      pad(
        [r.label, r.cpEt.toFixed(1), r.stockLeft, `${Math.round(100 * r.drawn)}%`, r.meanWork.toFixed(1), r.firstUpgrader, `${Math.round(100 * r.spawnBusy)}%`, r.rot.toFixed(1)],
        w
      )
    );
    if (process.env.BODIES) {
      const n = {};
      for (const b of Object.values(r.bodies)) n[b] = (n[b] || 0) + 1;
      console.log("   " + Object.entries(n).map(([b, k]) => `${k}x ${b}`).join(", "));
    }
  }
}
if (WHICH !== "up") {
  const { rooms, errors } = runStrip(BOT, BUILD_ROOMS, TICKS);
  const w = [34, 8, 8, 9, 8, 7];
  console.log(`\nbuild strip, ${TICKS} ticks, ${errors.length} errors`);
  console.log(pad(["room", "built", "done at", "pts/tick", "CP/tick", "spawn"], w));
  for (const r of rooms) {
    console.log(
      pad([r.label, r.built, r.siteDoneAt || "never", (r.built / (r.siteDoneAt || TICKS)).toFixed(1), r.cpEt.toFixed(1), `${Math.round(100 * r.spawnBusy)}%`], w)
    );
  }
}

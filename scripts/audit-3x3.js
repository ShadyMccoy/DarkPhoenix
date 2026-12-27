/**
 * Run a bot on the 3x3 open world (four sources a room, one spawn in the
 * centre) and report control points and where the energy went.
 *
 *   npm run audit:3x3                        build, run 20000 ticks
 *   node scripts/audit-3x3.js [bot] [ticks] [grain:until]
 *                                            writes records/3x3-<version>.md
 *                                            and .jsonl, the run log; windows are
 *                                            1000 ticks, or `grain` until `until`
 *                                            (e.g. 100:3000)
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { FastSim } = require("../test/sim/fastSim");
const { openRunLog, varianceTables } = require("../test/sim/runLog");
const { add3x3, HOME } = require("../test/sim/world3x3");
const { bankEnergyOf, bankCredit, profitScore } = require("../test/sim/profit");

const BOT = path.resolve(process.argv[2] || path.resolve(__dirname, "../dist/ops-main.js"));
require("./stale-bundle")(BOT);
const TICKS = Number(process.argv[3] || 20000);
const WINDOW = 1000;
const [FINE, FINE_UNTIL] = (process.argv[4] || `${WINDOW}:0`).split(":").map(Number);
const OUT = path.resolve(__dirname, "../records");

const sim = new FastSim({ botFile: BOT, logConsole: false, audit: true });
sim.memoryData.claimRooms = false;
const rooms = add3x3(sim);

const log = openRunLog(sim, HOME);
const bankStart = bankEnergyOf(sim.roomObjects, HOME);
const windows = [];
let cp = sim.roomSummary(HOME).totalCp;
let prevBank = bankStart;
for (let done = 0; done < TICKS; ) {
  const ticks = Math.min(done < FINE_UNTIL ? FINE : WINDOW, TICKS - done);
  sim.resetAudit();
  for (let i = 0; i < ticks; i++) {
    sim.tick();
    log.observe();
  }
  done += ticks;

  const energy = {};
  for (const room of rooms) {
    for (const [key, value] of Object.entries(sim.getEnergyAudit(room))) {
      if (typeof value === "number") energy[key] = (energy[key] || 0) + value;
    }
  }
  const all = Object.values(sim.roomObjects).filter(Boolean);
  const summary = sim.roomSummary(HOME);
  const bank = bankEnergyOf(sim.roomObjects, HOME);
  const w = {
    tick: done,
    ticks,
    rcl: summary.rcl,
    totalCp: summary.totalCp,
    cpPerTick: (summary.totalCp - cp) / ticks,
    creeps: all.filter(o => o.type === "creep").length,
    extensions: all.filter(o => o.room === HOME && o.type === "extension").length,
    bank,
    bankPrev: prevBank,
    energy
  };
  cp = summary.totalCp;
  prevBank = bank;
  windows.push(w);
  console.log(`t=${w.tick} RCL${w.rcl} CP=${w.totalCp} CP/t=${w.cpPerTick.toFixed(2)} bank=${bank} creeps=${w.creeps}`);
}

const git = cmd => execSync(`git ${cmd}`).toString().trim();
const version = git("rev-parse --short HEAD") + (git("status --porcelain -- src") ? "-dirty" : "");
const total = key => windows.reduce((sum, w) => sum + (w.energy[key] || 0), 0);
const rate = key => total(key) / TICKS;
const income = rate("harvested") + rate("spawnRegen");
const uses = [
  ["Upgrading (CP)", rate("upgraded")],
  ["Rotted in ground piles", rate("pileDecay")],
  ["Spawning creeps", rate("spawnedTotal")],
  ["Building", rate("built")],
  ["Repair", rate("repaired")],
  ["Link tax", rate("linkTax")],
  ["Lost on death", rate("tombstoneDecay") + rate("otherDeathLoss")],
  ["Left in stores", rate("bufDelta")]
];
const last = windows[windows.length - 1];
let points = 0;
const assets = windows.map(w => {
  const built = w.energy.built || 0;
  const cp = w.cpPerTick * w.ticks;
  const bCred = Math.round(bankCredit(w.bankPrev, w.bank, w.rcl));
  points += built;
  const wProfit = cp + built + bCred;
  return `| ${w.tick} | ${w.totalCp} | ${points} | ${w.bank} | ${w.totalCp + points} | ${(wProfit / w.ticks).toFixed(1)} |`;
});
const bankCred = Math.round(bankCredit(bankStart, last.bank, last.rcl));
const totalProfit = Math.round(profitScore({ cp: last.totalCp, built: points, bankStart, bankEnd: last.bank, rcl: last.rcl }));
const logged = log.close();
const report = [
  `# 3x3 world, ${TICKS} ticks (${version})`,
  "",
  `- Control points: **${last.totalCp}** (RCL${last.rcl})`,
  `- CP per tick: **${(last.totalCp / TICKS).toFixed(1)}** average, ${last.cpPerTick.toFixed(1)} in the last window`,
  `- Construction points: **${points}**`,
  `- CP + construction: **${last.totalCp + points}**, ${((last.totalCp + points) / TICKS).toFixed(1)} per tick`,
  `- Bank: **${last.bank}** (credit ${bankCred >= 0 ? "+" : ""}${bankCred})`,
  `- Profit (CP + B + Bank): **${totalProfit}**, ${(totalProfit / TICKS).toFixed(1)} per tick`,
  `- Script errors: ${sim.errors.length}`,
  `- Energy residual: ${total("residual")}`,
  "",
  "| Tick | CP | Construction | Bank | CP + B | Profit/tick |",
  "|---|---|---|---|---|---|",
  ...assets,
  "",
  "| Use | e/tick | Share of income |",
  "|---|---|---|",
  ...uses.map(([label, v]) => `| ${label} | ${v.toFixed(2)} | ${((100 * v) / income).toFixed(0)}% |`),
  "",
  "| Tick | RCL | CP/tick | Creeps | Extensions | Harvest | Spawn | Build | Rot |",
  "|---|---|---|---|---|---|---|---|---|",
  ...windows.map(w => {
    const per = key => ((w.energy[key] || 0) / w.ticks).toFixed(1);
    return `| ${w.tick} | ${w.rcl} | ${w.cpPerTick.toFixed(1)} | ${w.creeps} | ${w.extensions} | ${per("harvested")} | ${per("spawnedTotal")} | ${per("built")} | ${per("pileDecay")} |`;
  }),
  "",
  ...varianceTables(logged)
].join("\n");

fs.mkdirSync(OUT, { recursive: true });
const file = path.join(OUT, `3x3-${version}.md`);
fs.writeFileSync(file, report);
const rows = [{ type: "run", version, ticks: TICKS, home: HOME, bankStart }, ...logged];
fs.writeFileSync(path.join(OUT, `3x3-${version}.jsonl`), rows.map(r => JSON.stringify(r)).join("\n") + "\n");
console.log(`wrote ${path.relative(process.cwd(), file)}`);

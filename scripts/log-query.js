/**
 * Mine records/3x3-*.jsonl without re-running the simulation.
 *
 *   node scripts/log-query.js triage <file.jsonl>          top bottlenecks + onset ticks
 *   node scripts/log-query.js diff <a.jsonl> <b.jsonl>     first divergence + window deltas
 */
"use strict";

const fs = require("fs");
const { bankCredit, profitScore } = require("../test/sim/profit");

function readLog(file) {
  const rows = fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(l => JSON.parse(l));
  const meta = rows.find(r => r.type === "run") || {};
  const windows = rows.filter(r => r.type === "window");
  const spawns = rows.filter(r => r.type === "spawn");
  return { meta, windows, spawns };
}

function windowMetrics(windows, initialBank = 0) {
  let prevCp = 0;
  let prevTick = 0;
  let prevBank = initialBank;
  return windows.map(w => {
    const span = Math.max(1, w.tick - prevTick);
    const cpGain = w.cp - prevCp;
    let built = 0;
    for (const op of Object.values(w.ops || {})) built -= (op.by && op.by.build) || 0;
    let rot = 0;
    for (const p of Object.values(w.piles || {})) rot += p.rot || 0;
    const bankEnergy = w.bankEnergy || 0;
    const bankCred = bankCredit(prevBank, bankEnergy, w.rcl);
    prevCp = w.cp;
    prevTick = w.tick;
    prevBank = bankEnergy;
    return {
      tick: w.tick,
      span,
      rcl: w.rcl,
      cpbEt: (cpGain + built) / span,
      profitEt: (cpGain + built + bankCred) / span,
      cpEt: cpGain / span,
      builtEt: built / span,
      bankCred,
      rot,
      spawnBusy: w.spawnBusy || 0,
      spawnIdleFull: w.spawnIdleFull || 0,
      bankEnergy,
      raw: w
    };
  });
}

function triage(file) {
  const { meta, windows, spawns } = readLog(file);
  const bankStart = meta.bankStart || 0;
  const wm = windowMetrics(windows, bankStart);
  const last = windows[windows.length - 1] || { tick: 0, cp: 0, rcl: 0, bankEnergy: 0 };
  const totalBuilt = wm.reduce((s, w) => s + w.builtEt * w.span, 0);
  const totalRot = wm.reduce((s, w) => s + w.rot * w.span, 0);
  const totalTicks = last.tick || 1;
  const bankEnd = last.bankEnergy || 0;
  const totalProfit = profitScore({ cp: last.cp, built: totalBuilt, bankStart, bankEnd, rcl: last.rcl });
  const totalBankCred = bankCredit(bankStart, bankEnd, last.rcl);

  console.log(`=== TRIAGE: ${file} (${meta.version || "?"}, ${totalTicks} ticks, RCL${last.rcl}) ===`);
  console.log(
    `Profit=${Math.round(totalProfit)} (${(totalProfit / totalTicks).toFixed(1)}/t)  ` +
      `CP+B=${Math.round(last.cp + totalBuilt)} (${((last.cp + totalBuilt) / totalTicks).toFixed(1)}/t)  ` +
      `Bank=${bankEnd} (${totalBankCred >= 0 ? "+" : ""}${Math.round(totalBankCred)})  ` +
      `CP=${last.cp}  Built=${Math.round(totalBuilt)}  Rot=${Math.round(totalRot)} (${(totalRot / totalTicks).toFixed(1)}/t)`
  );

  // 1. Top rot hotspots with onset tick
  const piles = {};
  for (const w of wm) {
    for (const [loc, p] of Object.entries(w.raw.piles || {})) {
      const entry = (piles[loc] ??= { totalRot: 0, peakAvg: 0, onset: null, peakTick: w.tick });
      entry.totalRot += (p.rot || 0) * w.span;
      if ((p.avg || 0) > entry.peakAvg) {
        entry.peakAvg = p.avg;
        entry.peakTick = w.tick;
      }
      if (entry.onset === null && (p.rot || 0) > 0) entry.onset = w.tick;
    }
  }
  console.log("\nTop rot hotspots (onset tick -> peak):");
  Object.entries(piles)
    .sort((a, b) => b[1].totalRot - a[1].totalRot)
    .slice(0, 6)
    .forEach(([loc, p]) => {
      console.log(
        `  ${loc.padEnd(24)} rot=${Math.round(p.totalRot).toString().padStart(7)} (${(p.totalRot / totalTicks).toFixed(2)}/t)  ` +
          `onset=t${p.onset ?? "?"}  peakAvg=${Math.round(p.peakAvg)}@t${p.peakTick}`
      );
    });

  // 2. Longest spawn waits
  console.log("\nLongest spawn waits:");
  spawns
    .slice()
    .sort((a, b) => (b.n || 0) - (a.n || 0))
    .slice(0, 6)
    .forEach(s => {
      const why = s.rule || s.op || s.reason || s.kind || JSON.stringify(s);
      console.log(
        `  t${String(s.from).padStart(5)}-t${String(s.to).padEnd(5)} (${String(s.n).padStart(4)}t)  ` +
          `e=${s.energy ?? "?"}  sav=${s.savings ?? "?"}  ${why}`
      );
    });

  // 3. Biggest ledger gaps & idle ops
  const opStats = {};
  for (const w of wm) {
    for (const [id, op] of Object.entries(w.raw.ops || {})) {
      if (!op.kind) continue;
      const e = (opStats[id] ??= { kind: op.kind, gap: 0, planned: 0, actual: 0, idleSum: 0, n: 0, firstGap: null });
      const planned = (op.planned || 0) * w.span;
      const actual = (op.actual || 0) * w.span;
      e.planned += planned;
      e.actual += actual;
      e.gap += planned - actual;
      e.idleSum += op.idlePct || 0;
      e.n++;
      if (e.firstGap === null && planned - actual > 50) e.firstGap = w.tick;
    }
  }
  console.log("\nTop ledger gaps (promised - actual):");
  Object.entries(opStats)
    .sort((a, b) => b[1].gap - a[1].gap)
    .slice(0, 6)
    .forEach(([id, o]) => {
      console.log(
        `  ${id.padEnd(32)} gap=${Math.round(o.gap).toString().padStart(7)}  ` +
          `act/plan=${(o.actual / totalTicks).toFixed(1)}/${(o.planned / totalTicks).toFixed(1)}  ` +
          `idle=${(o.idleSum / Math.max(1, o.n)).toFixed(0)}%  from=t${o.firstGap ?? "?"}`
      );
    });

  // 4. Worst Profit slump windows (after t=2000 opening)
  const mature = wm.filter(w => w.tick >= 2000);
  if (mature.length) {
    console.log("\nWorst 100-tick Profit windows (t >= 2000):");
    mature
      .slice()
      .sort((a, b) => a.profitEt - b.profitEt)
      .slice(0, 5)
      .forEach(w => {
        console.log(
          `  t=${String(w.tick).padStart(5)} RCL${w.rcl}  Profit=${w.profitEt.toFixed(1)}/t  CP+B=${w.cpbEt.toFixed(1)}/t  rot=${w.rot.toFixed(1)}/t  ` +
            `spawnBusy=${Math.round(100 * w.spawnBusy)}%  idleFull=${Math.round(100 * w.spawnIdleFull)}%  bank=${w.bankEnergy}`
        );
      });
  }
}

function opTimeline(file, pattern) {
  const { meta, windows } = readLog(file);
  console.log(`=== OP TIMELINE: "${pattern}" in ${file} (${meta.version || "?"}) ===`);
  let matched = 0;
  for (const w of windows) {
    const hits = Object.entries(w.ops || {}).filter(([id]) => id.includes(pattern));
    for (const [id, op] of hits) {
      if (op.planned === undefined && !op.took && !op.put) continue;
      matched++;
      const plan = op.planned !== undefined ? `${(op.actual || 0).toFixed(1)}/${op.planned.toFixed(1)}` : "-";
      const crew = op.bodies !== undefined ? `${op.bodies}/${op.wantedBodies}` : "-";
      const idle = op.idlePct !== undefined ? `${op.idlePct}%` : "-";
      console.log(
        `  t=${String(w.tick).padStart(5)}  ${id.padEnd(32)}  act/plan=${plan.padStart(9)}  crew=${crew.padStart(5)}  idle=${idle.padStart(4)}  took=${String(op.took || 0).padStart(5)}  put=${String(op.put || 0).padStart(5)}`
      );
    }
  }
  if (!matched) console.log("  (no matching ops)");
}

function diff(fileA, fileB) {
  const a = readLog(fileA);
  const b = readLog(fileB);
  const wa = windowMetrics(a.windows, a.meta.bankStart || 0);
  const wb = windowMetrics(b.windows, b.meta.bankStart || 0);
  const n = Math.min(wa.length, wb.length);

  console.log(`=== DIFF: ${a.meta.version || fileA} -> ${b.meta.version || fileB} (${n} windows) ===`);
  let firstDiv = null;
  const biggest = [];
  for (let i = 0; i < n; i++) {
    const dProfit = wb[i].profitEt - wa[i].profitEt;
    const dRot = wb[i].rot - wa[i].rot;
    if (firstDiv === null && (Math.abs(dProfit) >= 2 || Math.abs(dRot) >= 2)) firstDiv = { i, a: wa[i], b: wb[i], dProfit, dRot };
    biggest.push({ tick: wa[i].tick, a: wa[i], b: wb[i], dProfit, dRot });
  }

  if (firstDiv) {
    const { a: x, b: y, dProfit, dRot } = firstDiv;
    console.log(
      `\nFirst divergence at t=${x.tick} (snapshot at t=${Math.max(1, x.tick - 200)}): ` +
        `Profit ${x.profitEt.toFixed(1)} -> ${y.profitEt.toFixed(1)} (${dProfit >= 0 ? "+" : ""}${dProfit.toFixed(1)}/t), ` +
        `rot ${x.rot.toFixed(1)} -> ${y.rot.toFixed(1)} (${dRot >= 0 ? "+" : ""}${dRot.toFixed(1)}/t)`
    );
  } else {
    console.log("\nNo window diverged by >= 2 e/t in Profit or rot.");
  }

  console.log("\nLargest Profit window swings:");
  biggest
    .sort((x, y) => Math.abs(y.dProfit) - Math.abs(x.dProfit))
    .slice(0, 8)
    .forEach(w => {
      console.log(
        `  t=${String(w.tick).padStart(5)}  Profit ${w.a.profitEt.toFixed(1).padStart(5)} -> ${w.b.profitEt.toFixed(1).padStart(5)} ` +
          `(${(w.dProfit >= 0 ? "+" : "") + w.dProfit.toFixed(1).padStart(5)})  ` +
          `rot ${w.a.rot.toFixed(1).padStart(5)} -> ${w.b.rot.toFixed(1).padStart(5)}  ` +
          `spawn ${Math.round(100 * w.a.spawnBusy)}% -> ${Math.round(100 * w.b.spawnBusy)}%`
      );
    });
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "triage" && rest[0]) triage(rest[0]);
else if (cmd === "diff" && rest[0] && rest[1]) diff(rest[0], rest[1]);
else if (cmd === "op" && rest[0] && rest[1]) opTimeline(rest[0], rest[1]);
else {
  console.error(
    "Usage:\n  node scripts/log-query.js triage <records/3x3-*.jsonl>\n  node scripts/log-query.js diff <a.jsonl> <b.jsonl>\n  node scripts/log-query.js op <records/3x3-*.jsonl> <substring>"
  );
  process.exit(1);
}

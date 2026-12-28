/**
 * Track and graph "profit" (CP + construction) of champion commits over time.
 *
 *   npm run profit:graph                                          render ASCII chart + refresh docs/CHAMPIONS.md
 *   node scripts/profit-graph.js record <3x3.jsonl> [note]        record a 3x3 run from its jsonl log
 *   node scripts/profit-graph.js record-rungs <rungs.json> [note] record an RCL5->8 rung-warp run
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { bankCredit, profitScore } = require("../test/sim/profit");

const DATA = process.env.CHAMPIONS_DATA
  ? path.resolve(process.env.CHAMPIONS_DATA)
  : path.resolve(__dirname, "../docs/champions.jsonl");
const DOC = process.env.CHAMPIONS_DOC
  ? path.resolve(process.env.CHAMPIONS_DOC)
  : path.resolve(__dirname, "../docs/CHAMPIONS.md");
const RUNGS_BENCH = "3x3-rcl5-8";

function loadEntries(dataFile = DATA) {
  if (!fs.existsSync(dataFile)) return [];
  return fs
    .readFileSync(dataFile, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(l => JSON.parse(l));
}

function saveEntries(entries, dataFile = DATA) {
  fs.mkdirSync(path.dirname(dataFile), { recursive: true });
  fs.writeFileSync(dataFile, entries.map(e => JSON.stringify(e)).join("\n") + "\n");
}

function resolveCommitMeta(rawVersion, label, fallbackDate) {
  const commit = (rawVersion || execSync("git rev-parse --short HEAD").toString().trim()).replace(/-dirty$/, "");
  let date = fallbackDate || new Date().toISOString().slice(0, 10);
  let subject = label || "";
  try {
    date = execSync(`git show -s --format=%cs ${commit}`).toString().trim() || date;
    if (!subject) subject = execSync(`git show -s --format=%s ${commit}`).toString().trim();
  } catch {
    // commit not in local git; keep fallback
  }
  return { commit, date, label: subject.slice(0, 60) };
}

function recordFromJsonl(file, label) {
  const rows = fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(l => JSON.parse(l));
  const meta = rows.find(r => r.type === "run") || {};
  const windows = rows.filter(r => r.type === "window");
  const last = windows[windows.length - 1];
  if (!last) throw new Error(`No window rows in ${file}`);

  let built = 0;
  let rot = 0;
  let prevTick = 0;
  for (const w of windows) {
    const span = Math.max(1, w.tick - prevTick);
    prevTick = w.tick;
    for (const op of Object.values(w.ops || {})) built -= (op.by && op.by.build) || 0;
    for (const p of Object.values(w.piles || {})) rot += (p.rot || 0) * span;
  }

  const ticks = meta.ticks || last.tick;
  const { commit, date, label: note } = resolveCommitMeta(meta.version, label);

  const bankStart = meta.bankStart || 0;
  const bankEnd = last.bankEnergy || 0;
  const bank = Math.round(bankCredit(bankStart, bankEnd, last.rcl));
  const cpb = Math.round(last.cp + built);
  const profit = Math.round(profitScore({ cp: last.cp, built, bankStart, bankEnd, rcl: last.rcl }));
  const entry = {
    bench: `3x3-${Math.round(ticks / 1000)}k`,
    commit,
    date,
    label: note,
    ticks,
    cp: Math.round(last.cp),
    built: Math.round(built),
    cpb,
    cpbPerTick: Number((cpb / ticks).toFixed(2)),
    bank: Math.round(bankEnd),
    bankCredit: bank,
    profit,
    profitPerTick: Number((profit / ticks).toFixed(2)),
    rotPerTick: Number((rot / ticks).toFixed(2)),
    rcl: last.rcl
  };

  const entries = loadEntries().filter(e => !(e.bench === entry.bench && e.commit === entry.commit));
  entries.push(entry);
  saveEntries(entries);
  console.log(
    `recorded ${entry.bench} ${entry.commit}: Profit=${entry.profit.toLocaleString()} (${entry.profitPerTick}/t, ` +
      `CP+B=${entry.cpb.toLocaleString()}, bank=${entry.bankCredit >= 0 ? "+" : ""}${entry.bankCredit})`
  );
  return entries;
}

const COMBINED_BENCH = "3x3-200k";
const CUM_RCL5 = 585200;
const BAR_RCL5 = 1215000;
const BAR_RCL6 = 3645000;
const BAR_RCL7 = 10935000;
const CUM_RCL6 = CUM_RCL5 + BAR_RCL5;
const CUM_RCL7 = CUM_RCL6 + BAR_RCL6;
const CUM_RCL8 = CUM_RCL7 + BAR_RCL7;
const FIXTURE_T20K_CP = 718094;
const FIXTURE_T20K_PROG = FIXTURE_T20K_CP - CUM_RCL5;
const RUNG_COMMIT_ALIAS = { b50083b: "df5d13b" };
const HORIZONS_K = [20, 40, 60, 80, 100, 120, 140, 160, 180, 200];

const profitOf = p => (p.profit != null ? p.profit : p.cpb);
const profitRateOf = p => (p.profitPerTick != null ? p.profitPerTick : p.cpbPerTick);

function projectCommit200k(r, k20Entry) {
  const [r5 = 0, r6 = 0, r7 = 0, r8 = 0] = Array.isArray(r.rclSust) ? r.rclSust : [];
  const fixtProg = r.t20kProgress != null ? r.t20kProgress : FIXTURE_T20K_PROG;
  const cp20 =
    k20Entry && k20Entry.cp != null
      ? k20Entry.cp
      : k20Entry && k20Entry.cpb != null
        ? Math.round(k20Entry.cpb * 0.82)
        : CUM_RCL5 + fixtProg;

  let drag = 0;
  if (r5 > 0 && r6 > 0 && r7 > 0) {
    const pureFixt = Math.max(0, BAR_RCL5 - fixtProg) / r5 + BAR_RCL6 / r6 + BAR_RCL7 / r7;
    const rec5to8 = r.tProj5to8 != null ? r.tProj5to8 : r.tProj0to8 != null ? r.tProj0to8 - 20000 : null;
    if (rec5to8 != null && Number.isFinite(rec5to8)) {
      drag = Math.max(0, rec5to8 - pureFixt);
    }
  }

  const d5 = drag * 0.15;
  const d6 = drag * 0.25;
  const d7 = drag * 0.6;
  const rem5 = Math.max(0, CUM_RCL6 - cp20);
  const dt5 = r5 > 0 ? rem5 / r5 + d5 : Infinity;
  const dt6 = r6 > 0 ? BAR_RCL6 / r6 + d6 : Infinity;
  const dt7 = r7 > 0 ? BAR_RCL7 / r7 + d7 : Infinity;

  const tRcl6 = 20000 + dt5;
  const tRcl7 = Number.isFinite(tRcl6) ? tRcl6 + dt6 : Infinity;
  const tRcl8 = Number.isFinite(tRcl7) ? tRcl7 + dt7 : Infinity;

  const atTick = T => {
    if (T <= 0) return 0;
    if (T <= 20000) return (T / 20000) * cp20;
    if (!Number.isFinite(tRcl6)) return cp20;
    if (T <= tRcl6) return cp20 + ((T - 20000) / Math.max(1e-9, tRcl6 - 20000)) * (CUM_RCL6 - cp20);
    if (!Number.isFinite(tRcl7)) return CUM_RCL6;
    if (T <= tRcl7) return CUM_RCL6 + ((T - tRcl6) / Math.max(1e-9, tRcl7 - tRcl6)) * BAR_RCL6;
    if (!Number.isFinite(tRcl8)) return CUM_RCL7;
    if (T <= tRcl8) return CUM_RCL7 + ((T - tRcl7) / Math.max(1e-9, tRcl8 - tRcl7)) * BAR_RCL7;
    return CUM_RCL8 + (T - tRcl8) * Math.max(0, r8);
  };

  const horizons = Object.fromEntries(HORIZONS_K.map(k => [k, Math.round(atTick(k * 1000))]));
  const total200k = horizons[200];
  return {
    commit: r.commit,
    date: r.date,
    label: r.label,
    cp20,
    rclSust: [r5, r6, r7, r8],
    rotPerTick: r.rotPerTick,
    tRcl6: Number.isFinite(tRcl6) ? Math.round(tRcl6) : null,
    tRcl7: Number.isFinite(tRcl7) ? Math.round(tRcl7) : null,
    tRcl8: Number.isFinite(tRcl8) ? Math.round(tRcl8) : null,
    eff0to8: Number.isFinite(tRcl8) && tRcl8 > 0 ? Number((CUM_RCL8 / tRcl8).toFixed(2)) : 0,
    total200k,
    horizons
  };
}

function buildCombined200k(entries) {
  const k20ByCommit = new Map();
  let lastK20 = null;
  const combined = [];
  for (const e of entries) {
    if (e.bench === "3x3-20k") {
      k20ByCommit.set(e.commit, e);
      lastK20 = e;
    }
  }
  let seenLastK20 = null;
  for (const e of entries) {
    if (e.bench === "3x3-20k") {
      seenLastK20 = e;
      continue;
    }
    if (e.bench !== RUNGS_BENCH) continue;
    const matched = k20ByCommit.get(e.commit) || k20ByCommit.get(RUNG_COMMIT_ALIAS[e.commit]) || seenLastK20 || lastK20;
    combined.push(projectCommit200k(e, matched));
  }
  return combined;
}

function recordFromRungs(file, label) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(data.rungs) || data.rungs.length === 0) {
    throw new Error(`No rungs array in ${file}`);
  }
  const { commit, date, label: note } = resolveCommitMeta(data.version, label, data.date);
  const byLevel = new Map(data.rungs.map(r => [r.level, r]));
  const rclSust = [5, 6, 7, 8].map(l => Number(((byLevel.get(l) || {}).cpSust || 0).toFixed(2)));
  const entry = {
    bench: RUNGS_BENCH,
    commit,
    date,
    label: note,
    effCpPerTick: Number((data.effCpPerTick || 0).toFixed(2)),
    effRemainingCpPerTick: Number((data.effRemainingCpPerTick || 0).toFixed(2)),
    tProj5to8: data.tProj5to8 != null ? Math.round(data.tProj5to8) : null,
    tProj0to8: data.tProj0to8 != null ? Math.round(data.tProj0to8) : null,
    rclSust,
    rotPerTick: Number((data.rotPerTick || 0).toFixed(2))
  };
  if (data.t20kProgress != null) entry.t20kProgress = Math.round(data.t20kProgress);

  const entries = loadEntries().filter(e => !(e.bench === entry.bench && e.commit === entry.commit));
  const k20Idx = entries.findIndex(e => e.bench === "3x3-20k" && e.commit === entry.commit);
  if (k20Idx !== -1) {
    entries.splice(k20Idx + 1, 0, entry);
  } else {
    entries.push(entry);
  }
  saveEntries(entries);
  const k = entry.tProj0to8 != null ? `${(entry.tProj0to8 / 1000).toFixed(1)}k` : "inf";
  console.log(`recorded ${entry.bench} ${entry.commit}: eff=${entry.effCpPerTick.toFixed(1)} cp/t (0->RCL8=${k})`);
  return entries;
}

const V2_BENCH = "3x3-v2";
const GCL_OPEN_BENCH = "3x3-gcl-open";
const GCL_RCL8_BENCH = "3x3-gcl-rcl8";
const isGclBench = name => name === GCL_OPEN_BENCH || name === GCL_RCL8_BENCH;

const RACE_CORNER_BENCH = "rcl8-corner";
const RACE_CENTER_BENCH = "rcl8-center";
const isRaceBench = name => name === RACE_CORNER_BENCH || name === RACE_CENTER_BENCH;

/** Ticks until every room is level 8: lower is better. An unfinished race has no score and is not recorded. */
function recordFromRace(file, label) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!isRaceBench(data.bench)) throw new Error(`Unsupported race bench "${data.bench}" in ${file}`);
  if (!data.finished) throw new Error(`${file} did not finish (${data.donePct}% of the points): nothing to record`);
  const { commit, date, label: note } = resolveCommitMeta(data.version, label, data.date);
  const entry = {
    bench: data.bench,
    commit,
    date,
    label: note,
    score: data.score,
    floor: data.floor,
    firstTop: data.firstTop,
    allSpawns: Math.max(...Object.values(data.spawns)),
    intentCpuPerTick: data.intentCpuPerTick,
    simTicks: data.simTicks,
    errors: data.errors
  };
  const entries = loadEntries().filter(e => !(e.bench === entry.bench && e.commit === entry.commit));
  entries.push(entry);
  saveEntries(entries);
  console.log(`recorded ${entry.bench} ${entry.commit}: every room level 8 at tick ${entry.score.toLocaleString()}`);
  return entries;
}

function raceSection(pts) {
  const lines = ["Ticks until all nine rooms are level 8. **Lower is better.** Floor: every source mined in full from tick 0 and all of it upgraded.", ""];
  lines.push("| Commit | Date | All rooms level 8 | Times the floor | First room level 8 | Spawn in every room | Intent CPU/t | Errors | Note |");
  lines.push("|---|---|---:|---:|---:|---:|---:|---:|---|");
  for (const p of pts) {
    lines.push(
      `| \`${p.commit}\` | ${p.date} | **${fmtK(p.score)}** | ${(p.score / p.floor).toFixed(2)} | ${fmtK(p.firstTop)} | ${fmtK(p.allSpawns)} | ${p.intentCpuPerTick.toFixed(1)} | ${p.errors} | ${p.label} |`
    );
  }
  lines.push("");
  return lines;
}

function recordFromGcl(file, label) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const bench = data.bench;
  if (!isGclBench(bench)) {
    throw new Error(`Unsupported GCL bench "${bench}" in ${file}`);
  }
  const { commit, date, label: note } = resolveCommitMeta(data.version, label, data.date);
  const entry = {
    bench,
    commit,
    date,
    label: note,
    ticks: Math.round(data.ticks || 0),
    gclLevelStart: data.gclLevelStart || 30,
    cpuPrice: data.cpuPrice != null ? data.cpuPrice : 3,
    gclDelta: Math.round(data.gclDelta || 0),
    gclPerTick: Number((data.gclPerTick || 0).toFixed(2)),
    netGcl: Math.round(data.netGcl || 0),
    netGclPerTick: Number((data.netGclPerTick || 0).toFixed(2)),
    intentCpuPerTick: Number((data.intentCpuPerTick || 0).toFixed(2)),
    gclPerIntentCpu: Number((data.gclPerIntentCpu || 0).toFixed(2)),
    ownedRoomsEnd: data.ownedRoomsEnd || 1,
    totalSpawnsEnd: data.totalSpawnsEnd || 1,
    terminalsEnd: data.terminalsEnd || 0,
    harvestPctCeil: Number((data.harvestPctCeil || 0).toFixed(1)),
    rotPerTick: Number((data.rotPerTick || 0).toFixed(2)),
    terminalTaxPerTick: Number((data.terminalTaxPerTick || 0).toFixed(2)),
    reverseSends: data.reverseSends || 0
  };

  const entries = loadEntries().filter(e => !(e.bench === entry.bench && e.commit === entry.commit));
  entries.push(entry);
  saveEntries(entries);
  console.log(
    `recorded ${entry.bench} ${entry.commit}: netGCL=${fmtM(entry.netGcl)} rawGCL=${fmtM(entry.gclDelta)} (${entry.gclPerTick}/t, iCPU=${entry.intentCpuPerTick}, rooms=${entry.ownedRoomsEnd})`
  );
  return entries;
}

function recordFromV2(file, label) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(data.rungs) || data.rungs.length === 0) {
    throw new Error(`No rungs array in ${file}`);
  }
  const { commit, date, label: note } = resolveCommitMeta(data.version, label, data.date);
  const byLevel = new Map(data.rungs.map(r => [r.level, r]));
  const rclSust = [5, 6, 7, 8].map(l => Number(((byLevel.get(l) || {}).cpSust || 0).toFixed(2)));
  const entry = {
    bench: V2_BENCH,
    commit,
    date,
    label: note,
    cpuPrice: data.cpuPrice != null ? data.cpuPrice : 3,
    total200k: Math.round(data.total200k || 0),
    netTotal200k: Math.round(data.netTotal200k || 0),
    tRcl8: data.tRcl8 != null ? Math.round(data.tRcl8) : null,
    eff0to8: Number((data.eff0to8 || 0).toFixed(2)),
    weightedNetVal: Number(((data.weightedR57 || {}).netVal || 0).toFixed(2)),
    weightedIntentCpu: Number(((data.weightedR57 || {}).intentCpu || 0).toFixed(2)),
    rclSust,
    rotPerTick: Number((data.rotPerTick || 0).toFixed(2))
  };

  const entries = loadEntries().filter(e => !(e.bench === entry.bench && e.commit === entry.commit));
  entries.push(entry);
  saveEntries(entries);
  console.log(
    `recorded ${entry.bench} ${entry.commit}: net200k=${fmtM(entry.netTotal200k)} raw200k=${fmtM(entry.total200k)} R5-7=${entry.weightedNetVal}/t (iCPU=${entry.weightedIntentCpu})`
  );
  return entries;
}

function asciiChart(title, points) {
  if (!points.length) return "";
  if (isRaceBench(title)) {
    const lines = points.map(p => `  ${p.commit.padEnd(8)} ${fmtK(p.score).padStart(6)} ticks  ${p.label}`);
    return [`\n${title} (ticks until every room is level 8, lower is better)`, ...lines].join("\n");
  }
  if (isGclBench(title)) {
    const max = Math.max(...points.map(p => Math.max(0, p.netGcl || 0)), 1);
    const width = 36;
    const lines = [`\n${title} (CPU-Net Global ΔGCL)`];
    for (const p of points) {
      const valNum = p.netGcl || 0;
      const barLen = Math.max(1, Math.round((Math.max(0, valNum) / max) * width));
      const bar = "█".repeat(barLen).padEnd(width);
      const val = `${(valNum / 1e6).toFixed(2)}M`.padStart(7);
      const raw = ` (raw ${(p.gclDelta / 1e6).toFixed(2)}M, ${p.ownedRoomsEnd || 1}rm)`;
      lines.push(`  ${p.commit.padEnd(8)} ${bar} ${val}${raw.padEnd(20)} ${p.label}`);
    }
    return lines.join("\n");
  }
  if (title === V2_BENCH) {
    const max = Math.max(...points.map(p => p.netTotal200k || 0), 1);
    const width = 36;
    const lines = [`\n${title} (CPU-Net Projected Total @ 200k)`];
    for (const p of points) {
      const valNum = p.netTotal200k || 0;
      const barLen = Math.max(1, Math.round((valNum / max) * width));
      const bar = "█".repeat(barLen).padEnd(width);
      const val = `${(valNum / 1e6).toFixed(2)}M`.padStart(7);
      const raw = ` (raw ${(p.total200k / 1e6).toFixed(1)}M)`;
      lines.push(`  ${p.commit.padEnd(8)} ${bar} ${val}${raw.padEnd(14)} ${p.label}`);
    }
    return lines.join("\n");
  }
  if (title === COMBINED_BENCH) {
    const max = Math.max(...points.map(p => p.total200k || 0), 1);
    const width = 36;
    const lines = [`\n${title} (Projected Total @ 200k)`];
    for (const p of points) {
      const valNum = p.total200k || 0;
      const barLen = Math.max(1, Math.round((valNum / max) * width));
      const bar = "█".repeat(barLen).padEnd(width);
      const val = `${(valNum / 1e6).toFixed(2)}M`.padStart(7);
      const proj = p.tRcl8 != null ? ` (R8@${(p.tRcl8 / 1000).toFixed(0)}k)` : " (R8@inf)";
      lines.push(`  ${p.commit.padEnd(8)} ${bar} ${val}${proj.padEnd(12)} ${p.label}`);
    }
    return lines.join("\n");
  }
  if (title === RUNGS_BENCH) {
    const max = Math.max(...points.map(p => p.effCpPerTick || 0), 1);
    const width = 36;
    const lines = [`\n${title}`];
    for (const p of points) {
      const rate = p.effCpPerTick || 0;
      const barLen = Math.max(1, Math.round((rate / max) * width));
      const bar = "█".repeat(barLen).padEnd(width);
      const val = `${rate.toFixed(1)}`.padStart(6);
      const proj = p.tProj0to8 != null ? ` (${(p.tProj0to8 / 1000).toFixed(0)}k)` : "";
      lines.push(`  ${p.commit.padEnd(8)} ${bar} ${val}${proj.padEnd(10)} ${p.label}`);
    }
    return lines.join("\n");
  }
  const max = Math.max(...points.map(profitOf), 1);
  const width = 36;
  const lines = [`\n${title}`];
  for (const p of points) {
    const valNum = profitOf(p);
    const barLen = Math.max(1, Math.round((valNum / max) * width));
    const bar = "█".repeat(barLen).padEnd(width);
    const val = `${Math.round(valNum / 1000)}k`.padStart(6);
    const r = profitRateOf(p);
    const rate = r ? ` (${r.toFixed(1)}/t)` : "";
    lines.push(`  ${p.commit.padEnd(8)} ${bar} ${val}${rate.padEnd(10)} ${p.label}`);
  }
  return lines.join("\n");
}

function benchOrder(a, b) {
  const rank = name => {
    if (isRaceBench(name)) return -4;
    if (name === GCL_OPEN_BENCH) return -3;
    if (name === GCL_RCL8_BENCH) return -2;
    if (name === V2_BENCH) return -1;
    if (name === "3x3-20k") return 0;
    if (name.startsWith("3x3") && name !== RUNGS_BENCH) return 1;
    if (name === RUNGS_BENCH) return 2;
    return 3;
  };
  const ra = rank(a);
  const rb = rank(b);
  return ra !== rb ? ra - rb : a.localeCompare(b);
}

const fmtM = v => `${(v / 1e6).toFixed(2)}M`;
const fmtK = v => `${Math.round(v / 1000)}k`;

function renderMarkdownText(entries) {
  const byBench = {};
  for (const e of entries) (byBench[e.bench] ??= []).push(e);

  const sections = [
    "# Champion Profit History (CP + Construction + Bank)",
    "",
    "Sparse history of champion `Profit` (`CP + B + BankCredit`, falling back to `CP + B` for legacy entries), sustainable high-RCL throughput (`3x3-rcl5-8`), and combined `0->RCL8` projected totals (`3x3-200k`: measured `0->20k` + prorated RCL 5-7 climb + RCL 8 surplus through tick `200k`).",
    "Updated via `node scripts/profit-graph.js record records/3x3-<version>.jsonl \"<short note>\"` and `node scripts/profit-graph.js record-rungs records/rungs-<version>.json \"<short note>\"`.",
    ""
  ];

  const combined = buildCombined200k(entries);
  if (combined.length) {
    sections.push(`## ${COMBINED_BENCH}`);
    sections.push("");
    const maxM = Math.ceil(Math.max(...combined.map(p => p.total200k / 1e6), 1) * 1.12);
    if (combined.length >= 2) {
      const xs = combined.map(p => `"${p.commit}"`).join(", ");
      const ys = combined.map(p => Number((p.total200k / 1e6).toFixed(2))).join(", ");
      sections.push("```mermaid");
      sections.push("xychart-beta");
      sections.push(`    title "${COMBINED_BENCH} Projected Total @ 200k (0->20k + RCL5-8, millions)"`);
      sections.push(`    x-axis [${xs}]`);
      sections.push(`    y-axis "Projected Total (M)" 0 --> ${maxM}`);
      sections.push(`    bar [${ys}]`);
      sections.push(`    line [${ys}]`);
      sections.push("```");
      sections.push("");
    }
    sections.push("| Commit | Date | @20k | @40k | @80k | @120k | @160k | @200k | Proj 0->R8 | Eff 0->8 | RCL5/6/7/8 sust | Note |");
    sections.push("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|");
    for (const p of combined) {
      const projK = p.tRcl8 != null ? `${(p.tRcl8 / 1000).toFixed(1)}k` : "inf";
      const eff = p.eff0to8 > 0 ? p.eff0to8.toFixed(1) : "—";
      const sust = p.rclSust.map(v => Number(v).toFixed(1)).join(" / ");
      sections.push(
        `| \`${p.commit}\` | ${p.date} | ${fmtK(p.horizons[20])} | ${fmtM(p.horizons[40])} | ${fmtM(p.horizons[80])} | ${fmtM(p.horizons[120])} | ${fmtM(p.horizons[160])} | **${fmtM(p.horizons[200])}** | ${projK} | ${eff} | ${sust} | ${p.label} |`
      );
    }
    sections.push("");
  }

  const order = Object.keys(byBench).sort(benchOrder);
  for (const bench of order) {
    const pts = byBench[bench];
    sections.push(`## ${bench}`);
    sections.push("");
    if (isRaceBench(bench)) {
      sections.push(...raceSection(pts));
      continue;
    }
    if (isGclBench(bench)) {
      const maxM = Math.ceil(Math.max(...pts.map(p => Math.max(0, p.netGcl || 0) / 1e6), 1) * 1.15);
      if (pts.length >= 2) {
        const xs = pts.map(p => `"${p.commit}"`).join(", ");
        const ys = pts.map(p => Number(((p.netGcl || 0) / 1e6).toFixed(2))).join(", ");
        sections.push("```mermaid");
        sections.push("xychart-beta");
        sections.push(`    title "${bench} CPU-Net Global ΔGCL (millions)"`);
        sections.push(`    x-axis [${xs}]`);
        sections.push(`    y-axis "Net Global ΔGCL (M)" 0 --> ${maxM}`);
        sections.push(`    bar [${ys}]`);
        sections.push(`    line [${ys}]`);
        sections.push("```");
        sections.push("");
      }
      sections.push("| Commit | Date | Ticks | Net ΔGCL | Raw ΔGCL | ΔGCL/t | iCPU/t | ΔGCL/iCPU | Rooms/Sp | Harv% | Rot/t | Note |");
      sections.push("|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|");
      for (const p of pts) {
        const tK = p.ticks ? `${Math.round(p.ticks / 1000)}k` : "—";
        const net = fmtM(p.netGcl || 0);
        const raw = fmtM(p.gclDelta || 0);
        const rate = p.gclPerTick != null ? p.gclPerTick.toFixed(1) : "—";
        const icpu = p.intentCpuPerTick != null ? p.intentCpuPerTick.toFixed(2) : "—";
        const ratio = p.gclPerIntentCpu != null ? p.gclPerIntentCpu.toFixed(1) : "—";
        const rms = `${p.ownedRoomsEnd || 1}/${p.totalSpawnsEnd || 1}`;
        const harv = p.harvestPctCeil != null ? `${p.harvestPctCeil.toFixed(1)}%` : "—";
        const rot = p.rotPerTick != null ? p.rotPerTick.toFixed(2) : "—";
        sections.push(`| \`${p.commit}\` | ${p.date} | ${tK} | **${net}** | ${raw} | ${rate} | ${icpu} | ${ratio} | ${rms} | ${harv} | ${rot} | ${p.label} |`);
      }
      sections.push("");
      continue;
    }
    if (bench === V2_BENCH) {
      const maxM = Math.ceil(Math.max(...pts.map(p => (p.netTotal200k || 0) / 1e6), 1) * 1.15);
      if (pts.length >= 2) {
        const xs = pts.map(p => `"${p.commit}"`).join(", ");
        const ys = pts.map(p => Number(((p.netTotal200k || 0) / 1e6).toFixed(2))).join(", ");
        sections.push("```mermaid");
        sections.push("xychart-beta");
        sections.push(`    title "${bench} CPU-Net Projected Total @ 200k (14-src realistic 3x3, millions)"`);
        sections.push(`    x-axis [${xs}]`);
        sections.push(`    y-axis "Net Total @ 200k (M)" 0 --> ${maxM}`);
        sections.push(`    bar [${ys}]`);
        sections.push(`    line [${ys}]`);
        sections.push("```");
        sections.push("");
      }
      sections.push("| Commit | Date | Net @ 200k | Raw @ 200k | Proj 0->R8 | R5-7 NetVal/t | iCPU/t | RCL5/6/7/8 sust | Rot/t | Note |");
      sections.push("|---|---|---:|---:|---:|---:|---:|---|---:|---|");
      for (const p of pts) {
        const net = fmtM(p.netTotal200k || 0);
        const raw = fmtM(p.total200k || 0);
        const projK = p.tRcl8 != null ? `${(p.tRcl8 / 1000).toFixed(1)}k` : "inf";
        const r57 = p.weightedNetVal != null ? p.weightedNetVal.toFixed(1) : "—";
        const icpu = p.weightedIntentCpu != null ? p.weightedIntentCpu.toFixed(2) : "—";
        const sust = Array.isArray(p.rclSust) ? p.rclSust.map(v => Number(v).toFixed(1)).join(" / ") : "—";
        const rot = p.rotPerTick != null ? p.rotPerTick.toFixed(2) : "—";
        sections.push(`| \`${p.commit}\` | ${p.date} | **${net}** | ${raw} | ${projK} | ${r57} | ${icpu} | ${sust} | ${rot} | ${p.label} |`);
      }
      sections.push("");
      continue;
    }
    if (bench === RUNGS_BENCH) {
      const maxEff = Math.ceil(Math.max(...pts.map(p => p.effCpPerTick || 0), 1) * 1.15);
      if (pts.length >= 2) {
        const xs = pts.map(p => `"${p.commit}"`).join(", ");
        const ys = pts.map(p => Number((p.effCpPerTick || 0).toFixed(1))).join(", ");
        sections.push("```mermaid");
        sections.push("xychart-beta");
        sections.push(`    title "${bench} Effective RCL5->8 CP/t"`);
        sections.push(`    x-axis [${xs}]`);
        sections.push(`    y-axis "Eff CP/t" 0 --> ${maxEff}`);
        sections.push(`    bar [${ys}]`);
        sections.push(`    line [${ys}]`);
        sections.push("```");
        sections.push("");
      }
      sections.push("| Commit | Date | Eff RCL5->8 CP/t | Proj 0->RCL8 (k ticks) | RCL5/6/7/8 sust | Rot/t | Note |");
      sections.push("|---|---|---:|---:|---|---:|---|");
      for (const p of pts) {
        const eff = p.effCpPerTick != null ? p.effCpPerTick.toFixed(1) : "—";
        const projK = p.tProj0to8 != null ? (p.tProj0to8 / 1000).toFixed(1) : "inf";
        const sust = Array.isArray(p.rclSust) ? p.rclSust.map(v => Number(v).toFixed(1)).join(" / ") : "—";
        const rot = p.rotPerTick != null ? p.rotPerTick.toFixed(2) : "—";
        sections.push(`| \`${p.commit}\` | ${p.date} | ${eff} | ${projK} | ${sust} | ${rot} | ${p.label} |`);
      }
      sections.push("");
      continue;
    }

    const maxK = Math.ceil(Math.max(...pts.map(p => profitOf(p) / 1000)) * 1.15);
    if (pts.length >= 2) {
      const xs = pts.map(p => `"${p.commit}"`).join(", ");
      const ys = pts.map(p => Math.round(profitOf(p) / 1000)).join(", ");
      sections.push("```mermaid");
      sections.push("xychart-beta");
      sections.push(`    title "${bench} Champion Profit (CP + Construction + Bank, thousands)"`);
      sections.push(`    x-axis [${xs}]`);
      sections.push(`    y-axis "Profit (k)" 0 --> ${maxK}`);
      sections.push(`    bar [${ys}]`);
      sections.push(`    line [${ys}]`);
      sections.push("```");
      sections.push("");
    }
    sections.push("| Commit | Date | Profit | Profit / tick | CP + B | Bank credit | Rot / tick | Note |");
    sections.push("|---|---|---:|---:|---:|---:|---:|---|");
    for (const p of pts) {
      const prof = profitOf(p).toLocaleString();
      const rate = profitRateOf(p) != null ? profitRateOf(p).toFixed(1) : "—";
      const bank = p.bankCredit != null ? `${p.bankCredit >= 0 ? "+" : ""}${p.bankCredit.toLocaleString()}` : "—";
      const rot = p.rotPerTick != null ? p.rotPerTick.toFixed(1) : "—";
      sections.push(`| \`${p.commit}\` | ${p.date} | ${prof} | ${rate} | ${p.cpb.toLocaleString()} | ${bank} | ${rot} | ${p.label} |`);
    }
    sections.push("");
  }

  return sections.join("\n");
}

function renderMarkdown(entries, docFile = DOC) {
  fs.mkdirSync(path.dirname(docFile), { recursive: true });
  fs.writeFileSync(docFile, renderMarkdownText(entries));
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  let entries;
  if (cmd === "record" && rest[0]) {
    entries = recordFromJsonl(rest[0], rest.slice(1).join(" "));
  } else if (cmd === "record-rungs" && rest[0]) {
    entries = recordFromRungs(rest[0], rest.slice(1).join(" "));
  } else if (cmd === "record-v2" && rest[0]) {
    entries = recordFromV2(rest[0], rest.slice(1).join(" "));
  } else if (cmd === "record-race" && rest[0]) {
    entries = recordFromRace(rest[0], rest.slice(1).join(" "));
  } else if (cmd === "record-gcl" && rest[0]) {
    entries = recordFromGcl(rest[0], rest.slice(1).join(" "));
  } else {
    entries = loadEntries();
  }
  renderMarkdown(entries);
  const combined = buildCombined200k(entries);
  if (combined.length) console.log(asciiChart(COMBINED_BENCH, combined));
  const byBench = {};
  for (const e of entries) (byBench[e.bench] ??= []).push(e);
  for (const [bench, pts] of Object.entries(byBench).sort(([a], [b]) => benchOrder(a, b))) {
    console.log(asciiChart(bench, pts));
  }
  console.log(`\nwrote ${path.relative(process.cwd(), DOC)}`);
}

module.exports = {
  RUNGS_BENCH,
  COMBINED_BENCH,
  V2_BENCH,
  GCL_OPEN_BENCH,
  GCL_RCL8_BENCH,
  projectCommit200k,
  buildCombined200k,
  recordFromRungs,
  recordFromV2,
  recordFromGcl,
  recordFromRace,
  renderMarkdownText,
  asciiChart,
  benchOrder
};

if (require.main === module) {
  main();
}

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

const profitOf = p => (p.profit != null ? p.profit : p.cpb);
const profitRateOf = p => (p.profitPerTick != null ? p.profitPerTick : p.cpbPerTick);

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

  const entries = loadEntries().filter(e => !(e.bench === entry.bench && e.commit === entry.commit));
  entries.push(entry);
  saveEntries(entries);
  const k = entry.tProj0to8 != null ? `${(entry.tProj0to8 / 1000).toFixed(1)}k` : "inf";
  console.log(`recorded ${entry.bench} ${entry.commit}: eff=${entry.effCpPerTick.toFixed(1)} cp/t (0->RCL8=${k})`);
  return entries;
}

function asciiChart(title, points) {
  if (!points.length) return "";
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
    if (name === "3x3-20k") return 0;
    if (name.startsWith("3x3") && name !== RUNGS_BENCH) return 1;
    if (name === RUNGS_BENCH) return 2;
    return 3;
  };
  const ra = rank(a);
  const rb = rank(b);
  return ra !== rb ? ra - rb : a.localeCompare(b);
}

function renderMarkdownText(entries) {
  const byBench = {};
  for (const e of entries) (byBench[e.bench] ??= []).push(e);

  const sections = [
    "# Champion Profit History (CP + Construction + Bank)",
    "",
    "Sparse history of champion `Profit` (`CP + B + BankCredit`, falling back to `CP + B` for legacy entries) across commits and sustainable high-RCL throughput (`3x3-rcl5-8`: `Eff RCL5->8 CP/t` + per-rung `RCL5/6/7/8 cp_sust`).",
    "Updated via `node scripts/profit-graph.js record records/3x3-<version>.jsonl \"<short note>\"` and `node scripts/profit-graph.js record-rungs records/rungs-<version>.json \"<short note>\"`.",
    ""
  ];

  const order = Object.keys(byBench).sort(benchOrder);
  for (const bench of order) {
    const pts = byBench[bench];
    sections.push(`## ${bench}`);
    sections.push("");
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
  } else {
    entries = loadEntries();
  }
  renderMarkdown(entries);
  const byBench = {};
  for (const e of entries) (byBench[e.bench] ??= []).push(e);
  for (const [bench, pts] of Object.entries(byBench).sort(([a], [b]) => benchOrder(a, b))) {
    console.log(asciiChart(bench, pts));
  }
  console.log(`\nwrote ${path.relative(process.cwd(), DOC)}`);
}

module.exports = { RUNGS_BENCH, recordFromRungs, renderMarkdownText, asciiChart, benchOrder };

if (require.main === module) {
  main();
}

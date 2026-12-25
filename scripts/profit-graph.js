/**
 * Track and graph "profit" (CP + construction) of champion commits over time.
 *
 *   npm run profit:graph                                   render ASCII chart + refresh docs/CHAMPIONS.md
 *   node scripts/profit-graph.js record <3x3.jsonl> [note] record a 3x3 run from its jsonl log
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { bankCredit, profitScore } = require("../test/sim/profit");

const DATA = path.resolve(__dirname, "../docs/champions.jsonl");
const DOC = path.resolve(__dirname, "../docs/CHAMPIONS.md");

function loadEntries() {
  if (!fs.existsSync(DATA)) return [];
  return fs
    .readFileSync(DATA, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(l => JSON.parse(l));
}

function saveEntries(entries) {
  fs.writeFileSync(DATA, entries.map(e => JSON.stringify(e)).join("\n") + "\n");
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
  const commit = (meta.version || execSync("git rev-parse --short HEAD").toString().trim()).replace(/-dirty$/, "");
  let date = new Date().toISOString().slice(0, 10);
  let subject = label || "";
  try {
    date = execSync(`git show -s --format=%cs ${commit}`).toString().trim() || date;
    if (!subject) subject = execSync(`git show -s --format=%s ${commit}`).toString().trim();
  } catch {
    // commit not in local git; keep fallback
  }

  const bankStart = meta.bankStart || 0;
  const bankEnd = last.bankEnergy || 0;
  const bank = Math.round(bankCredit(bankStart, bankEnd, last.rcl));
  const cpb = Math.round(last.cp + built);
  const profit = Math.round(profitScore({ cp: last.cp, built, bankStart, bankEnd, rcl: last.rcl }));
  const entry = {
    bench: `3x3-${Math.round(ticks / 1000)}k`,
    commit,
    date,
    label: subject.slice(0, 60),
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

function asciiChart(title, points) {
  if (!points.length) return "";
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

function renderMarkdown(entries) {
  const byBench = {};
  for (const e of entries) (byBench[e.bench] ??= []).push(e);

  const sections = [
    "# Champion Profit History (CP + Construction + Bank)",
    "",
    "Sparse history of champion `Profit` (`CP + B + BankCredit`, falling back to `CP + B` for legacy entries) across commits.",
    "Updated via `node scripts/profit-graph.js record records/3x3-<version>.jsonl \"<short note>\"`.",
    ""
  ];

  const order = Object.keys(byBench).sort((a, b) => (a.startsWith("3x3") ? -1 : b.startsWith("3x3") ? 1 : a.localeCompare(b)));
  for (const bench of order) {
    const pts = byBench[bench];
    const maxK = Math.ceil(Math.max(...pts.map(p => profitOf(p) / 1000)) * 1.15);
    sections.push(`## ${bench}`);
    sections.push("");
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

  fs.writeFileSync(DOC, sections.join("\n"));
}

const [cmd, ...rest] = process.argv.slice(2);
const entries = cmd === "record" && rest[0] ? recordFromJsonl(rest[0], rest.slice(1).join(" ")) : loadEntries();
renderMarkdown(entries);
const byBench = {};
for (const e of entries) (byBench[e.bench] ??= []).push(e);
for (const [bench, pts] of Object.entries(byBench)) console.log(asciiChart(bench, pts));
console.log(`\nwrote ${path.relative(process.cwd(), DOC)}`);

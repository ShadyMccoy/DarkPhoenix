#!/usr/bin/env node
/**
 * Reads exported RawMemory market log segments (90-99, JSON or JSONL) and prints summary tables
 * for fills, order churn, and top-of-book spreads to tune postOffer/postBid strategy.
 *
 *   node scripts/market-segments.js <dump.json|dump.jsonl>
 *
 * Accepted input formats:
 *   1. JSON object mapping segment id ("90".."99") to raw segment string (e.g. from Screeps API/console export)
 *   2. Raw JSONL file containing records emitted by src/ops/marketLog.ts
 */
"use strict";

const fs = require("fs");
require("../test/register-esbuild.js");
Object.assign(global, require("@screeps/common/lib/constants"));
const {
  MARKET_DATA_END,
  MARKET_DATA_START,
  MARKET_META_SEGMENT,
  parseMarketLogSegments
} = require("../src/ops/marketLog.ts");
const { median } = require("../src/ops/worth.ts");

const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/market-segments.js <dump.json|dump.jsonl>");
  process.exit(1);
}

const raw = fs.readFileSync(file, "utf8").trim();
let meta = null;
let records = [];

if (raw.startsWith("{") && !raw.includes('\n{"k":')) {
  const parsed = JSON.parse(raw);
  if (parsed.k) {
    records = [parsed];
  } else {
    const segs = {};
    if (parsed[String(MARKET_META_SEGMENT)]) {
      try {
        meta = JSON.parse(parsed[String(MARKET_META_SEGMENT)]);
      } catch {
        meta = null;
      }
    }
    for (let id = MARKET_DATA_START; id <= MARKET_DATA_END; id++) {
      if (typeof parsed[String(id)] === "string") segs[id] = parsed[String(id)];
    }
    records = parseMarketLogSegments(segs);
  }
} else {
  records = parseMarketLogSegments({ [MARKET_DATA_START]: raw });
}

if (records.length === 0) {
  console.log("No market log records found.");
  process.exit(0);
}

const snaps = records.filter(r => r.k === "s");
const fills = records.filter(r => r.k === "f");
const orders = records.filter(r => r.k === "o");
const minT = records[0].t;
const maxT = records[records.length - 1].t;

console.log(`Market Segment Log — ${records.length} records (t=${minT}..${maxT}, span=${maxT - minT} ticks)`);
console.log(`Counts: snapshots=${snaps.length}, fills=${fills.length}, orderEvents=${orders.length}`);
if (meta) {
  const usedBytes = Object.values(meta.segs || {}).reduce((s, v) => s + (v.bytes || 0), 0);
  console.log(`Meta: head=seg${meta.head}, stored=${usedBytes.toLocaleString()} bytes across ${Object.keys(meta.segs || {}).length} data segment(s)`);
}

if (snaps.length > 0) {
  const firstC = snaps[0].c;
  const lastC = snaps[snaps.length - 1].c;
  console.log(`Credits: ${firstC.toLocaleString()} -> ${lastC.toLocaleString()} (delta ${(lastC - firstC).toLocaleString()})\n`);

  const byRes = {};
  for (const s of snaps) {
    for (const [res, row] of Object.entries(s.b || {})) {
      if (!byRes[res]) byRes[res] = { bids: [], asks: [], hists: [], bidVol: [], askVol: [] };
      const st = byRes[res];
      if (row[0] !== null) st.bids.push(row[0]);
      st.bidVol.push(row[3] || 0);
      if (row[4] !== null) st.asks.push(row[4]);
      st.askVol.push(row[7] || 0);
      if (row[8] !== null) st.hists.push(row[8]);
    }
  }
  const bookRows = {};
  for (const [res, st] of Object.entries(byRes)) {
    bookRows[res] = {
      snaps: Math.max(st.bids.length, st.asks.length, st.hists.length),
      "bid med": st.bids.length ? +median(st.bids).toFixed(3) : "-",
      "bid vol": st.bidVol.length ? Math.round(median(st.bidVol)) : 0,
      "ask med": st.asks.length ? +median(st.asks).toFixed(3) : "-",
      "ask vol": st.askVol.length ? Math.round(median(st.askVol)) : 0,
      "hist med": st.hists.length ? +median(st.hists).toFixed(3) : "-"
    };
  }
  console.log("=== Top-of-Book Snapshots ===");
  console.table(bookRows);
}

if (fills.length > 0) {
  const byRes = {};
  for (const f of fills) {
    const key = `${f.r}:${f.d === "in" ? "BUY" : "SELL"}`;
    if (!byRes[key]) byRes[key] = { count: 0, units: 0, notional: 0, rngSum: 0, rngCount: 0 };
    const st = byRes[key];
    st.count++;
    st.units += f.a;
    st.notional += f.a * f.p;
    if (typeof f.rng === "number") {
      st.rngSum += f.rng;
      st.rngCount++;
    }
  }
  const fillRows = {};
  for (const [key, st] of Object.entries(byRes)) {
    fillRows[key] = {
      fills: st.count,
      units: st.units,
      vwap: st.units > 0 ? +(st.notional / st.units).toFixed(3) : "-",
      notional: Math.round(st.notional),
      "avg rng": st.rngCount > 0 ? +(st.rngSum / st.rngCount).toFixed(1) : "-"
    };
  }
  console.log("\n=== Actual Fills ===");
  console.table(fillRows);
}

if (orders.length > 0) {
  const churn = {};
  for (const o of orders) {
    const key = `${o.r}:${o.ty === "b" ? "BID" : "OFFER"}`;
    if (!churn[key]) churn[key] = { new: 0, chg: 0, gone: 0 };
    churn[key][o.act]++;
  }
  console.log("\n=== Order Activity / Churn ===");
  console.table(churn);
}

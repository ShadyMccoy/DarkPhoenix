import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/* eslint-disable @typescript-eslint/no-var-requires */
const { makeGrid, worldStats, ROOM_SPECS } = require("../../test/sim/world3x3v2");
const {
  DEFAULT_CPU_PRICE,
  RAW_MINERAL_CREDIT_CAP,
  resourcePrice,
  nonEnergyStockOf,
  resourceCredit,
  netValuePerTick,
  cpuSensitivity
} = require("../../test/sim/profit");
const { summarizeV2 } = require("../../scripts/audit-v2");
const { V2_BENCH, renderMarkdownText } = require("../../scripts/profit-graph");

describe("3x3-v2 world geometry and invariants", () => {
  it("has 14 realistic sources (2 home + 12 remote) with swamps and walls", () => {
    const stats = worldStats();
    assert.equal(stats.totalSources, 14);
    assert.equal(stats.maxHarvestEt, 140);
    assert.equal(stats.perRoom.W1N1.sources, 2);
    assert.isAbove(stats.perRoom.W1N0.swampPct, 10);
    assert.isAbove(stats.perRoom.W1N1.wallPct, 15);
  });

  it("maintains exact exit symmetry across all adjacent room borders and seals outer perimeter", () => {
    for (let rx = 0; rx < 3; rx++) {
      for (let ry = 0; ry < 3; ry++) {
        const a = makeGrid(rx, ry, ROOM_SPECS[`W${rx}N${ry}`]);
        if (ry === 2) assert.isTrue(a[0].split("").every(c => c === "#"), `outer north W${rx}N${ry}`);
        if (ry === 0) assert.isTrue(a[49].split("").every(c => c === "#"), `outer south W${rx}N${ry}`);
        if (rx === 2) assert.isTrue(a.every(row => row[0] === "#"), `outer west W${rx}N${ry}`);
        if (rx === 0) assert.isTrue(a.every(row => row[49] === "#"), `outer east W${rx}N${ry}`);

        if (ry < 2) {
          const b = makeGrid(rx, ry + 1, ROOM_SPECS[`W${rx}N${ry + 1}`]);
          for (let x = 0; x < 50; x++) {
            assert.equal(a[0][x] === "#", b[49][x] === "#", `N/S mismatch W${rx}N${ry} x=${x}`);
          }
        }
        if (rx < 2) {
          const b = makeGrid(rx + 1, ry, ROOM_SPECS[`W${rx + 1}N${ry}`]);
          for (let y = 0; y < 50; y++) {
            assert.equal(a[y][0] === "#", b[y][49] === "#", `W/E mismatch W${rx}N${ry} y=${y}`);
          }
        }
      }
    }
  });
});

describe("profit.js CPU and mineral valuation", () => {
  it("prices deterministic intentCpu and returns 0/3/6 sensitivity grid", () => {
    assert.equal(DEFAULT_CPU_PRICE, 3.0);
    assert.closeTo(netValuePerTick({ cpSust: 70, intentCpuPerTick: 8, cpuPrice: 3 }), 46, 1e-6);
    assert.closeTo(netValuePerTick({ cpSust: 70, builtPerTick: 10, intentCpuPerTick: 8, cpuPrice: 3 }), 56, 1e-6);
    const grid = cpuSensitivity({ cpSust: 70, builtPerTick: 4, mineralCreditPerTick: 2, intentCpuPerTick: 5 });
    assert.deepEqual(grid, { 0: 76, 3: 61, 6: 46 });
  });

  it("credits net mineral/boost production while capping raw mineral hoarding", () => {
    const stock = nonEnergyStockOf(
      [
        { room: "W1N1", type: "storage", store: { energy: 50000, H: 12000 } },
        { room: "W1N1", type: "terminal", store: { XGH2O: 500 } },
        { room: "W1N2", type: "storage", store: { H: 99999 } }
      ],
      "W1N1"
    );
    assert.deepEqual(stock, { H: 12000, XGH2O: 500 });

    const capped = resourceCredit({ H: 0 }, { H: RAW_MINERAL_CREDIT_CAP * 2 });
    assert.equal(capped, RAW_MINERAL_CREDIT_CAP * resourcePrice("H"));

    const boostCredit = resourceCredit({ XGH2O: 0 }, { XGH2O: 1000 });
    assert.equal(boostCredit, 1000 * resourcePrice("XGH2O"));
  });
});

describe("audit-v2 summary and profit-graph 3x3-v2 rendering", () => {
  it("computes 0->200k raw & CPU-net totals and weighted RCL5-7 NetVal", () => {
    const sum = summarizeV2({
      opening: { cp20k: 700000, intentCpu20k: 4.5, tReachRcl5: 20000 },
      rungs: [
        { level: 5, cpSust: 50, intentCpuSs: 6.0, mineralCreditSs: 0, rotSs: 8, tProj: 25000 },
        { level: 6, cpSust: 60, intentCpuSs: 6.5, mineralCreditSs: 0, rotSs: 9, tProj: 62000 },
        { level: 7, cpSust: 85, intentCpuSs: 8.0, mineralCreditSs: 0, rotSs: 10, tProj: 130000 },
        { level: 8, cpSust: 95, intentCpuSs: 7.0, mineralCreditSs: 0, rotSs: 10, tProj: 8000 }
      ],
      cpuPrice: 3.0
    });
    assert.equal(sum.tRcl6, 45000);
    assert.equal(sum.tRcl7, 107000);
    assert.equal(sum.tRcl8, 237000);
    assert.isAbove(sum.total200k, 12_000_000);
    assert.isBelow(sum.netTotal200k, sum.total200k);
    assert.isAbove(sum.weightedR57.netVal, 50);
  });

  it("renders 3x3-v2 section cleanly in profit-graph markdown and records v2 json", () => {
    const md = renderMarkdownText([
      {
        bench: V2_BENCH,
        commit: "abc1234",
        date: "2026-12-26",
        label: "v2 baseline",
        total200k: 13200000,
        netTotal200k: 9400000,
        tRcl8: 225000,
        eff0to8: 72.8,
        weightedNetVal: 54.2,
        weightedIntentCpu: 7.1,
        rclSust: [52, 58, 80, 92],
        rotPerTick: 9.5,
        cpuPrice: 3
      }
    ]);
    assert.include(md, `## ${V2_BENCH}`);
    assert.include(md, "9.40M");
    assert.include(md, "13.20M");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-v2-test-"));
    try {
      const v2Json = path.join(tmpDir, "v2.json");
      fs.writeFileSync(
        v2Json,
        JSON.stringify({
          version: "abc1234",
          date: "2026-12-26",
          cpuPrice: 3,
          total200k: 13200000,
          netTotal200k: 9400000,
          tRcl8: 225000,
          eff0to8: 72.8,
          rotPerTick: 9.5,
          weightedR57: { cpSust: 75.5, intentCpu: 7.1, netVal: 54.2 },
          rungs: [
            { level: 5, cpSust: 52 },
            { level: 6, cpSust: 58 },
            { level: 7, cpSust: 80 },
            { level: 8, cpSust: 92 }
          ]
        })
      );
      process.env.CHAMPIONS_DATA = path.join(tmpDir, "champions.jsonl");
      process.env.CHAMPIONS_DOC = path.join(tmpDir, "CHAMPIONS.md");
      delete require.cache[require.resolve("../../scripts/profit-graph")];
      const pg = require("../../scripts/profit-graph");
      pg.recordFromV2(v2Json, "unit v2");
      const saved = JSON.parse(fs.readFileSync(process.env.CHAMPIONS_DATA, "utf8").trim());
      assert.equal(saved.bench, V2_BENCH);
      assert.equal(saved.netTotal200k, 9400000);
    } finally {
      delete process.env.CHAMPIONS_DATA;
      delete process.env.CHAMPIONS_DOC;
      delete require.cache[require.resolve("../../scripts/profit-graph")];
      for (const f of fs.readdirSync(tmpDir)) fs.unlinkSync(path.join(tmpDir, f));
      fs.rmdirSync(tmpDir);
    }
  });
});

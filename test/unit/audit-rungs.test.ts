import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/* eslint-disable @typescript-eslint/no-var-requires */
const {
  RCL5_TO_8_CP,
  cpSustainable,
  projectRung,
  summarizeProjection,
  verifyRcl8Cap,
  getUserGcl
} = require("../../scripts/audit-rungs");
const {
  COMBINED_BENCH,
  projectCommit200k,
  buildCombined200k,
  renderMarkdownText,
  asciiChart
} = require("../../scripts/profit-graph");

describe("audit-rungs math and RCL8 physics cap", () => {
  it("penalizes bank drain and gives 0 credit for surplus at RCL5-7", () => {
    assert.equal(cpSustainable(5, 50, -12), 38);
    assert.equal(cpSustainable(6, 50, 20), 50);
    assert.equal(cpSustainable(7, 45, 0), 45);
  });

  it("caps upgrade at 15 CP/t and credits banked surplus at RCL8", () => {
    assert.equal(cpSustainable(8, 22, 30), 45);
    assert.equal(cpSustainable(8, 12, 30), 42);
    assert.equal(cpSustainable(8, 15, -5), 15);
  });

  it("projects rung duration and guards non-positive sustainable rate", () => {
    const p5 = projectRung({ level: 5, tTrans: 3000, tSteady: 5000, remCp: 1000000, cpSs: 50, bufDeltaSs: -10 });
    assert.equal(p5.cpSust, 40);
    assert.equal(p5.tRem, 25000);
    assert.equal(p5.tProj, 33000);

    const stalled = projectRung({ level: 6, tTrans: 3000, tSteady: 5000, remCp: 500000, cpSs: 5, bufDeltaSs: -5 });
    assert.equal(stalled.cpSust, 0);
    assert.equal(stalled.tProj, Infinity);
  });

  it("computes effective RCL5->8 CP/t both from full bar and remaining progress", () => {
    assert.equal(RCL5_TO_8_CP, 15795000);
    const summary = summarizeProjection(
      [
        { level: 5, tProj: 30000, rotSs: 10 },
        { level: 6, tProj: 70000, rotSs: 12 },
        { level: 7, tProj: 200000, rotSs: 14 },
        { level: 8, tProj: 8000, rotSs: 4 }
      ],
      195000,
      20000
    );
    assert.equal(summary.tProj5to8, 300000);
    assert.equal(summary.tProj0to8, 320000);
    assert.equal(summary.remainingFromT20k, 15600000);
    assert.closeTo(summary.effCpPerTick, 15795000 / 300000, 1e-6);
    assert.closeTo(summary.effRemainingCpPerTick, 15600000 / 300000, 1e-6);
    assert.equal(summary.rotPerTick, 10);
  });

  it("verifies FastSim enforces RCL8 15 CP/t upgradeController cap via gcl delta", () => {
    const res = verifyRcl8Cap();
    assert.equal(res.cap, 15);
    assert.equal(res.actualGclDelta, 15);
    assert.equal(res.capEnforced, true);
  });

  it("reads GCL from sim.users[userId] when loadSnapshot detaches sim.user", () => {
    assert.equal(getUserGcl({ user: { gcl: 100 }, users: { bot: { gcl: 250 } } }, "bot"), 250);
    assert.equal(getUserGcl({ user: { gcl: 100 }, users: {} }, "bot"), 100);
  });
});

describe("profit-graph 3x3-rcl5-8 and 3x3-200k rendering", () => {
  it("projects combined 0->RCL8 totals at 20k..200k and handles stalled rungs cleanly", () => {
    const proj = projectCommit200k(
      { commit: "cdf4543", date: "2026-12-26", label: "champ", tProj5to8: 159596, rclSust: [72.67, 69.15, 121.64, 150.46] },
      { commit: "cdf4543", cp: 968139, cpb: 1148539 }
    );
    assert.equal(proj.horizons[20], 968139);
    assert.isAbove(proj.horizons[200], 19_000_000);
    assert.isBelow(proj.tRcl8, 177_000);
    assert.isAbove(proj.eff0to8, 92);

    const stalled = projectCommit200k(
      { commit: "bad0000", date: "2026-12-26", label: "stalled", tProj5to8: null, rclSust: [50, 0, 50, 10] },
      { commit: "bad0000", cp: 600000, cpb: 700000 }
    );
    assert.isNull(stalled.tRcl8);
    assert.equal(stalled.eff0to8, 0);
    assert.equal(stalled.total200k, 1800200);
  });

  it("renders dedicated 3x3-200k and 3x3-rcl5-8 sections without breaking section ordering", () => {
    const entries = [
      { bench: "3x3-20k", commit: "aaa1111", date: "2026-12-25", label: "base", cp: 720000, cpb: 883000, cpbPerTick: 44.15, rotPerTick: 13.0 },
      { bench: "decay-11w-12k", commit: "bbb2222", date: "2026-12-25", label: "decay", cpb: 1802632, cpbPerTick: 21.46, rotPerTick: 5.59 },
      { bench: "3x3-rcl5-8", commit: "aaa1111", date: "2026-12-25", label: "w6-5 base", effCpPerTick: 50.5, tProj0to8: 332800, rclSust: [48.1, 52.3, 49.0, 35.2], rotPerTick: 11.25 },
      { bench: "3x3-rcl5-8", commit: "ccc3333", date: "2026-12-25", label: "spawn2", effCpPerTick: 65.2, tProj0to8: 262300, rclSust: [48.1, 52.3, 72.0, 48.0], rotPerTick: 9.8 }
    ];
    const md = renderMarkdownText(entries);
    assert.include(md, `## ${COMBINED_BENCH}`);
    assert.include(md, "## 3x3-20k");
    assert.include(md, "## 3x3-rcl5-8");
    assert.include(md, "## decay-11w-12k");
    assert.include(md, 'title "3x3-200k Projected Total @ 200k (0->20k + RCL5-8, millions)"');
    assert.include(md, 'title "3x3-rcl5-8 Effective RCL5->8 CP/t"');
    assert.include(md, "| Commit | Date | Eff RCL5->8 CP/t | Proj 0->RCL8 (k ticks) | RCL5/6/7/8 sust | Rot/t | Note |");
    assert.include(md, "| `aaa1111` | 2026-12-25 | 50.5 | 332.8 | 48.1 / 52.3 / 49.0 / 35.2 | 11.25 | w6-5 base |");
    assert.include(md, "| `ccc3333` | 2026-12-25 | 65.2 | 262.3 | 48.1 / 52.3 / 72.0 / 48.0 | 9.80 | spawn2 |");
    assert.ok(md.indexOf(`## ${COMBINED_BENCH}`) < md.indexOf("## 3x3-20k"));
    assert.ok(md.indexOf("## 3x3-20k") < md.indexOf("## 3x3-rcl5-8"));
    assert.ok(md.indexOf("## 3x3-rcl5-8") < md.indexOf("## decay-11w-12k"));

    const combined = buildCombined200k(entries);
    assert.equal(combined.length, 2);
    const chart200 = asciiChart(COMBINED_BENCH, combined);
    assert.include(chart200, "aaa1111");
    assert.notInclude(chart200, "NaN");

    const chart = asciiChart("3x3-rcl5-8", entries.filter(e => e.bench === "3x3-rcl5-8"));
    assert.include(chart, "65.2");
    assert.notInclude(chart, "NaN");

    // Verify dry-run CLI isolation via env vars does not touch repo docs/
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-rungs-test-"));
    try {
      const jsonFile = path.join(tmpDir, "rungs.json");
      fs.writeFileSync(
        jsonFile,
        JSON.stringify({
          version: "deadbee",
          date: "2026-12-25",
          effCpPerTick: 51.2,
          effRemainingCpPerTick: 50.1,
          tProj5to8: 308000,
          tProj0to8: 328000,
          rotPerTick: 10.5,
          rungs: [
            { level: 5, cpSust: 45 },
            { level: 6, cpSust: 50 },
            { level: 7, cpSust: 55 },
            { level: 8, cpSust: 30 }
          ]
        })
      );
      const outData = path.join(tmpDir, "champions.jsonl");
      const outDoc = path.join(tmpDir, "CHAMPIONS.md");
      process.env.CHAMPIONS_DATA = outData;
      process.env.CHAMPIONS_DOC = outDoc;
      delete require.cache[require.resolve("../../scripts/profit-graph")];
      const pg = require("../../scripts/profit-graph");
      pg.recordFromRungs(jsonFile, "unit dry-run");
      assert.isTrue(fs.existsSync(outData));
      const written = fs.readFileSync(outData, "utf8").trim();
      const parsed = JSON.parse(written);
      assert.equal(parsed.bench, "3x3-rcl5-8");
      assert.equal(parsed.commit, "deadbee");
      assert.deepEqual(parsed.rclSust, [45, 50, 55, 30]);
    } finally {
      delete process.env.CHAMPIONS_DATA;
      delete process.env.CHAMPIONS_DOC;
      delete require.cache[require.resolve("../../scripts/profit-graph")];
      for (const f of fs.readdirSync(tmpDir)) {
        fs.unlinkSync(path.join(tmpDir, f));
      }
      fs.rmdirSync(tmpDir);
    }
  });
});

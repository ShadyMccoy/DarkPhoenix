import { assert } from "chai";
import { execFileSync, spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/* eslint-disable @typescript-eslint/no-var-requires */
const {
  VALID_STEPS,
  parseArgs,
  resolveStepCheckpoint,
  summarizeV2,
  mergeV2Step
} = require("../../scripts/audit-v2");
const { V2_BENCH } = require("../../scripts/profit-graph");

const SCRIPT_PATH = path.resolve(__dirname, "../../scripts/audit-v2.js");

function makeSyntheticRung(level: number, overrides: Record<string, unknown> = {}) {
  return {
    level,
    checkpoint: `records/v2-testver-rcl${level}.json`,
    harvestSs: 100 + level * 5,
    harvestPctCeil: 70 + level * 2,
    cpSs: 45 + level * 5,
    bufDeltaSs: 0,
    cpSust: 45 + level * 5,
    mineralCreditSs: level >= 6 ? 2 : 0,
    intentCpuSs: 5 + level * 0.5,
    wallMsSs: 4.2,
    netValSs: 30 + level * 4,
    byCpuPrice: { 0: 45 + level * 5, 3: 30 + level * 4, 6: 15 + level * 3 },
    rotSs: 8 + level * 0.5,
    rotSharePct: 7.5,
    spawnSs: 12,
    builtSs: 1,
    repairedSs: 0.5,
    spawnBusy: 0.65,
    extensions: level * 10,
    links: level >= 5 ? 2 : 0,
    spawns: level >= 7 ? 2 : 1,
    creeps: 18 + level,
    storageStart: 50000,
    storageEnd: 52000,
    topRotRooms: [{ room: "W1N0", rotRate: 3.1 }],
    errors: 0,
    tProj: level === 5 ? 25000 : level === 6 ? 62000 : level === 7 ? 130000 : 8000,
    transBuilt: 12000,
    transCpRate: 40 + level * 4,
    ...overrides
  };
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

describe("audit-v2 resumable --step CLI parsing", () => {
  it("parses all valid --step values along with --version and --cpu-price", () => {
    assert.deepEqual(VALID_STEPS, ["opening", "5", "6", "7", "8", "merge"]);
    for (const step of VALID_STEPS) {
      const parsed = parseArgs(["--step", step, "--version", "abc123", "--cpu-price", "6"]);
      assert.equal(parsed.step, step);
      assert.equal(parsed.versionArg, "abc123");
      assert.equal(parsed.cpuPrice, 6);
      assert.equal(parsed.cpuPriceSet, true);
    }

    const def = parseArgs(["--step", "merge", "--version", "abc123"]);
    assert.equal(def.cpuPriceSet, false);
    assert.equal(def.cpuPrice, 3);
  });

  it("throws cleanly on invalid/missing --step, --version, --cpu-price, or conflicting modes", () => {
    assert.throws(() => parseArgs(["--step", "bogus"]), /Invalid --step value/);
    assert.throws(() => parseArgs(["--step", "4"]), /Invalid --step value/);
    assert.throws(() => parseArgs(["--step", "9"]), /Invalid --step value/);
    assert.throws(() => parseArgs(["--step"]), /Missing value for --step/);
    assert.throws(() => parseArgs(["--version"]), /Missing value for --version/);
    assert.throws(() => parseArgs(["--cpu-price"]), /Missing value for --cpu-price/);
    assert.throws(() => parseArgs(["--cpu-price", "-1"]), /Invalid --cpu-price/);
    assert.throws(() => parseArgs(["--cpu-price", "nope"]), /Invalid --cpu-price/);
    assert.throws(() => parseArgs(["--step", "5", "--board"]), /cannot be combined/);
    assert.throws(() => parseArgs(["--step", "5", "--rung", "5"]), /cannot be combined/);
  });

  it("documents --step in --help and exits non-zero on invalid --step via CLI", () => {
    const helpOut = execFileSync("node", [SCRIPT_PATH, "--help"], { encoding: "utf8" });
    assert.include(helpOut, "--step <stage>");
    assert.include(helpOut, "opening|5|6|7|8|merge");

    const bad = spawnSync("node", [SCRIPT_PATH, "--step", "invalid"], { encoding: "utf8" });
    assert.notEqual(bad.status, 0);
    assert.include(bad.stderr, "Invalid --step value: invalid");
  });
});

describe("audit-v2 resolveStepCheckpoint", () => {
  it("prefers records/ checkpoint over fixtures/ fallback and warns only on fallback", () => {
    const tmpDir = makeTempDir("dp-v2-ckpt-");
    try {
      const recordsDir = path.join(tmpDir, "records");
      const fixturesDir = path.join(tmpDir, "fixtures");
      fs.mkdirSync(recordsDir, { recursive: true });
      fs.mkdirSync(fixturesDir, { recursive: true });

      const rec5 = path.join(recordsDir, "v2-testver-rcl5.json");
      const fix5 = path.join(fixturesDir, "3x3v2-rcl5.json");
      const fix6 = path.join(fixturesDir, "3x3v2-rcl6.json");
      fs.writeFileSync(rec5, "{}");
      fs.writeFileSync(fix5, "{}");
      fs.writeFileSync(fix6, "{}");

      const warnings: string[] = [];
      const warn = (msg: string) => warnings.push(msg);

      assert.equal(resolveStepCheckpoint(5, "testver", { recordsDir, fixturesDir, warn }), rec5);
      assert.equal(warnings.length, 0);

      assert.equal(resolveStepCheckpoint(6, "testver", { recordsDir, fixturesDir, warn }), fix6);
      assert.equal(warnings.length, 1);
      assert.include(warnings[0], "falling back to committed fixture");

      assert.throws(
        () => resolveStepCheckpoint(7, "testver", { recordsDir, fixturesDir, warn }),
        /Missing RCL7 checkpoint.*--step 6 --version testver/
      );
    } finally {
      rmTempDir(tmpDir);
    }
  });
});

describe("audit-v2 mergeV2Step", () => {
  it("merges open.json + rung{5..8}.json into exact v2 JSON/MD compatible with profit-graph record-v2", () => {
    const tmpDir = makeTempDir("dp-v2-merge-");
    try {
      const version = "testver";
      const opening = {
        ticks: 20000,
        rcl20k: 5,
        cp20k: 700000,
        built20k: 120000,
        profit20k: 820000,
        rot20k: 7.5,
        intentCpu20k: 4.5,
        wallMs20k: 2.1,
        tReachRcl5: 20000,
        errors: 0
      };
      const rungs = [5, 6, 7, 8].map(l => makeSyntheticRung(l));

      fs.writeFileSync(
        path.join(tmpDir, `v2-${version}-open.json`),
        JSON.stringify({ opening, version, cpuPrice: 3, date: "2026-12-27" }, null, 2) + "\n"
      );
      for (const r of rungs) {
        fs.writeFileSync(path.join(tmpDir, `v2-${version}-rung${r.level}.json`), JSON.stringify(r, null, 2) + "\n");
      }

      const expectedSummary = summarizeV2({ opening, rungs, cpuPrice: 3 });
      const { jsonFile, mdFile } = mergeV2Step({ version, recordsDir: tmpDir });

      assert.equal(jsonFile, path.join(tmpDir, `v2-${version}.json`));
      assert.equal(mdFile, path.join(tmpDir, `v2-${version}.md`));
      const saved = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
      assert.equal(saved.type, "v2");
      assert.equal(saved.bench, V2_BENCH);
      assert.equal(saved.version, version);
      assert.equal(saved.date, "2026-12-27");
      assert.equal(saved.home, "W1N1");
      assert.equal(saved.maxHarvestEt, 140);
      assert.deepEqual(saved.opening, opening);
      assert.deepEqual(saved.rungs, rungs);
      for (const [k, v] of Object.entries(expectedSummary)) {
        assert.deepEqual(saved[k], v, `mismatch on summary field ${k}`);
      }

      const md = fs.readFileSync(mdFile, "utf8");
      assert.include(md, `# 3x3-v2 Learning-Zone Audit (${version})`);
      assert.include(md, "| RCL5 |");
      assert.include(md, "| RCL8 |");

      // Verify explicit cpuPrice override works
      const overridden = mergeV2Step({ version, cpuPrice: 6, recordsDir: tmpDir });
      assert.equal(overridden.payload.cpuPrice, 6);
      assert.isBelow(overridden.payload.netTotal200k, saved.netTotal200k);

      // Re-merge at default cpuPrice=3 and feed into profit-graph recordFromV2
      mergeV2Step({ version, recordsDir: tmpDir });
      process.env.CHAMPIONS_DATA = path.join(tmpDir, "champions.jsonl");
      process.env.CHAMPIONS_DOC = path.join(tmpDir, "CHAMPIONS.md");
      delete require.cache[require.resolve("../../scripts/profit-graph")];
      const pg = require("../../scripts/profit-graph");
      pg.recordFromV2(jsonFile, "resumable merge test");
      const entry = JSON.parse(fs.readFileSync(process.env.CHAMPIONS_DATA, "utf8").trim());
      assert.equal(entry.bench, V2_BENCH);
      assert.equal(entry.commit, version);
      assert.equal(entry.total200k, saved.total200k);
      assert.equal(entry.netTotal200k, saved.netTotal200k);
      assert.equal(entry.tRcl8, saved.tRcl8);
      assert.deepEqual(entry.rclSust, rungs.map(r => r.cpSust));
    } finally {
      delete process.env.CHAMPIONS_DATA;
      delete process.env.CHAMPIONS_DOC;
      delete require.cache[require.resolve("../../scripts/profit-graph")];
      rmTempDir(tmpDir);
    }
  });

  it("throws clearly when open.json or any rung file is missing", () => {
    const tmpDir = makeTempDir("dp-v2-missing-");
    try {
      assert.throws(() => mergeV2Step({ version: "nope", recordsDir: tmpDir }), /Missing opening metadata/);

      fs.writeFileSync(
        path.join(tmpDir, "v2-nope-open.json"),
        JSON.stringify({ opening: { cp20k: 700000, tReachRcl5: 20000, intentCpu20k: 4 }, version: "nope", cpuPrice: 3 })
      );
      assert.throws(() => mergeV2Step({ version: "nope", recordsDir: tmpDir }), /Missing rung metadata.*--step 5/);
    } finally {
      rmTempDir(tmpDir);
    }
  });
});

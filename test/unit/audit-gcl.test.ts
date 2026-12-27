import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/* eslint-disable @typescript-eslint/no-var-requires */
const { makeGrid5x5, world5x5Stats, HOME_5X5, MAX_HARVEST_5X5_ET } = require("../sim/world5x5");
const { EXPAND_CASES, FEED_CASES, makeClusterTerrain, makeOwnedRoomObjects } = require("../sim/expandGyms");
const { summarizeGclRun, buildTrackSim, buildMultiHighExpandSim } = require("../../scripts/audit-gcl");
const { GCL_OPEN_BENCH, GCL_RCL8_BENCH, renderMarkdownText } = require("../../scripts/profit-graph");

describe("5x5 frontier world geometry and invariants", () => {
  it("has 25 rooms, 38 sources (13 two-source hubs), and realistic walls/swamps", () => {
    const stats = world5x5Stats();
    assert.equal(stats.home, HOME_5X5);
    assert.equal(stats.roomCount, 25);
    assert.equal(stats.twoSourceRooms, 13);
    assert.equal(stats.totalSources, 38);
    assert.equal(stats.maxHarvestEt, MAX_HARVEST_5X5_ET);
    assert.equal(stats.perRoom[HOME_5X5].sources, 2);
  });

  it("maintains exact exit symmetry across all 5x5 borders and seals outer perimeter", () => {
    for (let rx = 0; rx < 5; rx++) {
      for (let ry = 0; ry < 5; ry++) {
        const a = makeGrid5x5(rx, ry);
        if (ry === 4) assert.isTrue(a[0].split("").every((c: string) => c === "#"), `outer north W${rx}N${ry}`);
        if (ry === 0) assert.isTrue(a[49].split("").every((c: string) => c === "#"), `outer south W${rx}N${ry}`);
        if (rx === 4) assert.isTrue(a.every((row: string) => row[0] === "#"), `outer west W${rx}N${ry}`);
        if (rx === 0) assert.isTrue(a.every((row: string) => row[49] === "#"), `outer east W${rx}N${ry}`);

        if (ry < 4) {
          const b = makeGrid5x5(rx, ry + 1);
          for (let x = 0; x < 50; x++) {
            assert.equal(a[0][x] === "#", b[49][x] === "#", `N/S mismatch W${rx}N${ry} x=${x}`);
          }
        }
        if (rx < 4) {
          const b = makeGrid5x5(rx + 1, ry);
          for (let y = 0; y < 50; y++) {
            assert.equal(a[y][0] === "#", b[y][49] === "#", `W/E mismatch W${rx}N${ry} y=${y}`);
          }
        }
      }
    }
  });
});

describe("expandGyms cluster builders and case definitions", () => {
  it("defines unique expand and feed cases with valid cluster terrain symmetry", () => {
    const all = [...EXPAND_CASES, ...FEED_CASES];
    const ids = new Set(all.map((c: any) => c.id));
    assert.equal(ids.size, all.length, "all case IDs unique");
    assert.isAtLeast(EXPAND_CASES.length, 8);
    assert.isAtLeast(FEED_CASES.length, 7);

    const rooms = ["W1N1", "W1N2", "W0N1"];
    const g11 = makeClusterTerrain("W1N1", rooms);
    const g12 = makeClusterTerrain("W1N2", rooms);
    const g01 = makeClusterTerrain("W0N1", rooms);
    for (let i = 0; i < 50; i++) {
      assert.equal(g11[0][i] === "#", g12[49][i] === "#", `W1N1-W1N2 border x=${i}`);
      assert.equal(g11[i][49] === "#", g01[i][0] === "#", `W1N1-W0N1 border y=${i}`);
    }
    assert.isTrue(g11[49].split("").every((c: string) => c === "#"), "unconnected south sealed");
    assert.isTrue(g11.every((row: string) => row[0] === "#"), "unconnected west sealed");
  });

  it("builds unique spawn names and expected RCL structures", () => {
    const r8 = makeOwnedRoomObjects("W1N1", { rcl: 8, storageEnergy: 200000, terminal: true, terminalEnergy: 50000 });
    const spawns = r8.filter((o: any) => o.type === "spawn");
    const exts = r8.filter((o: any) => o.type === "extension");
    assert.equal(spawns.length, 3);
    assert.equal(new Set(spawns.map((s: any) => s.name)).size, 3);
    assert.equal(exts.length, 60);
    assert.isTrue(r8.some((o: any) => o.type === "storage" && o.energy === 200000));
    assert.isTrue(r8.some((o: any) => o.type === "terminal" && o.energy === 50000));
  });
});

describe("audit-gcl summaries, fixture loaders, and profit-graph GCL rendering", () => {
  it("loads both open and rcl8 tracks with gclLevel=30 and valid user.rooms", () => {
    const noop = "module.exports.loop = () => {};";
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-gcl-bot-"));
    try {
      const botFile = path.join(tmpDir, "noop.js");
      fs.writeFileSync(botFile, noop);

      const open = buildTrackSim({ track: "open", world: "3x3", botPath: botFile, gclLevel: 30 });
      assert.equal(open.maxHarvestEt, 140);
      assert.deepEqual(open.sim.user.rooms, ["W1N1"]);

      const rcl8 = buildTrackSim({ track: "rcl8", world: "3x3", botPath: botFile, gclLevel: 30 });
      assert.equal(rcl8.maxHarvestEt, 140);
      assert.deepEqual(rcl8.sim.user.rooms, ["W1N1"]);
      assert.strictEqual(rcl8.sim.user, rcl8.sim.users.bot);
      assert.isAbove(rcl8.sim.user.gcl, 3_000_000_000);

      const multi = buildMultiHighExpandSim({ botPath: botFile, gclLevel: 30 });
      assert.equal(multi.sim.user.rooms.length, 3);
    } finally {
      for (const f of fs.readdirSync(tmpDir)) fs.unlinkSync(path.join(tmpDir, f));
      fs.rmdirSync(tmpDir);
    }
  });

  it("summarizes colony GCL runs and renders both GCL champion tracks in profit-graph", () => {
    const sum = summarizeGclRun({
      bench: GCL_RCL8_BENCH,
      version: "abc1234",
      date: "2026-12-27",
      ticks: 40000,
      gclLevelStart: 30,
      maxHarvestEt: 140,
      gclDelta: 3_200_000,
      mineralCredit: 0,
      intentCpu: 320_000,
      harvestedTotal: 4_480_000,
      builtTotal: 150_000,
      rotTotal: 200_000,
      terminalSentEnergy: 900_000,
      terminalTax: 180_000,
      terminalSends: 90,
      reverseSends: 0,
      ownedEnd: [
        { room: "W1N1", level: 8, spawns: 3, hasTerminal: true },
        { room: "W1N2", level: 6, spawns: 1, hasTerminal: true },
        { room: "W0N1", level: 5, spawns: 1, hasTerminal: false }
      ],
      cpuPrice: 3.0
    });
    assert.equal(sum.gclPerTick, 80);
    assert.equal(sum.intentCpuPerTick, 8);
    assert.equal(sum.netGcl, 2_390_000);
    assert.equal(sum.netGclPerTick, 59.75);
    assert.equal(sum.gclPerIntentCpu, 10);
    assert.equal(sum.ownedRoomsEnd, 3);
    assert.equal(sum.totalSpawnsEnd, 5);
    assert.equal(sum.terminalsEnd, 2);

    const md = renderMarkdownText([
      {
        bench: GCL_OPEN_BENCH,
        commit: "abc1234",
        date: "2026-12-27",
        label: "open baseline",
        ticks: 60000,
        netGcl: 1_500_000,
        gclDelta: 2_400_000,
        gclPerTick: 40,
        intentCpuPerTick: 5,
        gclPerIntentCpu: 8,
        ownedRoomsEnd: 1,
        totalSpawnsEnd: 1,
        harvestPctCeil: 50,
        rotPerTick: 10
      },
      {
        bench: GCL_RCL8_BENCH,
        commit: "abc1234",
        date: "2026-12-27",
        label: "rcl8 baseline",
        ticks: 40000,
        netGcl: 2_240_000,
        gclDelta: 3_200_000,
        gclPerTick: 80,
        intentCpuPerTick: 8,
        gclPerIntentCpu: 10,
        ownedRoomsEnd: 3,
        totalSpawnsEnd: 5,
        harvestPctCeil: 80,
        rotPerTick: 5
      }
    ]);
    assert.include(md, `## ${GCL_OPEN_BENCH}`);
    assert.include(md, `## ${GCL_RCL8_BENCH}`);
    assert.include(md, "2.24M");
    assert.include(md, "3/5");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-gcl-pg-"));
    try {
      const jsonPath = path.join(tmpDir, "gcl.json");
      fs.writeFileSync(jsonPath, JSON.stringify(sum));
      process.env.CHAMPIONS_DATA = path.join(tmpDir, "champions.jsonl");
      process.env.CHAMPIONS_DOC = path.join(tmpDir, "CHAMPIONS.md");
      delete require.cache[require.resolve("../../scripts/profit-graph")];
      const pg = require("../../scripts/profit-graph");
      pg.recordFromGcl(jsonPath, "unit gcl");
      const saved = JSON.parse(fs.readFileSync(process.env.CHAMPIONS_DATA, "utf8").trim());
      assert.equal(saved.bench, GCL_RCL8_BENCH);
      assert.equal(saved.netGcl, 2_390_000);
    } finally {
      delete process.env.CHAMPIONS_DATA;
      delete process.env.CHAMPIONS_DOC;
      delete require.cache[require.resolve("../../scripts/profit-graph")];
      for (const f of fs.readdirSync(tmpDir)) fs.unlinkSync(path.join(tmpDir, f));
      fs.rmdirSync(tmpDir);
    }
  });
});

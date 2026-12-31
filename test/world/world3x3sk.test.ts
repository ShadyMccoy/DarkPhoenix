/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import * as path from "path";
const C = require("@screeps/common/lib/constants");
const { FastSim } = require("../sim/fastSim");
const { add3x3sk, makeGrid, worldStats, OWNED_ROOMS, SK_ROOMS, ROOM_SPECS } = require("../sim/world3x3sk");
const { readRooms, planSkip, applySkip } = require("../sim/fastForward");
const { syntheticMarket } = require("../sim/market");
const { parse, runGym } = require("../../scripts/gym-3x3-sk");

const BOT_FILE = path.resolve(__dirname, "../../dist/ops-main.js");

describe("3x3 SK gym world", () => {
  it("has 6 RCL 5 owned rooms on the left and middle columns and 3 SK rooms on the right column", () => {
    const sim = new FastSim({ botFile: BOT_FILE, gclLevel: OWNED_ROOMS.length, logConsole: false });
    const rooms = add3x3sk(sim);
    assert.sameMembers(rooms, [...OWNED_ROOMS, ...SK_ROOMS]);
    assert.sameMembers(OWNED_ROOMS, ["W2N2", "W2N1", "W2N0", "W1N2", "W1N1", "W1N0"]);
    assert.sameMembers(SK_ROOMS, ["W0N2", "W0N1", "W0N0"]);

    const objects = Object.values(sim.roomObjects).filter(Boolean) as any[];
    for (const room of OWNED_ROOMS) {
      const inRoom = objects.filter(o => o.room === room);
      const ctrl = inRoom.find(o => o.type === "controller");
      assert.isDefined(ctrl, `${room} controller`);
      assert.equal(ctrl.user, "bot", `${room} should be owned`);
      assert.equal(ctrl.level, 5, `${room} should start at RCL 5`);
      assert.equal(inRoom.filter(o => o.type === "spawn").length, 1, `${room} spawn`);
      assert.equal(inRoom.filter(o => o.type === "source").length, 2, `${room} sources`);
      assert.equal(inRoom.filter(o => o.type === "mineral").length, 1, `${room} mineral`);
      assert.equal(inRoom.filter(o => o.type === "extractor").length, 0, `${room} should not pre-build extractor`);
      assert.equal(inRoom.filter(o => o.type === "keeperLair").length, 0, `${room} should have no lairs`);
    }

    for (const room of SK_ROOMS) {
      const inRoom = objects.filter(o => o.room === room);
      assert.equal(inRoom.filter(o => o.type === "controller").length, 0, `${room} has no controller`);
      assert.equal(inRoom.filter(o => o.type === "spawn").length, 0, `${room} has no spawn`);
      const sources = inRoom.filter(o => o.type === "source");
      assert.equal(sources.length, 3, `${room} keeper sources`);
      for (const s of sources) assert.equal(s.energyCapacity, C.SOURCE_ENERGY_KEEPER_CAPACITY);
      assert.equal(inRoom.filter(o => o.type === "keeperLair").length, 4, `${room} keeper lairs`);
      const mineral = inRoom.find(o => o.type === "mineral");
      const extractor = inRoom.find(o => o.type === "extractor");
      assert.isDefined(mineral, `${room} mineral`);
      assert.isDefined(extractor, `${room} unowned extractor`);
      assert.equal(extractor.x, mineral.x);
      assert.equal(extractor.y, mineral.y);
      assert.isUndefined(extractor.user, `${room} extractor should be unowned`);
    }
  });

  it("places valid real-style minerals across all 9 rooms covering all 7 raw types", () => {
    const stats = worldStats();
    assert.sameMembers(Object.keys(stats.minerals), ["H", "O", "U", "L", "K", "Z", "X"]);
    for (const [room, info] of Object.entries(stats.perRoom) as [string, any][]) {
      assert.isAtLeast(info.density, 1, room);
      assert.isAtMost(info.density, 4, room);
      assert.equal(info.mineralAmount, C.MINERAL_DENSITY[info.density], room);
    }
  });

  it("has symmetric exits between adjacent rooms and a sealed outer perimeter", () => {
    const grids: Record<string, string[]> = {};
    for (let rx = 0; rx < 3; rx++) {
      for (let ry = 0; ry < 3; ry++) {
        const name = `W${rx}N${ry}`;
        grids[name] = makeGrid(rx, ry, ROOM_SPECS[name]);
      }
    }
    for (let rx = 0; rx < 3; rx++) {
      for (let ry = 0; ry < 3; ry++) {
        const name = `W${rx}N${ry}`;
        const g = grids[name];
        if (ry === 2) assert.isTrue([...g[0]].every(c => c === "#"), `${name} north sealed`);
        if (ry === 0) assert.isTrue([...g[49]].every(c => c === "#"), `${name} south sealed`);
        if (rx === 2) assert.isTrue(g.every(r => r[0] === "#"), `${name} west sealed`);
        if (rx === 0) assert.isTrue(g.every(r => r[49] === "#"), `${name} east sealed`);
        if (ry < 2) {
          const north = grids[`W${rx}N${ry + 1}`];
          for (let x = 0; x < 50; x++) assert.equal(g[0][x] === ".", north[49][x] === ".", `${name} <-> north x=${x}`);
        }
        if (rx > 0) {
          const east = grids[`W${rx - 1}N${ry}`];
          for (let y = 0; y < 50; y++) assert.equal(g[y][49] === ".", east[y][0] === ".", `${name} <-> east y=${y}`);
        }
      }
    }
  });

  it("supports synthetic market and fast-forward skips cleanly", () => {
    const sim = new FastSim({ botFile: BOT_FILE, gclLevel: OWNED_ROOMS.length, logConsole: false });
    add3x3sk(sim);
    const market = syntheticMarket({ scale: 1 });
    market.open(sim);
    sim.gameTime = 50;
    market.step(sim);
    assert.isAbove(Object.values(sim.marketOrders).length, 0);

    const rooms = readRooms(sim).filter((r: any) => OWNED_ROOMS.includes(r.room));
    const rates = Object.fromEntries(OWNED_ROOMS.map(r => [r, { cp: 10, bank: 0 }]));
    const skip = planSkip(rooms, rates, 100);
    assert.isNotNull(skip);
    assert.isAbove(skip.ticks, 0);
    applySkip(sim, rates, 60, skip.ticks);
    assert.isAbove(sim.user.gcl, 0);
  });

  it("parses gym runner CLI options and runs a short smoke sim with zero errors", function () {
    this.timeout(60000);
    const cfg = parse(["--until", "50", "--market", "1", "--no-skip", "--quiet"]);
    assert.equal(cfg.until, 50);
    assert.equal(cfg.market, "1");
    assert.equal(cfg.skip, false);

    const res = runGym({ botFile: BOT_FILE, until: 20, maxSimTicks: 20, market: "1", skip: false, quiet: true });
    assert.equal(res.errors, 0, res.firstError || "unexpected sim error");
    assert.equal(res.simTicks, 20);
    assert.equal(res.rooms.length, 6);
    assert.equal(Object.keys(res.skStats).length, 3);
    assert.equal(Object.keys(res.minerals).length, 9);
    assert.isNotNull(res.market);
  });

  it("supports --seeded mode with storage, terminal, full ext, findPosts-valid labs, and 2 spawns at RCL7+", function () {
    this.timeout(60000);
    const cfg = parse(["--seeded", "--level", "7", "--until", "20", "--no-skip", "--quiet"]);
    assert.equal(cfg.seeded, true);
    assert.equal(cfg.level, 7);

    const checkSeeded = (level: number, expectLabs: number, expectSpawns: number) => {
      const sim = new FastSim({ botFile: BOT_FILE, gclLevel: OWNED_ROOMS.length, logConsole: false });
      add3x3sk(sim, { level, seeded: true });
      const objects = Object.values(sim.roomObjects).filter(Boolean) as any[];
      for (const room of OWNED_ROOMS) {
        const inRoom = objects.filter(o => o.room === room);
        const stor = inRoom.find(o => o.type === "storage");
        const term = inRoom.find(o => o.type === "terminal");
        const labs = inRoom.filter(o => o.type === "lab");
        const exts = inRoom.filter(o => o.type === "extension");
        const spawns = inRoom.filter(o => o.type === "spawn");
        const mineral = inRoom.find(o => o.type === "mineral");
        assert.equal(stor?.store?.energy, 50000, `${room} storage energy`);
        assert.equal(term?.store?.energy, 5000, `${room} terminal energy`);
        assert.equal(term?.store?.[mineral.mineralType], 2000, `${room} terminal home raw`);
        assert.equal(labs.length, expectLabs, `${room} lab count`);
        assert.equal(exts.length, C.CONTROLLER_STRUCTURES.extension[level], `${room} ext count`);
        assert.equal(spawns.length, expectSpawns, `${room} spawn count`);
        const p1 = { x: term.x, y: term.y + 1 };
        const p2 = level >= 8 ? { x: term.x - 1, y: term.y + 2 } : { x: term.x - 1, y: term.y + 1 };
        for (const lab of labs) {
          const d1 = Math.max(Math.abs(lab.x - p1.x), Math.abs(lab.y - p1.y));
          const d2 = Math.max(Math.abs(lab.x - p2.x), Math.abs(lab.y - p2.y));
          assert.isAtMost(Math.min(d1, d2), 1, `${room} lab (${lab.x},${lab.y}) reachable from posts`);
        }
        if (labs.length >= 3) {
          const hasPair = labs.some((a: any, i: number) =>
            labs.some(
              (b: any, j: number) =>
                i !== j &&
                labs.every(
                  (c: any, k: number) =>
                    k === i ||
                    k === j ||
                    (Math.max(Math.abs(c.x - a.x), Math.abs(c.y - a.y)) <= 2 &&
                      Math.max(Math.abs(c.x - b.x), Math.abs(c.y - b.y)) <= 2)
                )
            )
          );
          assert.isTrue(hasPair, `${room} has 2 input labs within range 2 of all ${labs.length} labs`);
          const g = makeGrid(
            Number(/^W(\d+)N(\d+)$/.exec(room)![1]),
            Number(/^W(\d+)N(\d+)$/.exec(room)![2]),
            ROOM_SPECS[room]
          );
          const blocked = new Set(
            inRoom
              .filter(o => ["spawn", "storage", "terminal", "lab", "extension", "tower"].includes(o.type))
              .map(o => `${o.x},${o.y}`)
          );
          const sp = spawns[0];
          const q: [number, number][] = [[sp.x - 1, sp.y]];
          const seen = new Set([`${sp.x - 1},${sp.y}`]);
          while (q.length > 0) {
            const [cx, cy] = q.shift()!;
            for (let dx = -1; dx <= 1; dx++) {
              for (let dy = -1; dy <= 1; dy++) {
                if (dx === 0 && dy === 0) continue;
                const nx = cx + dx;
                const ny = cy + dy;
                const k = `${nx},${ny}`;
                if (nx >= 1 && nx <= 48 && ny >= 1 && ny <= 48 && g[ny][nx] !== "#" && !blocked.has(k) && !seen.has(k)) {
                  seen.add(k);
                  q.push([nx, ny]);
                }
              }
            }
          }
          assert.isTrue(seen.has(`${p1.x},${p1.y}`), `${room} post1 (${p1.x},${p1.y}) reachable from spawn`);
          assert.isTrue(seen.has(`${p2.x},${p2.y}`), `${room} post2 (${p2.x},${p2.y}) reachable from spawn`);
        }
      }
    };
    checkSeeded(6, 3, 1);
    checkSeeded(7, 6, 2);
    checkSeeded(8, 10, 3);

    const res = runGym({
      botFile: BOT_FILE,
      level: 7,
      seeded: true,
      until: 20,
      maxSimTicks: 20,
      market: "1",
      skip: false,
      quiet: true
    });
    assert.equal(res.errors, 0, res.firstError || "unexpected sim error");
    assert.equal(res.simTicks, 20);
    assert.isObject(res.landedMinerals);
    assert.isObject(res.synthPeak);
    assert.isObject(res.boostsApplied);
    assert.isObject(res.orders);
    assert.isNumber(res.market.minCredits);
    assert.isNumber(res.market.endCredits);

    const res8 = runGym({
      botFile: BOT_FILE,
      level: 8,
      seeded: true,
      until: 20,
      maxSimTicks: 20,
      market: "1",
      skip: false,
      quiet: true
    });
    assert.equal(res8.errors, 0, res8.firstError || "unexpected L8 sim error");
    assert.equal(res8.simTicks, 20);
    assert.equal(res8.clock, 20);
    assert.equal(res8.finished, false);
  });
});

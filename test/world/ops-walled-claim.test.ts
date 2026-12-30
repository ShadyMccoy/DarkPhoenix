/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { setGcl } = require("../sim/gridWorld");
const { fillHome, isReserver: hasClaim } = require("../sim/walledGym");

const HOME = "W1N1";
const WEAK = "W2N1";
const BEST = "W0N1";
const CTRL = { x: 25, y: 25 };
const SOURCES = [
  { x: 15, y: 20 },
  { x: 35, y: 30 }
];
const LIVE_HITS = 10001;
const OPEN = BORDERED_TERRAIN.map((row, y) => (y === 0 || y === 49 ? row : `.${row.slice(1, 49)}.`));
const ROUND = [-1, 0, 1]
  .reduce<number[][]>((all, dx) => all.concat([-1, 0, 1].map(dy => [dx, dy])), [])
  .filter(([dx, dy]) => dx !== 0 || dy !== 0);
const wallsRound = ({ x, y }: { x: number; y: number }, hits: number): object[] =>
  ROUND.map(([dx, dy]) => ({ type: "constructedWall", x: x + dx, y: y + dy, hits, hitsMax: 300000000 }));

/** Room for one more; the best free room has its controller walled in, the weak one stands open. */
function world(botFile: string, walls: object[]): any {
  const sim = new FastSim({ botFile, logConsole: false, fog: true });
  sim.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "ha", x: 15, y: 25 },
    { type: "source", _id: "hb", x: 35, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 20000 },
    ...extensions(20, { energy: 50, level: 4 })
  ]);
  sim.addRoom(WEAK, OPEN, [
    { type: "controller", _id: "wctrl", x: 25, y: 40 },
    { type: "source", _id: "wa", x: 20, y: 20 }
  ]);
  sim.addRoom(BEST, OPEN, [
    { type: "controller", _id: "bctrl", ...CTRL },
    ...SOURCES.map((at, i) => ({ type: "source", _id: `b${i}`, ...at })),
    ...walls
  ]);
  setGcl(sim, 2);
  sim.memoryData.roomRanks = {
    [HOME]: { alone: 40, added: 40, mean: 40, at: 1, ownerSig: "" },
    [WEAK]: { alone: 30, added: 30, mean: 30, at: 1, ownerSig: HOME },
    [BEST]: { alone: 120, added: 120, mean: 120, at: 1, ownerSig: HOME }
  };
  return sim;
}

const crew = (sim: any): any[] => objects(sim).filter(o => o.type === "creep");
const jobOf = (sim: any, c: any): string => String(sim.memoryData.creeps[c.name]?.job ?? "");
const wallsAt = (sim: any, at: { x: number; y: number }): number =>
  objects(sim).filter(
    o => o.type === "constructedWall" && o.room === BEST && Math.max(Math.abs(o.x - at.x), Math.abs(o.y - at.y)) === 1
  ).length;
const ours = (sim: any, room: string): boolean =>
  objects(sim).some(o => o.type === "controller" && o.room === room && o.user);

describe("ops walled claim", function () {
  this.timeout(120000);
  const bot = opsBot("ops-walled-claim");

  it("breaks one wall round the best room's controller, and only then sends the claimer", () => {
    const sim = world(bot.file, wallsRound(CTRL, LIVE_HITS));
    const breakers = new Set<string>();
    const claimed = runUntil(sim, 2000, () => {
      fillHome(sim);
      for (const c of crew(sim)) {
        if (jobOf(sim, c) === "breach:ctrl:bctrl") breakers.add(c.name);
        if (wallsAt(sim, CTRL) === ROUND.length) {
          assert.isFalse(hasClaim(c) && jobOf(sim, c).endsWith("bctrl"), "a claimer was hired with the walls up");
        }
      }
      assert.isFalse(ours(sim, WEAK), "the weak room was taken instead");
      return ours(sim, BEST);
    });
    assert.isTrue(claimed, "never claimed");
    assert.equal(breakers.size, 1, "one breaker is enough");
    assert.equal(wallsAt(sim, CTRL), ROUND.length - 1, "one gap is enough");
    assert.equal(sim.errors.length, 0);
  });

  it("walls too thick to pay back in 5,000 ticks: the open room is claimed, though it is worse", () => {
    const sim = world(bot.file, wallsRound(CTRL, 50000000));
    const claimed = runUntil(sim, 2000, () => {
      fillHome(sim);
      assert.isUndefined(
        plan(sim, HOME)?.ops.find((o: any) => o.kind === "breach"),
        "tries to break them"
      );
      return ours(sim, WEAK);
    });
    assert.isTrue(claimed, "claimed nothing");
    assert.equal(sim.errors.length, 0);
  });

  it("controller and both sources walled: the room still gets its spawn", () => {
    const walls = [CTRL, ...SOURCES].reduce<object[]>((all, at) => all.concat(wallsRound(at, LIVE_HITS)), []);
    const sim = world(bot.file, walls);
    const settled = runUntil(sim, 6000, () => {
      fillHome(sim);
      return objects(sim).some(o => o.type === "spawn" && o.room === BEST);
    });
    assert.isTrue(settled, `claimed: ${String(ours(sim, BEST))}`);
    assert.equal(sim.errors.length, 0);
  });
});

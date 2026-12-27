/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const PLAIN = 300;
const SWAMP = 1500;

const bodyOf = (w: number, c: number, m: number): string[] => [
  ...Array(w).fill("work"),
  ...Array(c).fill("carry"),
  ...Array(m).fill("move")
];

const swampAround = (fromY: number, toY: number): string[] =>
  BORDERED_TERRAIN.map((row, y) => (y >= fromY && y <= toY ? row.replace(/\./g, "~") : row));

/** A finished RCL4 estate whose one missing thing is the road to a source `out` tiles below the spawn. */
function colony(botFile: string, out: number, terrain = BORDERED_TERRAIN, extra: object[] = []) {
  const minerAt = { x: SPAWN.x, y: SPAWN.y + out - 1 };
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, terrain, [
    { _id: "c0", type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { _id: "s0", type: "source", x: SPAWN.x, y: SPAWN.y + out },
    { type: "spawn", name: "Spawn0", ...SPAWN, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 20000 },
    { type: "tower", x: 40, y: 10, energy: 1000 },
    { type: "container", x: 25, y: 12, energy: 0, freezeDecay: true },
    ...extensions(20, { level: 4, energy: 50 }),
    { type: "container", ...minerAt, energy: 500, freezeDecay: true },
    { type: "creep", name: "m0", body: bodyOf(5, 1, 1), ...minerAt },
    { type: "creep", name: "h0", body: bodyOf(0, 8, 8), x: 26, y: 28 },
    { type: "creep", name: "f0", body: bodyOf(0, 8, 8), x: 24, y: 23 },
    ...extra
  ]);
  sim.memoryData.creeps = {
    m0: { job: "mine:src:s0", arrived: true },
    h0: { job: `haul:src:s0->spawn:${ROOM}`, arrived: true },
    f0: { job: `fill:spawn:${ROOM}`, arrived: true }
  };
  return sim;
}

const buildOp = (sim: any): any => plan(sim, ROOM).ops.find((o: any) => o.kind === "build");
const firstBuild = (sim: any): any => {
  sim.tick();
  const op = buildOp(sim);
  assert.equal(op?.inputs.site.structureType, "road", "the missing road was not the thing to build");
  return op;
};

describe("ops roads as whole projects", function () {
  this.timeout(120000);
  const bot = opsBot("ops-road-project");

  for (const { name, terrain, each } of [
    { name: "plain", terrain: BORDERED_TERRAIN, each: PLAIN },
    { name: "swamp", terrain: swampAround(12, 45), each: SWAMP }
  ]) {
    it(`prices a ${name} route as one site holding every unpaved tile`, () => {
      const { site } = firstBuild(colony(bot.file, 18, terrain)).inputs;
      assert.isAtLeast(site.tiles?.length ?? 0, 10, "the site is one tile, not the route");
      assert.equal(site.cost, site.tiles.length * each);
    });
  }

  it("offers a long road more energy than its first tile alone would get", () => {
    const { site, supply } = firstBuild(colony(bot.file, 18)).inputs;
    assert.isAbove(supply.rate, (2 * site.tiles[0].cost) / 50);
  });

  it("asks for more WORK as the same road gets longer", () => {
    const whole = firstBuild(colony(bot.file, 18));
    const paved = whole.inputs.site.tiles.slice(1).map(({ x, y }: any) => ({ type: "road", x, y }));
    const last = firstBuild(colony(bot.file, 18, BORDERED_TERRAIN, paved));
    const work = (op: any): number => op.body.work * op.target;
    assert.isAbove(work(whole), work(last));
  });

  it("finishes one route under one op before it starts the next", () => {
    const sim = colony(bot.file, 18);
    const turns: string[] = [];
    runFor(sim, 1500, () => {
      const op = buildOp(sim);
      if (op?.inputs.site.tiles && turns[turns.length - 1] !== op.id) turns.push(op.id);
    });
    const paved = objects(sim).filter(o => o.type === "road").length;
    assert.isAtLeast(paved, 10, `only ${paved} tiles paved in 1500 ticks`);
    assert.isAtLeast(turns.length, 1);
    assert.equal(turns.length, new Set(turns).size, `went back and forth: ${turns.join(", ")}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("charges only for the tiles still missing and keeps the whole gain", () => {
    const whole = firstBuild(colony(bot.file, 18)).inputs.site;
    const third = whole.tiles.slice(0, Math.floor(whole.tiles.length / 3));
    const roads = third.map(({ x, y }: any) => ({ type: "road", x, y }));
    const rest = firstBuild(colony(bot.file, 18, BORDERED_TERRAIN, roads)).inputs.site;
    assert.equal(rest.id, whole.id);
    assert.equal(rest.cost, whole.cost - third.length * PLAIN);
    assert.closeTo(rest.gainEt, whole.gainEt, whole.gainEt * 0.1);
  });

  it("lets a better-paying structure go ahead of a road that is already laid out", () => {
    const sim = colony(bot.file, 18);
    const road = firstBuild(sim);
    runFor(sim, 2);
    assert.isAbove(objects(sim).filter(o => o.type === "constructionSite").length, 0, "no road site was placed");
    const container = objects(sim).find(o => o.type === "container" && o.y > SPAWN.y)!;
    delete sim.roomObjects[container._id];
    let next: any;
    runFor(sim, 60, () => {
      const op = buildOp(sim);
      if (!next && op && op.id !== road.id) next = op;
    });
    assert.equal(next?.inputs.site.structureType, "container", "the road held up the source container");
  });
});

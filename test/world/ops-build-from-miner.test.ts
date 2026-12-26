/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, objects, opsBot, plan, rangeTo, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const REMOTE = "W1N0";
const SPAWN = { x: 25, y: 25 };
const SOURCE = { x: 25, y: 45 };
const MINER_AT = { x: 25, y: 44 };
const HUB = `spawn:${ROOM}`;

/** Work left on the site: a pace one miner can feed. */
const LEFT = 450;

const bodyOf = (w: number, c: number, m: number): string[] => [
  ...Array(w).fill("work"),
  ...Array(c).fill("carry"),
  ...Array(m).fill("move")
];

/** A second source by the spawn, mined and hauled, that pays the spawn's bills by itself. */
const SECOND_CHAIN = [
  { _id: "s1", type: "source", x: 34, y: 25 },
  { type: "container", x: 33, y: 25, energy: 500, freezeDecay: true },
  { type: "creep", name: "m1", body: bodyOf(5, 1, 1), x: 33, y: 25 },
  { type: "creep", name: "g1", body: bodyOf(0, 6, 6), x: 30, y: 25 }
];
const SECOND_JOBS = {
  m1: { job: "mine:src:s1", arrived: true },
  g1: { job: `haul:src:s1->${HUB}`, arrived: true }
};

/** An RCL4 room hauling a source home from 20 tiles away, with one site standing at `site`. */
function world(botFile: string, site: { x: number; y: number }, { miner = true, haulers = 1, second = true, left = LEFT } = {}) {
  const sim = new FastSim({ botFile, logConsole: false });
  const crowd = Array.from({ length: haulers }, (_, i) => `h${i}`);
  const exts = Array.from({ length: 20 }, (_, i) => ({
    type: "extension",
    x: 10 + (i % 5) * 2,
    y: 15 + Math.floor(i / 5) * 2,
    energy: 50,
    level: 4
  }));
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { _id: "c0", type: "controller", x: 25, y: 8, owned: true, level: 4, progress: 0 },
    { _id: "s0", type: "source", ...SOURCE },
    { type: "spawn", name: "Spawn0", ...SPAWN, energy: 300 },
    { type: "container", x: 25, y: 23, energy: 2000, freezeDecay: true },
    { type: "container", x: 25, y: 10, energy: 0, freezeDecay: true },
    ...exts,
    { type: "container", ...MINER_AT, energy: miner ? 350 * haulers : 0, freezeDecay: true },
    { type: "constructionSite", structureType: "tower", progress: 5000 - left, ...site },
    ...(miner ? [{ type: "creep", name: "m0", body: bodyOf(5, 1, 1), ...MINER_AT }] : []),
    ...crowd.map((name, i) => ({ type: "creep", name, body: bodyOf(0, 8, 8), x: 23 + i, y: haulers > 1 ? 43 : 28 })),
    { type: "creep", name: "f0", body: bodyOf(0, 8, 8), x: 24, y: 23 },
    ...(second ? SECOND_CHAIN : []),
    { type: "creep", name: "b0", body: bodyOf(3, 5, 4), x: site.x + 1, y: site.y }
  ]);
  sim.memoryData.creeps = {
    ...(miner ? { m0: { job: "mine:src:s0", arrived: true } } : {}),
    f0: { job: `fill:${HUB}`, arrived: true },
    b0: { job: `build:${ROOM}:${site.x},${site.y}:tower`, arrived: true }
  };
  for (const name of crowd) sim.memoryData.creeps[name] = { job: `haul:src:s0->${HUB}`, arrived: true };
  if (second) Object.assign(sim.memoryData.creeps, SECOND_JOBS);
  return sim;
}

const ops = (sim: any): any[] => plan(sim, ROOM).ops;
const buildOp = (sim: any): any => ops(sim).find(o => o.kind === "build");
const drawnAt = (sim: any, src: string): number =>
  ops(sim)
    .filter(o => ["build", "haul", "roadHaul"].includes(o.kind) && o.inputs.supply.at === src)
    .reduce((sum, o) => sum + o.inputs.supply.rate, 0);
const progressOf = (sim: any): number =>
  objects(sim).find(o => o.type === "constructionSite" && o.structureType === "tower")?.progress ?? 5000;
const minedAt = (sim: any, src: string): number =>
  ops(sim).find(o => o.kind === "mine" && o.inputs.sourceNodeId === src).score.gives[0].rate;

describe("ops builders fed by a miner", function () {
  this.timeout(120000);
  const bot = opsBot("ops-build-from-miner");
  const NEAR_MINER = { x: 28, y: 42 };

  it("a site beside a mined source is built from that source", () => {
    const sim = world(bot.file, NEAR_MINER);
    sim.tick();
    assert.equal(buildOp(sim)?.inputs.supply.at, "src:s0");
  });

  it("the builder and the hauler are never promised more than the miner gives", () => {
    const sim = world(bot.file, NEAR_MINER);
    sim.tick();
    assert.equal(buildOp(sim)?.inputs.supply.at, "src:s0");
    assert.isAtMost(drawnAt(sim, "src:s0"), minedAt(sim, "src:s0") + 1e-6);
  });

  it("the builder stays at the site and keeps building instead of walking to the hub", () => {
    const sim = world(bot.file, NEAR_MINER);
    let closest = Infinity;
    runFor(sim, 200, () => {
      const b0 = objects(sim).find(o => o.name === "b0");
      if (b0 && progressOf(sim) < 5000) closest = Math.min(closest, rangeTo(b0, SPAWN));
    });
    assert.isAtLeast(closest, 12, `the builder walked to ${closest} tiles from the spawn`);
    assert.equal(progressOf(sim), 5000, "the miner's energy never finished the site");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("haulers leave a full load behind for the builder fed there", () => {
    const sim = world(bot.file, NEAR_MINER, { haulers: 3 });
    const energyOf = (o: any): number => (o.type === "energy" ? o.energy ?? o.amount : o.store?.energy ?? 0);
    const held = new Map<string, number>();
    let loads = 0;
    runFor(sim, 150, () => {
      if (progressOf(sim) >= 5000 || buildOp(sim)?.inputs.supply.at !== "src:s0") return;
      const all = objects(sim);
      const waiting = all
        .filter(o => ["energy", "container"].includes(o.type) && rangeTo(o, SOURCE) <= 2)
        .reduce((sum, o) => sum + energyOf(o), 0);
      const builder = all.find(o => o.name === "b0");
      for (const h of all.filter(o => /^h\d/.test(o.name ?? "") && rangeTo(o, SOURCE) <= 3)) {
        if (energyOf(h) > (held.get(h.name) ?? 0)) {
          loads++;
          assert.isAtLeast(waiting + energyOf(builder), 250, `tick ${sim.gameTime}: ${h.name} took the builder's load`);
        }
        held.set(h.name, energyOf(h));
      }
    });
    assert.isAbove(loads, 0, "no hauler loaded while the builder was fed");
  });

  it("a site beside the hub is still built from the hub", () => {
    const sim = world(bot.file, { x: 28, y: 24 });
    sim.tick();
    assert.equal(buildOp(sim)?.inputs.supply.at, HUB);
  });

  it("the only source of a room feeds its spawn first, not the builder", () => {
    const sim = world(bot.file, NEAR_MINER, { second: false });
    sim.tick();
    assert.notEqual(buildOp(sim)?.inputs.supply.at, "src:s0");
  });

  it("a site begun from the hub is finished from the hub", () => {
    const sim = world(bot.file, NEAR_MINER, { left: 1500 });
    const fed = new Set<string>();
    runUntil(sim, 600, () => {
      const op = buildOp(sim);
      if (op && op.inputs.site.structureType === "tower") fed.add(op.inputs.supply.at);
      return progressOf(sim) >= 5000;
    });
    assert.equal(progressOf(sim), 5000, "the site was never finished");
    assert.deepEqual([...fed], [HUB]);
  });

  it("a source nobody mines feeds no builder", () => {
    const sim = world(bot.file, NEAR_MINER, { miner: false });
    sim.tick();
    assert.notEqual(buildOp(sim)?.inputs.supply.at, "src:s0");
  });

  it("a remote builder's draw comes off its source's haul", () => {
    const open = BORDERED_TERRAIN.map((row, y) => (y > 0 && y < 49 ? row.replace(/^#|#$/g, ".") : row));
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, open, [
      { type: "controller", x: 35, y: 12, owned: true, level: 3, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 10, y: 25, energy: 300 },
      { type: "source", x: 18, y: 25 }
    ]);
    sim.addRoom(REMOTE, open, [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
      { _id: "far", type: "source", x: 42, y: 20 },
      { type: "constructionSite", x: 45, y: 20, structureType: "road", progress: 0, progressTotal: 1500 }
    ]);
    let seen = 0;
    runFor(sim, 2500, () => {
      if (!plan(sim, ROOM) || buildOp(sim)?.inputs.supply.at !== "src:far") return;
      seen++;
      assert.isAtMost(drawnAt(sim, "src:far"), minedAt(sim, "src:far") + 1e-6, `tick ${sim.gameTime}`);
    });
    assert.isAbove(seen, 0, "no builder ever drew on the remote source");
  });
});

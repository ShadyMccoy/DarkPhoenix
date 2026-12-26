import { assert } from "chai";
import { OP_TYPES } from "../../src/ops/kinds";
import { SOURCE_RATE } from "../../src/primitives";
import { haulerBodyFor } from "../../src/sizing";
import { BORDERED_TERRAIN, SimObject, extensions, objects, opsBot, rangeTo, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const STORAGE = { x: 25, y: 23 };
const CTRL = { x: 25, y: 10 };
const EXTENSIONS = 20;
const BUDGET = 300 + EXTENSIONS * 50;

interface Tile {
  x: number;
  y: number;
}

function lineBetween(from: Tile, to: Tile): Tile[] {
  const tiles: Tile[] = [];
  let { x, y } = from;
  for (;;) {
    x += Math.sign(to.x - x);
    y += Math.sign(to.y - y);
    if (Math.max(Math.abs(x - to.x), Math.abs(y - to.y)) <= 1) return tiles;
    tiles.push({ x, y });
  }
}

function makeWorld(
  botFile: string,
  source: Tile,
  opts: { container?: Tile; roads?: Tile[]; storageEnergy?: number } = {}
) {
  const objs: object[] = [
    { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
    { type: "source", ...source },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "storage", ...STORAGE, energy: opts.storageEnergy ?? 0 },
    ...extensions(EXTENSIONS, { energy: 50, level: 4 })
  ];
  if (opts.container) objs.push({ type: "container", ...opts.container, energy: 1600 });
  if (opts.roads) objs.push(...opts.roads.map(t => ({ type: "road", ...t })));
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, objs);
  return sim;
}

function keepEstateFull(sim: any): void {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

function shapeOf(creep: SimObject) {
  const count = (part: string) => creep.body.filter((p: { type: string }) => p.type === part).length;
  return { work: count("work"), carry: count("carry"), move: count("move") };
}

function haulerIn(sim: any, pattern: RegExp): SimObject | undefined {
  return objects(sim).find(o => o.type === "creep" && pattern.test(sim.memoryData.creeps?.[o.name]?.job ?? ""));
}

function groundEnergyAt(sim: any, pos: Tile): number {
  return objects(sim)
    .filter(o => o.type === "energy" && rangeTo(o, pos) <= 2)
    .reduce((sum, o) => sum + (o.amount ?? 0), 0);
}

describe("ops store-to-store haul distance sizing", function () {
  this.timeout(120000);
  const bot = opsBot("ops-store-haul-dist");

  const DRAIN_CASES = [
    {
      name: "unroaded home source container farther from storage (0019 geometry)",
      source: { x: 40, y: 40 },
      container: { x: 40, y: 41 },
      kind: "haul" as const,
      expectedDist: 18,
      expectedBody: { work: 0, carry: 8, move: 8 }
    },
    {
      name: "roaded home source container farther from storage (0016 geometry)",
      source: { x: 10, y: 10 },
      container: { x: 9, y: 10 },
      roads: lineBetween({ x: 9, y: 10 }, STORAGE),
      kind: "roadHaul" as const,
      expectedDist: 16,
      expectedBody: { work: 0, carry: 8, move: 4 }
    },
    {
      name: "unroaded home source container at equal distance (0017 geometry)",
      source: { x: 40, y: 10 },
      container: { x: 40, y: 9 },
      kind: "haul" as const,
      expectedDist: 15,
      expectedBody: { work: 0, carry: 7, move: 7 }
    }
  ];

  for (const c of DRAIN_CASES) {
    it(`${c.name}: sizes ${c.kind} for store distance + margin and drains container`, () => {
      const sim = makeWorld(bot.file, c.source, { container: c.container, roads: c.roads });
      keepEstateFull(sim);

      const ready = runUntil(sim, 400, () => {
        keepEstateFull(sim);
        const h = haulerIn(sim, new RegExp(`^${c.kind}:src:`));
        const m = objects(sim).find(
          o =>
            o.type === "creep" &&
            /^mine:src:/.test(sim.memoryData.creeps?.[o.name]?.job ?? "") &&
            rangeTo(o, c.source) <= 1 &&
            shapeOf(o).work === 5
        );
        return Boolean(h && m);
      });
      assert.isTrue(ready, `never spawned both ${c.kind} and 5W miner`);

      const plan = sim.memoryData.opsPlans?.[ROOM];
      const op = (plan?.ops ?? []).find(
        (o: any) => o.kind === c.kind && new RegExp(`^${c.kind}:src:.*->spawn:`).test(o.id)
      );
      assert.isOk(op, `missing planned ${c.kind}:src->spawn op`);
      assert.equal(op.inputs.dist, c.expectedDist, `wrong effDist for ${c.name}`);
      assert.deepEqual(op.inputs.crew.body, c.expectedBody, `wrong planned body for ${c.name}`);
      assert.deepEqual(op.score, JSON.parse(JSON.stringify(OP_TYPES[c.kind].score(op.inputs))), op.id);
      assert.deepEqual(shapeOf(haulerIn(sim, new RegExp(`^${c.kind}:src:`))!), c.expectedBody);

      const contStart = objects(sim).find(
        o => o.type === "container" && o.x === c.container.x && o.y === c.container.y
      )!;
      contStart.store.energy = 1600;

      let minE = 1600;
      let maxE = 1600;
      let maxGround = 0;
      let decayEstimate = 0;
      for (let t = 0; t < 600; t++) {
        keepEstateFull(sim);
        sim.tick();
        const cont = objects(sim).find(o => o.type === "container" && o.x === c.container.x && o.y === c.container.y);
        assert.isOk(cont, "source container disappeared");
        const e = cont!.store.energy ?? 0;
        if (e < minE) minE = e;
        if (e > maxE) maxE = e;
        const g = groundEnergyAt(sim, c.source);
        if (g > maxGround) maxGround = g;
        if (g > 0) decayEstimate += Math.ceil(g / 1000);
      }

      const endE = objects(sim).find(
        o => o.type === "container" && o.x === c.container.x && o.y === c.container.y
      )!.store.energy;
      assert.isBelow(
        endE,
        1000,
        `${c.name}: container did not drain (end=${endE}, min=${minE}, max=${maxE}, maxGround=${maxGround}, rot~${decayEstimate})`
      );
      assert.equal(maxGround, 0, `${c.name}: saw ground overflow maxGround=${maxGround} (rot~${decayEstimate})`);
      assert.equal(sim.errors.length, 0, sim.errors[0]);
    });
  }

  it("bare unroaded home source without container keeps source->spawn sizing unchanged", () => {
    const sim = makeWorld(bot.file, { x: 40, y: 40 });
    keepEstateFull(sim);

    const hired = runUntil(sim, 300, () => {
      keepEstateFull(sim);
      return haulerIn(sim, /^haul:src:/);
    });
    assert.isTrue(hired, "never spawned bare source hauler");

    const plan = sim.memoryData.opsPlans?.[ROOM];
    const op = (plan?.ops ?? []).find((o: any) => o.kind === "haul" && /^haul:src:.*->spawn:/.test(o.id));
    assert.isOk(op, "missing planned bare haul op");
    assert.equal(op.inputs.dist, 15, "bare unroaded source effDist must stay 15");
    const expected = haulerBodyFor(SOURCE_RATE, 15, BUDGET, false, false)!;
    assert.deepEqual(shapeOf(haulerIn(sim, /^haul:src:/)!), expected);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});

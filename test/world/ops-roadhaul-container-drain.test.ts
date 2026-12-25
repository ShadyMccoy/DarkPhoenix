import { assert } from "chai";
import { OP_TYPES } from "../../src/ops/kinds";
import { BORDERED_TERRAIN, SimObject, extensions, objects, opsBot, rangeTo, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 18, y: 25 };
const STORAGE = { x: 17, y: 25 };
const SOURCE = { x: 33, y: 25 };
const CONTAINER = { x: 32, y: 25 };
const CTRL = { x: 25, y: 10 };
const EXTENSIONS = 20;

const ROAD_TILES = Array.from({ length: SOURCE.x - SPAWN.x - 1 }, (_, i) => ({
  x: SPAWN.x + 1 + i,
  y: SPAWN.y
}));

function makeWorld(botFile: string) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
    { type: "source", ...SOURCE },
    { type: "container", ...CONTAINER, energy: 1800 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "storage", ...STORAGE, energy: 0 },
    ...extensions(EXTENSIONS, { energy: 50, level: 4 }),
    ...ROAD_TILES.map(t => ({ type: "road", ...t }))
  ]);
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

function sourceContainer(sim: any): SimObject | undefined {
  return objects(sim).find(o => o.type === "container" && o.x === CONTAINER.x && o.y === CONTAINER.y);
}

function groundEnergyAtSource(sim: any): number {
  return objects(sim)
    .filter(o => o.type === "energy" && rangeTo(o, SOURCE) <= 2)
    .reduce((sum, o) => sum + (o.amount ?? 0), 0);
}

describe("ops roadHaul container drain", function () {
  this.timeout(120000);
  const bot = opsBot("ops-roadhaul-container-drain");

  it("sizes roadHaul on a d=14 paved home source with a seeded container to 8C:4M and drains it under a 5W miner", () => {
    const sim = makeWorld(bot.file);
    keepEstateFull(sim);

    const ready = runUntil(sim, 300, () => {
      keepEstateFull(sim);
      const hauler = objects(sim).find(
        o => o.type === "creep" && /^roadHaul:src:/.test(sim.memoryData.creeps?.[o.name]?.job ?? "")
      );
      const miner = objects(sim).find(
        o =>
          o.type === "creep" &&
          /^mine:src:/.test(sim.memoryData.creeps?.[o.name]?.job ?? "") &&
          rangeTo(o, SOURCE) <= 1 &&
          shapeOf(o).work === 5
      );
      return Boolean(hauler && miner);
    });

    assert.isTrue(ready, "never spawned both roadHaul and 5W miner at source");

    const plan = sim.memoryData.opsPlans?.[ROOM];
    const rhOp = (plan?.ops ?? []).find((op: any) => op.kind === "roadHaul" && /^roadHaul:src:.*->spawn:/.test(op.id));
    assert.isOk(rhOp, "missing planned roadHaul:src->spawn op");
    assert.equal(rhOp.inputs.dist, 15, "expected edge.dist === 14 (effDist === 15)");
    assert.deepEqual(rhOp.inputs.crew.body, { work: 0, carry: 8, move: 4 });
    assert.deepEqual(rhOp.score, JSON.parse(JSON.stringify(OP_TYPES.roadHaul.score(rhOp.inputs))), rhOp.id);

    const hauler = objects(sim).find(
      o => o.type === "creep" && /^roadHaul:src:/.test(sim.memoryData.creeps?.[o.name]?.job ?? "")
    )!;
    assert.deepEqual(shapeOf(hauler), { work: 0, carry: 8, move: 4 });

    const contStart = sourceContainer(sim)!;
    contStart.store.energy = 1800;

    let minContainerEnergy = 1800;
    let maxContainerEnergy = 1800;
    let maxGroundEnergy = 0;

    for (let t = 0; t < 600; t++) {
      keepEstateFull(sim);
      sim.tick();
      const cont = sourceContainer(sim);
      assert.isOk(cont, "source container disappeared");
      const e = cont!.store.energy ?? 0;
      if (e < minContainerEnergy) minContainerEnergy = e;
      if (e > maxContainerEnergy) maxContainerEnergy = e;
      const g = groundEnergyAtSource(sim);
      if (g > maxGroundEnergy) maxGroundEnergy = g;
    }

    const endEnergy = sourceContainer(sim)!.store.energy ?? 0;
    assert.isBelow(
      endEnergy,
      1000,
      `expected 8C:4M roadHaul to drain container below 1000 from 1800 under 5W miner (end=${endEnergy}, min=${minContainerEnergy}, max=${maxContainerEnergy}, maxGround=${maxGroundEnergy})`
    );
    assert.equal(maxGroundEnergy, 0, `expected zero ground overflow at source, saw maxGround=${maxGroundEnergy}`);
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});

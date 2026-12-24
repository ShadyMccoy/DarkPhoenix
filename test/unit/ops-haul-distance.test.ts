import { assert } from "chai";
import { SOURCE_RATE } from "../../src/primitives";
import { haulerBodyFor } from "../../src/sizing";
import { BORDERED_TERRAIN, SimObject, extensions, objects, opsBot, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 18, y: 25 };
const EXTENSIONS = 20;
const BUDGET = 300 + EXTENSIONS * 50;

const ROUTES = [
  { name: "short", dist: 6, roaded: false },
  { name: "medium", dist: 15, roaded: false },
  { name: "long", dist: 28, roaded: false },
  { name: "long, paved", dist: 28, roaded: true }
];

const roadsBetween = (from: number, to: number) =>
  Array.from({ length: to - from - 1 }, (_, i) => ({ type: "road", x: from + 1 + i, y: SPAWN.y }));

function world(botFile: string, dist: number, roaded: boolean) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", x: SPAWN.x + dist, y: SPAWN.y },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    ...extensions(EXTENSIONS, { energy: 50, level: 4 }),
    ...(roaded ? roadsBetween(SPAWN.x, SPAWN.x + dist) : [])
  ]);
  return sim;
}

function keepEstateFull(sim: any): void {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
}

function haulerIn(sim: any): SimObject | undefined {
  return objects(sim).find(
    o => o.type === "creep" && /^(haul|roadHaul):/.test(sim.memoryData.creeps?.[o.name]?.job ?? "")
  );
}

function shapeOf(creep: SimObject) {
  const count = (part: string) => creep.body.filter((p: { type: string }) => p.type === part).length;
  return { work: count("work"), carry: count("carry"), move: count("move") };
}

describe("ops haul sizing over distance", function () {
  this.timeout(120000);
  const bot = opsBot("ops-haul-distance");

  for (const route of ROUTES) {
    it(`${route.name} route (d=${route.dist}): the spawned hauler is the body sized for that route`, () => {
      const sim = world(bot.file, route.dist, route.roaded);
      keepEstateFull(sim);

      const hired = runUntil(sim, 300, () => {
        keepEstateFull(sim);
        return haulerIn(sim);
      });
      assert.isTrue(hired, "never spawned a hauler");

      const expected = haulerBodyFor(SOURCE_RATE, route.dist, BUDGET, route.roaded, false)!;
      assert.isBelow(expected.carry, haulerBodyFor(1000, route.dist, BUDGET, route.roaded)!.carry, "budget decides");
      assert.deepEqual(shapeOf(haulerIn(sim)!), expected);
      assert.equal(sim.errors.length, 0);
    });
  }
});

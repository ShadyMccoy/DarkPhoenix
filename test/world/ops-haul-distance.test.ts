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

interface Tile {
  x: number;
  y: number;
}

const east = (dist: number): Tile => ({ x: SPAWN.x + dist, y: SPAWN.y });
const NORTH_EAST: Tile = { x: SPAWN.x + 20, y: SPAWN.y - 8 };

/** The tiles the bot itself would pave: source toward spawn, diagonal first, stopping beside it. */
function lineFrom(source: Tile): Tile[] {
  const tiles: Tile[] = [];
  let { x, y } = source;
  for (;;) {
    x += Math.sign(SPAWN.x - x);
    y += Math.sign(SPAWN.y - y);
    if (Math.max(Math.abs(x - SPAWN.x), Math.abs(y - SPAWN.y)) <= 1) return tiles;
    tiles.push({ x, y });
  }
}

const without = (tiles: Tile[], at: number, n: number) => [...tiles.slice(0, at), ...tiles.slice(at + n)];
const LINE = lineFrom(east(15));

interface Route {
  name: string;
  dist: number;
  source?: Tile;
  roads?: Tile[];
  roaded: boolean;
}

const ROUTES: Route[] = [
  { name: "short, bare", dist: 6, roaded: false },
  { name: "medium, bare", dist: 15, roaded: false },
  { name: "long, bare", dist: 28, roaded: false },
  { name: "long, paved", dist: 28, roads: lineFrom(east(28)), roaded: true },
  { name: "short, paved: roads save nothing", dist: 6, roads: lineFrom(east(6)), roaded: false },
  { name: "medium, 11 of 13 paved, gap at source", dist: 15, roads: without(LINE, 0, 2), roaded: true },
  { name: "medium, 11 of 13 paved, gap midway", dist: 15, roads: without(LINE, 5, 2), roaded: true },
  { name: "medium, 11 of 13 paved, gap at spawn", dist: 15, roads: without(LINE, 11, 2), roaded: true },
  { name: "medium, 10 of 13 paved", dist: 15, roads: without(LINE, 0, 3), roaded: false },
  { name: "diagonal, paved", dist: 20, source: NORTH_EAST, roads: lineFrom(NORTH_EAST), roaded: true }
];

function world(botFile: string, route: Route) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", ...(route.source ?? east(route.dist)) },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    ...extensions(EXTENSIONS, { energy: 50, level: 4 }),
    ...(route.roads ?? []).map(t => ({ type: "road", ...t }))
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
    it(`${route.name} (d=${route.dist}): the spawned hauler is the body sized for that route`, () => {
      const sim = world(bot.file, route);
      keepEstateFull(sim);

      const hired = runUntil(sim, 300, () => {
        keepEstateFull(sim);
        return haulerIn(sim);
      });
      assert.isTrue(hired, "never spawned a hauler");

      const steps = route.dist - 1;
      const unpaved = route.roaded ? lineFrom(route.source ?? east(route.dist)).length - (route.roads?.length ?? 0) : 0;
      const effDist = route.roaded ? Math.ceil((steps + unpaved + steps) / 2) + 1 : route.dist;
      const expected = haulerBodyFor(SOURCE_RATE, effDist, BUDGET, route.roaded, false)!;
      assert.isBelow(expected.carry, haulerBodyFor(1000, effDist, BUDGET, route.roaded)!.carry, "budget decides");
      assert.deepEqual(shapeOf(haulerIn(sim)!), expected);
      assert.equal(sim.errors.length, 0);
    });
  }
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { HARVEST_POWER, SOURCE_RATE } from "../../src/primitives";
import { BodyShape, minerBody } from "../../src/sizing";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../../test/sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const SOURCE = { x: 40, y: 25 };
const SPAWN_CAPACITY = 300;
const EXTENSION_CAPACITY: Record<number, number> = { 2: 50, 3: 50, 4: 50, 5: 50 };
/** The no-container window's body is the one a bare spawn affords, whatever the budget. */
const BARE_SPAWN_BUDGET = 300;

const budgetOf = (rcl: number, exts: number): number => SPAWN_CAPACITY + exts * EXTENSION_CAPACITY[rcl];

/** 50x50 terrain that leaves the source only `spots` walkable neighbours, the one facing the spawn first. */
function terrainWithSpots(spots: number): string[] {
  const around = [[-1, 0], [-1, -1], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
  const walls = new Set(around.slice(spots).map(([dx, dy]) => `${SOURCE.x + dx},${SOURCE.y + dy}`));
  return BORDERED_TERRAIN.map((row, y) =>
    row
      .split("")
      .map((ch, x) => (walls.has(`${x},${y}`) ? "#" : ch))
      .join("")
  );
}

interface Situation {
  rcl: number;
  exts: number;
  container?: boolean;
  links?: boolean;
  spots?: number;
}

function world(botFile: string, s: Situation) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, terrainWithSpots(s.spots ?? 8), [
    { type: "controller", x: 25, y: 10, owned: true, level: s.rcl, progress: 0 },
    { type: "source", ...SOURCE },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: SPAWN_CAPACITY },
    ...extensions(s.exts, { level: s.rcl, energy: EXTENSION_CAPACITY[s.rcl] }),
    ...(s.container ? [{ type: "container", x: SOURCE.x - 1, y: SOURCE.y }] : []),
    ...(s.links
      ? [
          { type: "link", x: SPAWN.x + 2, y: SPAWN.y },
          { type: "link", x: SOURCE.x - 2, y: SOURCE.y }
        ]
      : [])
  ]);
  return sim;
}

/** Full estate every tick: energyAvailable equals capacity, so the budget is capacity with or without live inflow. */
function topUp(sim: any, rcl: number): void {
  for (const o of objects(sim)) {
    if (o.type === "spawn") o.store.energy = SPAWN_CAPACITY;
    if (o.type === "extension") o.store.energy = EXTENSION_CAPACITY[rcl];
  }
}

function miners(sim: any): any[] {
  const memory = sim.memoryData.creeps ?? {};
  return objects(sim).filter(o => o.type === "creep" && memory[o.name]?.job?.startsWith("mine:"));
}

function shapeOf(creep: any): BodyShape {
  const count = (type: string) => creep.body.filter((p: any) => p.type === type).length;
  return { work: count("work"), carry: count("carry"), move: count("move") };
}

describe("ops mining: the miner body spawned in a room", function () {
  this.timeout(120000);
  const bot = opsBot("ops-mining-body");

  const sized = (budget: number): BodyShape => minerBody(budget)!;
  const window = (): BodyShape => ({ ...minerBody(BARE_SPAWN_BUDGET)!, carry: 1 });
  const linked = (budget: number): BodyShape => ({ ...minerBody(budget)!, carry: 1 });

  const CASES: (Situation & { name: string; expected: (budget: number) => BodyShape })[] = [
    { name: "no container, budget 300", rcl: 2, exts: 0, expected: window },
    { name: "no container, budget 500", rcl: 2, exts: 4, expected: window },
    { name: "no container, budget 550 leaves the window", rcl: 2, exts: 5, expected: sized },
    { name: "container, budget 300", rcl: 2, exts: 0, container: true, expected: sized },
    { name: "container, budget 500", rcl: 2, exts: 4, container: true, expected: sized },
    { name: "no container, budget 800", rcl: 3, exts: 10, expected: sized },
    { name: "no links, budget 1800", rcl: 5, exts: 30, expected: sized },
    { name: "links at source and spawn, budget 1800", rcl: 5, exts: 30, links: true, expected: linked }
  ];

  for (const c of CASES) {
    it(`RCL${c.rcl} +${c.exts}ext, ${c.name}`, () => {
      const sim = world(bot.file, c);
      const staffed = runUntil(sim, 400, () => {
        topUp(sim, c.rcl);
        return miners(sim).length > 0;
      });
      assert.isTrue(staffed, "never staffed a miner");
      assert.deepEqual(shapeOf(miners(sim)[0]), c.expected(budgetOf(c.rcl, c.exts)));
      assert.equal(sim.errors.length, 0);
    });
  }
});

describe("ops mining: miners staffed against the source's standing room", function () {
  this.timeout(120000);
  const bot = opsBot("ops-mining-spots");

  // A 2W miner takes 4 of the source's 10 e/t, so an open source wants three.
  const wanted = Math.ceil(SOURCE_RATE / (minerBody(BARE_SPAWN_BUDGET)!.work * HARVEST_POWER));

  for (const spots of [8, 3, 2, 1]) {
    it(`a source with ${spots} open tiles gets min(${spots}, ${wanted}) miners`, () => {
      const sim = world(bot.file, { rcl: 2, exts: 0, spots });
      let most = 0;
      runFor(sim, 300, () => {
        topUp(sim, 2);
        most = Math.max(most, miners(sim).length);
      });
      const mine = plan(sim, ROOM).ops.find((op: any) => op.kind === "mine");
      assert.equal(mine.target, Math.min(spots, wanted), "planned miners");
      assert.equal(most, Math.min(spots, wanted), "miners alive at once");
      assert.equal(sim.errors.length, 0);
    });
  }
});

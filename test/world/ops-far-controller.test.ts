/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { CREEP_LIFE } from "../../src/primitives";
import { upgraderBody } from "../../src/sizing";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const Y = 12;
const SPAWN_X = 6;
const CTRL_X = 44;
const CAPACITY = 1300;

const partsOf = (creep: any) => {
  const count = (type: string) => creep.body.filter((p: any) => p.type === type).length;
  return { work: count("work"), carry: count("carry"), move: count("move") };
};

function world(botFile: string, paved: boolean) {
  const sim = new FastSim({ botFile, logConsole: false });
  const roads = Array.from({ length: CTRL_X - SPAWN_X - 2 }, (_, i) => ({ type: "road", x: SPAWN_X + 1 + i, y: Y }));
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: CTRL_X, y: Y, owned: true, level: 4, progress: 0 },
    { type: "source", x: 6, y: 20 },
    { type: "source", x: 12, y: 26 },
    { type: "spawn", name: "Spawn1", x: SPAWN_X, y: Y, energy: 300 },
    { type: "storage", x: SPAWN_X, y: Y - 2, energy: 20000 },
    ...extensions(20, { level: 4, energy: 50 }),
    ...(paved ? roads.map(r => ({ ...r, hits: 5000, hitsMax: 5000 })) : [])
  ]);
  return sim;
}

describe("ops upgraders for a far controller", function () {
  this.timeout(120000);
  const bot = opsBot("ops-far-controller");

  const firstUpgrader = (paved: boolean) => {
    const sim = world(bot.file, paved);
    let hire: any;
    let creep: any;
    let left = 0;
    let walked = 0;
    const arrived = runUntil(sim, 2500, () => {
      for (const o of objects(sim)) if (o.type === "constructionSite") delete sim.roomObjects[o._id];
      creep = objects(sim).find(o => o.type === "creep" && (creep ? o.name === creep.name : o.name?.startsWith("upgrade_")));
      if (!creep) return false;
      hire = hire ?? plan(sim, ROOM).ops.find((o: any) => o.kind === "upgrade");
      if (creep.spawning) return false;
      left = left || sim.gameTime;
      walked = sim.gameTime - left;
      return sim.memoryData.creeps[creep.name].arrived;
    });
    assert.deepEqual(sim.errors, []);
    assert.isTrue(arrived, "no upgrader ever reached the controller");
    return { body: partsOf(creep), crew: hire.inputs.crew, walked };
  };

  it("buys the MOVE its own walk pays for, and gets there when planned", () => {
    const { body, crew, walked } = firstUpgrader(false);
    assert.deepEqual(body, upgraderBody(CAPACITY, body.work, crew.walk));
    assert.isAbove(body.move, 1, "crawls the whole way on one MOVE");
    assert.approximately(walked, CREEP_LIFE - crew.arrivalTtl, 25);
  });

  it("counts a road there as half the walk", () => {
    const plain = firstUpgrader(false).crew.walk;
    const paved = firstUpgrader(true).crew.walk;
    assert.approximately(paved, plain / 2, 2);
  });
});

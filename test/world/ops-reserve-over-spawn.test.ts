/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { extensions, objects, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "E1S26";
const MID = "E1S27";
const REMOTE = "E1S28";
const OPEN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);

function putCreep(
  sim: any,
  name: string,
  room: string,
  x: number,
  y: number,
  body: string[],
  memory: Record<string, any>
) {
  sim.memoryData.creeps[name] = memory;
  sim.roomObjects[`${name}Obj`] = {
    _id: `${name}Obj`,
    type: "creep",
    name,
    room,
    x,
    y,
    user: sim.user._id,
    hits: body.length * 100,
    hitsMax: body.length * 100,
    fatigue: 0,
    ageTime: sim.gameTime + 1400,
    spawning: false,
    store: { energy: 0 },
    storeCapacity: body.filter(p => p === "carry").length * 50,
    body: body.map(type => ({ type, hits: 100 }))
  };
}

function setupLongWalkWorld(botFile: string, endTime: number) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
    { type: "source", _id: "home0", x: 35, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, store: { energy: 50000 } },
    ...extensions(40, { level: 6, energy: 50 })
  ]);
  sim.addRoom(MID, OPEN, []);
  sim.addRoom(REMOTE, OPEN, [
    { type: "controller", _id: "remCtrl", x: 25, y: 25, owned: false, level: 0, reservation: { user: "bot", endTime } },
    { type: "source", _id: "rem0", x: 25, y: 20 }
  ]);
  sim.memoryData.creeps = {};
  putCreep(sim, "s1", MID, 25, 25, ["move"], { job: `scout:${HOME}`, opRoom: HOME });
  putCreep(sim, "remMiner", REMOTE, 25, 21, ["work", "work", "work", "work", "work", "move"], {
    job: "mine:src:rem0",
    opRoom: HOME,
    arrived: true
  });
  return sim;
}

describe("ops reserve-over-spawn: long-walk remote reserve never bursts parallel 2C2M", function () {
  this.timeout(120000);
  const bot = opsBot("ops-reserve-over-spawn");

  it("spawns at most one 2C2M reserver in transit across E1S26->E1S27->E1S28 (target=0)", () => {
    const sim = setupLongWalkWorld(bot.file, 2200);
    const seen = new Set<string>();
    const spawnTicks: number[] = [];
    let maxConcurrent = 0;

    runFor(sim, 700, () => {
      for (const o of objects(sim)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 50;
      }
      const sp = objects(sim).find(o => o.type === "spawn" && o.spawning);
      if (sp && !seen.has(sp.spawning.name)) {
        seen.add(sp.spawning.name);
        const job = sim.memoryData.creeps?.[sp.spawning.name]?.job ?? "";
        if (job === "reserve:ctrl:remCtrl") spawnTicks.push(sim.gameTime);
      }
      const liveReserv = objects(sim).filter(
        o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job === "reserve:ctrl:remCtrl"
      );
      if (liveReserv.length > maxConcurrent) maxConcurrent = liveReserv.length;
    });

    assert.deepEqual(sim.errors, []);
    assert.isAtLeast(spawnTicks.length, 1, "expected at least 1 reserver to spawn during test window");
    assert.isAtMost(
      maxConcurrent,
      1,
      `expected at most 1 live 2C2M reserver on long walk, saw ${maxConcurrent} (spawn ticks: ${spawnTicks.join(", ")})`
    );
    assert.isAtMost(
      spawnTicks.length,
      1,
      `expected at most 1 2C2M reserver spawned within 700t, got ${spawnTicks.length} at ticks ${spawnTicks.join(", ")}`
    );
  });
});

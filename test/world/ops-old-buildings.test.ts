/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const ROOM = "W3S33";
const FORMER = "former";

function world(botFile: string, level: number, exts: number, extra: object[] = []): any {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 8, owned: true, level, progress: 0 },
    { type: "source", x: 8, y: 25 },
    { type: "source", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(exts, { energy: 50, level }),
    ...extra
  ]);
  sim.users[FORMER] = { _id: FORMER, username: "Former" };
  for (const [type, x, y, store, cap] of [
    ["link", 24, 10, { energy: 0 }, 800],
    ["terminal", 27, 22, { energy: 3457, GO: 459 }, 300000]
  ] as [string, number, number, Record<string, number>, number][]) {
    const _id = `old-${type}`;
    sim.roomObjects[_id] = {
      _id,
      type,
      room: ROOM,
      x,
      y,
      user: FORMER,
      store,
      storeCapacity: cap,
      hits: 1000,
      hitsMax: 1000,
      cooldown: 0,
      notifyWhenAttacked: false
    };
  }
  return sim;
}

const old = (sim: any): string[] =>
  objects(sim)
    .filter(o => o.user === FORMER && o.type !== "ruin")
    .map(o => o.type)
    .sort();

describe("ops old buildings: what a former owner left does not take our slots", function () {
  this.timeout(120000);
  const bot = opsBot("ops-old-buildings");

  it("at level 2 the empty link goes and the stocked terminal stands", () => {
    const sim = world(bot.file, 2, 5);
    runFor(sim, 5);
    assert.deepEqual(old(sim), ["terminal"]);
    assert.equal(sim.errors.length, 0);
  });

  it("at level 6 the stocked terminal goes too", () => {
    const sim = world(bot.file, 6, 40, [{ type: "storage", x: 23, y: 23, energy: 20000 }]);
    assert.isTrue(runUntil(sim, 5, () => old(sim).length === 0), `still standing: ${old(sim).join()}`);
    assert.equal(sim.errors.length, 0);
  });
});

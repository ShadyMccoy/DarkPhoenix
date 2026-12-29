/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { lendFloat, whyWaiting } = require("../sim/hubFloat");

const ROOM = "W0N0";

function world(opts: { bank?: number; carried?: number; stored?: number; cost?: number; ready?: boolean; busy?: boolean }): any {
  const { bank = 0, carried = 0, stored = 0, cost = 800, ready = false, busy = false } = opts;
  const at = (type: string, x: number, energy: number, more: object = {}) => ({ type, room: ROOM, x, y: 25, store: { energy }, ...more });
  return {
    gameTime: 10,
    roomObjects: {
      bank: at("storage", 25, bank),
      spawn: at("spawn", 27, 0, { storeCapacityResource: { energy: 300 }, spawning: busy ? { name: "x" } : null }),
      ext: at("extension", 28, stored, { storeCapacityResource: { energy: 1000 } }),
      filler: at("creep", 24, carried, { name: "f", storeCapacity: 300 })
    },
    memoryData: {
      creeps: { f: { job: "fill:spawn:W0N0" } },
      opsSpawn: { [ROOM]: { tick: 10, ready, order: "up", queue: [{ id: "up", cost }] } }
    }
  };
}
const total = (sim: any): number => Object.values<any>(sim.roomObjects).reduce((n, o) => n + o.store.energy, 0);

describe("hub gym: the lent float and the reasons a spawn waits", () => {
  it("lends no more than the float, and takes it all back from the next income", () => {
    const sim = world({});
    const loan = { debt: 0 };
    for (let i = 0; i < 5; i++) {
      lendFloat(sim, ROOM, 500, loan);
      sim.roomObjects.ext.store.energy += sim.roomObjects.filler.store.energy;
      sim.roomObjects.filler.store.energy = 0;
    }
    assert.equal(loan.debt, 500);
    assert.equal(total(sim), 500);
    sim.roomObjects.bank.store.energy = 700;
    lendFloat(sim, ROOM, 500, loan);
    assert.equal(loan.debt, 0);
    assert.equal(total(sim), 700);
  });

  const WHY: [string, any, string | null][] = [
    ["the bank cannot cover the body", { bank: 100, stored: 600 }, "empty"],
    ["the bank covers what is missing", { bank: 200, stored: 600 }, "carrying"],
    ["the filler carries what is missing", { carried: 200, stored: 600 }, "carrying"],
    ["the energy is there and kept for another body", { stored: 900 }, "saving"],
    ["the body is ordered this tick", { stored: 900, ready: true }, null],
    ["the spawn is busy", { busy: true }, null]
  ];
  for (const [when, opts, why] of WHY) {
    it(`${why ?? "not waiting"}: ${when}`, () => assert.equal(whyWaiting(world(opts), ROOM), why));
  }
});

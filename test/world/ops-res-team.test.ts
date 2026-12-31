/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { extensions, objects, opsBot, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const REMOTE = "W0N1";
const OPEN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
);
const CTRL = { x: 40, y: 25 };
const SEATS = [
  { x: 39, y: 24 },
  { x: 39, y: 25 },
  { x: 39, y: 26 }
];

/** Rock all round the remote controller but for `seats` tiles. */
function remoteTerrain(seats: number): string[] {
  const open = new Set(SEATS.slice(0, seats).map(s => s.y * 50 + s.x));
  return OPEN.map((row, y) =>
    [...row]
      .map((tile, x) => (Math.max(Math.abs(x - CTRL.x), Math.abs(y - CTRL.y)) <= 1 && !open.has(y * 50 + x) ? "#" : tile))
      .join("")
  );
}

/** Ten extensions of 50: a claimer of one CLAIM (650) is the most this room can hire. */
function observe(botFile: string, seats: number) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
    { type: "source", _id: "home0", x: 35, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(10, { level: 3, energy: 50 })
  ]);
  sim.addRoom(REMOTE, remoteTerrain(seats), [
    { type: "controller", _id: "remCtrl", ...CTRL, owned: false, level: 0 },
    { type: "source", _id: "rem0", x: 42, y: 15 }
  ]);
  let most = 0;
  let bank = 0;
  let lapsed = 0;
  let begun = false;
  runFor(sim, 3000, () => {
    for (const o of objects(sim)) {
      if (o.type === "spawn") o.store.energy = 300;
      if (o.type === "extension") o.store.energy = 50;
    }
    const there = objects(sim).filter(o => o.type === "creep" && o.body.some((p: any) => p.type === "claim"));
    most = Math.max(most, there.length);
    const held = objects(sim).find(o => o._id === "remCtrl")?.reservation;
    const left = held ? held.endTime - sim.gameTime : 0;
    begun = begun || left > 0;
    if (begun && left <= 0) lapsed++;
    bank = Math.max(bank, left);
  });
  assert.deepEqual(sim.errors, []);
  assert.isTrue(begun, "the remote was never reserved");
  return { most, bank, lapsed };
}

describe("ops res-team: claimers of one CLAIM bank a reservation together", function () {
  this.timeout(120000);
  const bot = opsBot("ops-res-team");

  it("with two seats or more, they bank time and the reservation never lapses", () => {
    const { most, bank, lapsed } = observe(bot.file, 3);
    assert.isAtLeast(most, 2, "only ever one claimer at a time");
    assert.isAbove(bank, 400, "no reservation time was banked");
    assert.equal(lapsed, 0, "ticks without a reservation");
  });

  it("with one seat, nobody queues for it", () => {
    const { most, bank } = observe(bot.file, 1);
    // The next one sets out before the last one dies.
    assert.isAtMost(most, 2);
    assert.isBelow(bank, 100);
  });
});

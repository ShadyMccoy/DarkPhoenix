/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM_A = "W41N1";
const ROOM_B = "W42N1";
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 2],
  [1, 4],
  [2, 4],
  [3, 2],
  [3, 3],
  [3, 4]
];

describe("gym: no-market X sharing -> T3 XGH2O synthesis (NOMKT-X-SHARE)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-nomkt-x-share");

  it("shares >= 1000 X from room A to T2-holding room B with zero market and synthesizes XGH2O", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(ROOM_A, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "Spawn41a", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "Spawn41b", x: 23, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 25000, X: 3000 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(7),
      ...extensions(50, { energy: 100, level: 7 })
    ]);
    sim.addRoom(ROOM_B, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "Spawn42a", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "Spawn42b", x: 23, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 25000, GH2O: 1000 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(7),
      ...extensions(50, { energy: 100, level: 7 })
    ]);

    const roomMineral = (room: string, res: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room && (o.type === "terminal" || o.type === "storage" || o.type === "lab"))
        .reduce((sum: number, o: any) => sum + (o.store?.[res] || 0), 0);

    let peakBX = 0;
    let peakBXgh2o = 0;
    let minAX = 3000;
    runFor(sim, 1200, () => {
      peakBX = Math.max(peakBX, roomMineral(ROOM_B, "X"));
      peakBXgh2o = Math.max(peakBXgh2o, roomMineral(ROOM_B, "XGH2O"));
      minAX = Math.min(minAX, roomMineral(ROOM_A, "X"));
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.equal(Object.keys(sim.marketOrders || {}).length, 0);
    assert.isAtLeast(peakBX, 1000, "room B must receive >= 1000 X");
    assert.isAtLeast(minAX, 1000, "room A must retain >= 1000 X");
    assert.isAbove(peakBXgh2o, 0, "room B must synthesize XGH2O from shared X + GH2O");
  });
});

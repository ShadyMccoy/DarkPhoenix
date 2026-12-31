/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, towers } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { syntheticMarket, resolveMarket } = require("../sim/market");

const HOARDER = "W13N1";
const RECV = "W14N1";
const TERM_POS = { x: 34, y: 29 };
const LAB_OFFSETS_6: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2],
  [2, 2],
  [3, 0],
  [3, 2]
];

describe("gym: T2/T3 raw mineral batch sharing across active-lab colonies (RAW-SHARE-T2T3)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-raw-share-t2t3");

  it("hoarder with active labs and X=5000 ships a full BATCH of X to neighbor bidding for X with zero ping-pong", () => {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(HOARDER, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnH1", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "SpawnH2", x: 23, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERM_POS, store: { energy: 20000, X: 5000 } },
      ...LAB_OFFSETS_6.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy), store: { energy: 2000 } })),
      ...towers(7),
      ...extensions(50, { energy: 100, level: 7 })
    ]);
    sim.addRoom(RECV, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnR1", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "SpawnR2", x: 23, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERM_POS, store: { energy: 20000, X: 50, GH2O: 5000 } },
      ...LAB_OFFSETS_6.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy), store: { energy: 2000 } })),
      ...towers(7),
      ...extensions(50, { energy: 100, level: 7 })
    ]);

    const mkt = syntheticMarket(resolveMarket("1", { credits: 1000000 }));
    mkt.open(sim);

    const roomX = (room: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.X || 0), 0);

    let maxRecvX = roomX(RECV);
    let minHoarderX = roomX(HOARDER);
    let sawReverseSend = false;

    runFor(sim, 300, () => {
      mkt.step(sim);
      const rX = roomX(RECV);
      const hX = roomX(HOARDER);
      if (rX > maxRecvX) maxRecvX = rX;
      if (hX < minHoarderX) minHoarderX = hX;
      const rev = sim.audit?.[RECV]?.terminalSends ?? 0;
      if (rev > 0 && hX > 5000) sawReverseSend = true;
    });

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAtLeast(
      sim.audit?.[HOARDER]?.terminalSends ?? 0,
      1,
      `expected hoarder to send X (maxRecvX=${maxRecvX}, minHoarderX=${minHoarderX})`
    );
    assert.isAtLeast(maxRecvX, 1000, `expected receiver to receive full BATCH of X (maxRecvX=${maxRecvX})`);
    assert.isAtMost(minHoarderX, 4050, `expected hoarder X to drop by >= 950 (minHoarderX=${minHoarderX})`);
    assert.isFalse(sawReverseSend, "must not ping-pong X back to hoarder");
  });
});

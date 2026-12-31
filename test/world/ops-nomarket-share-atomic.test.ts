/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const DONOR = "W0N0";
const RECV = "W1N0";
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 2],
  [1, 4],
  [2, 4],
  [3, 2],
  [3, 3],
  [3, 4]
];

describe("gym: 2-colony no-market raw leaf share -> G -> GH -> boost (NOMARKET-RAW-SHARE)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-nomarket-share-atomic");

  function runScenario(withDonorLeaves: boolean, ticks: number, recvH = 200) {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const donorStore: Record<string, number> = { energy: 25000 };
    if (withDonorLeaves) {
      donorStore.Z = 2000;
      donorStore.K = 2000;
      donorStore.U = 2000;
      donorStore.H = 2000;
    }

    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(DONOR, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnD1", x: 25, y: 25, energy: 300 },
      { type: "spawn", name: "SpawnD2", x: 23, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: donorStore },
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
      { type: "terminal", ...TERMINAL_POS, store: { energy: 25000, L: 2000, H: recvH } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(7),
      ...extensions(50, { energy: 100, level: 7 })
    ]);

    const roomMineral = (room: string, res: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.[res] || 0), 0);

    let peakZ = 0;
    let peakK = 0;
    let peakU = 0;
    let peakG = 0;
    let peakGh = 0;
    let boostedParts = 0;
    const seenBoosted = new Set<string>();

    runFor(sim, ticks, () => {
      peakZ = Math.max(peakZ, roomMineral(RECV, "Z"));
      peakK = Math.max(peakK, roomMineral(RECV, "K"));
      peakU = Math.max(peakU, roomMineral(RECV, "U"));
      peakG = Math.max(peakG, roomMineral(RECV, "G"));
      peakGh = Math.max(peakGh, roomMineral(RECV, "GH"));
      for (const o of objects(sim)) {
        if (o.type !== "creep" || !Array.isArray(o.body) || seenBoosted.has(o._id)) continue;
        const gh = o.body.filter((p: any) => p.boost === "GH").length;
        if (gh > 0) {
          seenBoosted.add(o._id);
          boostedParts += gh;
        }
      }
    });

    return { errors: sim.errors.length, peakZ, peakK, peakU, peakG, peakGh, boostedParts, orders: Object.keys(sim.marketOrders || {}).length };
  }

  it("shares missing raw leaves (Z/K/U) with zero market, synthesizes G and GH, and applies GH boost", () => {
    const res = runScenario(true, 1600);
    assert.equal(res.errors, 0);
    assert.equal(res.orders, 0);
    assert.isAbove(res.peakZ, 0, "receiver should get Z from donor");
    assert.isAbove(res.peakK, 0, "receiver should get K from donor");
    assert.isAbove(res.peakU, 0, "receiver should get U from donor");
    assert.isAbove(res.peakG, 0, "receiver should synthesize G");
    assert.isAbove(res.peakGh, 0, "receiver should synthesize GH");
    assert.isAbove(res.boostedParts, 0, "receiver should apply GH boost");
  });

  it("pulls missing raw leaves (Z/K/U) even when receiver already holds H=2000 >= target and G=0", () => {
    const res = runScenario(true, 1600, 2000);
    assert.equal(res.errors, 0);
    assert.equal(res.orders, 0);
    assert.isAbove(res.peakZ, 0, "receiver with H=2000 should get Z from donor");
    assert.isAbove(res.peakK, 0, "receiver with H=2000 should get K from donor");
    assert.isAbove(res.peakU, 0, "receiver with H=2000 should get U from donor");
    assert.isAbove(res.peakG, 0, "receiver with H=2000 should synthesize G");
    assert.isAbove(res.peakGh, 0, "receiver with H=2000 should synthesize GH");
    assert.isAbove(res.boostedParts, 0, "receiver with H=2000 should apply GH boost");
  });

  it("synthesizes neither G nor GH when donor lacks Z/K/U and market is closed", () => {
    const res = runScenario(false, 600);
    assert.equal(res.errors, 0);
    assert.equal(res.orders, 0);
    assert.equal(res.peakG, 0);
    assert.equal(res.peakGh, 0);
    assert.equal(res.boostedParts, 0);
  });
});

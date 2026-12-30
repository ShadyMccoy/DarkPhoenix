/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, find, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const ORE = "Z";
const NEAR = { x: 34, y: 19 };
const FAR = { x: 45, y: 6 };

function world(botFile: string, at: { x: number; y: number }, mineralAmount: number, extractor = true, bank = 50000) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: bank },
    ...extensions(40, { energy: 50, level: 6 }),
    { type: "mineral", ...at, mineralType: ORE, mineralAmount },
    { type: "container", x: at.x - 1, y: at.y + 1 },
    ...(extractor ? [{ type: "extractor", owned: true, ...at }] : [])
  ]);
  return sim;
}

const miners = (sim: any) =>
  objects(sim).filter(o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job?.startsWith("mineMineral:"));
const stored = (sim: any): number => find(sim, "storage")!.store[ORE] || 0;
const left = (sim: any): number => find(sim, "mineral")!.mineralAmount;
/** Everything energy became: control points, structures, and what lies in the storage. */
const energyMade = (sim: any): number => {
  const audit = sim._ensureAudit(ROOM);
  return (audit.upgraded as number) + (audit.built as number) + (find(sim, "storage")!.store.energy as number);
};

describe("gym 1: digging minerals", function () {
  this.timeout(120000);
  const bot = opsBot("ops-dig");

  const TICKS = 4500;
  const lived = (at: { x: number; y: number }, extractor = true, bank = 50000) => {
    const sim = world(bot.file, at, 35000, extractor, bank);
    let overlap = 0;
    let stated = 0;
    let since = 0;
    let staffed = 0;
    runFor(sim, TICKS, () => {
      const crew = miners(sim).length;
      if (crew > 1) overlap++;
      if (crew > 0) staffed++;
      if (staffed > 0) since++;
      for (const o of plan(sim, ROOM)?.ops ?? [])
        if (o.kind === "spawn" && /^(mineMineral|haulMineral):/.test(o.inputs.forId)) stated += o.score.energyEt;
    });
    return { sim, overlap: overlap / TICKS, stated, staffed: staffed / Math.max(1, since) };
  };
  const delivers = ({ sim, overlap, staffed }: ReturnType<typeof lived>): void => {
    const dug = 35000 - left(sim);
    assert.isAbove(dug, 1000, "hardly dug");
    assert.isAtLeast(stored(sim) / dug, 0.9, `stored ${stored(sim)} of ${dug}`);
    assert.isBelow(overlap, 0.1, "two miners at one mineral for longer than a handover");
    assert.isAtLeast(staffed, 0.75, "a dead miner waited too long for its replacement");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  };

  it("far: 90% of what it digs over two lives reaches the storage", () => delivers(lived(FAR)));

  it("near: 90% arrives, and over four starts the energy economy loses no more than the bodies the score states", function () {
    this.timeout(300000);
    let lost = 0;
    let stated = 0;
    for (const bank of [40000, 45000, 50000, 55000]) {
      const digging = lived(NEAR, true, bank);
      delivers(digging);
      assert.isAbove(digging.stated, 0, "never planned a miner");
      stated += digging.stated;
      lost += energyMade(lived(NEAR, false, bank).sim) - energyMade(digging.sim);
    }
    assert.isAtMost(lost, stated, `lost ${lost} e, stated ${stated.toFixed(0)} e over four starts`);
  });

  it("the ledger's promise holds: minerals delivered within 15% of the score", () => {
    const sim = world(bot.file, NEAR, 35000);
    assert.isTrue(
      runUntil(sim, 1500, () => stored(sim) > 0),
      "nothing delivered"
    );
    const from = stored(sim);
    const promised = plan(sim, ROOM).ops.find((o: any) => o.kind === "haulMineral").score.gives[0].rate;
    runFor(sim, 800);
    assert.closeTo((stored(sim) - from) / 800 / promised, 1, 0.15);
  });

  it("an empty mineral hires nobody", () => {
    const sim = world(bot.file, NEAR, 0);
    let hired = 0;
    runFor(sim, 1500, () => (hired += miners(sim).length));
    assert.equal(hired, 0);
  });

  it("a mineral that runs dry is emptied, 95% of it arrives, and its miner is not replaced", () => {
    const sim = world(bot.file, NEAR, 500);
    const seen = new Set<string>();
    runFor(sim, 4000, () => miners(sim).forEach(d => seen.add(d.name)));
    assert.equal(left(sim), 0);
    assert.isAtLeast(stored(sim), 475);
    assert.equal(seen.size, 1);
    assert.equal(miners(sim).length, 0, "the miner was never let go");
  });
});

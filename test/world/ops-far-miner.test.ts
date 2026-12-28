/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { minerBody } from "../../src/sizing";
import { FAR_COLONY, POCKET, addFarColony } from "../sim/keeperWorld";
import { objects, opsBot, plan, runUntil } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { setGcl } = require("../sim/gridWorld");

/** The spawn and ten extensions of W4S27, kept full: the claim is about the walk, not the income behind it. */
const stock = (sim: any): void => {
  for (const o of objects(sim)) {
    if (o.room !== POCKET.home) continue;
    if (o.type === "spawn") o.store.energy = 300;
    if (o.type === "extension") o.store.energy = 50;
  }
};
const BUDGET = 800;

const shape = (body: { type: string }[]): Record<string, number> => {
  const count = (type: string): number => body.filter(p => p.type === type).length;
  return { work: count("work"), carry: count("carry"), move: count("move") };
};

describe("ops far miner", function () {
  this.timeout(120000);
  const bot = opsBot("ops-far-miner");

  it("W4S27 sends W2S28 the miner sized for the walk, and it gets there with more than half its life left", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    addFarColony(sim);
    setGcl(sim, 2);
    const source = objects(sim).find(o => o.type === "source" && o.room === FAR_COLONY)!;
    const job = `mine:src:${source._id}`;
    // The opening's workman takes the same job later: only creeps born as miners count.
    const miners = (): any[] =>
      objects(sim).filter(
        o => o.type === "creep" && o.name.startsWith("mine_") && sim.memoryData.creeps?.[o.name]?.job === job
      );
    // Not beside it: the one tile to dig from may still be held.
    const there = (): any =>
      miners().find(o => o.room === FAR_COLONY && Math.max(Math.abs(o.x - source.x), Math.abs(o.y - source.y)) <= 3);
    let sent: any;
    runUntil(sim, 1700, () => {
      stock(sim);
      sent = sent ?? miners()[0];
      return Boolean(there());
    });
    assert.isOk(sent, "no miner was ever sent");
    const op: any = plan(sim, POCKET.home).ops.find((o: any) => o.id === job);
    assert.isAbove(op.inputs.crew.walk, 200, "the walk this test is about");
    assert.deepEqual(shape(sent.body), minerBody(BUDGET, 10, op.inputs.crew.walk) as any);
    const first = there();
    assert.isOk(first, `none got there: ${miners().map(o => `${o.room} ${o.x},${o.y}`)}`);
    assert.isAbove(first.ageTime - sim.gameTime, 750, "ticks left to dig");
    assert.deepEqual(sim.errors, []);
  });
});

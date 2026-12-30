/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
/** Faults seen in live E1S24 on 2026-12-30, on its own captured map. */
import { assert } from "chai";
import { minerBody } from "../../src/sizing";
import { LONG_HAUL_HOME, LONG_HAUL_WALKS, addLongHaul } from "../sim/longHaulWorld";
import { objects, opsBot, plan, runFor } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");

const BUDGET = 550;
/** Long enough for a miner of any shape to reach the farthest source. */
const TICKS = 1500;
/** Hauler-ticks: one hauler a hundred ticks early, all told. */
const EARLY = 100;
const NEAR = 8;

const ROUTES = Object.entries(LONG_HAUL_WALKS).reduce<{ room: string; walk: number }[]>(
  (out, [room, walks]) => [...out, ...walks.map(walk => ({ room, walk }))],
  []
);
const reach = (a: any, b: any): number =>
  a.room === b.room ? Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) : Infinity;

describe("backlog: long haul", function () {
  this.timeout(60000);
  const bot = opsBot("ops-long-haul-backlog");

  /** The spawn and extensions are kept full: the claims are about what is hired and when, not the income behind it. */
  const world = (): any => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    addLongHaul(sim);
    return sim;
  };
  const stock = (sim: any): void => {
    for (const o of objects(sim)) {
      if (o.type === "spawn") o.store.energy = 300;
      if (o.type === "extension") o.store.energy = 50;
    }
  };
  const minesOf = (sim: any): { room: string; walk: number; op: any; source: any }[] =>
    plan(sim, LONG_HAUL_HOME)
      .ops.filter((o: any) => o.kind === "mine")
      .map((op: any) => {
        const source = objects(sim).find(o => `src:${o._id as string}` === op.inputs.sourceNodeId)!;
        return { room: source.room, walk: op.inputs.crew.walk, op, source };
      });

  describe("LH1 a miner is sized for what its source gives, not for a reserved one", () => {
    let mines: ReturnType<typeof minesOf>;
    before(() => {
      const sim = world();
      stock(sim);
      sim.tick();
      mines = minesOf(sim);
    });

    for (const { room, walk } of ROUTES) {
      it(`${room}, ${walk} tiles`, () => {
        const mine = mines.find(m => m.room === room && m.walk === walk);
        assert.isOk(mine, "not planned");
        assert.deepEqual(mine!.op.inputs.crew.body, minerBody(BUDGET, mine!.op.inputs.sourceRate, walk) as any);
      });
    }
  });

  describe("LH2 haulers do not wait at a source that nobody has dug yet", () => {
    const waited = new Map<string, number>();
    const key = (room: string, walk: number): string => `${room} ${walk}`;
    before(() => {
      const sim = world();
      stock(sim);
      sim.tick();
      const mines = minesOf(sim);
      for (const { room, walk } of mines) waited.set(key(room, walk), 0);
      runFor(sim, TICKS, () => {
        stock(sim);
        const all = objects(sim);
        const crew = all.filter(o => o.type === "creep" && !(o.store.energy > 0));
        for (const { room, walk, source } of mines) {
          if (source.energy < source.energyCapacity) continue;
          if (all.some(o => o.type === "energy" && reach(o, source) <= NEAR)) continue;
          const idle = crew.filter(
            c =>
              reach(c, source) <= NEAR &&
              new RegExp(`^(haul|roadHaul):src:${source._id as string}->`).test(sim.memoryData.creeps?.[c.name]?.job ?? "")
          );
          waited.set(key(room, walk), waited.get(key(room, walk))! + idle.length);
        }
      });
      assert.deepEqual(sim.errors, []);
    });

    for (const { room, walk } of ROUTES) {
      it(`${room}, ${walk} tiles: at most ${EARLY} hauler-ticks`, () => {
        assert.isAtMost(waited.get(key(room, walk)) ?? Infinity, EARLY, "hauler-ticks spent beside an untouched source");
      });
    }
  });
});

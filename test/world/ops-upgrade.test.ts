import { assert } from "chai";
import { planUpgraders } from "../../src/ops/upgradeScore";
import { upgraderBody } from "../../src/sizing";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SOURCES = [
  { x: 40, y: 25 },
  { x: 10, y: 25 }
];
const EXTENSION_CAPACITY: Record<number, number> = { 2: 50, 3: 50, 4: 50, 6: 50 };

interface Case {
  rcl: number;
  exts: number;
  stored?: number;
  sources?: number;
}

const capacityOf = (c: Case) => 300 + c.exts * EXTENSION_CAPACITY[c.rcl];
const nameOf = (c: Case) =>
  `RCL${c.rcl} +${c.exts}ext, ${c.stored ?? 0} stored, ${c.sources ?? SOURCES.length} source(s)`;

function world(botFile: string, c: Case) {
  const sim = new FastSim({ botFile, logConsole: false });
  const bankType = c.rcl >= 4 ? "storage" : "container";
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: c.rcl, progress: 0 },
    ...SOURCES.slice(0, c.sources ?? SOURCES.length).map(s => ({ type: "source", ...s })),
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(c.exts, { level: c.rcl }),
    ...(c.stored ? [{ type: bankType, x: 25, y: 23, energy: c.stored, freezeDecay: true }] : [])
  ]);
  // Stands in for a finished estate: a standing site takes the surplus before the
  // upgraders do, and these claims are about the upgraders.
  const tick = sim.tick.bind(sim);
  sim.tick = () => {
    for (const [id, o] of Object.entries<any>(sim.roomObjects)) if (o.type === "constructionSite") delete sim.roomObjects[id];
    tick();
  };
  return sim;
}

const upgraders = (sim: any): any[] =>
  objects(sim).filter(o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job?.startsWith("upgrade:"));

const upgradeOp = (sim: any): any => plan(sim, ROOM)?.ops.find((o: any) => o.kind === "upgrade");
/** Upgraders spawned as upgraders: a builder whose site is done may take the job too. */
const bought = (sim: any): any[] => upgraders(sim).filter(o => o.name.startsWith("upgrade_"));


/** What the scoring module picks for the flow, walk and lifetime the bot planned on. */
function moduleChoice(op: any, capacity: number, maxCount = Number.MAX_SAFE_INTEGER) {
  const best = planUpgraders(
    op.inputs.supply.rate,
    capacity,
    op.inputs.dist,
    op.inputs.crew.walk,
    maxCount
  );
  assert.isNotNull(best, "the module would staff nobody on this flow");
  return best!;
}

const partsOf = (creep: any) => {
  const count = (type: string) => creep.body.filter((p: any) => p.type === type).length;
  return { work: count("work"), carry: count("carry"), move: count("move") };
};

describe("ops upgrader staffing", function () {
  this.timeout(120000);
  const bot = opsBot("ops-upgrade");

  const BODY_CASES: Case[] = [
    { rcl: 2, exts: 5 },
    { rcl: 2, exts: 5, stored: 2000 },
    { rcl: 3, exts: 10 },
    { rcl: 4, exts: 20 },
    { rcl: 4, exts: 20, stored: 200000 },
    { rcl: 6, exts: 40 }
  ];

  const startedSims = new Map<string, any>();

  for (const c of BODY_CASES) {
    describe(nameOf(c), () => {
      let first: { body: unknown; op: any; errors: string[] } | undefined;

      // One run serves both claims; either `it` can be run alone.
      const firstUpgrader = () => {
        if (!first) {
          const sim = world(bot.file, c);
          runUntil(sim, 2000, () => bought(sim).length > 0);
          const creep = bought(sim)[0];
          first = { body: creep && partsOf(creep), op: upgradeOp(sim), errors: sim.errors };
          startedSims.set(nameOf(c), sim);
        }
        return first;
      };

      it("staffs an upgrader", () => {
        const seen = firstUpgrader();
        assert.deepEqual(seen.errors, []);
        assert.isOk(seen.body, "no upgrader was ever spawned");
      });

      it("builds it as the body the sizing module derives", () => {
        const { body, op } = firstUpgrader();
        const capacity = capacityOf(c);
        // A big bank asks for more upgraders than one spawn can keep alive: size for the count it can.
        const count = Math.round(op.inputs.supply.rate / op.inputs.eachCap);
        const { work } = moduleChoice(op, capacity, count).body;
        assert.deepEqual(body, upgraderBody(capacity, work, op.inputs.crew.walk));
      });
    });
  }

  const staffSettled = (c: Case): number => {
    const key = nameOf(c);
    const cached = startedSims.get(key);
    if (cached) startedSims.delete(key);
    const sim = cached ?? world(bot.file, c);
    const budget = Math.max(500, 3000 - sim.gameTime + 1);
    let peakFlow = 0;
    const settled = runUntil(sim, budget, () => {
      const op = upgradeOp(sim);
      // Flows planned before the first upgrader assume the smaller bootstrap bodies.
      if (!op || bought(sim).length === 0) return false;
      // A hauler between lives drops the flow for a moment; only judge at full flow.
      peakFlow = Math.max(peakFlow, op.inputs.supply.rate);
      // What lies in the bank is part of the flow, so it drifts a little under its peak.
      if (op.inputs.supply.rate < peakFlow * 0.95) return false;
      const { count } = moduleChoice(op, capacityOf(c));
      return op.target === count && bought(sim).filter(u => !u.spawning).length === count;
    });
    const op = upgradeOp(sim);
    assert.isTrue(
      settled,
      `${nameOf(c)}: never staffed the module's count; wants ${moduleChoice(op, capacityOf(c)).count}, ` +
        `plan says ${op.target}, ${bought(sim).length} alive`
    );
    const count = bought(sim).filter(u => !u.spawning).length;
    const seen = new Set(bought(sim).map(u => u.name));
    let before = { have: count, target: op.target };
    runFor(sim, 200, () => {
      for (const u of bought(sim)) {
        if (seen.has(u.name)) continue;
        seen.add(u.name);
        assert.isBelow(before.have, before.target, "over-staffed: an upgrader bought beyond the plan's count");
      }
      before = { have: upgraders(sim).length, target: upgradeOp(sim)?.target ?? 0 };
    });
    assert.deepEqual(sim.errors, []);
    return count;
  };

  const COUNT_CASES: Case[] = [
    { rcl: 2, exts: 5 },
    { rcl: 3, exts: 10 },
    { rcl: 4, exts: 20 }
  ];

  describe("scaling with sources", () => {
    for (const c of COUNT_CASES) {
      it(`RCL${c.rcl} +${c.exts}ext: a second source staffs more upgraders, each time the module's count`, () => {
        const one = staffSettled({ ...c, sources: 1 });
        const two = staffSettled({ ...c, sources: 2 });
        assert.isAbove(two, one, "more energy did not mean more upgraders");
      });
    }
  });
});

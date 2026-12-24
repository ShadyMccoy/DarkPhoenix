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
  return sim;
}

const upgraders = (sim: any): any[] =>
  objects(sim).filter(o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job?.startsWith("upgrade:"));

const upgradeOp = (sim: any): any => plan(sim, ROOM)?.ops.find((o: any) => o.kind === "upgrade");

/** What the scoring module picks for the flow, walk and lifetime the bot planned on. */
function moduleChoice(op: any, capacity: number) {
  const best = planUpgraders(
    op.inputs.supply.rate,
    capacity,
    op.inputs.dist,
    op.inputs.crew.arrivalTtl,
    Number.MAX_SAFE_INTEGER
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

  for (const c of BODY_CASES) {
    describe(nameOf(c), () => {
      let first: { body: unknown; op: any; errors: string[] } | undefined;

      // One run serves both claims; either `it` can be run alone.
      const firstUpgrader = () => {
        if (!first) {
          const sim = world(bot.file, c);
          runUntil(sim, 2000, () => upgraders(sim).length > 0);
          const creep = upgraders(sim)[0];
          first = { body: creep && partsOf(creep), op: upgradeOp(sim), errors: sim.errors };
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
        const { work } = moduleChoice(op, capacity).body;
        assert.deepEqual(body, upgraderBody(capacity, work));
      });
    });
  }

  const staffSettled = (c: Case): number => {
    const sim = world(bot.file, c);
    let peakFlow = 0;
    const settled = runUntil(sim, 3000, () => {
      const op = upgradeOp(sim);
      // Flows planned before the first upgrader assume the smaller bootstrap bodies.
      if (!op || upgraders(sim).length === 0) return false;
      // A hauler between lives drops the flow for a moment; only judge at full flow.
      peakFlow = Math.max(peakFlow, op.inputs.supply.rate);
      if (op.inputs.supply.rate < peakFlow) return false;
      const { count } = moduleChoice(op, capacityOf(c));
      return op.target === count && upgraders(sim).filter(u => !u.spawning).length === count;
    });
    const op = upgradeOp(sim);
    assert.isTrue(
      settled,
      `${nameOf(c)}: never staffed the module's count; wants ${moduleChoice(op, capacityOf(c)).count}, ` +
        `plan says ${op.target}, ${upgraders(sim).length} alive`
    );
    const count = upgraders(sim).filter(u => !u.spawning).length;
    runFor(sim, 200, () => assert.isAtMost(upgraders(sim).filter(u => !u.spawning).length, count, "over-staffed"));
    assert.deepEqual(sim.errors, []);
    return count;
  };

  const COUNT_CASES: Case[] = [
    { rcl: 2, exts: 5 },
    { rcl: 3, exts: 10 },
    { rcl: 4, exts: 20 }
  ];

  for (const c of COUNT_CASES) {
    it(`RCL${c.rcl} +${c.exts}ext: a second source staffs more upgraders, each time the module's count`, () => {
      const one = staffSettled({ ...c, sources: 1 });
      const two = staffSettled({ ...c, sources: 2 });
      assert.isAbove(two, one, "more energy did not mean more upgraders");
    });
  }
});

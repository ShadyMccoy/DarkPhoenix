import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";
import { OpOf, Yields } from "../../src/ops/contract";
import { Report, amount, flowOf } from "../../src/ops/flow";
import { OP_TYPES, makeCrewedOp } from "../../src/ops/kinds";
import { paybackTicks, propose } from "../../src/ops/sites";
import { bookPlan, bookRun, openLedger, reconcile } from "../../src/ops/ledger";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../../test/sim/fastSim");

const miners = () =>
  makeCrewedOp(
    "mine",
    "W0N0",
    { spawnNodeId: "s", sourceNodeId: "src", body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 20, sourceRate: 10 },
    { priority: 1, replaceLead: 0 }
  );
const mine = () => miners()[1];

describe("ops contract", () => {
  it("an op nobody staffs is reported as a full miss", () => {
    const ledger = openLedger(0, 3, 0);
    const op = mine();
    for (let t = 0; t < 100; t++) bookPlan(ledger, [op], 0);
    const [v] = reconcile(ledger);
    assert.equal(v.planned, 10);
    assert.equal(v.good, "energy");
    assert.equal(v.actual, 0);
    assert.equal(v.ratio, 0);
    assert.equal(v.wantedBodies, 1);
    assert.equal(v.bodies, 0);
  });

  it("a creep op comes with the spawn op that owes it a crew and pays for it", () => {
    const [hire, op] = miners();
    assert.equal(hire.id, `spawn:${op.id}`);
    assert.equal(op.inputs.crew, hire.score.gives[0]);
    const ledger = openLedger(0, 3, 0);
    for (let t = 0; t < 100; t++) bookPlan(ledger, [hire, op], 0);
    const [born] = reconcile(ledger);
    assert.deepInclude(born, { good: "crew", at: "src", planned: 1, actual: 0 });
    assert.isAbove(born.plannedEnergy, 0);
  });

  it("a replan or a dropped op never rewrites what was promised", () => {
    const ledger = openLedger(0, 3, 0);
    const op = mine();
    for (let t = 0; t < 50; t++) {
      bookPlan(ledger, [op], 0);
      bookRun(ledger, op, { gave: [amount("energy", "src", 10)], cpu: 0 });
    }
    for (let t = 0; t < 50; t++) bookPlan(ledger, [], 0);
    const [v] = reconcile(ledger);
    assert.equal(v.planned, 5);
    assert.equal(v.actual, 5);
  });
});

describe("ops goods", () => {
  it("credits a promise only with what landed at the promised place", () => {
    const ledger = openLedger(0, 3, 0);
    const [, haul] = makeCrewedOp(
      "haul",
      "W0N0",
      { spawnNodeId: "s", supply: flowOf(mine().score, "energy"), toNodeId: "hub", body: { work: 0, carry: 4, move: 4 }, count: 1, walk: 5, dist: 10 },
      { priority: 1, replaceLead: 0 }
    );
    assert.equal(haul.inputs.supply.at, "src");
    bookPlan(ledger, [haul], 0);
    bookRun(ledger, haul, { gave: [amount("energy", "src", 50)], cpu: 0 });
    const [v] = reconcile(ledger);
    assert.equal(v.at, "hub");
    assert.equal(v.actual, 0);
    assert.deepInclude(v.also, { good: "energy", at: "src", planned: 0, actual: 50 });
  });

  it("a kind cannot report a good it does not yield", () => {
    const wrong = (): Report<Yields["upgrade"]> => ({
      // @ts-expect-error upgrading yields control, never energy
      gave: [amount("energy", "ctrl", 1)],
      cpu: 0
    });
    assert.isFunction(wrong);
  });
});

describe("ops sites", () => {
  it("ranks sites by how fast they pay for themselves", () => {
    const at = { x: 1, y: 1, forNodeId: "s", why: "" };
    const quick = propose("W0N0", { ...at, structureType: "extension" as BuildableStructureConstant, gainEt: 3 });
    const slow = propose("W0N0", { ...at, structureType: "storage" as BuildableStructureConstant, gainEt: 3 });
    assert.equal(paybackTicks(quick), 1000);
    assert.isBelow(paybackTicks(quick), paybackTicks(slow));
  });
});

describe("ops contract in a room", function () {
  this.timeout(120000);
  let dir: string;
  let botFile: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "ops-contract-"));
    botFile = path.join(dir, "ops-main.js");
    buildSync({ entryPoints: ["src/ops/main.ts"], bundle: true, platform: "node", format: "cjs", outfile: botFile });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(dir);
  });

  it("the build op paves a road site in the remote room it mines", () => {
    const open = Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join("")
    );
    const sim = new FastSim({ botFile, logConsole: false });
    sim.addRoom("W1N1", open, [
      { type: "controller", x: 35, y: 12, owned: true, level: 3, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 20, y: 25, energy: 300 },
      { type: "source", x: 12, y: 25 }
    ]);
    sim.addRoom("W2N1", open, [
      { type: "controller", x: 25, y: 25, owned: false, level: 0, progress: 0 },
      { type: "source", x: 42, y: 20 },
      { type: "constructionSite", x: 45, y: 20, structureType: "road", progress: 0, progressTotal: 1500 }
    ]);
    const paved = (): boolean =>
      (Object.values(sim.roomObjects) as { type: string; room: string }[]).some(
        o => o.type === "road" && o.room === "W2N1"
      );
    for (let i = 0; i < 4000 && !paved(); i++) sim.tick();
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(paved(), "nobody built the remote road");
  });

  it("every planned op carries exactly the score of its own inputs, and is booked", () => {
    const terrain = Array.from({ length: 50 }, (_, y) =>
      Array.from({ length: 50 }, (__, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
    );
    const sim = new FastSim({ botFile, logConsole: false });
    sim.addRoom("W0N0", terrain, [
      { type: "controller", x: 25, y: 8, owned: true, level: 2, progress: 0 },
      { type: "spawn", name: "Spawn1", x: 25, y: 24, energy: 300 },
      { type: "source", x: 9, y: 25 },
      { type: "source", x: 43, y: 10 }
    ]);
    const kinds = new Set<string>();
    for (let i = 0; i < 3000; i++) {
      sim.tick();
      const plan = sim.memoryData.opsPlans?.W0N0;
      for (const op of (plan?.ops ?? []) as OpOf<"mine">[]) {
        kinds.add(op.kind);
        const type = OP_TYPES[op.kind];
        assert.deepEqual(op.score, JSON.parse(JSON.stringify(type.score(op.inputs))), op.id);
        assert.equal(op.id, type.id(op.inputs, op.room));
      }
    }
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    const built = (Object.values(sim.roomObjects) as { type: string }[]).filter(o => o.type === "extension");
    assert.isAbove(built.length, 0, "the build op never placed and raised a site");
    assert.includeMembers([...kinds], ["spawn", "mine", "haul", "upgrade", "build"]);
    assert.isAbove(Object.keys(sim.memoryData.opsVariance?.W0N0 ?? {}).length, 0, "nothing reconciled");
  });
});

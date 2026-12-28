import { assert } from "chai";
import {
  buildEmpireProblem,
  commitEmpirePlan,
  evaluateOrder,
  feedsFromSteps,
  levelCost,
  problemKeyOf,
  startEmpireSearch,
  stepEmpireSearch,
  terminalCost,
  topoKeyOf,
  transport,
  budgetAt,
  spawnsAt,
  type EmpirePlan,
  type RoomStart
} from "../../src/ops/empire";
import { shipShare } from "../../src/ops/worth";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function installConstants(): () => void {
  const g = global as Record<string, unknown>;
  const saved: Record<string, unknown> = { Game: g.Game, Memory: g.Memory };
  for (const k of Object.keys(C)) {
    saved[k] = g[k];
    g[k] = C[k];
  }
  g.Memory = {};
  g.Game = { time: 1000, cpu: { getUsed: () => 0 } };
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  };
}

describe("EMPIRE-PLAN Step 1 (src/ops/empire.ts)", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    restore?.();
  });

  const twoRooms = (): RoomStart[] => [
    { name: "W1N1", level: 8, spare: 17, at: 0, y: 0, terminal: false },
    { name: "W0N1", level: 6, spare: 8, at: 1, y: 0, terminal: false }
  ];

  it("Test 1 (pooling): maxed RCL8 + empty RCL6 directs feeds[W1N1] to W0N1 (yields under race sinkWeight=0)", () => {
    const gclProblem = buildEmpireProblem(twoRooms(), 200000);
    let job = startEmpireSearch(gclProblem);
    let gclPlan: EmpirePlan | undefined;
    while (!job.done) {
      const res = stepEmpireSearch(gclProblem, job, Infinity);
      job = res.job;
      gclPlan = res.plan;
    }
    assert.isOk(gclPlan);
    assert.equal(gclPlan!.feeds.W1N1?.sendTo, "W0N1");
    assert.isFalse(gclPlan!.feeds.W1N1?.yieldUpgrade, "GCL mode keeps 15 CP/t self-upgrade before forwarding");
    assert.isAbove(gclPlan!.feeds.W1N1?.targetStock ?? 0, 0);

    const raceProblem = { ...buildEmpireProblem(twoRooms(), 200000), sinkWeight: 0 };
    job = startEmpireSearch(raceProblem);
    let racePlan: EmpirePlan | undefined;
    while (!job.done) {
      const res = stepEmpireSearch(raceProblem, job, Infinity);
      job = res.job;
      racePlan = res.plan;
    }
    assert.isOk(racePlan);
    assert.equal(racePlan!.feeds.W1N1?.sendTo, "W0N1");
    assert.isTrue(racePlan!.feeds.W1N1?.yieldUpgrade, "race mode (sinkWeight=0) yields RCL8 self-upgrade");
  });

  it("Test 2 (+2% hysteresis): keeps active on +1.5%, switches on +2.5%, forces switch on invalid room", () => {
    const problem = buildEmpireProblem(twoRooms(), 200000);
    let job = startEmpireSearch(problem);
    let plan: EmpirePlan | undefined;
    while (!job.done) {
      const res = stepEmpireSearch(problem, job, Infinity);
      job = res.job;
      plan = res.plan;
    }
    const base = evaluateOrder(problem, plan!.order);
    const active: EmpirePlan = { ...plan!, earned: base.earned, builtAt: 100 };

    const minor: EmpirePlan = { ...plan!, earned: base.earned * 1.015, order: [...plan!.order].reverse() };
    const kept = commitEmpirePlan(active, minor, problem, 200);
    assert.isFalse(kept.switched, "+1.5% must not switch active plan");
    assert.deepEqual(kept.plan.order, active.order);

    const major: EmpirePlan = { ...plan!, earned: base.earned * 1.025, order: [...plan!.order].reverse() };
    const switched = commitEmpirePlan(active, major, problem, 300);
    assert.isTrue(switched.switched, "+2.5% must switch active plan");
    assert.equal(switched.plan.builtAt, 300);

    const broken: EmpirePlan = { ...active, order: [{ id: "rcl7@DEAD", alone: false }, ...active.order] };
    const forced = commitEmpirePlan(broken, minor, problem, 400);
    assert.isTrue(forced.switched, "invalid room in active plan must force switch");
  });

  it("Test 3 (score-derived pricing): reads Screeps constants and shipShare with no drift", () => {
    assert.equal(levelCost(8), C.CONTROLLER_LEVELS[7]);
    assert.equal(terminalCost(), C.CONSTRUCTION_COST.terminal);
    assert.equal(spawnsAt(7), C.CONTROLLER_STRUCTURES.spawn[7]);
    assert.equal(spawnsAt(8), C.CONTROLLER_STRUCTURES.spawn[8]);
    assert.equal(budgetAt(6), 300 + 40 * 50);
    assert.equal(budgetAt(7), 2 * 300 + 50 * 100);
    assert.equal(budgetAt(8), 3 * 300 + 60 * 200);
    assert.isAbove(shipShare(2), shipShare(1));
    const farProblem = buildEmpireProblem(
      [
        { name: "W0N0", level: 6, spare: 15, at: 0, y: 0 },
        { name: "W2N0", level: 6, spare: 10, at: 2, y: 0 }
      ],
      200000
    );
    const termOp = farProblem.ops.find(o => o.id === "terminal@W0N0");
    assert.isOk(termOp);
    assert.equal(termOp!.cost, C.CONSTRUCTION_COST.terminal);
  });

  it("Test 4 (single room): returns empty feeds map", () => {
    const problem = buildEmpireProblem([{ name: "W1N1", level: 6, spare: 15, at: 0, y: 0 }], 200000);
    let job = startEmpireSearch(problem);
    let plan: EmpirePlan | undefined;
    while (!job.done) {
      const res = stepEmpireSearch(problem, job, Infinity);
      job = res.job;
      plan = res.plan;
    }
    assert.isOk(plan);
    assert.deepEqual(plan!.feeds, {});
  });

  it("Test 5 (resumable <= 2 CPU/t): JSON round-trip per tick matches unpaused search identically", () => {
    const problem = buildEmpireProblem(twoRooms(), 200000);
    let fastJob = startEmpireSearch(problem);
    let fullPlan: EmpirePlan | undefined;
    while (!fastJob.done) {
      const res = stepEmpireSearch(problem, fastJob, Infinity);
      fastJob = res.job;
      fullPlan = res.plan;
    }

    let tickCpu = 0;
    const nowCpu = () => {
      const cur = tickCpu;
      tickCpu += 1.6;
      return cur;
    };
    let pausedJob = startEmpireSearch(problem);
    let pausedPlan: EmpirePlan | undefined;
    let ticks = 0;
    while (!pausedJob.done) {
      tickCpu = 0;
      const serialized = JSON.parse(JSON.stringify(pausedJob));
      const res = stepEmpireSearch(problem, serialized, 1.5, nowCpu);
      pausedJob = res.job;
      pausedPlan = res.plan;
      ticks++;
    }
    assert.isAbove(ticks, 5, "should actually pause across multiple ticks");
    assert.isOk(pausedPlan);
    assert.closeTo(pausedPlan!.earned, fullPlan!.earned, 1e-6);
    assert.deepEqual(pausedPlan!.order, fullPlan!.order);
    assert.deepEqual(pausedPlan!.feeds, fullPlan!.feeds);
  });

  it("appends newly claimed rooms/ops missing from a warm start", () => {
    const oldProblem = buildEmpireProblem(twoRooms(), 200000);
    const expanded = buildEmpireProblem(
      [...twoRooms(), { name: "W1N0", level: 6, spare: 10, at: 0, y: 1, terminal: false }],
      200000
    );
    const warmJob = startEmpireSearch(expanded, [
      { id: "rcl7@W0N1", alone: false },
      { id: "maxed:W1N1", alone: false }
    ]);
    assert.isTrue(warmJob.order.some(a => a.id === "maxed:W1N0"), "new room sink must be appended");
    assert.isTrue(warmJob.order.some(a => a.id === "rcl7@W1N0"), "new room op must be appended");
    assert.isTrue(warmJob.order.some(a => a.id === "maxed:W0N1"), "existing missing sink must be appended");
    assert.notEqual(warmJob.problemKey, startEmpireSearch(oldProblem).problemKey);
  });

  it("enforces Step 2 review guards: targetStock<=200k, steps<=1, topoKey stability, mode key, transport(0)", () => {
    assert.deepEqual(transport(0, 1, false), { used: 0, lands: 0 });
    const gcl = buildEmpireProblem(twoRooms(), 200000);
    const race = { ...buildEmpireProblem(twoRooms(), 200000), sinkWeight: 0 };
    assert.notEqual(problemKeyOf(gcl), problemKeyOf(race), "problemKeyOf must include sinkWeight");
    assert.notEqual(topoKeyOf(gcl), topoKeyOf(race), "topoKeyOf must include sinkWeight");

    const progressed = buildEmpireProblem(
      twoRooms().map(r => ({ ...r, progress: 5000, spare: r.spare + 1.2 })),
      200000
    );
    assert.equal(topoKeyOf(gcl), topoKeyOf(progressed), "topoKeyOf must ignore ticking progress/spare");

    const p7 = {
      ...buildEmpireProblem(
        [
          { name: "W1N1", level: 8, spare: 17, at: 0, y: 0 },
          { name: "W0N1", level: 7, spare: 8, at: 1, y: 0 }
        ],
        200000
      ),
      sinkWeight: 0
    };
    let job = startEmpireSearch(p7);
    let plan: EmpirePlan | undefined;
    while (!job.done) {
      const res = stepEmpireSearch(p7, job, Infinity);
      job = res.job;
      plan = res.plan;
    }
    assert.isOk(plan);
    assert.isAtMost(plan!.steps.length, 1, "steps stored in Memory must be sliced to <= 1");
    assert.isAtMost(plan!.feeds.W1N1?.targetStock ?? 0, 200000, "targetStock must clamp to SEND_STOCK 200k");

    const started = startEmpireSearch(p7);
    assert.equal(started.topoKey, topoKeyOf(p7), "SearchJob.topoKey must match topoKeyOf(problem)");
    const kept = commitEmpirePlan({ ...plan!, builtAt: 100 }, { ...plan!, earned: plan!.earned * 1.01 }, p7, 650);
    assert.isFalse(kept.switched);
    assert.equal(kept.plan.builtAt, 650, "commitEmpirePlan must advance builtAt even when keeping active plan");

    const pTerm = {
      ...buildEmpireProblem(
        [
          { name: "W0N2", level: 8, spare: 17, at: 0, y: 0, terminal: false },
          { name: "W2N0", level: 6, spare: 8, at: 2, y: 2, terminal: false }
        ],
        200000
      ),
      sinkWeight: 0
    };
    const feeds = feedsFromSteps([{ t: 0, funds: { W0N2: "terminal@W0N2+rcl7@W2N0" }, finished: [] }], pTerm);
    assert.equal(feeds.W0N2?.sendTo, "W2N0");
    assert.isTrue(feeds.W0N2?.yieldUpgrade, "building own terminal must not turn RCL8 self-upgrade back on");
  });
});

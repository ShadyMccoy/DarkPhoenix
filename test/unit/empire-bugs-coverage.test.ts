import { assert } from "chai";
import {
  commitEmpirePlan,
  evaluateOrder,
  feedsFromPlan,
  feedsFromSteps,
  problemKeyOf,
  roomFor,
  startEmpireSearch,
  stepEmpireSearch,
  transport,
  type Ambition,
  type EmpirePlan,
  type Problem,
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

describe("empire.ts bug fixes and branch coverage", () => {
  let restore: (() => void) | null = null;
  before(() => {
    restore = installConstants();
  });
  after(() => {
    restore?.();
  });

  describe("Bug 1: runFrom shedding uses rooms[to].budget (matching settle)", () => {
    it("prices freed room with custom rooms[to].budget and executes L414-417 lean-shedding math", () => {
      const baseParts = 1 / 3 * 0.98 - 0.006666666666666667;
      const problem: Problem = {
        rooms: [
          {
            name: "W1N1",
            level: 6,
            spare: 10,
            at: 0,
            baseParts,
            budget: 300,
            sheds: [{ gain: 2, parts: 0.01 }]
          }
        ],
        ops: [{ id: "op1", room: "W1N1", cost: 1000, gain: 0, level: 6 }],
        horizon: 1,
        transfers: false,
        sinkWeight: 0
      };

      const startRoom = roomFor(1 / 3 * 0.98 - baseParts, 6, 300);
      const expectedFreed = roomFor(0.01, 6, 300);
      const share = Math.min(1, (10 - startRoom) / (expectedFreed + 2));
      const expectedEarned = startRoom + share * expectedFreed;

      const { earned } = evaluateOrder(problem, [{ id: "op1", alone: false, lean: true }]);
      assert.closeTo(earned, expectedEarned, 1e-6);

      const defaultEarned = startRoom + Math.min(1, (10 - startRoom) / (roomFor(0.01, 6) + 2)) * roomFor(0.01, 6);
      assert.isBelow(earned, defaultEarned - 0.1, "must use budget=300 rather than default RCL6 budget");
    });

    it("clamps left[to] to 0 when lean shedding consumes more than local spare", () => {
      const problem: Problem = {
        rooms: [
          {
            name: "W1N1",
            level: 8,
            spare: 1,
            at: 0,
            terminal: true,
            baseParts: 0.979,
            budget: 300,
            sheds: [{ gain: 5, parts: 0.02 }]
          },
          {
            name: "W2N1",
            level: 8,
            spare: 40,
            at: 1,
            terminal: true
          }
        ],
        ops: [{ id: "op1", room: "W1N1", cost: 1000, gain: 0, level: 8 }],
        horizon: 1,
        transfers: true,
        sinkWeight: 1
      };

      const startRoom = roomFor(0.001, 8, 300);
      const expectedFreed = roomFor(0.02, 8, 300);
      const donorLands = 40 / (1 + shipShare(1));
      const expectedRoom = startRoom + expectedFreed;
      const donorUsed = expectedRoom * (1 + shipShare(1));
      const expectedW2Sink = Math.min(15, 40 - donorUsed);

      const { earned, steps } = evaluateOrder(problem, [
        { id: "op1", alone: false, lean: true },
        { id: "maxed:W1N1", alone: true },
        { id: "maxed:W2N1", alone: false }
      ]);

      assert.isAbove(1 + donorLands - startRoom, expectedFreed + 5, "offer must drive share === 1");
      assert.closeTo(earned, expectedRoom + expectedW2Sink, 1e-6);
      assert.equal(steps[0].funds.W2N1, "op1+maxed:W2N1");
      assert.isUndefined(steps[0].funds.W1N1, "clamped left[W1N1] === 0 must contribute nothing");
    });

    it("falls back to default level budget after leveling up, matching settle()", () => {
      const r6Free = (1 / 3) * 0.98 - 0.32;
      const r7Free = (2 / 3) * 0.98 - 0.32;
      const r6Room = roomFor(r6Free, 6, 300);
      const r7Room = roomFor(r7Free, 7);
      const spare = r7Room + 10;
      const problem: Problem = {
        rooms: [
          {
            name: "W1N1",
            level: 6,
            spare,
            at: 0,
            baseParts: 0.32,
            budget: 300,
            sheds: [{ gain: 2, parts: 0.01 }]
          }
        ],
        ops: [
          { id: "rcl7@W1N1", room: "W1N1", cost: 1, gain: 0, level: 6, grants: "level" },
          { id: "op7", room: "W1N1", cost: 100000, gain: 0, level: 7 }
        ],
        horizon: 10,
        transfers: false,
        sinkWeight: 0
      };

      const { earned } = evaluateOrder(problem, [
        { id: "rcl7@W1N1", alone: false },
        { id: "op7", alone: false, lean: true }
      ]);
      const t1 = 1 / r6Room;
      const expectedFreed = roomFor(0.01, 7);
      const expectedRate = r7Room + Math.min(1, (spare - r7Room) / (expectedFreed + 2)) * expectedFreed;
      const wrongFreed = roomFor(0.01, 7, 300);
      const wrongRate = r7Room + Math.min(1, (spare - r7Room) / (wrongFreed + 2)) * wrongFreed;
      assert.closeTo(earned, 1 + (10 - t1) * expectedRate, 1e-3);
      assert.isAbove(earned, 1 + (10 - t1) * wrongRate + 1, "level 7 shedding must not use stale level 6 budget");
    });
  });

  describe("Bug 2: problemKeyOf captures objective, transfer, cpu, and room geometry/budget/sheds", () => {
    const makeBase = (override: Partial<Problem> = {}, roomOverride: Partial<RoomStart> = {}): Problem => ({
      rooms: [
        {
          name: "W1N1",
          level: 6,
          spare: 10,
          at: 0,
          y: 0,
          terminal: false,
          progress: 100,
          budget: 1000,
          baseParts: 0.2,
          sheds: [
            { gain: 2, parts: 0.1 },
            { gain: 4, parts: 0.3 }
          ],
          ...roomOverride
        }
      ],
      ops: [
        { id: "opA", room: "W1N1", cost: 100, gain: 1, level: 6 },
        { id: "opB", room: "W1N1", cost: 200, gain: 2, level: 6 }
      ],
      horizon: 10000,
      sinkWeight: 1,
      transfers: true,
      cpu: 20,
      ...override
    });

    it("distinguishes sinkWeight, transfers, cpu, budget, baseParts, sheds, at, and y", () => {
      const base = problemKeyOf(makeBase());

      assert.notEqual(problemKeyOf(makeBase({ sinkWeight: 0 })), base, "sinkWeight");
      assert.equal(problemKeyOf(makeBase({ sinkWeight: undefined })), base, "sinkWeight defaults to 1");

      assert.notEqual(problemKeyOf(makeBase({ transfers: false })), base, "transfers");
      assert.equal(problemKeyOf(makeBase({ transfers: undefined })), base, "transfers defaults to true");

      assert.notEqual(problemKeyOf(makeBase({ cpu: undefined })), base, "cpu undefined");
      assert.notEqual(problemKeyOf(makeBase({ cpu: 0 })), base, "cpu 0");
      assert.notEqual(problemKeyOf(makeBase({ cpu: 30 })), base, "cpu value");
      assert.notEqual(
        problemKeyOf(makeBase({ cpu: 0 })),
        problemKeyOf(makeBase({ cpu: undefined })),
        "cpu 0 vs undefined"
      );

      assert.notEqual(problemKeyOf(makeBase({}, { budget: 2000 })), base, "budget");
      assert.notEqual(problemKeyOf(makeBase({}, { budget: undefined })), base, "budget undefined");

      assert.notEqual(problemKeyOf(makeBase({}, { baseParts: 0.5 })), base, "baseParts");
      assert.notEqual(problemKeyOf(makeBase({}, { baseParts: 0 })), base, "baseParts 0");
      assert.notEqual(problemKeyOf(makeBase({}, { baseParts: undefined })), base, "baseParts undefined");

      assert.notEqual(problemKeyOf(makeBase({}, { sheds: [{ gain: 2, parts: 0.1 }] })), base, "sheds length");
      assert.notEqual(
        problemKeyOf(
          makeBase({}, { sheds: [{ gain: 2, parts: 0.1 }, { gain: 5, parts: 0.3 }] })
        ),
        base,
        "sheds gain"
      );
      assert.notEqual(
        problemKeyOf(
          makeBase({}, { sheds: [{ gain: 2, parts: 0.1 }, { gain: 4, parts: 0.4 }] })
        ),
        base,
        "sheds parts"
      );

      assert.notEqual(problemKeyOf(makeBase({}, { at: 2 })), base, "at");
      assert.notEqual(problemKeyOf(makeBase({}, { y: 3 })), base, "y");
      assert.equal(problemKeyOf(makeBase({}, { y: undefined })), base, "y defaults to 0");
    });

    it("remains stable under room, op, and shed reordering", () => {
      const p1: Problem = {
        rooms: [
          {
            name: "W1N1",
            level: 6,
            spare: 10,
            at: 0,
            y: 1,
            sheds: [
              { gain: 4, parts: 0.3 },
              { gain: 2, parts: 0.1 }
            ]
          },
          { name: "W2N1", level: 7, spare: 12, at: 1, y: 0, budget: 5600 }
        ],
        ops: [
          { id: "op1", room: "W1N1", cost: 10, gain: 1, level: 6 },
          { id: "op2", room: "W2N1", cost: 20, gain: 2, level: 7 }
        ],
        horizon: 5000,
        sinkWeight: 0,
        transfers: false,
        cpu: 10
      };
      const p2: Problem = {
        ...p1,
        rooms: [
          p1.rooms[1],
          { ...p1.rooms[0], sheds: [p1.rooms[0].sheds![1], p1.rooms[0].sheds![0]] }
        ],
        ops: [p1.ops[1], p1.ops[0]]
      };
      assert.equal(problemKeyOf(p1), problemKeyOf(p2));
    });
  });

  describe("Bug 3: commitEmpirePlan forces switch when a new problem.ops entry appears", () => {
    it("switches when problem.ops gains an op absent from active.order even with gain <= hysteresis", () => {
      const baseProblem: Problem = {
        rooms: [{ name: "W1N1", level: 6, spare: 10, at: 0 }],
        ops: [{ id: "rcl7@W1N1", room: "W1N1", cost: 1000, gain: 0, level: 6, grants: "level" }],
        horizon: 5000,
        sinkWeight: 1
      };
      const baseOrder: Ambition[] = [
        { id: "rcl7@W1N1", alone: false },
        { id: "maxed:W1N1", alone: false }
      ];
      const baseEval = evaluateOrder(baseProblem, baseOrder);
      const active: EmpirePlan = {
        problemKey: problemKeyOf(baseProblem),
        order: baseOrder,
        earned: baseEval.earned,
        steps: baseEval.steps,
        feeds: {},
        builtAt: 100
      };

      const expandedProblem: Problem = {
        ...baseProblem,
        ops: [
          ...baseProblem.ops,
          { id: "terminal@W1N1", room: "W1N1", cost: 100000, gain: 0, level: 6, grants: "terminal" }
        ]
      };
      const rescored = evaluateOrder(expandedProblem, active.order);
      const candidateOrder: Ambition[] = [
        { id: "terminal@W1N1", alone: false },
        { id: "rcl7@W1N1", alone: false },
        { id: "maxed:W1N1", alone: false }
      ];
      const candidate: EmpirePlan = {
        problemKey: problemKeyOf(expandedProblem),
        order: candidateOrder,
        earned: rescored.earned * 1.001,
        steps: evaluateOrder(expandedProblem, candidateOrder).steps,
        feeds: {},
        builtAt: 200
      };

      const result = commitEmpirePlan(active, candidate, expandedProblem, 250, 0.02);
      assert.isTrue(result.switched, "missing problem.ops entry must force switch even when gain <= hysteresis");
      assert.equal(result.plan.builtAt, 250);
      assert.isTrue(result.plan.order.some(a => a.id === "terminal@W1N1"));
    });
  });

  describe("remaining 0-hit functions and branches", () => {
    it("checkFits blocks conflicting takes and cpu ops across ticks and caches results", () => {
      const takesProblem: Problem = {
        rooms: [{ name: "W1N1", level: 6, spare: 10, at: 0 }],
        ops: [
          { id: "slot1", room: "W1N1", cost: 100, gain: 5, level: 6, takes: "mineA", parts: 0.01 },
          { id: "slot2", room: "W1N1", cost: 100, gain: 5, level: 6, takes: "mineA", parts: 0.01 }
        ],
        horizon: 100,
        transfers: false,
        sinkWeight: 0
      };
      const takesRes = evaluateOrder(takesProblem, [
        { id: "slot1", alone: false },
        { id: "slot2", alone: false }
      ]);
      assert.equal(takesRes.steps[0].funds.W1N1, "slot1", "conflicting takes op must be skipped");
      assert.isFalse(takesRes.steps[0].funds.W1N1.includes("slot2"));

      const cpuProblem: Problem = {
        rooms: [{ name: "W1N1", level: 6, spare: 10, at: 0 }],
        ops: [
          { id: "cpu1", room: "W1N1", cost: 50, gain: 0, level: 6, cpu: 6 },
          { id: "cpu2", room: "W1N1", cost: 50, gain: 0, level: 6, cpu: 6 }
        ],
        horizon: 20,
        transfers: false,
        cpu: 10,
        sinkWeight: 0
      };
      const cpuRes = evaluateOrder(cpuProblem, [
        { id: "cpu1", alone: false },
        { id: "cpu2", alone: false }
      ]);
      assert.equal(cpuRes.steps[0].funds.W1N1, "cpu1", "cpu-exceeding op must be skipped");
      assert.isAtLeast(cpuRes.steps.length, 2);
      assert.isUndefined(cpuRes.steps[1].funds.W1N1, "cpu2 remains blocked after cpu1 completes");

      let searchJob = startEmpireSearch(cpuProblem);
      while (!searchJob.done) {
        searchJob = stepEmpireSearch(cpuProblem, searchJob, Infinity).job;
      }
      assert.isTrue(searchJob.done);
    });

    it("feedsFromPlan delegates to feedsFromSteps", () => {
      const problem: Problem = {
        rooms: [
          { name: "W1N1", level: 8, spare: 17, at: 0, terminal: true },
          { name: "W0N1", level: 6, spare: 5, at: 1, terminal: true }
        ],
        ops: [{ id: "rcl7@W0N1", room: "W0N1", cost: 50000, gain: 0, level: 6, grants: "level" }],
        horizon: 10000
      };
      const steps = [
        { t: 0, funds: { W1N1: "rcl7@W0N1", W0N1: "rcl7@W0N1" }, finished: [] }
      ];
      const plan: EmpirePlan = {
        problemKey: problemKeyOf(problem),
        order: [
          { id: "rcl7@W0N1", alone: false },
          { id: "maxed:W1N1", alone: false },
          { id: "maxed:W0N1", alone: false }
        ],
        earned: 100,
        steps,
        feeds: {},
        builtAt: 1
      };
      assert.deepEqual(feedsFromPlan(plan, problem), feedsFromSteps(steps, problem));
      assert.equal(feedsFromPlan(plan, problem).W1N1?.sendTo, "W0N1");
      assert.isTrue(feedsFromPlan(plan, problem).W1N1?.yieldUpgrade);
    });

    it("stepEmpireSearch handles job.done guard, phase 1 lean toggle improvement, and later-restart win", () => {
      const problem: Problem = {
        rooms: [
          {
            name: "W1N1",
            level: 6,
            spare: 10,
            at: 0,
            baseParts: 1 / 3 * 0.98 - 0.006666666666666667,
            budget: 300,
            sheds: [{ gain: 2, parts: 0.01 }]
          }
        ],
        ops: [{ id: "op1", room: "W1N1", cost: 1000, gain: 0, level: 6 }],
        horizon: 1,
        transfers: false,
        sinkWeight: 0
      };

      const doneJob = { ...startEmpireSearch(problem), done: true };
      const doneRes = stepEmpireSearch(problem, doneJob, Infinity);
      assert.isTrue(doneRes.done);
      assert.isUndefined(doneRes.plan);
      assert.strictEqual(doneRes.job, doneJob);

      const leanStart: Ambition[] = [{ id: "op1", alone: false }];
      const leanJob = {
        ...startEmpireSearch(problem),
        starts: [leanStart],
        order: leanStart.map(a => ({ ...a })),
        bestOrder: leanStart.map(a => ({ ...a })),
        phase: 1 as const,
        from: 0
      };
      let calls = 0;
      const oneStepCpu = () => {
        const cur = calls;
        calls += 10;
        return cur;
      };
      const leanRes = stepEmpireSearch(problem, leanJob, 1, oneStepCpu);
      assert.isFalse(leanRes.done);
      assert.isTrue(leanRes.job.order[0].lean, "phase 1 must toggle lean on non-sink op when earned improves");
      assert.equal(leanRes.job.stale, 0);
      assert.equal(leanRes.job.phase, 0);

      const restartProblem: Problem = {
        rooms: [{ name: "W1N1", level: 6, spare: 10, at: 0 }],
        ops: [{ id: "op1", room: "W1N1", cost: 1000, gain: 0, level: 6 }],
        horizon: 10,
        transfers: false,
        sinkWeight: 0
      };
      const worse: Ambition[] = [{ id: "maxed:W1N1", alone: false }];
      const better: Ambition[] = [
        { id: "op1", alone: false },
        { id: "maxed:W1N1", alone: false }
      ];
      const restartJob = {
        ...startEmpireSearch(restartProblem),
        starts: [worse, better],
        order: worse.map(a => ({ ...a })),
        bestOrder: worse.map(a => ({ ...a })),
        orderEarned: 0,
        bestEarned: 0,
        stale: 1
      };
      const restartRes = stepEmpireSearch(restartProblem, restartJob, Infinity);
      assert.isTrue(restartRes.done);
      assert.isOk(restartRes.plan);
      assert.isAbove(restartRes.plan!.earned, 0, "later restart must replace bestEarned and bestOrder");
      assert.isTrue(restartRes.plan!.order.some(a => a.id === "op1"));
    });

    it("transport handles rooms === 0 and !best paths", () => {
      assert.deepEqual(transport(12, 0, false), { used: 12, lands: 12 });
      assert.deepEqual(transport(10, 5, false, 1, 50), { used: 0, lands: 0 });
    });

    it("lift sorts multiple prerequisites by chain depth via tie-break comparator", () => {
      const problem: Problem = {
        rooms: [{ name: "W1N1", level: 6, spare: 10, at: 0 }],
        ops: [
          { id: "opA", room: "W1N1", cost: 10, gain: 0, level: 6 },
          { id: "opB", room: "W1N1", cost: 10, gain: 0, level: 6, after: ["opA"] },
          { id: "opC", room: "W1N1", cost: 10, gain: 5, level: 6, after: ["opB"] }
        ],
        horizon: 10,
        transfers: false,
        sinkWeight: 0
      };
      const initial: Ambition[] = [
        { id: "maxed:W1N1", alone: false },
        { id: "opB", alone: false },
        { id: "opA", alone: false },
        { id: "opC", alone: false }
      ];
      const liftJob = {
        ...startEmpireSearch(problem),
        starts: [initial],
        order: initial.map(a => ({ ...a })),
        bestOrder: initial.map(a => ({ ...a })),
        orderEarned: 0,
        bestEarned: 0,
        from: 3,
        phase: 2 as const,
        toCursor: 0
      };
      let calls = 0;
      const oneStepCpu = () => {
        const cur = calls;
        calls += 10;
        return cur;
      };
      const res = stepEmpireSearch(problem, liftJob, 1, oneStepCpu);
      assert.deepEqual(
        res.job.order.map(a => a.id),
        ["opA", "opB", "opC", "maxed:W1N1"],
        "lift must order opA before opB before opC ahead of maxed:W1N1"
      );
    });
  });
});

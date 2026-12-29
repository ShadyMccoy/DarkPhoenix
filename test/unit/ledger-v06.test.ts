import { assert } from "chai";
import { amount, flow } from "../../src/ops/flow";
import { makeCrewedOp } from "../../src/ops/kinds";
import { RoomLedger, bookPlan, bookRun, bookSpawn, openLedger, reconcile } from "../../src/ops/ledger";

const makeMine = (sourceNodeId = "src") =>
  makeCrewedOp(
    "mine",
    "W0N0",
    { spawnNodeId: "s", sourceNodeId, body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 20, sourceRate: 10 },
    { priority: 1, replaceLead: 0 }
  );

describe("ledger V06 reconcile post-throw loop", () => {
  it("skips a row left by bookRun with nothing promised or given", () => {
    const ledger = openLedger(0, 3, 0);
    const [, orphan] = makeMine("gone");
    const [, healthy] = makeMine("src");

    bookRun(ledger, orphan, { cpu: 0.2, gave: [], idle: true });
    bookPlan(ledger, [healthy], 0, new Map([[healthy.id, [healthy.body]]]));
    bookRun(ledger, healthy, { cpu: 0.2, gave: [amount("energy", "src", 10)] });

    const variances = reconcile(ledger);
    assert.deepEqual(
      variances.map(v => v.id),
      [healthy.id]
    );
    assert.equal(variances[0].good, "energy");
    assert.equal(variances[0].actual, 10);
  });

  it("breaks the post-throw tick loop when reconcile precedes ledger reset", () => {
    let ledger: RoomLedger = openLedger(0, 3, 0);
    const [, orphan] = makeMine("gone");
    const [, healthy] = makeMine("src");

    bookRun(ledger, orphan, { cpu: 0, gave: [], idle: true });

    const runTick = (planHealthy: boolean) => {
      if (planHealthy) bookPlan(ledger, [healthy], 0, new Map([[healthy.id, [healthy.body]]]));
      const variances = reconcile(ledger);
      ledger = openLedger(100, 3, 0);
      return variances;
    };

    const first = runTick(true);
    assert.deepEqual(
      first.map(v => v.id),
      [healthy.id]
    );
    assert.deepEqual(ledger.rows, {});

    const second = runTick(true);
    assert.deepEqual(
      second.map(v => v.id),
      [healthy.id]
    );
  });

  it("handles a ledger containing only empty rows or a bookSpawn-only row", () => {
    const ledger = openLedger(0, 3, 0);
    const [hire, op] = makeMine("src");

    bookRun(ledger, op, { cpu: 0.1, gave: [], wait: true });
    bookSpawn(ledger, hire);

    const persisted: RoomLedger = JSON.parse(JSON.stringify(ledger));
    assert.deepEqual(reconcile(persisted), []);
  });

  it("keeps a bookSpawn-only row out of variances without breaking fed op accounting", () => {
    const ledger = openLedger(0, 3, 0);
    const [, inflow] = makeCrewedOp(
      "haul",
      "W0N0",
      {
        spawnNodeId: "hub",
        supply: flow("energy", "src", 10),
        toNodeId: "hub",
        body: { work: 0, carry: 3, move: 3 },
        count: 1,
        walk: 5,
        dist: 10
      },
      { priority: 400, replaceLead: 0 }
    );
    const [hire] = makeCrewedOp(
      "haul",
      "W0N0",
      {
        spawnNodeId: "hub",
        supply: flow("energy", "hub", 10),
        toNodeId: "far",
        body: { work: 0, carry: 3, move: 3 },
        count: 1,
        walk: 5,
        dist: 10
      },
      { priority: 300, replaceLead: 0 }
    );
    bookPlan(ledger, [inflow], 0, new Map([[inflow.id, [inflow.body]]]));
    bookSpawn(ledger, hire);

    const variances = reconcile(ledger);
    assert.deepEqual(
      variances.map(v => v.id),
      [inflow.id]
    );
  });
});

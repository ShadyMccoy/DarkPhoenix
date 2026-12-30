import { assert } from "chai";
import type { Op, OpKind, OpOf } from "../../src/ops/contract";
import { amount, flow, type Good, type Report } from "../../src/ops/flow";
import { makeCrewedOp, makeOp, scoreAt, typeOf } from "../../src/ops/kinds";
import {
  type LedgerRow,
  type RoomLedger,
  bookPlan,
  bookRun,
  bookSpawn,
  describeVariance,
  openLedger,
  reconcile
} from "../../src/ops/ledger";
import type { OpsBodyShape } from "../../src/ops/types";

function refRow(ledger: RoomLedger, id: string, kind: OpKind): LedgerRow {
  return (
    ledger.rows[id] ??
    (ledger.rows[id] = {
      kind,
      priority: 0,
      promised: {},
      gave: {},
      plannedEnergy: 0,
      plannedCpu: 0,
      wantedBodyTicks: 0,
      bodyTicks: 0,
      cpu: 0,
      spentEnergy: 0,
      spentParts: 0,
      idleTicks: 0,
      waitTicks: 0,
      jamTicks: 0,
      deliveries: 0,
      deliveredTtlSum: 0
    })
  );
}

const refKey = (good: Good, at: string): string => `${good}@${at}`;
const refStockKey = (raw: string): string => (raw.includes("@") ? raw : refKey("energy", raw));
const refAdd = (into: Record<string, number>, k: string, n: number): void => {
  into[k] = (into[k] ?? 0) + n;
};

function refBookPlan(
  ledger: RoomLedger,
  ops: Op[],
  plannedCp: number,
  onStation: Map<string, OpsBodyShape[]>,
  stock: Record<string, number> = {}
): void {
  ledger.ticks += 1;
  ledger.plannedCp += plannedCp;
  const from = ledger.stockFrom ?? (ledger.stockFrom = {});
  const to = ledger.stockTo ?? (ledger.stockTo = {});
  for (const raw of Object.keys(stock)) {
    const k = refStockKey(raw);
    if (from[k] === undefined) from[k] = stock[raw];
    to[k] = stock[raw];
  }
  for (const op of ops) {
    const r = refRow(ledger, op.id, op.kind);
    const supply = (op.inputs as { supply?: { good?: Good; at: string } }).supply;
    r.from = op.kind === "spawn" ? op.inputs.spawnNodeId : supply?.at;
    r.fromGood = op.kind === "spawn" ? "energy" : supply?.good;
    r.priority = op.priority;
    const isCreep = typeOf(op.kind).actor === "creep";
    const station = onStation.get(op.id) ?? [];
    const given = isCreep ? scoreAt(op, station) : op.score;
    if (given.gives[0] && !r.headline) r.headline = refKey(given.gives[0].good, given.gives[0].at);
    for (const f of given.gives) refAdd(r.promised, refKey(f.good, f.at), f.rate);
    r.plannedEnergy += op.score.energyEt;
    const wanted = op.retiring ? station.length : op.target;
    r.plannedCpu += isCreep ? given.cpuPerBody * station.length : given.cpuPerBody * wanted;
    if (isCreep) r.wantedBodyTicks += wanted;
  }
}

function refBookRun(ledger: RoomLedger, op: Op, res: Report): void {
  const r = refRow(ledger, op.id, op.kind);
  for (const a of res.gave) if (a.amount > 0) refAdd(r.gave, refKey(a.good, a.at), a.amount);
  r.cpu += res.cpu;
  r.bodyTicks += typeOf(op.kind).actor === "creep" ? 1 : 0;
  if (res.idle) r.idleTicks += 1;
  if (res.wait) r.waitTicks += 1;
  if (res.jam) r.jamTicks += 1;
  if (res.deliveredTtl !== undefined) {
    r.deliveries += 1;
    r.deliveredTtlSum += res.deliveredTtl;
  }
}

describe("opt-ledger-cpu parity", () => {
  it("matches reference JSON byte-for-byte across multi-good, retiring, mixed-body, empty-station, deliveredTtl, and stock scenarios", () => {
    const [workSpawn, workOp] = makeCrewedOp(
      "work",
      "W0N0",
      {
        spawnNodeId: "hub",
        sourceNodeId: "src:0",
        controllerNodeId: "ctrl:0",
        body: { work: 2, carry: 2, move: 2 },
        count: 2,
        walk: 6,
        dist: 8,
        feedSpawn: true
      },
      { priority: 500, replaceLead: 0 }
    );
    const [mineSpawn, mineOp] = makeCrewedOp(
      "mine",
      "W0N0",
      {
        spawnNodeId: "hub",
        sourceNodeId: "src:1",
        body: { work: 5, carry: 1, move: 1 },
        count: 1,
        walk: 10,
        sourceRate: 10
      },
      { priority: 450, replaceLead: 0 }
    );
    const [haulSpawn, haulOp] = makeCrewedOp(
      "haul",
      "W0N0",
      {
        spawnNodeId: "hub",
        supply: flow("energy", "src:1", 10),
        toNodeId: "hub",
        body: { work: 0, carry: 4, move: 4 },
        count: 1,
        walk: 5,
        dist: 12
      },
      { priority: 400, replaceLead: 0 }
    );
    const [reserveSpawn, reserveOp] = makeCrewedOp(
      "reserve",
      "W0N0",
      {
        spawnNodeId: "hub",
        controllerNodeId: "ctrl:r1",
        body: { work: 0, carry: 0, move: 2, claim: 2 },
        count: 0,
        walk: 20,
        numSources: 2
      },
      { priority: 100, replaceLead: 0 }
    );
    const linkOp = makeOp(
      "link",
      "W0N0",
      { supply: flow("energy", "src:1", 8), toNodeId: "hub", range: 10 },
      { priority: 350, replaceLead: 0 }
    );
    const retiringMine: OpOf<"mine"> = { ...mineOp, retiring: true };
    const retiringLink: OpOf<"link"> = { ...linkOp, retiring: true };
    const [minSpawn, mineMinOp] = makeCrewedOp(
      "mineMineral",
      "W0N0",
      {
        spawnNodeId: "hub",
        mineralNodeId: "min:1",
        mineralType: RESOURCE_HYDROGEN,
        mineralRate: 5,
        body: { work: 5, carry: 0, move: 1 },
        count: 1,
        walk: 12
      },
      { priority: 90, replaceLead: 0 }
    );
    const [haulMinSpawn, haulMinOp] = makeCrewedOp(
      "haulMineral",
      "W0N0",
      {
        spawnNodeId: "hub",
        supply: flow("mineral", "min:1", 5),
        toNodeId: "hub",
        body: { work: 0, carry: 4, move: 2 },
        count: 1,
        walk: 10,
        dist: 10
      },
      { priority: 80, replaceLead: 0 }
    );

    const optLedger = openLedger(100, 5, 12345);
    const refLedger = openLedger(100, 5, 12345);
    const expectedKeys = Object.keys(refLedger);

    const bodyWorkFull: OpsBodyShape = { work: 2, carry: 2, move: 2, claim: 0, ranged: 0, attack: 0, heal: 0 };
    const bodyWorkSmall: OpsBodyShape = { work: 1, carry: 1, move: 1 };
    const bodyMineAlt: OpsBodyShape = { work: 5, carry: 0, move: 1 };
    const bodyMineDesign: OpsBodyShape = { work: 5, carry: 1, move: 1 };
    const bodyReserve: OpsBodyShape = { work: 0, carry: 0, move: 2, claim: 2 };

    const ticks: Array<{
      ops: Op[];
      cp: number;
      onStation: Map<string, OpsBodyShape[]>;
      stock: Record<string, number>;
      runs: Array<[Op, Report]>;
      spawns?: OpOf<"spawn">[];
    }> = [
      {
        ops: [workSpawn, workOp, mineSpawn, mineOp, haulSpawn, haulOp, reserveSpawn, reserveOp, linkOp],
        cp: 3.5,
        onStation: new Map([
          [workOp.id, []],
          [haulOp.id, [haulOp.body]],
          [reserveOp.id, []]
        ]),
        stock: { hub: 500, "energy@hub": 600, "energy@src:1": 200, "mineral@min:1": 100 },
        runs: [
          [workOp, { gave: [], cpu: 0.1, idle: true }],
          [haulOp, { gave: [amount("energy", "hub", 200)], cpu: 0.25, deliveredTtl: 1400 }],
          [haulOp, { gave: [amount("energy", "src:1", 50)], cpu: 0.05, wait: true }],
          [linkOp, { gave: [amount("energy", "hub", 0)], cpu: 0.02 }],
          [mineSpawn, { gave: [amount("crew", "src:1", 0)], cpu: 0 }]
        ],
        spawns: [mineSpawn, workSpawn]
      },
      {
        ops: [workSpawn, workOp, mineSpawn, mineOp, haulSpawn, haulOp, reserveSpawn, reserveOp, linkOp],
        cp: 4.2,
        onStation: new Map([
          [workOp.id, [bodyWorkFull, bodyWorkSmall]],
          [mineOp.id, [bodyMineAlt, bodyMineDesign]],
          [haulOp.id, [haulOp.body]],
          [reserveOp.id, [bodyReserve]]
        ]),
        stock: { "energy@hub": 450, "energy@src:1": 120, "mineral@min:1": 80 },
        runs: [
          [workOp, { gave: [amount("energy", "src:0", 6), amount("control", "ctrl:0", 4)], cpu: 0.4 }],
          [mineOp, { gave: [amount("energy", "src:1", 10)], cpu: 0.15, jam: true }],
          [haulOp, { gave: [amount("energy", "hub", 150)], cpu: 0.2, deliveredTtl: 0 }],
          [reserveOp, { gave: [amount("control", "ctrl:r1", 2)], cpu: 0.1 }],
          [linkOp, { gave: [amount("energy", "hub", 40)], cpu: 0.01 }]
        ]
      },
      {
        ops: [workSpawn, workOp, mineSpawn, retiringMine, haulSpawn, haulOp, retiringLink, minSpawn, mineMinOp, haulMinSpawn, haulMinOp],
        cp: 2.1,
        onStation: new Map([
          [workOp.id, [bodyWorkSmall, bodyWorkFull]],
          [retiringMine.id, [bodyMineDesign, bodyMineAlt]],
          [haulOp.id, [haulOp.body]],
          [retiringLink.id, [bodyMineAlt]],
          [mineMinOp.id, [mineMinOp.body]],
          [haulMinOp.id, []]
        ]),
        stock: {},
        runs: [
          [retiringMine, { gave: [amount("energy", "src:1", 8)], cpu: 0.12 }],
          [retiringLink, { gave: [amount("energy", "hub", 10)], cpu: 0.01 }],
          [mineMinOp, { gave: [amount("mineral", "min:1", 5)], cpu: 0.1 }],
          [haulMinOp, { gave: [], cpu: 0.05, wait: true }]
        ]
      },
      {
        ops: [workSpawn, workOp, mineSpawn, retiringMine, haulSpawn, haulOp, retiringLink, minSpawn, mineMinOp, haulMinSpawn, haulMinOp],
        cp: 2.1,
        onStation: new Map([
          [workOp.id, [bodyWorkSmall, bodyWorkFull]],
          [retiringMine.id, [bodyMineDesign, bodyMineAlt]],
          [haulOp.id, [haulOp.body]],
          [retiringLink.id, [bodyMineAlt]],
          [mineMinOp.id, [mineMinOp.body]],
          [haulMinOp.id, []]
        ]),
        stock: { "energy@hub": 300, "mineral@min:1": 20 },
        runs: [
          [workOp, { gave: [amount("energy", "src:0", 5), amount("control", "ctrl:0", 3)], cpu: 0.3 }],
          [haulOp, { gave: [amount("energy", "hub", 100)], cpu: 0.18, deliveredTtl: 1100 }]
        ]
      }
    ];

    for (const tk of ticks) {
      bookPlan(optLedger, tk.ops, tk.cp, tk.onStation, tk.stock);
      refBookPlan(refLedger, tk.ops, tk.cp, tk.onStation, tk.stock);
      for (const [op, res] of tk.runs) {
        bookRun(optLedger, op, res);
        refBookRun(refLedger, op, res);
      }
      for (const sp of tk.spawns ?? []) {
        bookSpawn(optLedger, sp);
        bookSpawn(refLedger, sp);
      }
    }

    assert.deepEqual(Object.keys(optLedger), expectedKeys.concat(["stockFrom", "stockTo"]));
    assert.strictEqual(JSON.stringify(optLedger), JSON.stringify(refLedger));

    const optVars = reconcile(optLedger);
    const refVars = reconcile(refLedger);
    assert.strictEqual(JSON.stringify(optVars), JSON.stringify(refVars));
    assert.strictEqual(
      JSON.stringify(optVars.map(describeVariance)),
      JSON.stringify(refVars.map(describeVariance))
    );

    const optRoundTripped: RoomLedger = JSON.parse(JSON.stringify(optLedger));
    const refRoundTripped: RoomLedger = JSON.parse(JSON.stringify(refLedger));
    assert.strictEqual(JSON.stringify(reconcile(optRoundTripped)), JSON.stringify(reconcile(refRoundTripped)));
  });

  it("isolates cached station body snapshots from caller mutation and handles op score/inputs replacement", () => {
    const [, mineOp] = makeCrewedOp(
      "mine",
      "W0N0",
      {
        spawnNodeId: "hub",
        sourceNodeId: "src:mut",
        body: { work: 5, carry: 0, move: 1 },
        count: 1,
        walk: 10,
        sourceRate: 10
      },
      { priority: 100, replaceLead: 0 }
    );
    const mutableBody: OpsBodyShape = { work: 2, carry: 0, move: 1 };
    const station = [mutableBody];
    const onStation = new Map([[mineOp.id, station]]);

    const optLedger = openLedger(0, 3, 0);
    const refLedger = openLedger(0, 3, 0);

    bookPlan(optLedger, [mineOp], 0, onStation);
    refBookPlan(refLedger, [mineOp], 0, onStation);

    mutableBody.work = 5;
    bookPlan(optLedger, [mineOp], 0, onStation);
    refBookPlan(refLedger, [mineOp], 0, onStation);

    station.push({ work: 1, carry: 0, move: 1 });
    bookPlan(optLedger, [mineOp], 0, onStation);
    refBookPlan(refLedger, [mineOp], 0, onStation);

    const mutatedOp = { ...mineOp };
    (mutatedOp as { score: Op["score"] }).score = { ...mineOp.score, energyEt: mineOp.score.energyEt + 1 };
    bookPlan(optLedger, [mutatedOp], 0, onStation);
    refBookPlan(refLedger, [mutatedOp], 0, onStation);

    assert.strictEqual(JSON.stringify(optLedger), JSON.stringify(refLedger));
    assert.strictEqual(JSON.stringify(reconcile(optLedger)), JSON.stringify(reconcile(refLedger)));
  });

  it("keeps cached results exact when replacing score in place on the same op reference", () => {
    const [hire] = makeCrewedOp(
      "mine",
      "W0N0",
      {
        spawnNodeId: "hub",
        sourceNodeId: "src:inplace",
        body: { work: 5, carry: 0, move: 1 },
        count: 1,
        walk: 10,
        sourceRate: 10
      },
      { priority: 100, replaceLead: 0 }
    );
    const optLedger = openLedger(0, 3, 0);
    const refLedger = openLedger(0, 3, 0);
    const empty = new Map<string, OpsBodyShape[]>();

    bookPlan(optLedger, [hire], 0, empty);
    refBookPlan(refLedger, [hire], 0, empty);

    (hire as { score: Op["score"] }).score = { ...hire.score, energyEt: hire.score.energyEt + 2.5 };
    bookPlan(optLedger, [hire], 0, empty);
    refBookPlan(refLedger, [hire], 0, empty);

    assert.strictEqual(JSON.stringify(optLedger), JSON.stringify(refLedger));
    assert.strictEqual(JSON.stringify(reconcile(optLedger)), JSON.stringify(reconcile(refLedger)));
  });
});

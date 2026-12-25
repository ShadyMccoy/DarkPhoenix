import { assert } from "chai";
import { OpOf, Yields } from "../../src/ops/contract";
import { Report, amount, flowOf } from "../../src/ops/flow";
import { OP_TYPES, makeCrewedOp } from "../../src/ops/kinds";
import { opsBodyCost } from "../../src/ops/ops";
import { Survey, bestSite, paybackTicks, propose } from "../../src/ops/sites";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CONTROLLER_STRUCTURES } = require("@screeps/common/lib/constants");
import { bookPlan, bookRun, bookSpawn, openLedger, reconcile } from "../../src/ops/ledger";
import { HARVEST_POWER } from "../../src/primitives";


const miners = () =>
  makeCrewedOp(
    "mine",
    "W0N0",
    { spawnNodeId: "s", sourceNodeId: "src", body: { work: 5, carry: 0, move: 1 }, count: 1, walk: 20, sourceRate: 10 },
    { priority: 1, replaceLead: 0 }
  );
const mine = () => miners()[1];

describe("ops contract", () => {
  it("an op promises at the crew on station: a crew never delivered is its spawn op's miss, not the op's", () => {
    const ledger = openLedger(0, 3, 0);
    const [hire, op] = miners();
    for (let t = 0; t < 50; t++) bookPlan(ledger, [hire, op], 0, new Map());
    for (let t = 0; t < 50; t++) bookPlan(ledger, [hire, op], 0, new Map([[op.id, [op.body]]]));
    const [born, v] = reconcile(ledger);
    assert.deepInclude(born, { good: "crew", planned: 1 });
    assert.equal(v.planned, 5);
    assert.equal(v.good, "energy");
    assert.equal(v.wantedBodies, 1);
  });

  it("a body smaller than the design is promised what its own parts yield", () => {
    const ledger = openLedger(0, 3, 0);
    const op = mine();
    bookPlan(ledger, [op], 0, new Map([[op.id, [{ work: 2, carry: 0, move: 1 }]]]));
    const [v] = reconcile(ledger);
    assert.equal(v.planned, 2 * HARVEST_POWER);
  });

  it("a creep op comes with the spawn op that owes it a crew and pays for it", () => {
    const [hire, op] = miners();
    assert.equal(hire.id, `spawn:${op.id}`);
    assert.equal(op.inputs.crew, hire.score.gives[0]);
    const ledger = openLedger(0, 3, 0);
    for (let t = 0; t < 100; t++) bookPlan(ledger, [hire, op], 0, new Map());
    const [born] = reconcile(ledger);
    assert.deepInclude(born, { good: "crew", at: "src", planned: 1, actual: 0 });
    assert.isAbove(born.plannedEnergy, 0);
  });

  it("a spawn op books the energy of the body it bought", () => {
    const [hire, op] = miners();
    const ledger = openLedger(0, 3, 0);
    bookPlan(ledger, [hire, op], 0, new Map());
    bookSpawn(ledger, hire);
    const [born] = reconcile(ledger);
    assert.equal(born.spentEnergy, opsBodyCost(op.body));
  });

  it("a replan or a dropped op never rewrites what was promised", () => {
    const ledger = openLedger(0, 3, 0);
    const op = mine();
    for (let t = 0; t < 50; t++) {
      bookPlan(ledger, [op], 0, new Map([[op.id, [op.body]]]));
      bookRun(ledger, op, { gave: [amount("energy", "src", 10)], cpu: 0 });
    }
    for (let t = 0; t < 50; t++) bookPlan(ledger, [], 0, new Map());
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
    bookPlan(ledger, [haul], 0, new Map([[haul.id, [haul.body]]]));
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

  const atLimit = (built: Record<string, number>, openSites: object[] = []): Survey =>
    ({
      graph: {
        roomName: "W0N0",
        rooms: { W0N0: { rcl: 3, energyCapacityAvailable: 800 } },
        built,
        openSites,
        sourceNodes: [],
        controllerNode: { id: "c" },
        spawnNode: null,
        hasStorage: false,
        containerPositions: new Set(),
        occupiedPositions: new Set()
      },
      placement: {
        extensions: [],
        sourceContainers: {},
        controllerContainer: { structureType: "container", x: 20, y: 20, score: 1, forNodeId: "c" },
        storage: null
      },
      ops: [],
      budget: 300
    } as unknown as Survey);

  it("no site is offered for a structure the room level has no room left for", () => {
    (global as any).CONTROLLER_STRUCTURES = CONTROLLER_STRUCTURES;
    const limit = CONTROLLER_STRUCTURES.container[3];
    assert.equal(bestSite(atLimit({ container: limit - 1 }))?.structureType, "container");
    assert.isNull(bestSite(atLimit({ container: limit })), "standing containers fill the level");
    const site = { room: { name: "W0N0" }, structureType: "container" };
    assert.isNull(bestSite(atLimit({ container: limit - 1 }, [site])), "an open site takes the last slot");
  });
});


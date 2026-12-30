/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import {
  LabGoal,
  LabView,
  LabWorld,
  TenderOrder,
  TenderView,
  assignRoles,
  firingPeriod,
  planLabs,
  serviceTasks
} from "../../src/ops/labs";
const C = require("@screeps/common/lib/constants");

const lab = (id: string, x: number, y: number, overrides: Partial<LabView> = {}): LabView => ({
  id,
  x,
  y,
  mineral: null,
  amount: 0,
  cooldown: 0,
  ...overrides
});

const tender = (overrides: Partial<TenderView> = {}): TenderView => ({
  id: "t1",
  x: 11,
  y: 11,
  ttl: 500,
  capacity: 600,
  store: {},
  ...overrides
});

const cluster6 = (): LabView[] => [
  lab("l0", 10, 10, { mineral: "O", amount: 500, cooldown: 0 }),
  lab("l1", 11, 10, { mineral: "H", amount: 500, cooldown: 0 }),
  lab("l2", 12, 10, { mineral: "OH", amount: 100, cooldown: 0 }),
  lab("l3", 10, 12, { mineral: "OH", amount: 150, cooldown: 0 }),
  lab("l4", 11, 12, { mineral: "OH", amount: 200, cooldown: 0 }),
  lab("l5", 12, 12, { mineral: "OH", amount: 250, cooldown: 0 })
];

const makeWorld = (labs: LabView[], overrides: Partial<LabWorld> = {}): LabWorld => ({
  labs,
  terminal: { id: "term", x: 10, y: 11, store: { O: 1000, H: 1000, GH: 1000, energy: 2000 } },
  tenders: [tender()],
  posts: [
    { x: 11, y: 11 },
    { x: 12, y: 11 }
  ],
  ...overrides
});

const applyOrder = (world: LabWorld, order: TenderOrder): void => {
  const t = world.tenders.find(x => x.id === order.tender)!;
  const move = (from: Record<string, number>, to: Record<string, number>, resource: string, amount: number): void => {
    const actual = Math.min(amount, from[resource] || 0);
    from[resource] = (from[resource] || 0) - actual;
    if (from[resource] === 0) delete from[resource];
    to[resource] = (to[resource] || 0) + actual;
  };
  const takeFrom = (targetId: string, resource: string, amount: number): void => {
    if (targetId === world.terminal.id) {
      move(world.terminal.store, t.store, resource, amount);
      return;
    }
    const l = world.labs.find(x => x.id === targetId)!;
    const actual = Math.min(amount, l.mineral === resource ? l.amount : 0);
    l.amount -= actual;
    if (l.amount === 0) l.mineral = null;
    t.store[resource] = (t.store[resource] || 0) + actual;
  };
  const giveTo = (targetId: string, resource: string, amount: number): void => {
    if (targetId === world.terminal.id) {
      move(t.store, world.terminal.store, resource, amount);
      return;
    }
    const l = world.labs.find(x => x.id === targetId)!;
    const actual = Math.min(amount, t.store[resource] || 0);
    t.store[resource] -= actual;
    if (t.store[resource] === 0) delete t.store[resource];
    if (resource === "energy") {
      l.energy = (l.energy ?? 0) + actual;
    } else {
      l.mineral = resource;
      l.amount += actual;
    }
  };
  if (order.withdraw) takeFrom(order.withdraw.target, order.withdraw.resource, order.withdraw.amount);
  if (order.transfer) giveTo(order.transfer.target, order.transfer.resource, order.transfer.amount);
  if (order.goTo) {
    t.x = order.goTo.x;
    t.y = order.goTo.y;
  }
};

describe("labs boost scheduling", () => {
  const scope = global as any;
  const saved = { REACTIONS: scope.REACTIONS, REACTION_TIME: scope.REACTION_TIME };
  before(() => Object.assign(scope, { REACTIONS: C.REACTIONS, REACTION_TIME: C.REACTION_TIME }));
  after(() => Object.assign(scope, saved));

  const goal: LabGoal = { target: "OH", batch: 1000 };

  it("omitted boostRequest preserves identical roles, reactions, and plan output", () => {
    const world = makeWorld(cluster6());
    const roles = assignRoles(world, ["O", "H"], C.REACTION_TIME.OH);
    assert.isUndefined(roles.boost);
    assert.notProperty(roles, "boost");
    assert.equal(roles.ring.length + roles.crowd.length, 6);

    const plan = planLabs(world, goal, "OH");
    assert.equal(plan.make, "OH");
    assert.notProperty(plan, "boostLab");
    assert.notProperty(plan, "boostReady");
    assert.isAbove(plan.reactions.length, 0);
    assert.equal(plan.orders.length, 1);

    const withoutEnergy = makeWorld(cluster6().map(l => ({ ...l, energy: 500 })));
    const planWithEnergy = planLabs(withoutEnergy, goal, "OH");
    assert.deepEqual(planWithEnergy, plan);
  });

  it("reserves 1 lab off reacting and prefers an already-matching lab", () => {
    const labs = cluster6();
    labs[5] = lab("l5", 12, 12, { mineral: "GH", amount: 60 });
    labs[4] = lab("l4", 11, 12, { mineral: null, amount: 0 });
    const world = makeWorld(labs, { boostRequest: { mineral: "GH", creepId: "u1", parts: 10 } });

    const roles = assignRoles(world, ["O", "H"], C.REACTION_TIME.OH);
    assert.equal(roles.boost?.id, "l5");
    assert.isFalse(roles.ring.some(l => l.id === "l5"));
    assert.isFalse(roles.crowd.some(l => l.id === "l5"));
    assert.equal(roles.ring.length + roles.crowd.length, 5);

    const plan = planLabs(world, goal, "OH");
    assert.equal(plan.boostLab, "l5");
    assert.equal(plan.boostReady, false);
    assert.isFalse(plan.reactions.some(r => r.lab === "l5" || r.from.includes("l5")));
  });

  it("prefers the matching lab with the highest amount, then an empty lab, then lowest non-ring lab", () => {
    const withTwoGH = cluster6();
    withTwoGH[2] = lab("l2", 12, 10, { mineral: "GH", amount: 40 });
    withTwoGH[5] = lab("l5", 12, 12, { mineral: "GH", amount: 180 });
    const rGH = assignRoles(
      makeWorld(withTwoGH, { boostRequest: { mineral: "GH", parts: 10 } }),
      ["O", "H"],
      C.REACTION_TIME.OH
    );
    assert.equal(rGH.boost?.id, "l5");

    const withEmpty = cluster6();
    withEmpty[3] = lab("l3", 10, 12, { mineral: null, amount: 0 });
    const rEmpty = assignRoles(
      makeWorld(withEmpty, { boostRequest: { mineral: "GH", parts: 10 } }),
      ["O", "H"],
      C.REACTION_TIME.OH
    );
    assert.equal(rEmpty.boost?.id, "l3");

    const staleZero = cluster6();
    staleZero[4] = lab("l4", 11, 12, { mineral: "GH", amount: 0 });
    const rZero = assignRoles(
      makeWorld(staleZero, { boostRequest: { mineral: "GH", parts: 10 } }),
      ["O", "H"],
      C.REACTION_TIME.OH
    );
    assert.equal(rZero.boost?.id, "l4");

    const allFull = cluster6();
    const rFull = assignRoles(
      makeWorld(allFull, { boostRequest: { mineral: "GH", parts: 10 } }),
      ["O", "H"],
      C.REACTION_TIME.OH
    );
    assert.equal(rFull.boost?.id, "l3");
    assert.isFalse(rFull.ring.some(l => l.id === rFull.boost!.id));
    assert.isFalse(rFull.crowd.some(l => l.id === rFull.boost!.id));
  });

  it("empties mismatched mineral from boost lab to terminal first, then loads exact mineral and energy", () => {
    const labs = cluster6();
    const world = makeWorld(labs, { boostRequest: { mineral: "GH", parts: 10 } });
    const roles = assignRoles(world, ["O", "H"], C.REACTION_TIME.OH);
    assert.equal(roles.boost?.id, "l3");
    assert.equal(roles.boost?.mineral, "OH");

    const t1 = serviceTasks(world, world.tenders[0], roles, ["O", "H"], "OH", 1000, []);
    assert.deepEqual(
      t1.withdraws.map(w => ({ target: w.target, resource: w.resource, amount: w.amount })),
      [{ target: "l3", resource: "OH", amount: 150 }]
    );
    assert.deepEqual(t1.transfers, []);

    let ready = false;
    for (let tick = 0; tick < 8; tick++) {
      const plan = planLabs(world, goal, "OH");
      assert.equal(plan.boostLab, "l3");
      if (plan.boostReady) {
        ready = true;
        break;
      }
      for (const order of plan.orders) applyOrder(world, order);
    }

    assert.isTrue(ready);
    const boostLab = world.labs.find(l => l.id === "l3")!;
    assert.equal(boostLab.mineral, "GH");
    assert.equal(boostLab.amount, 300);
    assert.equal(boostLab.energy, 200);
    assert.equal(world.terminal.store.OH, 150);
    assert.equal(world.terminal.store.GH, 700);
    assert.equal(world.terminal.store.energy, 1800);
  });

  it("requests exact mineral and energy shortfalls and emits zero boost tasks once ready", () => {
    const labs = cluster6();
    labs[5] = lab("l5", 12, 12, { mineral: "GH", amount: 120, energy: 75 });
    const world = makeWorld(labs, { boostRequest: { mineral: "GH", parts: 10 } });
    const roles = assignRoles(world, ["O", "H"], C.REACTION_TIME.OH);
    assert.equal(roles.boost?.id, "l5");

    const tasks = serviceTasks(world, world.tenders[0], roles, ["O", "H"], "OH", 1000, []);
    assert.deepEqual(
      tasks.withdraws.map(w => ({ target: w.target, resource: w.resource, amount: w.amount })),
      [
        { target: "term", resource: "GH", amount: 180 },
        { target: "term", resource: "energy", amount: 125 }
      ]
    );
    assert.deepEqual(tasks.transfers, []);

    labs[5] = lab("l5", 12, 12, { mineral: "GH", amount: 300, energy: 200 });
    const readyWorld = makeWorld(labs, { boostRequest: { mineral: "GH", parts: 10 } });
    const readyRoles = assignRoles(readyWorld, ["O", "H"], C.REACTION_TIME.OH);
    const readyTasks = serviceTasks(readyWorld, readyWorld.tenders[0], readyRoles, ["O", "H"], "OH", 1000, []);
    assert.isFalse(readyTasks.withdraws.some(w => w.resource === "GH" || w.resource === "energy"));
    assert.isFalse(readyTasks.transfers.some(tr => tr.target === "l5"));
    const readyPlan = planLabs(readyWorld, goal, "OH");
    assert.equal(readyPlan.boostLab, "l5");
    assert.equal(readyPlan.boostReady, true);
  });

  it("handles lab.energy === undefined as 0", () => {
    const labs = cluster6();
    labs[5] = lab("l5", 12, 12, { mineral: "GH", amount: 300 });
    assert.isUndefined(labs[5].energy);
    const world = makeWorld(labs, { boostRequest: { mineral: "GH", parts: 10 } });
    const roles = assignRoles(world, ["O", "H"], C.REACTION_TIME.OH);
    const tasks = serviceTasks(world, world.tenders[0], roles, ["O", "H"], "OH", 1000, []);
    assert.deepEqual(
      tasks.withdraws.map(w => ({ target: w.target, resource: w.resource, amount: w.amount })),
      [{ target: "term", resource: "energy", amount: 200 }]
    );
    const plan = planLabs(world, goal, "OH");
    assert.equal(plan.boostReady, false);
  });

  it("handles 3-lab cluster and null goal without breaking or draining the boost lab", () => {
    const three = [
      lab("l0", 10, 10, { mineral: "O", amount: 500 }),
      lab("l1", 11, 10, { mineral: "H", amount: 500 }),
      lab("l2", 12, 10, { mineral: "GH", amount: 300, energy: 200 })
    ];
    const world3 = makeWorld(three, { boostRequest: { mineral: "GH", parts: 10 } });
    const roles3 = assignRoles(world3, ["O", "H"], C.REACTION_TIME.OH);
    assert.equal(roles3.boost?.id, "l2");
    assert.deepEqual(roles3.ring, []);
    assert.deepEqual(roles3.crowd, []);

    const plan3 = planLabs(world3, goal, "OH");
    assert.equal(plan3.make, null);
    assert.deepEqual(plan3.reactions, []);
    assert.equal(plan3.boostLab, "l2");
    assert.equal(plan3.boostReady, true);

    const idlePlan = planLabs(world3, null, null);
    assert.equal(idlePlan.boostLab, "l2");
    assert.equal(idlePlan.boostReady, true);
    assert.notEqual(idlePlan.orders[0]?.withdraw?.target, "l2");
    assert.equal(idlePlan.orders[0]?.withdraw?.target, "l0");
  });

  it("does not emit zero tasks when mineral amount is 0 with non-null mineral key", () => {
    const labs = cluster6();
    labs[5] = lab("l5", 12, 12, { mineral: "GH", amount: 0, energy: 200 });
    const world = makeWorld(labs, { boostRequest: { mineral: "GH", parts: 10 } });
    const roles = assignRoles(world, ["O", "H"], C.REACTION_TIME.OH);
    const tasks = serviceTasks(world, world.tenders[0], roles, ["O", "H"], "OH", 1000, []);
    assert.deepEqual(
      tasks.withdraws.map(w => ({ target: w.target, resource: w.resource, amount: w.amount })),
      [{ target: "term", resource: "GH", amount: 300 }]
    );
    const plan = planLabs(world, goal, "OH");
    assert.equal(plan.boostReady, false);
  });

  it("dumps excess cargo when tender is full and needs to empty or load the boost lab", () => {
    const labs = cluster6();
    labs[5] = lab("l5", 12, 12, { mineral: null, amount: 0, energy: 0 });
    const world = makeWorld(labs, {
      tenders: [tender({ capacity: 400, store: { O: 400 } })],
      boostRequest: { mineral: "GH", parts: 10 }
    });
    const roles = assignRoles(world, ["O", "H"], C.REACTION_TIME.OH);
    const tasks = serviceTasks(world, world.tenders[0], roles, ["O", "H"], "OH", 1000, []);
    assert.deepEqual(tasks.withdraws, []);
    assert.deepEqual(
      tasks.transfers.map(tr => ({ target: tr.target, resource: tr.resource, amount: tr.amount })),
      [{ target: "term", resource: "O", amount: 400 }]
    );
  });

  it("firingPeriod returns Infinity for fewer than 3 labs and finite for 3 or more", () => {
    assert.equal(firingPeriod(0, 10), Infinity);
    assert.equal(firingPeriod(1, 10), Infinity);
    assert.equal(firingPeriod(2, 10), Infinity);
    assert.equal(firingPeriod(3, 10), 10);
    assert.equal(firingPeriod(3, 5), 9);
  });

  it("without a tender no lab is named, so nobody comes to wait, unless one is filled already", () => {
    const request = { mineral: "GH", parts: 10 } as any;
    const empty = makeWorld(cluster6(), { tenders: [], boostRequest: request });
    assert.notProperty(planLabs(empty, null, null), "boostLab");
    const labs = cluster6();
    labs[3] = lab("l3", 10, 12, { mineral: "GH", amount: 300, energy: 200 });
    const plan = planLabs(makeWorld(labs, { tenders: [], boostRequest: request }), null, null);
    assert.equal(plan.boostLab, "l3");
    assert.isTrue(plan.boostReady);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BoostView, boostStep, chooseBoost, findStand } from "../../src/ops/boosting";
const C = require("@screeps/common/lib/constants");

const STAND = { x: 3, y: 1 };
const view = (over: Partial<BoostView> = {}): BoostView => ({
  creep: { ...STAND, store: {}, capacity: 100 },
  stand: STAND,
  boost: "GH",
  parts: 10,
  lab: { id: "lab", mineral: null, amount: 0, energy: 0 },
  terminal: { id: "desk", store: { GH: 1000, energy: 1000 } },
  ...over
});

describe("boosting: an upgrader loads its own lab", () => {
  const scope = global as any;
  const names = ["LAB_BOOST_MINERAL", "LAB_BOOST_ENERGY", "BOOSTS"];
  const saved = names.map(n => scope[n]);
  before(() => names.forEach(n => (scope[n] = C[n])));
  after(() => names.forEach((n, i) => (scope[n] = saved[i])));

  it("runs to the end: exactly what 10 parts need goes in, then it is boosted", () => {
    const v = view();
    let ticks = 0;
    for (; ticks < 60; ticks++) {
      const step = boostStep(v);
      if (step.boost) break;
      const { withdraw: w, transfer: t } = step;
      const held = Object.values(v.creep.store).reduce((n, a) => n + a, 0);
      if (w) {
        assert.isAtMost(w.amount, v.creep.capacity - held, "took more than it can hold");
        v.terminal.store[w.resource] -= w.amount;
      }
      if (t) {
        assert.isAtMost(t.amount, v.creep.store[t.resource], "gave more than it had");
        v.creep.store[t.resource] -= t.amount;
        if (t.resource === "energy") v.lab.energy += t.amount;
        else Object.assign(v.lab, { mineral: t.resource, amount: v.lab.amount + t.amount });
      }
      if (w) v.creep.store[w.resource] = (v.creep.store[w.resource] || 0) + w.amount;
    }
    assert.deepEqual([v.lab.amount, v.lab.energy], [300, 200]);
    assert.isAtMost(ticks, 12);
  });

  it("walks to the stand first", () =>
    assert.deepEqual(boostStep(view({ creep: { x: 9, y: 9, store: {}, capacity: 100 } })), { goTo: STAND }));

  it("empties a lab that holds something else", () => {
    const lab = { id: "lab", mineral: "O", amount: 30, energy: 0 };
    assert.deepEqual(boostStep(view({ lab })).withdraw, { target: "lab", resource: "O", amount: 30 });
    const creep = { ...STAND, store: { O: 30 }, capacity: 100 };
    assert.deepEqual(boostStep(view({ creep })).transfer, { target: "desk", resource: "O", amount: 30 });
  });

  it("gives up when the terminal cannot supply the rest, and hands back what it holds first", () => {
    const terminal = { id: "desk", store: { GH: 50, energy: 1000 } };
    assert.deepEqual(boostStep(view({ terminal })), { giveUp: true });
    const creep = { ...STAND, store: { GH: 50 }, capacity: 100 };
    assert.deepEqual(boostStep(view({ terminal, creep })).transfer, { target: "desk", resource: "GH", amount: 50 });
  });

  it("the strongest boost with enough for the whole body is chosen", () => {
    assert.equal(chooseBoost(10, { GH: 900, GH2O: 300, XGH2O: 299, energy: 200 }), "GH2O");
    assert.isNull(chooseBoost(10, { GH: 299, energy: 200 }));
    assert.isNull(chooseBoost(10, { GH: 900, energy: 199 }), "no energy for the lab");
  });

  it("stands beside terminal, lab and post, and on a post only when there is nowhere else", () => {
    const labs = [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 2 }];
    const desk = { x: 2, y: 2 };
    const posts = [{ x: 1, y: 1 }, { x: 2, y: 1 }];
    const solid = [...labs, desk];
    const open = (x: number, y: number): boolean => !solid.some(s => s.x === x && s.y === y);
    assert.deepEqual(findStand(labs, desk, posts, open), { x: 3, y: 1 });
    const walled = (x: number, y: number): boolean => open(x, y) && x < 3;
    assert.include(posts.map(p => `${p.x},${p.y}`), Object.values(findStand(labs, desk, posts, walled)!).join(","));
  });
});

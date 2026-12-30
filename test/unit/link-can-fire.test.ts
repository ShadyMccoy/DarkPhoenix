/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runLink } from "../../src/ops/ops";
import { WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { OK, RESOURCE_ENERGY } = constants;

function makeLink(id: string, energy: number, cap = 800): { link: any; sent: number[] } {
  const sent: number[] = [];
  const store: any = {
    [RESOURCE_ENERGY]: energy,
    getCapacity: () => cap,
    getFreeCapacity: () => Math.max(0, cap - store[RESOURCE_ENERGY])
  };
  const link: any = {
    id,
    cooldown: 0,
    store,
    transferEnergy(target: any, amount: number): number {
      const n = Math.min(amount, store[RESOURCE_ENERGY]);
      sent.push(n);
      store[RESOURCE_ENERGY] -= n;
      target.store[RESOURCE_ENERGY] += n - Math.ceil(n * 0.03);
      return OK;
    }
  };
  return { link, sent };
}

function makeNode(id: string, kind: WorldNode["kind"], link: any): WorldNode {
  return { id, kind, room: "W1N1", x: 25, y: 25, link } as WorldNode;
}

describe("linkCanFire controller partial-shot guard", () => {
  let prevGame: any;
  let tick = 5000;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    g.Game = { time: tick++, cpu: { getUsed: () => 0 } };
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  it("refuses a 24e partial shot from full source link to nearly full ctrl link", () => {
    const src = makeLink("src_l", 800);
    const ctrl = makeLink("ctrl_l", 776);

    const r = runLink(makeNode("src:1", "source", src.link), makeNode("ctrl:W1N1", "controller", ctrl.link));

    assert.deepEqual(src.sent, []);
    assert.equal(r.gave[0].amount, 0);
    assert.equal(src.link.store[RESOURCE_ENERGY], 800);
  });

  it("refuses a 24e same-tick partial shot from full link after pending inflow leaves 24e free on non-empty ctrl link", () => {
    const src = makeLink("src_l", 676);
    const spawn = makeLink("spawn_l", 800);
    const ctrl = makeLink("ctrl_l", 100);
    const origTransfer = src.link.transferEnergy;
    src.link.transferEnergy = (_target: any, amount: number): number => {
      const dummy = { store: { [RESOURCE_ENERGY]: 0 } };
      return origTransfer(dummy, amount);
    };
    const ctrlNode = makeNode("ctrl:W1N1", "controller", ctrl.link);

    const r1 = runLink(makeNode("src:1", "source", src.link), ctrlNode);
    assert.deepEqual(src.sent, [676]);
    assert.equal(r1.gave[0].amount, 676 - Math.ceil(676 * 0.03));

    const r2 = runLink(makeNode("spawn:W1N1", "spawn", spawn.link), ctrlNode);
    assert.deepEqual(spawn.sent, []);
    assert.equal(r2.gave[0].amount, 0);
  });

  it("allows a 400e shot from full source link to ctrl link with 400e free", () => {
    const src = makeLink("src_l", 800);
    const ctrl = makeLink("ctrl_l", 400);

    const r = runLink(makeNode("src:1", "source", src.link), makeNode("ctrl:W1N1", "controller", ctrl.link));

    assert.deepEqual(src.sent, [400]);
    assert.equal(r.gave[0].amount, 400 - Math.ceil(400 * 0.03));
  });

  it("still allows a 24e shot from full source link to spawn link with 24e free", () => {
    const src = makeLink("src_l", 800);
    const spawn = makeLink("spawn_l", 776);

    const r = runLink(makeNode("src:1", "source", src.link), makeNode("spawn:W1N1", "spawn", spawn.link));

    assert.deepEqual(src.sent, [24]);
    assert.equal(r.gave[0].amount, 24 - Math.ceil(24 * 0.03));
  });

  it("refuses a 24e shot from full spawn link to nearly full ctrl link", () => {
    const spawn = makeLink("spawn_l", 800);
    const ctrl = makeLink("ctrl_l", 776);

    const r = runLink(makeNode("spawn:W1N1", "spawn", spawn.link), makeNode("ctrl:W1N1", "controller", ctrl.link));

    assert.deepEqual(spawn.sent, []);
    assert.equal(r.gave[0].amount, 0);
  });

  it("keeps relay -> ctrl RELAY_SHOT_MIN behavior unchanged", () => {
    const relay = makeLink("relay_l", 700);
    const ctrlFull = makeLink("ctrl_full", 201);
    const rBlocked = runLink(
      makeNode("relay:1", "relay", relay.link),
      makeNode("ctrl:W1N1", "controller", ctrlFull.link)
    );
    assert.deepEqual(relay.sent, []);
    assert.equal(rBlocked.gave[0].amount, 0);

    const ctrlOpen = makeLink("ctrl_open", 200);
    const rSent = runLink(
      makeNode("relay:1", "relay", relay.link),
      makeNode("ctrl:W1N1", "controller", ctrlOpen.link)
    );
    assert.deepEqual(relay.sent, [600]);
    assert.equal(rSent.gave[0].amount, 600 - Math.ceil(600 * 0.03));
  });

  it("refuses a same-tick partial shot from spawn link into empty ctrl link with pending source inflow", () => {
    const src = makeLink("src_l", 700);
    const spawn = makeLink("spawn_l", 400);
    const ctrl = makeLink("ctrl_l", 0);
    const origTransfer = src.link.transferEnergy;
    src.link.transferEnergy = (_target: any, amount: number): number => {
      const dummy = { store: { [RESOURCE_ENERGY]: 0 } };
      return origTransfer(dummy, amount);
    };
    const ctrlNode = makeNode("ctrl:W1N1", "controller", ctrl.link);

    const r1 = runLink(makeNode("src:1", "source", src.link), ctrlNode);
    assert.deepEqual(src.sent, [700]);
    assert.equal(r1.gave[0].amount, 700 - Math.ceil(700 * 0.03));

    const r2 = runLink(makeNode("spawn:W1N1", "spawn", spawn.link), ctrlNode);
    assert.deepEqual(spawn.sent, []);
    assert.equal(r2.gave[0].amount, 0);
  });

  it("refuses a same-tick partial shot from source link into empty ctrl link with pending spawn inflow", () => {
    const spawn = makeLink("spawn_l", 700);
    const src = makeLink("src_l", 400);
    const ctrl = makeLink("ctrl_l", 0);
    const origTransfer = spawn.link.transferEnergy;
    spawn.link.transferEnergy = (_target: any, amount: number): number => {
      const dummy = { store: { [RESOURCE_ENERGY]: 0 } };
      return origTransfer(dummy, amount);
    };
    const ctrlNode = makeNode("ctrl:W1N1", "controller", ctrl.link);

    const r1 = runLink(makeNode("spawn:W1N1", "spawn", spawn.link), ctrlNode);
    assert.deepEqual(spawn.sent, [700]);
    assert.equal(r1.gave[0].amount, 700 - Math.ceil(700 * 0.03));

    const r2 = runLink(makeNode("src:1", "source", src.link), ctrlNode);
    assert.deepEqual(src.sent, []);
    assert.equal(r2.gave[0].amount, 0);
  });

  it("still allows a >= cap/2 shot into an empty ctrl link with zero pending inflow", () => {
    const src = makeLink("src_l", 500);
    const ctrl = makeLink("ctrl_l", 0);

    const r = runLink(makeNode("src:1", "source", src.link), makeNode("ctrl:W1N1", "controller", ctrl.link));

    assert.deepEqual(src.sent, [500]);
    assert.equal(r.gave[0].amount, 500 - Math.ceil(500 * 0.03));
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runSourceMining } from "../../src/ops/defs/mine";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const C = require("@screeps/common/lib/constants");

function makePos(x: number, y: number, roomName = "W0N0"): any {
  return {
    x,
    y,
    roomName,
    getRangeTo: (t: any) => Math.max(Math.abs(x - (t.pos ? t.pos.x : t.x)), Math.abs(y - (t.pos ? t.pos.y : t.y))),
    isNearTo: (t: any) => Math.max(Math.abs(x - (t.pos ? t.pos.x : t.x)), Math.abs(y - (t.pos ? t.pos.y : t.y))) <= 1
  };
}

interface Calls {
  transfer: Array<{ id: string; resourceType: string; amount?: number }>;
  withdraw: Array<{ id: string; resourceType: string; amount?: number }>;
  pickup: string[];
  harvest: string[];
}

function makeScenario(opts: {
  x?: number;
  y?: number;
  work?: number;
  carry?: number;
  energy?: number;
  ttl?: number;
  srcEnergy?: number;
  linkEnergy?: number;
  linkCap?: number;
  piles?: Array<{ id: string; x: number; y: number; amount: number }>;
  containers?: Array<{ id: string; x: number; y: number; energy: number }>;
}) {
  const x = opts.x ?? 15;
  const y = opts.y ?? 13;
  const work = opts.work ?? 5;
  const carry = opts.carry ?? 1;
  const cap = carry * 50;
  let creepEnergy = opts.energy ?? 10;
  const linkCap = opts.linkCap ?? 800;
  let linkEnergy = opts.linkEnergy ?? 0;

  const calls: Calls = { transfer: [], withdraw: [], pickup: [], harvest: [] };

  const room: any = {
    name: "W0N0",
    lookForAtArea: () => []
  };

  const creep: any = {
    id: "miner1",
    name: "m1",
    my: true,
    spawning: false,
    fatigue: 0,
    ticksToLive: opts.ttl ?? 1000,
    memory: { job: "mine:src:s1", arrived: true },
    room,
    pos: makePos(x, y),
    store: {
      get energy() {
        return creepEnergy;
      },
      getFreeCapacity: () => Math.max(0, cap - creepEnergy),
      getCapacity: () => cap
    },
    getActiveBodyparts: (part: string) => {
      if (part === C.WORK) return work;
      if (part === C.CARRY) return carry;
      if (part === C.MOVE) return 1;
      return 0;
    },
    transfer: (target: any, resourceType: string, amount?: number) => {
      calls.transfer.push({ id: target.id, resourceType, amount });
      return C.OK;
    },
    withdraw: (target: any, resourceType: string, amount?: number) => {
      const free = Math.max(0, cap - creepEnergy);
      const avail = target.store[resourceType] ?? 0;
      if (free <= 0 || (amount !== undefined && amount > free)) return C.ERR_FULL;
      if (amount !== undefined && (amount <= 0 || amount > avail)) return C.ERR_NOT_ENOUGH_RESOURCES;
      calls.withdraw.push({ id: target.id, resourceType, amount });
      return C.OK;
    },
    pickup: (target: any) => {
      if (creepEnergy >= cap) return C.ERR_FULL;
      calls.pickup.push(target.id);
      return C.OK;
    },
    harvest: (target: any) => {
      calls.harvest.push(target.id);
      return C.OK;
    },
    move: () => C.OK,
    moveTo: () => C.OK
  };

  const src: any = {
    id: "s1",
    energy: opts.srcEnergy ?? 3000,
    pos: makePos(14, 13)
  };

  const link: any = {
    id: "lk1",
    pos: makePos(16, 13),
    store: {
      get energy() {
        return linkEnergy;
      },
      getFreeCapacity: () => Math.max(0, linkCap - linkEnergy),
      getCapacity: () => linkCap
    }
  };

  const piles: any[] = (opts.piles ?? []).map(p => ({
    id: p.id,
    amount: p.amount,
    pos: makePos(p.x, p.y)
  }));

  const stores: any[] = (opts.containers ?? []).map(st => ({
    id: st.id,
    structureType: C.STRUCTURE_CONTAINER,
    pos: makePos(st.x, st.y),
    store: {
      energy: st.energy,
      getFreeCapacity: () => Math.max(0, 2000 - st.energy)
    }
  }));

  const sourceNode: any = {
    id: "src:s1",
    kind: "source",
    room: "W0N0",
    x: 14,
    y: 13,
    source: src,
    link,
    piles,
    stores
  };

  const applyTick = () => {
    let overflow = 0;
    for (const tr of calls.transfer) {
      if (tr.id === link.id && tr.resourceType === C.RESOURCE_ENERGY) {
        const amt = Math.min(tr.amount ?? creepEnergy, creepEnergy, linkCap - linkEnergy);
        creepEnergy -= amt;
        linkEnergy += amt;
      }
    }
    for (const wd of calls.withdraw) {
      const st = stores.find(s => s.id === wd.id);
      if (st && wd.resourceType === C.RESOURCE_ENERGY) {
        const amt = Math.min(wd.amount ?? cap - creepEnergy, cap - creepEnergy, st.store.energy);
        st.store.energy -= amt;
        creepEnergy += amt;
      }
    }
    for (const pid of calls.pickup) {
      const p = piles.find(q => q.id === pid);
      if (p) {
        const amt = Math.min(cap - creepEnergy, p.amount);
        p.amount -= amt;
        creepEnergy += amt;
      }
    }
    for (const hid of calls.harvest) {
      if (hid === src.id && src.energy > 0) {
        const amt = Math.min(src.energy, work * C.HARVEST_POWER);
        src.energy -= amt;
        creepEnergy += amt;
        if (creepEnergy > cap) {
          overflow += creepEnergy - cap;
          creepEnergy = cap;
        }
      }
    }
    return {
      overflow,
      creepEnergy,
      linkEnergy,
      srcEnergy: src.energy,
      piles: piles.map(p => p.amount),
      containers: stores.map(s => s.store.energy)
    };
  };

  const resetCalls = () => {
    calls.transfer.length = 0;
    calls.withdraw.length = 0;
    calls.pickup.length = 0;
    calls.harvest.length = 0;
  };

  return { sourceNode, creep, calls, applyTick, resetCalls, src, link, piles, stores };
}

describe("source link miner drain and dying flush", () => {
  const saved: Record<string, unknown> = {};
  before(() => {
    for (const k of Object.keys(C)) {
      saved[k] = (global as any)[k];
      (global as any)[k] = C[k];
    }
    saved.Game = (global as any).Game;
    (global as any).Game = { time: 100, cpu: { getUsed: () => 0 } };
  });
  after(() => Object.assign(global, saved));

  it("flushes carried energy into the link and skips harvest when ttl <= 1", () => {
    const s = makeScenario({
      ttl: 1,
      energy: 30,
      srcEnergy: 2000,
      linkEnergy: 100,
      piles: [{ id: "p1", x: 15, y: 13, amount: 40 }],
      containers: [{ id: "c1", x: 15, y: 13, energy: 500 }]
    });
    runSourceMining(s.sourceNode, s.creep, [s.creep], []);
    assert.deepEqual(
      s.calls.transfer.map(t => t.id),
      ["lk1"]
    );
    assert.isEmpty(s.calls.harvest, "must skip harvest on death tick to avoid tombstone energy");
    assert.isEmpty(s.calls.pickup);
    assert.isEmpty(s.calls.withdraw);
    const res = s.applyTick();
    assert.equal(res.creepEnergy, 0);
    assert.equal(res.linkEnergy, 130);
    assert.equal(res.srcEnergy, 2000);
  });

  it("does not emit bogus dying flush when link is full or miner carries 0", () => {
    const full = makeScenario({ ttl: 1, energy: 30, linkEnergy: 800 });
    runSourceMining(full.sourceNode, full.creep, [full.creep], []);
    assert.isEmpty(full.calls.transfer);

    const empty = makeScenario({ ttl: 1, energy: 0, linkEnergy: 100 });
    runSourceMining(empty.sourceNode, empty.creep, [empty.creep], []);
    assert.isEmpty(empty.calls.transfer);
  });

  it("drains an adjacent container while src.energy > 0 without overflowing carry", () => {
    const s = makeScenario({
      energy: 10,
      srcEnergy: 3000,
      linkEnergy: 0,
      containers: [{ id: "c1", x: 15, y: 13, energy: 1500 }]
    });
    runSourceMining(s.sourceNode, s.creep, [s.creep], []);
    assert.deepEqual(
      s.calls.transfer.map(t => t.id),
      ["lk1"]
    );
    assert.deepEqual(s.calls.withdraw, [{ id: "c1", resourceType: C.RESOURCE_ENERGY, amount: 40 }]);
    assert.deepEqual(s.calls.harvest, ["s1"]);
    const tick1 = s.applyTick();
    assert.equal(tick1.overflow, 0);
    assert.equal(tick1.creepEnergy, 50);
    assert.equal(tick1.linkEnergy, 10);
    assert.equal(tick1.containers[0], 1460);

    s.resetCalls();
    runSourceMining(s.sourceNode, s.creep, [s.creep], []);
    assert.deepEqual(
      s.calls.transfer.map(t => t.id),
      ["lk1"]
    );
    assert.isEmpty(s.calls.withdraw, "free=0 must not attempt withdraw");
    assert.deepEqual(s.calls.harvest, ["s1"]);
    const tick2 = s.applyTick();
    assert.equal(tick2.overflow, 0);
    assert.equal(tick2.creepEnergy, 10);
    assert.equal(tick2.linkEnergy, 60);
    assert.equal(tick2.containers[0], 1460);
  });

  it("caps container withdraw amount to fit partial linkFree and upcoming harvest", () => {
    const s = makeScenario({
      energy: 10,
      srcEnergy: 3000,
      linkEnergy: 795,
      containers: [{ id: "c1", x: 15, y: 13, energy: 500 }]
    });
    runSourceMining(s.sourceNode, s.creep, [s.creep], []);
    assert.deepEqual(
      s.calls.transfer.map(t => t.id),
      ["lk1"]
    );
    assert.deepEqual(s.calls.withdraw, [{ id: "c1", resourceType: C.RESOURCE_ENERGY, amount: 35 }]);
    assert.deepEqual(s.calls.harvest, ["s1"]);
    const res = s.applyTick();
    assert.equal(res.overflow, 0);
    assert.equal(res.linkEnergy, 800);
    assert.equal(res.creepEnergy, 50);
  });

  it("drains a small pile completely while keeping harvest when it fits post-transfer", () => {
    const s = makeScenario({
      energy: 20,
      srcEnergy: 3000,
      linkEnergy: 0,
      piles: [{ id: "p1", x: 16, y: 14, amount: 30 }]
    });
    runSourceMining(s.sourceNode, s.creep, [s.creep], []);
    assert.deepEqual(
      s.calls.transfer.map(t => t.id),
      ["lk1"]
    );
    assert.deepEqual(s.calls.pickup, ["p1"]);
    assert.deepEqual(s.calls.harvest, ["s1"]);
    const res = s.applyTick();
    assert.equal(res.overflow, 0);
    assert.equal(res.piles[0], 0);
    assert.equal(res.creepEnergy, 40);
    assert.equal(res.linkEnergy, 20);
  });

  it("keeps harvesting on a large same-tile pile while pausing harvest on a large off-tile pile", () => {
    const same = makeScenario({
      energy: 10,
      srcEnergy: 3000,
      linkEnergy: 0,
      piles: [{ id: "p1", x: 15, y: 13, amount: 500 }]
    });
    runSourceMining(same.sourceNode, same.creep, [same.creep], []);
    assert.deepEqual(
      same.calls.transfer.map(t => t.id),
      ["lk1"]
    );
    assert.deepEqual(same.calls.pickup, ["p1"]);
    assert.deepEqual(same.calls.harvest, ["s1"], "same-tile overflow merges back into the pile with zero regen waste");

    const adj = makeScenario({
      energy: 10,
      srcEnergy: 3000,
      linkEnergy: 0,
      piles: [{ id: "p2", x: 15, y: 14, amount: 500 }]
    });
    runSourceMining(adj.sourceNode, adj.creep, [adj.creep], []);
    assert.deepEqual(
      adj.calls.transfer.map(t => t.id),
      ["lk1"]
    );
    assert.deepEqual(adj.calls.pickup, ["p2"]);
    assert.isEmpty(adj.calls.harvest, "off-tile large pile must skip harvest to avoid spawning a second pile");
    const adjRes = adj.applyTick();
    assert.equal(adjRes.overflow, 0);
    assert.equal(adjRes.piles[0], 450);
    assert.equal(adjRes.creepEnergy, 50);

    const tiny = makeScenario({
      energy: 35,
      srcEnergy: 3000,
      linkEnergy: 799,
      piles: [{ id: "p3", x: 15, y: 14, amount: 10 }]
    });
    runSourceMining(tiny.sourceNode, tiny.creep, [tiny.creep], []);
    assert.isEmpty(tiny.calls.pickup, "must not skip harvest for <= 10e net gain on off-tile pile");
    assert.isEmpty(tiny.calls.transfer, "must not waste transfer when free > harvestRate and drain skipped");
    assert.deepEqual(tiny.calls.harvest, ["s1"]);
  });

  it("does not drain piles or containers when the link is full", () => {
    const s = makeScenario({
      energy: 10,
      srcEnergy: 3000,
      linkEnergy: 800,
      piles: [{ id: "p1", x: 15, y: 13, amount: 50 }],
      containers: [{ id: "c1", x: 15, y: 13, energy: 500 }]
    });
    runSourceMining(s.sourceNode, s.creep, [s.creep], []);
    assert.isEmpty(s.calls.transfer);
    assert.isEmpty(s.calls.pickup);
    assert.isEmpty(s.calls.withdraw);
    assert.deepEqual(s.calls.harvest, ["s1"]);
  });

  it("emits zero extra transfer, withdraw, or pickup intents in clean steady state", () => {
    const s = makeScenario({ energy: 10, srcEnergy: 3000, linkEnergy: 0 });
    runSourceMining(s.sourceNode, s.creep, [s.creep], []);
    assert.isEmpty(s.calls.transfer);
    assert.isEmpty(s.calls.pickup);
    assert.isEmpty(s.calls.withdraw);
    assert.deepEqual(s.calls.harvest, ["s1"]);

    s.resetCalls();
    const nearFull = makeScenario({ energy: 40, srcEnergy: 3000, linkEnergy: 0 });
    runSourceMining(nearFull.sourceNode, nearFull.creep, [nearFull.creep], []);
    assert.deepEqual(
      nearFull.calls.transfer.map(t => t.id),
      ["lk1"]
    );
    assert.isEmpty(nearFull.calls.pickup);
    assert.isEmpty(nearFull.calls.withdraw);
    assert.deepEqual(nearFull.calls.harvest, ["s1"]);
  });

  it("still drains < 11e pile or container when src.energy === 0", () => {
    const withPile = makeScenario({
      energy: 10,
      srcEnergy: 0,
      linkEnergy: 0,
      piles: [{ id: "p1", x: 15, y: 14, amount: 7 }]
    });
    runSourceMining(withPile.sourceNode, withPile.creep, [withPile.creep], []);
    assert.deepEqual(
      withPile.calls.transfer.map(t => t.id),
      ["lk1"]
    );
    assert.deepEqual(withPile.calls.pickup, ["p1"]);
    assert.isEmpty(withPile.calls.harvest);

    const withCont = makeScenario({
      energy: 10,
      srcEnergy: 0,
      linkEnergy: 0,
      containers: [{ id: "c1", x: 15, y: 14, energy: 8 }]
    });
    runSourceMining(withCont.sourceNode, withCont.creep, [withCont.creep], []);
    assert.deepEqual(
      withCont.calls.transfer.map(t => t.id),
      ["lk1"]
    );
    assert.deepEqual(withCont.calls.withdraw, [{ id: "c1", resourceType: C.RESOURCE_ENERGY, amount: 8 }]);
    assert.isEmpty(withCont.calls.harvest);
  });
});

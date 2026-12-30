/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { linkOp } from "../../src/ops/defs/link";
import { runHubKeeper, runLink, runTeller } from "../../src/ops/ops";
import { makeOp, prepareOp } from "../../src/ops/kinds";
import { NodeGraph, WorldNode } from "../../src/ops/types";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");
const { OK, RESOURCE_ENERGY, STRUCTURE_EXTENSION, STRUCTURE_STORAGE } = constants;

function makeStore(energy: number, cap: number): any {
  const s: any = {
    [RESOURCE_ENERGY]: energy,
    getCapacity: () => cap,
    getFreeCapacity: () => Math.max(0, cap - s[RESOURCE_ENERGY])
  };
  return s;
}

function makeLink(id: string, x: number, y: number, energy: number, cooldown = 0, cap = 800): { link: any; sent: number[] } {
  const sent: number[] = [];
  const store = makeStore(energy, cap);
  const link: any = {
    id,
    structureType: "link",
    pos: { x, y, roomName: "W1N1" },
    cooldown,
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

function makeBank(energy: number, x = 25, y = 27): any {
  return {
    id: "bank",
    structureType: STRUCTURE_STORAGE,
    pos: { x, y, roomName: "W1N1" },
    store: makeStore(energy, 1000000)
  };
}

function runTellerTick(opts: {
  carried?: number;
  carryCap?: number;
  linkEnergy?: number;
  cooldown?: number;
  ctrlEnergy?: number;
  bankEnergy?: number;
  linkInflowEt?: number;
  linkFed?: boolean;
  filler?: boolean;
  reserve?: number;
  extFree?: number;
  saving?: boolean;
}): string[] {
  const link = makeLink("sl", 27, 25, opts.linkEnergy ?? 0, opts.cooldown ?? 0).link;
  const bank = makeBank(opts.bankEnergy ?? 50000);
  const names = new Map<object, string>([
    [link, "link"],
    [bank, "bank"]
  ]);
  const intents: string[] = [];
  const creep = {
    pos: { x: 26, y: 26, roomName: "W1N1" },
    room: { name: "W1N1" },
    memory: { arrived: true },
    store: makeStore(opts.carried ?? 0, opts.carryCap ?? 400),
    ticksToLive: 1000,
    transfer: (t: object) => (intents.push(`transfer ${names.get(t)!}`), OK),
    withdraw: (t: object, _r?: unknown, n?: number) => (
      intents.push(n !== undefined ? `withdraw ${names.get(t)!}:${n}` : `withdraw ${names.get(t)!}:all`),
      OK
    )
  };
  const refills =
    (opts.extFree ?? 0) > 0
      ? [{ id: "ext1", structureType: STRUCTURE_EXTENSION, pos: { x: 20, y: 20, roomName: "W1N1" }, store: makeStore(0, opts.extFree!) }]
      : [];
  const hub = {
    id: "spawn:W1N1",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    link,
    stores: [bank],
    refills,
    linkInflowEt: opts.linkInflowEt ?? 0,
    filler: opts.filler,
    reserve: opts.reserve,
    saving: opts.saving
  };
  const ctrl = {
    id: "ctrl:W1N1",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 10,
    link: makeLink("cl", 25, 10, opts.ctrlEnergy ?? 0).link,
    linkFed: opts.linkFed ?? true
  };
  runTeller(hub as any, ctrl as any, creep as any);
  return intents;
}

function runKeeperTick(opts: {
  carried?: number;
  carryCap?: number;
  linkEnergy?: number;
  cooldown?: number;
  ctrlEnergy?: number;
  bankEnergy?: number;
  linkInflowEt?: number;
  filler?: boolean;
  reserve?: number;
  extFree?: number;
  storeX?: number;
  storeY?: number;
  linkX?: number;
  linkY?: number;
  creepX?: number;
  creepY?: number;
}): string[] {
  const link = makeLink("sl", opts.linkX ?? 27, opts.linkY ?? 25, opts.linkEnergy ?? 0, opts.cooldown ?? 0).link;
  const bank = makeBank(opts.bankEnergy ?? 50000, opts.storeX ?? 25, opts.storeY ?? 27);
  const names = new Map<object, string>([
    [link, "link"],
    [bank, "bank"]
  ]);
  const intents: string[] = [];
  const creep = {
    pos: { x: opts.creepX ?? 26, y: opts.creepY ?? 26, roomName: "W1N1" },
    room: { name: "W1N1" },
    memory: { arrived: true },
    store: makeStore(opts.carried ?? 0, opts.carryCap ?? 400),
    ticksToLive: 1000,
    transfer: (t: object) => (intents.push(`transfer ${names.get(t)!}`), OK),
    withdraw: (t: object) => (intents.push(`withdraw ${names.get(t)!}`), OK),
    moveTo: () => (intents.push("move"), OK),
    move: () => (intents.push("move"), OK)
  };
  const refills =
    (opts.extFree ?? 0) > 0
      ? [{ id: "ext1", structureType: STRUCTURE_EXTENSION, pos: { x: 20, y: 20, roomName: "W1N1" }, store: makeStore(0, opts.extFree!) }]
      : [];
  const hub = {
    id: "spawn:W1N1",
    kind: "spawn",
    room: "W1N1",
    x: 25,
    y: 25,
    link,
    stores: [bank],
    refills,
    linkInflowEt: opts.linkInflowEt ?? 0,
    filler: opts.filler,
    reserve: opts.reserve
  };
  const ctrl = {
    id: "ctrl:W1N1",
    kind: "controller",
    room: "W1N1",
    x: 25,
    y: 10,
    link: makeLink("cl", 25, 10, opts.ctrlEnergy ?? 0).link,
    linkFed: true
  };
  runHubKeeper(hub as any, ctrl as any, creep as any);
  return intents;
}

describe("FIX-SPAWNLINK-HALFSHOT", () => {
  let prevGame: any;
  let tick = 7000;

  beforeEach(() => {
    const g = global as any;
    Object.assign(g, constants);
    prevGame = g.Game;
    g.Game = { time: tick++, cpu: { getUsed: () => 0 } };
  });

  afterEach(() => {
    (global as any).Game = prevGame;
  });

  describe("runHubKeeper cooldown pre-load and inbound guard", () => {
    it("pre-loads an empty spawn link during cooldown when no inbound links feed the hub, even if ctrlFree < 400", () => {
      assert.deepEqual(
        runKeeperTick({ linkEnergy: 0, cooldown: 8, ctrlEnergy: 776, linkInflowEt: 0 }),
        ["withdraw bank"]
      );
    });

    it("tops up a partially filled spawn link during cooldown instead of draining it when no inbound links feed the hub", () => {
      assert.deepEqual(
        runKeeperTick({ linkEnergy: 400, cooldown: 8, ctrlEnergy: 776, linkInflowEt: 0 }),
        ["withdraw bank"]
      );
      assert.deepEqual(
        runKeeperTick({ carried: 400, linkEnergy: 400, cooldown: 8, ctrlEnergy: 776, linkInflowEt: 0 }),
        ["transfer link"]
      );
    });

    it("does not pre-fill spawn link during cooldown > 1 when inbound links feed the hub", () => {
      assert.deepEqual(
        runKeeperTick({ linkEnergy: 0, cooldown: 5, ctrlEnergy: 0, linkInflowEt: 20 }),
        []
      );
      assert.deepEqual(
        runKeeperTick({ linkEnergy: 400, cooldown: 5, ctrlEnergy: 0, linkInflowEt: 20 }),
        ["withdraw link"]
      );
    });

    it("pre-loads at cd <= 4 for 400C and keeps cd <= 1 for 800C when inbound links feed the hub", () => {
      assert.deepEqual(
        runKeeperTick({ carryCap: 400, linkEnergy: 0, cooldown: 4, ctrlEnergy: 0, linkInflowEt: 20 }),
        ["withdraw bank"]
      );
      assert.deepEqual(
        runKeeperTick({ carryCap: 400, linkEnergy: 400, cooldown: 4, ctrlEnergy: 0, linkInflowEt: 20 }),
        ["withdraw bank"]
      );
      assert.deepEqual(
        runKeeperTick({ carryCap: 800, linkEnergy: 0, cooldown: 2, ctrlEnergy: 0, linkInflowEt: 20 }),
        []
      );
      assert.deepEqual(
        runKeeperTick({ carryCap: 800, linkEnergy: 0, cooldown: 1, ctrlEnergy: 0, linkInflowEt: 20 }),
        ["withdraw bank"]
      );
    });

    it("still drains spawn link when controller link is full and spawn link is off cooldown", () => {
      assert.deepEqual(
        runKeeperTick({ linkEnergy: 300, cooldown: 0, ctrlEnergy: 800, linkInflowEt: 0 }),
        ["withdraw link"]
      );
    });

    it("still respects filler reserve while pre-loading during cooldown", () => {
      assert.deepEqual(
        runKeeperTick({ linkEnergy: 400, cooldown: 5, ctrlEnergy: 776, filler: true, reserve: 1000, bankEnergy: 1000 }),
        ["withdraw link"]
      );
    });
  });

  describe("runTeller cooldown pre-load and safety guards", () => {
    it("pre-loads spawn link during cooldown when no inbound links feed the hub, even if ctrlFree < 400", () => {
      assert.deepEqual(
        runTellerTick({ linkEnergy: 0, cooldown: 8, ctrlEnergy: 776, linkInflowEt: 0 }),
        ["withdraw bank:all"]
      );
      assert.deepEqual(
        runTellerTick({ carried: 400, linkEnergy: 400, cooldown: 8, ctrlEnergy: 776, linkInflowEt: 0 }),
        ["transfer link"]
      );
    });

    it("never pre-fills spawn link during cooldown > 1 when inbound links feed the hub", () => {
      assert.deepEqual(
        runTellerTick({ linkEnergy: 0, cooldown: 5, ctrlEnergy: 776, linkInflowEt: 20 }),
        []
      );
      assert.deepEqual(
        runTellerTick({ linkEnergy: 400, cooldown: 5, ctrlEnergy: 0, linkInflowEt: 20 }),
        ["withdraw link:all"]
      );
    });

    it("pre-loads at cd <= 4 for 400C and keeps cd <= 1 for 800C when inbound links feed the hub", () => {
      assert.deepEqual(
        runTellerTick({ carryCap: 400, linkEnergy: 0, cooldown: 4, ctrlEnergy: 0, linkInflowEt: 20 }),
        ["withdraw bank:all"]
      );
      assert.deepEqual(
        runTellerTick({ carryCap: 400, linkEnergy: 400, cooldown: 4, ctrlEnergy: 0, linkInflowEt: 20 }),
        ["withdraw bank:all"]
      );
      assert.deepEqual(
        runTellerTick({ carryCap: 800, linkEnergy: 0, cooldown: 2, ctrlEnergy: 0, linkInflowEt: 20 }),
        []
      );
      assert.deepEqual(
        runTellerTick({ carryCap: 800, linkEnergy: 0, cooldown: 1, ctrlEnergy: 0, linkInflowEt: 20 }),
        ["withdraw bank:800"]
      );
    });

    it("preserves TELLER-RESERVE and TELLER-PINGPONG-FIX while pre-loading during cooldown", () => {
      assert.deepEqual(
        runTellerTick({ linkEnergy: 0, cooldown: 5, ctrlEnergy: 776, filler: true, reserve: 1000, bankEnergy: 1000 }),
        []
      );
      assert.deepEqual(
        runTellerTick({ linkEnergy: 0, cooldown: 5, ctrlEnergy: 776, filler: true, reserve: 1000, bankEnergy: 1200 }),
        ["withdraw bank:200"]
      );
      assert.deepEqual(
        runTellerTick({ linkEnergy: 300, cooldown: 5, ctrlEnergy: 776, filler: true, reserve: 1000, bankEnergy: 1000 }),
        []
      );
      assert.deepEqual(
        runTellerTick({ linkEnergy: 300, cooldown: 5, ctrlEnergy: 776, filler: true, reserve: 1000, bankEnergy: 900 }),
        ["withdraw link:all"]
      );
    });

    it("still drains spawn link when controller link is full off cooldown or linkFed is false", () => {
      assert.deepEqual(
        runTellerTick({ linkEnergy: 300, cooldown: 0, ctrlEnergy: 800, linkInflowEt: 0 }),
        ["withdraw link:all"]
      );
      assert.deepEqual(
        runTellerTick({ linkEnergy: 300, cooldown: 5, ctrlEnergy: 0, linkInflowEt: 0, linkFed: false }),
        ["withdraw link:all"]
      );
    });
  });

  describe("linkOp inbound source link accounting and linkCanFire safety", () => {
    it("fires full 800e and 776e shots from spawn link into ctrl link when bank has spare energy", () => {
      const s800 = makeLink("sl800", 27, 25, 800, 0);
      const c0 = makeLink("cl0", 25, 10, 0, 0);
      const r1 = runLink(
        { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, link: s800.link, stores: [makeBank(50000)], linkInflowEt: 0 } as WorldNode,
        { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 25, y: 10, link: c0.link } as WorldNode
      );
      assert.deepEqual(s800.sent, [800]);
      assert.equal(r1.gave[0].amount, 776);

      const s776 = makeLink("sl776", 27, 25, 776, 0);
      const c300 = makeLink("cl300", 25, 10, 300, 0);
      const r2 = runLink(
        { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, link: s776.link, stores: [makeBank(50000)], linkInflowEt: 0 } as WorldNode,
        { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 25, y: 10, link: c300.link } as WorldNode
      );
      assert.deepEqual(s776.sent, [500]);
      assert.equal(r2.gave[0].amount, 500 - Math.ceil(500 * 0.03));
    });

    it("still fires a 400e shot from spawn link when bank has no spare energy above reserve or when inbound links exist", () => {
      const sEmpty = makeLink("slEmpty", 27, 25, 400, 0);
      const c1 = makeLink("cl1", 25, 10, 0, 0);
      const rEmpty = runLink(
        {
          id: "spawn:W1N1",
          kind: "spawn",
          room: "W1N1",
          x: 25,
          y: 25,
          link: sEmpty.link,
          stores: [makeBank(1000)],
          filler: true,
          reserve: 1000,
          linkInflowEt: 0
        } as WorldNode,
        { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 25, y: 10, link: c1.link } as WorldNode
      );
      assert.deepEqual(sEmpty.sent, [400]);
      assert.equal(rEmpty.gave[0].amount, 388);

      const sInbound = makeLink("slIn", 27, 25, 480, 0);
      const c2 = makeLink("cl2", 25, 10, 300, 0);
      const rInbound = runLink(
        {
          id: "spawn:W1N1",
          kind: "spawn",
          room: "W1N1",
          x: 25,
          y: 25,
          link: sInbound.link,
          stores: [makeBank(50000)],
          linkInflowEt: 20
        } as WorldNode,
        { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 25, y: 10, link: c2.link } as WorldNode
      );
      assert.deepEqual(sInbound.sent, [480]);
      assert.equal(rInbound.gave[0].amount, 480 - Math.ceil(480 * 0.03));
    });

    it("records inbound source->spawn links in spawnNode.linkInflowEt without changing source->ctrl linkInflowEt", () => {
      const src = { id: "src:1", kind: "source", room: "W1N1", x: 10, y: 10, link: makeLink("lsrc", 10, 10, 800).link } as WorldNode;
      const spawn = { id: "spawn:W1N1", kind: "spawn", room: "W1N1", x: 25, y: 25, link: makeLink("lhub", 25, 25, 0).link } as WorldNode;
      const ctrl = { id: "ctrl:W1N1", kind: "controller", room: "W1N1", x: 25, y: 10, link: makeLink("lctrl", 25, 10, 0).link } as WorldNode;
      const graph = { nodes: { [src.id]: src, [spawn.id]: spawn, [ctrl.id]: ctrl } } as unknown as NodeGraph;
      const ctx = { graph, sacs: [], onStation: new Map() };

      const toSpawn = makeOp("link", "W1N1", { supply: { good: "energy", at: src.id, rate: 10 }, toNodeId: spawn.id, range: 15 }, { priority: 1, replaceLead: 0 });
      const toCtrl = makeOp("link", "W1N1", { supply: { good: "energy", at: src.id, rate: 10 }, toNodeId: ctrl.id, range: 15 }, { priority: 1, replaceLead: 0 });
      assert.strictEqual(linkOp.id(toSpawn.inputs, "W1N1"), "link:src:1->spawn:W1N1");
      prepareOp(toSpawn, ctx);
      prepareOp(toCtrl, ctx);

      assert.isAbove(spawn.linkInflowEt ?? 0, 0);
      assert.isUndefined(ctrl.linkInflowEt);
    });
  });
});

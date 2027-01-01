import { assert } from "chai";
import {
  linkExpectingShot,
  linkOp,
  noteIncomingLinkShot as defNoteIncomingLinkShot,
  runLink as defRunLink,
  scoreLink as defScoreLink
} from "../../src/ops/defs/link";
import { runSending as defRunSending, sendOp } from "../../src/ops/defs/send";
import {
  INTENT_CPU as SHARED_INTENT_CPU,
  RELAY_SHOT_MIN,
  boostOf as sharedBoostOf,
  haulPath,
  range
} from "../../src/ops/defs/shared";
import { STALL as DEF_STALL, runTowers as defRunTowers, towerOp, towerPower as defTowerPower } from "../../src/ops/defs/tower";
import { OP_TYPES, makeOp, prepareOp, runOp, typeOf } from "../../src/ops/kinds";
import {
  INTENT_CPU,
  STALL,
  boostOf,
  noteIncomingLinkShot,
  runLink,
  runSending,
  runTowers,
  scoreLink,
  towerPower
} from "../../src/ops/ops";
import type { NodeGraph, WorldNode } from "../../src/ops/types";
import { MEND_EVERY, towerMend } from "../../src/ops/upkeep";

Object.assign(global, require("@screeps/common/lib/constants"));

function withGame(fakeGame: any, fn: () => void): void {
  const prev = (global as any).Game;
  (global as any).Game = fakeGame;
  try {
    fn();
  } finally {
    if (prev === undefined) delete (global as any).Game;
    else (global as any).Game = prev;
  }
}

function makeLink(id: string, energy: number, cooldown = 0, cap = 800): StructureLink {
  return {
    id,
    cooldown,
    store: {
      [RESOURCE_ENERGY]: energy,
      getCapacity: () => cap,
      getFreeCapacity: () => cap - energy
    },
    transferEnergy: () => OK
  } as unknown as StructureLink;
}

function makeCreep(
  id: string,
  x: number,
  y: number,
  opts: {
    hits?: number;
    hitsMax?: number;
    owner?: string;
    heal?: number;
    attack?: number;
    tough?: number;
    toughBoost?: string;
    healBoost?: string;
  } = {}
): Creep {
  const body: BodyPartDefinition[] = [];
  for (let i = 0; i < (opts.tough ?? 0); i++) {
    body.push({ type: TOUGH, hits: 100, ...(opts.toughBoost ? { boost: opts.toughBoost } : {}) });
  }
  for (let i = 0; i < (opts.attack ?? 0); i++) body.push({ type: ATTACK, hits: 100 });
  for (let i = 0; i < (opts.heal ?? 0); i++) {
    body.push({ type: HEAL, hits: 100, ...(opts.healBoost ? { boost: opts.healBoost } : {}) });
  }
  const max = opts.hitsMax ?? Math.max(100, body.length * 100);
  return {
    id,
    pos: { x, y, roomName: "W0N0" },
    body,
    hits: opts.hits ?? max,
    hitsMax: max,
    owner: { username: opts.owner ?? "Invader" },
    getActiveBodyparts: (part: BodyPartConstant) => body.filter(p => p.type === part && p.hits > 0).length
  } as unknown as Creep;
}

describe("op-defs slice 2 (send, link & tower vertical slices)", () => {
  it("keeps OP_TYPES descriptors, traits, shared helpers, and public re-exports identical", () => {
    assert.strictEqual(OP_TYPES.send, sendOp);
    assert.strictEqual(OP_TYPES.link, linkOp);
    assert.strictEqual(OP_TYPES.tower, towerOp);
    assert.strictEqual(typeOf("send"), sendOp);
    assert.strictEqual(typeOf("link"), linkOp);
    assert.strictEqual(typeOf("tower"), towerOp);

    assert.strictEqual(INTENT_CPU, SHARED_INTENT_CPU);
    assert.strictEqual(INTENT_CPU, 0.2);
    assert.strictEqual(RELAY_SHOT_MIN, 600);
    assert.strictEqual(boostOf, sharedBoostOf);
    assert.strictEqual(runSending, defRunSending);
    assert.strictEqual(scoreLink, defScoreLink);
    assert.strictEqual(noteIncomingLinkShot, defNoteIncomingLinkShot);
    assert.strictEqual(runLink, defRunLink);
    assert.strictEqual(STALL, DEF_STALL);
    assert.strictEqual(STALL, 12);
    assert.strictEqual(towerPower, defTowerPower);
    assert.strictEqual(runTowers, defRunTowers);

    assert.strictEqual(sendOp.actor, "structure");
    assert.strictEqual(linkOp.actor, "structure");
    assert.strictEqual(towerOp.actor, "structure");
    assert.deepEqual(sendOp.traits, { domain: "logistics", boundary: true });
    assert.deepEqual(linkOp.traits, { domain: "logistics" });
    assert.deepEqual(towerOp.traits, { domain: "defense" });

    assert.strictEqual(range(1, 5, 4, 1), 4);
    assert.strictEqual(haulPath({ supply: { at: "a" }, toNodeId: "b" }), "a->b");
    assert.deepEqual(boostOf({ type: WORK, hits: 100, boost: "GH" } as BodyPartDefinition), { upgradeController: 1.5 });
  });

  it("scores, constructs, and runs send ops with exact guards", () => {
    const req = { terminalNodeId: "term:W0N0", toRoom: "W1N0", amount: 1000, cost: 250, range: 1 };
    assert.strictEqual(sendOp.id(req, "W0N0"), "send:W1N0");
    assert.deepEqual(sendOp.score(req), {
      gives: [{ good: "energy", at: "W1N0", rate: 1000 / TERMINAL_COOLDOWN }],
      takes: [{ good: "energy", at: "term:W0N0", rate: 1250 / TERMINAL_COOLDOWN }],
      energyEt: 250 / TERMINAL_COOLDOWN,
      spawnPartsEt: 0,
      cpuPerBody: INTENT_CPU / TERMINAL_COOLDOWN
    });

    const op = makeOp("send", "W0N0", req, { priority: 1, replaceLead: 0 });
    assert.strictEqual(op.id, "send:W1N0");
    assert.deepEqual(op.score, sendOp.score(req));

    let clock = 5;
    const sent: [string, number, string][] = [];
    const makeDesk = (energy: number, cooldown = 0): WorldNode =>
      ({
        id: "term:W0N0",
        kind: "terminal",
        room: "W0N0",
        x: 25,
        y: 25,
        terminal: {
          cooldown,
          store: { [RESOURCE_ENERGY]: energy },
          send: (res: string, amt: number, dest: string) => {
            sent.push([res, amt, dest]);
            return OK;
          }
        }
      } as unknown as WorldNode);

    withGame({ time: 100, cpu: { getUsed: () => ++clock } }, () => {
      assert.isNull(runSending({ id: "term:W0N0", kind: "terminal", room: "W0N0", x: 0, y: 0 } as WorldNode, req));
      assert.isNull(runOp(op, { graph: { nodes: {} } as unknown as NodeGraph, sacs: [], onStation: new Map() }));

      const cdReport = runSending(makeDesk(2000, 1), req);
      assert.deepEqual(cdReport?.gave, [{ good: "energy", at: "W1N0", amount: 0 }]);
      assert.lengthOf(sent, 0);

      const shortReport = runSending(makeDesk(1249, 0), req);
      assert.deepEqual(shortReport?.gave, [{ good: "energy", at: "W1N0", amount: 0 }]);
      assert.lengthOf(sent, 0);

      const zeroReport = runSending(makeDesk(2000, 0), { ...req, amount: 0 });
      assert.deepEqual(zeroReport?.gave, [{ good: "energy", at: "W1N0", amount: 0 }]);
      assert.lengthOf(sent, 0);

      const okReport = runOp(op, {
        graph: { nodes: { "term:W0N0": makeDesk(1250, 0) } } as unknown as NodeGraph,
        sacs: [],
        onStation: new Map()
      });
      assert.deepEqual(sent, [[RESOURCE_ENERGY, 1000, "W1N0"]]);
      assert.deepEqual(okReport?.gave, [{ good: "energy", at: "W1N0", amount: 1000 }]);
      assert.strictEqual(okReport?.cpu, 1);
    });
  });

  it("scores, prepares, and runs link ops with pending inflow and shot tracking", () => {
    const wire = scoreLink(20, 0);
    assert.isTrue(wire.ok);
    assert.closeTo(wire.outputEt, 20 * 0.97, 1e-9);
    assert.closeTo(wire.consumes.energyEt, 20 * 0.03, 1e-9);
    assert.closeTo(wire.consumes.cpuPerTick, INTENT_CPU + 0.01, 1e-9);

    assert.isFalse(scoreLink(0, 10).ok);

    const inputs = {
      supply: { good: "energy" as const, at: "relay:1", rate: 10 },
      toNodeId: "ctrl:W0N0",
      range: 10
    };
    const expectedWire = scoreLink(10, 10);
    assert.strictEqual(linkOp.id(inputs, "W0N0"), "link:relay:1->ctrl:W0N0");
    assert.deepEqual(linkOp.score(inputs), {
      gives: [{ good: "energy", at: "ctrl:W0N0", rate: expectedWire.outputEt }],
      takes: [{ good: "energy", at: "relay:1", rate: expectedWire.outputEt + expectedWire.consumes.energyEt }],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: expectedWire.consumes.cpuPerTick
    });

    const op = makeOp("link", "W0N0", inputs, { priority: 1, replaceLead: 0 });
    assert.strictEqual(op.id, "link:relay:1->ctrl:W0N0");
    assert.deepEqual(op.score, linkOp.score(inputs));

    let clock = 20;
    const transfers: [string, number][] = [];
    const fromLink = makeLink("L_FROM", 800, 0);
    fromLink.transferEnergy = (to: StructureLink, amt: number) => {
      transfers.push([to.id, amt]);
      return OK;
    };
    const toLink = makeLink("L_TO", 0, 0);
    const fromNode = { id: "relay:1", kind: "relay", room: "W0N0", x: 10, y: 10, link: fromLink } as WorldNode;
    const spawnNode = { id: "spawn:W0N0", kind: "spawn", room: "W0N0", x: 15, y: 15, link: fromLink } as WorldNode;
    const toNode = { id: "ctrl:W0N0", kind: "controller", room: "W0N0", x: 20, y: 20, link: toLink } as WorldNode;

    withGame({ time: 500, cpu: { getUsed: () => ++clock } }, () => {
      const ctx = {
        graph: { nodes: { "relay:1": fromNode, "ctrl:W0N0": toNode } } as unknown as NodeGraph,
        sacs: [],
        onStation: new Map()
      };
      prepareOp(op, ctx);
      assert.isTrue(toNode.linkWired);
      assert.closeTo(toNode.linkInflowEt ?? 0, expectedWire.outputEt, 1e-9);
      assert.isTrue(linkExpectingShot(toLink));

      const savingReport = runOp(op, {
        graph: { nodes: { "relay:1": { ...fromNode, saving: true }, "ctrl:W0N0": toNode } } as unknown as NodeGraph,
        sacs: [],
        onStation: new Map()
      });
      assert.isNull(savingReport);

      const first = runOp(op, ctx);
      assert.deepEqual(transfers, [["L_TO", 800]]);
      assert.deepEqual(first?.gave, [{ good: "energy", at: "ctrl:W0N0", amount: 776 }]);
      assert.strictEqual(first?.cpu, 1);

      const secondSameTick = runLink(fromNode, toNode);
      assert.deepEqual(secondSameTick.gave, [{ good: "energy", at: "ctrl:W0N0", amount: 0 }]);
      assert.lengthOf(transfers, 1);
    });

    withGame({ time: 501, cpu: { getUsed: () => ++clock } }, () => {
      assert.isFalse(linkExpectingShot(toLink));
      const spawnOp = makeOp(
        "link",
        "W0N0",
        { supply: { good: "energy", at: "spawn:W0N0", rate: 10 }, toNodeId: "ctrl:W0N0", range: 10 },
        { priority: 1, replaceLead: 0 }
      );
      const ctrlReset = { id: "ctrl:W0N0", kind: "controller", room: "W0N0", x: 20, y: 20, link: toLink } as WorldNode;
      prepareOp(spawnOp, {
        graph: { nodes: { "spawn:W0N0": spawnNode, "ctrl:W0N0": ctrlReset } } as unknown as NodeGraph,
        sacs: [],
        onStation: new Map()
      });
      assert.isTrue(ctrlReset.linkFed);
      assert.isTrue(linkExpectingShot(toLink));
    });
  });

  it("scores, constructs, and runs tower ops across peace, focus, split, scan, and invader give-up", () => {
    assert.strictEqual(towerPower(5), TOWER_POWER_ATTACK);
    assert.strictEqual(towerPower(20), TOWER_POWER_ATTACK * (1 - TOWER_FALLOFF));
    assert.strictEqual(towerPower(50), towerPower(20));

    const peace = { room: "W0N0", count: 2, raided: false, decay: 100 };
    assert.strictEqual(towerOp.id(peace, "W0N0"), "tower:W0N0");
    assert.deepEqual(towerOp.score(peace), {
      gives: [
        { good: "damage", at: "W0N0", rate: 0 },
        { good: "upkeep", at: "W0N0", rate: Math.min(100, towerMend(0) / MEND_EVERY) / REPAIR_POWER }
      ],
      takes: [],
      energyEt: 0,
      spawnPartsEt: 0,
      cpuPerBody: (INTENT_CPU * 100) / towerMend(0)
    });

    const raided = { room: "W0N0", count: 3, raided: true, decay: 100 };
    assert.deepEqual(towerOp.score(raided).gives, [
      { good: "damage", at: "W0N0", rate: 3 * towerPower(50) },
      { good: "upkeep", at: "W0N0", rate: 0 }
    ]);

    const op = makeOp("tower", "W0N0", raided, { priority: 1, replaceLead: 0 });
    assert.strictEqual(op.id, "tower:W0N0");
    assert.deepEqual(op.score, towerOp.score(raided));

    let clock = 30;
    const makeTower = (id: string, x: number, y: number, energy: number, shots: string[]) =>
      ({
        id,
        pos: { x, y, roomName: "W0N0" },
        store: { [RESOURCE_ENERGY]: energy },
        attack: (target: Creep) => {
          shots.push(`${id}->${target.id}`);
          return OK;
        },
        repair: (target: Structure) => {
          shots.push(`${id}:fix:${target.id}`);
          return OK;
        }
      } as unknown as StructureTower);

    withGame({ time: 50, cpu: { getUsed: () => ++clock } }, () => {
      const shots: string[] = [];
      const road = { id: "r1", pos: { x: 25, y: 25, roomName: "W0N0" }, hits: 2000, hitsMax: 5000 } as StructureRoad;
      const peaceful = runTowers("W0N0", [makeTower("t1", 25, 26, TOWER_CAPACITY, shots)], [], [road]);
      assert.deepEqual(shots, ["t1:fix:r1"]);
      assert.deepEqual(peaceful.gave, [
        { good: "damage", at: "W0N0", amount: 0 },
        { good: "upkeep", at: "W0N0", amount: towerMend(1) / REPAIR_POWER }
      ]);

      shots.length = 0;
      const raider = makeCreep("h1", 25, 30, { attack: 1 });
      const focused = runOp(op, {
        graph: {
          towers: [makeTower("t1", 25, 26, 100, shots), makeTower("t2", 25, 27, 0, shots)],
          hostiles: { W0N0: [raider] }
        } as unknown as NodeGraph,
        sacs: [],
        onStation: new Map()
      });
      assert.deepEqual(shots, ["t1->h1"]);
      assert.deepEqual(focused?.gave, [
        { good: "damage", at: "W0N0", amount: towerPower(4) },
        { good: "upkeep", at: "W0N0", amount: 0 }
      ]);
      assert.strictEqual(focused?.cpu, 1);

      shots.length = 0;
      const loneHealer = makeCreep("invH", 25, 30, { owner: "Invader", heal: 2 });
      const skipped = runTowers("W0N0", [makeTower("t1", 25, 26, 100, shots)], [loneHealer]);
      assert.lengthOf(shots, 0);
      assert.deepEqual(skipped.gave, [
        { good: "damage", at: "W0N0", amount: 0 },
        { good: "upkeep", at: "W0N0", amount: 0 }
      ]);

      shots.length = 0;
      const a = makeCreep("a", 45, 45, { owner: "Foe", heal: 20, hits: 1900, hitsMax: 2000 });
      const b = makeCreep("b", 45, 46, { owner: "Foe", attack: 5, hits: 500, hitsMax: 500 });
      runTowers("W0N0_SPLIT", [makeTower("t1", 5, 5, 100, shots)], [a, b]);
      assert.deepEqual(shots, ["t1->b"]);
    });

    const scanShots: string[] = [];
    const scanTowers = [makeTower("t1", 5, 5, 100, scanShots), makeTower("t2", 5, 6, 100, scanShots)];
    const h1 = makeCreep("h1", 45, 45, { owner: "Foe", heal: 15, hits: 1400, hitsMax: 1500 });
    const h2 = makeCreep("h2", 45, 46, { owner: "Foe", heal: 15, hits: 1450, hitsMax: 1500 });
    withGame({ time: 100, cpu: { getUsed: () => ++clock } }, () => {
      runTowers("W0N0_SCAN", scanTowers, [h1, h2]);
      assert.deepEqual(scanShots, ["t1->h1", "t2->h2"]);
    });
  });
});

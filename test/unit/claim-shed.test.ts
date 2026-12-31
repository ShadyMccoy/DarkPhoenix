import { assert } from "chai";
import { CLAIMER_COST, Land, shedColony } from "../../src/ops/colonies";
import { OP_TYPES } from "../../src/ops/kinds";

const makeLand = (room: string, sources: number, owned: boolean): Land => ({
  room,
  controllerNodeId: `ctrl:${room}`,
  sources,
  owned
});

describe("CLAIM-SHED (shedColony)", () => {
  const homes = [{ room: "W1N1", budget: CLAIMER_COST }];
  const dists: Record<string, number> = {
    W2N1: 120,
    W0N1: 40,
    W1N2: 35,
    W3N1: 115
  };
  const walk = (_home: string, land: Land): number | null => dists[land.room] ?? null;

  it("returns null when a spare GCL slot is open", () => {
    const lands = [makeLand("W2N1", 2, true), makeLand("W1N2", 2, false)];
    assert.isNull(shedColony(homes, lands, 1, walk, new Set()));
  });

  it("returns null when no home can afford a claimer", () => {
    const lands = [makeLand("W2N1", 2, true), makeLand("W1N2", 2, false)];
    assert.isNull(shedColony([{ room: "W1N1", budget: CLAIMER_COST - 50 }], lands, 0, walk, new Set()));
  });

  it("returns null when the best open room does not clear switching hysteresis", () => {
    const lands = [makeLand("W2N1", 2, true), makeLand("W3N1", 2, false)];
    assert.isNull(shedColony(homes, lands, 0, walk, new Set()));
  });

  it("never sheds a spawnless owned room that is blocked (spawn site or underway)", () => {
    const lands = [makeLand("W2N1", 2, true), makeLand("W1N2", 2, false)];
    assert.isNull(shedColony(homes, lands, 0, walk, new Set(["W2N1"])));
  });

  it("sheds the worst spawnless owned room when slots===0 and a better open room clears hysteresis", () => {
    const lands = [makeLand("W0N1", 2, true), makeLand("W2N1", 2, true), makeLand("W1N2", 2, false)];
    const res = shedColony(homes, lands, 0, walk, new Set());
    assert.deepEqual(res, {
      home: "W1N1",
      room: "W2N1",
      controllerNodeId: "ctrl:W2N1",
      target: makeLand("W1N2", 2, false)
    });
  });

  it("sheds a 1-source spawnless room for a nearby 2-source room", () => {
    const lands = [makeLand("W0N1", 1, true), makeLand("W1N2", 2, false)];
    const res = shedColony(homes, lands, 0, walk, new Set());
    assert.deepEqual(res, {
      home: "W1N1",
      room: "W0N1",
      controllerNodeId: "ctrl:W0N1",
      target: makeLand("W1N2", 2, false)
    });
  });

  it("falls back to sources in shedColony when owned and open rooms mix ranked and unranked entries", () => {
    const ownedUnranked = { ...makeLand("W0N1", 2, true) };
    const openRanked = { ...makeLand("W1N2", 2, false), rank: 40 };
    assert.isNull(shedColony(homes, [ownedUnranked, openRanked], 0, walk, new Set()));

    const ownedRanked = { ...makeLand("W0N1", 2, true), rank: 40 };
    const openUnranked = { ...makeLand("W1N2", 2, false) };
    assert.isNull(shedColony(homes, [ownedRanked, openUnranked], 0, walk, new Set()));
  });

  it("sheds a ranked 1-source spawnless room for a higher-ranked 2-source open room even when remote-mining baseline compresses rank ratio below SHED_HYSTERESIS", () => {
    const ownedOneSrc = { ...makeLand("W2N0", 1, true), rank: 41.03 };
    const openTwoSrc = { ...makeLand("W1N2", 2, false), rank: 46.46 };
    const walks: Record<string, number> = { W2N0: 72, W1N2: 61 };
    const res = shedColony(homes, [ownedOneSrc, openTwoSrc], 0, (_h, l) => walks[l.room] ?? null, new Set());
    assert.deepEqual(res, {
      home: "W1N1",
      room: "W2N0",
      controllerNodeId: "ctrl:W2N0",
      target: openTwoSrc
    });
  });

  it("clears Memory.opsWorld[controllerNodeId].owned = false when unclaim succeeds", () => {
    const g = global as Record<string, unknown>;
    const saved = { Game: g.Game, Memory: g.Memory, OK: g.OK };
    let unclaimed = false;
    g.OK = 0;
    g.Memory = { opsWorld: { "ctrl:W2N1": { id: "ctrl:W2N1", kind: "controller", room: "W2N1", owned: true } } };
    g.Game = {
      rooms: {
        W2N1: {
          controller: {
            my: true,
            unclaim: () => {
              unclaimed = true;
              return 0;
            }
          }
        }
      }
    };
    try {
      const res = OP_TYPES.unclaim.run({} as never, { controllerNodeId: "ctrl:W2N1", room: "W2N1" });
      assert.isTrue(unclaimed);
      assert.isNotNull(res);
      assert.isFalse((g.Memory as { opsWorld: Record<string, { owned: boolean }> }).opsWorld["ctrl:W2N1"].owned);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    }
  });

  it("holds a swap unclaim until a live claimer is adjacent to an unreserved target controller", () => {
    const g = global as Record<string, unknown>;
    const saved = { Game: g.Game, Memory: g.Memory, OK: g.OK, CLAIM: g.CLAIM };
    let unclaimed = false;
    g.OK = 0;
    g.CLAIM = "claim";
    g.Memory = { opsWorld: { "ctrl:W2N1": { id: "ctrl:W2N1", kind: "controller", room: "W2N1", owned: true } } };
    const targetCtrl: Record<string, unknown> = { id: "t1", my: false };
    const setGame = (creeps: Record<string, unknown>) => {
      g.Game = {
        spawns: { S1: { owner: { username: "me" } } },
        creeps,
        rooms: {
          W2N1: {
            controller: {
              my: true,
              unclaim: () => {
                unclaimed = true;
                return 0;
              }
            }
          },
          W1N2: { controller: targetCtrl }
        }
      };
    };
    const mkClaimer = (range: number, ttl = 100, parts = 1, job = "claim:ctrl:W1N2", room = "W1N2") => ({
      my: true,
      room: { name: room },
      ticksToLive: ttl,
      memory: { job },
      getActiveBodyparts: (t: string) => (t === "claim" ? parts : 0),
      pos: { getRangeTo: () => range }
    });
    const input = {
      controllerNodeId: "ctrl:W2N1",
      room: "W2N1",
      targetRoom: "W1N2",
      targetControllerNodeId: "ctrl:W1N2"
    };
    try {
      setGame({});
      assert.isNull(OP_TYPES.unclaim.run({} as never, input));
      assert.isFalse(unclaimed, "does not unclaim with no claimer");

      setGame({ c1: mkClaimer(2) });
      assert.isNull(OP_TYPES.unclaim.run({} as never, input));
      assert.isFalse(unclaimed, "does not unclaim when claimer is at range 2");

      setGame({ c1: mkClaimer(1, 1) });
      assert.isNull(OP_TYPES.unclaim.run({} as never, input));
      assert.isFalse(unclaimed, "does not unclaim when claimer is about to die");

      targetCtrl.reservation = { username: "Invader", ticksToEnd: 500 };
      setGame({ c1: mkClaimer(1, 100) });
      assert.isNull(OP_TYPES.unclaim.run({} as never, input));
      assert.isFalse(unclaimed, "does not unclaim while target is reserved by Invader");

      delete targetCtrl.reservation;
      setGame({ c1: mkClaimer(1, 100) });
      assert.isNotNull(OP_TYPES.unclaim.run({} as never, input));
      assert.isTrue(unclaimed, "unclaims once claimer is adjacent to unreserved target");
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    }
  });
});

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
    assert.deepEqual(res, { home: "W1N1", room: "W2N1", controllerNodeId: "ctrl:W2N1" });
  });

  it("sheds a 1-source spawnless room for a nearby 2-source room", () => {
    const lands = [makeLand("W0N1", 1, true), makeLand("W1N2", 2, false)];
    const res = shedColony(homes, lands, 0, walk, new Set());
    assert.deepEqual(res, { home: "W1N1", room: "W0N1", controllerNodeId: "ctrl:W0N1" });
  });

  it("falls back to sources in shedColony when owned and open rooms mix ranked and unranked entries", () => {
    const ownedUnranked = { ...makeLand("W0N1", 2, true) };
    const openRanked = { ...makeLand("W1N2", 2, false), rank: 40 };
    assert.isNull(shedColony(homes, [ownedUnranked, openRanked], 0, walk, new Set()));

    const ownedRanked = { ...makeLand("W0N1", 2, true), rank: 40 };
    const openUnranked = { ...makeLand("W1N2", 2, false) };
    assert.isNull(shedColony(homes, [ownedRanked, openUnranked], 0, walk, new Set()));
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
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { readRaid } from "../../src/ops/nodes";
import { guardCrew } from "../../src/sizing";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

const g = global as any;

const makePart = (type: string, hits = 100, boost?: string): any => ({
  type,
  hits,
  ...(boost ? { boost } : {})
});

const makeCreep = (
  body: any[],
  { hits, ttl = 1000, owner = "Invader" }: { hits?: number; ttl?: number; owner?: string } = {}
): any => ({
  hits: hits ?? body.reduce((n, p) => n + p.hits, 0),
  ticksToLive: ttl,
  owner: { username: owner },
  body,
  getActiveBodyparts: (part: string) => body.filter(b => b.type === part && b.hits > 0).length
});

describe("readRaid boosts", () => {
  const saved: Record<string, any> = {};
  const keys = [
    "Game",
    "ATTACK",
    "RANGED_ATTACK",
    "HEAL",
    "TOUGH",
    "MOVE",
    "WORK",
    "RANGED_ATTACK_POWER",
    "HEAL_POWER",
    "CREEP_LIFE_TIME",
    "BOOSTS"
  ];

  before(() => {
    for (const k of keys) saved[k] = g[k];
    for (const k of keys) if (k !== "Game") g[k] = constants[k];
  });

  beforeEach(() => {
    g.Game = { ...(saved.Game ?? {}), time: 500 };
    g.BOOSTS = constants.BOOSTS;
  });

  after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  it("keeps unboosted raid values identical", () => {
    const ranged = makeCreep([
      makePart("tough"),
      makePart("tough"),
      makePart("ranged_attack"),
      makePart("ranged_attack"),
      makePart("ranged_attack"),
      makePart("move")
    ]);
    const healer = makeCreep([makePart("heal"), makePart("heal"), makePart("move")], { ttl: 1200 });
    const raid = readRaid([ranged, healer]);
    assert.deepEqual(raid, {
      until: 500 + 1200,
      hits: 900,
      shots: 30,
      heal: 24,
      npc: true
    });
  });

  it("returns undefined when no hostiles are armed", () => {
    assert.isUndefined(readRaid([makeCreep([makePart("tough", 100, "XGHO2"), makePart("move")])]));
  });

  it("scales shots by RANGED_ATTACK boost multipliers", () => {
    for (const [boost, mult] of [
      ["KO", 2],
      ["KHO2", 3],
      ["XKHO2", 4]
    ] as const) {
      const creep = makeCreep([
        makePart("ranged_attack", 100, boost),
        makePart("ranged_attack", 100),
        makePart("move")
      ]);
      const raid = readRaid([creep])!;
      assert.equal(raid.shots, 10 * mult + 10, `boost ${boost}`);
    }
  });

  it("scales heal by HEAL boost multipliers", () => {
    for (const [boost, mult] of [
      ["LO", 2],
      ["LHO2", 3],
      ["XLHO2", 4]
    ] as const) {
      const creep = makeCreep([
        makePart("heal", 100, boost),
        makePart("heal", 100, boost),
        makePart("move")
      ]);
      const raid = readRaid([creep])!;
      assert.equal(raid.heal, 2 * 12 * mult, `boost ${boost}`);
    }
  });

  it("scales effective hits by TOUGH damage reduction boosts", () => {
    for (const [boost, damage] of [
      ["GO", 0.7],
      ["GHO2", 0.5],
      ["XGHO2", 0.3]
    ] as const) {
      const creep = makeCreep([
        makePart("tough", 100, boost),
        makePart("tough", 100, boost),
        makePart("ranged_attack"),
        makePart("move")
      ]);
      const raid = readRaid([creep])!;
      assert.closeTo(raid.hits, 200 / damage + 200, 1e-6, `boost ${boost}`);
    }
  });

  it("ignores destroyed boosted parts and scales only remaining tough hits", () => {
    const creep = makeCreep([
      makePart("tough", 0, "XGHO2"),
      makePart("tough", 50, "GHO2"),
      makePart("ranged_attack", 0, "XKHO2"),
      makePart("ranged_attack", 100, "KO"),
      makePart("heal", 0, "XLHO2"),
      makePart("heal", 100, "LO"),
      makePart("move", 100)
    ]);
    const raid = readRaid([creep])!;
    assert.closeTo(raid.hits, 50 / 0.5 + 300, 1e-6);
    assert.equal(raid.shots, 20);
    assert.equal(raid.heal, 24);
  });

  it("treats boosted ATTACK as armed without folding melee damage into ranged shots", () => {
    const creep = makeCreep([
      makePart("tough", 100, "GO"),
      makePart("attack", 100, "XUH2O"),
      makePart("ranged_attack", 100, "KO"),
      makePart("move")
    ]);
    const raid = readRaid([creep])!;
    assert.equal(raid.shots, 20);
    assert.equal(raid.heal, 0);
    assert.closeTo(raid.hits, 100 / 0.7 + 300, 1e-6);
  });

  it("sizes larger guards for boosted invaders than unboosted invaders", () => {
    const unboosted = readRaid([
      makeCreep([
        makePart("tough"),
        makePart("tough"),
        makePart("move"),
        makePart("move"),
        makePart("move"),
        makePart("move"),
        makePart("ranged_attack"),
        makePart("ranged_attack"),
        makePart("ranged_attack"),
        makePart("move")
      ])
    ])!;
    const boosted = readRaid([
      makeCreep([
        makePart("tough", 100, "GO"),
        makePart("tough", 100, "GO"),
        makePart("move"),
        makePart("move"),
        makePart("move"),
        makePart("move"),
        makePart("ranged_attack", 100, "KO"),
        makePart("ranged_attack", 100, "KO"),
        makePart("ranged_attack", 100, "KO"),
        makePart("move")
      ])
    ])!;
    const plainGuard = guardCrew(1300, unboosted, 2)!;
    const boostedGuard = guardCrew(1300, boosted, 2)!;
    assert.isAbove(boostedGuard.body.ranged, plainGuard.body.ranged);
  });

  it("falls back safely when BOOSTS global is missing or boost key is unknown", () => {
    delete g.BOOSTS;
    const missingGlobal = readRaid([
      makeCreep([
        makePart("tough", 100, "GO"),
        makePart("ranged_attack", 100, "KO"),
        makePart("heal", 100, "LO")
      ])
    ])!;
    assert.deepEqual(missingGlobal, {
      until: 1500,
      hits: 300,
      shots: 10,
      heal: 12,
      npc: true
    });

    g.BOOSTS = constants.BOOSTS;
    const unknownBoost = readRaid([
      makeCreep([
        makePart("tough", 100, "FAKE"),
        makePart("ranged_attack", 100, "FAKE"),
        makePart("heal", 100, "FAKE"),
        makePart("work", 100, "ZH")
      ])
    ])!;
    assert.deepEqual(unknownBoost, {
      until: 1500,
      hits: 400,
      shots: 10,
      heal: 12,
      npc: true
    });
  });

  it("falls back to c.hits and getActiveBodyparts when body is omitted", () => {
    const bare: any = {
      hits: 500,
      ticksToLive: 900,
      owner: { username: "foe" },
      body: [],
      getActiveBodyparts: (part: string) => (part === "ranged_attack" ? 2 : part === "heal" ? 1 : 0)
    };
    assert.deepEqual(readRaid([bare]), {
      until: 1400,
      hits: 500,
      shots: 20,
      heal: 12,
      npc: false
    });
  });
});

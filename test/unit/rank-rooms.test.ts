import { assert } from "chai";
import { plan } from "../../src/ops/imagine";
import { limitRooms } from "../../src/ops/paths";
import { Land, catches, rankRooms, tickRoomRanks } from "../../src/ops/roomRank";
import { HIST_SHIP_RANGE } from "../../src/ops/trade";
import { shipShare } from "../../src/ops/worth";

const constants = require("@screeps/common/lib/constants");
Object.assign(global, constants);

const TILE: Record<string, string> = { ".": "0", "#": "1", "~": "2" };
const NAMES = ["W7S25", "W7S26", "W8S25", "W8S26", "W6S25", "W6S26", "W5S25"];

function land(room: string): Land {
  const { terrain, objects } = require(`../fixtures/real-rooms/shard0-${room}.json`);
  const of = (type: string) => objects.filter((o: any) => o.type === type);
  const [mineral] = of("mineral");
  return {
    terrain: terrain.join("").replace(/./g, (c: string) => TILE[c]),
    controller: of("controller")[0],
    sources: of("source").map((s: any, i: number) => ({ id: `${room}-${i}`, x: s.x, y: s.y })),
    lairs: of("keeperLair").length,
    mineral: { x: mineral.x, y: mineral.y, type: mineral.attributes.mineralType, amount: 70000 }
  };
}

const world = (names = NAMES, change: Record<string, Partial<Land>> = {}) =>
  Object.fromEntries(names.map(n => [n, { ...land(n), ...change[n] }]));
const rank = (...args: Parameters<typeof rankRooms>) =>
  Object.fromEntries(rankRooms(...args).map(r => [r.room, r]));

describe("ranking rooms by the plan they would have at level 8", () => {
  const free = rank(world());

  it("ranks the rooms with a controller, best mean first", () => {
    const rows = rankRooms(world());
    assert.sameMembers(rows.map(r => r.room), ["W7S25", "W7S26", "W8S25", "W8S26"]);
    for (const r of rows) assert.closeTo(r.score, (r.alone + r.adds) / 2, 1e-9);
    for (let i = 1; i < rows.length; i++) assert.isAtLeast(rows[i - 1].score, rows[i].score);
  });

  it("adds all it earns when nothing is ours", () => {
    for (const r of Object.values(free)) assert.equal(r.adds, r.alone);
  });

  it("adds less beside a room of ours, and earns as much alone, since that room may be given up", () => {
    const beside = rank(world(NAMES, { W7S26: { owner: "us" } }));
    assert.equal(beside.W7S25.alone, free.W7S25.alone);
    assert.isBelow(beside.W7S25.adds, free.W7S25.adds);
    assert.equal(beside.W7S26.adds, beside.W7S26.alone);
    assert.isTrue(beside.W7S26.ours);
  });

  it("does not count what our rooms already get from its own sources", () => {
    const caught = { "W7S25-0": { by: "W8S26", net: 6 } };
    const mined = rank(world(NAMES, { W8S26: { owner: "us" } }), caught);
    const idle = rank(world(NAMES, { W8S26: { owner: "us" } }));
    assert.closeTo(mined.W7S25.adds, idle.W7S25.adds - 6, 1e-9);
    assert.equal(mined.W7S25.alone, idle.W7S25.alone);
  });

  it("is worth more with a keeper room in reach", () => {
    const without = rank(world(["W7S25", "W7S26", "W8S25", "W8S26"]));
    assert.isAbove(free.W7S25.alone, without.W7S25.alone + 5);
    assert.isNotEmpty(free.W7S25.keepers);
    assert.isEmpty(without.W7S25.keepers);
  });

  it("leaves other players' rooms out, and does not walk through them", () => {
    const theirs = rank(world(NAMES, { W7S26: { owner: "them" } }));
    assert.notProperty(theirs, "W7S26");
    assert.isBelow(theirs.W7S25.alone, free.W7S25.alone);
  });

  it("tells which room of ours could claim it, across a keeper room too", () => {
    const beside = rank(world(["W7S25", "W7S26"], { W7S26: { owner: "us", spawn: { x: 33, y: 30 } } }));
    assert.equal(beside.W7S25.claim?.from, "W7S26");
    assert.isBelow(beside.W7S25.claim!.walk, 100);
    assert.isUndefined(free.W7S25.claim);
    const cut = rank(world(["W7S25", "W8S26"], { W8S26: { owner: "us", spawn: { x: 9, y: 30 } } }));
    assert.isUndefined(cut.W7S25.claim);
  });

  it("reads what each source brings in from the plans, after its crews", () => {
    const spawn = (forId: string, energyEt: number) => ({ kind: "spawn", id: `spawn:${forId}`, inputs: { forId }, score: { energyEt } });
    const ops = [
      spawn("mine:src:a", 0.5),
      { kind: "mine", id: "mine:src:a", inputs: { sourceNodeId: "src:a" }, score: { gives: [{ good: "energy", rate: 10 }] } },
      spawn("haul:src:a->spawn:W1N1", 1.5),
      spawn("fill:spawn:W1N1", 1),
      { kind: "mine", id: "mine:src:b", retiring: true, inputs: { sourceNodeId: "src:b" }, score: { gives: [{ good: "energy", rate: 10 }] } }
    ];
    assert.deepEqual(catches({ W1N1: { ops }, W9N9: { ops } }, ["W1N1"]), { a: { by: "W1N1", net: 8 } });
  });
});

describe("shipping-net mineral worth and reachable keeper-core minerals", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const keys = ["Game", "Memory"];

  beforeEach(() => {
    for (const k of keys) saved[k] = g[k];
    limitRooms([], {});
  });

  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
    limitRooms([], {});
  });

  const hist = (prices: Record<string, number>) => (resource: string) =>
    prices[resource] === undefined ? [] : [{ avgPrice: prices[resource], volume: 500000 }];

  function seedLive(roomData: Record<string, Land>, getHistory?: (r: string) => { avgPrice: number; volume: number }[]) {
    const opsRooms: Record<string, any> = {};
    const opsWorld: Record<string, any> = {};
    for (const [name, data] of Object.entries(roomData)) {
      opsRooms[name] = {
        seen: 1,
        ...(data.lairs ? { guards: Array.from({ length: data.lairs }, (_, i) => ({ x: 10 + i, y: 10 })) } : {}),
        ...(data.mineral ? { mineral: { x: data.mineral.x, y: data.mineral.y, type: data.mineral.type, density: 3 } } : {})
      };
      if (data.controller) {
        opsWorld[`ctrl:${name}`] = {
          id: `ctrl:${name}`,
          kind: "controller",
          room: name,
          x: data.controller.x,
          y: data.controller.y,
          spots: 3,
          owned: false
        };
      }
      data.sources.forEach((s, i) => {
        opsWorld[`src:${s.id}`] = {
          id: `src:${s.id}`,
          kind: "source",
          room: name,
          x: s.x,
          y: s.y,
          spots: 3
        };
      });
    }
    g.Memory = { opsRooms, opsWorld };
    g.Game = {
      time: 1,
      rooms: {},
      creeps: {},
      spawns: {},
      cpu: { bucket: 10000, limit: 50, getUsed: () => 0 },
      ...(getHistory ? { market: { getHistory } } : {}),
      map: {
        describeExits: () => ({}),
        getRoomStatus: () => ({ status: "normal" }),
        getRoomTerrain: (name: string) => {
          const terrain = roomData[name]?.terrain;
          return {
            get: (x: number, y: number) =>
              !terrain || x < 0 || y < 0 || x > 49 || y > 49 ? 1 : Number(terrain[y * 50 + x])
          };
        }
      }
    };
  }

  it("uses shipping-net worth in liveWorld: zeros negative-net U and discounts K relative to H and X", () => {
    const prices = { energy: 140, X: 794, H: 414, O: 299, K: 168, U: 53 };
    const netWorth = (type: string) => Math.max(0, prices[type as keyof typeof prices] / prices.energy - shipShare(HIST_SHIP_RANGE));

    const scoreType = (type: string | null) => {
      const base = land("W7S25");
      const room: Land = { ...base, mineral: type ? { ...base.mineral!, type } : undefined };
      seedLive({ W7S25: room }, hist(prices));
      assert.equal(tickRoomRanks(50, 1), 1);
      return g.Memory.roomRanks.W7S25.mean;
    };

    const none = scoreType(null);
    const uScore = scoreType("U");
    const kScore = scoreType("K");
    const hScore = scoreType("H");
    const xScore = scoreType("X");

    assert.closeTo(uScore, none, 1e-9, "negative-net U at 30 rooms should add zero");
    assert.isAbove(xScore, hScore, "X outranks H");
    assert.isAbove(hScore, kScore, "H outranks discounted K");

    const kNetPlan = plan({ rcl: 8, mineral: { type: "K", amount: 70000, walk: 15, worth: netWorth("K") } });
    const kGrossPlan = plan({ rcl: 8, mineral: { type: "K", amount: 70000, walk: 15, worth: prices.K / prices.energy } });
    const kLiveGain = kScore - none;
    assert.isBelow(kLiveGain, kGrossPlan.ore * 0.6, "K must be valued net of shipping, not gross");
    assert.isAtMost(Math.abs(kLiveGain - kNetPlan.ore), 0.25, "live K gain should match shipping-net plan");
  });

  it("lifts rank when a reachable SK room holds valuable X or H vs U, K, or no keeper mineral", () => {
    const net = (price: number, energy = 140) => Math.max(0, price / energy - shipShare(HIST_SHIP_RANGE));
    const skWorld = (type: string | null, worth?: number) => {
      const base = land("W7S26");
      const sk = land("W6S26");
      return {
        W7S26: { ...base, mineral: undefined },
        W6S26: { ...sk, mineral: type ? { ...sk.mineral!, type, amount: 70000, worth } : undefined }
      };
    };

    const x = rank(skWorld("X", net(794))).W7S26;
    const h = rank(skWorld("H", net(414))).W7S26;
    const o = rank(skWorld("O", net(299))).W7S26;
    const k = rank(skWorld("K", net(66))).W7S26;
    const u = rank(skWorld("U", net(53))).W7S26;
    const none = rank(skWorld(null)).W7S26;

    assert.isNotEmpty(x.keepers);
    assert.isAbove(x.alone, h.alone, "SK X outranks SK H");
    assert.isAbove(h.alone, o.alone, "SK H outranks SK O");
    assert.isAbove(o.alone, u.alone, "SK O outranks SK U");
    assert.isAbove(h.alone, k.alone, "SK H outranks SK K");
    assert.isAbove(x.alone, none.alone, "SK X outranks no SK mineral");
    assert.closeTo(u.alone, none.alone, 1e-9, "worthless SK U adds zero");
    assert.closeTo(k.alone, none.alone, 1e-9, "worthless SK K adds zero");
  });

  it("lifts rank for a reachable keeper-centre room mineral without keepers", () => {
    const net = (price: number, energy = 140) => Math.max(0, price / energy - shipShare(HIST_SHIP_RANGE));
    const ctrWorld = (type: string | null, worth?: number) => {
      const base = land("W7S25");
      const sk = land("W6S25");
      const ctr = land("W5S25");
      return {
        W7S25: { ...base, mineral: undefined },
        W6S25: { ...sk, mineral: undefined },
        W5S25: { ...ctr, lairs: 0, mineral: type ? { ...ctr.mineral!, type, amount: 70000, worth } : undefined }
      };
    };

    const x = rank(ctrWorld("X", net(794))).W7S25;
    const o = rank(ctrWorld("O", net(299))).W7S25;
    const u = rank(ctrWorld("U", net(53))).W7S25;
    const none = rank(ctrWorld(null)).W7S25;

    assert.isAbove(x.alone, o.alone, "centre X outranks centre O");
    assert.isAbove(o.alone, u.alone, "centre O outranks centre U");
    assert.isAbove(o.alone, none.alone, "centre O outranks no centre mineral");
    assert.closeTo(u.alone, none.alone, 1e-9, "worthless centre U adds zero");
  });

  it("includes reachable SK minerals in live tickRoomRanks and falls back cleanly with no market", () => {
    const prices = { energy: 140, X: 794, H: 414, O: 299, K: 66, U: 53 };
    const mkLive = (skType: string | null) => {
      const base = land("W7S25");
      const sk = land("W6S25");
      return {
        W7S25: { ...base, mineral: undefined },
        W6S25: { ...sk, mineral: skType ? { ...sk.mineral!, type: skType } : undefined }
      };
    };

    seedLive(mkLive("X"), hist(prices));
    assert.equal(tickRoomRanks(50, 1), 1);
    const liveX = g.Memory.roomRanks.W7S25.mean;

    seedLive(mkLive("U"), hist(prices));
    assert.equal(tickRoomRanks(50, 1), 1);
    const liveU = g.Memory.roomRanks.W7S25.mean;

    seedLive(mkLive("X"));
    assert.equal(tickRoomRanks(50, 1), 1);
    const noMktX = g.Memory.roomRanks.W7S25.mean;

    seedLive(mkLive(null));
    assert.equal(tickRoomRanks(50, 1), 1);
    const noMktNone = g.Memory.roomRanks.W7S25.mean;

    assert.isAbove(liveX, liveU, "live tickRoomRanks values SK X above SK U");
    assert.closeTo(noMktX, noMktNone, 1e-9, "no-market fallback does not price unmarketed SK minerals");
  });

  it("separates home and remote mineral deposits in imagine() oreNet", () => {
    const combined = plan({
      rcl: 8,
      sources: [10, 20],
      remotes: [{ room: "W94N94", walk: 60, rich: true }, { room: "W94N94", walk: 70, rich: true }],
      dens: { W94N94: { walk: 60, lap: 90 } },
      mineral: { type: "H", amount: 70000, walk: 15, worth: 2.3 },
      remoteMinerals: [{ room: "W94N94", type: "X", amount: 70000, walk: 60, worth: 5.0, guarded: true }]
    });
    const homeOnly = plan({
      rcl: 8,
      sources: [10, 20],
      remotes: [{ room: "W94N94", walk: 60, rich: true }, { room: "W94N94", walk: 70, rich: true }],
      dens: { W94N94: { walk: 60, lap: 90 } },
      mineral: { type: "H", amount: 70000, walk: 15, worth: 2.3 }
    });
    assert.isAbove(combined.ore, homeOnly.ore, "remote X mineral adds ore net on top of home H");
    assert.isAbove(combined.net, homeOnly.net, "remote X mineral lifts total room net");
  });
});

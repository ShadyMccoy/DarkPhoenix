/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { plan } from "../../src/ops/imagine";
import { limitRooms } from "../../src/ops/paths";
import { tickRoomRanks } from "../../src/ops/roomRank";

const constants = require("@screeps/common/lib/constants");

const ROOM = "W7S25";
const PRICES: Record<string, number> = { energy: 143, X: 786, H: 412, O: 299, L: 169, K: 67, U: 53, Z: 23 };
const history = (prices: Record<string, number>) => (resource: string) =>
  prices[resource] === undefined ? [] : [1, 1, 1].map(() => ({ avgPrice: prices[resource] }));

describe("a room's mineral is ranked at its market price", () => {
  const g = global as any;
  const saved: Record<string, any> = {};
  const keys = [...Object.keys(constants), "Game", "Memory"];

  before(() => {
    for (const k of keys) saved[k] = g[k];
    Object.assign(g, constants);
  });

  after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete g[k];
      else g[k] = saved[k];
    }
  });

  beforeEach(() => limitRooms([], {}));

  function rankWith(type: string | null, getHistory?: (resource: string) => { avgPrice: number }[]): number {
    const { terrain, objects } = require(`../fixtures/real-rooms/shard0-${ROOM}.json`);
    const of = (kind: string): any[] => objects.filter((o: any) => o.type === kind);
    const [ctrl] = of("controller");
    const [ore] = of("mineral");
    const tile = (x: number, y: number): number =>
      x < 0 || y < 0 || x > 49 || y > 49 ? 1 : ({ ".": 0, "#": 1, "~": 2 } as any)[terrain[y][x]];
    g.Memory = {
      opsRooms: { [ROOM]: { seen: 1, ...(type ? { mineral: { x: ore.x, y: ore.y, type, density: 3 } } : {}) } },
      opsWorld: {
        "ctrl:c": { id: "ctrl:c", kind: "controller", room: ROOM, x: ctrl.x, y: ctrl.y, spots: 3, owned: false }
      }
    };
    of("source").forEach((s, i) => {
      g.Memory.opsWorld[`src:${i}`] = { id: `src:${i}`, kind: "source", room: ROOM, x: s.x, y: s.y, spots: 3 };
    });
    g.Game = {
      time: 1,
      rooms: {},
      creeps: {},
      spawns: {},
      cpu: { bucket: 10000, limit: 50, getUsed: () => 0 },
      ...(getHistory ? { market: { getHistory } } : {}),
      map: { describeExits: () => ({}), getRoomStatus: () => ({ status: "normal" }), getRoomTerrain: () => ({ get: tile }) }
    };
    assert.equal(tickRoomRanks(50, 1), 1);
    return g.Memory.roomRanks[ROOM].mean;
  }

  it("ranks the same room higher the dearer its mineral sells", () => {
    const [x, h, o, l] = ["X", "H", "O", "L"].map(type => rankWith(type, history(PRICES)));
    assert.isAbove(x, h);
    assert.isAbove(h, o);
    assert.isAbove(o, l);
    assert.isAbove(l, rankWith(null, history(PRICES)));
  });

  it("does not mark a room down for a mineral too cheap to dig", () => {
    const none = rankWith(null, history(PRICES));
    for (const type of ["K", "U", "Z"]) assert.closeTo(rankWith(type, history(PRICES)), none, 1e-9, type);
  });

  it("goes by the middle day, so one odd day does not move the rank", () => {
    const spiky = (r: string) => [...history(PRICES)(r), { avgPrice: PRICES[r] * 50 }];
    assert.equal(rankWith("H", spiky), rankWith("H", history(PRICES)));
  });

  it("falls back on the fixed worth where the market has no price", () => {
    const fixed = rankWith("H");
    assert.equal(rankWith("H", () => []), fixed);
    assert.equal(rankWith("H", history({ H: 412 })), fixed);
    assert.isAbove(fixed, rankWith(null));
  });

  it("plans a mineral at the worth it is given", () => {
    const ore = (worth?: number) => plan({ rcl: 8, mineral: { type: "Z", amount: 70000, walk: 15, worth } }).ore;
    assert.isAbove(ore(5.5), ore());
    assert.equal(ore(1.5), ore());
    assert.equal(ore(0.1), 0);
  });
});

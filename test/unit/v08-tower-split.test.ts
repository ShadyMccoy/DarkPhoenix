/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runTowers } from "../../src/ops/ops";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const constants = require("@screeps/common/lib/constants");

const g = global as any;
let shots: string[] = [];
let room = 0;

interface Spec {
  hits?: number;
  hitsMax?: number;
  heals?: number;
  tough?: number;
  boost?: boolean;
  x?: number;
  y?: number;
  owner?: string;
}

const raider = (id: string, spec: Spec = {}): any => {
  const { hits = 5000, hitsMax = 5000, heals = 0, tough = 0, boost = false, x = 10, y = 20, owner = "Invader" } = spec;
  const boosts: Record<string, string> = { tough: "GO", heal: "LO" };
  const body = Array.from({ length: 50 }, (_, i) => {
    const type = i < tough ? "tough" : i >= 50 - heals ? "heal" : "move";
    return {
      type,
      boost: boost ? boosts[type] : undefined,
      hits: Math.max(0, Math.min(100, hits - 100 * (49 - i)))
    };
  });
  return {
    id,
    hits,
    hitsMax,
    owner: { username: owner },
    pos: { x, y },
    body,
    getActiveBodyparts: (part: string) => body.filter(b => b.type === part && b.hits > 0).length
  };
};

const tower = (x: number, y: number): any => ({
  pos: { x, y },
  store: { energy: 1000 },
  attack: (h: any) => {
    shots.push(h.id);
    return 0;
  }
});

const fire = (towers: any[], hostiles: any[]): string[] => {
  shots = [];
  g.Game.time++;
  runTowers(`V08_${room}`, towers, hostiles);
  return [...shots];
};

describe("v08 tower split", () => {
  before(() => {
    for (const [name, value] of Object.entries(constants)) {
      if (/^TOWER_|^HEAL|^RANGED_HEAL|^BOOSTS$|^REPAIR_POWER$/.test(name)) g[name] = value;
    }
  });
  const oldGame = g.Game;
  beforeEach(() => {
    room++;
    g.Game = { ...oldGame, time: 100, cpu: { getUsed: () => 0 } };
  });
  after(() => {
    g.Game = oldGame;
  });

  it("far single boosted healer: shoots the unhealed creep instead of the wounded one being healed", () => {
    const towers = [tower(29, 21), tower(29, 19), tower(29, 17)];
    const melee = raider("melee", { hits: 4200, tough: 16, boost: true, x: 10, y: 19 });
    const healer = raider("healer", { hits: 5000, heals: 25, boost: true, x: 9, y: 19 });
    assert.deepEqual(fire(towers, [melee, healer]), ["healer", "healer", "healer"]);
  });

  it("far single boosted healer: switches back to melee when the healer is most wounded and self-healing", () => {
    const towers = [tower(29, 21), tower(29, 19), tower(29, 17)];
    const melee = raider("melee", { hits: 4600, tough: 16, boost: true, x: 10, y: 19 });
    const healer = raider("healer", { hits: 4000, heals: 25, boost: true, x: 9, y: 19 });
    assert.deepEqual(fire(towers, [melee, healer]), ["melee", "melee", "melee"]);
  });

  it("ranged heal (range 2-3): treats the most wounded raider within range 3 as healed and targets the healer", () => {
    const towers = [tower(29, 21), tower(29, 19), tower(29, 17)];
    const melee = raider("melee", { hits: 4500, tough: 16, boost: true, x: 10, y: 19 });
    const healer = raider("healer", { hits: 5000, heals: 25, boost: true, x: 7, y: 19 });
    assert.deepEqual(fire(towers, [melee, healer]), ["healer", "healer", "healer"]);
  });

  it("far single healer with tough melee where raw damage > heal but after tough < heal: still splits", () => {
    const towers = [tower(29, 21), tower(29, 19), tower(29, 17)];
    const melee = raider("melee", { hits: 4400, tough: 16, boost: true, x: 11, y: 19 });
    const healer = raider("healer", { hits: 5000, heals: 25, boost: true, x: 8, y: 19 });
    assert.deepEqual(fire(towers, [melee, healer]), ["healer", "healer", "healer"]);
  });

  it("spreads shots across multiple unhealed targets, weakest first", () => {
    const towers = [tower(29, 21), tower(29, 19), tower(29, 17)];
    const m1 = raider("m1", { hits: 4000, tough: 16, boost: true, x: 10, y: 19 });
    const m2 = raider("m2", { hits: 4700, tough: 16, boost: true, x: 10, y: 20 });
    const healer = raider("healer", { hits: 4900, heals: 25, boost: true, x: 9, y: 19 });
    assert.deepEqual(fire(towers, [m1, m2, healer]), ["m2", "healer", "m2"]);
  });

  it("single tower with a healer targets the unhealed creep", () => {
    const towers = [tower(29, 21)];
    const melee = raider("melee", { hits: 4200, x: 10, y: 21 });
    const healer = raider("healer", { hits: 5000, heals: 25, boost: true, x: 9, y: 21 });
    assert.deepEqual(fire(towers, [melee, healer]), ["healer"]);
  });

  it("multi-healer raid at far range keeps scanFire (does not switch to splitFire)", () => {
    const towers = [tower(29, 21), tower(29, 19), tower(29, 17)];
    const melee = raider("melee", { hits: 4200, tough: 16, boost: true, x: 10, y: 19 });
    const h1 = raider("h1", { hits: 5000, heals: 25, boost: true, x: 9, y: 19 });
    const h2 = raider("h2", { hits: 5000, heals: 25, boost: true, x: 9, y: 20 });
    const first = fire(towers, [melee, h1, h2]);
    assert.equal(new Set(first).size, 3);
    assert.deepEqual(fire(towers, [melee, h1, h2]), ["melee", "melee", "melee"]);
  });

  it("single tower with two healers falls back to max net damage when all hostiles receive heal", () => {
    const towers = [tower(29, 21)];
    const close = raider("close", { hits: 4200, heals: 25, x: 25, y: 21, owner: "foe" });
    const far = raider("far", { hits: 4200, heals: 25, x: 10, y: 21, owner: "foe" });
    assert.deepEqual(fire(towers, [far, close]), ["close"]);
  });

  it("single healer at close range where towers overpower healing keeps scanFire", () => {
    const towers = [tower(22, 18), tower(22, 19), tower(22, 20)];
    const m = raider("m", { hits: 4400, x: 20, y: 20 });
    const n = raider("n", { hits: 4500, x: 20, y: 20 });
    const healer = raider("healer", { hits: 5000, heals: 25, boost: true, x: 20, y: 20 });
    assert.sameMembers([...new Set(fire(towers, [m, healer, n]))], ["m", "healer", "n"]);
    assert.sameMembers([...new Set(fire(towers, [m, healer, n]))], ["m", "n"]);
    assert.deepEqual(fire(towers, [m, healer, n]), ["m", "m", "m"]);
  });

  it("does not mutate caller hostiles array", () => {
    const towers = [tower(29, 21)];
    const a = raider("a", { hits: 4200, heals: 25, x: 25, y: 21, owner: "foe" });
    const b = raider("b", { hits: 4200, heals: 25, x: 10, y: 21, owner: "foe" });
    const hostiles = [b, a];
    fire(towers, hostiles);
    assert.deepEqual(
      hostiles.map(h => h.id),
      ["b", "a"]
    );
  });
});

import { assert } from "chai";
import { cpuForOps, cpuRatios } from "../../src/ops/cpu";
import { Vein, World, offers } from "../../src/ops/offers";
import { solve } from "../../src/ops/search";
import { roundMinerBody } from "../../src/sizing";

const KEEPER_REFILL = 4000;

/** One home and one remote group of sources; `between` are the walks 0-1, 1-2 and 2-0. */
function world(between: number[], { refill = 3000, spawns = 3, away = 50 } = {}): World {
  const legs: World["legs"] = {};
  const way = (a: string, b: string, dist: number): void => {
    for (const [from, to] of [[a, b], [b, a]]) (legs[from] = legs[from] ?? {})[to] = { dist, steps: dist, roaded: true };
  };
  way("hub", "ctrl", 10);
  const count = between.length === 1 ? 2 : 3;
  const veins: Vein[] = Array.from({ length: count }, (_, i) => ({ id: `s${i}`, room: "far", spots: 3, controller: "far", refill }));
  veins.forEach(v => {
    way("hub", v.id, away);
    way("ctrl", v.id, away);
  });
  between.forEach((d, i) => way(`s${i}`, `s${(i + 1) % count}`, d));
  return { homes: [{ name: "home", hub: "hub", controller: "ctrl", budget: 5600, spawns }], veins, legs };
}

/** The sources each miner of the chosen plan works, as "2+1". */
function split(w: World, cpu: number): string {
  const pick = solve(offers(w), cpu, { cpu: 0.05 }).picks["home/far"] ?? "";
  const rounds = (pick.match(/round\d+W\[[^\]]+\]/g) ?? []).map(r => r.split(",").length);
  const alone = w.veins.length - rounds.reduce((a, b) => a + b, 0);
  return [...rounds, ...Array(alone).fill(1)].join("+");
}

/** The least CPU at which every source is still mined. */
function scarce(w: World): number {
  for (let cpu = 0.5; cpu < 10; cpu += 0.05) {
    const pick = solve(offers(w), cpu, { cpu: 0.05 }).picks["home/far"] ?? "";
    if (w.veins.every(v => pick.includes(`${v.id}->`))) return cpu;
  }
  throw new Error("never mines them all");
}

describe("mining rounds", function () {
  this.timeout(20000);

  it("a round's miner has the WORK to empty every stop in the time the walk leaves", () => {
    const body = roundMinerBody(5600, 6000, 20, true)!;
    assert.deepEqual(body, { work: 11, carry: 0, move: 6 });
    assert.isAtMost(6000 / (2 * body.work) + 20, 300);
  });

  it("off road it has one MOVE to every WORK", () => {
    assert.deepEqual(roundMinerBody(5600, 6000, 20, false), { work: 11, carry: 0, move: 11 });
  });

  it("there is no round when the walk leaves no time, or the body cannot be paid or built", () => {
    assert.isNull(roundMinerBody(5600, 6000, 300, true));
    assert.isNull(roundMinerBody(1300, 6000, 20, true));
    assert.isNull(roundMinerBody(12000, 12000, 142, true));
  });

  it("sources close together share one miner when CPU is scarce", () => {
    const w = world([10]);
    assert.equal(split(w, scarce(w)), "2");
  });

  it("a long lap is walked to save scarce CPU, and not when CPU is free and its bigger body costs an upgrader", () => {
    const w = world([90], { away: 60 });
    assert.equal(split(w, scarce(w)), "2");
    assert.equal(split(w, 50), "1+1");
  });

  it("between two splits that feed the same upgraders, the one with less CPU is taken", () => {
    assert.equal(split(world([90], { away: 48 }), 50), "2");
  });

  it("sources far apart never share", () => {
    const w = world([140]);
    assert.equal(split(w, scarce(w)), "1+1");
  });

  it("keeper rooms: one miner for all three in W6S24, two and one in W6S25", () => {
    const short = world([26, 35, 35], { refill: KEEPER_REFILL });
    const long = world([27, 57, 58], { refill: KEEPER_REFILL });
    assert.equal(split(short, scarce(short)), "3");
    assert.equal(split(long, scarce(long)), "2+1");
  });

  it("no way between the sources, no round", () => {
    const w = world([10]);
    delete w.legs.s0.s1;
    delete w.legs.s1.s0;
    assert.equal(split(w, scarce(w)), "1+1");
  });
});

describe("the price of CPU", () => {
  it("is what the last CPU earned: high when CPU runs out, nothing when it is plenty", () => {
    const rooms = offers(world([10]));
    const tight = solve(rooms, 2).cpuPrice;
    assert.isAbove(tight, 2);
    assert.closeTo(tight, solve(rooms, 2).worth - solve(rooms, 1).worth, 1e-9);
    assert.equal(solve(rooms, 50).cpuPrice, 0);
  });

  const seen = [
    { kind: "mine" as const, bodies: 2, wantedBodies: 2, cpu: 1, plannedCpu: 0.5 },
    { kind: "mine" as const, bodies: 1, wantedBodies: 2, cpu: 0.5, plannedCpu: 0.25 },
    { kind: "haul" as const, bodies: 0, wantedBodies: 1, cpu: 0, plannedCpu: 0.25 }
  ];

  it("measured CPU a body, against the score's, is kept per kind; a kind not seen working is not judged", () => {
    assert.deepEqual(cpuRatios(seen), { mine: 2 });
  });

  it("ops get the limit less what the rest of the bot uses", () => {
    assert.closeTo(cpuForOps(20, 9.5, seen), 20 - (9.5 - 1.5), 1e-9);
    assert.equal(cpuForOps(5, 30, seen), 0);
  });

  it("offers cost what the running bot measured", () => {
    const w = world([10]);
    const cost = (x: World): number => Math.min(...offers(x)[0].choices[0].offers.map(o => o.cpu));
    assert.isAbove(cost({ ...w, cpuRatios: { mine: 2, haul: 2, roadHaul: 2 } }), cost(w) * 1.9);
  });
});

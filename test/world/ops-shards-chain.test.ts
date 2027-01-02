/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { joinShards } = require("../sim/twoShards");

const HOME = "W1S29";
const GATE = "W0S30";
const OPEN = BORDERED_TERRAIN.map((row, y) =>
  row
    .split("")
    .map((c, x) => ((x % 49 === 0 && y > 20 && y < 30) || (y % 49 === 0 && x > 20 && x < 30) ? "." : c))
    .join("")
);
const gate = (shard: string, x: number, room = GATE): object => ({ type: "portal", x, y: 10, destination: { shard, room } });
const wild = (id: string, sources: number): object[] => [
  { type: "controller", x: 25, y: 10 },
  ...Array.from({ length: sources }, (_, i) => ({ type: "source", _id: `${id}${i}`, x: 12 + i * 20, y: 35 }))
];

/** shard0, where we live, leads to shard1 only, and shard1 to shard2. */
function chain(botFile: string, limits: Record<string, number>): any {
  const shard = (): any => new FastSim({ botFile, logConsole: false, fog: true });
  const [home, middle, last] = [shard(), shard(), shard()];
  home.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "home", x: 15, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(20, { energy: 50, level: 4 })
  ]);
  home.addRoom("W0S29", OPEN);
  home.addRoom(GATE, OPEN, [gate("shard1", 10)]);
  middle.gameTime = 5000;
  middle.addRoom(GATE, OPEN, [gate("shard0", 10), gate("shard2", 35)]);
  middle.addRoom("W1S30", OPEN);
  middle.addRoom("W1S31", OPEN, wild("middle", 1));
  last.gameTime = 9000;
  last.addRoom(GATE, OPEN, [gate("shard1", 10)]);
  last.addRoom("W1S30", OPEN);
  last.addRoom("W1S31", OPEN, wild("last", 2));
  const sims: Record<string, any> = { shard0: home, shard1: middle, shard2: last };
  const all = joinShards(sims, limits);
  const hired = new Set<string>();
  const trips: Record<string, string[]> = {};
  const run = (ticks: number, done: () => boolean = () => false): boolean => {
    for (let t = 0; t < ticks; t++) {
      for (const o of objects(home)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 50;
      }
      all.tick();
      for (const name of Object.keys(sims)) {
        for (const o of objects(sims[name])) {
          if (o.type !== "creep" || !o.body.every((p: any) => p.type === "move")) continue;
          hired.add(o.name);
          const trip = trips[o.name] ?? (trips[o.name] = []);
          if (trip[trip.length - 1] !== name) trip.push(name);
        }
      }
      if (done()) return true;
    }
    return false;
  };
  const news = (name: string): any => JSON.parse(all.notes[name] || "[]")[0];
  const errors = (): string[] =>
    [home, middle, last].flatMap(s => [...s.errors, ...s.consoleLines.filter((l: string) => l.includes("LOOP ERROR"))]);
  const reached = (name: string): boolean => Object.values(trips).some(t => t.includes(name));
  return { home, middle, last, run, news, errors, hired, trips, reached, splits: all.splits };
}

describe("ops scouts through one shard to the next", function () {
  this.timeout(120000);
  const bot = opsBot("ops-shards-chain");
  const SCOUTED = { shard0: 294, shard1: 3, shard2: 3 };

  it("both shards are looked at, no scout comes back, and then no more are hired", () => {
    const { run, news, errors, hired, trips } = chain(bot.file, { ...SCOUTED });
    const isDone = (): boolean => news("shard1")?.unseen === 0 && news("shard2")?.unseen === 0;
    assert.isTrue(run(8000, isDone), `never done: ${JSON.stringify([news("shard1"), news("shard2"), trips])}`);
    assert.deepEqual(news("shard1").lands.map((l: any) => [l.room, l.sources]), [["W1S31", 1]]);
    assert.deepEqual(news("shard2").lands.map((l: any) => [l.room, l.sources]), [["W1S31", 2]]);
    run(200);
    const sent = hired.size;
    run(2200);
    assert.equal(hired.size, sent, "scouts sent after all was seen");
    for (const trip of Object.values<string[]>(trips)) assert.deepEqual(trip, [...new Set(trip)].sort(), "turned back");
    assert.deepEqual(errors(), []);
  });

  it("a portal back to a part of the home shard nobody has seen is an exit like any other", () => {
    const { home, middle, run, errors } = chain(bot.file, { ...SCOUTED });
    const FAR = "W20S30";
    middle.addRoomObjects(GATE, [gate("shard0", 40, FAR)]);
    home.addRoom(FAR, OPEN, [gate("shard1", 10)]);
    home.addRoom("W21S30", OPEN);
    home.addRoom("W21S31", OPEN, wild("far", 2));
    const seen = (room: string): boolean => home.memoryData.opsRooms?.[room]?.seen !== undefined;
    assert.isTrue(run(9000, () => seen(FAR)), "never came back out on shard0");
    assert.isTrue(run(6000, () => seen("W21S31")), "looked no further than where it came out");
    assert.deepEqual(errors(), []);
  });

  it("a portal back to an already-seen room on the home shard is still taken while rooms behind it are unseen", () => {
    const { home, middle, run, errors } = chain(bot.file, { ...SCOUTED });
    const FAR = "W20S30";
    middle.addRoomObjects(GATE, [gate("shard0", 40, FAR)]);
    home.addRoom(FAR, OPEN, [gate("shard1", 10)]);
    home.addRoom("W21S30", OPEN);
    home.addRoom("W21S31", OPEN, wild("far", 2));
    home.memoryData.opsRooms = {
      [FAR]: { seen: 1, gates: [{ x: 10, y: 10, to: { shard: "shard1", room: GATE } }] }
    };
    const seen = (room: string): boolean => home.memoryData.opsRooms?.[room]?.seen !== undefined;
    assert.isTrue(run(12000, () => seen("W21S31")), "never looped back through already-seen room");
    assert.deepEqual(errors(), []);
  });

  it("the nearer shard is looked at first", () => {
    const { run, news, reached } = chain(bot.file, { ...SCOUTED });
    assert.isTrue(run(8000, () => reached("shard2")), "never went on");
    run(50);
    assert.equal(news("shard1").unseen, 0);
  });

  it("while both shards always have more to see, every other scout still goes on", () => {
    const { middle, last, run, trips, errors } = chain(bot.file, { ...SCOUTED });
    const neverSeen = (): boolean => {
      for (const sim of [middle, last]) for (const room of ["W1S30", "W1S31"]) delete sim.memoryData.opsRooms?.[room];
      return false;
    };
    run(9000, neverSeen);
    const landed = Object.values<string[]>(trips).filter(t => t.includes("shard1"));
    assert.isAtLeast(landed.length, 4, "scouts that landed");
    assert.deepEqual(landed.slice(0, 4).map(t => t.includes("shard2")), [false, true, false, true]);
    assert.deepEqual(errors(), []);
  });

  it("a shard without CPU that only another shard leads to is given 3, and is then looked at", () => {
    const { run, splits, reached, errors } = chain(bot.file, { shard0: 297, shard1: 3, shard2: 0 });
    assert.isTrue(run(8000, () => reached("shard2")), `never went on: ${JSON.stringify(splits)}`);
    assert.deepEqual(splits, [SCOUTED]);
    assert.deepEqual(errors(), []);
  });

  it("nobody goes on to a shard without CPU", () => {
    const { home, run, splits, reached } = chain(bot.file, { shard0: 297, shard1: 3, shard2: 0 });
    home.memoryData.shareCpu = false;
    run(4500);
    assert.isTrue(reached("shard1"));
    assert.isFalse(reached("shard2"));
    assert.deepEqual(splits, []);
  });
});

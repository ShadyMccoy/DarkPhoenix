/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { joinShards } = require("../sim/twoShards");

const HOME = "W1S29";
const GATE = "W0S30";
const NORTH = "W0S29";
const OPEN = BORDERED_TERRAIN.map((row, y) =>
  row
    .split("")
    .map((c, x) => ((x % 49 === 0 && y > 20 && y < 30) || (y % 49 === 0 && x > 20 && x < 30) ? "." : c))
    .join("")
);
const gate = (shard: string): object => ({ type: "portal", x: 10, y: 10, destination: { shard, room: GATE } });
const wild = (id: string, sources: number): object[] => [
  { type: "controller", x: 25, y: 10 },
  ...Array.from({ length: sources }, (_, i) => ({ type: "source", _id: `${id}${i}`, x: 12 + i * 20, y: 35 }))
];

function world(botFile: string, limits: Record<string, number>): any {
  const near = new FastSim({ botFile, logConsole: false, fog: true });
  near.addRoom(HOME, OPEN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "home", x: 15, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(20, { energy: 50, level: 4 })
  ]);
  near.addRoom(NORTH, OPEN);
  near.addRoom(GATE, OPEN, [gate("shard1")]);
  const far = new FastSim({ botFile, logConsole: false, fog: true });
  far.gameTime = 5000;
  far.addRoom(GATE, OPEN, [gate("shard0")]);
  far.addRoom("W1S30", OPEN);
  far.addRoom("W1S31", OPEN, wild("one", 1));
  far.addRoom("W2S30", OPEN);
  far.addRoom("W2S31", OPEN, wild("two", 2));
  const both = joinShards({ shard0: near, shard1: far }, limits);
  const hired = new Set<string>();
  const run = (ticks: number, done: () => boolean = () => false): boolean => {
    for (let t = 0; t < ticks; t++) {
      for (const o of objects(near)) {
        if (o.type === "spawn") o.store.energy = 300;
        if (o.type === "extension") o.store.energy = 50;
        if (o.type === "creep" && near.memoryData.creeps?.[o.name]?.job?.startsWith("scout:")) hired.add(o.name);
      }
      both.tick();
      if (done()) return true;
    }
    return false;
  };
  const news = (): any => (both.notes.shard1 ? JSON.parse(both.notes.shard1) : undefined);
  return { near, far, run, news, hired };
}

const scoutsOn = (sim: any): any[] => objects(sim).filter((o: any) => o.type === "creep" && o.body.every((p: any) => p.type === "move"));
const loopErrors = (sim: any): string[] => [
  ...sim.errors,
  ...sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"))
];

describe("ops across shards", function () {
  this.timeout(120000);
  const bot = opsBot("ops-shards");

  it("a scout goes through to a shard that has CPU, looks round there, and the news comes home", () => {
    const { near, far, run, news } = world(bot.file, { shard0: 280, shard1: 20 });
    assert.isTrue(run(900, () => scoutsOn(far).length > 0), "no scout crossed");
    assert.isTrue(run(1200, () => news()?.[0]?.unseen === 0), `never done looking: ${JSON.stringify(news())}`);
    const [{ room, lands }] = news();
    assert.equal(room, GATE);
    assert.deepEqual(
      lands.map((l: any) => [l.room, l.sources]),
      [
        ["W2S31", 2],
        ["W1S31", 1]
      ]
    );
    assert.deepEqual([...loopErrors(near), ...loopErrors(far)], []);
  });

  it("once all is seen, no more scouts are thrown after it", () => {
    const { run, news, hired } = world(bot.file, { shard0: 280, shard1: 20 });
    assert.isTrue(run(2100, () => news()?.[0]?.unseen === 0), "never done looking");
    const sent = hired.size;
    run(2500);
    assert.equal(hired.size, sent);
  });

  it("a shard without CPU is left alone: nobody would wake up there", () => {
    const { far, run } = world(bot.file, { shard0: 300, shard1: 0 });
    run(1200);
    assert.isEmpty(scoutsOn(far));
  });
});

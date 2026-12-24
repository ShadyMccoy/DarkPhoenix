import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, rangeTo, runFor } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SOURCES = [
  { _id: "s1", x: 40, y: 25 },
  { _id: "s2", x: 10, y: 25 }
];
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];

/**
 * A running RCL4 colony at the moment its first generation comes due together:
 * every miner and hauler has `ttl` ticks left (the filler is fresh). The estate is full, so the only
 * question is whether the queue gets each replacement onto its source in time.
 */
function turnover(botFile: string, ttl: number, fresh: string[] = []) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    ...SOURCES.map(s => ({ type: "source", ...s })),
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(10, { level: 4, energy: 50 }),
    { type: "creep", name: "m1", body: MINER, x: 39, y: 25, ttl: fresh.includes("m1") ? 1500 : ttl },
    { type: "creep", name: "m2", body: MINER, x: 11, y: 25, ttl: fresh.includes("m2") ? 1500 : ttl },
    { type: "creep", name: "h1", body: HAULER, x: 35, y: 25, ttl: fresh.includes("h1") ? 1500 : ttl },
    { type: "creep", name: "h2", body: HAULER, x: 15, y: 25, ttl: fresh.includes("h2") ? 1500 : ttl },
    { type: "creep", name: "f1", body: FILLER, x: 26, y: 26, ttl: 1500 }
  ]);
  sim.memoryData.creeps = {
    m1: { job: "mine:src:s1", arrived: true },
    m2: { job: "mine:src:s2", arrived: true },
    h1: { job: "haul:src:s1->spawn:W0N0", arrived: true },
    h2: { job: "haul:src:s2->spawn:W0N0", arrived: true },
    f1: { job: "fill:spawn:W0N0", arrived: true }
  };
  return sim;
}

const jobOf = (sim: any, name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";

describe("ops generation turnover", function () {
  this.timeout(120000);
  const bot = opsBot("ops-turnover");

  for (const ttl of [120, 300]) {
    it(`miners and haulers all due in ${ttl}: no source goes unmined for more than 10 ticks`, () => {
      const sim = turnover(bot.file, ttl);
      const idle: Record<string, number> = { s1: 0, s2: 0 };
      runFor(sim, ttl + 150, () => {
        for (const s of SOURCES) {
          const mined = objects(sim).some(
            c => c.type === "creep" && !c.spawning && jobOf(sim, c.name) === `mine:src:${s._id}` && rangeTo(c, s) <= 1
          );
          if (!mined) idle[s._id]++;
        }
      });
      assert.equal(sim.errors.length, 0, sim.errors[0]);
      assert.isAtMost(Math.max(idle.s1, idle.s2), 10, `ticks each source sat unmined: ${JSON.stringify(idle)}`);
    });
  }

  // A miner with nobody hauling for it is mining onto the ground: finishing its
  // chain comes before opening a new sink.
  it("a source whose miner is working gets its hauler before a new upgrader", () => {
    const sim = turnover(bot.file, 1500);
    delete sim.roomObjects[objects(sim).find(o => o.name === "h2")!._id];
    const hauledFor = (sid: string) =>
      objects(sim).some(c => c.type === "creep" && new RegExp(`^(haul|roadHaul):src:${sid}->`).test(jobOf(sim, c.name)));
    const firstBuy = () => objects(sim).find(c => c.type === "creep" && !["m1", "m2", "h1", "f1"].includes(c.name));
    runFor(sim, 1, () => undefined);
    for (let i = 0; i < 100 && !firstBuy(); i++) sim.tick();
    assert.isTrue(hauledFor("s2"), `first body bought went to ${jobOf(sim, firstBuy()?.name ?? "")}`);
  });

  // Five WORK drain a source. While one such miner stands on it, a cheaper plan
  // (an empty estate sizes small miners, so it asks for several) must not send more.
  it("a source saturated by a live miner gets no second miner, even from a low budget", () => {
    const sim = turnover(bot.file, 1500);
    for (const o of objects(sim)) if (o.type === "extension") o.store.energy = 0;
    for (const name of ["h1", "h2"]) delete sim.roomObjects[objects(sim).find(o => o.name === name)!._id];
    const extra: string[] = [];
    runFor(sim, 300, () => {
      for (const c of objects(sim)) {
        if (c.type !== "creep" || ["m1", "m2"].includes(c.name)) continue;
        if (jobOf(sim, c.name).startsWith("mine:") && !extra.includes(c.name)) extra.push(c.name);
      }
    });
    assert.deepEqual(extra.map(n => jobOf(sim, n)), [], "miners bought for saturated sources");
  });

  // The second source's energy goes to the controller only while the spawn can
  // pay for what comes due; a generation turning over needs all of it.
  for (const [ttl, dest] of [
    [120, "spawn"],
    [1500, "ctrl"]
  ] as const) {
    it(`miners and haulers ${ttl === 1500 ? "fresh" : `due in ${ttl}`}: the second source is hauled to the ${dest}`, () => {
      const sim = turnover(bot.file, ttl);
      runFor(sim, 2, () => undefined);
      assert.match(jobOf(sim, "h2"), new RegExp(`->${dest}:`));
    });
  }

  // A spawn waiting on energy for a replacement is paid as soon as the haulers
  // between them carry the shortfall, not when each is full.
  it("while the spawn waits on energy for a replacement, haulers leave before they are full", () => {
    const sim = turnover(bot.file, 120);
    const leftWith: number[] = [];
    const loading = new Set(["h1", "h2"]);
    runFor(sim, 45, () => {
      for (const name of [...loading]) {
        const h = objects(sim).find(o => o.name === name);
        if (h && sim.memoryData.creeps[name]?.d) {
          leftWith.push(h.store.energy ?? 0);
          loading.delete(name);
        }
      }
    });
    assert.lengthOf(leftWith, 2, "a hauler never left its source");
    for (const load of leftWith) assert.isBelow(load, 300, `left with ${leftWith.join(", ")}`);
  });

  // A hauler in the spawn is paid for and will deliver: the room is not locked out.
  it("the last hauler dying while its replacement is still spawning buys no heartbeat body", () => {
    const sim = turnover(bot.file, 120);
    const heartbeats = new Set<string>();
    runFor(sim, 200, () => {
      for (const c of objects(sim)) if (c.type === "creep" && jobOf(sim, c.name).startsWith("work:")) heartbeats.add(c.name);
    });
    assert.deepEqual([...heartbeats], [], "heartbeat bodies bought");
  });

  for (const due of ["m1", "m2"]) {
    it(`only ${due} due, estate full: its replacement is mining before it dies`, () => {
      const others = ["m1", "m2", "h1", "h2"].filter(n => n !== due);
      const sim = turnover(bot.file, 100, others);
      const source = SOURCES[due === "m1" ? 0 : 1];
      let idle = 0;
      runFor(sim, 250, () => {
        const mined = objects(sim).some(
          c =>
            c.type === "creep" && !c.spawning && jobOf(sim, c.name) === `mine:src:${source._id}` && rangeTo(c, source) <= 1
        );
        if (!mined) idle++;
      });
      assert.equal(sim.errors.length, 0, sim.errors[0]);
      assert.isAtMost(idle, 1, "ticks the source sat unmined");
    });
  }
});

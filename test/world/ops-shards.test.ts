/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, strangeSite } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { joinShards } = require("../sim/twoShards");
const { setGcl } = require("../sim/gridWorld");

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
  return { near, far, run, news, hired, splits: both.splits };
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
    const { near, far, run, news } = world(bot.file, { shard0: 299, shard1: 1 });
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
    const { run, news, hired } = world(bot.file, { shard0: 299, shard1: 1 });
    assert.isTrue(run(2100, () => news()?.[0]?.unseen === 0), "never done looking");
    const sent = hired.size;
    run(2500);
    assert.equal(hired.size, sent);
  });

  describe("a first base beyond the gate", () => {
    const LIFETIME = 1500;
    const jobs = (sim: any): string[] => Object.values(sim.memoryData.creeps ?? {}).map((m: any) => String(m.job ?? ""));
    const there = (sim: any, type: string): any[] => objects(sim).filter((o: any) => o.type === type && o.user === sim.user._id);
    const abroad = (both: any): { sent: Record<string, Set<string>>; watch: () => void } => {
      const sent: Record<string, Set<string>> = { claim: new Set(), build: new Set() };
      const watch = (): void => {
        for (const [name, m] of Object.entries<any>(both.near.memoryData.creeps ?? {})) {
          const trade = /^cross:(\w+):/.exec(m.job ?? "")?.[1];
          if (trade) sent[trade].add(name);
        }
      };
      return { sent, watch };
    };

    it("one claimer takes the best room, builders put up its spawn, and it lives on alone", () => {
      const both = world(bot.file, { shard0: 299, shard1: 1 });
      const { near, far, run } = both;
      for (const sim of [near, far]) setGcl(sim, 2);
      const { sent, watch } = abroad(both);
      const standing = (): boolean => there(far, "spawn").length > 0;
      assert.isTrue(run(3500, () => (watch(), there(far, "controller").length > 0)), "nothing claimed");
      assert.isTrue(run(2500, () => (watch(), standing())), `no spawn: sent ${sent.build.size} builders`);
      assert.deepEqual(there(far, "spawn").map(s => s.room), ["W2S31"]);
      assert.equal(sent.claim.size, 1, "claimers sent");
      assert.isAtMost(sent.build.size, 8, "builders sent");

      run(200, () => (watch(), false));
      const crew = sent.build.size;
      run(LIFETIME + 300, () => (watch(), false));
      assert.equal(sent.build.size, crew, "home went on sending builders");
      assert.isTrue(jobs(far).some(j => j.startsWith("mine:") || j.startsWith("work:")), `nobody mines: ${jobs(far).join()}`);
      assert.isAtLeast(there(far, "controller")[0].level, 2);
      assert.isEmpty(jobs(far).filter(j => j.startsWith("cross:")));
      assert.deepEqual([...loopErrors(near), ...loopErrors(far)], []);
    });

    it("once it is claimed the shard with most rooms splits the CPU by rooms", () => {
      const both = world(bot.file, { shard0: 299, shard1: 1 });
      const { near, far, run, splits } = both;
      for (const sim of [near, far]) setGcl(sim, 2);
      assert.isTrue(run(3500, () => splits.length > 0), "never split");
      assert.deepEqual(splits, [{ shard0: 150, shard1: 150 }]);
      assert.deepEqual([...loopErrors(near), ...loopErrors(far)], []);
    });

    it("rooms on the other shard count towards the GCL here", () => {
      const both = world(bot.file, { shard0: 299, shard1: 1 });
      const { near, far, run, splits } = both;
      for (const sim of [near, far]) setGcl(sim, 2);
      assert.isTrue(run(3500, () => splits.length > 0), "never claimed");
      for (const [i, o] of wild("late", 2).entries()) near.roomObjects[`late${i}`] = { hits: 1, ...o, _id: `late${i}`, room: NORTH, level: 0 };
      const claimers = new Set<string>();
      run(800, () => (jobs(near).filter(j => j.startsWith("claim:")).forEach(j => claimers.add(j)), false));
      assert.isTrue(Object.values<any>(near.memoryData.opsWorld).some(o => o.kind === "controller" && o.room === NORTH), "never noticed");
      assert.deepEqual([...claimers], [], "claimers sent for a room the GCL does not allow");
    });

    it("while the spawn is not done, a new builder is there before the old one dies, and no more than that are sent", () => {
      const both = world(bot.file, { shard0: 299, shard1: 1 });
      const { near, far, run } = both;
      for (const sim of [near, far]) setGcl(sim, 2);
      const { sent, watch } = abroad(both);
      const atWork = (): number => there(far, "creep").filter(c => c.room === "W2S31" && c.body.some((p: any) => p.type === "work")).length;
      const hold = (): void => {
        for (const site of there(far, "constructionSite")) site.progress = 0;
      };
      const CREW = 4;
      assert.isTrue(run(4000, () => (watch(), hold(), atWork() === CREW)), "never fully staffed");
      let fewest = CREW;
      run(2 * LIFETIME, () => (watch(), hold(), (fewest = Math.min(fewest, atWork())), false));
      assert.equal(fewest, CREW, "builders at work at the worst moment");
      assert.isAtMost(sent.build.size, 4 * CREW, "builders sent");
      assert.deepEqual([...loopErrors(near), ...loopErrors(far)], []);
    });

    const settled = (): any => {
      const both = world(bot.file, { shard0: 299, shard1: 1 });
      for (const sim of [both.near, both.far]) setGcl(sim, 2);
      const owned = (): string[] => there(both.far, "controller").map(c => c.room);
      assert.isTrue(both.run(3500, () => there(both.far, "constructionSite").length > 0), "never settled");
      assert.deepEqual(owned(), ["W2S31"]);
      const raid = (user: string): void => {
        both.far.users.foe = { _id: "foe", username: "foe" };
        both.far.memoryData.opsFoes = { foe: both.far.gameTime };
        const body = ["ranged_attack", "move"];
        both.far.addRoomObjects("W2S31", [{ type: "creep", name: "raider", x: 40, y: 40, body, user }]);
      };
      return { ...both, owned, raid };
    };

    it("a room without a spawn that a foe comes into is given up, and another one is taken", () => {
      const { near, far, run, owned, raid } = settled();
      raid("foe");
      run(3);
      assert.deepEqual(owned(), [], "still held");
      const back: string[] = [];
      assert.isTrue(run(4000, () => (back.push(...owned()), owned().includes("W1S31"))), "never settled elsewhere");
      assert.notInclude(back, "W2S31");
      assert.deepEqual([...loopErrors(near), ...loopErrors(far)], []);
    });

    it("invaders do not make us give a room up", () => {
      const { run, owned, raid } = settled();
      raid("2");
      run(50);
      assert.deepEqual(owned(), ["W2S31"]);
    });

    it("a stranger's spawn site left in the room does not keep ours out", () => {
      const both = world(bot.file, { shard0: 299, shard1: 1 });
      const { near, far, run } = both;
      for (const sim of [near, far]) setGcl(sim, 2);
      far.users.foe = { _id: "foe", username: "foe" };
      far.roomObjects.left = strangeSite("left", "W2S31");
      assert.isTrue(run(3500, () => there(far, "constructionSite").length > 0), "never marked its own");
      assert.isUndefined(far.roomObjects.left);
      assert.deepEqual([...loopErrors(near), ...loopErrors(far)], []);
    });

    it("told not to share, the bot leaves the CPU as it was set by hand", () => {
      const both = world(bot.file, { shard0: 299, shard1: 1 });
      for (const sim of [both.near, both.far]) setGcl(sim, 2);
      both.run(1500, () => ((both.near.memoryData.shareCpu = both.far.memoryData.shareCpu = false), false));
      assert.isNotEmpty(there(both.far, "controller"), "nothing claimed");
      assert.deepEqual(both.splits, []);
    });

    it("a claimer lost beyond the gate is not followed by another at once", () => {
      const both = world(bot.file, { shard0: 299, shard1: 1 });
      const { near, far, run } = both;
      for (const sim of [near, far]) setGcl(sim, 2);
      const { sent, watch } = abroad(both);
      const kill = (): void => {
        for (const c of objects(far)) if (c.type === "creep" && c.body.some((p: any) => p.type === "claim")) delete far.roomObjects[c._id];
      };
      assert.isTrue(run(3500, () => (watch(), kill(), sent.claim.size > 0)), "no claimer sent");
      run(1500, () => (watch(), kill(), false));
      assert.equal(sent.claim.size, 1);
    });

    it("without a GCL level to spare, or when told not to claim, nobody is sent to claim", () => {
      for (const told of [false, true]) {
        const both = world(bot.file, { shard0: 299, shard1: 1 });
        if (told) for (const sim of [both.near, both.far]) setGcl(sim, 2);
        const { sent, watch } = abroad(both);
        both.run(2500, () => {
          if (told) both.near.memoryData.claimRooms = false;
          watch();
          return false;
        });
        assert.equal(both.news()?.[0]?.unseen, 0, "never done looking");
        assert.equal(sent.claim.size, 0, told ? "told not to" : "no level");
      }
    });
  });

  it("a shard without CPU beyond a gate is given 1, and is then looked at", () => {
    const { near, far, run, splits } = world(bot.file, { shard0: 300, shard1: 0 });
    assert.isTrue(run(1500, () => scoutsOn(far).length > 0), "no scout crossed");
    assert.deepEqual(splits, [{ shard0: 299, shard1: 1 }]);
    assert.deepEqual([...loopErrors(near), ...loopErrors(far)], []);
  });

  it("a shard without rooms gives back all but 1", () => {
    const { run, splits } = world(bot.file, { shard0: 272, shard1: 28 });
    assert.isTrue(run(1500, () => splits.length > 0), "never split");
    assert.deepEqual(splits, [{ shard0: 299, shard1: 1 }]);
  });

  it("told not to share, a shard without CPU is left alone: nobody would wake up there", () => {
    const { near, far, run, splits } = world(bot.file, { shard0: 300, shard1: 0 });
    near.memoryData.shareCpu = false;
    run(1200);
    assert.isEmpty(scoutsOn(far));
    assert.deepEqual(splits, []);
  });
});

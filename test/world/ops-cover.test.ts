import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, opsBot, plan, runFor } from "../sim/opsWorld";
import { scoreSpawn } from "../../src/ops/ops";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const FILLER = [...Array(8).fill("carry"), ...Array(8).fill("move")];
const POSTS = ["mine:src:s1", "haul:src:s1->spawn:W0N0", "mine:src:s2", "haul:src:s2->spawn:W0N0"];

/** A full RCL4 estate whose miners and haulers come due one after another, so each turnover has the spawn to itself. */
function staggered(botFile: string) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", _id: "s1", x: 40, y: 25 },
    { type: "source", _id: "s2", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(10, { level: 4, energy: 50 }),
    { type: "creep", name: "m1", body: MINER, x: 39, y: 25, ttl: 120 },
    { type: "creep", name: "h1", body: HAULER, x: 35, y: 25, ttl: 260 },
    { type: "creep", name: "m2", body: MINER, x: 11, y: 25, ttl: 400 },
    { type: "creep", name: "h2", body: HAULER, x: 15, y: 25, ttl: 540 },
    { type: "creep", name: "f1", body: FILLER, x: 26, y: 26, ttl: 1500 }
  ]);
  sim.memoryData.creeps = {
    m1: { job: POSTS[0], arrived: true },
    h1: { job: POSTS[1], arrived: true },
    m2: { job: POSTS[2], arrived: true },
    h2: { job: POSTS[3], arrived: true },
    f1: { job: "fill:spawn:W0N0", arrived: true }
  };
  return sim;
}

/** A ledger cell's per-tick increments, read across the bot's 100-tick resets. */
function increments(read: () => number): { step(): void; between(from: number, to: number): number } {
  const by: number[] = [];
  let last = 0;
  return {
    step() {
      const now = read();
      by.push(now >= last ? now - last : now);
      last = now;
    },
    between: (from, to) => by.slice(Math.max(0, from), Math.max(0, to)).reduce((s, n) => s + n, 0)
  };
}

describe("ops cover through turnover", function () {
  this.timeout(120000);
  const bot = opsBot("ops-cover");

  it("each mine and haul post is covered through its turnover, and the spawn op delivers the crew it promised there", () => {
    const sim = staggered(bot.file);
    const creeps = (): any[] => Object.values<any>(sim.roomObjects).filter(o => o && o.type === "creep");
    const jobOf = (c: any): string => sim.memoryData.creeps?.[c.name]?.job ?? "";
    // A worn-out hauler that asked to be recycled did no more work: its post is due when it would have died.
    const recycled = new Map<string, { job: string; dies: number }>();
    const spared = new Map<string, number>();
    const onStation = (job: string): number =>
      creeps().filter(c => !c.spawning && jobOf(c) === job && sim.memoryData.creeps[c.name].arrived).length +
      [...recycled.values()].filter(r => r.job === job).length;
    const cell = (job: string, side: "promised" | "gave") => (): number => {
      const r = sim.memoryData.opsLedger?.[ROOM]?.rows?.[`spawn:${job}`];
      return r ? Object.values<number>(r[side]).reduce((s, n) => s + n, 0) : 0;
    };
    interface Post {
      deaths: number[];
      due: boolean;
      gap: number;
      worst: number;
      allowed: number;
      delivery: number;
      promised: ReturnType<typeof increments>;
      gave: ReturnType<typeof increments>;
    }
    const posts = new Map<string, Post>();
    for (const job of POSTS)
      posts.set(job, {
        deaths: [],
        due: false,
        gap: 0,
        worst: 0,
        allowed: 0,
        delivery: 0,
        promised: increments(cell(job, "promised")),
        gave: increments(cell(job, "gave"))
      });
    let alive = new Map<string, { job: string; dies: number }>();
    runFor(sim, 700, tick => {
      const now = new Map(creeps().map(c => [c.name, { job: jobOf(c), dies: c.ageTime }]));
      const gone = (job: string): void => {
        const post = posts.get(job);
        if (!post) return;
        post.deaths.push(tick);
        post.due = true;
      };
      for (const [name, was] of alive) {
        if (was.job.startsWith("recycle:")) continue;
        if (String(sim.memoryData.creeps?.[name]?.job).startsWith("recycle:")) recycled.set(name, was);
        else if (!now.has(name)) gone(was.job);
      }
      for (const [name, { job, dies }] of recycled) {
        spared.set(job, (spared.get(job) ?? 0) + 1);
        if (sim.gameTime < dies) continue;
        recycled.delete(name);
        gone(job);
      }
      alive = now;
      const ops: any[] = plan(sim, ROOM)?.ops ?? [];
      for (const [id, post] of posts) {
        post.promised.step();
        post.gave.step();
        const op = ops.find(o => o.id === id);
        const hire = ops.find(o => o.kind === "spawn" && o.inputs.forId === id);
        if (!op || !hire || hire.inputs.count === 0) continue;
        const delivery = scoreSpawn(hire.inputs.body, hire.inputs.walk).deliveryTicks ?? 0;
        post.allowed = Math.max(post.allowed, delivery - op.replaceLead);
        post.delivery = Math.max(post.delivery, delivery);
        const short = onStation(id) < hire.inputs.count;
        if (!short) post.due = false;
        post.gap = post.due && short ? post.gap + 1 : 0;
        post.worst = Math.max(post.worst, post.gap);
      }
    });
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    for (const [id, post] of posts) {
      assert.lengthOf(post.deaths, 1, `${id} turned over ${post.deaths.length} times`);
      assert.isAtMost(post.worst, post.allowed, `${id} sat short of its crew ${post.worst} ticks after a death, the plan allows ${post.allowed}`);
      const [death] = post.deaths;
      const promised = post.promised.between(death - post.delivery, death + post.delivery);
      const gave = post.gave.between(death - post.delivery, death + post.delivery) + (spared.get(id) ?? 0);
      assert.isAbove(promised, 0, `${id} was promised no crew around its turnover`);
      assert.isAtLeast(gave / promised, 0.97, `spawn:${id} delivered ${gave} of ${promised} crew-ticks around its turnover`);
    }
  });
});

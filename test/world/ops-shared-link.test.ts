/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const CTRL = { x: 25, y: 14 };
const LINK = { x: 24, y: 16 };
const BANK = { x: 26, y: 17 };
const SETTLE = 700;
const MEASURE = 600;

const reach = (a: any, b: any): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const work = (o: any): number => o.body.filter((p: any) => p.type === "work").length;

/** The spawn stands five tiles from the controller, so one link is in range of both. */
function run(botFile: string) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 30 },
    { type: "spawn", name: "Spawn1", x: 26, y: 19, energy: 300 },
    { type: "storage", ...BANK, energy: 300000 },
    { type: "link", ...LINK, energy: 0 },
    ...extensions(50, { level: 7 })
  ]);
  const seen = { work: 0, dry: 0, looped: 0 };
  let before = new Map<string, number>();
  let linkBefore = 0;
  for (let t = 0; t < SETTLE + MEASURE; t++) {
    sim.tick();
    const all = objects(sim);
    const jobs = sim.memoryData.creeps ?? {};
    const creeps = all.filter((o: any) => o.type === "creep" && !o.spawning);
    const link = all.find((o: any) => o.type === "link" && reach(o, LINK) === 0) as any;
    if (t >= SETTLE) {
      for (const c of creeps as any[]) {
        const job: string = jobs[c.name]?.job ?? "";
        const held = c.store.energy ?? 0;
        if (job.startsWith("upgrade:") && reach(c, CTRL) <= 3) {
          seen.work += work(c);
          if (held === 0) seen.dry += work(c);
        }
        const gained = held - (before.get(c.name) ?? held);
        if (job.startsWith("haul:") && gained > 0 && reach(c, LINK) === 1 && linkBefore - link.store.energy >= gained) {
          seen.looped += gained;
        }
      }
    }
    before = new Map((creeps as any[]).map(c => [c.name, c.store.energy ?? 0]));
    linkBefore = link.store.energy ?? 0;
  }
  return { sim, seen };
}

describe("ops shared link: spawn and controller within reach of one link", function () {
  this.timeout(120000);
  const bot = opsBot("ops-shared-link");
  let result: ReturnType<typeof run>;
  before(() => {
    result = run(bot.file);
  });

  it("no hauler takes back what the controller's link was given", () => {
    assert.equal(result.seen.looped, 0, "energy carried out of the link the upgraders drink from");
    assert.equal(result.sim.errors.length, 0);
  });

  it("a full bank two tiles away keeps the upgraders working", () => {
    const { work: staffed, dry } = result.seen;
    assert.isAbove(staffed / MEASURE, 25, "too few upgraders for a bank of 300k");
    assert.isBelow(dry / staffed, 0.1, "upgraders stood dry beside a full bank");
  });
});

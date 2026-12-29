/* eslint-disable @typescript-eslint/no-explicit-any */
import { BORDERED_TERRAIN, extensions, findAll, find, objects, opsBot, runFor } from "../sim/opsWorld";
import { assert } from "chai";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const LABS = [
  [1, 0],
  [2, 0],
  [1, 2]
];
const WARMUP = 1800;
const WINDOW = 1500;

function world(botFile: string, goods: Record<string, number>, prices: Record<string, number> = {}): any {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const at = (x: number, y: number) => ({ x: 32 + x, y: 27 + y });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "source", x: 10, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 50000 },
    { type: "terminal", ...at(2, 2), energy: 5000, store: goods },
    ...LABS.map(([x, y]) => ({ type: "lab", ...at(x, y) })),
    ...extensions(40, { energy: 50, level: 6 })
  ]);
  for (const [r, price] of Object.entries({ energy: 2, O: 3, H: 3, ...prices })) sim.setHistory(r, Array(14).fill(price));
  return sim;
}

const upgraders = (sim: any) =>
  objects(sim).filter(
    o => o.type === "creep" && !o.spawning && (sim.memoryData.creeps?.[o.name]?.job ?? "").startsWith("upgrade:")
  );

/** Controller points over the window, and the energy they took. */
function measure(sim: any) {
  let points = 0;
  let spent = 0;
  let boosted = 0;
  let parts = 0;
  let busy = 0;
  let last = find(sim, "controller")!.progress;
  runFor(sim, WARMUP + WINDOW, tick => {
    // A steady bank, so both rooms can always feed the crew the plan wants.
    find(sim, "storage")!.store.energy = 30000;
    const now = find(sim, "controller")!.progress;
    if (tick > WARMUP) {
      points += Math.max(0, now - last);
      for (const c of upgraders(sim)) {
        const work = c.body.filter((p: any) => p.type === "work");
        const done = c.actionLog?.upgradeController ? work.length : 0;
        spent += done;
        parts += work.length;
        boosted += work.filter((p: any) => p.boost).length;
      }
      busy += findAll(sim, "lab").filter(l => l.cooldownTime >= sim.gameTime).length;
    }
    last = now;
  });
  return { points, spent, perEnergy: points / spent, boosted: boosted / parts, busy: busy / (3 * WINDOW) };
}

describe("ops boost: upgraders stop at a lab on their way to work", function () {
  this.timeout(120000);
  const bot = opsBot("ops-boost");

  it("with GH the same room upgrades at least 40% more per energy, and more in all", () => {
    const [plain, boosted] = [{}, { GH: 6000 }].map(goods => {
      const sim = world(bot.file, goods);
      const m = measure(sim);
      assert.equal(sim.errors.length, 0, sim.errors[0]);
      return m;
    });
    if (process.env.SHOW) console.log(plain, boosted);
    assert.closeTo(plain.perEnergy, 1, 0.02, "the yardstick is off");
    assert.isAtLeast(boosted.perEnergy, 1.4 * plain.perEnergy);
    assert.isAtLeast(boosted.points, 1.25 * plain.points, "the detour ate the gain");
    assert.isAbove(boosted.boosted, 0.85);
  });

  it("labs that are reacting make way for it and go on afterwards", () => {
    const sim = world(bot.file, { GH: 6000, O: 20000, H: 20000 }, { OH: 40 });
    const m = measure(sim);
    if (process.env.SHOW) console.log(m);
    assert.isAtLeast(m.perEnergy, 1.4);
    assert.isAbove(m.busy, 0.85, "the labs lost too much time");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("one that runs out of time drops its load and goes to work", () => {
    const sim = world(bot.file, { GH: 6000 });
    let late: any = null;
    let points = 0;
    runFor(sim, 900, () => {
      const c = late ?? upgraders(sim).find((u: any) => u.store.GH > 0);
      if (c && !late) sim.memoryData.creeps[c.name].boostBy = 1;
      late = c;
      if (late && upgraders(sim).some((u: any) => u.name === late.name && u.actionLog?.upgradeController)) points++;
    });
    assert.isOk(late, "nobody fetched a boost");
    assert.isAbove(points, 100, "it never got to work");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("without energy in the terminal the first go unboosted, and energy is brought for the next", () => {
    const sim = world(bot.file, { GH: 6000 });
    find(sim, "terminal")!.store.energy = 0;
    let first: any = null;
    let later = false;
    runFor(sim, 1500, () => {
      const crew = upgraders(sim);
      first = first ?? (crew[0] && { name: crew[0].name });
      later = later || crew.some((c: any) => c.name !== first.name && c.body.some((p: any) => p.boost));
      const c = crew.find((u: any) => u.name === first?.name);
      if (c?.actionLog?.upgradeController) first.worked = c.body.some((p: any) => p.boost) ? "boosted" : "plain";
    });
    assert.equal(first.worked, "plain");
    assert.isTrue(later, "no energy ever reached the lab");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});

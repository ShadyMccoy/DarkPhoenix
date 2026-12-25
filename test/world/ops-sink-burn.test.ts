import { assert } from "chai";
import { haulHorizon } from "../../src/ops/planner";
import { UPGRADE_POWER } from "../../src/primitives";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, rangeTo, runFor } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const CTRL = { x: 25, y: 10 };
const MINER = ["work", "work", "work", "work", "work", "move"];
const HAULER = [...Array(5).fill("carry"), ...Array(5).fill("move")];
const UPGRADER = ["work", "work", "work", "carry", "move", "move"];
const UPGRADER_WORK = UPGRADER.filter(p => p === "work").length;

function world(botFile: string, pile = 0, extra: object[] = []) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { _id: "c1", type: "controller", ...CTRL, owned: true, level: 2, progress: 0 },
    { _id: "s1", type: "source", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(5, { level: 2, energy: 50 }),
    // A finished estate: the bank the bridge draws from and the source's container.
    { type: "container", x: 25, y: 23, energy: 1000 },
    { type: "container", x: 39, y: 24, energy: 0 },
    { type: "creep", name: "m1", body: MINER, x: 39, y: 25, ttl: 1500 },
    { type: "creep", name: "h1", body: HAULER, x: 28, y: 25, ttl: 1500 },
    { type: "creep", name: "u1", body: UPGRADER, x: 25, y: 12, ttl: 1500 },
    ...(pile ? [{ type: "energy", resourceType: "energy", x: 25, y: 12, energy: pile }] : []),
    ...extra
  ]);
  sim.memoryData.creeps = {
    m1: { job: "mine:src:s1", arrived: true },
    h1: { job: "haul:src:s1->spawn:W0N0", arrived: true },
    u1: { job: "upgrade:ctrl:c1", arrived: true }
  };
  // No estate is being built: a site would take the surplus before the sink does.
  // The bank is topped up, so what the bridge delivers is limited by the plan alone.
  const tick = sim.tick.bind(sim);
  sim.tick = () => {
    for (const o of objects(sim)) if (o.type === "container" && o.x === 25) o.store.energy = 2000;
    for (const [id, o] of Object.entries<any>(sim.roomObjects)) if (o.type === "constructionSite") delete sim.roomObjects[id];
    tick();
  };
  return sim;
}

const jobOf = (sim: any, name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";

/** The room is spawn-bound: no upgrader beyond the first ever arrives, and nothing else
 * (no builder) takes the surplus meant for the controller. */
function holdOneUpgrader(sim: any): void {
  for (const c of objects(sim)) {
    if (c.type !== "creep" || c.name === "u1" || !/^(upgrade|build):/.test(jobOf(sim, c.name))) continue;
    delete sim.roomObjects[c._id];
    for (const s of objects(sim)) if (s.spawning?.name === c.name) s.spawning = null;
  }
}

const pileAtCtrl = (sim: any): number =>
  objects(sim)
    .filter(o => o.type === "energy" && rangeTo(o, CTRL) <= 3)
    .reduce((sum, o) => sum + (o.energy ?? o.amount ?? 0), 0);

const upgradeWork = (sim: any): number =>
  objects(sim)
    .filter(o => o.type === "creep" && jobOf(sim, o.name).startsWith("upgrade:"))
    .reduce((sum, o) => sum + o.body.filter((p: any) => p.type === "work").length, 0);

/** The bridge hauler's horizon, from the body and leg the plan itself chose. */
function bridgeHorizon(sim: any): number | undefined {
  const op = plan(sim, ROOM)?.ops.find((o: any) => o.id === "haul:spawn:W0N0->ctrl:c1");
  return op && haulHorizon(op.body, op.inputs.dist);
}

const BURN = UPGRADER_WORK * UPGRADE_POWER;

describe("ops sink burn", function () {
  this.timeout(120000);
  const bot = opsBot("ops-sink-burn");

  it("one upgrader on a source sized for three: the controller pile stays under what it can burn", () => {
    const sim = world(bot.file);
    let worst = 0;
    let horizon = 0;
    runFor(sim, 1000, () => {
      holdOneUpgrader(sim);
      horizon = Math.max(horizon, bridgeHorizon(sim) ?? 0);
      worst = Math.max(worst, pileAtCtrl(sim));
    });
    // A horizon of burn, then a bridge hauler's full rate until the next plan, then its load.
    const bound = BURN * horizon + 25 * 10 + 250;
    assert.deepEqual(sim.errors, []);
    assert.isAtMost(worst, bound, `controller pile reached ${worst}`);
  });

  it("a 5000 pile at the controller is supply: no bridge hauler until it drains to the horizon", () => {
    const sim = world(bot.file, 5000);
    const seen = new Set(["h1"]);
    const bought: { pile: number; work: number }[] = [];
    let horizon = 0;
    runFor(sim, 1400, () => {
      horizon = Math.max(horizon, bridgeHorizon(sim) ?? 0);
      for (const c of objects(sim)) {
        if (c.type !== "creep" || seen.has(c.name) || !jobOf(sim, c.name).includes("->ctrl:")) continue;
        seen.add(c.name);
        bought.push({ pile: pileAtCtrl(sim), work: upgradeWork(sim) });
      }
    });
    assert.deepEqual(sim.errors, []);
    assert.isAbove(bought.length, 0, "the bridge was never bought once the pile drained");
    // The burn the plan saw includes upgraders bought meanwhile.
    const early = bought.filter(b => b.pile > b.work * UPGRADE_POWER * horizon);
    assert.deepEqual(early, [], "bought a bridge hauler over a standing pile");
  });

  it("a standing pile buys no hauler straight from a source into the controller either", () => {
    // Enough sources that the plan sends some of them past the spawn.
    const sim = world(bot.file, 5000, [
      { _id: "s2", type: "source", x: 10, y: 10 },
      { _id: "s3", type: "source", x: 40, y: 8 },
      { _id: "s4", type: "source", x: 40, y: 40 }
    ]);
    let planned = 0;
    const held = new Set<number>();
    runFor(sim, 500, () => {
      const direct = (plan(sim, ROOM)?.ops ?? []).filter((o: any) => /^haul:src:\w+->ctrl:c1$/.test(o.id));
      planned = Math.max(planned, direct.length);
      for (const o of direct) {
        const living = objects(sim).filter(c => c.type === "creep" && jobOf(sim, c.name) === o.id).length;
        if (pileAtCtrl(sim) > 1000) held.add(o.target - living);
      }
    });
    assert.deepEqual(sim.errors, []);
    assert.isAbove(planned, 0, "the plan never routed a source past the spawn");
    assert.isAtMost(Math.max(...held), 0, "ordered a hauler into a controller that already holds a pile");
  });

  it("what the ledger books into the controller stays within what it books out", () => {
    const sim = world(bot.file);
    const windows: { haul: number; up: number }[] = [];
    let last: unknown;
    runFor(sim, 1200, () => {
      holdOneUpgrader(sim);
      const lines = sim.memoryData.opsVariance?.[ROOM];
      if (!lines || lines === last || JSON.stringify(lines) === JSON.stringify(last)) return;
      last = lines;
      const into = lines.filter((v: any) => /haul|roadHaul/.test(v.kind) && v.id.includes("->ctrl:"));
      const out = lines.filter((v: any) => v.kind === "upgrade");
      windows.push({
        haul: into.reduce((s: number, v: any) => s + v.actual, 0),
        up: out.reduce((s: number, v: any) => s + v.actual, 0)
      });
    });
    assert.isAtLeast(windows.length, 8);
    const settled = windows.slice(2);
    const mean = (k: "haul" | "up") => settled.reduce((s, w) => s + w[k], 0) / settled.length;
    assert.isAtLeast(mean("up"), BURN * 0.6, `upgrader starved: ${JSON.stringify(settled)}`);
    assert.isAtMost(mean("haul"), mean("up") * 1.5, `hauled more than burnt: ${JSON.stringify(settled)}`);
  });
});

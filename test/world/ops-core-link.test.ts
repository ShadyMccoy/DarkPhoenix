import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../../test/sim/fastSim");

const ROOM = "W0N0";
const TERRAIN = BORDERED_TERRAIN;

/** RCL7 core around post (26,25), one source link near the spawn and one near the controller. */
function world(botFile: string) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, TERRAIN, [
    { type: "controller", x: 25, y: 8, owned: true, level: 7, progress: 0 },
    { type: "link", x: 25, y: 10 },
    { type: "spawn", name: "Spawn1", x: 25, y: 24, energy: 300 },
    { type: "storage", x: 25, y: 26, energy: 5000 },
    { type: "link", x: 27, y: 24 },
    { type: "source", x: 9, y: 25 },
    { type: "link", x: 11, y: 25 },
    { type: "source", x: 43, y: 10 },
    { type: "link", x: 41, y: 10 },
    ...extensions(50, { level: 7, energy: 100 })
  ]);
  return sim;
}

describe("ops core link", function () {
  this.timeout(120000);
  const bot = opsBot("ops-core-link");

  it("wires surplus source links straight to ctrl while keeping primary source->spawn and spawn->ctrl", () => {
    const sim = world(bot.file);
    const wires = new Set<string>();
    const plans: { wires: string[]; hasOpenSite: boolean }[] = [];
    let lastPlanTick = -1;
    for (let i = 0; i < 1500; i++) {
      const hasOpenSite = objects(sim).some(o => o.type === "constructionSite" && o.room === ROOM);
      sim.tick();
      const p = plan(sim, ROOM);
      if (!p || p.tick === lastPlanTick) continue;
      lastPlanTick = p.tick;
      const tickWires: string[] = [];
      for (const op of p.ops) {
        if (op.kind !== "link") continue;
        const end = (id: string) => (id.startsWith("src:") ? "source" : id.split(":")[0]);
        const wire = `${end(op.inputs.supply.at)}->${end(op.inputs.toNodeId)}`;
        wires.add(wire);
        tickWires.push(wire);
      }
      plans.push({ wires: tickWires, hasOpenSite });
    }
    assert.sameMembers([...wires], ["source->spawn", "source->ctrl", "spawn->ctrl"]);
    assert.isTrue(
      plans.some(
        ({ wires: tw }) => tw.includes("source->spawn") && tw.includes("source->ctrl") && tw.includes("spawn->ctrl")
      ),
      "expected spawn->ctrl to coexist alongside source->spawn and direct source->ctrl"
    );
    const unblocked = plans.filter(({ wires: tw, hasOpenSite }) => !hasOpenSite && tw.includes("spawn->ctrl"));
    assert.isNotEmpty(unblocked, "expected at least one plan with spawn->ctrl and no open construction site");
    const doubleHops = unblocked.filter(({ wires: tw }) => tw.filter(w => w === "source->spawn").length > 1);
    assert.isEmpty(doubleHops, "expected no unnecessary double-hop when no construction site reserves spawn inflow");
  });
});

describe("ops teller in a room", function () {
  this.timeout(120000);
  const bot = opsBot("ops-post");

  it("is born on the post, never leaves it, and keeps spawn and controller supplied", () => {
    const sim = world(bot.file);
    const tellers = new Map<string, Set<string>>();
    const allObjs = objects(sim);
    const exts = allObjs.filter(o => o.type === "extension");
    const controllerLink = allObjs.find(o => o.type === "link" && o.x === 25 && o.y === 10)!;
    const spawn = allObjs.find(o => o.type === "spawn")!;
    let fed = 0;
    let spawnShort = 0;
    for (let i = 0; i < 4000; i++) {
      sim.tick();
      for (let ei = 0; ei < exts.length; ei++) exts[ei].store.energy = 100;
      for (const id in sim.roomObjects) {
        const o = sim.roomObjects[id];
        if (o && o.type === "creep" && !o.spawning && !o.body.some((p: any) => p.type === "move")) {
          let set = tellers.get(o._id);
          if (!set) {
            set = new Set();
            tellers.set(o._id, set);
          }
          set.add(`${o.x},${o.y}`);
        }
      }
      if (controllerLink.store.energy > 0) fed++;
      if (i > 500 && spawn.store.energy < 100 && !spawn.spawning) spawnShort++;
    }
    assert.isAtLeast(tellers.size, 2, "expected a teller and its replacement");
    for (const tiles of tellers.values()) assert.deepEqual([...tiles], ["26,25"]);
    assert.isAbove(fed, 2000, "controller link sat empty");
    assert.isBelow(spawnShort, 200, "spawn left empty");
    assert.equal(sim.errors.length, 0);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, find, objects, opsBot, plan, rangeTo, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { RAW_MINERAL_CREDIT_CAP } = require("../sim/profit");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const MINERAL = { x: 37, y: 13 };

function rcl8Room(botFile: string, extra: object[] = []) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 8, progress: 0 },
    { type: "source", x: 15, y: 25 },
    { type: "source", x: 25, y: 38 },
    { type: "mineral", ...MINERAL, mineralType: "H", mineralAmount: 70000, density: 3 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "spawn", name: `${ROOM}-spawn2`, x: 22, y: 22, energy: 300 },
    { type: "storage", x: 25, y: 23, energy: 100000 },
    ...extensions(60, { energy: 200, level: 8 }),
    ...extra
  ]);
  return sim;
}

describe("ops mineral harvest", function () {
  this.timeout(120000);
  const bot = opsBot("ops-mineral-harvest");

  it("at RCL8 with spare capacity, builds an extractor and container and lands mineral in storage", () => {
    const sim = rcl8Room(bot.file);
    assert.isTrue(
      runUntil(sim, 1000, () => objects(sim).some(o => o.type === "extractor")),
      "never built an extractor"
    );
    assert.isTrue(
      runUntil(sim, 1000, () => (find(sim, "storage")?.store?.H ?? 0) >= 80),
      "never landed harvested mineral in storage"
    );
    assert.isTrue(
      runUntil(sim, 1000, () => objects(sim).some(o => o.type === "container" && rangeTo(o, MINERAL) === 1)),
      "never built a mineral container beside the mineral"
    );
    assert.deepEqual(sim.errors, []);
  });

  it("does not harvest when storage already holds RAW_MINERAL_CREDIT_CAP", () => {
    const sim = rcl8Room(bot.file, []);
    const st = find(sim, "storage")!;
    st.store.H = RAW_MINERAL_CREDIT_CAP;
    runFor(sim, 300);
    assert.isUndefined(find(sim, "extractor"), "offered extractor despite reaching 50k mineral cap");
    const p = plan(sim, ROOM);
    assert.isFalse(
      (p?.ops ?? []).some((o: any) => o.kind === "mineMineral" || o.kind === "haulMineral"),
      "planned mineral ops despite 50k cap"
    );
    assert.deepEqual(sim.errors, []);
  });

  it("stops mineral mining cleanly when mineralAmount hits zero while draining container stock", () => {
    const sim = rcl8Room(bot.file, [
      { type: "extractor", ...MINERAL, user: "bot" },
      { type: "container", x: MINERAL.x - 1, y: MINERAL.y }
    ]);
    assert.isTrue(
      runUntil(sim, 800, () => (find(sim, "storage")?.store?.H ?? 0) >= 40),
      "never started mineral delivery"
    );
    const min = find(sim, "mineral")!;
    const cont = objects(sim).find(o => o.type === "container" && rangeTo(o, MINERAL) === 1)!;
    min.mineralAmount = 0;
    cont.store.H = 120;
    assert.isTrue(
      runUntil(sim, 100, () => {
        const p = plan(sim, ROOM);
        return p && !(p.ops ?? []).some((o: any) => o.kind === "mineMineral");
      }),
      "never dropped mineMineral after depletion"
    );
    assert.isTrue(
      runUntil(sim, 300, () => (cont.store?.H ?? 0) === 0),
      "never drained remaining container mineral after depletion"
    );
    assert.deepEqual(sim.errors, []);
  });

  it("does not build an extractor at RCL6/7 when storage energy is below 6000", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 7, progress: 0 },
      { type: "source", x: 15, y: 25 },
      { type: "source", x: 25, y: 38 },
      { type: "mineral", ...MINERAL, mineralType: "H", mineralAmount: 70000, density: 3 },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "spawn", name: `${ROOM}-spawn2`, x: 22, y: 22, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 800 },
      ...extensions(45, { energy: 100, level: 7 })
    ]);
    runFor(sim, 300);
    assert.isUndefined(find(sim, "extractor"), "offered extractor at RCL7 with low storage energy");
    assert.deepEqual(sim.errors, []);
  });

  it("with a terminal, the pair delivers minerals to it, also when storage is full", () => {
    const sim = rcl8Room(bot.file, [
      { type: "extractor", ...MINERAL, user: "bot" },
      { type: "container", x: MINERAL.x - 1, y: MINERAL.y },
      { type: "terminal", x: 27, y: 23, energy: 10000 }
    ]);
    const st = find(sim, "storage")!;
    assert.isTrue(
      runUntil(sim, 800, () =>
        objects(sim).some(o => o.type === "creep" && sim.memoryData.creeps?.[o.name!]?.job?.startsWith("haulMineral:") && (o.store?.H ?? 0) > 0)
      ),
      "the hauler never picked up mineral"
    );
    st.store.O = 1000000 - (st.store.energy ?? 0);
    assert.isTrue(
      runUntil(sim, 200, () => (find(sim, "terminal")?.store?.H ?? 0) >= 40),
      "never delivered mineral to terminal when storage was full"
    );
    assert.deepEqual(sim.errors, []);
  });
});

import { assert } from "chai";
import { SPAWN_HEADROOM } from "../../src/ops/planner";
import { SPAWN_RATE } from "../../src/primitives";
import { fillerBody, fillerCount } from "../../src/sizing";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const BANK = { x: 25, y: 23 };
const CTRL = { x: 25, y: 10 };

const RIM_SOURCES = [
  { x: 10, y: 3 },
  { x: 40, y: 3 },
  { x: 18, y: 3 },
  { x: 32, y: 3 },
  { x: 3, y: 10 },
  { x: 46, y: 10 },
  { x: 3, y: 20 },
  { x: 46, y: 20 },
  { x: 3, y: 30 },
  { x: 46, y: 30 },
  { x: 3, y: 42 },
  { x: 46, y: 42 },
  { x: 14, y: 46 },
  { x: 36, y: 46 }
];

const bodyOf = (w: number, c: number, m: number): string[] => [
  ...Array(w).fill("work"),
  ...Array(c).fill("carry"),
  ...Array(m).fill("move")
];

const jobOf = (sim: any, name: string): string => sim.memoryData.creeps?.[name]?.job ?? "";

const directCtrlHauls = (p: any): number =>
  p.ops.filter(
    (o: any) =>
      (o.kind === "haul" || o.kind === "roadHaul") &&
      o.inputs.supply.at.startsWith("src:") &&
      o.inputs.toNodeId.startsWith("ctrl:")
  ).length;

describe("ops planner admission, multi-filler priority, and non-post core", function () {
  this.timeout(60000);
  const bot = opsBot("ops-ms12-admission");

  it("hires extension fillers, wires source links via core without a teller post, and spawns filler #2 ahead of extra sinks", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const sx = 25;
    const sy = 25;
    const objs: any[] = [
      { type: "controller", x: 45, y: 25, owned: true, level: 7, progress: 0 },
      { type: "spawn", x: sx, y: sy, name: "Sp1", energy: 300 },
      { type: "spawn", x: sx - 2, y: sy, name: "Sp2", energy: 300 },
      { type: "storage", x: sx - 2, y: sy - 2, energy: 100000 },
      { type: "link", x: sx + 2, y: sy - 1, energy: 0 },
      { type: "link", x: 43, y: 25, energy: 0 },
      { _id: "s0", type: "source", x: 6, y: 15 },
      { type: "link", x: 8, y: 15, energy: 0 },
      { _id: "s1", type: "source", x: 6, y: 35 },
      { type: "link", x: 8, y: 35, energy: 0 }
    ];
    const occ = new Set(objs.map(o => `${o.x},${o.y}`));
    objs.push(...extensions(60, { level: 7, energy: 100 }).filter(e => !occ.has(`${e.x},${e.y}`)).slice(0, 50));
    objs.push(
      { type: "creep", name: "m0", body: bodyOf(5, 1, 1), x: 7, y: 15 },
      { type: "creep", name: "t0", body: bodyOf(0, 8, 4), x: sx, y: sy - 1 },
      { type: "creep", name: "f0", body: bodyOf(0, 8, 8), x: sx - 3, y: sy - 2 },
      { type: "creep", name: "b0", body: bodyOf(0, 20, 20), x: 35, y: 25 },
      { type: "creep", name: "u0", body: bodyOf(15, 1, 1), x: 44, y: 25 }
    );
    sim.addRoom(ROOM, BORDERED_TERRAIN, objs);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", arrived: true },
      t0: { job: `haul:spawn:${ROOM}->spawn:${ROOM}`, arrived: true },
      f0: { job: `fill:spawn:${ROOM}`, arrived: true },
      b0: { job: `haul:spawn:${ROOM}->ctrl:${ROOM}`, arrived: true },
      u0: { job: `upgrade:ctrl:${ROOM}`, arrived: true }
    };
    sim.tick();

    const p = plan(sim, ROOM);
    const fillOp = p.ops.find((o: any) => o.kind === "fill");
    const estate = 2 * 300 + 50 * 100;
    const expectedCount = fillerCount(fillerBody(estate, estate)!, estate, 2, 100, 6);
    assert.exists(fillOp, "non-post core room suppressed extension fillers");
    assert.equal(fillOp.target, expectedCount, "planned filler count did not match fillerCount");

    const wires = p.ops
      .filter((o: any) => o.kind === "link")
      .map((o: any) => `${o.inputs.supply.at.split(":")[0]}->${o.inputs.toNodeId.split(":")[0]}`);
    assert.include(wires, "src->spawn", "source links bypassed core link without teller post");
    assert.include(wires, "src->ctrl", "surplus source link double-hopped through core link despite ctrl headroom");
    assert.include(wires, "spawn->ctrl", "core link stopped forwarding to controller link");
    assert.lengthOf(
      wires.filter((w: string) => w === "src->spawn"),
      1,
      "expected only primary source link on core link when ctrl link has headroom"
    );

    const born = objects(sim).filter(o => o.type === "creep" && !["m0", "t0", "f0", "b0", "u0"].includes(o.name));
    const jobs = born.map(c => jobOf(sim, c.name));
    assert.isTrue(
      jobs.some(j => j.startsWith("fill:")),
      `expected filler #2 before extra bridges/upgraders, got ${jobs.join(", ")}`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("keeps surplus sources routed to controller when dueBill exceeds estate cap or during storage-backed refill dips", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const objs: any[] = [
      { _id: "c0", type: "controller", ...CTRL, owned: true, level: 4, progress: 0 },
      ...RIM_SOURCES.slice(0, 4).map((p, k) => ({ _id: `s${k}`, type: "source", ...p })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { _id: "bank", type: "storage", ...BANK, energy: 0 },
      ...extensions(20, { level: 4, energy: 50 })
    ];
    for (let k = 0; k < 4; k++) {
      objs.push({
        type: "creep",
        name: `m${k}`,
        body: bodyOf(5, 0, 1),
        x: RIM_SOURCES[k].x,
        y: RIM_SOURCES[k].y + 1,
        ttl: k < 3 ? 60 : 1400
      });
    }
    objs.push({ type: "creep", name: "h0", body: bodyOf(0, 8, 8), x: SPAWN.x, y: SPAWN.y - 4, ttl: 1400 });
    sim.addRoom(ROOM, BORDERED_TERRAIN, objs);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", arrived: true },
      m1: { job: "mine:src:s1", arrived: true },
      m2: { job: "mine:src:s2", arrived: true },
      m3: { job: "mine:src:s3", arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, arrived: true }
    };
    sim.tick();

    const toCtrlAtCap = directCtrlHauls(plan(sim, ROOM));
    assert.isAtLeast(toCtrlAtCap, 2, `dueBill > cap flipped every source to spawn (only ${toCtrlAtCap} ->ctrl)`);

    let kept = 4;
    for (const o of objects(sim)) {
      if (o.type === "extension") {
        o.store.energy = kept > 0 ? 50 : 0;
        kept--;
      } else if (o.type === "storage") {
        o.store.energy = 5000;
      } else if (o.type === "creep" && (o.name === "m1" || o.name === "m2")) {
        (o as any).ageTime = sim.gameTime + 1400;
      }
    }
    delete sim.globals.opsPlans[ROOM];
    sim.tick();

    const toCtrlWithBank = directCtrlHauls(plan(sim, ROOM));
    assert.isAtLeast(
      toCtrlWithBank,
      2,
      `transient refill dip with 5k banked flipped sources to spawn (only ${toCtrlWithBank} ->ctrl)`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("stops admitting rim sources before filler load and upgrader walk loss breach spawn headroom", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { _id: "c0", type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
      ...RIM_SOURCES.map((p, k) => ({ _id: `s${k}`, type: "source", ...p })),
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { _id: "bank", type: "storage", ...BANK, energy: 0 },
      ...extensions(50, { level: 7, energy: 100 }),
      { type: "creep", name: "m0", body: bodyOf(5, 1, 1), x: RIM_SOURCES[0].x, y: RIM_SOURCES[0].y + 1 },
      { type: "creep", name: "h0", body: bodyOf(0, 8, 8), x: SPAWN.x, y: SPAWN.y - 4 },
      { type: "creep", name: "f0", body: bodyOf(0, 8, 8), x: BANK.x - 1, y: BANK.y }
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", arrived: true },
      h0: { job: `haul:src:s0->spawn:${ROOM}`, arrived: true },
      f0: { job: `fill:spawn:${ROOM}`, arrived: true }
    };
    sim.tick();

    const p = plan(sim, ROOM);
    const admitted = p.ops.filter((o: any) => o.kind === "mine").length;
    assert.isBelow(admitted, RIM_SOURCES.length, `admitted all ${admitted} rim sources despite headroom cap`);
    assert.isAtMost(admitted, 12, `over-admitted ${admitted} rim sources on 1 spawn`);
    assert.isAtMost(p.expectedSpawnLoad / SPAWN_RATE, SPAWN_HEADROOM, "expected spawn load exceeded headroom");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});

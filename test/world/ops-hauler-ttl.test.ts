/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { loadedTripTicks } from "../../src/primitives";
import { BORDERED_TERRAIN, SimObject, extensions, objects, opsBot, plan, rangeTo, runFor, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 10, y: 25 };
const SOURCE = { x: 40, y: 25 };
const MINER = ["work", "work", "work", "work", "work", "carry", "move"];
const LIGHT = [...Array(6).fill("carry"), ...Array(6).fill("move")];
const HEAVY = [...Array(6).fill("carry"), ...Array(3).fill("move")];

interface HaulerSpec {
  body: string[];
  ttl: number;
  energy?: number;
  x?: number;
  y?: number;
}

function roadLine(x0: number, y0: number, x1: number, y1: number): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let x = x0;
  let y = y0;
  for (;;) {
    x += Math.sign(x1 - x);
    y += Math.sign(y1 - y);
    if (Math.max(Math.abs(x - x1), Math.abs(y - y1)) <= 1) return out;
    out.push({ type: "road", x, y });
  }
}

function singleTripWorld(
  botFile: string,
  hauler: HaulerSpec,
  opts: { pile?: number; terrain?: string[]; extra?: Record<string, unknown>[] } = {}
) {
  const pile = opts.pile ?? 1500;
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const roomObjs: Record<string, unknown>[] = [
    { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
    { type: "source", _id: "s0", ...SOURCE },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 200 },
    { type: "creep", name: "m1", body: MINER, x: SOURCE.x - 1, y: SOURCE.y },
    {
      type: "creep",
      name: "h1",
      x: hauler.x ?? SOURCE.x - 2,
      y: hauler.y ?? SOURCE.y,
      body: hauler.body,
      ttl: hauler.ttl,
      ...(hauler.energy === undefined ? {} : { energy: hauler.energy })
    },
    ...(opts.extra ?? [])
  ];
  if (pile > 0) {
    roomObjs.push({ type: "energy", x: SOURCE.x - 1, y: SOURCE.y + 1, energy: pile, resourceType: "energy" });
  }
  sim.addRoom(ROOM, opts.terrain ?? BORDERED_TERRAIN, roomObjs);
  return sim;
}

const creep = (sim: any, name: string): SimObject | undefined =>
  objects(sim).find(o => o.type === "creep" && o.name === name);

function watchLife(sim: any, ticks: number) {
  let peak = 0;
  let last = 0;
  let job = "";
  let moves = 0;
  let minX = Infinity;
  let prevX = -1;
  let prevY = -1;
  runUntil(sim, ticks, () => {
    const h = creep(sim, "h1");
    if (!h) return true;
    if (prevX >= 0 && (h.x !== prevX || h.y !== prevY)) moves++;
    prevX = h.x;
    prevY = h.y;
    minX = Math.min(minX, h.x);
    last = h.store.energy;
    peak = Math.max(peak, last);
    job = sim.memoryData.creeps?.h1?.job ?? job;
    return false;
  });
  return { peak, buried: last, job, moves, minX };
}

describe("ops hauler end-of-life trip guard", function () {
  this.timeout(120000);
  const bot = opsBot("ops-hauler-ttl");

  it("derives loaded trip ticks from active carry/move pace and roadHaul terminal off-road steps", () => {
    assert.equal(loadedTripTicks(0, 6, 6, 29, false), 31, "1C:1M plain: 29 steps + pickup + transfer");
    assert.equal(loadedTripTicks(0, 6, 3, 29, false), 60, "2C:1M unpaved: 29 * 2 + 2");
    assert.equal(loadedTripTicks(0, 6, 3, 29, true), 34, "2C:1M roadHaul: 29 * 1 + 2 + 3 terminal off-road");
    assert.equal(loadedTripTicks(0, 6, 6, 29, true), 31, "1C:1M on road pays no off-road fatigue");
  });

  it("skips loading and retires near the source without marching home empty when TTL cannot complete delivery", () => {
    const steps = rangeTo(SOURCE, SPAWN) - 1;
    const needed = loadedTripTicks(0, 6, 3, steps, false);
    const sim = singleTripWorld(bot.file, { body: HEAVY, ttl: 40 });
    assert.isBelow(40, needed);
    const { peak, buried, job, minX } = watchLife(sim, 55);
    assert.match(job, /^haul:.*->spawn:/, "assigned to spawn haul");
    assert.equal(peak, 0, "loaded energy it could not deliver");
    assert.equal(buried, 0);
    assert.isAtLeast(minX, SOURCE.x - 4, "marched all the way back to spawn empty");
    assert.equal(sim.errors.length, 0);
  });

  it("does not freeze an empty hauler at spawnNode before it reaches the source pickup ring", () => {
    const steps = rangeTo(SOURCE, SPAWN) - 1;
    const needed = loadedTripTicks(0, 6, 6, steps, false);
    const sim = singleTripWorld(bot.file, { body: LIGHT, ttl: needed - 5, x: SPAWN.x + 1, y: SPAWN.y });
    const { peak, buried, moves } = watchLife(sim, needed);
    assert.isAbove(moves, 10, "empty hauler froze at spawnNode instead of clearing the hub");
    assert.equal(peak, 0, "loaded energy once at source without enough TTL to return");
    assert.equal(buried, 0);
    assert.equal(sim.errors.length, 0);
  });

  it("loads and delivers a tight final trip without phantom slack discarding valid deliveries", () => {
    const steps = rangeTo(SOURCE, SPAWN) - 1;
    const ttl = loadedTripTicks(0, 6, 6, steps, false) + 2;
    const sim = singleTripWorld(bot.file, { body: LIGHT, ttl });
    const { peak, buried, job } = watchLife(sim, ttl + 10);
    assert.match(job, /^haul:.*->spawn:/, "assigned to spawn haul");
    assert.isAtLeast(peak, 300, "discarded a valid final trip");
    assert.equal(buried, 0, "died carrying energy");
    assert.equal(sim.errors.length, 0);
  });

  it("lets a 2C:1M roadHaul creep load and deliver at ttl=40 where unpaved 2C:1M skips", () => {
    const steps = rangeTo(SOURCE, SPAWN) - 1;
    const ttl = 40;
    assert.isAbove(ttl, loadedTripTicks(0, 6, 3, steps, true));
    assert.isBelow(ttl, loadedTripTicks(0, 6, 3, steps, false));
    const filler = [...Array(8).fill("carry"), ...Array(8).fill("move")];
    const sim = singleTripWorld(
      bot.file,
      { body: HEAVY, ttl },
      {
        extra: [
          ...extensions(20, { level: 4, energy: 50 }),
          { type: "container", x: SPAWN.x + 1, y: SPAWN.y, energy: 0 },
          ...roadLine(SOURCE.x, SOURCE.y, SPAWN.x + 1, SPAWN.y),
          { type: "creep", name: "f1", body: filler, x: SPAWN.x, y: SPAWN.y + 1, ttl: 800 },
          { type: "creep", name: "f2", body: filler, x: SPAWN.x + 1, y: SPAWN.y + 1, ttl: 800 }
        ]
      }
    );
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      f1: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true },
      f2: { job: `fill:spawn:${ROOM}`, opRoom: ROOM, arrived: true }
    };
    const ctrl = objects(sim).find(o => o.type === "controller")!;
    ctrl.level = 4;
    const sp = objects(sim).find(o => o.type === "spawn")!;
    sp.store.energy = 300;
    const { peak, buried, job } = watchLife(sim, ttl + 10);
    assert.match(job, /^roadHaul:.*->spawn:/, "assigned to paved roadHaul");
    assert.isAtLeast(peak, 300, "discarded a valid 2C:1M roadHaul trip");
    assert.equal(buried, 0, "died carrying energy on paved road");
    assert.equal(sim.errors.length, 0);
  });

  it("departs early when already part-loaded and TTL approaches loaded delivery time", () => {
    const sim = singleTripWorld(bot.file, { body: HEAVY, ttl: 75, energy: 100 }, { pile: 0 });
    objects(sim).find(o => o.type === "controller")!.level = 2;
    objects(sim).find(o => o.type === "spawn")!.store.energy = 300;
    const { peak, buried } = watchLife(sim, 85);
    assert.equal(peak, 100, "kept loading instead of departing early with its partial load");
    assert.equal(buried, 0, "waited at the source for a full load until expiring");
    assert.equal(sim.errors.length, 0);
  });

  it("preserves local spawn/extension tendering by a low-TTL RCL2 bridge hauler at spawnNode", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { _id: "ctrl0", type: "controller", x: 44, y: 25, owned: true, level: 2, progress: 0 },
      { _id: "s0", type: "source", x: 8, y: 18 },
      {
        type: "spawn",
        name: "Spawn1",
        ...SPAWN,
        energy: 150,
        spawning: { name: "busy", needTime: 30, remainingTime: 30 }
      },
      { type: "extension", x: 10, y: 27, level: 2, energy: 0 },
      { type: "energy", x: 11, y: 25, energy: 150, resourceType: "energy" },
      { type: "creep", name: "m1", body: ["work", "work", "work", "work", "work", "move"], x: 8, y: 19, ttl: 800 },
      { type: "creep", name: "sh1", body: ["carry", "carry", "carry", "move", "move", "move"], x: 8, y: 20, ttl: 800 },
      { type: "creep", name: "u1", body: ["work", "work", "carry", "move"], x: 42, y: 25, ttl: 800 },
      { type: "creep", name: "h1", body: ["carry", "carry", "move", "move"], x: 11, y: 25, ttl: 15 }
    ]);
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      sh1: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true },
      u1: { job: "upgrade:ctrl:ctrl0", opRoom: ROOM, arrived: true },
      h1: { job: `haul:spawn:${ROOM}->ctrl:ctrl0`, opRoom: ROOM, arrived: true, d: false }
    };
    const { buried, job } = watchLife(sim, 25);
    const spawn = objects(sim).find(o => o.type === "spawn")!;
    const ext = objects(sim).find(o => o.type === "extension")!;
    assert.equal(job, `haul:spawn:${ROOM}->ctrl:ctrl0`, "kept bridge haul assignment");
    assert.isAtLeast(
      spawn.store.energy + ext.store.energy,
      290,
      "low-TTL bridge hauler did not tender local spawn/extension"
    );
    assert.equal(buried, 0, "died carrying energy while tendering");
    assert.equal(sim.errors.length, 0);
  });

  it("buries minimal energy while holding productive CP+B, low rot, and bounded spawnIdle across generations", () => {
    // Extended to 4800t so the t=2758..3015 2,400e spawn burst settles before measuring CP+B/t.
    const ticks = 4800;
    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 3, progress: 0 },
      { type: "source", x: 42, y: 25 },
      { type: "spawn", name: "Spawn1", x: 8, y: 25, energy: 300 },
      ...extensions(10, { level: 3, energy: 50 }),
      { type: "tower", x: 11, y: 28, energy: 1000 },
      { type: "container", x: 9, y: 24, energy: 500 }
    ]);

    const carried = new Map<string, number>();
    let buried = 0;
    let dead = 0;
    let idleFull = 0;
    runFor(sim, ticks, () => {
      const alive = new Set<string>();
      let energyNow = 0;
      let energyCap = 0;
      let spawnBusy = false;
      for (const o of objects(sim)) {
        if (o.type === "spawn") {
          if (o.spawning) spawnBusy = true;
          energyNow += o.store?.energy ?? 0;
          energyCap += 300;
        } else if (o.type === "extension") {
          energyNow += o.store?.energy ?? 0;
          energyCap += 50;
        } else if (o.type === "creep" && /^(haul|roadHaul):/.test(sim.memoryData.creeps?.[o.name]?.job ?? "")) {
          alive.add(o.name);
          carried.set(o.name, o.store.energy);
        }
      }
      if (!spawnBusy && energyCap > 0 && energyNow >= energyCap) idleFull++;
      for (const [name, energy] of [...carried]) {
        if (alive.has(name) || creep(sim, name)) continue;
        buried += energy;
        dead++;
        carried.delete(name);
      }
    });

    const audit = sim.getEnergyAudit(ROOM);
    const productive = (audit.upgraded ?? 0) + (audit.built ?? 0);
    const rotEt = (audit.pileDecay ?? 0) / ticks;
    const idleFullShare = idleFull / ticks;

    assert.isDefined(plan(sim, ROOM));
    assert.isAtLeast(dead, 2, "expected at least two hauler generations to expire");
    assert.equal(buried, 0, "haul tombstones buried energy");
    assert.isAtLeast(productive / ticks, 4.0, "productive CP+B/t regressed");
    assert.isAtMost(rotEt, 1.5, "pile rot/t spiked");
    assert.isAtMost(idleFullShare, 0.7, "spawn sat idle at full capacity");
    assert.equal(sim.errors.length, 0);
  });

  it("retires and skips starting an empty outbound trip on delivery when TTL covers loaded leg but not full round trip", () => {
    const steps = rangeTo(SOURCE, SPAWN) - 1;
    const loaded = loadedTripTicks(0, 6, 6, steps, false);
    const roundTrip = steps + loaded;
    const ttl = Math.floor((loaded + roundTrip) / 2);
    assert.isAbove(ttl, loaded);
    assert.isAtMost(ttl, roundTrip);
    const sim = singleTripWorld(bot.file, {
      body: LIGHT,
      ttl,
      x: SPAWN.x + 1,
      y: SPAWN.y,
      energy: 50
    });
    sim.memoryData.creeps = {
      m1: { job: "mine:src:s0", opRoom: ROOM, arrived: true },
      h1: { job: `haul:src:s0->spawn:${ROOM}`, opRoom: ROOM, arrived: true, d: true }
    };
    const startX = SPAWN.x + 1;
    sim.tick();
    const hAfter = creep(sim, "h1");
    assert.isDefined(hAfter);
    assert.equal(hAfter!.store.energy, 0, "expected hauler to deliver its 50e to spawn");
    assert.isTrue(
      Boolean(sim.memoryData.creeps?.h1?.retired),
      `expected retired=true when ttl=${ttl} <= roundTrip=${roundTrip} (loaded=${loaded})`
    );
    assert.equal(
      hAfter!.x,
      startX,
      `started empty outbound leg toward source on delivery tick (x=${startX}->${hAfter!.x}) with ttl=${ttl} <= roundTrip=${roundTrip}`
    );
    assert.equal(sim.errors.length, 0);
  });
});


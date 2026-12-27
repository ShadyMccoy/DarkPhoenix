import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, rangeTo } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };
const BANK = { x: 25, y: 23 };
const SOURCE = { x: 25, y: 40 };
const CTRL = { x: 25, y: 10 };
const CTRL_LINK = { x: 25, y: 12 };

const parts = (w: number, c: number, m: number): { type: string; hits: number }[] => [
  ...Array(w).fill({ type: "work", hits: 100 }),
  ...Array(c).fill({ type: "carry", hits: 100 }),
  ...Array(m).fill({ type: "move", hits: 100 })
];

function world(
  botFile: string,
  opts: {
    linkEnergy: number;
    haulerBody: { type: string; hits: number }[];
    haulerEnergy: number;
    haulerPos: { x: number; y: number };
    upgraders?: { name: string; w: number; x: number; y: number; energy?: number }[];
    extra?: object[];
  }
) {
  const sim = new FastSim({ botFile, logConsole: false, audit: true });
  const upgraders = opts.upgraders ?? [
    { name: "u0", w: 14, x: 24, y: 12, energy: 14 },
    { name: "u1", w: 14, x: 26, y: 12, energy: 14 },
    { name: "u2", w: 14, x: 24, y: 11, energy: 14 },
    { name: "u3", w: 14, x: 26, y: 11, energy: 14 }
  ];
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { _id: "ctrl0", type: "controller", ...CTRL, owned: true, level: 5, progress: 0 },
    { _id: "src0", type: "source", ...SOURCE },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
    { type: "storage", ...BANK, energy: 100000 },
    ...extensions(30, { level: 5, energy: 50 }),
    { type: "container", x: SOURCE.x, y: SOURCE.y - 1, energy: 500, freezeDecay: true },
    { _id: "cl0", type: "link", ...CTRL_LINK, energy: opts.linkEnergy },
    ...(opts.extra ?? []),
    { type: "creep", name: "m0", body: parts(5, 1, 1), x: SOURCE.x, y: SOURCE.y - 1, ttl: 1400 },
    { type: "creep", name: "f0", body: parts(0, 8, 8), x: BANK.x - 1, y: BANK.y, ttl: 1400 },
    {
      type: "creep",
      name: "bh0",
      body: opts.haulerBody,
      x: opts.haulerPos.x,
      y: opts.haulerPos.y,
      energy: opts.haulerEnergy,
      ttl: 1400
    },
    ...upgraders.map(u => ({
      type: "creep",
      name: u.name,
      body: parts(u.w, 1, 1),
      x: u.x,
      y: u.y,
      energy: u.energy ?? 0,
      ttl: 1400
    }))
  ]);
  sim.memoryData.creeps = {
    m0: { job: "mine:src:src0", arrived: true },
    f0: { job: `fill:spawn:${ROOM}`, arrived: true },
    bh0: { job: `haul:spawn:${ROOM}->ctrl:ctrl0`, arrived: true, d: true },
    ...Object.fromEntries(upgraders.map(u => [u.name, { job: "upgrade:ctrl:ctrl0", arrived: true }]))
  };
  const tick = sim.tick.bind(sim);
  sim.tick = () => {
    for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
      if (o && o.type === "constructionSite") delete sim.roomObjects[id];
    }
    tick();
  };
  return sim;
}

const findCreep = (sim: any, name: string) => objects(sim).find(o => o.type === "creep" && o.name === name);
const findLink = (sim: any) => objects(sim).find(o => o._id === "cl0");

describe("ops controller link dribble guard", function () {
  this.timeout(120000);
  const bot = opsBot("ops-ctrllink-dribble");

  it("16C16M hauler batches deposits into a nearly-full unfed ctrlLink instead of dribbling every tick", () => {
    const sim = world(bot.file, {
      linkEnergy: 744,
      haulerBody: parts(0, 16, 16),
      haulerEnergy: 800,
      haulerPos: { x: 25, y: 13 }
    });

    const batches: number[] = [];
    const smallDeliveries: number[] = [];
    let prevCarry = 800;
    let prevX = 25;
    let prevY = 13;
    let dribbleTicks = 0;
    let linkTransfers = 0;
    let returned = false;
    let maxPile = 0;
    const ctrlProgressStart = objects(sim).find(o => o._id === "ctrl0")!.progress;

    for (let t = 0; t < 20; t++) {
      sim.tick();
      const h = findCreep(sim, "bh0")!;
      const nowCarry = h.store?.energy ?? 0;
      const sent = prevCarry - nowCarry;
      if (sent > 0) {
        batches.push(sent);
        if (nowCarry > 0 && sent < 400 && prevX === h.x && prevY === h.y && rangeTo(h, CTRL_LINK) <= 1) {
          dribbleTicks++;
          smallDeliveries.push(sent);
        }
        if (rangeTo(h, CTRL_LINK) <= 1) linkTransfers++;
      }
      for (const p of objects(sim).filter(o => o.type === "energy" && rangeTo(o, CTRL) <= 3)) {
        if ((p.energy ?? 0) > maxPile) maxPile = p.energy;
      }
      if (nowCarry === 0 && h.y > 13) returned = true;
      prevCarry = nowCarry;
      prevX = h.x;
      prevY = h.y;
    }

    const ctrlProgressGain = objects(sim).find(o => o._id === "ctrl0")!.progress - ctrlProgressStart;
    assert.deepEqual(sim.errors, []);
    assert.equal(
      dribbleTicks,
      0,
      `16C16M hauler dribbled [${smallDeliveries.join(",")}] e/t into nearly-full ctrlLink (batches=[${batches.join(",")}])`
    );
    assert.isAtMost(
      linkTransfers,
      2,
      `expected 800e load to deposit in <= 2 batched transfers, got ${linkTransfers} (batches=[${batches.join(",")}])`
    );
    assert.equal(maxPile, 0, `expected zero ground pile rot when batch-holding at ctrlLink, got maxPile=${maxPile}`);
    assert.isTrue(returned, "expected hauler to head back to supply once emptied");
    assert.isAbove(ctrlProgressGain, 800, `upgraders starved (ctrlProgressGain=${ctrlProgressGain})`);
  });

  it("16C16M hauler still deposits a full batch into an empty unfed ctrlLink", () => {
    const sim = world(bot.file, {
      linkEnergy: 0,
      haulerBody: parts(0, 16, 16),
      haulerEnergy: 800,
      haulerPos: { x: 25, y: 13 },
      upgraders: [
        { name: "u0", w: 14, x: 24, y: 12, energy: 0 },
        { name: "u1", w: 14, x: 26, y: 12, energy: 0 }
      ]
    });

    const clBefore = findLink(sim)!.store.energy;
    sim.tick();
    const clAfter = findLink(sim)!.store.energy;
    const h = findCreep(sim, "bh0")!;
    const piles = objects(sim).filter(o => o.type === "energy" && rangeTo(o, CTRL) <= 3);

    assert.deepEqual(sim.errors, []);
    assert.equal(clBefore, 0);
    assert.isAtLeast(clAfter, 700, `expected full 800e deposit into empty ctrlLink, got ${clAfter}`);
    assert.equal(h.store?.energy ?? 0, 0, "expected hauler to empty in a single transfer");
    assert.equal(piles.length, 0, "expected no ground drop when ctrlLink is empty");
  });

  it("small load (carried < 400) still deposits into unfed ctrlLink when linkFree >= carried, avoiding empty-link freeze", () => {
    const sim = world(bot.file, {
      linkEnergy: 500,
      haulerBody: parts(0, 6, 6),
      haulerEnergy: 300,
      haulerPos: { x: 25, y: 13 },
      upgraders: [
        { name: "u0", w: 14, x: 24, y: 12, energy: 0 },
        { name: "u1", w: 14, x: 26, y: 12, energy: 0 }
      ]
    });

    sim.tick();
    const clAfter = findLink(sim)!.store.energy;
    const h = findCreep(sim, "bh0")!;
    const piles = objects(sim).filter(o => o.type === "energy" && rangeTo(o, CTRL) <= 3);

    assert.deepEqual(sim.errors, []);
    assert.isAtLeast(clAfter, 700, `expected 300e load to deposit into ctrlLink with 300e free, got ${clAfter}`);
    assert.equal(h.store?.energy ?? 0, 0, "expected 6C6M hauler to empty in a single transfer");
    assert.equal(piles.length, 0, "expected no ground drop when carried fits in ctrlLink");
  });

  it("flushes after 5 idle ticks when no upgrader is draining ctrlLink instead of deadlocking", () => {
    const sim = world(bot.file, {
      linkEnergy: 600,
      haulerBody: parts(0, 6, 6),
      haulerEnergy: 300,
      haulerPos: { x: 25, y: 13 },
      upgraders: [{ name: "u0", w: 14, x: 25, y: 30, energy: 0 }]
    });

    let flushedTick = -1;
    let emptiedTick = -1;
    for (let t = 0; t < 12; t++) {
      sim.tick();
      const cl = findLink(sim)!;
      const h = findCreep(sim, "bh0")!;
      if (flushedTick < 0 && cl.store.energy >= 800) flushedTick = t;
      if (emptiedTick < 0 && (h.store?.energy ?? 0) === 0) emptiedTick = t;
    }

    assert.deepEqual(sim.errors, []);
    assert.isAtLeast(flushedTick, 0, "expected hauler to flush into unstaffed ctrlLink instead of deadlocking");
    assert.isAtMost(flushedTick, 6, `expected flush within ~5 ticks, took ${flushedTick + 1}`);
    assert.isAtLeast(emptiedTick, 0, "expected hauler to unload remaining energy after filling ctrlLink");
    assert.isAtMost(emptiedTick, 9, `expected hauler to empty within 10 ticks, took ${emptiedTick + 1}`);
  });
});

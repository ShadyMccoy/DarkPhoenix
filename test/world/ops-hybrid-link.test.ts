import { assert } from "chai";
import { LINK_CAPACITY } from "../../src/primitives";
import { scoreLink } from "../../src/ops/ops";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, rangeTo } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { runStrip, roomName } = require("../sim/strip");

const TICKS = 2000;
const CTRL = 22;
const CORE_LINK = { x: 27, y: 25 };
const CTRL_LINK = { x: 25, y: 25 - CTRL + 2 };
const RANGE = rangeTo(CORE_LINK, CTRL_LINK);
const ROOMS = [
  { name: "100k, linked r=20", rcl: 5, exts: 30, stock: 100000, links: true, ctrl: CTRL },
  { name: "300k, linked r=20", rcl: 5, exts: 30, stock: 300000, links: true, ctrl: CTRL }
];
const [MID, HEAVY] = ROOMS;

interface Watch {
  fires: number[];
  deposits: number;
  full: number;
  hybridTicks: number;
  linkPromise: number;
  orphans: number;
  prevCtrl: number;
}

describe("ops hybrid link: a long controller wire plus a supplemental bridge haul", function () {
  this.timeout(300000);
  const bot = opsBot("ops-hybrid-link");
  const ceiling = scoreLink(Infinity, RANGE).outputEt;
  const watch: Watch[] = ROOMS.map(() => ({
    fires: [],
    deposits: 0,
    full: 0,
    hybridTicks: 0,
    linkPromise: 0,
    orphans: 0,
    prevCtrl: 0
  }));
  let result: any;
  const room = (c: any): any => result.rooms[ROOMS.indexOf(c)];

  before(() => {
    let linkRefs: { core: any; ctrl: any }[] | null = null;
    result = runStrip(bot.file, ROOMS, TICKS, (sim: any, t: number) => {
      if (!linkRefs) {
        const all = Object.values<any>(sim.roomObjects);
        linkRefs = ROOMS.map((_, i) => {
          const rn = roomName(i);
          return {
            core: all.find(o => o && o.type === "link" && o.room === rn && o.x === CORE_LINK.x && o.y === CORE_LINK.y),
            ctrl: all.find(o => o && o.type === "link" && o.room === rn && o.x === CTRL_LINK.x && o.y === CTRL_LINK.y)
          };
        });
      }
      ROOMS.forEach((_, i) => {
        const w = watch[i];
        const rn = roomName(i);
        const { core, ctrl } = linkRefs![i];
        const now = ctrl?.store?.energy ?? 0;
        const fired = Boolean(core?.actionLog?.transferEnergy);
        if (fired) w.fires.push(t);
        else if (now > w.prevCtrl) w.deposits++;
        if (now >= LINK_CAPACITY) w.full++;
        w.prevCtrl = now;
        const ops: any[] = sim.memoryData.opsPlans?.[rn]?.ops ?? [];
        const ids = new Set(ops.map(o => o.id));
        const bridge = ops.filter(o => /^spawn:/.test(o.inputs?.supply?.at ?? "") && /^ctrl/.test(o.inputs?.toNodeId ?? ""));
        const link = bridge.find(o => o.kind === "link");
        const haul = bridge.find(o => o.kind === "haul" || o.kind === "roadHaul");
        if (link) w.linkPromise = Math.max(w.linkPromise, link.score.gives[0].rate);
        if (link && haul) w.hybridTicks++;
        if (haul) {
          for (const id in sim.roomObjects) {
            const o = sim.roomObjects[id];
            if (!o || o.type !== "creep" || o.room !== rn || o.spawning) continue;
            const job: string = sim.memoryData.creeps?.[o.name]?.job ?? "";
            if (/^(haul|roadHaul):spawn:.*->ctrl:/.test(job) && !ids.has(job)) w.orphans++;
          }
        }
      });
    });
  });

  it("runs without errors", () => assert.deepEqual(result.errors, []));

  for (const c of ROOMS) {
    it(`RCL5 ${c.name}: the wire runs beside a supplemental bridge haul, promised no more than its ceiling`, () => {
      const w = watch[ROOMS.indexOf(c)];
      assert.isAbove(w.hybridTicks, TICKS / 4, `link and bridge haul planned together on only ${w.hybridTicks} ticks`);
      assert.isAtMost(w.linkPromise, ceiling + 1e-6, `link promised ${w.linkPromise} e/t over its ${ceiling} ceiling`);
      assert.equal(w.orphans, 0, `supplemental bridge haulers left orphaned across kind flips on ${w.orphans} creep-ticks`);
    });

    it(`RCL5 ${c.name}: no hauler ever deposits into the controller link`, () => {
      const w = watch[ROOMS.indexOf(c)];
      assert.equal(w.deposits, 0, `controller link gained energy off a link volley on ${w.deposits} ticks`);
    });

    it(`RCL5 ${c.name}: the controller link keeps firing to the end of the run`, () => {
      const { fires, full } = watch[ROOMS.indexOf(c)];
      assert.isAtMost(full, 5 * RANGE, `controller link sat full for ${full} ticks`);
      assert.isAbove(fires.length, 0, "controller link never fired");
      const gaps = fires.slice(1).map((t, k) => t - fires[k]);
      const worst = Math.max(TICKS - fires[fires.length - 1], ...gaps.filter((_, k) => fires[k] > TICKS / 4));
      assert.isAtMost(worst, 5 * RANGE, `controller link sat idle ${worst} ticks (last fire t=${fires[fires.length - 1]})`);
    });
  }

  it("RCL5 300k r=20: one spawn burns past the wire's ceiling with little rot", () => {
    const { cpEt, rot } = room(HEAVY);
    assert.isAtLeast(cpEt, 62, `only ${cpEt.toFixed(1)} cp/t`);
    assert.isAtMost(rot, 0.08 * cpEt, `${rot.toFixed(2)} e/t rotting against ${cpEt.toFixed(1)} cp/t`);
  });

  it("RCL5 100k r=20: what leaves the bank becomes control points", () => {
    const { cpEt, stock, drawn } = room(MID);
    assert.isAtLeast((cpEt * TICKS) / (stock * drawn), 0.85);
  });

  it("when the controller link stands alone with no link op feeding it, haulers still buffer into it", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom("W0N0", BORDERED_TERRAIN, [
      { _id: "c0", type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
      { type: "link", x: 25, y: 12 },
      { _id: "s0", type: "source", x: 25, y: 40 },
      { type: "container", x: 25, y: 39, energy: 500, freezeDecay: true },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 20000 },
      ...extensions(30, { level: 5, energy: 50 }),
      { type: "creep", name: "m0", body: [...Array(5).fill("work"), "carry", "move"], x: 25, y: 39, ttl: 1400 },
      { type: "creep", name: "h0", body: [...Array(8).fill("carry"), ...Array(8).fill("move")], x: 25, y: 30, ttl: 1400 },
      { type: "creep", name: "f0", body: [...Array(8).fill("carry"), ...Array(8).fill("move")], x: 24, y: 23, ttl: 1400 },
      { type: "creep", name: "b0", body: [...Array(12).fill("carry"), ...Array(12).fill("move")], x: 25, y: 22, ttl: 1400 },
      { type: "creep", name: "u0", body: [...Array(12).fill("work"), "carry", "move"], x: 24, y: 12, ttl: 1400 },
      { type: "creep", name: "u1", body: [...Array(12).fill("work"), "carry", "move"], x: 26, y: 12, ttl: 1400 }
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", arrived: true },
      h0: { job: "haul:src:s0->spawn:W0N0", arrived: true },
      f0: { job: "fill:spawn:W0N0", arrived: true },
      b0: { job: "haul:spawn:W0N0->ctrl:c0", arrived: true },
      u0: { job: "upgrade:ctrl:c0", arrived: true },
      u1: { job: "upgrade:ctrl:c0", arrived: true }
    };
    let deposits = 0;
    let prev = 0;
    let wired = false;
    for (let t = 0; t < 150; t++) {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      sim.tick();
      if ((plan(sim, "W0N0")?.ops ?? []).some((o: any) => o.kind === "link")) wired = true;
      const lk = objects(sim).find(o => o.type === "link" && o.x === 25 && o.y === 12);
      const now = lk?.store?.energy ?? 0;
      if (now > prev) deposits++;
      prev = now;
    }
    assert.deepEqual(sim.errors, []);
    assert.isFalse(wired, "expected no link op while only the controller link stands");
    assert.isAtLeast(deposits, 2, `haulers bypassed the unfed controller link (${deposits} deposits)`);
  });

  it("when a source link feeds the controller without a core wire, direct haulers still buffer into the controller link", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    sim.addRoom("W0N0", BORDERED_TERRAIN, [
      { _id: "c0", type: "controller", x: 25, y: 10, owned: true, level: 5, progress: 0 },
      { type: "link", x: 25, y: 12 },
      { _id: "s0", type: "source", x: 40, y: 12 },
      { type: "link", x: 38, y: 12 },
      { _id: "s1", type: "source", x: 12, y: 10 },
      { type: "container", x: 13, y: 10, energy: 800, freezeDecay: true },
      { _id: "s2", type: "source", x: 25, y: 40 },
      { type: "container", x: 25, y: 39, energy: 500, freezeDecay: true },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 20000 },
      ...extensions(30, { level: 5, energy: 50 }),
      { type: "creep", name: "m0", body: [...Array(5).fill("work"), "carry", "move"], x: 39, y: 12, ttl: 1400 },
      { type: "creep", name: "m1", body: [...Array(5).fill("work"), "move"], x: 13, y: 10, ttl: 1400 },
      { type: "creep", name: "h1", body: [...Array(8).fill("carry"), ...Array(8).fill("move")], x: 14, y: 10, ttl: 1400 },
      { type: "creep", name: "m2", body: [...Array(5).fill("work"), "move"], x: 25, y: 39, ttl: 1400 },
      { type: "creep", name: "h2", body: [...Array(8).fill("carry"), ...Array(8).fill("move")], x: 25, y: 30, ttl: 1400 },
      { type: "creep", name: "f0", body: [...Array(8).fill("carry"), ...Array(8).fill("move")], x: 24, y: 23, ttl: 1400 },
      { type: "creep", name: "u0", body: [...Array(12).fill("work"), "carry", "move"], x: 24, y: 12, ttl: 1400 },
      { type: "creep", name: "u1", body: [...Array(12).fill("work"), "carry", "move"], x: 26, y: 12, ttl: 1400 }
    ]);
    sim.memoryData.creeps = {
      m0: { job: "mine:src:s0", arrived: true },
      m1: { job: "mine:src:s1", arrived: true },
      h1: { job: "haul:src:s1->ctrl:c0", arrived: true },
      m2: { job: "mine:src:s2", arrived: true },
      h2: { job: "haul:src:s2->spawn:W0N0", arrived: true },
      f0: { job: "fill:spawn:W0N0", arrived: true },
      u0: { job: "upgrade:ctrl:c0", arrived: true },
      u1: { job: "upgrade:ctrl:c0", arrived: true }
    };
    let deposits = 0;
    let prev = 0;
    let srcWired = false;
    for (let t = 0; t < 200; t++) {
      for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
        if (o && o.type === "constructionSite") delete sim.roomObjects[id];
      }
      sim.tick();
      if ((plan(sim, "W0N0")?.ops ?? []).some((o: any) => o.kind === "link" && o.inputs?.supply?.at === "src:s0")) {
        srcWired = true;
      }
      const srcLink = objects(sim).find(o => o.type === "link" && o.x === 38 && o.y === 12);
      const ctrlLink = objects(sim).find(o => o.type === "link" && o.x === 25 && o.y === 12);
      const now = ctrlLink?.store?.energy ?? 0;
      const fired = Boolean(srcLink?.actionLog?.transferEnergy);
      if (!fired && now > prev) deposits++;
      prev = now;
    }
    assert.deepEqual(sim.errors, []);
    assert.isTrue(srcWired, "expected source->ctrl link op");
    assert.isAtLeast(deposits, 2, `direct hauler bypassed controller link under source->ctrl wire (${deposits} deposits)`);
  });
});

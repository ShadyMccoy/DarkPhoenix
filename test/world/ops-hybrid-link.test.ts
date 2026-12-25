import { assert } from "chai";
import { LINK_CAPACITY } from "../../src/primitives";
import { scoreLink } from "../../src/ops/ops";
import { opsBot, rangeTo } from "../sim/opsWorld";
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
    result = runStrip(bot.file, ROOMS, TICKS, (sim: any, t: number) => {
      ROOMS.forEach((_, i) => {
        const w = watch[i];
        const rn = roomName(i);
        const at = (p: { x: number; y: number }): any =>
          Object.values<any>(sim.roomObjects).find(
            o => o && o.type === "link" && o.room === rn && o.x === p.x && o.y === p.y
          );
        const core = at(CORE_LINK);
        const ctrl = at(CTRL_LINK);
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
          for (const o of Object.values<any>(sim.roomObjects)) {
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
});

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { opsBot, plan, runFor } from "../sim/opsWorld";
import { TIMINGS, denSources, hunters, jobOf, keeperWorld as world, loopErrors, ours, settle, watchCrew } from "../sim/keeperCrew";
const { HOME, KEEPER_ROOM } = require("../sim/keeperGym");

const ROOMS = ["live W6S25", "live W6S26"];

describe("ops hunt: a source keeper room is held and mined", function () {
  this.timeout(120000);
  const bot = opsBot("ops-hunt");

  it("one hunter at a time, and nobody goes in but its miners and haulers", () => {
    const sim = world(bot.file, { rcl: 7, layout: ROOMS[0] }, TIMINGS[0]);
    let both = 0;
    const cameAs = new Map<string, string>();
    runFor(sim, 2000, () => {
      if (hunters(sim).filter(h => h.room === KEEPER_ROOM && !h.spawning).length > 1) both++;
      for (const c of ours(sim)) if (c.room === KEEPER_ROOM && !cameAs.has(c.name)) cameAs.set(c.name, jobOf(sim, c));
    });
    assert.include([...cameAs.values()], `hunt:${KEEPER_ROOM}`);
    const nodes = denSources(sim).map(s => `src:${s._id}`);
    const welcome = [`hunt:${KEEPER_ROOM}`, `scout:${HOME}`];
    const foreign = [...cameAs.values()].filter(job => !welcome.includes(job) && !nodes.some(id => job.includes(id)));
    assert.deepEqual(foreign, []);
    assert.isBelow(both, 150, "two hunters where one is enough");
  });

  it("deals the damage its score promises", () => {
    const sim = world(bot.file, { rcl: 7, layout: ROOMS[0] }, TIMINGS[0]);
    const windows: { planned: number; actual: number }[] = [];
    runFor(sim, 1700, () => {
      if (sim.gameTime < 700 || sim.gameTime % 100 !== 0) return;
      const v = (sim.memoryData.opsVariance?.[HOME] ?? []).find((o: any) => o.id === `hunt:${KEEPER_ROOM}`);
      if (v) windows.push(v);
    });
    const sum = (key: "planned" | "actual"): number => windows.reduce((n, w) => n + w[key], 0);
    assert.isAbove(windows.length, 5, "never booked");
    assert.isAbove(sum("planned"), 0);
    assert.approximately(sum("actual") / sum("planned"), 1, 0.15);
  });

  it("RCL6 never tries it", () => {
    const sim = world(bot.file, { rcl: 6, layout: ROOMS[0] }, TIMINGS[0]);
    runFor(sim, 400, () => assert.isFalse(plan(sim, HOME)?.ops.some((o: any) => o.kind === "hunt") ?? false));
    assert.isAbove(sim.memoryData.opsRooms?.[KEEPER_ROOM]?.seen ?? 0, 0, "the keeper room was never seen");
    assert.isEmpty(hunters(sim));
  });

  const refused = (sim: any): void => {
    const inside = new Set<string>();
    runFor(sim, 400, () => {
      assert.isFalse(plan(sim, HOME)?.ops.some((o: any) => o.kind === "hunt") ?? false);
      for (const c of ours(sim)) if (c.room === KEEPER_ROOM) inside.add(jobOf(sim, c));
    });
    assert.isAbove(sim.memoryData.opsRooms?.[KEEPER_ROOM]?.seen ?? 0, 0, "the keeper room was never seen");
    assert.isEmpty([...inside].filter(job => job !== `scout:${HOME}`));
    assert.isEmpty(loopErrors(sim));
  };

  it("a stronghold is left alone", () => {
    const sim = world(bot.file, { rcl: 7, layout: ROOMS[0] }, TIMINGS[0]);
    sim.addRoomObjects(KEEPER_ROOM, [{ type: "invaderCore", x: 25, y: 25, level: 2, user: "2" }]);
    refused(sim);
  });

  it("a keeper room that loses to nearer sources is left alone, and nobody walks through it", () => {
    const sim = world(bot.file, { rcl: 7, layout: ROOMS[0], centre: true }, TIMINGS[0]);
    const rows = [46, 43, 36, 32];
    const nearer = rows.flatMap(y => Array.from({ length: 8 }, (_, i) => ({ type: "source", x: 3 + 3 * i, y })));
    sim.addRoomObjects(HOME, nearer);
    refused(sim);
  });

  for (const layout of ROOMS) {
    it(`${layout}: the crew outlives a hunter killed at work, and mines again behind the next`, () => {
      const sim = world(bot.file, { rcl: 7, layout: layout }, TIMINGS[1]);
      assert.isTrue(settle(sim), "never settled");
      const [victim] = hunters(sim).filter(h => h.room === KEEPER_ROOM);
      delete sim.roomObjects[victim._id];
      const without = watchCrew(sim, 900);
      assert.deepEqual(without.killed, []);
      const after = watchCrew(sim, 600);
      assert.deepEqual(after.killed, []);
      assert.isAbove(after.dug, 38);
    });
  }
});

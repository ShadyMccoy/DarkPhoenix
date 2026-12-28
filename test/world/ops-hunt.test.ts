/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { SimObject, objects, opsBot, plan, rangeTo, runFor, runUntil } from "../sim/opsWorld";
import { keepers } from "../sim/keeperWorld";
import { hunterBody } from "../../src/sizing";
const { HOME, KEEPER_ROOM, keeperGymWorld } = require("../sim/keeperGym");

/** What an RCL7 room can put into one body. */
const CAPACITY = 5600;
/** Ticks round the three sources of each room, inside it. */
const LAP: Record<string, number> = { "live W6S25": 200, "live W6S26": 144 };
const ROOMS = Object.keys(LAP);
const HANDOVER = 2000;

/** When each lair puts its first keeper out: all long before the hunter comes, or in turn as it arrives. */
const TIMINGS = [
  [1, 1, 1, 1],
  [1, 40, 80, 120],
  [200, 275, 350, 425],
  [220, 240, 260, 280],
  [240, 350, 460, 270],
  [260, 410, 260, 410],
  [280, 317, 354, 391],
  [300, 399, 498, 297]
];

function world(file: string, rcl: number, layout: string, due: number[], hunted = true): any {
  const sim = keeperGymWorld({ botFile: file }, { rcl, layout });
  objects(sim)
    .filter(o => o.type === "keeperLair")
    .forEach((lair, i) => (lair.nextSpawnTime = due[i]));
  if (hunted) sim.memoryData.keeperRooms = [KEEPER_ROOM];
  return sim;
}

const jobOf = (sim: any, c: SimObject): string => sim.memoryData.creeps?.[c.name]?.job ?? "";
const ours = (sim: any): SimObject[] => objects(sim).filter(o => o.type === "creep" && o.user === "bot");
const hunters = (sim: any): SimObject[] => ours(sim).filter(c => jobOf(sim, c) === `hunt:${KEEPER_ROOM}`);
const loopErrors = (sim: any): string[] => [
  ...sim.errors,
  ...sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"))
];
const count = (c: SimObject, type: string): number => c.body.filter((p: any) => p.type === type).length;

describe("ops hunt: one creep keeps a source keeper room clear", function () {
  this.timeout(120000);
  const bot = opsBot("ops-hunt");

  for (const layout of ROOMS) {
    TIMINGS.forEach((due, i) => {
      it(`${layout}, timing ${i}: hunters die only of age and after their first round keepers stand by a source under 5% of the time`, () => {
        const sim = world(bot.file, 7, layout, due);
        const sources = objects(sim).filter(o => o.type === "source" && o.room === KEEPER_ROOM);
        const beset = (s: SimObject): boolean => keepers(sim, KEEPER_ROOM).some(k => rangeTo(k, s) <= 5);
        const seen = new Map<string, SimObject>();
        const watch = (): void => hunters(sim).forEach(h => seen.set(h._id, h));

        const arrived = (): boolean => hunters(sim).some(h => !h.spawning && h.room === KEEPER_ROOM);
        assert.isTrue(
          runUntil(sim, 600, () => (watch(), arrived())),
          "no hunter ever came"
        );
        const held = new Set<SimObject>();
        const freed = new Set<SimObject>();
        const firstRound = (): boolean => {
          watch();
          for (const s of sources) {
            if (beset(s)) held.add(s);
            else if (held.has(s)) freed.add(s);
          }
          return freed.size === sources.length;
        };
        assert.isTrue(runUntil(sim, 500, firstRound), "the first round never ends");

        const unsafe = sources.map(() => 0);
        const killed: string[] = [];
        for (let t = 0; t < HANDOVER; t++) {
          sim.tick();
          watch();
          sources.forEach((s, n) => (unsafe[n] += Number(beset(s))));
          for (const [id, h] of seen) {
            if (sim.roomObjects[id]) continue;
            seen.delete(id);
            if (h.ageTime - sim.gameTime > 1) killed.push(`${h.name} with ${h.ageTime - sim.gameTime} ticks to live`);
          }
        }
        assert.deepEqual(killed, []);
        for (const n of unsafe) assert.isBelow(n / HANDOVER, 0.05, `unsafe ${unsafe.join()} of ${HANDOVER}`);
        const body = hunterBody(CAPACITY, sources.length, LAP[layout])!;
        for (const h of hunters(sim)) {
          assert.deepEqual(
            [count(h, "move"), count(h, "attack"), count(h, "heal")],
            [body.move, body.attack, body.heal]
          );
        }
        assert.deepEqual(loopErrors(sim), []);
      });
    });
  }

  it("one hunter at a time, and nobody else goes in", () => {
    const sim = world(bot.file, 7, ROOMS[0], TIMINGS[0]);
    let both = 0;
    const strangers = new Set<string>();
    runFor(sim, 2000, () => {
      if (hunters(sim).filter(h => h.room === KEEPER_ROOM && !h.spawning).length > 1) both++;
      for (const c of ours(sim)) if (c.room === KEEPER_ROOM && !hunters(sim).includes(c)) strangers.add(jobOf(sim, c));
    });
    strangers.delete(`scout:${HOME}`);
    assert.deepEqual([...strangers], []);
    assert.isBelow(both, 150, "two hunters where one is enough");
  });

  it("deals the damage its score promises", () => {
    const sim = world(bot.file, 7, ROOMS[0], TIMINGS[0]);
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
    const sim = world(bot.file, 6, ROOMS[0], TIMINGS[0]);
    runFor(sim, 400, () => assert.isFalse(plan(sim, HOME)?.ops.some((o: any) => o.kind === "hunt") ?? false));
    assert.isAbove(sim.memoryData.opsRooms?.[KEEPER_ROOM]?.seen ?? 0, 0, "the keeper room was never seen");
    assert.isEmpty(hunters(sim));
  });

  it("a keeper room nobody listed is left alone", () => {
    const sim = world(bot.file, 7, ROOMS[0], TIMINGS[0], false);
    runFor(sim, 400, () => assert.isFalse(plan(sim, HOME)?.ops.some((o: any) => o.kind === "hunt") ?? false));
    assert.isAbove(sim.memoryData.opsRooms?.[KEEPER_ROOM]?.seen ?? 0, 0, "the keeper room was never seen");
  });
});

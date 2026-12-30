/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { extensions, find, objects, opsBot, runFor } from "../sim/opsWorld";
const { FastSim } = require("../sim/fastSim");
const { terrain } = require("../sim/raidGym");
const { sendRaid } = require("../sim/raids");

const HOME = "W2N1";
const EAST = "W1N1";
const WEST = "W3N1";
const AGE = 1000;

const creeps = (sim: any): any[] => objects(sim).filter(o => o.type === "creep");
const raiders = (sim: any): any[] => creeps(sim).filter(c => c.user === "2");
const crew = (sim: any): any[] => creeps(sim).filter(c => c.user !== "2");
const guards = (sim: any): any[] => crew(sim).filter(c => c.body.some((p: any) => p.type === "ranged_attack"));
const plain = (...kinds: string[]): any[] => kinds.map(kind => ({ kind, boosted: false }));

describe("a young home raided", function () {
  this.timeout(120000);
  const bot = opsBot("ops-home-evacuation");

  const world = (gaps: number[], controller: object = {}): any => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false, fog: true });
    sim.memoryData.claimRooms = false;
    sim.addRoom(HOME, terrain(gaps), [
      { type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0, ...controller },
      { type: "source", x: 15, y: 25 },
      { type: "source", x: 35, y: 25 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      ...extensions(5)
    ]);
    for (const room of [EAST, WEST]) sim.addRoom(room, terrain([0, 49]), [{ type: "controller", x: 25, y: 10 }]);
    return sim;
  };

  /** Lets `party` in from the west and follows it until it is gone. */
  const meet = (sim: any, party: any[], ticks = 300): { gone: number; before: number; lost: number; hired: number } => {
    runFor(sim, AGE);
    const start = new Set(crew(sim).map(c => c._id));
    sendRaid(sim, HOME, party, { at: { x: 0, y: 25 } });
    let gone = 0;
    const hired = new Set<string>();
    runFor(sim, ticks, () => {
      for (const g of guards(sim)) hired.add(g._id);
      if (!gone && raiders(sim).length === 0) gone = sim.gameTime;
    });
    const left = new Set(crew(sim).map(c => c._id));
    const errors = sim.consoleLines.filter((l: string) => l.includes("LOOP ERROR"));
    assert.deepEqual([...errors, ...sim.errors], []);
    const lost = [...start].filter(id => !left.has(id)).length;
    return { gone: gone && gone - AGE, before: start.size, lost, hired: hired.size };
  };

  it("by more than guards can beat: the crew leaves, the raid gives up, and work goes on", () => {
    const sim = world([0, 49]);
    const { gone, before, lost, hired } = meet(sim, plain("smallMelee", "smallRanged"));
    assert.isAbove(gone, 0, "the raid stayed");
    assert.isAtMost(gone, 150, "ticks until the raid gave up");
    assert.isAtMost(lost, before / 3, `lost of ${before} creeps`);
    assert.equal(hired, 0, "guards sent to lose");
    const progress = (): number => find(sim, "controller")!.progress;
    const then = progress();
    runFor(sim, 200);
    assert.isTrue(crew(sim).filter(c => c.room === HOME).length > before / 2, "the crew never came back");
    assert.isAbove(progress(), then, "upgrading never resumed");
  });

  it("through the only way out: the crew still gets past", () => {
    const { gone, before, lost } = meet(world([0]), plain("smallMelee", "smallRanged"));
    assert.isAbove(gone, 0, "the raid stayed");
    assert.isAtMost(lost, before / 2, `lost of ${before} creeps`);
  });

  it("by a loner: guards fight, and the crew stays at work", () => {
    const sim = world([0, 49]);
    let least = Infinity;
    const tick = sim.tick.bind(sim);
    sim.tick = () => {
      tick();
      if (raiders(sim).length > 0) least = Math.min(least, crew(sim).filter(c => c.room === HOME).length);
    };
    const { gone, before, hired } = meet(sim, plain("smallMelee"));
    assert.isAbove(gone, 0, "the loner stayed");
    assert.isAbove(hired, 0, "no guard sent");
    assert.isAtLeast(least, before * 0.7, `at home of ${before} creeps`);
  });

  it("in safe mode: nobody can be hurt, so nobody leaves", () => {
    const sim = world([0, 49], { safeMode: 20000 });
    const { before, lost } = meet(sim, plain("smallMelee", "smallRanged"), 100);
    assert.isAtMost(lost, before / 5);
    assert.isAtLeast(crew(sim).filter(c => c.room === HOME).length, before * 0.8, `at home of ${before} creeps`);
  });
});

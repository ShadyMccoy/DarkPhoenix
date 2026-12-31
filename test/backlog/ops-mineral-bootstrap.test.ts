/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { syntheticMarket, resolveMarket } = require("../sim/market");

const ROOM = "W0N0";
const ORE = "H";
const MINERAL = { x: 37, y: 13 };
const INITIAL_MINERAL = 70000;

describe("gym: RCL6 cold mineral infra bootstrap (bare mineral -> extractor + terminal + 3 labs -> dug)", function () {
  this.timeout(60000);
  const bot = opsBot("ops-mineral-bootstrap");

  it("places and finishes extractor, terminal, and 3 labs, then digs and stores >= 100 mineral under market=1", () => {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 1, logConsole: false, audit: true });
    sim.addRoom(ROOM, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 12, y: 25 },
      { type: "source", x: 38, y: 25 },
      { type: "mineral", ...MINERAL, mineralType: ORE, mineralAmount: INITIAL_MINERAL, density: 3 },
      { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    const market = syntheticMarket(resolveMarket("1"));
    market.open(sim, { setCredits: true });

    let extractorBuiltAt: number | null = null;
    let terminalBuiltAt: number | null = null;
    let labs3BuiltAt: number | null = null;

    runFor(sim, 3000, tick => {
      market.step(sim);
      const objs = objects(sim).filter((o: any) => o.room === ROOM);
      if (extractorBuiltAt === null && objs.some((o: any) => o.type === "extractor")) extractorBuiltAt = tick;
      if (terminalBuiltAt === null && objs.some((o: any) => o.type === "terminal")) terminalBuiltAt = tick;
      if (labs3BuiltAt === null && objs.filter((o: any) => o.type === "lab").length >= 3) labs3BuiltAt = tick;
    });

    const objs = objects(sim).filter((o: any) => o.room === ROOM);
    const extractors = objs.filter((o: any) => o.type === "extractor").length;
    const terminals = objs.filter((o: any) => o.type === "terminal").length;
    const labs = objs.filter((o: any) => o.type === "lab").length;
    const sites = objs
      .filter((o: any) => o.type === "constructionSite")
      .map((o: any) => `${o.structureType}(${o.progress}/${o.progressTotal})`);
    const mineral = objs.find((o: any) => o.type === "mineral");
    const dug = INITIAL_MINERAL - (mineral?.mineralAmount ?? INITIAL_MINERAL);
    const stored = objs
      .filter((o: any) => o.type === "storage" || o.type === "terminal")
      .reduce((sum: number, o: any) => sum + (o.store?.[ORE] || 0), 0);

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAtLeast(
      extractors,
      1,
      `expected extractor built within 3000t (built=${extractors}, term=${terminals}, labs=${labs}, sites=[${sites.join(",")}], dug=${dug})`
    );
    assert.isAtLeast(
      terminals,
      1,
      `expected terminal built within 3000t (built=${terminals}, ext=${extractors}, labs=${labs}, sites=[${sites.join(",")}], dug=${dug})`
    );
    assert.isAtLeast(
      labs,
      3,
      `expected >= 3 labs built within 3000t (labs=${labs}, ext=${extractors}, term=${terminals}, sites=[${sites.join(",")}], dug=${dug})`
    );
    assert.isAtLeast(
      dug,
      100,
      `expected >= 100 ${ORE} dug within 3000t (dug=${dug}, stored=${stored}, ext@${extractorBuiltAt}, term@${terminalBuiltAt}, labs3@${labs3BuiltAt})`
    );
    assert.isAtLeast(
      stored,
      100,
      `expected >= 100 ${ORE} stored in storage+terminal (dug=${dug}, stored=${stored}, ext@${extractorBuiltAt}, term@${terminalBuiltAt})`
    );
  });
});

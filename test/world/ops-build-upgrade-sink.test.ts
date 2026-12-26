/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const MINER_2W = ["work", "work", "move"];
const MINER_5W = ["work", "work", "work", "work", "work", "move"];
const HAULER_3C = ["carry", "carry", "carry", "move", "move", "move"];
const HAULER_5C = ["carry", "carry", "carry", "carry", "carry", "move", "move", "move", "move", "move"];
const BUILDER_1W = ["work", "carry", "carry", "move", "move"];
const BUILDER_2W = ["work", "work", "carry", "carry", "carry", "move", "move", "move"];
const UPGRADER_3W = ["work", "work", "work", "carry", "move"];

function makeRcl2Colony(
  botFile: string,
  opts: {
    exts?: number;
    site?: { x: number; y: number; structureType: string; progress?: number; progressTotal?: number };
    ctrlPile?: number;
    staffSecondSource?: boolean;
    liveBuilders?: number;
  } = {}
) {
  const { exts = 1, site, ctrlPile = 0, staffSecondSource = true, liveBuilders = 3 } = opts;
  const sim = new FastSim({ botFile, logConsole: false });
  const crew: any[] = [];
  const jobs: Record<string, object> = {};
  const hire = (name: string, body: string[], x: number, y: number, job: string) => {
    crew.push({ type: "creep", name, body, x, y });
    jobs[name] = { job, arrived: true };
  };

  const minerBody = exts >= 5 ? MINER_5W : MINER_2W;
  const haulerBody = exts >= 5 ? HAULER_5C : HAULER_3C;
  const builderBody = exts >= 5 ? BUILDER_2W : BUILDER_1W;
  const minerCount = exts >= 5 ? 1 : 3;
  const sources: Array<[string, number]> = staffSecondSource
    ? [
        ["s1", 11],
        ["s2", 39]
      ]
    : [["s1", 11]];

  for (const [s, x] of sources) {
    for (let i = 0; i < minerCount; i++) hire(`m${s}${i}`, minerBody, x, 24 + i, `mine:src:${s}`);
    for (let i = 0; i < 2; i++) hire(`h${s}${i}`, haulerBody, x === 11 ? 15 : 35, 25 + i, `haul:src:${s}->spawn:${ROOM}`);
  }
  if (exts >= 5) {
    hire("f0", haulerBody, 25, 24, `fill:${ROOM}`);
  }
  if (site) {
    const siteId = `${ROOM}:${site.x},${site.y}:${site.structureType}`;
    for (let i = 0; i < liveBuilders; i++) {
      hire(`b${i}`, builderBody, site.x, site.y + 1 + i, `build:${siteId}`);
    }
  }
  hire("u0", UPGRADER_3W, 24, 11, "upgrade:ctrl:c1");
  hire("bridge", haulerBody, 25, 20, `haul:spawn:${ROOM}->ctrl:c1`);

  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { _id: "c1", type: "controller", x: 25, y: 10, owned: true, level: 2, progress: 0 },
    { type: "source", _id: "s1", x: 10, y: 25 },
    { type: "source", _id: "s2", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 },
    ...extensions(exts, { level: 2, energy: 50 }),
    ...(site
      ? [
          {
            type: "constructionSite",
            x: site.x,
            y: site.y,
            structureType: site.structureType,
            progress: site.progress ?? 0,
            progressTotal: site.progressTotal ?? (site.structureType === "extension" ? 3000 : 5000)
          }
        ]
      : []),
    { type: "energy", x: 25, y: 23, energy: 400 },
    ...(ctrlPile > 0 ? [{ type: "energy", x: 25, y: 11, energy: ctrlPile }] : []),
    ...crew
  ]);
  sim.memoryData.creeps = jobs;
  return sim;
}

describe("ops build/upgrade sink stability (EB-3)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-build-upgrade-sink");

  it("does not spike upgrade demand at the tail of an extension while more extensions wait", () => {
    const sim = makeRcl2Colony(bot.file, {
      exts: 1,
      site: { x: 28, y: 25, structureType: "extension", progress: 2900, progressTotal: 3000 }
    });
    sim.tick();
    const pl = plan(sim, ROOM);
    const build = pl.ops.find((o: any) => o.kind === "build");
    const upgrade = pl.ops.find((o: any) => o.kind === "upgrade");
    assert.exists(build, "expected active build op");
    assert.isAtLeast(
      build.inputs.supply.rate,
      10,
      `tail of extension #2 collapsed build supply to ${build.inputs.supply.rate.toFixed(1)} e/t despite 3 more extensions queued`
    );
    assert.isAtMost(
      upgrade?.inputs.supply.rate ?? 0,
      10,
      `tail of extension #2 spiked upgrade supply to ${(upgrade?.inputs.supply.rate ?? 0).toFixed(1)} e/t`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("does not double-count surplus to both build and upgrade on the tick a site finishes and the next is proposed", () => {
    const sim = makeRcl2Colony(bot.file, {
      exts: 1,
      site: { x: 28, y: 25, structureType: "extension", progress: 2980, progressTotal: 3000 }
    });
    const builders = objects(sim).filter(o => o.type === "creep" && o.name.startsWith("b"));
    for (const b of builders) {
      b.store = { energy: 100 };
      sim.memoryData.creeps[b.name].d = true;
    }
    sim.tick();
    const beforeCp = plan(sim, ROOM).expectedCpEt;
    const switched = runUntil(sim, 40, () => {
      const b = plan(sim, ROOM)?.ops.find((o: any) => o.kind === "build");
      return Boolean(b && (b.inputs.site.x !== 28 || b.inputs.site.y !== 25));
    });
    assert.isTrue(switched, "never completed site and proposed next extension");
    const pl = plan(sim, ROOM);
    const build = pl.ops.find((o: any) => o.kind === "build");
    const upgrade = pl.ops.find((o: any) => o.kind === "upgrade");
    const buildDraw = Math.min(build.score.gives[0].rate, build.inputs.supply.rate);
    const upSup = upgrade?.inputs.supply.rate ?? 0;
    assert.isAtMost(
      buildDraw + upSup,
      pl.expectedMinedEt + 1,
      `double-counted surplus on site transition: buildDraw=${buildDraw.toFixed(1)} + upSup=${upSup.toFixed(1)} > mined=${pl.expectedMinedEt.toFixed(1)}`
    );
    assert.isAtMost(
      pl.expectedCpEt - beforeCp,
      4,
      `expectedCpEt spiked ${beforeCp.toFixed(1)} -> ${pl.expectedCpEt.toFixed(1)} on site transition`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("does not double-count spawn residual when a site near the controller draws from a bridged controller pile", () => {
    const bare = makeRcl2Colony(bot.file, {
      exts: 5,
      site: { x: 25, y: 12, structureType: "container", progress: 0, progressTotal: 5000 },
      ctrlPile: 0
    });
    const piled = makeRcl2Colony(bot.file, {
      exts: 5,
      site: { x: 25, y: 12, structureType: "container", progress: 0, progressTotal: 5000 },
      ctrlPile: 250
    });
    bare.tick();
    piled.tick();
    const barePlan = plan(bare, ROOM);
    const piledPlan = plan(piled, ROOM);
    const bareUp = barePlan.ops.find((o: any) => o.kind === "upgrade")?.inputs.supply.rate ?? 0;
    const piledUp = piledPlan.ops.find((o: any) => o.kind === "upgrade")?.inputs.supply.rate ?? 0;
    assert.isAtMost(
      piledUp - bareUp,
      1.5,
      `250e controller pile caused upgrade supply to jump ${bareUp.toFixed(1)} -> ${piledUp.toFixed(1)} e/t (directCtrlEt=0 double-count)`
    );
    assert.equal(bare.errors.length, 0, bare.errors[0]);
    assert.equal(piled.errors.length, 0, piled.errors[0]);
  });

  it("caps builder target to actually staffed inflow rather than unstaffed steady-state capacity", () => {
    const sim = makeRcl2Colony(bot.file, {
      exts: 1,
      site: { x: 28, y: 25, structureType: "extension", progress: 0, progressTotal: 3000 },
      staffSecondSource: false,
      liveBuilders: 0
    });
    // Trim first source down to a single 2W miner and 1 small hauler (~4 e/t staffed inflow)
    for (const [id, o] of Object.entries<any>(sim.roomObjects)) {
      if (o.type === "creep" && (o.name === "ms11" || o.name === "ms12" || o.name === "hs11")) {
        delete sim.roomObjects[id];
        delete sim.memoryData.creeps[o.name];
      }
    }
    sim.tick();
    const pl = plan(sim, ROOM);
    const build = pl.ops.find((o: any) => o.kind === "build");
    assert.exists(build, "expected active build op");
    assert.isAtMost(
      build.target,
      1,
      `asked for ${build.target} builders (${build.target * build.body.work * 5} e/t WORK cap) while only 1x2W miner + 1 hauler are staffed`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });
});

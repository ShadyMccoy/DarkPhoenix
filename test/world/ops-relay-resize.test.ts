/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { haulerBodyFor } from "../../src/sizing";
import { extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const HOME = "W1N1";
const SPAWN = { x: 25, y: 25 };
const CTRL = { x: 25, y: 10 };
const CTRL_LINK = { x: 23, y: 12 };
const RELAY = { x: 47, y: 10 };

function openBorderTerrain(exits: { north?: boolean; south?: boolean; east?: boolean; west?: boolean }): string[] {
  return Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      if (y === 0) return exits.north && x >= 5 && x <= 44 ? "." : "#";
      if (y === 49) return exits.south && x >= 5 && x <= 44 ? "." : "#";
      if (x === 0) return exits.west && y >= 5 && y <= 44 ? "." : "#";
      if (x === 49) return exits.east && y >= 5 && y <= 44 ? "." : "#";
      return ".";
    }).join("")
  );
}

function bodyPartsOf(creep: any): { work: number; carry: number; move: number } {
  const counts = { work: 0, carry: 0, move: 0 };
  for (const p of creep.body ?? []) {
    if (p.type === "work") counts.work++;
    else if (p.type === "carry") counts.carry++;
    else if (p.type === "move") counts.move++;
  }
  return counts;
}

describe("ops relay resize & diagonal routing", function () {
  this.timeout(120000);
  const bot = opsBot("ops-relay-resize");

  it("spawns compact resized haulers for relayed sources and routes diagonal 2-hop rooms through the border relay", () => {
    const sim = new FastSim({ botFile: bot.file, logConsole: false });
    const minerBody = ["work", "work", "work", "work", "work", "move"];
    const homeHaulBody = ["carry", "carry", "carry", "carry", "carry", "move", "move", "move", "move", "move"];

    sim.addRoom(HOME, openBorderTerrain({ east: true }), [
      { type: "controller", ...CTRL, owned: true, level: 7, progress: 0 },
      { type: "source", x: 15, y: 25 },
      { type: "spawn", name: "Spawn1", ...SPAWN, energy: 300 },
      { type: "storage", x: 25, y: 27, energy: 30000 },
      { type: "link", ...CTRL_LINK, energy: 0 },
      { type: "link", ...RELAY, energy: 0 },
      { type: "creep", name: "m_home", body: minerBody, x: 16, y: 25, ttl: 1400 },
      { type: "creep", name: "h_home", body: homeHaulBody, x: 20, y: 25, ttl: 1400 },
      ...extensions(50, { level: 7, energy: 100 })
    ]);
    sim.addRoom("W0N1", openBorderTerrain({ west: true, north: true }), [
      { type: "controller", x: 25, y: 25, owned: false, level: 0 },
      { type: "source", x: 6, y: 10 },
      { type: "creep", name: "m_east", body: minerBody, x: 7, y: 10, ttl: 1400 }
    ]);
    sim.addRoom("W0N2", openBorderTerrain({ south: true }), [
      { type: "controller", x: 25, y: 10, owned: false, level: 0 },
      { type: "source", x: 6, y: 42 },
      { type: "creep", name: "m_diag", body: minerBody, x: 7, y: 42, ttl: 1400 }
    ]);

    const allObjs = objects(sim);
    const spawnObj = allObjs.find(o => o.type === "spawn" && o.room === HOME)!;
    const homeSrc = allObjs.find(o => o.type === "source" && o.room === HOME)!;
    const eastSrc = allObjs.find(o => o.type === "source" && o.room === "W0N1")!;
    const diagSrc = allObjs.find(o => o.type === "source" && o.room === "W0N2")!;
    sim.memoryData.creeps = {
      m_home: { job: `mine:src:${homeSrc._id}`, opRoom: HOME, arrived: true },
      h_home: { job: `haul:src:${homeSrc._id}->spawn:${spawnObj._id}`, opRoom: HOME, arrived: true },
      m_east: { job: `mine:src:${eastSrc._id}`, opRoom: HOME, arrived: true },
      m_diag: { job: `mine:src:${diagSrc._id}`, opRoom: HOME, arrived: true }
    };

    const budget = 300 + 50 * 100;
    const spawnedEastHaul = runUntil(sim, 300, () => {
      for (const o of objects(sim)) {
        if (o.type === "extension") o.store.energy = 100;
        if (o.type === "spawn") o.store.energy = 300;
      }
      const p = plan(sim, HOME);
      if (!p) return false;
      const eastOp = p.ops.find(
        (o: any) => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs?.supply?.at === `src:${eastSrc._id}`
      );
      if (!eastOp) return false;
      return objects(sim).some(
        o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job === eastOp.id
      );
    });

    assert.deepEqual(sim.errors, []);
    assert.isTrue(
      spawnedEastHaul,
      `never spawned hauler for W0N1 remote source; ops=${(plan(sim, HOME)?.ops ?? [])
        .filter((o: any) => o.kind !== "spawn")
        .map((o: any) => o.id)
        .join(", ")}`
    );

    const p = plan(sim, HOME);
    const eastOp = p.ops.find(
      (o: any) => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs?.supply?.at === `src:${eastSrc._id}`
    );
    const diagOp = p.ops.find(
      (o: any) => (o.kind === "haul" || o.kind === "roadHaul") && o.inputs?.supply?.at === `src:${diagSrc._id}`
    );

    assert.isDefined(eastOp, "expected haul op for W0N1 source");
    assert.include(eastOp.inputs.toNodeId, "relay:", "W0N1 source should route to border relay");
    const wantEastBody = haulerBodyFor(
      eastOp.inputs.supply.rate,
      eastOp.inputs.dist + 3,
      budget,
      eastOp.kind === "roadHaul",
      false
    )!;
    assert.deepEqual(eastOp.body, wantEastBody, "W0N1 relay haul op should use resized compact body");
    assert.isAtMost(eastOp.body.carry, 6, `W0N1 relay haul body too large (${eastOp.body.carry}C${eastOp.body.move}M)`);

    const eastCreep = objects(sim).find(
      o => o.type === "creep" && sim.memoryData.creeps?.[o.name]?.job === eastOp.id
    )!;
    assert.deepEqual(bodyPartsOf(eastCreep), wantEastBody, "spawned W0N1 relay hauler body should match compact derived body");

    assert.isDefined(diagOp, "expected haul op for diagonal W0N2 source");
    assert.include(diagOp.inputs.toNodeId, "relay:", "diagonal 2-hop W0N2 source should route through border relay link");
    const wantDiagBody = haulerBodyFor(
      diagOp.inputs.supply.rate,
      diagOp.inputs.dist + 3,
      budget,
      diagOp.kind === "roadHaul",
      false
    )!;
    assert.deepEqual(diagOp.body, wantDiagBody, "diagonal W0N2 relay haul op should use resized body");
  });
});

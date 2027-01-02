/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const BUSY = "W2N2";
const IDLE = "W3N2";
const CORRIDOR = "W3N3";
const CONTESTED = "W2N3";
const NEAR_E = "W1N2";
const NEAR_S = "W2N1";

function roomTerrain(
  exits: { n?: boolean; s?: boolean; e?: boolean; w?: boolean },
  swampBox?: { x0: number; y0: number; x1: number; y1: number }
): string[] {
  const rows = BORDERED_TERRAIN.map(r => r.split(""));
  if (swampBox) {
    for (let y = swampBox.y0; y <= swampBox.y1; y++) {
      for (let x = swampBox.x0; x <= swampBox.x1; x++) rows[y][x] = "~";
    }
  }
  for (let i = 20; i <= 30; i++) {
    if (exits.n) rows[0][i] = ".";
    if (exits.s) rows[49][i] = ".";
    if (exits.w) rows[i][0] = ".";
    if (exits.e) rows[i][49] = ".";
  }
  return rows.map(r => r.join(""));
}

function buildWorld(botFile: string) {
  const sim = new FastSim({ botFile, gclLevel: 2, logConsole: false, audit: true });
  sim.addRoom(BUSY, roomTerrain({ n: true, e: true, s: true, w: true }), [
    { type: "controller", x: 25, y: 32, owned: true, level: 4, progress: 0 },
    { type: "source", x: 18, y: 25 },
    { type: "source", x: 32, y: 25 },
    { type: "spawn", name: "SpawnBusy", x: 28, y: 28, energy: 300 },
    { type: "container", x: 28, y: 26, energy: 2000 },
    { type: "storage", x: 26, y: 26, energy: 5000 },
    ...towers(4),
    ...extensions(20, { energy: 50, level: 4 })
  ]);
  sim.addRoom(IDLE, roomTerrain({ n: true, e: true }), [
    { type: "controller", x: 25, y: 18, owned: true, level: 4, progress: 0 },
    { type: "source", x: 25, y: 32 },
    { type: "spawn", name: "SpawnIdle", x: 25, y: 35, energy: 300 },
    { type: "container", x: 25, y: 33, energy: 2000 },
    { type: "storage", x: 23, y: 33, energy: 5000 },
    ...towers(4),
    ...extensions(20, { energy: 50, level: 4 })
  ]);
  sim.addRoom(NEAR_E, roomTerrain({ w: true }, { x0: 10, y0: 10, x1: 40, y1: 40 }), [
    { type: "controller", x: 40, y: 40, owned: false },
    { type: "source", x: 22, y: 20 },
    { type: "source", x: 22, y: 30 }
  ]);
  sim.addRoom(NEAR_S, roomTerrain({ n: true }, { x0: 10, y0: 10, x1: 40, y1: 40 }), [
    { type: "controller", x: 40, y: 40, owned: false },
    { type: "source", x: 20, y: 22 },
    { type: "source", x: 30, y: 22 }
  ]);
  sim.addRoom(CORRIDOR, roomTerrain({ s: true, e: true }), [
    { type: "controller", x: 10, y: 10, owned: false }
  ]);
  const contestedRows = roomTerrain({ s: true, w: true }).map(r => r.split(""));
  for (let x = 1; x <= 44; x++) contestedRows[30][x] = "#";
  sim.addRoom(CONTESTED, contestedRows.map(r => r.join("")), [
    { type: "controller", x: 25, y: 16, owned: false },
    { type: "source", x: 25, y: 5 }
  ]);
  return sim;
}

describe("ops remote room balance (SHARD0-ROOM-BALANCE)", function () {
  this.timeout(60000);
  const bot = opsBot("ops-remote-balance");

  it("spills contested remote from saturated 1-spawn RCL4 home to idle RCL4 neighbor without oscillating", () => {
    const sim = buildWorld(bot.file);
    const contestedSrc = objects(sim).find((o: any) => o.room === CONTESTED && o.type === "source")!;
    const srcNodeId = `src:${contestedSrc._id}`;

    let busyEverDeclined = false;
    let idlePlannedTicks = 0;
    let busyPlannedTicks = 0;
    let ownerFlips = 0;
    let lastOwner: string | undefined;

    runFor(sim, 1000, () => {
      const busyPlan: any = plan(sim, BUSY);
      const idlePlan: any = plan(sim, IDLE);
      if ((busyPlan?.declinedSources ?? []).includes(srcNodeId)) busyEverDeclined = true;
      const busyMines = (busyPlan?.ops ?? []).some(
        (o: any) => o.kind === "mine" && !o.retiring && o.inputs?.sourceNodeId === srcNodeId
      );
      const idleMines = (idlePlan?.ops ?? []).some(
        (o: any) => o.kind === "mine" && !o.retiring && o.inputs?.sourceNodeId === srcNodeId
      );
      if (busyMines) busyPlannedTicks++;
      if (idleMines) idlePlannedTicks++;
      const curOwner = idleMines ? IDLE : busyMines ? BUSY : undefined;
      if (curOwner) {
        if (lastOwner && curOwner !== lastOwner) ownerFlips++;
        lastOwner = curOwner;
      }
    });

    const harvestedContested = sim.getEnergyAudit(CONTESTED)?.harvested || 0;
    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(busyEverDeclined, `expected busy ${BUSY} to decline ${srcNodeId} for spawn capacity`);
    assert.isAbove(idlePlannedTicks, 0, `expected idle ${IDLE} to adopt contested remote ${CONTESTED}`);
    assert.equal(busyPlannedTicks, 0, `expected busy ${BUSY} not to mine declined remote ${CONTESTED}`);
    assert.isAtMost(ownerFlips, 1, `expected at most 1 owner flip on ${CONTESTED}, got ${ownerFlips}`);
    assert.isAbove(harvestedContested, 0, `expected idle ${IDLE} to harvest energy in ${CONTESTED}`);
  });
});

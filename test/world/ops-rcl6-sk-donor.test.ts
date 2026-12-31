/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import * as C from "@screeps/common/lib/constants";
import { BORDERED_TERRAIN, extensions, objects, opsBot, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const DONOR = "W0N0";
const RECV = "W1N0";
const SK_ROOM = "W2N0";
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2]
];

function openTerrain(exits: { e?: boolean; w?: boolean }): string[] {
  const rows = BORDERED_TERRAIN.map(r => r.split(""));
  for (let y = 14; y <= 28; y++) {
    if (exits.e) rows[y][49] = ".";
    if (exits.w) rows[y][0] = ".";
  }
  return rows.map(r => r.join(""));
}

function staggeredLairs(lairs: [number, number][]) {
  let due = 1 - C.ENERGY_REGEN_TIME / 4;
  return lairs.map(([x, y]) => ({
    type: "keeperLair",
    x,
    y,
    nextSpawnTime: (due += C.ENERGY_REGEN_TIME / 4)
  }));
}

describe("gym: RCL6 SK boost donor sharing (RCL6-SK-BOOST Phase 1)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-rcl6-sk-donor");

  function runScenario(donorUH: number, ticks: number) {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const donorTermStore: Record<string, number> = { energy: 20000 };
    if (donorUH > 0) donorTermStore.UH = donorUH;

    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false, audit: true });
    sim.addRoom(DONOR, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnD", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: donorTermStore },
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(RECV, openTerrain({ w: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnR", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 80000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 20000 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(SK_ROOM, openTerrain({ e: true }), [
      { type: "source", x: 38, y: 12, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      { type: "source", x: 38, y: 25, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      { type: "source", x: 38, y: 38, energy: C.SOURCE_ENERGY_KEEPER_CAPACITY, energyCapacity: C.SOURCE_ENERGY_KEEPER_CAPACITY },
      ...staggeredLairs([
        [35, 9],
        [35, 22],
        [35, 35]
      ])
    ]);

    const roomUH = (room: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.UH || 0), 0);

    let firstRecvUhTick: number | null = null;
    let uhBoostedHunters = 0;
    const seenUh = new Set<string>();
    let landed = 0;
    const origAction = sim.onCreepAction;
    sim.onCreepAction = (creep: any, action: string, delta: number) => {
      if (origAction) origAction(creep, action, delta);
      if (creep.room === RECV && (action === "transfer" || action === "drop") && delta < 0) {
        const job = sim.memoryData.creeps?.[creep.name]?.job || "";
        if (job.startsWith("haul:src:")) landed -= delta;
      }
    };

    runFor(sim, ticks, tick => {
      if (firstRecvUhTick === null && donorUH > 0 && roomUH(RECV) > 0) firstRecvUhTick = tick;
      for (const o of objects(sim)) {
        if (o.type !== "creep" || seenUh.has(o._id)) continue;
        const job = sim.memoryData.creeps?.[o.name]?.job || "";
        if (!job.startsWith("hunt:")) continue;
        if (Array.isArray(o.body) && o.body.some((p: any) => p.type === "attack" && p.boost === "UH")) {
          seenUh.add(o._id);
          uhBoostedHunters += 1;
        }
      }
    });

    const dug = sim.getEnergyAudit(SK_ROOM)?.harvested || 0;
    const donorAudit = sim.audit?.[DONOR] ?? {};
    return {
      sim,
      firstRecvUhTick,
      uhBoostedHunters,
      dug,
      landed,
      terminalSendsD: donorAudit.terminalSends ?? 0,
      energySentD: donorAudit.terminalSent ?? 0
    };
  }

  it("donor terminal ships UH to RCL6 (0 UH, 3 labs) bordering SK room, unlocking boosted hunter and SK energy", () => {
    const TICKS = 1800;
    const control = runScenario(0, TICKS);
    const boosted = runScenario(4000, TICKS);

    assert.equal(control.sim.errors.length, 0, control.sim.errors[0]);
    assert.equal(boosted.sim.errors.length, 0, boosted.sim.errors[0]);
    assert.equal(control.dug, 0, "RCL6 without UH must not mine keeper room");
    assert.equal(control.uhBoostedHunters, 0, "control must not boost any hunters");

    assert.equal(boosted.energySentD, 0, "equal-energy rooms must not send energy");
    assert.isAtLeast(boosted.terminalSendsD, 1, `expected donor to send UH (sends=${boosted.terminalSendsD})`);
    assert.isNotNull(boosted.firstRecvUhTick, "RCL6 receiver must receive UH from donor");
    assert.isAbove(
      boosted.uhBoostedHunters,
      0,
      `expected >= 1 UH-boosted hunter (recvUH@${boosted.firstRecvUhTick}, dug=${boosted.dug})`
    );
    assert.isAbove(
      boosted.dug,
      0,
      `expected SK room energy dug > 0 (recvUH@${boosted.firstRecvUhTick}, uhHunters=${boosted.uhBoostedHunters})`
    );
    assert.isAbove(boosted.landed, 0, `expected positive energy landed in receiver (dug=${boosted.dug})`);
  });
});

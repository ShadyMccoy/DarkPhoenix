/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, findAll, objects, opsBot, runFor, towers } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM_A = "W0N0";
const ROOM_B = "W1N0";
const SWAMP_TRANSIT = "W1N1";
const REMOTE_SRC = "W1N2";
const TERMINAL_POS = { x: 34, y: 29 };
const LAB_OFFSETS: [number, number][] = [
  [1, 0],
  [2, 0],
  [1, 2]
];

function openTerrain(exits: { n?: boolean; s?: boolean; e?: boolean; w?: boolean }): string[] {
  const rows = BORDERED_TERRAIN.map(r => r.split(""));
  for (let i = 20; i <= 30; i++) {
    if (exits.n) rows[0][i] = ".";
    if (exits.s) rows[49][i] = ".";
  }
  for (let i = 20; i <= 30; i++) {
    if (exits.w) rows[i][0] = ".";
    if (exits.e) rows[i][49] = ".";
  }
  return rows.map(r => r.join(""));
}

describe("gym: 2-colony raw-mineral terminal share -> synth KH -> boost (no market)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-boost-share-raw");

  function runScenario(donorK: number, ticks: number) {
    const at = (dx: number, dy: number) => ({ x: 32 + dx, y: 27 + dy });
    const donorTermStore: Record<string, number> = { energy: 15000 };
    if (donorK > 0) donorTermStore.K = donorK;

    const sim = new FastSim({ botFile: bot.file, logConsole: false, audit: true });
    sim.addRoom(ROOM_A, BORDERED_TERRAIN, [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnA", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: donorTermStore },
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(ROOM_B, openTerrain({ n: true, w: true, s: true }), [
      { type: "controller", x: 25, y: 10, owned: true, level: 6, progress: 0 },
      { type: "source", x: 40, y: 25 },
      { type: "source", x: 10, y: 25 },
      { type: "spawn", name: "SpawnB", x: 25, y: 25, energy: 300 },
      { type: "storage", x: 25, y: 23, energy: 50000 },
      { type: "terminal", ...TERMINAL_POS, store: { energy: 15000, H: 10000 } },
      ...LAB_OFFSETS.map(([dx, dy]) => ({ type: "lab", ...at(dx, dy) })),
      ...towers(6),
      ...extensions(40, { energy: 50, level: 6 })
    ]);
    sim.addRoom(SWAMP_TRANSIT, openTerrain({ s: true, n: true }), [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
      { type: "source", x: 20, y: 20 },
      { type: "source", x: 30, y: 20 }
    ]);
    sim.addRoom(REMOTE_SRC, openTerrain({ s: true }), [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
      { type: "source", x: 20, y: 20 },
      { type: "source", x: 30, y: 20 }
    ]);
    sim.addRoom("W2N0", openTerrain({ e: true, w: true }), [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
      { type: "source", x: 20, y: 20 },
      { type: "source", x: 30, y: 20 }
    ]);
    sim.addRoom("W3N0", openTerrain({ e: true }), [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
      { type: "source", x: 20, y: 20 },
      { type: "source", x: 30, y: 20 }
    ]);
    sim.addRoom("W1S0", openTerrain({ n: true }), [
      { type: "controller", x: 25, y: 10, owned: false, level: 0, progress: 0 },
      { type: "source", x: 20, y: 20 },
      { type: "source", x: 30, y: 20 }
    ]);

    const roomMineral = (room: string, res: string): number =>
      objects(sim)
        .filter((o: any) => o.room === room)
        .reduce((sum: number, o: any) => sum + (o.store?.[res] || 0), 0);

    let firstReceivedKTick: number | null = null;
    let firstKhTick: number | null = null;
    let firstBoostTick: number | null = null;
    let peakKhB = 0;
    let totalKhReacted = 0;
    let boostedParts = 0;
    let prevKhB = 0;
    const seenBoosted = new Set<string>();

    runFor(sim, ticks, tick => {
      const kB = roomMineral(ROOM_B, "K");
      if (firstReceivedKTick === null && donorK > 0 && kB > 0) firstReceivedKTick = tick;
      const khB = roomMineral(ROOM_B, "KH");
      if (khB > prevKhB) totalKhReacted += khB - prevKhB;
      prevKhB = khB;
      if (khB > peakKhB) peakKhB = khB;
      if (firstKhTick === null && khB > 0) firstKhTick = tick;

      for (const o of objects(sim)) {
        if (o.type !== "creep" || !Array.isArray(o.body) || seenBoosted.has(o._id)) continue;
        const khParts = o.body.filter((p: any) => p.boost === "KH").length;
        if (khParts > 0) {
          seenBoosted.add(o._id);
          boostedParts += khParts;
          if (firstBoostTick === null) firstBoostTick = tick;
        }
      }
    });

    const auditA = sim.audit?.[ROOM_A] ?? {};
    const labsB = findAll(sim, "lab").filter((l: any) => l.room === ROOM_B);

    return {
      sim,
      firstReceivedKTick,
      firstKhTick,
      firstBoostTick,
      kLeftA: roomMineral(ROOM_A, "K"),
      kLeftB: roomMineral(ROOM_B, "K"),
      khLeftB: roomMineral(ROOM_B, "KH"),
      peakKhB,
      totalKhReacted,
      boostedCreeps: seenBoosted.size,
      boostedParts,
      terminalSendsA: auditA.terminalSends ?? 0,
      energySentA: auditA.terminalSent ?? 0,
      labsB: labsB.length
    };
  }

  it("Room A ships raw K to Room B (holding H + 3 labs + spawn-saturating remotes), B reacts >= 300 KH and boosts >= 1 creep", () => {
    const TICKS = 2000;
    const control = runScenario(0, TICKS);
    const shared = runScenario(10000, TICKS);

    assert.equal(control.sim.errors.length, 0, control.sim.errors[0]);
    assert.equal(shared.sim.errors.length, 0, shared.sim.errors[0]);
    assert.equal(control.totalKhReacted, 0, "control without K must react 0 KH");
    assert.equal(control.boostedCreeps, 0, "control without K must boost 0 creeps with KH");

    assert.equal(shared.energySentA, 0, "equal-energy rooms must not send energy");
    assert.isAtLeast(
      shared.terminalSendsA,
      1,
      `expected Room A terminal to send raw K (sends=${shared.terminalSendsA}, kA=${shared.kLeftA}, kB=${shared.kLeftB}, kh=${shared.totalKhReacted}, peak=${shared.peakKhB}, boost=${shared.boostedCreeps})`
    );
    assert.isNotNull(shared.firstReceivedKTick, "Room B must receive raw K from Room A");
    assert.isAtLeast(
      shared.totalKhReacted,
      300,
      `expected Room B labs to react >= 300 KH (reacted=${shared.totalKhReacted}, peak=${shared.peakKhB}, kB=${shared.kLeftB}, firstKh=${shared.firstKhTick})`
    );
    assert.isAtLeast(
      shared.boostedCreeps,
      1,
      `expected >= 1 creep boosted with KH (reacted=${shared.totalKhReacted}, peak=${shared.peakKhB}, khLeft=${shared.khLeftB})`
    );
  });
});

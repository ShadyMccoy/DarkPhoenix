import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { makeClusterTerrain, makeOwnedRoomObjects, makeUnownedRoomObjects } = require("../sim/expandGyms");

function setupWorld(botFile: string, roomRanks?: Record<string, { alone: number; added: number; mean: number; at: number; ownerSig: string }>) {
  const sim = new FastSim({ botFile, gclLevel: 2, logConsole: false });
  const rooms = ["W1N1", "W1N2", "W0N1"];
  sim.addRoom("W1N1", makeClusterTerrain("W1N1", rooms), makeOwnedRoomObjects("W1N1", { rcl: 4, storageEnergy: 20000 }));
  sim.addRoom(
    "W1N2",
    makeClusterTerrain("W1N2", rooms),
    makeUnownedRoomObjects({ sources: [[14, 22], [36, 34]], controller: [25, 42] })
  );
  sim.addRoom(
    "W0N1",
    makeClusterTerrain("W0N1", rooms),
    makeUnownedRoomObjects({ sources: [[14, 22], [36, 34]], controller: [40, 10] })
  );
  if (roomRanks) sim.memoryData.roomRanks = roomRanks;
  return sim;
}

function firstClaimed(sim: any, limit: number): { room: string | null; tick: number | null; errors: number } {
  let errors = 0;
  for (let t = 1; t <= limit; t++) {
    sim.tick();
    errors = sim.errors?.length ?? 0;
    const w1n2 = Object.values(sim.roomObjects).find((o: any) => o.type === "controller" && o.room === "W1N2") as any;
    const w0n1 = Object.values(sim.roomObjects).find((o: any) => o.type === "controller" && o.room === "W0N1") as any;
    if (w0n1?.user === "bot") return { room: "W0N1", tick: t, errors };
    if (w1n2?.user === "bot") return { room: "W1N2", tick: t, errors };
  }
  return { room: null, tick: null, errors };
}

describe("ops rank claim (ROOM-RANK-3)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-rank-claim");

  it("claims the farther higher-ranked room from Memory.roomRanks before the closer poorer room", () => {
    const nearControl = setupWorld(bot.file, {
      W1N1: { alone: 40, added: 40, mean: 40, at: 1, ownerSig: "" },
      W1N2: { alone: 40, added: 40, mean: 40, at: 1, ownerSig: "W1N1" },
      W0N1: { alone: 40, added: 40, mean: 40, at: 1, ownerSig: "W1N1" }
    });
    const control = firstClaimed(nearControl, 450);
    assert.equal(control.errors, 0, "no bot errors in equal-rank control");
    assert.equal(control.room, "W1N2", "equal-rank control claims nearest room W1N2 first");

    const ranked = setupWorld(bot.file, {
      W1N1: { alone: 40, added: 40, mean: 40, at: 1, ownerSig: "" },
      W1N2: { alone: 25, added: 25, mean: 25, at: 1, ownerSig: "W1N1" },
      W0N1: { alone: 120, added: 120, mean: 120, at: 1, ownerSig: "W1N1" }
    });
    const picked = firstClaimed(ranked, 450);
    assert.equal(picked.errors, 0, "no bot errors in ranked world");
    assert.equal(picked.room, "W0N1", "higher-ranked farther room W0N1 is claimed before closer poorer W1N2");
  });
});

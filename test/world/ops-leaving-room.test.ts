/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { objects, opsBot, runFor } from "../sim/opsWorld";

const { FastSim } = require("../sim/fastSim");
const { makeClusterTerrain, makeOwnedRoomObjects, makeUnownedRoomObjects } = require("../sim/expandGyms");

const HOME = "W1N1";
const WEAK = "W1N0";
const TICKS = 300;

describe("ops leaving room (LEAVING-ROOM)", function () {
  this.timeout(120000);
  const bot = opsBot("ops-leaving-room");

  /** With good open rooms to the north the weak room is the next to go; without them it stays. */
  function run(hasBetter: boolean): { sites: number; fed: boolean; fedWeak: boolean; errors: string[] } {
    const sim = new FastSim({ botFile: bot.file, gclLevel: 2, logConsole: false });
    const open = hasBetter ? ["W1N2", "W1N3", "W2N3", "W0N3", "W1N4"] : [];
    const rooms = [HOME, WEAK, ...open];
    const own = (room: string, over: object): void =>
      sim.addRoom(room, makeClusterTerrain(room, rooms), makeOwnedRoomObjects(room, { rcl: 4, ...over }));
    own(HOME, { storageEnergy: 20000 });
    own(WEAK, { storageEnergy: 20000, sources: [[14, 22]], extensions: 10 });
    for (const room of open) {
      const [sources, controller] =
        room === "W1N2" ? [[[14, 22]], [25, 42]] : [[[14, 22], [36, 34]], [25, 25]];
      sim.addRoom(room, makeClusterTerrain(room, rooms), makeUnownedRoomObjects({ sources, controller }));
    }
    const seen = { sites: 0, fed: false, fedWeak: false };
    const sends = (from: string, to: string): boolean =>
      (sim.memoryData.opsPlans?.[from]?.ops ?? []).some(
        (op: any) => op.kind === "haul" && op.inputs.toNodeId === `bank:${to}`
      );
    runFor(sim, TICKS, () => {
      if (objects(sim).find(o => o.type === "controller" && o.room === WEAK)?.user !== "bot") return;
      seen.sites = Math.max(seen.sites, objects(sim).filter(o => o.type === "constructionSite" && o.room === WEAK).length);
      seen.fed = seen.fed || sends(WEAK, HOME);
      seen.fedWeak = seen.fedWeak || sends(HOME, WEAK);
    });
    return { ...seen, errors: sim.errors };
  }

  it("the room next to be unclaimed starts no building and feeds its neighbour", () => {
    const { sites, fed, fedWeak, errors } = run(true);
    assert.equal(errors.length, 0, errors[0]);
    assert.equal(sites, 0, "building sites in the leaving room");
    assert.isTrue(fed, "it sends its energy next door");
    assert.isFalse(fedWeak, "nobody sends energy to it");
  });

  it("the same room builds when it stays", () => {
    const { sites, errors } = run(false);
    assert.equal(errors.length, 0, errors[0]);
    assert.isAbove(sites, 0, "building sites in the room that stays");
  });
});

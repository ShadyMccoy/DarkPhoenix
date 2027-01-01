/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

const { BOOST_LABS, BOOST_MARKET_BIDS, BOOST_STOCK, CASES, HOME, KEEPER_ROOM, keeperGymWorld } = require("../sim/keeperGym");

describe("gym: unshrunk LO-boosted 4-lair hunter on live W6S25 (HUNT-BOOST-OUTSHARE)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-hunt-boost-outshare");

  it("spawns an unshrunk 50-part LO-boosted hunter and clears W6S25 cleanly under market", () => {
    const c = CASES.find((x: any) => x.rcl === 7 && x.layout === "live W6S25");
    assert.isDefined(c);
    const sim = keeperGymWorld({ botFile: bot.file }, c, 0);
    const term = Object.values(sim.roomObjects).find((o: any) => o && o.room === HOME && o.type === "terminal") as any;
    assert.isDefined(term);
    Object.assign(term.store, BOOST_STOCK, { LO: 4000 });
    sim.addRoomObjects(
      HOME,
      BOOST_LABS.map((p: any) => ({ type: "lab", ...p }))
    );
    sim.setHistory("energy", Array(14).fill(148));
    sim.setHistory("X", Array(14).fill(898));
    for (const [resourceType, price] of Object.entries(BOOST_MARKET_BIDS)) {
      sim.addOrder({ type: "buy", resourceType, price, amount: 1000000, roomName: HOME });
    }

    let firstBoostTick = 0;
    let boostedBody: Record<string, number> | null = null;
    for (let t = 1; t <= 1600; t++) {
      sim.tick();
      if (!firstBoostTick) {
        const hunter = Object.values(sim.roomObjects).find(
          (o: any) =>
            o &&
            o.type === "creep" &&
            !o.spawning &&
            sim.memoryData.creeps?.[o.name]?.job === `hunt:${KEEPER_ROOM}` &&
            Array.isArray(o.body) &&
            o.body.some((p: any) => p.type === "heal" && p.boost === "LO")
        ) as any;
        if (hunter) {
          firstBoostTick = t;
          boostedBody = {};
          for (const p of hunter.body) boostedBody[p.type] = (boostedBody[p.type] ?? 0) + 1;
        }
      }
    }

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isAbove(firstBoostTick, 0, "expected a live LO-boosted hunter on W6S25");
    assert.isAtLeast(boostedBody!.attack, 18, "must keep unshrunk >=18 ATTACK parts (not shrunk 14A)");
    assert.isAtLeast(boostedBody!.heal, 4, "must keep unshrunk >=4 HEAL parts");
    assert.equal(boostedBody!.move, 25, "must keep full 25 MOVE parts");
    assert.equal(boostedBody!.attack + boostedBody!.heal + boostedBody!.move, 50, "must keep full 50-part unshrunk body");
    assert.isAbove(sim.getEnergyAudit(KEEPER_ROOM)?.harvested || 0, 0, "W6S25 must harvest SK energy");
    console.log(`  [hunt-boost-outshare] firstBoostTick=${firstBoostTick} body=${JSON.stringify(boostedBody)}`);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { opsBot } from "../sim/opsWorld";

const { BOOST_LABS, BOOST_MARKET_BIDS, BOOST_STOCK, CASES, HOME, KEEPER_ROOM, keeperGymWorld } = require("../sim/keeperGym");

describe("gym: 4-lair hunterHeal stays on T1 LO without synthesizing or applying LHO2/XLHO2 (HUNTER-HEAL-LO-ONLY)", function () {
  this.timeout(90000);
  const bot = opsBot("ops-hunter-heal-lo-only");

  it("boosts W6S25 hunter with LO and never sets LHO2/XLHO2 lab goals or hunter boosts", () => {
    const c = CASES.find((x: any) => x.rcl === 7 && x.layout === "live W6S25");
    assert.isDefined(c);
    const sim = keeperGymWorld({ botFile: bot.file }, c, 0);
    const term = Object.values(sim.roomObjects).find((o: any) => o && o.room === HOME && o.type === "terminal") as any;
    assert.isDefined(term);
    Object.assign(term.store, BOOST_STOCK, { L: 4000, O: 4000, H: 4000, X: 4000, OH: 2000, LO: 500 });
    sim.addRoomObjects(
      HOME,
      BOOST_LABS.map((p: any) => ({ type: "lab", ...p }))
    );
    sim.setHistory("energy", Array(14).fill(148));
    sim.setHistory("X", Array(14).fill(898));
    for (const [resourceType, price] of Object.entries(BOOST_MARKET_BIDS)) {
      sim.addOrder({ type: "buy", resourceType, price, amount: 1000000, roomName: HOME });
    }

    let sawLoHunter = false;
    const forbiddenGoals = new Set<string>();
    const forbiddenHunterBoosts = new Set<string>();

    for (let t = 1; t <= 1600; t++) {
      sim.tick();
      const react = (((sim.memoryData.opsPlans || {})[HOME] || {}).ops || []).find((o: any) => o.kind === "react");
      const goal = react?.inputs?.goal?.target;
      if (goal === "LHO2" || goal === "XLHO2") forbiddenGoals.add(goal);

      for (const o of Object.values(sim.roomObjects) as any[]) {
        if (
          !o ||
          o.type !== "creep" ||
          o.spawning ||
          sim.memoryData.creeps?.[o.name]?.job !== `hunt:${KEEPER_ROOM}` ||
          !Array.isArray(o.body)
        ) {
          continue;
        }
        for (const p of o.body) {
          if (p.boost === "LO") sawLoHunter = true;
          if (p.boost === "LHO2" || p.boost === "XLHO2") forbiddenHunterBoosts.add(p.boost);
        }
      }
    }

    assert.equal(sim.errors.length, 0, sim.errors[0]);
    assert.isTrue(sawLoHunter, "expected W6S25 hunter to receive T1 LO boost");
    assert.deepEqual([...forbiddenGoals], [], `unexpected higher-tier heal goals: ${[...forbiddenGoals].join(",")}`);
    assert.deepEqual(
      [...forbiddenHunterBoosts],
      [],
      `unexpected higher-tier hunter heal boosts: ${[...forbiddenHunterBoosts].join(",")}`
    );
  });
});

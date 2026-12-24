import { assert } from "chai";
import { BORDERED_TERRAIN, extensions, objects, opsBot, plan, runUntil } from "../sim/opsWorld";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FastSim } = require("../sim/fastSim");

const ROOM = "W0N0";
const SPAWN = { x: 25, y: 25 };

/**
 * A colony whose spawn store is empty while energy sits in the room. `miners` is
 * the number of live WORK creeps parked on a mine job — the planner's
 * `hasLiveInflow` test counts exactly these, and it is what gates the survival
 * heartbeat. Nothing here can carry: the situation under test is "the spawn is
 * empty and no live creep will refill it".
 */
function emptySpawn(botFile: string, miners: number) {
  const sim = new FastSim({ botFile, logConsole: false });
  sim.addRoom(ROOM, BORDERED_TERRAIN, [
    { type: "controller", x: 25, y: 10, owned: true, level: 4, progress: 0 },
    { type: "source", x: 40, y: 25 },
    { type: "spawn", name: "Spawn1", ...SPAWN, energy: 0 },
    ...extensions(8, { level: 4 }),
    // Energy IS in the room, one step off the spawn — this colony is not poor.
    { type: "energy", x: 26, y: 25, energy: 2000 },
    ...Array.from({ length: miners }, (_, i) => ({
      type: "creep",
      name: `seed_miner_${i}`,
      body: ["work", "move"],
      x: 39,
      y: 25,
      ttl: 1200
    }))
  ]);
  // Stands in for a mining op the planner would otherwise have to staff itself:
  // the claim is about the spawn's recovery, not about how the miner got there.
  sim.memoryData.creeps = sim.memoryData.creeps || {};
  for (let i = 0; i < miners; i++) {
    sim.memoryData.creeps[`seed_miner_${i}`] = { job: "mine:seeded", opRoom: ROOM, arrived: true };
  }
  return sim;
}

const spawnStore = (sim: any): number =>
  objects(sim)
    .filter(o => o.type === "spawn" || o.type === "extension")
    .reduce((s, o) => s + ((o.energy as number) || 0), 0);

const bought = (sim: any, miners: number): boolean =>
  objects(sim).filter(o => o.type === "creep").length > miners;

describe("ops spawn lockout", function () {
  this.timeout(120000);
  const bot = opsBot("ops-lockout");

  // Control: with nobody alive the heartbeat fires, so the empty spawn recovers.
  // This is the same world minus the gate, and it must pass — it proves the
  // situation is winnable and the scenario well-formed.
  it("with no creeps alive, an empty spawn still buys a recovery body", () => {
    const sim = emptySpawn(bot.file, 0);
    assert.isTrue(runUntil(sim, 300, () => bought(sim, 0)), "nothing was ever spawned");
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  // The claim: a live miner must not disable the lockout escape. `hasLiveInflow`
  // asks "is anyone mining", but the spawn is refilled by delivery, not by
  // mining — so one parked miner is enough to withhold the heartbeat forever.
  it("with a live miner and an empty spawn, the colony still buys something", () => {
    const sim = emptySpawn(bot.file, 1);
    const ordered = runUntil(sim, 300, () => bought(sim, 1));
    assert.isTrue(
      ordered,
      `spawn locked out: store ${spawnStore(sim)} with 2000e on the ground, ` +
        `plan ops ${JSON.stringify((plan(sim, ROOM)?.ops ?? []).map((o: any) => o.kind))}`
    );
    assert.equal(sim.errors.length, 0, sim.errors[0]);
  });

  it("the survival heartbeat is planned whenever the spawn cannot pay", () => {
    const sim = emptySpawn(bot.file, 1);
    runUntil(sim, 50, () => false);
    const ops = plan(sim, ROOM)?.ops ?? [];
    assert.isTrue(
      ops.some((o: any) => o.heartbeat),
      "no heartbeat op was planned while the spawn sat empty"
    );
  });
});

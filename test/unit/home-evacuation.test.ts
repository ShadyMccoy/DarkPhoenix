/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires */
import { assert } from "chai";
import { guardCrew } from "../../src/sizing";
import { opsBodyCost } from "../../src/ops/ops";
import { mustLeaveHome } from "../../src/ops/planner";
const constants = require("@screeps/common/lib/constants");

Object.assign(global as any, constants);

const HOME = "W1N1";
const LONER = { until: 1500, hits: 1000, shots: 10, heal: 0, npc: true };
const PAIR = { until: 1500, hits: 2000, shots: 40, heal: 0, npc: true };
const guard = { memory: { job: `guard:${HOME}` } };

const graph = (o: any = {}): any => ({
  tick: 1,
  roomName: HOME,
  raids: o.raid ? { [HOME]: o.raid } : o.raids ?? {},
  towers: o.towers ?? [],
  safe: o.safe ?? false,
  spawnNode: { id: `spawn:${HOME}` },
  rooms: {
    [HOME]: { energyAvailable: o.energy ?? 550, energyCapacityAvailable: 550, creeps: o.creeps ?? [] }
  }
});

describe("leaving home to a raid", () => {
  const price = opsBodyCost(guardCrew(550, LONER, 8)!.body);

  it("the loner can be beaten by guards at level 2, the pair cannot", () => {
    assert.isNotNull(guardCrew(550, LONER, 8));
    assert.isNull(guardCrew(550, PAIR, 8));
  });

  for (const { name, leaves, ...o } of [
    { name: "no raid", leaves: false },
    { name: "a raid on a remote only", raids: { W2N1: PAIR }, leaves: false },
    { name: "a raid guards beat, and the price of one in hand", raid: LONER, energy: price, leaves: false },
    { name: "a raid guards beat, but no money for one", raid: LONER, energy: price - 1, leaves: true },
    { name: "no money left because the guard is bought", raid: LONER, energy: 0, creeps: [guard], leaves: false },
    { name: "a raid no guards beat", raid: PAIR, leaves: true },
    { name: "a raid no guards beat, met by one all the same", raid: PAIR, creeps: [guard], leaves: true },
    { name: "a raid no guards beat, under a tower", raid: PAIR, towers: [{}], leaves: false },
    { name: "a raid no guards beat, in safe mode", raid: PAIR, safe: true, leaves: false },
    { name: "a raid by players, who do not give up", raid: { ...PAIR, npc: false }, leaves: false }
  ] as any[]) {
    it(`${name}: ${leaves ? "leave" : "stay"}`, () => assert.equal(mustLeaveHome(graph(o)), leaves));
  }
});

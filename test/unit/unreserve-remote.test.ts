/* eslint-disable @typescript-eslint/no-explicit-any */
import { assert } from "chai";
import { runReserve } from "../../src/ops/defs/reserve";

Object.assign(global, require("@screeps/common/lib/constants"));

describe("reserver at a controller others hold", () => {
  const g = global as any;
  const { Game: savedGame } = g;
  before(() => (g.Game = { time: 1, cpu: { getUsed: () => 0 } }));
  after(() => (g.Game = savedGame));

  const at = (username?: string) => {
    const done: string[] = [];
    const controller = { id: "c", ...(username ? { reservation: { username, ticksToEnd: 900 } } : {}) };
    const creep = {
      room: { name: "W0N1" },
      pos: { x: 24, y: 25, roomName: "W0N1" },
      owner: { username: "me" },
      memory: { arrived: true },
      ticksToLive: 400,
      getActiveBodyparts: () => 2,
      attackController: () => (done.push("attack"), OK),
      reserveController: () => (done.push("reserve"), OK)
    };
    const node = { id: "ctrl:c", kind: "controller", room: "W0N1", x: 25, y: 25, controller };
    const report = runReserve(node as any, creep as any);
    return { done, gave: report.gave[0].amount };
  };

  it("takes the Invaders' reservation down, and counts the CLAIM as given", () => {
    assert.deepEqual(at("Invader"), { done: ["attack"], gave: 2 });
  });

  it("reserves a free controller and our own", () => {
    assert.deepEqual(at(), { done: ["reserve"], gave: 2 });
    assert.deepEqual(at("me"), { done: ["reserve"], gave: 2 });
  });

  it("does not attack another player's reservation", () => {
    assert.notInclude(at("someone").done, "attack");
  });
});

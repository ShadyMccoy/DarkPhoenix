import { assert } from "chai";
import { plan } from "../sim/imagine";

const sources = [10, 20];
const remotes = Array.from({ length: 14 }, (_, i) => 45 + 5 * i);
const at = (rcl: number) => plan({ rcl, sources, remotes });

describe("imagined rooms: what the planner says about rooms that do not exist", () => {
  it("earns more at level 7, where the second spawn mines what one could not", () => {
    assert.isAbove(at(7).net, at(6).net + 10);
  });

  it("never earns less at a higher level", () => {
    const nets = [4, 5, 6, 7, 8].map(rcl => at(rcl).net);
    for (let i = 1; i < nets.length; i++) assert.isAtLeast(nets[i], nets[i - 1] - 0.5, nets.join(" "));
  });

  it("upgrades more with energy in the bank", () => {
    assert.isAbove(plan({ rcl: 6, bank: 100000 }).expectedCpEt, 2 * plan({ rcl: 6 }).expectedCpEt);
  });

  const send = (walk: number, rcl: number): number => plan({ rcl: 8, bank: 500000, neighbour: { walk, rcl } }).sent;

  it("sends stored energy to a young neighbour, not to an equal and not too far", () => {
    assert.isAbove(send(60, 6), 100);
    assert.equal(send(60, 8), 0);
    assert.equal(send(300, 6), 0);
  });
});

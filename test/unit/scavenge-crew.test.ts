import { assert } from "chai";
import { hoardNow } from "../../src/ops/hoards";
import { opsBodyCost } from "../../src/ops/defs/shared";
import { scavengeCrew } from "../../src/ops/defs/scavenge";

const LIFE = 1500;

describe("scavenge crew", () => {
  const price = (c: NonNullable<ReturnType<typeof scavengeCrew>>): number => c.count * opsBodyCost(c.body);

  for (const [energy, refillEt, dist] of [
    [2000, 0, 50],
    [2000, 0, 100],
    [2000, 10, 50],
    [20000, 0, 50],
    [300000, 0, 80]
  ]) {
    it(`${energy} with ${refillEt}/t refill, ${dist} away: brings twice its price`, () => {
      const crew = scavengeCrew({ energy, refillEt, dist }, 2300)!;
      assert.isNotNull(crew);
      const trips = Math.floor((LIFE - dist) / (2 * dist));
      const brings = Math.min(energy + refillEt * (LIFE - dist), trips * crew.count * crew.body.carry * 50);
      assert.isAtLeast(brings, 2 * price(crew));
    });
  }

  it("a full container is not worth a hauler that takes it in one go", () => {
    assert.isBelow(price(scavengeCrew({ energy: 2000, refillEt: 0, dist: 50 }, 5000)!), 1001);
  });

  it("nobody goes for scraps, nor where one life is not a round trip", () => {
    assert.isNull(scavengeCrew({ energy: 300, refillEt: 0, dist: 30 }, 2300));
    assert.isNull(scavengeCrew({ energy: 1e6, refillEt: 0, dist: 800 }, 2300));
  });
});

describe("hoards out of sight", () => {
  it("a container in use is forgotten, a storage left behind is not, a pile rots", () => {
    const at = { x: 1, y: 1 };
    assert.equal(hoardNow({ ...at, stored: 2000, loose: 0 }, 1600, 1600).energy, 0);
    assert.equal(hoardNow({ ...at, stored: 9000, loose: 0, left: true }, 1600, 1600).energy, 9000);
    assert.closeTo(hoardNow({ ...at, stored: 0, loose: 1000 }, 1000, 1000).energy, 368, 1);
  });

  it("one that ran over fills again, to its brim at most", () => {
    const h = { x: 1, y: 1, stored: 0, loose: 0, refill: 10, until: 1500 };
    assert.equal(hoardNow(h, 50, 50).energy, 500);
    assert.equal(hoardNow(h, 1000, 1000).energy, 2000);
  });
});

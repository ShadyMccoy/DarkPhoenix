import { assert } from "chai";
import { BodyShape, CREEP_LIFE, bodyCost, plainWalk, walkPace } from "../../src/primitives";
import { planUpgraders } from "../../src/ops/upgradeScore";
import { scoreSpawn } from "../../src/ops/ops";
import { upgraderBody } from "../../src/sizing";

const lifeAt = (body: BodyShape, walk: number): number => CREEP_LIFE - walk * walkPace(body);
const worth = (body: BodyShape, walk: number): number => (body.work * lifeAt(body, walk)) / bodyCost(body);

describe("upgraders pay for their own walk", () => {
  it("at every size, from 15 tiles on, no other number of MOVE does over 1% more work for its price", () => {
    for (let work = 1; work <= 15; work++) {
      for (const walk of [15, 20, 30, 45, 80]) {
        const picked = upgraderBody(5600, work, walk)!;
        const best = Math.max(
          ...Array.from({ length: work }, (_, i) => worth({ ...picked, move: i + 1 }, walk))
        );
        assert.isAtLeast(worth(picked, walk), 0.99 * best, `${work}W at ${walk} tiles got ${picked.move}M`);
      }
    }
  });

  it("an 11W upgrader 45 tiles out buys the MOVE that a 15W one does", () => {
    assert.deepEqual(upgraderBody(5600, 11, 45), { work: 11, carry: 2, move: 3 });
  });

  it("from 15 tiles on, the crew that is picked is priced for the life its own body has left on arrival", () => {
    for (const budget of [550, 1300, 2300, 5600]) {
      for (const walk of [15, 20, 45]) {
        for (const flow of [4, 8, 11, 20, 40]) {
          const { body, each } = planUpgraders(flow, budget, 0, walk, 10)!;
          assert.equal(
            each.arrivalTtl,
            scoreSpawn(body, walk).arrivalTtl,
            `${body.work}W${body.move}M, budget ${budget}, walk ${walk}, flow ${flow}`
          );
        }
      }
    }
  });

  it("a paved tile is half a plain one, so a road leaves an upgrader with less MOVE", () => {
    assert.equal(plainWalk(40), 40);
    assert.equal(plainWalk(40, 1), 20);
    assert.equal(plainWalk(40, 0.5), 30);
    const onRoad = upgraderBody(5600, 15, plainWalk(30, 1))!;
    assert.isBelow(onRoad.move, upgraderBody(5600, 15, 30)!.move);
  });

  it("a road never makes upgraders look cheaper on a short walk, nor a long walk short", () => {
    for (const tiles of [0, 5, 10, 14, 15]) assert.equal(plainWalk(tiles, 1), tiles);
    for (const tiles of [16, 20, 29]) assert.equal(plainWalk(tiles, 1), 15);
  });
});

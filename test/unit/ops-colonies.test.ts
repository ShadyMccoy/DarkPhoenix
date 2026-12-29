/** Which owned room settles which new one. */
import { assert } from "chai";
import { CLAIMER_COST, Land, claimWorth, dangerAfter, shedColony, sponsorColonies } from "../../src/ops/colonies";

const at: Record<string, number> = { A: 0, near: 50, B: 100, mid: 130, far: 200 };
const walk = (home: string, land: Land): number => Math.abs(at[home] - at[land.room]);
const land = (room: string, extra: Partial<Land> = {}): Land => ({
  room,
  controllerNodeId: `ctrl:${room}`,
  sources: 2,
  owned: false,
  ...extra
});
const big = (room: string) => ({ room, budget: CLAIMER_COST });
const small = (room: string) => ({ room, budget: 300 });
const rooms = (s: Record<string, Land>): Record<string, string> =>
  Object.keys(s).reduce((o, home) => ({ ...o, [home]: s[home].room }), {});

describe("ops colonies: who settles what", () => {
  it("claims no more rooms than GCL has slots for", () => {
    const lands = [land("near"), land("mid"), land("far")];
    assert.deepEqual(rooms(sponsorColonies([big("A"), big("B")], lands, 0, walk)), {});
    assert.equal(Object.keys(sponsorColonies([big("A"), big("B")], lands, 1, walk)).length, 1);
    assert.equal(Object.keys(sponsorColonies([big("A"), big("B")], lands, 3, walk)).length, 2, "one colony per home");
  });

  it("settles the room already claimed before claiming another", () => {
    const got = sponsorColonies([big("A")], [land("near"), land("far", { owned: true })], 5, walk);
    assert.deepEqual(rooms(got), { A: "far" });
  });

  it("a room too small to hire a claimer settles nothing, however near", () => {
    const got = sponsorColonies([big("A"), small("B")], [land("mid", { owned: true })], 5, walk);
    assert.deepEqual(rooms(got), { A: "mid" });
    assert.deepEqual(rooms(sponsorColonies([small("B")], [land("mid")], 5, walk)), {});
  });

  it("a claimer on its way keeps its target when a nearer home can claim it too", () => {
    const got = sponsorColonies([big("A"), big("B")], [land("mid"), land("far")], 1, walk, { "ctrl:mid": "A" });
    assert.deepEqual(rooms(got), { A: "mid" });
  });

  describe("a room another player attacked", () => {
    const DAY = 20000;
    const after = (days: number): Partial<Land> => ({ danger: dangerAfter(days * DAY) });
    const claimed = (lands: Land[]): string[] => Object.values(rooms(sponsorColonies([big("A")], lands, 5, walk)));
    const daysUntil = (sources: number, steps: number): number => {
      let days = 0;
      while (claimWorth({ sources, ...after(days) }, steps) <= 0) days++;
      return days;
    };

    it("is not claimed for days, even with nothing else to claim, and is one day tried again", () => {
      assert.deepEqual(claimed([land("near", after(0))]), []);
      assert.deepEqual(claimed([land("near", after(5))]), []);
      assert.deepEqual(claimed([land("near", after(40))]), ["near"]);
    });

    it("comes after a poorer room that was left in peace, until the attack is long past", () => {
      const poorer = land("mid", { sources: 1 });
      assert.deepEqual(claimed([land("near", after(12)), poorer]), ["mid"]);
      assert.deepEqual(claimed([land("near", after(60)), poorer]), ["near"]);
    });

    it("is tried again sooner the better it is", () => {
      const great = daysUntil(2, 50);
      const poor = daysUntil(1, 300);
      assert.isAtLeast(great, 7);
      assert.isAbove(poor, 2 * great);
      assert.isBelow(poor, 60);
    });

    it("is settled all the same while it is ours", () => {
      assert.deepEqual(claimed([land("near", { owned: true, ...after(0) })]), ["near"]);
    });

    it("is not what we give up a quiet room for", () => {
      const lands = [land("far", { owned: true }), land("near", after(1))];
      assert.isNull(shedColony([big("A")], lands, 0, walk, new Set()));
      assert.equal(shedColony([big("A")], [lands[0], land("near")], 0, walk, new Set())?.room, "far");
    });
  });

  it("a room no home can walk to, or without sources, is left alone", () => {
    assert.deepEqual(rooms(sponsorColonies([big("A")], [land("near")], 5, () => null)), {});
    assert.deepEqual(rooms(sponsorColonies([big("A")], [land("near", { sources: 0 })], 5, walk)), {});
  });
});

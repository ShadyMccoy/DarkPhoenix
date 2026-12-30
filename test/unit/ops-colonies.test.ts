/** Which owned room settles which new one. */
import { assert } from "chai";
import {
  CLAIMER_COST,
  Land,
  RANK_WALK_SCALE,
  RANK_WORTH_SCALE,
  claimMineTargets,
  claimWorth,
  dangerAfter,
  rankedWorth,
  shedColony,
  sponsorColonies
} from "../../src/ops/colonies";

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

  describe("walks are dear", () => {
    const names = (letter: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${letter}${i}`);
    const homes = names("H", 20).map(big);
    const lands = names("L", 20).map(room => land(room));
    const apart = (home: string, { room }: Land): number =>
      20 + 40 * Math.abs(Number(home.slice(1)) - Number(room.slice(1)));
    const counting = () => {
      const walked = new Set<string>();
      const far = (home: string, l: Land): number => (walked.add(home + l.room), apart(home, l) + 5);
      return { walked, far };
    };

    it("only pairs that could be the best are walked, and the choice stays the same", () => {
      const { walked, far } = counting();
      const all = counting();
      const got = sponsorColonies(homes, lands, 3, far, {}, apart);
      assert.deepEqual(got, sponsorColonies(homes, lands, 3, all.far));
      assert.equal(all.walked.size, 400);
      assert.isAtMost(walked.size, 20);
    });

    it("no room is walked to when there is no slot to claim it with, nor a room to give up", () => {
      const { walked, far } = counting();
      sponsorColonies(homes, lands, 0, far, {}, apart);
      claimMineTargets(homes, lands, 0, far, {}, {}, apart);
      shedColony(homes, lands, 0, far, new Set(), apart);
      assert.equal(walked.size, 0);
    });

    it("nothing is chosen while a walk that matters is not known", () => {
      const unknown = (): undefined => undefined;
      assert.isUndefined(sponsorColonies(homes, lands, 1, unknown));
      assert.isUndefined(claimMineTargets(homes, lands, 1, unknown));
      assert.isUndefined(shedColony(homes, [...lands, land("L30", { owned: true })], 0, unknown, new Set()));
    });
  });

  it("a room no home can walk to, or without sources, is left alone", () => {
    assert.deepEqual(rooms(sponsorColonies([big("A")], [land("near")], 5, () => null)), {});
    assert.deepEqual(rooms(sponsorColonies([big("A")], [land("near", { sources: 0 })], 5, walk)), {});
  });

  describe("ROOM-RANK-3: claim by rankedWorth instead of landWorth(rank/8, walk)", () => {
    const DAY = 20000;
    const after = (days: number): Partial<Land> => ({ danger: dangerAfter(days * DAY) });

    it("scores ranked rooms with rank / (RANK_WORTH_SCALE * (1 + walk / RANK_WALK_SCALE))", () => {
      assert.equal(RANK_WORTH_SCALE, 500);
      assert.equal(RANK_WALK_SCALE, 1000);
      assert.closeTo(rankedWorth(16.72, 50), 16.72 / (500 * 1.05), 1e-12);
      assert.equal(claimWorth({ sources: 2, rank: 16.72 }, 50), rankedWorth(16.72, 50));
      assert.isAbove(claimWorth({ sources: 2, rank: 123 }, 140), claimWorth({ sources: 2, rank: 45 }, 40) * 2.4);
      assert.isAbove(claimWorth({ sources: 2, rank: 19.88 }, 64), claimWorth({ sources: 1, rank: 18.25 }, 34));
      assert.isAbove(claimWorth({ sources: 2, rank: 40 }, 35), claimWorth({ sources: 2, rank: 40 }, 65));
    });

    it("preserves danger and WIPE_COST calibration under rankedWorth", () => {
      const daysUntil = (entry: Pick<Land, "sources" | "rank">, steps: number): number => {
        let days = 0;
        while (claimWorth({ ...entry, ...after(days) }, steps) <= 0) days++;
        return days;
      };
      assert.closeTo(claimWorth({ sources: 2, rank: 16.72 }, 50), claimWorth({ sources: 2 }, 50), 0.002);
      assert.equal(daysUntil({ sources: 2, rank: 16.72 }, 50), daysUntil({ sources: 2 }, 50));
      assert.equal(claimWorth({ sources: 2, rank: 120, danger: 1 }, 50), claimWorth({ sources: 2, danger: 1 }, 50));
      assert.isBelow(claimWorth({ sources: 2, rank: 120, danger: 1 }, 50), 0);
      assert.isBelow(daysUntil({ sources: 2, rank: 113 }, 50), daysUntil({ sources: 2, rank: 40 }, 50));
    });

    it("falls back identically to sources when rank is absent, zero, negative, or NaN", () => {
      const base = claimWorth({ sources: 2 }, 50);
      assert.equal(claimWorth({ sources: 2, rank: undefined }, 50), base);
      assert.equal(claimWorth({ sources: 2, rank: 0 }, 50), base);
      assert.equal(claimWorth({ sources: 2, rank: -25 }, 50), base);
      assert.equal(claimWorth({ sources: 2, rank: Number.NaN }, 50), base);
    });

    it("sponsors and claim-mines a farther higher-ranked room over a closer poorer room", () => {
      const near = land("near", { sources: 2, rank: 45 });
      const far = land("far", { sources: 2, rank: 123 });
      const rankWalk = (_home: string, l: Land): number => (l.room === "near" ? 40 : 140);
      assert.deepEqual(rooms(sponsorColonies([big("A")], [near, far], 1, rankWalk)), { A: "far" });
      assert.deepEqual(
        claimMineTargets([big("A")], [near, far], 1, rankWalk).A.map(l => l.room),
        ["far"]
      );

      const closeOne = land("near", { sources: 1, rank: 18.25 });
      const farTwo = land("mid", { sources: 2, rank: 19.88 });
      const claimOrderWalk = (_home: string, l: Land): number => (l.room === "near" ? 34 : 64);
      assert.deepEqual(rooms(sponsorColonies([big("A")], [closeOne, farTwo], 1, claimOrderWalk)), { A: "mid" });
    });

    it("keeps shedColony on the same rank scale when both owned and open rooms are ranked", () => {
      const owned = land("near", { owned: true, sources: 2, rank: 42 });
      const slightlyBetter = land("mid", { owned: false, sources: 2, rank: 44 });
      const sameWalk = (): number => 50;
      assert.isNull(shedColony([big("A")], [owned, slightlyBetter], 0, sameWalk, new Set()));

      const muchBetter = land("mid", { owned: false, sources: 2, rank: 100 });
      assert.equal(shedColony([big("A")], [owned, muchBetter], 0, sameWalk, new Set())?.room, "near");
    });

    it("falls back to sources across the pool when ranked and unranked rooms are mixed", () => {
      const closeOneSrc = land("near", { sources: 1, rank: 40 });
      const farTwoSrc = land("mid", { sources: 2 });
      const mixedWalk = (_home: string, l: Land): number => (l.room === "near" ? 35 : 65);
      assert.deepEqual(rooms(sponsorColonies([big("A")], [closeOneSrc, farTwoSrc], 1, mixedWalk)), { A: "mid" });
      assert.deepEqual(
        claimMineTargets([big("A")], [closeOneSrc, farTwoSrc], 1, mixedWalk).A.map(l => l.room),
        ["mid"]
      );

      const closeOneSrcHigherRank = land("near", { sources: 1, rank: 40 });
      const farTwoSrcLowerRank = land("mid", { sources: 2, rank: 20 });
      assert.deepEqual(rooms(sponsorColonies([big("A")], [closeOneSrcHigherRank, farTwoSrcLowerRank], 1, mixedWalk)), {
        A: "near"
      });
      assert.deepEqual(
        claimMineTargets([big("A")], [closeOneSrcHigherRank, farTwoSrcLowerRank], 1, mixedWalk).A.map(l => l.room),
        ["near"]
      );
    });

    it("ignores unreachable unranked rooms when deciding whether to score reachable rooms by rank", () => {
      const near = land("near", { sources: 2, rank: 25 });
      const far = land("far", { sources: 2, rank: 115 });
      const unreachableUnranked = land("mid", { sources: 2 });
      const partialWalk = (home: string, l: Land): number | null => (l.room === "mid" ? null : walk(home, l));
      assert.deepEqual(rooms(sponsorColonies([big("A")], [near, far, unreachableUnranked], 1, partialWalk)), {
        A: "far"
      });
      assert.deepEqual(
        claimMineTargets([big("A")], [near, far, unreachableUnranked], 1, partialWalk).A.map(l => l.room),
        ["far"]
      );
    });
  });
});

import { assert } from "chai";
import { fillerBody, fillerCount } from "../../src/sizing";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { FILLER_CASES, runFillerStrip } = require("../sim/fillerStrip");

const TICKS = 500;
const EXT_CAP = (rcl: number) => (rcl >= 8 ? 200 : rcl >= 7 ? 100 : 50);

describe("ops filler throughput", function () {
  this.timeout(120000);

  const sacCases = [
    { id: "F01", maxIdleGap: 0.1 },
    { id: "F02", maxIdleGap: 0.12 },
    { id: "F03", maxIdleGap: 0.15 },
    { id: "F04", maxIdleGap: 0.15 },
    { id: "F05", maxIdleGap: 0.15 },
    { id: "F09", maxIdleGap: 0.15 },
    { id: "F10", maxIdleGap: 0.15 }
  ];
  const wantedIds = new Set(sacCases.map(c => c.id));
  const activeCases = FILLER_CASES.filter((c: any) => wantedIds.has(c.id));

  let rooms: any[];
  let oracle: any[];

  before(() => {
    const base = runFillerStrip(activeCases, TICKS, { oracle: false });
    const ora = runFillerStrip(activeCases, TICKS, { oracle: true });
    assert.equal(base.errors.length, 0, base.errors[0]);
    assert.equal(ora.errors.length, 0, ora.errors[0]);
    rooms = base.rooms;
    oracle = ora.rooms;
  });

  for (const c of sacCases) {
    it(`${c.id} plans the derived filler headcount and keeps spawn-idle within ${Math.round(c.maxIdleGap * 100)}% of oracle`, () => {
      const idx = rooms.findIndex(r => r.id === c.id);
      const r = rooms[idx];
      const o = oracle[idx];
      const extCap = EXT_CAP(r.rcl);
      const estate = 300 + r.exts * extCap;
      const body = fillerBody(estate, estate)!;
      const expectedCount = fillerCount(body, estate, r.spawns, extCap);
      assert.equal(r.planWant, expectedCount, `${r.label}: planned filler count`);
      const gap = r.spawnIdleLow - o.spawnIdleLow;
      assert.isAtMost(
        gap,
        c.maxIdleGap,
        `${r.label}: idle ${Math.round(r.spawnIdleLow * 100)}% vs oracle ${Math.round(o.spawnIdleLow * 100)}% (${r.planWant}x${r.planBody}, fill ${r.filledEt.toFixed(1)} e/t, avgW ${r.avgWait.toFixed(1)}t, maxW ${r.maxWait}t)`
      );
    });
  }
});

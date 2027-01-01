import { expect } from "chai";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PHALANX_DRILLS, cleanupCompiled, runPhalanxDrill } = require("../sim/phalanxGym") as {
  PHALANX_DRILLS: { id: string }[];
  cleanupCompiled: () => void;
  runPhalanxDrill: (id: string) => {
    id: string;
    pass: boolean;
    errors: number;
    tears: number;
    bounces: number;
    detail: string;
  };
};

describe("phalanx doctrine drills (FastSim @screeps/engine)", function () {
  this.timeout(60000);

  after(() => {
    cleanupCompiled();
  });

  for (const drill of PHALANX_DRILLS) {
    it(`passes ${drill.id}`, () => {
      const res = runPhalanxDrill(drill.id);
      expect(res.errors, `${res.id} errors (${res.detail})`).to.equal(0);
      expect(res.bounces, `${res.id} exit bounces (${res.detail})`).to.equal(0);
      expect(res.tears, `${res.id} tears/losses (${res.detail})`).to.equal(0);
      expect(res.pass, `${res.id} failed: ${res.detail}`).to.equal(true);
    });
  }
});

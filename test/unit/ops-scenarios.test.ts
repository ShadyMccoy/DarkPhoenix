import { assert } from "chai";
import { mkdtempSync, rmdirSync, unlinkSync, readdirSync, statSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { loadScenarioDir, runBatched, TOPICS, topicConfig } = require("../../scripts/scenario-kit");

const SCENARIOS_ROOT = path.resolve(__dirname, "../scenarios");

/** Topic directories under test/scenarios/ that are registered in scenario-kit/topics.js. */
function registeredTopics(): string[] {
  let entries: string[];
  try {
    entries = readdirSync(SCENARIOS_ROOT);
  } catch {
    return [];
  }
  return entries.filter((t) => statSync(path.join(SCENARIOS_ROOT, t)).isDirectory() && t in TOPICS);
}

describe("ops scenario regression (test/scenarios/*)", function () {
  this.timeout(120000);
  let botFile: string;
  let tempDir: string;

  before(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "ops-scenarios-"));
    botFile = path.join(tempDir, "bot.js");
    buildSync({
      entryPoints: ["src/ops/main.ts"],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: botFile,
    });
  });

  after(() => {
    unlinkSync(botFile);
    rmdirSync(tempDir);
  });

  // Adding a new op's scenarios is "register the topic in scenario-kit/topics.js
  // and drop YAML files under test/scenarios/<topic>/" — no new test to write.
  for (const topic of registeredTopics()) {
    it(`${topic}: systematic sweep from test/scenarios/${topic}`, () => {
      const scenarios = loadScenarioDir(path.join(SCENARIOS_ROOT, topic));
      if (scenarios.length === 0) return;

      const config = topicConfig(topic);
      const { passed, total, errors } = runBatched({
        scenarios,
        botFile,
        buildRoom: config.buildRoom,
        setupMemory: config.setupMemory,
        testMode: config.testMode,
      });

      if (errors[0]) console.log(`[${topic}] first error:`, errors[0]);
      const minPassRate = config.minPassRate ?? 1;
      assert.isAtLeast(passed, total * minPassRate, `${topic} scenarios passed (${passed}/${total})`);
    });
  }
});

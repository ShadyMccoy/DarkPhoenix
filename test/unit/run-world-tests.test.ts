import { assert } from "chai";
import { execFileSync, spawn, ChildProcess } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const REPO_ROOT = path.resolve(__dirname, "../..");
const RUNNER_SCRIPT = path.join(REPO_ROOT, "scripts/run-world-tests.js");

const EXPECTED_HEAVY = [
  "ops-chain.test.ts",
  "ops-dig.test.ts",
  "ops-react.test.ts",
  "ops-react-10.test.ts",
  "ops-sell.test.ts"
];

interface DryRunEntry {
  weight: number;
  relPath: string;
  name: string;
}

function runDryRun(tier: "fast" | "heavy" | "all"): DryRunEntry[] {
  const out = execFileSync(process.execPath, [RUNNER_SCRIPT, "--tier", tier, "--dry-run"], {
    cwd: REPO_ROOT,
    encoding: "utf8"
  });
  const entries: DryRunEntry[] = [];
  for (const line of out.split(/\r?\n/)) {
    const match = /^\s*w=\s*(\d+)\s+(test\/world\/([^\s]+\.test\.ts))\s*$/.exec(line);
    if (match) {
      entries.push({ weight: Number(match[1]), relPath: match[2], name: match[3] });
    }
  }
  return entries;
}

function listWorkerPids(ppid: number): number[] {
  try {
    const out = execFileSync("ps", ["-o", "pid=,args=", "--ppid", String(ppid)], { encoding: "utf8" });
    return out
      .split(/\r?\n/)
      .filter(line => line.includes("world-test-worker.js"))
      .map(line => Number(line.trim().split(/\s+/)[0]))
      .filter(pid => Number.isInteger(pid) && pid > 0);
  } catch {
    return [];
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function listTempBotDirs(tmpDir: string): string[] {
  if (!fs.existsSync(tmpDir)) return [];
  return fs
    .readdirSync(tmpDir)
    .filter(name => name.startsWith("world-ops-bot-"))
    .map(name => path.join(tmpDir, name));
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForExit(child: ChildProcess, timeoutMs = 10000): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode };
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for runner pid=${child.pid} to exit`));
    }, timeoutMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
    child.once("error", err => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe("scripts/run-world-tests.js", function () {
  it("excludes slow suites from --tier fast --dry-run and includes them in --tier heavy --dry-run", () => {
    const fastNames = new Set(runDryRun("fast").map(e => e.name));
    const heavyNames = new Set(runDryRun("heavy").map(e => e.name));

    for (const file of EXPECTED_HEAVY) {
      assert.isFalse(fastNames.has(file), `${file} should be excluded from --tier fast`);
      assert.isTrue(heavyNames.has(file), `${file} should be included in --tier heavy`);
    }
  });

  it("places every suite with weight >= 40 in --tier heavy and assigns ops-react-10 a heavy weight", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { HEAVY_FILES, WEIGHTS } = require("../../scripts/run-world-tests") as {
      HEAVY_FILES: Set<string>;
      WEIGHTS: Record<string, number>;
    };
    const heavyFromWeights = Object.entries(WEIGHTS)
      .filter(([, weight]) => weight >= 40)
      .map(([stem]) => `${stem}.test.ts`)
      .filter(file => !HEAVY_FILES.has(file));
    assert.deepEqual(heavyFromWeights, [], "all WEIGHTS entries with weight >= 40 must be in HEAVY_FILES");

    const allEntries = runDryRun("all");
    const heavyNames = new Set(runDryRun("heavy").map(e => e.name));

    const misplaced = allEntries.filter(e => e.weight >= 40 && !heavyNames.has(e.name));
    assert.deepEqual(
      misplaced.map(e => `${e.name} (w=${e.weight})`),
      [],
      "all suites with weight >= 40 must be in HEAVY_FILES"
    );

    assert.property(WEIGHTS, "ops-react-10", "ops-react-10 should have an explicit weight in WEIGHTS");
    assert.isAtLeast(WEIGHTS["ops-react-10"], 40, "ops-react-10 should have weight >= 40");
    const react10 = allEntries.find(e => e.name === "ops-react-10.test.ts");
    assert.exists(react10, "ops-react-10.test.ts should appear in --tier all --dry-run");
    assert.isAtLeast(react10!.weight, 40, "ops-react-10.test.ts should have weight >= 40");
  });

  it("keeps --tier fast and --tier heavy as a clean partition of --tier all", () => {
    const allNames = runDryRun("all").map(e => e.name).sort();
    const fastNames = runDryRun("fast").map(e => e.name);
    const heavyNames = runDryRun("heavy").map(e => e.name);
    const fastSet = new Set(fastNames);

    const overlap = heavyNames.filter(name => fastSet.has(name));
    assert.deepEqual(overlap, [], "no suite should appear in both fast and heavy");
    assert.deepEqual([...fastNames, ...heavyNames].sort(), allNames);
  });

  for (const sig of ["SIGTERM", "SIGINT"] as NodeJS.Signals[]) {
    it(`cleans up temp dir and terminates worker processes on ${sig}`, async function () {
      this.timeout(20000);
      const sandboxTmp = fs.mkdtempSync(path.join(os.tmpdir(), "rwt-signal-test-"));
      let child: ChildProcess | null = null;
      let workerPids: number[] = [];

      try {
        child = spawn(process.execPath, [RUNNER_SCRIPT, "--tier", "heavy", "--workers", "2"], {
          cwd: REPO_ROOT,
          env: { ...process.env, TMPDIR: sandboxTmp },
          stdio: ["ignore", "pipe", "pipe"]
        });

        let tempDirs: string[] = [];
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
          if (child.exitCode !== null || child.signalCode !== null) {
            throw new Error(`Runner exited prematurely (code=${child.exitCode}, signal=${child.signalCode})`);
          }
          tempDirs = listTempBotDirs(sandboxTmp);
          workerPids = child.pid ? listWorkerPids(child.pid) : [];
          if (tempDirs.length > 0 && workerPids.length >= 2) break;
          await sleep(50);
        }

        assert.isAbove(tempDirs.length, 0, "runner should have created a world-ops-bot-* temp dir");
        assert.isAtLeast(workerPids.length, 2, "runner should have spawned both worker processes");

        child.kill(sig);
        const exit = await waitForExit(child, 10000);

        assert.equal(exit.signal, sig, `runner should preserve ${sig} exit signal semantics`);
        assert.deepEqual(listTempBotDirs(sandboxTmp), [], `world-ops-bot-* temp dir should be removed on ${sig}`);
        for (const dir of tempDirs) {
          assert.isFalse(fs.existsSync(dir), `temp dir ${dir} should no longer exist`);
        }

        const survivors = workerPids.filter(isPidAlive);
        assert.deepEqual(survivors, [], `worker processes should be terminated on ${sig}`);
      } finally {
        if (child && child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
        for (const pid of workerPids) {
          if (isPidAlive(pid)) {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              // ignore already exited
            }
          }
        }
        fs.rmSync(sandboxTmp, { recursive: true, force: true });
      }
    });
  }
});

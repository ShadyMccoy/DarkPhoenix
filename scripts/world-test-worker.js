#!/usr/bin/env node
/**
 * scripts/world-test-worker.js — Persistent Mocha worker for scripts/run-world-tests.js.
 *
 * Boots Mocha, the esbuild TypeScript loader, and FastSim once per worker process,
 * then runs test files sequentially as IPC jobs arrive, keeping V8 JIT and vm.Script
 * caches warm across files while capturing stdout/stderr per file.
 */
"use strict";

const path = require("path");
const Mocha = require("mocha");

require(path.resolve(process.cwd(), "test/setup-mocha.js"));
require(path.resolve(process.cwd(), "test/register-esbuild.js"));
require("tsconfig-paths/register");
require(path.resolve(process.cwd(), "test/sim/fastSim.js"));

const origStdoutWrite = process.stdout.write.bind(process.stdout);
const origStderrWrite = process.stderr.write.bind(process.stderr);

function runFile(relPath) {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const absPath = path.resolve(process.cwd(), relPath);
    let stdout = "";
    let stderr = "";

    process.stdout.write = (chunk, encoding, cb) => {
      stdout += typeof chunk === "string" ? chunk : chunk.toString(typeof encoding === "string" ? encoding : "utf8");
      if (typeof encoding === "function") encoding();
      else if (typeof cb === "function") cb();
      return true;
    };
    process.stderr.write = (chunk, encoding, cb) => {
      stderr += typeof chunk === "string" ? chunk : chunk.toString(typeof encoding === "string" ? encoding : "utf8");
      if (typeof encoding === "function") encoding();
      else if (typeof cb === "function") cb();
      return true;
    };

    const finish = (passed, exitCode, extraErr) => {
      process.stdout.write = origStdoutWrite;
      process.stderr.write = origStderrWrite;
      if (extraErr) stderr += (stderr && !stderr.endsWith("\n") ? "\n" : "") + extraErr + "\n";
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
      resolve({ passed, exitCode, elapsedMs, stdout, stderr });
    };

    try {
      delete require.cache[absPath];
      const mocha = new Mocha({
        ui: "bdd",
        reporter: "spec",
        timeout: 5000,
        fullStackTrace: true,
        color: true
      });
      mocha.addFile(absPath);
      mocha.run((failures) => {
        finish(failures === 0, failures === 0 ? 0 : 1, null);
      });
    } catch (err) {
      finish(false, 1, err && err.stack ? err.stack : String(err));
    }
  });
}

// Leave SIGTERM/SIGINT on default OS disposition so sync FastSim ticks terminate immediately.
process.on("disconnect", () => {
  process.exit(0);
});

process.on("message", async (msg) => {
  if (!msg || msg.type === "shutdown") {
    process.exit(0);
  }
  if (msg.type === "run") {
    const res = await runFile(msg.relPath);
    if (process.connected) {
      process.send({ type: "done", id: msg.id, ...res });
    }
  }
});

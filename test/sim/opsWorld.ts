/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * test/sim/opsWorld.ts — the shared vocabulary for handcrafted ops scenarios.
 *
 * A handcrafted scenario stands up one exact situation, runs it, watches what the
 * bot does, and names a claim about it. These are the pieces every such test was
 * already rewriting by hand: the bot bundle, the empty room, running until
 * something happens, and finding what the bot built.
 *
 * Sweeps (scripts/scenario-kit/) are the other axis: bulk parameter grids whose
 * only claim is "nothing threw". Proof lives here; sweeps gather data.
 */
import { mkdtempSync, rmdirSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { buildSync } from "esbuild";

/** 50x50, walled on the four edges, open inside. */
export const BORDERED_TERRAIN = Array.from({ length: 50 }, (_, y) =>
  Array.from({ length: 50 }, (_, x) => (x % 49 === 0 || y % 49 === 0 ? "#" : ".")).join("")
);

/**
 * Bundles src/ops/main.ts for the enclosing suite and tears it down after.
 * Call at describe scope, read `.file` inside the tests (it is empty until
 * mocha runs the before hook):
 *
 *   describe("...", function () {
 *     const bot = opsBot("ops-bank");
 *     it("...", () => { const sim = world(bot.file); });
 *   });
 */
export function opsBot(label = "ops"): { readonly file: string } {
  let dir = "";
  let file = "";

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), `${label}-`));
    file = path.join(dir, "ops-main.js");
    buildSync({
      entryPoints: ["src/ops/main.ts"],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: file
    });
  });

  after(() => {
    unlinkSync(file);
    rmdirSync(dir);
  });

  return {
    get file() {
      return file;
    }
  };
}

export interface SimObject {
  type: string;
  structureType?: string;
  x: number;
  y: number;
  [key: string]: any;
}

export function objects(sim: any): SimObject[] {
  return Object.values(sim.roomObjects) as SimObject[];
}

/**
 * The first object of `type`. A constructionSite for that structure counts as
 * one: the bot's decision to *place* it is usually the thing under test, and
 * waiting for it to finish building only costs ticks.
 */
export function find(sim: any, type: string): SimObject | undefined {
  return objects(sim).find(
    o => o.type === type || (o.type === "constructionSite" && o.structureType === type)
  );
}

export function findAll(sim: any, type: string): SimObject[] {
  return objects(sim).filter(
    o => o.type === type || (o.type === "constructionSite" && o.structureType === type)
  );
}

/**
 * Tick up to `ticks` times, stopping the moment `done()` goes truthy; returns
 * whether it did. Prefer this over a fixed loop — a claim that can be proven in
 * 400 ticks should not spend 4000, since every scenario shares the unit suite.
 */
export function runUntil(sim: any, ticks: number, done: () => unknown): boolean {
  for (let i = 0; i < ticks; i++) {
    sim.tick();
    if (done()) return true;
  }
  return false;
}

/** Tick exactly `ticks` times, letting `watch` observe the world after each one. */
export function runFor(sim: any, ticks: number, watch?: (tick: number) => void): void {
  for (let i = 0; i < ticks; i++) {
    sim.tick();
    if (watch) watch(i);
  }
}

/** Chebyshev distance — how Screeps creeps actually walk. */
export const rangeTo = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** `n` extensions in the diagonal-grid shape the core layout puts them in. */
export const extensions = (
  n: number,
  opts: { energy?: number; level?: number } = {}
): Record<string, unknown>[] =>
  Array.from({ length: n }, (_, i) => ({
    type: "extension",
    x: 14 + (i % 10) * 2,
    y: 33 + Math.floor(i / 10) * 2,
    energy: opts.energy ?? 0,
    ...(opts.level === undefined ? {} : { level: opts.level })
  }));

/** Every tower the level allows, loaded: without them a grown room buys towers in the middle of a measurement. */
// eslint-disable-next-line @typescript-eslint/no-var-requires
export const towers: (level: number) => Record<string, unknown>[] = require("./gymStrip").towers;

/** The room's op plan as the bot last wrote it — for asserting on decisions, not just outcomes. */
export function plan(sim: any, room: string): any {
  return sim.memoryData.opsPlans?.[room];
}

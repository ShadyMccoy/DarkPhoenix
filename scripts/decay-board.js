/**
 * Scoreboard over the 11 decay worlds. Long-running: the orchestrator runs it, not a task agent.
 *
 *   node scripts/decay-board.js run <out.json> [bot.js]
 *   node scripts/decay-board.js diff <before.json> <after.json>
 */
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const WORLDS = [
  ...["grid-a", "grid-b", "grid-c"].map(w => [w, 12000]),
  ...[2, 3, 4, 5].flatMap(l => ["mid", "far"].map(d => [`rcl${l}-${d}`, 6000]))
];
const DRAWS = ["", "~1", "~2"];

function run(out, bot) {
  const queue = WORLDS.flatMap(([w, t]) => DRAWS.map(d => [w + d, t]));
  const results = {};
  const script = path.join(__dirname, "decay.js");
  const next = () => {
    const job = queue.shift();
    if (!job) return Promise.resolve();
    const [world, ticks] = job;
    const args = [script, ...(bot ? [bot] : []), world, String(ticks)];
    return new Promise((ok, fail) =>
      execFile("node", args, { maxBuffer: 1 << 26 }, (err, stdout) => {
        if (err) return fail(err);
        results[world] = JSON.parse(stdout.trim().split("\n").pop());
        process.stderr.write(`done ${world} ${results[world].secs}s\n`);
        ok(next());
      })
    );
  };
  const workers = Math.max(1, os.cpus().length);
  return Promise.all(Array.from({ length: workers }, () => next())).then(() => fs.writeFileSync(out, JSON.stringify(results)));
}

function mean(R, w, key, fallback) {
  return Math.round(DRAWS.reduce((a, d) => a + (R[w + d][key] ?? R[w + d][fallback] ?? 0), 0) / DRAWS.length);
}

function diff(a, b) {
  const A = JSON.parse(fs.readFileSync(a));
  const B = JSON.parse(fs.readFileSync(b));
  const total = [0, 0, 0, 0];
  console.log("world (mean of 3) profit              pileDecay           draws up  errors");
  for (const [w] of WORLDS) {
    const v = [mean(A, w, "profit", "productive"), mean(B, w, "profit", "productive"), mean(A, w, "pileDecay"), mean(B, w, "pileDecay")];
    v.forEach((n, i) => (total[i] += n));
    const up = DRAWS.filter(d => (B[w + d].profit ?? B[w + d].productive) > (A[w + d].profit ?? A[w + d].productive)).length;
    const errors = DRAWS.reduce((n, d) => n + B[w + d].errors, 0);
    console.log(`${w.padEnd(17)} ${`${v[0]} > ${v[1]}`.padEnd(19)} ${`${v[2]} > ${v[3]}`.padEnd(19)} ${up}/3       ${errors}`);
  }
  console.log(`TOTAL profit ${total[0]} > ${total[1]}   decay ${total[2]} > ${total[3]}`);
}

const [cmd, x, y] = process.argv.slice(2);
if (cmd === "run") run(x, y).catch(e => { console.error(e); process.exit(1); });
else diff(x, y);

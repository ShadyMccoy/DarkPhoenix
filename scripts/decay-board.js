/**
 * Scoreboard over the 11 decay worlds. Long-running: the orchestrator runs it, not a task agent.
 *
 *   node scripts/decay-board.js run <out.json> [bot.js]
 *   node scripts/decay-board.js diff <before.json> <after.json>
 */
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const WORLDS = [
  ...["grid-a", "grid-b", "grid-c"].map(w => [w, 12000]),
  ...[2, 3, 4, 5].flatMap(l => ["mid", "far"].map(d => [`rcl${l}-${d}`, 6000]))
];

function run(out, bot) {
  const queue = [...WORLDS];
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
  return Promise.all([next(), next(), next()]).then(() => fs.writeFileSync(out, JSON.stringify(results)));
}

function diff(a, b) {
  const A = JSON.parse(fs.readFileSync(a));
  const B = JSON.parse(fs.readFileSync(b));
  const total = { a: [0, 0], b: [0, 0] };
  console.log("world      productive          pileDecay           errors");
  for (const [w] of WORLDS) {
    const [x, y] = [A[w], B[w]];
    total.a = [total.a[0] + x.productive, total.a[1] + x.pileDecay];
    total.b = [total.b[0] + y.productive, total.b[1] + y.pileDecay];
    console.log(`${w.padEnd(10)} ${`${x.productive} > ${y.productive}`.padEnd(19)} ${`${x.pileDecay} > ${y.pileDecay}`.padEnd(19)} ${y.errors}`);
  }
  console.log(`TOTAL      ${total.a[0]} > ${total.b[0]}   decay ${total.a[1]} > ${total.b[1]}`);
}

const [cmd, x, y] = process.argv.slice(2);
if (cmd === "run") run(x, y).catch(e => { console.error(e); process.exit(1); });
else diff(x, y);

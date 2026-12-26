/**
 * How fast does a bot open? Cold start at RCL1 with a 300e spawn, one captured real room at a time,
 * with the spawn placed three ways: `mid` (between everything), `src` (two tiles from a source, so one
 * tile touches both) and `ctrl` (so tiles beside the spawn are within upgrade range).
 *
 *   npm run build:ops && node scripts/opening.js [--bot dist/ops-main.js] [--ticks 2000] [--rooms W1N4,...] [--spots mid,src] [--json out.json]
 *
 * One draw each: small changes can swing a room a lot. Read the mean over rooms.
 */
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const { rank, loadRoom, ROOMS: DIR } = require("./spawn-spots");

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
};

const MARKS = [100, 200, 300, 500, 1000, 2000, 3000, 4000];

function runOne({ bot, room, spot, ticks }) {
  const { FastSim } = require("../test/sim/fastSim");
  const { terrain, points } = loadRoom(room);
  const at = rank(terrain, points)[spot];
  if (!at) return { room, spot, skipped: true };
  const sim = new FastSim({ botFile: path.resolve(bot), logConsole: false, audit: true });
  sim.addRoom(room, terrain, [
    ...points.map(p => (p.type === "controller" ? { ...p, owned: true, level: 1, progress: 0 } : { ...p })),
    { type: "spawn", name: "Spawn1", x: at.x, y: at.y, energy: 300 }
  ]);
  const out = { room, spot, at: `${at.x},${at.y}`, sources: points.filter(p => p.type === "source").length, t2: null, ext5: null, t3: null, marks: {} };
  for (let i = 1; i <= ticks; i++) {
    sim.tick();
    const all = Object.values(sim.roomObjects);
    const level = all.find(o => o.type === "controller").level;
    if (level >= 2 && !out.t2) out.t2 = i;
    if (level >= 3 && !out.t3) out.t3 = i;
    if (!out.ext5 && all.filter(o => o.type === "extension").length >= 5) out.ext5 = i;
    if (MARKS.includes(i) || i === ticks) {
      const a = sim.getEnergyAudit(room);
      out.marks[i] = {
        mined: Math.round(a.harvested),
        useful: Math.round(a.upgraded + a.built),
        cp: Math.round(a.upgraded),
        bodies: Math.round(a.spawnedTotal),
        rot: Math.round(a.pileDecay)
      };
    }
  }
  out.errors = sim.errors.length;
  out.error = sim.errors[0];
  return out;
}

async function pool(jobs, size, work) {
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < jobs.length) {
        const i = next++;
        results[i] = await work(jobs[i]);
      }
    })
  );
  return results;
}

const mean = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : NaN);

async function main() {
  const bot = arg("bot", path.join(ROOT, "dist/ops-main.js"));
  const ticks = +arg("ticks", 2000);
  const spots = arg("spots", "mid,src").split(",");
  const twoSource = fs
    .readdirSync(DIR)
    .filter(f => f.endsWith(".json"))
    .map(f => f.replace(/^shard\d-|\.json$/g, ""))
    .filter(name => {
      const { points } = loadRoom(name);
      return points.some(p => p.type === "controller") && points.filter(p => p.type === "source").length === 2;
    });
  const rooms = arg("rooms") ? arg("rooms").split(",") : twoSource;
  const jobs = rooms.flatMap(room => spots.map(spot => ({ bot, room, spot, ticks })));
  const rows = await pool(jobs, os.cpus().length, job =>
    new Promise((ok, fail) =>
      execFile("node", [__filename, "--one", JSON.stringify(job)], { maxBuffer: 1 << 26 }, (err, out) =>
        err ? fail(err) : ok(JSON.parse(out.trim().split("\n").pop()))
      )
    )
  );
  if (arg("json")) fs.writeFileSync(arg("json"), JSON.stringify(rows, null, 1));
  const marks = MARKS.filter(m => m <= ticks && [300, 1000, 2000, 4000].includes(m));
  const line = r => ({
    room: r.room, spot: r.spot, at: r.at, t2: r.t2, ext5: r.ext5, t3: r.t3,
    ...Object.fromEntries(marks.flatMap(m => [[`mined@${m}`, r.marks[m].mined], [`use@${m}`, r.marks[m].useful]])),
    err: r.errors
  });
  const done = rows.filter(r => !r.skipped);
  if (process.argv.includes("--rows")) console.table(done.map(line));
  console.table(
    spots.map(spot => {
      const mine = done.filter(r => r.spot === spot);
      const reached = mine.filter(r => r.t3);
      return {
        spot, rooms: mine.length, t2: Math.round(mean(mine.map(r => r.t2 || ticks))), ext5: Math.round(mean(mine.map(r => r.ext5 || ticks))),
        rcl3: `${reached.length}/${mine.length}`,
        ...Object.fromEntries(marks.flatMap(m => [[`mined@${m}`, Math.round(mean(mine.map(r => r.marks[m].mined)))], [`use@${m}`, Math.round(mean(mine.map(r => r.marks[m].useful)))]]))
      };
    })
  );
}

if (arg("one")) console.log(JSON.stringify(runOne(JSON.parse(arg("one")))));
else main().catch(e => { console.error(e); process.exit(1); });

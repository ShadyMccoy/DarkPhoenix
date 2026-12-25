/**
 * Screenshots of a 3x3 world, drawn from FastSim state (not the game client).
 *
 *   npm run build:ops && node scripts/shot.js <outDir> [tick ...]
 *
 * Needs playwright, installed locally or globally.
 */
const path = require("path");
const { execSync } = require("child_process");
const repo = path.resolve(__dirname, "..");
const { FastSim } = require(repo + "/test/sim/fastSim");
const globalRoot = () => execSync("npm root -g").toString().trim();
const { chromium } = require(require.resolve("playwright", { paths: [repo, globalRoot()] }));
const [outDir = ".", ...ticks] = process.argv.slice(2);
const AT = ticks.length ? ticks.map(Number) : [3000, 12000];

const terrain = Array.from({ length: 50 }, (_, y) => Array.from({ length: 50 }, (__, x) => ((x === 0 || x === 49) && (y === 0 || y === 49) ? "#" : ".")).join(""));
const sim = new FastSim({ botFile: repo + "/dist/ops-main.js", logConsole: false, audit: true });
const rooms = [];
for (let rx = 0; rx < 3; rx++) for (let ry = 0; ry < 3; ry++) rooms.push(`W${rx}N${ry}`);
for (const name of rooms) {
  const h = name === "W1N1";
  const objs = [{ type: "controller", x: 25, y: 10, owned: h, level: h ? 1 : 0, progress: 0 }, ...[[15, 20], [35, 15], [12, 35], [38, 38]].map(([x, y]) => ({ type: "source", x, y }))];
  if (h) objs.push({ type: "spawn", name: "Spawn1", x: 25, y: 25, energy: 300 });
  sim.addRoom(name, terrain, objs);
}

const S = 8, W = 50 * S;
const origin = n => ({ x: (2 - +n[1]) * W, y: (2 - +n[3]) * W });
function frame(tick) {
  const objs = Object.values(sim.roomObjects);
  let g = "";
  for (const r of rooms) {
    const o = origin(r);
    g += `<rect x="${o.x}" y="${o.y}" width="${W}" height="${W}" fill="${r === "W1N1" ? "#23272e" : "#1b1d22"}" stroke="#555"/><text x="${o.x + 6}" y="${o.y + 15}" fill="#888">${r}${r === "W1N1" ? " (home)" : ""}</text>`;
  }
  const colour = n => (/^mine/.test(n) ? "#f5c542" : /^haul|^bridge/.test(n) ? "#4aa3ff" : /^upgrad/.test(n) ? "#b678ff" : /^build|^repair/.test(n) ? "#4cd07d" : "#ff8a65");
  const order = ["road", "container", "constructionSite", "extension", "source", "controller", "spawn", "storage", "energy", "creep"];
  for (const t of order) for (const b of objs.filter(o => o.type === t)) {
    const o = origin(b.room), cx = o.x + b.x * S + S / 2, cy = o.y + b.y * S + S / 2;
    const sq = (k, f, stroke = "none") => `<rect x="${cx - k / 2}" y="${cy - k / 2}" width="${k}" height="${k}" fill="${f}" stroke="${stroke}"/>`;
    const dot = (r, f, stroke = "none") => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${f}" stroke="${stroke}"/>`;
    if (t === "road") g += sq(S, "#444a55");
    if (t === "container") g += sq(11, "none", "#e0b341");
    if (t === "constructionSite") g += sq(10, "none", "#4cd07d");
    if (t === "extension") g += dot(3.5, (b.store?.energy || 0) > 0 ? "#ffe56d" : "#6b6540");
    if (t === "source") g += sq(10, "#ffe56d");
    if (t === "controller") g += dot(7, "none", "#fff") + dot(2.5, "#fff");
    if (t === "spawn") g += dot(8, "#ffe56d", "#fff");
    if (t === "storage") g += sq(14, "#777", "#fff");
    if (t === "energy") g += dot(Math.min(10, 2 + Math.sqrt(b.energy || b.amount || 0) / 7), "rgba(255,200,0,0.55)");
    if (t === "creep") g += dot(4, colour(b.name), "#000");
  }
  const sum = k => rooms.reduce((a, r) => a + ((sim.audit[r] || {})[k] || 0), 0);
  const key = [["#f5c542", "miner"], ["#4aa3ff", "hauler"], ["#b678ff", "upgrader"], ["#4cd07d", "builder"], ["#ff8a65", "reserver, road, filler"], ["rgba(255,200,0,0.55)", "dropped pile"]]
    .map(([c, n], i) => `<circle cx="${14 + i * 112 + (i === 5 ? 50 : 0)}" cy="${3 * W + 34}" r="5" fill="${c}"/><text x="${23 + i * 112 + (i === 5 ? 50 : 0)}" y="${3 * W + 38}" fill="#ccc">${n}</text>`).join("");
  return `<body style="margin:0;background:#111"><svg width="${3 * W}" height="${3 * W + 48}" font-family="sans-serif" font-size="12">${g}<text x="8" y="${3 * W + 17}" fill="#fff">tick ${tick} · upgraded ${sum("upgraded")} · built ${sum("built")} · pile decay ${sum("pileDecay")}</text>${key}</svg></body>`;
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 3 * W, height: 3 * W + 48 }, deviceScaleFactor: 2 });
  let t = 0;
  for (const at of AT) {
    for (; t < at; t++) sim.tick();
    await page.setContent(frame(at));
    await page.screenshot({ path: path.join(outDir, `bot-t${at}.png`) });
  }
  await browser.close();
})();

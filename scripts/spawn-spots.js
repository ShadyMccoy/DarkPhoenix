/**
 * Where to put the first spawn. Terrain and the room's sources and controller in, one tile per idea out.
 *
 *   node scripts/spawn-spots.js W1N4        a captured room (test/fixtures/real-rooms)
 */
const fs = require("fs");
const path = require("path");

/** What feeding the spawn by hand is worth, in tiles of hauling: fitted so the pick wins its room in scripts/opening.js. */
const HAND_FEED_TILES = 40;

const reach = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const ringOf = p => {
  const out = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) out.push({ x: p.x + dx, y: p.y + dy });
  return out;
};

function survey(terrain, points) {
  const cell = (x, y) => (x < 0 || y < 0 || x > 49 || y > 49 ? "#" : terrain[y][x]);
  const solid = new Set(points.map(p => p.y * 50 + p.x));
  const open = p => cell(p.x, p.y) !== "#" && !solid.has(p.y * 50 + p.x);

  /** Walking cost (plain 1, swamp 5) from every tile to the nearest tile within `range` of `to`. */
  const walks = (to, range) => {
    const dist = new Array(2500).fill(Infinity);
    const buckets = [[]];
    for (let y = to.y - range; y <= to.y + range; y++)
      for (let x = to.x - range; x <= to.x + range; x++)
        if (open({ x, y })) { dist[y * 50 + x] = 0; buckets[0].push({ x, y }); }
    for (let d = 0; d < buckets.length; d++)
      for (const p of buckets[d] || []) {
        if (dist[p.y * 50 + p.x] !== d) continue;
        const step = cell(p.x, p.y) === "~" ? 5 : 1;
        for (const q of ringOf(p)) {
          if (!open(q) || d + step >= dist[q.y * 50 + q.x]) continue;
          dist[q.y * 50 + q.x] = d + step;
          (buckets[d + step] = buckets[d + step] || []).push(q);
        }
      }
    return p => dist[p.y * 50 + p.x];
  };
  return { cell, open, walks };
}

function rank(terrain, points) {
  const { cell, open, walks } = survey(terrain, points);
  const ctrl = points.find(p => p.type === "controller");
  const sources = points.filter(p => p.type === "source");
  const toCtrl = walks(ctrl, 3);
  const toSource = sources.map(s => walks(s, 1));

  const tiles = [];
  for (let x = 4; x <= 45; x++) {
    for (let y = 4; y <= 45; y++) {
      const here = { x, y };
      if (!open(here) || reach(here, ctrl) < 2) continue;
      const ring = ringOf(here).filter(open);
      if (ring.length < 5) continue;
      let room = 0;
      for (let dx = -5; dx <= 5; dx++) for (let dy = -5; dy <= 5; dy++) if (cell(x + dx, y + dy) !== "#") room++;
      if (room < 60) continue;
      const haul = toSource.reduce((sum, d) => sum + d(here), 0);
      if (!Number.isFinite(haul + toCtrl(here))) continue;
      tiles.push({
        x, y, haul, bridge: toCtrl(here),
        perSource: toSource.map(d => d(here)),
        mineTiles: sources.map(s => ring.filter(p => reach(p, s) === 1).length),
        sourceSpots: sources.map(s => ringOf(s).filter(open).length),
        upTiles: ring.filter(p => reach(p, ctrl) <= 3).length
      });
    }
  }
  const best = (keep, cost) =>
    tiles.filter(keep).reduce((b, t) => (!b || cost(t) < cost(b) - 1e-9 ? t : b), null);
  const clear = t => sources.every(s => reach(t, s) >= 2);
  return {
    mid: best(t => sources.every(s => reach(t, s) >= 5) && reach(t, ctrl) >= 5, t => t.haul + t.bridge),
    src: best(t => clear(t) && Math.max(...t.mineTiles) >= 2, t => t.haul + 2 * t.bridge),
    ctrl: best(t => clear(t) && t.upTiles >= 5, t => t.haul),
    best: best(clear, t => t.haul + 1.5 * t.bridge - HAND_FEED_TILES * Math.min(1, Math.max(...t.mineTiles) / 2)),
    tiles
  };
}

const ROOMS = path.join(__dirname, "../test/fixtures/real-rooms");

function loadRoom(name) {
  const file = fs.readdirSync(ROOMS).find(f => f.endsWith(`-${name}.json`));
  const { terrain, objects } = JSON.parse(fs.readFileSync(path.join(ROOMS, file)));
  return { terrain, points: objects.filter(o => o.type === "source" || o.type === "controller") };
}

module.exports = { rank, survey, reach, ringOf, loadRoom, ROOMS };

if (require.main === module) {
  const { terrain, points } = loadRoom(process.argv[2]);
  const { tiles, ...spots } = rank(terrain, points);
  console.table(spots);
}

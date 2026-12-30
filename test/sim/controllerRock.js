/**
 * Real rooms keep the controller inside rock: over 41 captured rooms its tile is always wall, 1 to 5 of the
 * 8 tiles around it are open, and the median room has 3 open at range 1, 12 within range 2, 28 within range 3.
 * A controller that a test world leaves in the open gets rock of that shape behind it; a seated one is left alone.
 */
"use strict";

const SIZE = 50;
const MOST_OPEN = 5;
/** Open side down. 3 open at range 1, 13 within range 2, 29 within range 3. */
const ROCK = [
  "..#####",
  "..#####",
  "..#####",
  "..#C###",
  ".......",
  ".......",
  "......."
];
const WALKABLE = new Set(["creep", "road", "container", "constructionSite", "energy", "portal", "rampart", "tombstone", "ruin", "flag"]);

const inside = (x, y) => x >= 0 && y >= 0 && x < SIZE && y < SIZE;
const around = ({ x, y }) => {
  const tiles = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) tiles.push({ x: x + dx, y: y + dy });
  return tiles;
};
const key = ({ x, y }) => y * SIZE + x;

const template = [];
ROCK.forEach((row, y) => [...row].forEach((ch, x) => ch === "#" && template.push([x - 3, y - 3])));
/** Every way to turn and mirror the rock, with the direction its open side faces. */
const TURNS = [];
for (const flip of [1, -1]) {
  for (const [a, b, c, d] of [[1, 0, 0, 1], [0, -1, 1, 0], [-1, 0, 0, -1], [0, 1, -1, 0]]) {
    TURNS.push({ front: [b, d], tiles: template.map(([x, y]) => [a * x * flip + b * y, c * x * flip + d * y]) });
  }
}

/** Which open region each tile belongs to; 0 for tiles nobody can stand on. */
function regions(blocked) {
  const label = new Int32Array(SIZE * SIZE);
  let next = 0;
  for (let start = 0; start < label.length; start++) {
    if (label[start] || blocked(start)) continue;
    label[start] = ++next;
    const queue = [start];
    while (queue.length) {
      const at = queue.pop();
      for (const t of around({ x: at % SIZE, y: Math.floor(at / SIZE) })) {
        if (!inside(t.x, t.y) || label[key(t)] || blocked(key(t))) continue;
        label[key(t)] = next;
        queue.push(key(t));
      }
    }
  }
  return label;
}

function splits(before, after) {
  const now = new Map();
  for (let i = 0; i < before.length; i++) {
    if (!before[i] || !after[i]) continue;
    if (!now.has(before[i])) now.set(before[i], after[i]);
    else if (now.get(before[i]) !== after[i]) return true;
  }
  return false;
}

const openAround = (isWall, at) => around(at).filter(t => inside(t.x, t.y) && !isWall(t.x, t.y)).length;

/**
 * The tiles to turn into wall so that `controller` sits in rock. The open side faces the spawn (or the sources, or
 * the middle of the room), no other object is buried and no part of the room is cut off. Where things stand all
 * round the controller, those tiles stay open.
 */
function controllerRock(isWall, objects) {
  const controller = objects.find(o => o.type === "controller");
  if (!controller) return [];
  const seat = { x: controller.x, y: controller.y };
  if (openAround(isWall, seat) <= MOST_OPEN) return isWall(seat.x, seat.y) ? [] : [seat];

  const others = objects.filter(o => o !== controller);
  const taken = new Set(others.map(key));
  const solid = new Set(others.filter(o => !WALKABLE.has(o.type)).map(key));
  solid.add(key(seat));
  const wallAt = i => isWall(i % SIZE, Math.floor(i / SIZE));
  const before = regions(i => wallAt(i) || solid.has(i));

  const spawns = objects.filter(o => o.type === "spawn");
  const goals = spawns.length ? spawns : objects.filter(o => o.type === "source");
  const mean = axis => (goals.length ? goals.reduce((sum, o) => sum + o[axis], 0) / goals.length : SIZE / 2);
  const toGoal = [mean("x") - seat.x, mean("y") - seat.y];

  const choices = TURNS.map(({ front, tiles }) => {
    const all = tiles.map(([dx, dy]) => ({ x: seat.x + dx, y: seat.y + dy }));
    const free = all.filter(t => t.x > 1 && t.y > 1 && t.x < SIZE - 2 && t.y < SIZE - 2 && !taken.has(key(t)));
    return { rock: [seat, ...free.filter(t => !isWall(t.x, t.y))], lost: all.length - free.length, facing: front[0] * toGoal[0] + front[1] * toGoal[1] };
  }).sort((a, b) => a.lost - b.lost || b.facing - a.facing);

  const usable = choices.filter(({ rock }) => {
    const walls = new Set(rock.map(key));
    return !splits(before, regions(i => wallAt(i) || solid.has(i) || walls.has(i)));
  });
  const openWith = ({ rock }) => {
    const walls = new Set(rock.map(key));
    return openAround((x, y) => isWall(x, y) || walls.has(y * SIZE + x), seat);
  };
  const reachable = usable.filter(c => openWith(c) >= 1);
  const best = reachable.find(c => openWith(c) <= MOST_OPEN) || reachable[0];
  return best ? best.rock : [seat];
}

/** The same rows of terrain, with the controller of `objects` in rock. */
function seatController(rows, objects) {
  const walls = new Set(controllerRock((x, y) => rows[y][x] === "#", objects).map(key));
  return walls.size ? rows.map((row, y) => [...row].map((ch, x) => (walls.has(y * SIZE + x) ? "#" : ch)).join("")) : rows;
}

module.exports = { controllerRock, seatController, openAround, MOST_OPEN };

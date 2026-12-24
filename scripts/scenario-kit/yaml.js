/**
 * scripts/scenario-kit/yaml.js — the one parser for test/scenarios/*.yaml files.
 *
 * Format (as written by `npm run investigate -- --save`):
 *
 *   scenarios:
 *     - distance: 5
 *       rcl: 1
 *       energy: 0
 *       ticks: 10
 *
 * Deliberately minimal: a flat list of flat key:value scenario records, numbers
 * coerced, no nesting. Not a general YAML parser.
 */
"use strict";

const fs = require("fs");
const path = require("path");

function assignField(obj, field) {
  if (!field.includes(":")) return;
  const [key, value] = field.split(":").map((s) => s.trim());
  obj[key] = isNaN(Number(value)) ? value : Number(value);
}

/** Parse the `scenarios:` list out of one YAML file's content. */
function parseScenarioYaml(content) {
  const scenarios = [];
  const lines = content.split("\n");

  let i = 0;
  while (i < lines.length && lines[i].trim() !== "scenarios:") i++;
  i++; // past "scenarios:"

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (!line.startsWith("  - ")) break;

    const current = { ticks: 10 };
    assignField(current, line.slice(4).trim());
    i++;
    while (i < lines.length && lines[i].startsWith("    ")) {
      assignField(current, lines[i].trim());
      i++;
    }
    scenarios.push(current);
  }

  return scenarios;
}

/** Load + concatenate every `.yaml` file's scenarios in a topic directory (missing dir -> []). */
function loadScenarioDir(dir) {
  if (!fs.existsSync(dir)) return [];
  const scenarios = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".yaml")) continue;
    const content = fs.readFileSync(path.join(dir, file), "utf-8");
    scenarios.push(...parseScenarioYaml(content));
  }
  return scenarios;
}

module.exports = { parseScenarioYaml, loadScenarioDir };

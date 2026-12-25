/** Warn when a bot bundle is older than the newest file under src: `npm run build` does not write dist/ops-main.js. */
"use strict";

const fs = require("fs");
const path = require("path");

function newest(dir) {
  let t = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    t = Math.max(t, e.isDirectory() ? newest(p) : fs.statSync(p).mtimeMs);
  }
  return t;
}

module.exports = function warnIfStale(bundle) {
  const src = path.resolve(__dirname, "../src");
  if (fs.existsSync(bundle) && fs.statSync(bundle).mtimeMs < newest(src)) {
    console.error(`warning: ${path.relative(process.cwd(), bundle)} is older than src; run npm run build:ops`);
  }
};

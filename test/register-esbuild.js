"use strict";

const fs = require("fs");
const esbuild = require("esbuild");

function register(ext, loader) {
  require.extensions[ext] = function compileTs(mod, filename) {
    let source = fs.readFileSync(filename, "utf8");
    if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
    const { code } = esbuild.transformSync(source, {
      loader,
      format: "cjs",
      target: "node18",
      sourcemap: "inline",
      sourcefile: filename
    });
    mod._compile(code, filename);
  };
}

register(".ts", "ts");
register(".tsx", "tsx");

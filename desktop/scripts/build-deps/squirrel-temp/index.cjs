"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");

// electron-winstaller only needs track() and callback-style mkdir(prefix).
// Use literal paths so its cleanup never needs a glob parser.
const directories = new Set();
let tracking = false;

function track() {
  if (!tracking) {
    tracking = true;
    process.once("exit", () => {
      for (const directory of directories) {
        try {
          fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
        } catch (error) {
          process.emitWarning(`Could not clean up a Squirrel build directory: ${error.code || "unknown error"}`);
        }
      }
    });
  }
  return module.exports;
}

function mkdir(prefix, callback) {
  if (typeof prefix !== "string" || !/^[A-Za-z0-9_-]+$/.test(prefix)) {
    queueMicrotask(() => callback(new TypeError("Invalid Squirrel temporary directory prefix.")));
    return;
  }
  fs.mkdtemp(path.join(tmpdir(), prefix), (error, directory) => {
    if (!error && tracking) directories.add(directory);
    callback(error, directory);
  });
}

module.exports = { track, mkdir };

/** Runs Vitest with the arguments given, from the working directory's real spelling on disk. On Windows a terminal whose path
starts with a lowercase drive letter (c:\) otherwise makes test files load a second copy of Vitest, failing every suite with
"Cannot read properties of undefined (reading 'config')". Usage in a package script: node <path to this file> run */

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const cwd = realpathSync.native(process.cwd());
const vitestDir = dirname(createRequire(join(cwd, "package.json")).resolve("vitest/package.json"));
const vitestBin = realpathSync.native(join(vitestDir, "vitest.mjs"));
const result = spawnSync(process.execPath, [vitestBin, ...process.argv.slice(2)], { cwd, stdio: "inherit" });
process.exit(result.status ?? 1);

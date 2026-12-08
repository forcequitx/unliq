/** Builds the program, then runs every unit and LiteSVM integration test file (cargo test --workspace --no-fail-fast) in Docker
against Phoenix's mainnet programs, drawing the results as a live tree. Needs tests/fixtures/programs from `npm run fetch:fixture`.
Usage: npm run test:program [-- <cargo test arguments, such as a test file name>] */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { REPOSITORY_DIR, buildProgram, fail, requireDocker, startToolchain } from "./solana-toolchain.mjs";
import { createTestReport } from "./test-report.mjs";

/** Each Jupiter Lend program the committed fixture names must have its downloaded ELF, which an interrupted fetch can leave out. */
const FIXTURES = join(REPOSITORY_DIR, "tests", "fixtures");
const fixturePrograms = Object.values(JSON.parse(readFileSync(join(FIXTURES, "jupiter-lend-usdc.json"), "utf8")).programs);
if (!fixturePrograms.every((program) => existsSync(join(FIXTURES, "programs", `${program}.so`)))) {
  fail("Run npm run fetch:fixture once first: the tests need Jupiter Lend's programs.");
}
requireDocker();
const toolchain = startToolchain({ writable: true });
buildProgram(toolchain);
const userArguments = process.argv.slice(2);
/** The whole workspace unless a package is named, since cargo takes one or the other. */
const scope = userArguments.some((argument) => argument.startsWith("-p") || argument.startsWith("--package")) ? "" : "--workspace";
/** Single-quotes each argument for bash ('\'' ends the quote, adds a literal quote and reopens), so no argument runs as shell code. */
const cargoArguments = userArguments.map((argument) => `'${argument.replaceAll("'", "'\\''")}'`).join(" ");
const report = createTestReport();
const passed = await toolchain.runLines(
  `CARGO_TARGET_DIR=/test-target PHOENIX_MAINNET_BPF_PROGRAMS=1 PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR=/test-target/phoenix-programs cargo test --no-fail-fast ${scope} ${cargoArguments}`,
  report.line,
);
toolchain.stop();
report.finish();
process.exit(passed ? 0 : 1);

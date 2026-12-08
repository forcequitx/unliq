/** Turns `cargo test`'s plain output into a tree drawn live: each test file opens a branch when it starts, each test appears the
moment it passes or fails, failures show their message under the file, and every branch closes with its count and time.
Compiler messages and any line it does not recognise pass through unchanged, so nothing cargo says is lost. */

import { basename } from "node:path";

const ANSI_CODES = /\x1b\[[0-9;]*[A-Za-z]/g;

/** Whether the terminal font has box-drawing characters and ✓ ✗: always outside Windows (except the Linux text console), and on
Windows in the terminals that ship such fonts (Windows Terminal, VS Code, ConEmu, JetBrains) and in CI; the old console gets ASCII. */
function supportsUnicode() {
  const env = process.env;
  if (process.platform !== "win32") return env.TERM !== "linux";
  return Boolean(env.WT_SESSION || env.CI || env.ConEmuTask || env.TERM_PROGRAM === "vscode" || env.TERMINAL_EMULATOR === "JetBrains-JediTerm" || env.TERM === "xterm-256color" || env.TERM === "alacritty");
}

const UNICODE_GLYPHS = { tee: "├─ ", last: "└─ ", pipe: "│  ", pass: "✓", fail: "✗", skip: "○", dot: "·" };
const ASCII_GLYPHS = { tee: "|-- ", last: "`-- ", pipe: "|   ", pass: "+", fail: "x", skip: "-", dot: "-" };

/** One test binary's line, as cargo prints it before running it: a crate's unit tests, an integration test file, or doc tests. */
function suiteName(line) {
  const unit = line.match(/^Running unittests \S+ \((.+)\)$/);
  if (unit) return `${basename(unit[1]).replace(/-[0-9a-f]+$/, "")} (unit)`;
  const file = line.match(/^Running (\S+?)(?:\.rs)? \(/);
  if (file) return basename(file[1]);
  const doc = line.match(/^Doc-tests (\S+)$/);
  return doc ? `${doc[1]} (doc)` : null;
}

/** A reporter fed one output line at a time (`line`) that writes the tree as the lines arrive, and closes it when the run ends
(`finish`). Colours appear only when standard output is a terminal that shows them (Node honours NO_COLOR and FORCE_COLOR). */
export function createTestReport() {
  const stream = process.stdout;
  const colours = stream.hasColors?.() ?? false;
  const glyph = supportsUnicode() ? UNICODE_GLYPHS : ASCII_GLYPHS;
  const paint = (code) => (text) => (colours ? `\x1b[${code}m${text}\x1b[0m` : text);
  const [green, red, grey, bold, boldRed] = [paint("32"), paint("31"), paint("90"), paint("1"), paint("1;31")];
  const write = (text) => stream.write(`${text}\n`);

  const totals = { passed: 0, failed: 0, ignored: 0, files: 0, seconds: 0 };
  /** The test file running now; `open` once it has tests and its branch is drawn. */
  let suite = null;
  let treeStarted = false;
  /** Inside a failing file's report: "details" while reading a test's panic output, "list" for the closing list of names. */
  let failureSection = null;
  let failureTest = false;
  /** Set between test files, where cargo's blank separator lines carry nothing; cleared by the next line that passes through. */
  let betweenSuites = false;
  /** Cargo's arguments for each failed test file (`--test sweep`), from its "to rerun pass" lines, which the tree replaces. */
  const reruns = [];

  const passThrough = (raw) => {
    write(raw);
    betweenSuites = false;
  };

  /** Draws the running file's closing branch and adds it to the totals; `seconds` is null when the file stopped (crashed or
  aborted) before printing its result, which counts as one more failure. */
  function closeSuite(seconds) {
    if (suite?.open) {
      if (seconds === null) {
        suite.failed++;
        write(`${grey(glyph.pipe + glyph.tee)}${boldRed(`${glyph.fail} stopped before reporting its result`)}`);
      }
      const counts = [`${suite.passed} passed`, ...(suite.failed ? [`${suite.failed} failed`] : []), ...(suite.ignored ? [`${suite.ignored} ignored`] : [])].join(", ");
      write(`${grey(glyph.pipe + glyph.last)}${suite.failed ? boldRed(counts) : green(counts)}${seconds === null ? "" : ` ${grey(`${glyph.dot} ${seconds.toFixed(2)}s`)}`}`);
      totals.passed += suite.passed;
      totals.failed += suite.failed;
      totals.ignored += suite.ignored;
      totals.files++;
      totals.seconds += seconds ?? 0;
    }
    suite = null;
    failureSection = null;
    betweenSuites = true;
  }

  function line(raw) {
    const text = raw.replace(ANSI_CODES, "").trim();
    const name = suiteName(text);
    if (name) {
      closeSuite(null);
      suite = { name, open: false, passed: 0, failed: 0, ignored: 0 };
      return;
    }
    if (treeStarted) {
      const rerun = text.match(/^error: test failed, to rerun pass `(.+)`$/);
      if (rerun) {
        closeSuite(null);
        return void reruns.push(rerun[1]);
      }
      if (!suite && (/^error: \d+ targets? failed:$/.test(text) || /^`[^`]+`$/.test(text))) return;
    }
    if (!suite) return text === "" && betweenSuites ? undefined : passThrough(raw);

    const running = text.match(/^running (\d+) tests?$/);
    if (running) {
      if (Number(running[1]) === 0) return;
      if (!treeStarted) write(`\n${bold("Program tests")}`);
      treeStarted = true;
      suite.open = true;
      write(`${grey(glyph.tee)}${bold(suite.name)}`);
      return;
    }

    const test = text.match(/^test (.+?)(?: - should panic)? \.\.\. (ok|FAILED|ignored)/);
    if (test && !failureSection) {
      const status = test[2];
      if (status === "ok") suite.passed++;
      else if (status === "FAILED") suite.failed++;
      else suite.ignored++;
      const mark = status === "ok" ? `${green(glyph.pass)} ${test[1]}` : status === "FAILED" ? red(`${glyph.fail} ${test[1]}`) : grey(`${glyph.skip} ${test[1]} (ignored)`);
      write(`${grey(glyph.pipe + glyph.tee)}${mark}`);
      return;
    }

    if (text === "failures:") {
      failureSection = failureSection ? "list" : "details";
      failureTest = false;
      return;
    }
    const heading = text.match(/^---- (.+?) stdout ----$/);
    if (heading && failureSection === "details") {
      failureTest = true;
      write(`${grey(glyph.pipe + glyph.tee)}${boldRed(`${glyph.fail} ${heading[1]} failed:`)}`);
      return;
    }

    const result = text.match(/^test result: (?:ok|FAILED)\..* finished in ([\d.]+)s$/);
    if (result) return closeSuite(Number(result[1]));

    if (failureSection === "details" && failureTest) {
      if (text && !text.startsWith("note: run with `RUST_BACKTRACE")) write(`${grey(glyph.pipe + glyph.pipe)}   ${red(raw.replace(ANSI_CODES, "").trimEnd())}`);
      return;
    }
    if (failureSection === "list" || text === "") return;
    passThrough(raw);
  }

  /** Closes the tree with the whole run's result once every test file has reported, then how to run a failed file again. */
  function finish() {
    if (!treeStarted) return;
    closeSuite(null);
    const counts = [`${totals.passed} passed`, `${totals.failed} failed`, ...(totals.ignored ? [`${totals.ignored} ignored`] : [])].join(", ");
    write(`${grey(glyph.last)}${totals.failed ? boldRed(counts) : green(counts)} ${grey(`${glyph.dot} ${totals.files} files ${glyph.dot} ${totals.seconds.toFixed(1)}s`)}`);
    for (const rerun of reruns) write(grey(`Run one again: npm run test:program -- ${rerun}`));
  }

  return { line, finish };
}

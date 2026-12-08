/** Starts Next.js (`dev` or `start`) on the first free port of PORT (default 3000) and the next three; when all four are taken,
it stops whatever listens on the first one and takes it. Works the same on Windows, macOS and Linux from any shell.
Usage in a package script: node scripts/serve.mjs dev|start */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const PORTS_TRIED = 4;
const RELEASE_WAIT_MS = 10_000;

/** Prints `message` and ends the process with a failure code. */
function fail(message) {
  console.error(message);
  process.exit(1);
}

const mode = process.argv[2];
if (mode !== "dev" && mode !== "start") fail("Usage: node scripts/serve.mjs dev|start");
const firstPort = Number(process.env.PORT || 3000);
if (!Number.isInteger(firstPort) || firstPort < 1 || firstPort > 65536 - PORTS_TRIED) fail(`PORT must be a whole number from 1 to ${65536 - PORTS_TRIED}, got "${process.env.PORT}".`);

/** Whether `port` can be listened on, both on every interface and on the loopback address another server might hold alone. */
async function isFree(port) {
  const canListen = (host) =>
    new Promise((resolveFree) => {
      const server = createServer();
      server.once("error", () => resolveFree(false));
      server.listen({ port, host }, () => server.close(() => resolveFree(true)));
    });
  return (await canListen(undefined)) && (await canListen("127.0.0.1"));
}

/** Process ids listening on TCP `port` on Linux, from the kernel's socket tables, which need no extra tools. */
function linuxListeningProcesses(port) {
  const portHex = port.toString(16).toUpperCase().padStart(4, "0");
  const inodes = new Set();
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    if (!existsSync(table)) continue;
    for (const line of readFileSync(table, "utf8").split("\n").slice(1)) {
      const columns = line.trim().split(/\s+/);
      if (columns[1]?.endsWith(`:${portHex}`) && columns[3] === "0A") inodes.add(`socket:[${columns[9]}]`);
    }
  }
  const pids = [];
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (readdirSync(`/proc/${pid}/fd`).some((fd) => inodes.has(readlinkSync(`/proc/${pid}/fd/${fd}`)))) pids.push(Number(pid));
    } catch {
      /** A process that ended, or one this user may not inspect. */
    }
  }
  return pids;
}

/** Process ids listening on TCP `port`: netstat on Windows (a listening row's foreign address is 0.0.0.0:0 or [::]:0, matched
instead of the state word, which Windows translates), the kernel's tables on Linux, lsof on macOS. */
function listeningProcesses(port) {
  if (process.platform === "linux") return linuxListeningProcesses(port).filter((pid) => pid !== process.pid);
  if (process.platform === "win32") {
    const table = spawnSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8" }).stdout ?? "";
    const tableV6 = spawnSync("netstat", ["-ano", "-p", "TCPv6"], { encoding: "utf8" }).stdout ?? "";
    const pids = `${table}\n${tableV6}`
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .filter((columns) => (columns[2] === "0.0.0.0:0" || columns[2] === "[::]:0") && columns[1]?.endsWith(`:${port}`))
      .map((columns) => Number(columns[4]));
    return [...new Set(pids)].filter((pid) => pid > 0 && pid !== process.pid);
  }
  const lsof = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" });
  return [...new Set((lsof.stdout ?? "").split(/\s+/).map(Number))].filter((pid) => pid > 0 && pid !== process.pid);
}

/** Ends `pids`: taskkill on Windows (whole process tree, forced), else `signal`; a process already gone is skipped. */
function stopProcesses(pids, signal) {
  for (const pid of pids) {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      continue;
    }
    try {
      process.kill(pid, signal);
    } catch {
      /** Already gone, or owned by another user, which the wait below reports. */
    }
  }
}

/** Stops every process listening on `port` and waits until the port is free. */
async function takeOver(port) {
  const pids = listeningProcesses(port);
  if (pids.length === 0) fail(`Ports ${firstPort}-${firstPort + PORTS_TRIED - 1} are busy and the program holding ${port} could not be found; free one and try again.`);
  console.log(`Ports ${firstPort}-${firstPort + PORTS_TRIED - 1} are all busy; stopping process ${pids.join(", ")} on port ${port}.`);
  stopProcesses(pids, "SIGTERM");
  for (let waited = 0; waited < RELEASE_WAIT_MS; waited += 250) {
    if (await isFree(port)) return;
    if (waited === RELEASE_WAIT_MS / 2) stopProcesses(pids, "SIGKILL");
    await sleep(250);
  }
  fail(`Port ${port} is still busy; the process holding it may belong to another user (try again with administrator rights).`);
}

/** The port to serve on: the first free one, or the first port once its holder is stopped. */
async function choosePort() {
  for (let port = firstPort; port < firstPort + PORTS_TRIED; port += 1) {
    if (await isFree(port)) {
      if (port !== firstPort) console.log(`Port ${firstPort} is busy; using ${port}.`);
      return port;
    }
  }
  await takeOver(firstPort);
  return firstPort;
}

/** Next.js allows one dev server per project and records it in .next/dev/lock; when that server is alive, point to it instead
of starting a second one, which Next.js would refuse. A missing, unreadable or stale lock changes nothing. */
function runningDevServer() {
  try {
    const lock = JSON.parse(readFileSync(new URL("../.next/dev/lock", import.meta.url), "utf8"));
    process.kill(lock.pid, 0);
    return typeof lock.appUrl === "string" ? lock.appUrl : null;
  } catch {
    return null;
  }
}

if (mode === "dev") {
  const running = runningDevServer();
  if (running) {
    console.log(`The app's dev server is already running at ${running}; open it there, or stop that server to start a new one.`);
    process.exit(0);
  }
}

const port = await choosePort();
const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
/** Next.js runs in this process, so stopping this command (Ctrl+C or closing the terminal) always stops the server with it. */
process.argv = [process.argv[0], nextBin, mode, "--port", String(port)];
await import(pathToFileURL(nextBin).href);

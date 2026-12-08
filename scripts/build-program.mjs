/** Builds the program into target/deploy/unliq.so with Agave's cargo build-sbf in Docker, the same way on every
system (cargo build-sbf does not run on Windows). The first run downloads the toolchain into Docker volumes and takes several minutes. Usage: npm run build:program */

import { buildProgram, capture, requireDocker, startToolchain } from "./solana-toolchain.mjs";

requireDocker();
const toolchain = startToolchain({ writable: true });
buildProgram(toolchain);
const programId = capture(toolchain, "solana address -k target/deploy/unliq-keypair.json", "Could not read the program address.");
toolchain.stop();
console.log(`Built target/deploy/unliq.so for program ${programId}`);

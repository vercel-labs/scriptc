#!/usr/bin/env node

/**
 * The `scriptc` command.
 *
 * Runs the native compiler from this package's bin/ directory. On the first
 * run it materializes that compiler from the installed platform package and
 * points the package manager's bin entry at it, so later runs skip Node.
 * The package declares no install scripts: npm 12, pnpm and bun block
 * dependency install scripts by default, so first use is the install.
 */

import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  hostNativePackage,
  installNativeCli,
  installedNativeCli,
} from "./scripts/install-native.mjs";
import { linkNativeBin } from "./scripts/link-native-bin.mjs";

const packageRoot = realpathSync(dirname(fileURLToPath(import.meta.url)));

function packageVersion() {
  try {
    return JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")).version;
  } catch {
    return "";
  }
}

function failure(error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`scriptc: ${message}\n`);
  const name = packageVersion();
  try {
    const packageName = hostNativePackage();
    if (name !== "")
      process.stderr.write(
        `Fix: npm install -D ${packageName}@${name} (or the matching pnpm, yarn or bun command)\n`,
      );
  } catch {
    // No native package exists for this host, so there is no install to name.
  }
  process.exitCode = 1;
}

let command;
try {
  command = installedNativeCli(packageRoot) ?? installNativeCli(packageRoot);
  linkNativeBin(packageRoot, command);
} catch (error) {
  failure(error);
}

if (command !== undefined) {
  const child = spawn(command, process.argv.slice(2), { stdio: "inherit" });
  // A signal sent to this Node process (kill <launcher pid>, a service
  // manager, a job control signal) must reach the compiler too. Without
  // forwarding, Node dies and leaves the native compiler running.
  const forwarded =
    process.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"];
  const forward = (signal) => {
    try {
      child.kill(signal);
    } catch {
      // The child already exited; its exit event reports the result.
    }
  };
  for (const signal of forwarded) process.on(signal, forward);
  child.on("error", (error) => {
    process.stderr.write(`scriptc: cannot run ${command}: ${error.message}\n`);
    process.exitCode = 1;
  });
  child.on("exit", (code, signal) => {
    for (const signalName of forwarded) process.removeListener(signalName, forward);
    if (signal !== null) {
      // Reproduce the child's signal death, as an exec would have.
      process.kill(process.pid, signal);
    } else {
      process.exitCode = code ?? 0;
    }
  });
}

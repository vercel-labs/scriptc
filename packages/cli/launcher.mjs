#!/usr/bin/env node

/**
 * The `scriptc` command.
 *
 * Runs the native compiler from this package's bin/ directory. On the first
 * run it materializes that compiler from the installed platform package, so
 * the command works when the package manager did not run install scripts:
 * npm 12, pnpm and bun block dependency install scripts by default. The
 * postinstall script performs the same install, and points the package
 * manager's bin entry at the native compiler, when scripts are allowed; this
 * launcher is the path that always works.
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
  child.on("error", (error) => {
    process.stderr.write(`scriptc: cannot run ${command}: ${error.message}\n`);
    process.exitCode = 1;
  });
  child.on("exit", (code, signal) => {
    if (signal !== null) process.kill(process.pid, signal);
    else process.exitCode = code ?? 0;
  });
}

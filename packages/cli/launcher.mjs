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
import { devEntryUrl } from "./scripts/dev-entry.mjs";
import { linkNativeBin } from "./scripts/link-native-bin.mjs";

const packageRoot = realpathSync(dirname(fileURLToPath(import.meta.url)));

/** `scriptc dev` and `scriptc cache warm node` run in this Node process: they
 * spawn the pinned Node.js release and never load the native compiler. */
async function runDevelopmentCommand(args) {
  // A dev program's own commands (`dev --compare`) must reach this launcher,
  // even when it was invoked through node_modules/.bin/scriptc.
  process.env["SCRIPTC_DEV_LAUNCHER"] ??= fileURLToPath(import.meta.url);
  const { main, runCacheWarmNode } = await import(devEntryUrl(packageRoot));
  if (args[0] === "dev") return main(args.slice(1));
  const rest = args.slice(2);
  const quiet = rest.includes("--quiet");
  const profiles = rest.filter((argument) => !argument.startsWith("-"));
  if (!profiles.includes("node")) return null;
  const status = await runCacheWarmNode([], { quiet });
  if (status !== 0) return status;
  const remaining = rest.filter((argument) => argument !== "node" && argument !== "--quiet");
  if (remaining.length === 0) return 0;
  const command = installedNativeCli(packageRoot) ?? installNativeCli(packageRoot);
  linkNativeBin(packageRoot, command);
  return new Promise((resolveExit) => {
    const child = spawn(command, ["cache", "warm", ...remaining], { stdio: "inherit" });
    child.on("exit", (code) => resolveExit(code ?? 0));
  });
}

const commandArgs = process.argv.slice(2);
const development =
  commandArgs[0] === "dev" ||
  (commandArgs[0] === "cache" &&
    commandArgs[1] === "warm" &&
    commandArgs.slice(2).includes("node"));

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

if (development) {
  try {
    const status = await runDevelopmentCommand(commandArgs);
    process.exitCode = status ?? 0;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${detail.startsWith("scriptc dev:") ? "" : "scriptc dev: "}${detail}\n`);
    process.exitCode = 1;
  }
} else {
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
}

// `scriptc dev`: one command for the Node.js development loop.
//
// It runs the project's TypeScript on the pinned Node.js release with type
// stripping, the scriptc module conditions and the bundled @scriptc/*
// shims. `--watch` restarts on edits, `dev test` runs node:test the same
// way, and `--compare` runs the program both ways and compares the output.
// Users who never run it download nothing and install nothing.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, watch } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { compareLanes, describeDifferences } from "./compare.mjs";
import { nodeCacheRoot, devCacheRoot, prepareCacheRoot } from "./paths.mjs";
import { resolveNodeBinary } from "./node-binary.mjs";
import { discoverEntry, projectRootOf, watchedFile } from "./project.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, "..");
const pinnedNodeVersion = JSON.parse(
  readFileSync(join(here, "node-manifest.json"), "utf8"),
).nodeVersion;

const USAGE = `scriptc dev — run and test TypeScript/JavaScript on pinned Node.js ${pinnedNodeVersion} with scriptc parity

Usage:
  scriptc dev [file.ts|.js] [options] [-- <args...>]
  scriptc dev test [files...] [options] [-- <test args...>]

Options:
  --watch                 restart when project files change (test: node --test --watch)
  --compare               run both Node.js and the compiled binary, and diff the output
  --define <K=V>          set process.env.NAME to a JSON string (repeatable)
  --node <path|system>    use a specific Node.js 24+ binary instead of the pinned one
  --no-clear              do not clear the terminal before a watch restart
  --quiet                 suppress scriptc dev status messages
  -h, --help              show this help
`;

const DEV_OPTIONS = {
  watch: { type: "boolean", default: false },
  compare: { type: "boolean", default: false },
  define: { type: "string", multiple: true },
  node: { type: "string" },
  "no-clear": { type: "boolean", default: false },
  quiet: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
};

/** Splits the arguments at the first `--`; everything after it belongs to the
 * program or test runner. */
export function splitPassthrough(argv) {
  const at = argv.indexOf("--");
  return at < 0
    ? { own: argv, passthrough: [] }
    : { own: argv.slice(0, at), passthrough: argv.slice(at + 1) };
}

function parseOwn(argv) {
  try {
    return parseArgs({ args: argv, options: DEV_OPTIONS, allowPositionals: true });
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
    throw new Error(`scriptc dev: ${message}\n\n${USAGE}`);
  }
}

function parseDefines(values) {
  const env = {};
  for (const argument of values ?? []) {
    const at = argument.indexOf("=");
    if (at < 0) throw new Error(`--define=${argument}: expected process.env.NAME=<JSON string>`);
    const key = argument.slice(0, at);
    if (!/^process\.env\.[A-Za-z_][A-Za-z0-9_]*$/.test(key))
      throw new Error(`--define=${argument}: only process.env.NAME may be defined`);
    let value;
    try {
      value = JSON.parse(argument.slice(at + 1));
    } catch {
      value = undefined;
    }
    if (typeof value !== "string")
      throw new Error(
        `--define=${argument}: the value must be a JSON string, as in --define='${key}="value"'`,
      );
    env[key.slice("process.env.".length)] = value;
  }
  return env;
}

/** The `--import` value. Node reads a bare Windows path as a URL scheme, so
 * the child always receives a file URL. */
export function registerUrl(registerPath) {
  return pathToFileURL(registerPath).href;
}

/** The flags every child gets. */
function nodeFlags(registerPath, options) {
  return [
    "--experimental-transform-types",
    "--disallow-code-generation-from-strings",
    "--enable-source-maps",
    "--conditions=scriptc",
    "--disable-warning=ExperimentalWarning",
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    ...(options.testWatch ? ["--watch"] : []),
    "--import",
    registerUrl(registerPath),
  ];
}

function refusalPath() {
  const shipped = join(here, "refusals.json");
  if (existsSync(shipped)) return shipped;
  const sibling = join(packageRoot, "..", "experimental", "refusals.json");
  if (existsSync(sibling)) return sibling;
  throw new Error("scriptc dev: the bundled refusal data is missing; reinstall scriptc");
}

/** Directories that may hold the bundled @scriptc/* shims, most specific
 * first. A packed scriptc carries dev/shims; a source checkout has the
 * sibling packages. */
export function shimRoots() {
  const roots = [join(here, "shims"), join(packageRoot, "..")];
  return roots.filter((root) => existsSync(root));
}

function devEnvironment(projectRoot, options, extra = {}) {
  const values = {
    ...process.env,
    ...options.defines,
    SCRIPTC_DEV_PROJECT_ROOT: projectRoot,
    SCRIPTC_DEV_SHIMS: JSON.stringify(shimRoots()),
    SCRIPTC_DEV_REFUSALS: refusalPath(),
    SCRIPTC_DEV_CACHE_DIR: devCacheRoot(),
    SCRIPTC_DEV_NODE_VERSION: readManifest().nodeVersion,
    ...extra,
  };
  return values;
}

function readManifest() {
  return JSON.parse(readFileSync(join(here, "node-manifest.json"), "utf8"));
}

async function pinnedNode(options, projectRoot) {
  const manifest = readManifest();
  return resolveNodeBinary({
    projectRoot,
    nodeOption: options.node,
    quiet: options.quiet,
    log: (message) => process.stderr.write(`scriptc dev: ${message}\n`),
    cacheRoot: nodeCacheRoot(),
    manifest,
  });
}

function runInherit(command, args, options) {
  return new Promise((resolveExit, reject) => {
    const child = spawn(command, args, { stdio: "inherit", env: options.env });
    const forwarded =
      process.platform === "win32" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"];
    const forward = (signal) => {
      try {
        child.kill(signal);
      } catch {
        // Already exited.
      }
    };
    for (const signal of forwarded) process.on(signal, forward);
    child.on("error", (error) => {
      for (const signal of forwarded) process.removeListener(signal, forward);
      reject(error);
    });
    child.on("exit", (code, signal) => {
      for (const signal of forwarded) process.removeListener(signal, forward);
      if (signal !== null) {
        process.kill(process.pid, signal);
        resolveExit(128);
      } else resolveExit(code ?? 0);
    });
    options.onChild?.(child);
  });
}

function runCaptured(command, args, env) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("exit", (code, signal) =>
      resolveRun({ exitCode: signal === null ? (code ?? 0) : 128, stdout, stderr }),
    );
  });
}

function entryFor(positionals) {
  const first = positionals[0];
  if (first === undefined) return { entry: null, programArgs: [] };
  const entry = resolve(process.cwd(), first);
  if (!existsSync(entry)) throw new Error(`scriptc dev: ${first} does not exist`);
  return { entry, programArgs: positionals.slice(1) };
}

async function watchProject(projectRoot, options, restart) {
  let timer = null;
  let pending = null;
  const watcher = watch(projectRoot, { recursive: true }, (_event, filename) => {
    if (filename === null) return;
    const path = resolve(projectRoot, filename.toString());
    if (!watchedFile(projectRoot, path)) return;
    pending = path;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (pending === null) return;
      const changed = pending;
      pending = null;
      restart(changed);
    }, 50);
  });
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}

async function runOnce(options) {
  const { own, passthrough } = splitPassthrough(options.argv);
  const parsed = parseOwn(own);
  const values = parsed.values;
  const { entry: explicitEntry, programArgs } = entryFor(parsed.positionals);
  if (values.watch && values.compare)
    throw new Error("scriptc dev: --watch and --compare cannot be combined");
  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  const entry = explicitEntry ?? discoverEntry(process.cwd()).path;
  const projectRoot = projectRootOf(entry);
  const runOptions = {
    ...options,
    node: values.node,
    defines: parseDefines(values.define),
    quiet: values.quiet || options.quiet,
  };
  const node = await pinnedNode(runOptions, projectRoot);
  const registerPath = join(here, "register.mjs");
  const args = [...nodeFlags(registerPath, {}), entry, ...[...programArgs, ...passthrough]];
  const env = devEnvironment(projectRoot, runOptions, {
    SCRIPTC_DEV_TSCONFIG_CWD: dirname(entry),
  });
  if (values.compare) {
    const compareEnv = devEnvironment(projectRoot, runOptions, {
      TZ: "UTC",
      LANG: "C",
      SCRIPTC_DEV_TSCONFIG_CWD: dirname(entry),
    });
    delete compareEnv["NODE_TEST_CONTEXT"];
    const nodeRun = await runCaptured(node.binary, args, compareEnv);
    const native = await buildAndRun(
      entry,
      [...programArgs, ...passthrough],
      projectRoot,
      runOptions,
      values.define ?? [],
    );
    if (native === null) return 1;
    const differences = compareLanes(nodeRun, native.run, { normalize: false });
    if (differences === null) {
      process.stdout.write(
        `✔ ${relative(process.cwd(), entry) || entry} matches the scriptc build\n`,
      );
      return 0;
    }
    process.stderr.write(
      `${describeDifferences(relative(process.cwd(), entry) || entry, differences)}\n`,
    );
    return 1;
  }
  if (!values.watch) return runInherit(node.binary, args, { env });
  let child = spawn(node.binary, args, { stdio: "inherit", env });
  let restart = null;
  let notifyRestart = null;
  const close = await watchProject(projectRoot, runOptions, (changed) => {
    restart = changed;
    if (notifyRestart !== null) {
      const notify = notifyRestart;
      notifyRestart = null;
      notify();
    }
    try {
      child.kill("SIGTERM");
    } catch {
      // The child already exited; the loop below waits for the edit.
    }
  });
  const stop = () => {
    close();
    try {
      child.kill("SIGTERM");
    } catch {
      // The child already exited.
    }
    process.exit(128);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  for (;;) {
    const { code, signal } = await new Promise((resolveExit) => {
      child.once("exit", (exitCode, exitSignal) =>
        resolveExit({ code: exitCode, signal: exitSignal }),
      );
    });
    if (restart === null) {
      if (signal !== null) {
        close();
        process.kill(process.pid, signal);
        return 128;
      }
      // A program that finished stays in the loop: its next edit runs it
      // again, as a server's would.
      if (!runOptions.quiet && process.stderr.isTTY)
        process.stderr.write(
          `scriptc dev: program exited (code ${code ?? 0}); waiting for changes\n`,
        );
      await new Promise((resolveWait) => {
        notifyRestart = resolveWait;
      });
    }
    if (!runOptions.quiet && process.stderr.isTTY)
      process.stderr.write(`scriptc dev: restarting (${relative(projectRoot, restart)} changed)\n`);
    if (!runOptions.quiet && process.stdout.isTTY && !values["no-clear"])
      process.stdout.write("\x1b[2J\x1b[0;0H");
    restart = null;
    child = spawn(node.binary, args, { stdio: "inherit", env });
  }
}

async function runTests(options) {
  const { own, passthrough } = splitPassthrough(options.argv);
  const parsed = parseOwn(own);
  const values = parsed.values;
  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (values.compare)
    throw new Error(
      "scriptc dev test: --compare is not supported; use the dual-run reporter to compare a test file",
    );
  const files = parsed.positionals.map((path) => resolve(process.cwd(), path));
  for (const file of files)
    if (!existsSync(file)) throw new Error(`scriptc dev test: ${file} does not exist`);
  const projectRoot = projectRootOf(files[0] ?? process.cwd());
  const runOptions = {
    ...options,
    node: values.node,
    defines: parseDefines(values.define),
    quiet: values.quiet || options.quiet,
    testWatch: values.watch,
  };
  const node = await pinnedNode(runOptions, projectRoot);
  const registerPath = join(here, "register.mjs");
  // Runner options come before the positional test files; Node treats
  // everything after a positional file as another positional.
  const args = ["--test", ...nodeFlags(registerPath, runOptions), ...passthrough, ...files];
  return runInherit(node.binary, args, {
    env: devEnvironment(projectRoot, runOptions, { SCRIPTC_DEV_TSCONFIG_CWD: projectRoot }),
  });
}

/** Builds `entry` with the scriptc CLI and runs it. Returns null after
 * printing a build failure. */
async function buildAndRun(entry, programArgs, projectRoot, options, defineArgs = []) {
  const cacheRoot = prepareCacheRoot(devCacheRoot(), "SCRIPTC_DEV_CACHE_DIR or SCRIPTC_CACHE_DIR");
  const directory = mkdtempSync(join(cacheRoot, "compare-"));
  const output = join(directory, process.platform === "win32" ? "program.exe" : "program");
  try {
    const invocation = scriptcInvocation();
    const build = await runCaptured(
      invocation.command,
      [
        ...invocation.prefix,
        "build",
        entry,
        "-o",
        output,
        ...defineArgs.map((argument) => `--define=${argument}`),
      ],
      devEnvironment(projectRoot, options, { TZ: "UTC", LANG: "C" }),
    );
    if (build.exitCode !== 0) {
      process.stderr.write(build.stderr || build.stdout || "scriptc build failed\n");
      return null;
    }
    const env = devEnvironment(projectRoot, options);
    delete env["NODE_TEST_CONTEXT"];
    env["TZ"] = "UTC";
    env["LANG"] = "C";
    const run = await runCaptured(output, programArgs, env);
    return { run };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** How to run the scriptc command that shares this launcher. */
export function scriptcInvocation() {
  const explicit = process.env["SCRIPTC_DEV_SCRIPTC"];
  if (explicit) return { command: explicit, prefix: [] };
  const launcherFromEnvironment = process.env["SCRIPTC_DEV_LAUNCHER"];
  if (launcherFromEnvironment)
    return { command: process.execPath, prefix: [launcherFromEnvironment] };
  const self = fileURLToPath(import.meta.url);
  if (
    process.argv[1] &&
    resolve(process.argv[1]) !== self &&
    /\.(?:mjs|cjs|js|ts|mts)$/.test(process.argv[1])
  )
    return { command: process.execPath, prefix: [...process.execArgv, process.argv[1]] };
  const packagedLauncher = join(packageRoot, "launcher.mjs");
  if (existsSync(packagedLauncher))
    return { command: process.execPath, prefix: [packagedLauncher] };
  return { command: process.platform === "win32" ? "scriptc.cmd" : "scriptc", prefix: [] };
}

/** `scriptc cache warm node`: installs the pinned Node.js binary without
 * running a program, for CI setup and offline images. Extra runtime
 * profiles are left to the compiler's own cache warm. */
export async function runCacheWarmNode(args, { quiet = false } = {}) {
  const manifest = readManifest();
  const node = await resolveNodeBinary({
    projectRoot: process.cwd(),
    quiet,
    log: (message) => process.stderr.write(`scriptc dev: ${message}\n`),
    cacheRoot: nodeCacheRoot(),
    manifest,
  });
  process.stdout.write(`${node.binary}\n`);
  return 0;
}

/** The entry point the launcher and src/main.ts call. */
export async function main(argv, options = {}) {
  const { own } = splitPassthrough(argv);
  let parsed;
  try {
    parsed = parseOwn(own);
  } catch {
    parsed = null;
  }
  if (parsed?.positionals[0] === "test") {
    const index = argv.indexOf("test");
    return runTests({ ...options, argv: [...argv.slice(0, index), ...argv.slice(index + 1)] });
  }
  return runOnce({ ...options, argv });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${detail.startsWith("scriptc dev:") ? "" : "scriptc dev: "}${detail}\n`);
    process.exitCode = 1;
  }
}

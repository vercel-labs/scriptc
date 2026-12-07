import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Ts7Api as ConnectedTs7Api } from "./api.js";
import { checkerBackend, hostTscTsExecutable, installedPackage } from "./checker-backend.js";
import { Ts7RpcClient } from "./rpc-client.js";
import { TS7_FILE_SYSTEM_CALLBACKS, type Ts7FileSystem } from "./rpc-filesystem.js";
import { spawnTs7Wire } from "./rpc-process.js";

const require = createRequire(import.meta.url);
const packageRoot = dirname(require.resolve("typescript/package.json"));

/** tsgo's executable from the installed `typescript` package, resolved the
 * way the package's own `lib/getExePath.js` does but read from disk instead
 * of loaded: a computed `require` has no scriptc lowering, so the compiler
 * could not build itself with one. */
function tsgoExePath(): string {
  const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
    name?: string;
    bin?: Record<string, string>;
  };
  const pkgName = typeof pkg.name === "string" ? pkg.name : "typescript";
  const baseName = pkgName.startsWith("@") ? pkgName.split("/")[1]! : pkgName;
  const expectedBinName = baseName === "typescript" ? "tsc" : "tsgo";
  const binNames = pkg.bin !== undefined && typeof pkg.bin === "object" ? Object.keys(pkg.bin) : [];
  if (binNames.length !== 1 || binNames[0] !== expectedBinName)
    throw new Error(
      `Expected ${pkgName} to declare exactly one bin entry named ${expectedBinName}.`,
    );
  const expectedPackage = `${baseName}-${process.platform}-${process.arch}`;
  const platformRoot = installedPackage(packageRoot, `@typescript/${expectedPackage}`);
  if (platformRoot === undefined)
    throw new Error(
      `Unable to resolve @typescript/${expectedPackage}. Either your platform is unsupported, or you are missing the package on disk.`,
    );
  let exe = join(platformRoot, "lib", expectedBinName);
  if (process.platform === "win32") {
    exe += ".exe";
    if (exe.length >= 248) exe = `\\\\?\\${exe}`;
  }
  if (!existsSync(exe)) throw new Error(`Executable not found: ${exe}`);
  return exe;
}

/** Platform-package discovery and process creation remain at the host
 * boundary. The session itself uses no SDK implementation or Node process.
 * The executable is tsc-ts's (`hostTscTsExecutable`), or tsgo's with
 * `SCRIPTC_CHECKER=tsgo`. */
export function ts7Executable(): string {
  return checkerBackend() === "tsgo" ? tsgoExePath() : hostTscTsExecutable();
}

/** tsgo's executable, from the `typescript` package, whichever checker compiles. */
export function tsgoExecutable(): string {
  return tsgoExePath();
}

export class Ts7Api extends ConnectedTs7Api {
  constructor(options: { cwd: string; fs: Ts7FileSystem; collectTiming?: boolean }) {
    const timing = options.collectTiming ?? false;
    const args = ["--api", "--cwd", options.cwd, `--callbacks=${TS7_FILE_SYSTEM_CALLBACKS}`];
    if (timing) args.push("--timing");
    const rpc = new Ts7RpcClient(spawnTs7Wire(ts7Executable(), args));
    // tsc-ts repeats objects it already sent as their ids when asked; tsgo
    // does not take the parameter.
    super(rpc, options.fs, timing, checkerBackend() === "tsc-ts");
  }
}

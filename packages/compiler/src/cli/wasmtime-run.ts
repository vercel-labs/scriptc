/* The component-model host `scriptc run` starts for a wasm32-wasip2 build.
 * WASI 0.2 needs a component-model runtime; wasmtime is the one this target
 * is tested with. The guest namespace matches the Node.js runner used for
 * wasm32-wasi: the caller's working tree is `/`, the platform temp directory
 * is `/tmp`, and the environment spells those paths as guest paths. */
import { tmpdir } from "node:os";
import { wasiGuestPath } from "../wasi-paths.js";
import { wasiEnvironment, wasiPreopens } from "./wasi-paths.js";

export function wasmtimeCommand(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env["SCRIPTC_WASMTIME"];
  return explicit === undefined || explicit === "" ? "wasmtime" : explicit;
}

export function wasmtimeMissingMessage(command: string): string {
  return (
    `wasm32-wasip2 components run on a component-model host, and scriptc could not start ${command}.\n` +
    "Install wasmtime 50.0.0 or newer from https://wasmtime.dev and put it on PATH, " +
    "or set SCRIPTC_WASMTIME to its path. `scriptc build` needs no runtime."
  );
}

export function wasmtimeComponentRunArgs(
  binary: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  hostTmp: string = tmpdir(),
): string[] {
  const args = ["run", "--argv0", wasiGuestPath(binary, cwd, hostTmp) ?? binary];
  // wasmtime inherits the host environment by default. Passing the guest's
  // environment explicitly keeps PWD/HOME/TMPDIR at the guest namespace the
  // Node.js WASI runner exposes, instead of the host's absolute paths.
  for (const [name, value] of Object.entries(wasiEnvironment(env, cwd, hostTmp)))
    args.push("--env", `${name}=${value}`);
  for (const [guest, host] of Object.entries(wasiPreopens(cwd, hostTmp)))
    args.push("--dir", `${host}::${guest}`);
  args.push(binary);
  return args;
}

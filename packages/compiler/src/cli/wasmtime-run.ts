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

/** The guest namespace and the command that starts it: the arguments, and the
 * environment the child process carries. Wasmtime reads `--env NAME` as "pass
 * the host's value of NAME through", so the values live in the child's
 * environment and never appear in argv, where any other local user on a shared
 * host can read them from the process list. */
export interface WasmtimeComponentRun {
  args: string[];
  env: NodeJS.ProcessEnv;
}

export function wasmtimeComponentRun(
  binary: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  hostTmp: string = tmpdir(),
): WasmtimeComponentRun {
  const guest = wasiEnvironment(env, cwd, hostTmp);
  const args = ["run", "--argv0", wasiGuestPath(binary, cwd, hostTmp) ?? binary];
  // The guest's PWD/HOME/TMPDIR stay at the namespace the Node.js WASI runner
  // exposes, and every name in it is forwarded from the child's environment.
  for (const name of Object.keys(guest)) args.push("--env", name);
  for (const [guestPath, host] of Object.entries(wasiPreopens(cwd, hostTmp)))
    args.push("--dir", `${host}::${guestPath}`);
  args.push(binary);
  return { args, env: guest };
}

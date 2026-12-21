/** Synchronous WASI 0.2 component wrap for the statically compiled native
 * compiler (no node:fs/promises or util.promisify). */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RuntimePackError } from "./runtime-pack-core.js";
import {
  WASI_ADAPTER_MANIFEST,
  missingWasmToolsError,
  parseWasiAdapterEntry,
  temporaryComponentPath,
  wasmToolsCommand,
  wasmToolsComponentArgs,
  wasmToolsFailedError,
  type WasiComponentAdapter,
  type WasiComponentKind,
} from "./wasi-component-core.js";

function spawnFailureDetail(
  stderr: string | undefined,
  stdout: string | undefined,
  message: string | undefined,
  status: number | null,
  signal: NodeJS.Signals | null,
): string {
  const errText = stderr !== undefined && stderr.trim().length > 0 ? stderr.trimEnd() : "";
  const outText = stdout !== undefined && stdout.trim().length > 0 ? stdout.trimEnd() : "";
  if (errText !== "" && outText !== "") return `${errText}\n\ncompiler stdout:\n${outText}`;
  if (errText !== "") return errText;
  if (outText !== "") return `compiler stdout:\n${outText}`;
  if (message !== undefined && message.trim() !== "") return message;
  if (signal !== null) return `killed by signal ${signal}`;
  return `exited with status ${status ?? 1}`;
}

/** The verified adapter file for a component kind, read synchronously from the
 * runtime pack root. */
export function selectNativeWasiComponentAdapter(
  packRoot: string,
  packageName: string,
  kind: WasiComponentKind,
): WasiComponentAdapter {
  let manifestText: string;
  try {
    manifestText = readFileSync(join(packRoot, WASI_ADAPTER_MANIFEST), "utf8");
  } catch {
    throw new RuntimePackError(
      `could not read ${packageName}/${WASI_ADAPTER_MANIFEST}: reinstall @scriptc/runtime-wasm32-wasi at the same version as scriptc`,
      "invalid",
    );
  }
  const { entry, wasmtime } = parseWasiAdapterEntry(manifestText, packageName, kind);
  const path = join(packRoot, entry.path);
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new RuntimePackError(
      `WASI component adapter is missing from ${packageName}: ${entry.path}`,
      "invalid",
    );
  }
  if (
    bytes.length !== entry.size ||
    createHash("sha256").update(bytes).digest("hex") !== entry.sha256
  ) {
    throw new RuntimePackError(
      `WASI component adapter does not match its pinned SHA-256: ${entry.path}`,
      "invalid",
    );
  }
  return { kind, path, sha256: entry.sha256, wasmtime };
}

/** Wrap the linked preview1 module at modulePath into a WASI 0.2 component,
 * in place. Writes a sibling file first so a failed wrap leaves the linked
 * module untouched. */
export function wrapNativeWasiComponent(options: {
  packRoot: string;
  packageName: string;
  kind: WasiComponentKind;
  modulePath: string;
  env?: NodeJS.ProcessEnv;
}): WasiComponentAdapter {
  const env = options.env ?? process.env;
  const adapter = selectNativeWasiComponentAdapter(
    options.packRoot,
    options.packageName,
    options.kind,
  );
  const command = wasmToolsCommand(env);
  const temporary = temporaryComponentPath(options.modulePath);
  const result = spawnSync(
    command,
    wasmToolsComponentArgs(options.modulePath, adapter.path, temporary),
    {
      encoding: "utf8",
      env,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.error !== undefined) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      /* Ignore cleanup failure after a spawn error. */
    }
    const errno = result.error as NodeJS.ErrnoException;
    if (errno.code === "ENOENT") throw missingWasmToolsError();
    throw wasmToolsFailedError(
      options.modulePath,
      spawnFailureDetail(
        result.stderr,
        result.stdout,
        result.error.message,
        result.status,
        result.signal,
      ),
    );
  }
  if (result.status !== 0 || result.signal !== null) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      /* Ignore cleanup failure after a tool error. */
    }
    throw wasmToolsFailedError(
      options.modulePath,
      spawnFailureDetail(result.stderr, result.stdout, undefined, result.status, result.signal),
    );
  }
  try {
    renameSync(temporary, options.modulePath);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      /* Ignore cleanup failure after a rename error. */
    }
    throw error;
  }
  return adapter;
}

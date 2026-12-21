/** The WASI 0.2 component wrap for wasm32-wasip2.
 *
 * scriptc emits the same WASI Preview 1 core module for wasm32-wasip2 as for
 * wasm32-wasi. After linking, `wasm-tools component new` composes that module
 * with the Bytecode Alliance's preview1 adapter, producing a component whose
 * imports and exports are the `wasi:*@0.2` interfaces.
 *
 * The adapter is not fetched at build time. Both variants ship inside
 * @scriptc/runtime-wasm32-wasi under wasi-adapters/ with their size and
 * SHA-256 pinned in that directory's adapters.json, and every use verifies
 * the bytes before wasm-tools reads them. A replaced or truncated adapter
 * fails the build instead of entering the output.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { subprocessFailureDetail } from "./native/process.js";
import { RuntimePackError, type RuntimePackSelection } from "./runtime-pack.js";
import {
  WASI_ADAPTER_MANIFEST,
  WASM_TOOLS_TESTED_VERSION,
  missingWasmToolsError,
  parseWasiAdapterEntry,
  temporaryComponentPath,
  wasmToolsCommand,
  wasmToolsComponentArgs,
  wasmToolsFailedError,
  type WasiComponentAdapter,
  type WasiComponentKind,
} from "./wasi-component-core.js";

const execFileAsync = promisify(execFile);

export { WASM_TOOLS_TESTED_VERSION, wasmToolsCommand };
export type { WasiComponentAdapter, WasiComponentKind };

/** The verified adapter file for a component kind. The bytes are read and
 * hashed on every call, so a cache, package manager, or user edit that
 * replaced the vendored file stops the build rather than entering it. */
export async function selectWasiComponentAdapter(
  pack: RuntimePackSelection,
  kind: WasiComponentKind,
): Promise<WasiComponentAdapter> {
  const packageName = pack.manifest.package;
  let manifestText: string;
  try {
    manifestText = await readFile(join(pack.root, WASI_ADAPTER_MANIFEST), "utf8");
  } catch {
    throw new RuntimePackError(
      `could not read ${packageName}/${WASI_ADAPTER_MANIFEST}: reinstall @scriptc/runtime-wasm32-wasi at the same version as scriptc`,
      "invalid",
    );
  }
  const { entry, wasmtime } = parseWasiAdapterEntry(manifestText, packageName, kind);
  const path = join(pack.root, entry.path);
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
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
 * in place. wasm-tools writes a sibling file first, so a failed wrap leaves
 * the linked module as it was and no partial component at the output path. */
export async function wrapWasiComponent(options: {
  pack: RuntimePackSelection;
  kind: WasiComponentKind;
  modulePath: string;
  env?: NodeJS.ProcessEnv;
}): Promise<void> {
  const env = options.env ?? process.env;
  const adapter = await selectWasiComponentAdapter(options.pack, options.kind);
  const command = wasmToolsCommand(env);
  const temporary = temporaryComponentPath(options.modulePath);
  try {
    await execFileAsync(
      command,
      wasmToolsComponentArgs(options.modulePath, adapter.path, temporary),
      { env, maxBuffer: 16 * 1024 * 1024 },
    );
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      throw missingWasmToolsError();
    }
    throw wasmToolsFailedError(options.modulePath, subprocessFailureDetail(error));
  }
  try {
    await rename(temporary, options.modulePath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

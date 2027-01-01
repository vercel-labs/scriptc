/** Shared validation, invocation and diagnostic helpers for the WASI 0.2
 * component wrap (used by both the async Node linker and the synchronous
 * native compiler). */
import { basename, dirname, join, normalize, sep } from "node:path";
import { NativeCodegenError } from "./native-codegen-core.js";
import { RuntimePackError } from "./runtime-pack-core.js";

export type WasiComponentKind = "command" | "reactor";

/** Directory and manifest, relative to the runtime pack's package root. */
export const WASI_ADAPTER_DIRECTORY = "wasi-adapters";
export const WASI_ADAPTER_MANIFEST = `${WASI_ADAPTER_DIRECTORY}/adapters.json`;

/** The wasm-tools release this target is tested with. Older releases may
 * understand an earlier `wasi:*` world; the diagnostic names this one. */
export const WASM_TOOLS_TESTED_VERSION = "1.264.0";

export interface WasiAdapterManifestEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface WasiAdapterManifest {
  schema: string;
  wasmtime: string;
  adapters: Record<string, WasiAdapterManifestEntry>;
}

export interface WasiComponentAdapter {
  kind: WasiComponentKind;
  path: string;
  sha256: string;
  /** The wasmtime release the adapter was built for, from the manifest. */
  wasmtime: string;
}

export function parseWasiAdapterEntry(
  manifestText: string,
  packageName: string,
  kind: WasiComponentKind,
): { entry: WasiAdapterManifestEntry; wasmtime: string } {
  let manifest: WasiAdapterManifest;
  try {
    manifest = JSON.parse(manifestText) as WasiAdapterManifest;
  } catch {
    throw new RuntimePackError(
      `could not read ${packageName}/${WASI_ADAPTER_MANIFEST}: reinstall @scriptc/runtime-wasm32-wasi at the same version as scriptc`,
      "invalid",
    );
  }
  const entry = manifest.adapters?.[kind];
  if (
    typeof manifest.wasmtime !== "string" ||
    typeof entry?.path !== "string" ||
    normalize(entry.path).split(sep).join("/") !==
      `${WASI_ADAPTER_DIRECTORY}/${basename(entry.path)}`
  ) {
    throw new RuntimePackError(
      `WASI component adapter manifest has no valid ${kind} entry: ${WASI_ADAPTER_MANIFEST}`,
      "invalid",
    );
  }
  if (
    !Number.isSafeInteger(entry.size) ||
    entry.size <= 0 ||
    !/^[0-9a-f]{64}$/.test(entry.sha256)
  ) {
    throw new RuntimePackError(
      `WASI component adapter manifest has no valid ${kind} entry: ${WASI_ADAPTER_MANIFEST}`,
      "invalid",
    );
  }
  return { entry, wasmtime: manifest.wasmtime };
}

/** The wasm-tools invocation scriptc runs: SCRIPTC_WASM_TOOLS, or the
 * wasm-tools on PATH. */
export function wasmToolsCommand(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env["SCRIPTC_WASM_TOOLS"];
  return explicit === undefined || explicit === "" ? "wasm-tools" : explicit;
}

export function wasmToolsComponentArgs(
  modulePath: string,
  adapterPath: string,
  outputPath: string,
): string[] {
  return [
    "component",
    "new",
    modulePath,
    "--adapt",
    `wasi_snapshot_preview1=${adapterPath}`,
    "-o",
    outputPath,
  ];
}

export function temporaryComponentPath(modulePath: string): string {
  return join(dirname(modulePath), `.${basename(modulePath)}.${process.pid}.component.wasm`);
}

export function missingWasmToolsError(): NativeCodegenError {
  return new NativeCodegenError(
    "SC3004",
    `wasm32-wasip2 builds wrap the linked WASI Preview 1 module into a component with wasm-tools, and no wasm-tools executable was found.\n` +
      `Install wasm-tools ${WASM_TOOLS_TESTED_VERSION} or newer from https://github.com/bytecodealliance/wasm-tools and put it on PATH, or set SCRIPTC_WASM_TOOLS to its path.`,
  );
}

export function wasmToolsFailedError(modulePath: string, detail: string): NativeCodegenError {
  return new NativeCodegenError(
    "SC3004",
    `wasm-tools component new failed for ${basename(modulePath)}:\n${detail}`,
  );
}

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
import { basename, dirname, join, normalize, sep } from "node:path";
import { promisify } from "node:util";
import { NativeCodegenError } from "./native-codegen-core.js";
import { subprocessFailureDetail } from "./native/process.js";
import { RuntimePackError, type RuntimePackSelection } from "./runtime-pack.js";

const execFileAsync = promisify(execFile);

export type WasiComponentKind = "command" | "reactor";

/** Directory and manifest, relative to the runtime pack's package root. */
const ADAPTER_DIRECTORY = "wasi-adapters";
const ADAPTER_MANIFEST = `${ADAPTER_DIRECTORY}/adapters.json`;

/** The wasm-tools release this target is tested with. Older releases may
 * understand an earlier `wasi:*` world; the diagnostic names this one. */
export const WASM_TOOLS_TESTED_VERSION = "1.264.0";

interface AdapterManifestEntry {
  path: string;
  size: number;
  sha256: string;
}

interface AdapterManifest {
  schema: string;
  wasmtime: string;
  adapters: Record<string, AdapterManifestEntry>;
}

export interface WasiComponentAdapter {
  kind: WasiComponentKind;
  path: string;
  sha256: string;
  /** The wasmtime release the adapter was built for, from the manifest. */
  wasmtime: string;
}

function adapterEntry(manifest: AdapterManifest, kind: WasiComponentKind): AdapterManifestEntry {
  const entry = manifest.adapters?.[kind];
  if (
    typeof manifest.wasmtime !== "string" ||
    typeof entry?.path !== "string" ||
    normalize(entry.path).split(sep).join("/") !== `${ADAPTER_DIRECTORY}/${basename(entry.path)}`
  ) {
    throw new RuntimePackError(
      `WASI component adapter manifest has no valid ${kind} entry: ${ADAPTER_MANIFEST}`,
      "invalid",
    );
  }
  if (
    !Number.isSafeInteger(entry.size) ||
    entry.size <= 0 ||
    !/^[0-9a-f]{64}$/.test(entry.sha256)
  ) {
    throw new RuntimePackError(
      `WASI component adapter manifest has no valid ${kind} entry: ${ADAPTER_MANIFEST}`,
      "invalid",
    );
  }
  return entry;
}

/** The verified adapter file for a component kind. The bytes are read and
 * hashed on every call, so a cache, package manager, or user edit that
 * replaced the vendored file stops the build rather than entering it. */
export async function selectWasiComponentAdapter(
  pack: RuntimePackSelection,
  kind: WasiComponentKind,
): Promise<WasiComponentAdapter> {
  const packageName = pack.manifest.package;
  let manifest: AdapterManifest;
  try {
    manifest = JSON.parse(
      await readFile(join(pack.root, ADAPTER_MANIFEST), "utf8"),
    ) as AdapterManifest;
  } catch {
    throw new RuntimePackError(
      `could not read ${packageName}/${ADAPTER_MANIFEST}: reinstall @scriptc/runtime-wasm32-wasi at the same version as scriptc`,
      "invalid",
    );
  }
  const entry = adapterEntry(manifest, kind);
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
  return { kind, path, sha256: entry.sha256, wasmtime: manifest.wasmtime };
}

/** The wasm-tools invocation scriptc runs: SCRIPTC_WASM_TOOLS, or the
 * wasm-tools on PATH. */
export function wasmToolsCommand(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env["SCRIPTC_WASM_TOOLS"];
  return explicit === undefined || explicit === "" ? "wasm-tools" : explicit;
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
  const temporary = join(
    dirname(options.modulePath),
    `.${basename(options.modulePath)}.${process.pid}.component.wasm`,
  );
  try {
    await execFileAsync(
      command,
      [
        "component",
        "new",
        options.modulePath,
        "--adapt",
        `wasi_snapshot_preview1=${adapter.path}`,
        "-o",
        temporary,
      ],
      { env, maxBuffer: 16 * 1024 * 1024 },
    );
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      throw new NativeCodegenError(
        "SC3004",
        `wasm32-wasip2 builds wrap the linked WASI Preview 1 module into a component with wasm-tools, and no wasm-tools executable was found.\n` +
          `Install wasm-tools ${WASM_TOOLS_TESTED_VERSION} or newer from https://github.com/bytecodealliance/wasm-tools and put it on PATH, or set SCRIPTC_WASM_TOOLS to its path.`,
      );
    }
    throw new NativeCodegenError(
      "SC3004",
      `wasm-tools component new failed for ${basename(options.modulePath)}:\n${subprocessFailureDetail(error)}`,
    );
  }
  try {
    await rename(temporary, options.modulePath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

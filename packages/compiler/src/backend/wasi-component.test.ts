import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  selectWasiComponentAdapter,
  wrapWasiComponent,
  wasmToolsCommand,
} from "./wasi-component.js";
import {
  selectNativeWasiComponentAdapter,
  wrapNativeWasiComponent,
} from "./wasi-component-native.js";
import { NativeCodegenError } from "./native-codegen-core.js";
import type { RuntimePackSelection } from "./runtime-pack.js";

const dirs: string[] = [];
afterEach(async () =>
  Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))),
);

async function fixture(bytes = Buffer.from("preview1 adapter")) {
  const root = await mkdtemp(join(tmpdir(), "scriptc-wasi-adapter-"));
  dirs.push(root);
  const path = "wasi-adapters/wasi_snapshot_preview1.command.wasm";
  await mkdir(join(root, "wasi-adapters"));
  await writeFile(join(root, path), bytes);
  await writeFile(
    join(root, "wasi-adapters/adapters.json"),
    JSON.stringify({
      schema: "scriptc.wasi-adapters.v1",
      wasmtime: "50.0.0",
      adapters: {
        command: {
          path,
          size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      },
    }),
  );
  const pack = {
    root,
    manifest: { package: "@scriptc/runtime-wasm32-wasi" },
  } as unknown as RuntimePackSelection;
  return { pack, root, path };
}

describe("the WASI 0.2 component adapter", () => {
  test("verifies the vendored bytes against the pinned size and hash", async () => {
    const { pack, root, path } = await fixture();
    await expect(selectWasiComponentAdapter(pack, "command")).resolves.toMatchObject({
      kind: "command",
      path: join(root, path),
      wasmtime: "50.0.0",
    });
  });

  test("refuses bytes that do not match the pin", async () => {
    const { pack, root, path } = await fixture();
    await writeFile(join(root, path), Buffer.from("replaced adapter"));
    await expect(selectWasiComponentAdapter(pack, "command")).rejects.toMatchObject({
      name: "RuntimePackError",
      message: expect.stringContaining("pinned SHA-256"),
    });
  });

  test("refuses a missing adapter or manifest entry", async () => {
    const { pack, root, path } = await fixture();
    await rm(join(root, path));
    await expect(selectWasiComponentAdapter(pack, "command")).rejects.toMatchObject({
      message: expect.stringContaining("is missing"),
    });
    await expect(selectWasiComponentAdapter(pack, "reactor")).rejects.toMatchObject({
      message: expect.stringContaining("no valid reactor entry"),
    });
  });

  test("names wasm-tools from SCRIPTC_WASM_TOOLS when set", () => {
    expect(wasmToolsCommand({})).toBe("wasm-tools");
    expect(wasmToolsCommand({ SCRIPTC_WASM_TOOLS: "/opt/wasm-tools" })).toBe("/opt/wasm-tools");
  });

  test("reports a missing wasm-tools with install guidance", async () => {
    const { pack } = await fixture();
    const modulePath = join(pack.root, "program.wasm");
    await writeFile(modulePath, Buffer.from("\0asm"));
    const failure = await wrapWasiComponent({
      pack,
      kind: "command",
      modulePath,
      env: { SCRIPTC_WASM_TOOLS: join(pack.root, "missing-wasm-tools") },
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NativeCodegenError);
    expect((failure as NativeCodegenError).diagnosticCode).toBe("SC3004");
    expect((failure as NativeCodegenError).message).toContain("wasm-tools 1.264.0");
    // The linked module is untouched when the wrap cannot run.
    expect(await readFile(modulePath)).toEqual(Buffer.from("\0asm"));
  });

  test("the synchronous native adapter helper verifies bytes and reports missing wasm-tools", async () => {
    const { pack, root, path } = await fixture();
    expect(selectNativeWasiComponentAdapter(root, pack.manifest.package, "command")).toMatchObject({
      kind: "command",
      path: join(root, path),
      wasmtime: "50.0.0",
    });

    const modulePath = join(root, "program.wasm");
    await writeFile(modulePath, Buffer.from("\0asm"));
    let failure: unknown;
    try {
      wrapNativeWasiComponent({
        packRoot: root,
        packageName: pack.manifest.package,
        kind: "command",
        modulePath,
        env: { SCRIPTC_WASM_TOOLS: join(root, "missing-wasm-tools") },
      });
    } catch (error: unknown) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(NativeCodegenError);
    expect((failure as NativeCodegenError).diagnosticCode).toBe("SC3004");
    expect((failure as NativeCodegenError).message).toContain("wasm-tools 1.264.0");
    expect(await readFile(modulePath)).toEqual(Buffer.from("\0asm"));

    await writeFile(join(root, path), Buffer.from("tampered adapter"));
    expect(() => selectNativeWasiComponentAdapter(root, pack.manifest.package, "command")).toThrow(
      /pinned SHA-256/,
    );
  });
});

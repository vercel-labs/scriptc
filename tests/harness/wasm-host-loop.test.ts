// @requires-wasi-runtime-pack: needs @scriptc/runtime-wasm32-wasi/runtime-pack.json.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WASI } from "node:wasi";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compileLibrary, type CompileLibraryOptions } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const fixture = join(import.meta.dirname, "../library-mode/wasm-host-loop");
const hasZig = spawnSync("zig", ["version"]).status === 0;
const hasWasmPack = existsSync(join(repoRoot, "packages/runtime-wasm32-wasi/runtime-pack.json"));

describe.skipIf(!hasZig || !hasWasmPack)("Wasm host-loop reactor", () => {
  let directory: string;
  let module: WebAssembly.Module;
  let oldTarget: string | undefined;
  beforeAll(async () => {
    oldTarget = process.env["SCRIPTC_TARGET"];
    process.env["SCRIPTC_TARGET"] = "wasm32-wasi";
    directory = await mkdtemp("/tmp/scriptc-wasm-host-loop-");
    const profile = JSON.parse(await readFile(join(fixture, "profile.json"), "utf8")) as {
      entry: string;
    };
    profile.entry = join(fixture, "lib.ts");
    const profilePath = join(directory, "profile.json");
    await writeFile(profilePath, JSON.stringify(profile, null, 2));
    const result = await compileLibrary({
      profilePath,
      outDir: directory,
    } as CompileLibraryOptions);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    module = new WebAssembly.Module(await readFile(result.archivePath));
  });
  afterAll(async () => {
    if (oldTarget === undefined) delete process.env["SCRIPTC_TARGET"];
    else process.env["SCRIPTC_TARGET"] = oldTarget;
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  test("exports the pump and op symbols and imports each declared operation", () => {
    const exports = WebAssembly.Module.exports(module).map((e) => e.name);
    for (const name of [
      "whl_loop_init",
      "whl_loop_step",
      "whl_next_deadline",
      "whl_poll_fds",
      "whl_loop_shutdown",
      "whl_op_resolve",
      "whl_op_reject",
      "whl_op_cancel",
    ])
      expect(exports).toContain(name);
    const imports = WebAssembly.Module.imports(module)
      .filter((e) => e.module === "scriptc")
      .map((e) => e.name);
    expect(imports).toContain("echo");
    expect(imports).toContain("panic");
  });

  test("timers, microtasks, host operations and finally run under the host pump", async () => {
    const wasi = new WASI({ version: "preview1" });
    let api: Record<string, any>;
    const instance = new WebAssembly.Instance(module, {
      ...wasi.getImportObject(),
      scriptc: {
        echo: (handle: number, ptr: number, len: number) => {
          // Echo two bytes back, settling synchronously inside dispatch.
          expect(len).toBe(2);
          const out = api.scriptc_alloc(2);
          new Uint8Array(api.memory.buffer, out, 2).set([9, 9]);
          const st = api.whl_op_resolve(handle, out, 2);
          api.scriptc_free(out);
          if (st !== 0) throw new Error(`resolve status ${st}`);
        },
        panic: (ptr: number, len: number) => {
          throw new Error(new TextDecoder().decode(new Uint8Array(api.memory.buffer, ptr, len)));
        },
      },
    });
    api = instance.exports as Record<string, any>;
    wasi.initialize(instance);
    if (api.whl_loop_init() < 0) throw new Error("init failed");
    api.whl_run();
    for (let i = 0; i < 1000; i++) {
      const status = api.whl_loop_step(-1);
      if (status < 0) throw new Error(`step status ${status}`);
      const deadlinePtr = api.scriptc_alloc(8);
      const ds = api.whl_next_deadline(deadlinePtr);
      const deadline = new DataView(api.memory.buffer).getFloat64(deadlinePtr, true);
      api.scriptc_free(deadlinePtr);
      if (ds < 0) throw new Error(`deadline status ${ds}`);
      if (status === 0 && deadline < 0) break;
      if (deadline > 0) await new Promise((resolve) => setTimeout(resolve, deadline));
    }
    expect(api.whl_summary()).toBe(601);
    if (api.whl_loop_shutdown() !== 0) throw new Error("shutdown failed");
  });

  function instantiate(callbacks: {
    echo: (handle: number, ptr: number, len: number) => void;
    panic: (ptr: number, len: number) => never;
  }): { api: Record<string, any>; wasi: WASI } {
    const wasi = new WASI({ version: "preview1" });
    let api: Record<string, any>;
    const instance = new WebAssembly.Instance(module, {
      ...wasi.getImportObject(),
      scriptc: {
        echo: (handle: number, ptr: number, len: number) => callbacks.echo(handle, ptr, len),
        panic: (ptr: number, len: number) => callbacks.panic(ptr, len),
      },
    });
    api = instance.exports as Record<string, any>;
    wasi.initialize(instance);
    return { api, wasi };
  }

  test("a host-operation handler cannot re-enter an ordinary export", () => {
    let api!: Record<string, any>;
    let trapped = false;
    ({ api } = instantiate({
      echo: () => {
        try {
          api.whl_summary();
        } catch (error) {
          trapped = true;
          throw error;
        }
      },
      panic: (ptr, len) => {
        throw new Error(new TextDecoder().decode(new Uint8Array(api.memory.buffer, ptr, len)));
      },
    }));
    expect(api.whl_loop_init()).toBe(0);
    expect(() => api.whl_run()).toThrow(/SC4026/);
    expect(trapped).toBe(true);
  });

  test("loop shutdown invalidates pending operations and frees their slots", () => {
    const handles: number[] = [];
    const { api } = instantiate({
      echo: (handle) => handles.push(handle),
      panic: () => {
        throw new Error("panic");
      },
    });
    expect(api.whl_loop_init()).toBe(0);
    api.whl_begin();
    expect(handles.length).toBe(1);
    const stale = handles[0]!;
    expect(api.whl_loop_shutdown()).toBe(0);
    expect(api.whl_loop_init()).toBe(0);
    const out = api.scriptc_alloc(1);
    const status = api.whl_op_resolve(stale, out, 0);
    api.scriptc_free(out);
    expect(status).toBe(-7); // SCRIPTC_LOOP_E_NOT_FOUND
    api.whl_begin();
    expect(handles.length).toBe(2);
    expect(handles[1]).not.toBe(stale);
    expect(api.whl_loop_shutdown()).toBe(0);
  });

  test("caught payload throws do not reserve operation slots", () => {
    const { api } = instantiate({
      echo: () => {
        throw new Error("a throwing payload must not reach the import");
      },
      panic: (ptr, len) => {
        throw new Error(new TextDecoder().decode(new Uint8Array(api.memory.buffer, ptr, len)));
      },
    });
    expect(api.whl_loop_init()).toBe(0);
    expect(api.whl_churn()).toBe(80);
    expect(api.whl_loop_shutdown()).toBe(0);
  });

  test("budget rejection never dispatches handle 0 to the host", () => {
    let echoCalls = 0;
    let api!: Record<string, any>;
    ({ api } = instantiate({
      echo: () => {
        echoCalls++;
      },
      panic: (ptr, len) => {
        throw new Error(new TextDecoder().decode(new Uint8Array(api.memory.buffer, ptr, len)));
      },
    }));
    expect(api.whl_loop_init()).toBe(0);
    api.whl_overflow_budget();
    for (let i = 0; i < 100 && api.whl_overflow_budget_result() === 0; i++) {
      if (api.whl_loop_step(-1) < 0) throw new Error("step failed");
    }
    expect(api.whl_overflow_budget_result()).toBe(1);
    expect(echoCalls).toBe(16);
    expect(api.whl_loop_shutdown()).toBe(0);
  });
});

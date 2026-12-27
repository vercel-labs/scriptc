import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");

/* Function sections and --gc-sections keep the units the owner query never
 * reaches (timers, promises, fs) out of the link. */
test.runIf(process.platform === "linux")(
  "builtin statics: the owner query keeps answers for immortal functions only",
  async () => {
    const bin = join(testDir, "build", "test_builtin_statics");
    await buildCFixture({
      output: bin,
      sources: [
        join(testDir, "test_builtin_statics.c"),
        ...[
          "scr_builtin_values.c",
          "scr_json.c",
          "scr_dyn_class_test.c",
          "scr_bigint.c",
          "scr_string.c",
          "scr_array.c",
          "scr_context.c",
          "scr_arena.c",
          "scr_map.c",
          "scr_exception.c",
          "scr_error.c",
          "scr_number.c",
          "scr_console.c",
          "scr_closure.c",
          "scr_object.c",
          "scr_union.c",
          "scr_cycle.c",
          "scr_alloc.c",
          "scr_lib.c",
          "scr_hash.c",
          "scr_url.c",
          "scr_url_params.c",
          "scr_path.c",
          "scr_bytes.c",
          "scr_shared.c",
          "scr_bytes_io.c",
        ].map((file) => join(srcDir, file)),
      ],
      flags: [
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        "-fsanitize=address",
        "-DSCR_RC_AUDIT",
        "-ffunction-sections",
        "-fdata-sections",
        "-D_GNU_SOURCE",
        "-I",
        srcDir,
        "-Wl,--gc-sections",
      ],
      libraries: ["-lm"],
    });
    const { stderr } = await execFileAsync(bin);
    expect(stderr.trim()).toBe("all builtin statics tests passed");
  },
);

/* The worker build links the executable runtime's base units so each script
 * thread has its own statics state: a second thread starts from an empty
 * cache, and the context's cleanup resets each thread's statics state. */
test.runIf(process.platform === "linux")(
  "builtin statics: the owner cache is per thread and reset by the context's cleanup",
  async () => {
    const bin = join(testDir, "build", "test_builtin_statics_workers");
    await buildCFixture({
      output: bin,
      sources: [
        join(testDir, "test_builtin_statics.c"),
        join(srcDir, "scr_builtin_values.c"),
        ...EXECUTABLE_RUNTIME_SOURCES.map((file) => join(srcDir, file)),
      ],
      flags: [
        "-std=c11",
        "-O1",
        "-pthread",
        "-DSCR_WORKERS",
        "-DSCR_RC_AUDIT",
        "-fsanitize=address,undefined",
        "-Wno-deprecated-declarations",
        "-ffunction-sections",
        "-fdata-sections",
        "-D_GNU_SOURCE",
        "-I",
        srcDir,
        "-Wl,--gc-sections",
      ],
      libraries: ["-lm"],
    });
    const { stderr } = await execFileAsync(bin, [], {
      env: { ...process.env, UBSAN_OPTIONS: "halt_on_error=1" },
    });
    expect(stderr.trim()).toBe("all builtin statics tests passed");
  },
);

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

// The symbol unit installs the registered custom-inspect symbol, and the
// assert unit answers symbols the runtime's other units call into.
const EXTRA_SOURCES = ["scr_symbol.c", "scr_assert.c"];

/* An argument error's "Received" tail asks the value's [util.inspect.custom]
 * first: a program that redacts a field there must not see it printed by the
 * message the runtime throws. A value without one keeps the fields, exactly
 * as before. */
test("an argument error renders a value through its custom inspector", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-brief-custom-"));
  try {
    const bin = join(dir, "brief-custom");
    await execFileAsync("clang", [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : []),
      ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
      join(import.meta.dirname, "scr_brief_custom.test.c"),
      ...[...EXECUTABLE_RUNTIME_SOURCES, ...EXTRA_SOURCES].map((name) =>
        join(import.meta.dirname, name),
      ),
      "-lm",
      "-o",
      bin,
    ]);
    const result = await execFileAsync(bin, [], {
      env: { ...process.env, UBSAN_OPTIONS: "halt_on_error=1" },
    });
    expect(result.stdout).toBe(
      [
        "custom symbol installed: ok",
        "redacting inspector: The argument 'options' is invalid. Received [redacted]",
        "redacting inspector: ok",
        "no inspector: The argument 'options' is invalid. Received { token: 'hunter2' }",
        "no inspector: ok",
        "argument error inspect checks passed",
        "",
      ].join("\n"),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

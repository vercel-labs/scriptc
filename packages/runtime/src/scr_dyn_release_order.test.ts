import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

let dir = "";
let bin = "";

/* The RC audit is on in both lanes: a pass that traces a freed slot leaves
 * counts that no longer add up, and the audit reports the values it could
 * not reclaim at exit. Under SCRIPTC_SAN the build adds ASan/UBSan, which
 * also catches the NULL memmove of an empty unshift or splice. */
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-dyn-release-order-"));
  bin = join(dir, "dyn-release-order");
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-g",
    "-Wall",
    "-Wextra",
    "-pthread",
    "-DSCR_RC_AUDIT",
    ...(sanitize ? ["-fsanitize=address,undefined"] : []),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
    join(import.meta.dirname, "scr_dyn_release_order.test.c"),
    ...[
      ...EXECUTABLE_RUNTIME_SOURCES,
      "scr_dyn_invoke.c",
      "scr_async_dyn.c",
      "scr_events.c",
      "scr_symbol.c",
      "scr_assert.c",
    ].map((name) => join(import.meta.dirname, name)),
    ...(process.platform === "linux" ? ["-lm"] : []),
    "-o",
    bin,
  ]);
}, 300000);

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

const cases = [
  "sealed-shift",
  "array-delete",
  "set-prototype",
  "symbol-placeholder",
  "splice-remove",
  "empty-moves",
];

test.skipIf(process.platform === "win32").each(cases)(
  "%s leaves every traced slot owned when a release runs a collector pass",
  async (name) => {
    const result = await execFileAsync(bin, [name], { timeout: 120000 });
    expect(result.stdout).toBe(`${name} ok\n`);
    expect(result.stderr).toBe("");
  },
);

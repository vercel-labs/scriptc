import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native/runtime-inputs.js";

const exec = promisify(execFile);
const runtime = fileURLToPath(new URL(".", import.meta.url));

/* Valid sequences, every truncation of a multi-byte lead, lone continuation
 * bytes, overlong leads, and ASCII around them. Node's decoder writes one
 * U+FFFD for a maximal subpart, so its length counts one unit for each. */
const CASES = [
  "61",
  "6162",
  "c3a9",
  "61c3a9",
  "f09f9880",
  "61f09f9880",
  "61f0",
  "61f09f",
  "61f09f98",
  "f09f98",
  "f0",
  "e2",
  "61e282",
  "9f",
  "619f62",
  "61e282ac62",
  "80",
  "8080",
  "c0",
  "61ff62",
];

test("a raw byte string counts and reads its units as Node does", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-str-cursor-"));
  try {
    const bin = join(dir, "cursor");
    await exec("zig", [
      "cc",
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-D_GNU_SOURCE",
      join(runtime, "scr_str_cursor.test.c"),
      join(runtime, "scr_str_cp.c"),
      ...EXECUTABLE_RUNTIME_SOURCES.map((s) => join(runtime, s)),
      "-lm",
      "-lunwind",
      "-o",
      bin,
    ]);
    for (const hex of CASES) {
      const bytes = Buffer.from(hex, "hex");
      const decoded = bytes.toString("utf8");
      const { stdout, stderr } = await exec(bin, [hex], { timeout: 60000 });
      expect(stderr).toBe("");
      const length = Number(/^length (\d+)$/m.exec(stdout)![1]);
      expect({ hex, length }).toEqual({ hex, length: decoded.length });
      const sliced = /^sliced ([0-9a-f]*)$/m.exec(stdout)![1];
      expect({ hex, sliced }).toEqual({ hex, sliced: hex });
      // A 32-bit target cannot hold a 2^32 index: the reads answer their
      // sentinel (-1) instead of the conversion wrapping to the first unit.
      expect(/^far (-?\d+) (-?\d+)$/m.exec(stdout)!.slice(1)).toEqual(["-1", "-1"]);
      const units = [...stdout.matchAll(/^unit (\d+) ([0-9a-f]+)$/gm)];
      expect({ hex, units: units.length }).toEqual({ hex, units: decoded.length });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 240000);

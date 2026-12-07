import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compileLibrary } from "../src/index.js";

test("a library archive links and runs node:util deep equality", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-library-util-"));
  try {
    const entry = join(dir, "entry.ts");
    writeFileSync(
      entry,
      `
import { isDeepStrictEqual } from "node:util";
export function compare(): number {
  const sample = { ids: [1, 2], detail: { recorded: true } };
  const equal = isDeepStrictEqual(sample, { detail: { recorded: true }, ids: [1, 2] });
  const different = isDeepStrictEqual(sample, { ids: [2, 1], detail: { recorded: true } });
  return Number(equal) + 2 * Number(different);
}
`,
    );
    const profilePath = join(dir, "profile.json");
    writeFileSync(
      profilePath,
      JSON.stringify({
        profile_format: 1,
        name: "library-util",
        entry: "entry.ts",
        emission: "llvm",
        abi: {
          prefix: "util_compare_",
          init_symbol: "util_compare_init",
          sink_register_symbol: "util_compare_sink",
          instance_per_thread: true,
        },
        exports: [{ export: "compare", symbol: "util_compare_run", params: [], returns: "f64" }],
      }),
    );
    const result = await compileLibrary({ profilePath, outDir: join(dir, "out") });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    if (!result.ok || process.env["SCRIPTC_PORTABLE_ONLY"] === "1") return;
    const host = join(dir, "host.c");
    const binary = join(dir, "host");
    writeFileSync(
      host,
      '#include <stdio.h>\nextern void util_compare_init(void); extern double util_compare_run(void);\nint main(void) { util_compare_init(); printf("%.0f\\n", util_compare_run()); }\n',
    );
    execFileSync("clang", [host, result.archivePath, "-lm", "-o", binary]);
    const expected = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { compare } from ${JSON.stringify(entry)}; console.log(compare());`,
      ],
      { encoding: "utf8" },
    );
    expect(execFileSync(binary, { encoding: "utf8" })).toBe(expected);
    expect(expected).toBe("1\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

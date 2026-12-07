/* A method call on a union with a Map or Set arm lowers the receiver and the
 * argument list once, then dispatches the call per arm. Lowering the whole
 * call under every arm doubled the work per nesting level, so a nested
 * `has()` chain never finished at depth 24. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyze } from "@scriptc/compiler";
import { expect, test } from "vitest";

test("a union member declared as an accessor keeps the fence", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-union-accessor-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(
      entry,
      `class View {
  get has() {
    return (key: string) => key === 'a'
  }
}
function run(rows: Map<string, number> | View): boolean {
  return rows.has('a')
}
console.log(run(new Map()))
`,
    );
    const { coverage } = analyze(entry);
    expect(coverage.diagnostics.some((d) => d.code === "SC2020")).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a nested union method call lowers in linear work", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-union-nesting-"));
  try {
    let expression = "true";
    for (let depth = 0; depth < 24; depth++) expression = `u.has(${expression})`;
    const entry = join(dir, "main.ts");
    writeFileSync(
      entry,
      `const u: Map<boolean, number> | Set<boolean> = new Set<boolean>()\nconsole.log(${expression})\n`,
    );
    expect(analyze(entry).coverage.diagnostics).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

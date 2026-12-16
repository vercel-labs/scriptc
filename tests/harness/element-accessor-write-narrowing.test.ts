/* An element write whose receiver is a maybe-undefined instance still answers
 * through the instance's own member write: the receiver narrows to the arm it
 * holds, and a missing element throws Node's TypeError. Only a class VALUE
 * receiver (`C["x"] = v`, including a conditional heritage's union of class
 * values) takes the static accessor's setter path. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const outDir = join(
  import.meta.dirname,
  "../../node_modules/.cache/scriptc-tests/element-accessor-write",
);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

interface Run {
  readonly stdout: string;
  readonly code: number;
}

async function run(command: string, args: readonly string[]): Promise<Run> {
  try {
    const result = await execFileAsync(command, args as string[], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    return { stdout: result.stdout, code: 0 };
  } catch (error) {
    const failed = error as { stdout?: string; code?: number };
    return { stdout: failed.stdout ?? "", code: failed.code ?? 1 };
  }
}

test("an element accessor write on a maybe-undefined instance narrows the receiver", async () => {
  const source = [
    "class NodeView {",
    "  readonly name: string;",
    "  writes = 0;",
    '  value = "initial";',
    "  constructor(name: string) {",
    "    this.name = name;",
    "  }",
    "  get text(): string {",
    "    return this.value;",
    "  }",
    "  set text(next: string) {",
    "    this.writes++;",
    "    this.value = next;",
    "  }",
    "}",
    "const list = [new NodeView(\"only\")];",
    '(list[0] as { text: string })["text"] = "bracket";',
    'console.log(list[0]!.value, list[0]!.writes, list[0]!["text"]);',
    "try {",
    '  (list[2] as { text: string })["text"] = "missing";',
    "} catch (error) {",
    '  console.log("missing element", error instanceof TypeError);',
    "}",
    "",
  ].join("\n");
  mkdirSync(outDir, { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), "scriptc-element-accessor-"));
  const file = join(dir, "main.ts");
  writeFileSync(file, source);
  try {
    const outPath = join(outDir, "program");
    const result = await compile(file, { outPath, outDir, sanitize });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = await run(result.binaryPath, []);
    const node = await run("node", [file]);
    expect(native.stdout).toBe(node.stdout);
    expect(native.code).toBe(node.code);
    expect(native.stdout).toContain("missing element true");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

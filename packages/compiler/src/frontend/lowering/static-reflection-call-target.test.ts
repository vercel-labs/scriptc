/* A static wrapper installed on a constructor a call answers
 * (`Object.defineProperty(makeService(), "check", …)`) mutates the same class
 * object as the class's own name, so an ordinary static call has to read the
 * class's live table. The reflection census used to skip every target that was
 * not a name, which left the call direct and the wrapper unread. This pins the
 * call-result spelling to the same lowering the name spelling gets. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrFunction, IrModule } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

function callees(mod: IrModule): string[] {
  const found: string[] = [];
  const visit = (fn: IrFunction): void => {
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (e: IrExpr) => {
        if (e.kind === "call") found.push(e.callee);
        return true;
      },
    });
  };
  for (const fn of mod.functions) visit(fn);
  return found;
}

async function compileProgram(target: string): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-static-call-target-")));
  dirs.push(dir);
  const entry = join(dir, "main.ts");
  await writeFile(
    entry,
    `class Service {
  static check(): string {
    return "allowed";
  }
}

function makeService(): typeof Service {
  return Service;
}

Object.defineProperty(${target}, "check", { value: () => "denied" });

console.log(Service.check());
`,
  );
  const outPath = join(dir, "main.ir.json");
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

test("a wrapper installed on a call's constructor keeps the static call live", async () => {
  const viaCall = callees(await compileProgram("makeService()"));
  // The live-table call the census produces for a reflected class reads the
  // class value's table; the collected static method is not called directly.
  expect(viaCall.some((callee) => callee.startsWith("%dyn.class.call."))).toBe(true);
  expect(viaCall).not.toContain("%Service.static:check");
});

test("the class's own name reaches the same lowering", async () => {
  const viaName = callees(await compileProgram("Service"));
  expect(viaName.some((callee) => callee.startsWith("%dyn.class.call."))).toBe(true);
  expect(viaName).not.toContain("%Service.static:check");
});

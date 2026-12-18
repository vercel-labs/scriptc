/* Node dispatches every `process.emit(...)` through the property, so a
 * program that replaced it must see its replacement run for a DIRECT call as
 * well as for a read. The replacement takes the event name and the arguments
 * as a run-time vector, which is what the dynApply node carries; a program
 * that never assigns process.emit keeps the native walk and no dynApply. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrModule } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function build(source: string): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-emit-dispatch-")));
  dirs.push(dir);
  const entry = join(dir, "main.mjs");
  await writeFile(entry, source);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

function expressionsOf(mod: IrModule): IrExpr[] {
  const found: IrExpr[] = [];
  for (const fn of mod.functions)
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (e) => {
        found.push(e);
        return true;
      },
    });
  return found;
}

function applies(mod: IrModule): (IrExpr & { kind: "dynApply" })[] {
  return expressionsOf(mod).filter(
    (e): e is IrExpr & { kind: "dynApply" } => e.kind === "dynApply",
  );
}

test("a direct process.emit call runs the program's replacement", async () => {
  const mod = await build(`
    process.emit = (name, ...args) => {
      console.log("replacement", name, args.length);
      return true;
    };
    console.log(process.emit("uncaughtException", new Error("x")));
  `);
  const found = applies(mod).filter((e) => e.calleeName === "process.emit");
  expect(found.length).toBeGreaterThan(0);
  // The vector is a checked-dynamic array the runtime applies, not a fixed
  // argument list: that is what lets the event name and its arguments ride
  // the same call shape the read path hands out.
  for (const call of found) expect(call.args.type.kind).toBe("dyn");
});

test("a program that never assigns process.emit keeps the native walk", async () => {
  const mod = await build(`
    console.log(process.emit("uncaughtException", new Error("x")));
  `);
  expect(applies(mod)).toEqual([]);
});

test("a no-argument emit and a computed name both reach the replacement", async () => {
  const noArgs = await build(`
    process.emit = () => {
      console.log("replacement");
      return true;
    };
    console.log(process.emit());
  `);
  expect(applies(noArgs).filter((e) => e.calleeName === "process.emit").length).toBeGreaterThan(0);

  const computed = await build(`
    process.emit = (name) => {
      console.log("replacement", name);
      return true;
    };
    const which = process.env["WHICH"] ?? "custom";
    console.log(process.emit(which));
  `);
  expect(applies(computed).filter((e) => e.calleeName === "process.emit").length).toBeGreaterThan(
    0,
  );
});

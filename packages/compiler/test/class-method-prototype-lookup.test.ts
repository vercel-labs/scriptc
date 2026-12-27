import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrExpr, IrFunction, IrModule } from "../src/ir/ir.js";
import { everyStmtList } from "../src/ir/traverse.js";

async function lowerJs(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-prototype-lookup-"));
  try {
    const entry = join(dir, "main.mjs");
    await writeFile(entry, source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outPath, outDir: dir, outputKind: "ir" });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function expressions(fn: IrFunction): IrExpr[] {
  const found: IrExpr[] = [];
  everyStmtList(fn.body, {
    expr: (e) => {
      found.push(e);
      return true;
    },
    stmt: () => true,
  });
  return found;
}

const callees = (fn: IrFunction): string[] =>
  expressions(fn).flatMap((e) => (e.kind === "call" ? [e.callee] : []));
const libCalls = (fn: IrFunction): string[] =>
  expressions(fn).flatMap((e) => (e.kind === "libCall" ? [e.fn] : []));

// Untyped calls and reads of class methods. The keyed write into
// `this.members` may replace a method on an instance, so the method lookups
// consult the instance's property bag, whose prototype is the class's
// prototype data.
const SOURCE = `
class Small {
  constructor(limit) {
    this.limit = limit;
  }
  check(value) {
    return value < this.limit;
  }
}
class Even {
  check(value) {
    return value % 2 === 0;
  }
}
class Group {
  constructor(table) {
    this.members = {};
    for (const key of Object.keys(table)) this.members[key] = table[key](2);
  }
  count(value) {
    let passed = 0;
    for (const key of Object.keys(this.members)) if (this.members[key].check(value)) passed++;
    return passed;
  }
}
const group = new Group({ small: (limit) => new Small(limit), even: () => new Even() });
let passed = 0;
for (let i = 0; i < 4; i++) passed += group.count(i);
console.log(passed, typeof group.members.small.check);
`;

test("untyped method lookups read an absent bag's prototype instead of creating a bag", async () => {
  const mod = await lowerJs(SOURCE);
  const lookups = mod.functions.filter((f) => f.name.startsWith("%class.branchPropertiesLookup"));
  expect(lookups.map((f) => f.name)).toEqual(
    expect.arrayContaining([
      "%class.branchPropertiesLookup:Small",
      "%class.branchPropertiesLookupOrEmpty:Small",
      "%class.branchPropertiesLookupOrEmpty:Even",
    ]),
  );
  for (const helper of lookups) {
    // An instance without own properties answers its class's prototype data,
    // never a fresh `Object.create` of it per lookup.
    expect(libCalls(helper), helper.name).not.toContain("dyn.objCreate");
    expect(helper.body[0], helper.name).toMatchObject({
      kind: "if",
      cond: { kind: "dynTest", test: "undefined" },
      then: [
        {
          kind: "return",
          value: { kind: "call", callee: `%prototype.data.${helper.name.split(":")[1]}` },
        },
      ],
    });
  }
  // The call's callback and the method read use the lookup helpers.
  const callback = mod.functions.find((f) => f.name.startsWith("%dyn.class.callback."));
  expect(callback && callees(callback)).toContain("%class.branchPropertiesLookupOrEmpty:Small");
  expect(
    mod.functions.some(
      (f) =>
        f.name.startsWith("%dyn.class.property.") &&
        callees(f).includes("%class.branchPropertiesLookup:Small"),
    ),
  ).toBe(true);
});

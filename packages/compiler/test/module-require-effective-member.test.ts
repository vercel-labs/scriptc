// `require` delegates to the module object's EFFECTIVE `require` when it
// runs: the member the Module prototype carries, unless the program replaced
// the member or the whole prototype (`Object.setPrototypeOf(module, …)`,
// `Reflect.setPrototypeOf`, `module.__proto__ = …`). The live dispatch
// therefore compares the module view's prototype with the Module class
// prototype, and asks for an own member too; asking for ownness alone would
// answer the loader for a replaced prototype. The differential cases are
// tests/corpus/module-require-prototype and module-require-live-dispatch.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

type Node = { kind?: string; fn?: string; op?: string; args?: unknown[]; [key: string]: unknown };

const PROGRAM = [
  'function install() { module["require"] = (id) => ({ readFileSync: () => "policy:" + id }); }',
  'console.log(typeof module.require("node:fs").readFileSync);',
  "install();",
  'console.log(String(module.require("node:fs").readFileSync("/x")));',
];

async function compileCjsToIr(body: string[]): Promise<Node> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-effective-require-"));
  try {
    const entry = join(dir, "main.cjs");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, body.join("\n"));
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    expect(result.ok, result.ok ? "" : result.diagnostics.map((d) => d.message).join("\n")).toBe(
      true,
    );
    const module = deserializeModule(await readFile(outPath, "utf8")) as unknown as Node;
    expect(validateModule(module as never)).toEqual([]);
    return module;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every IR node of `kind` under `root`. */
function nodesOf(root: unknown, kind: string, found: Node[] = []): Node[] {
  if (Array.isArray(root)) for (const item of root) nodesOf(item, kind, found);
  else if (root !== null && typeof root === "object") {
    const node = root as Node;
    if (node.kind === kind) found.push(node);
    for (const value of Object.values(node)) nodesOf(value, kind, found);
  }
  return found;
}

test("the live require dispatch compares the prototype with the Module prototype", async () => {
  const module = await compileCjsToIr(PROGRAM);
  const calls = nodesOf(module, "libCall");
  const sameValue = calls.filter((call) => call.fn === "dyn.sameValue");
  expect(sameValue.length).toBeGreaterThan(0);
  const compared = sameValue.map((call) => (call.args ?? []) as Node[]);
  // The prototypes compared are the module view's (a getPrototype read) and
  // the Module class prototype.
  expect(compared.some((args) => args[1]?.fn === "module.ctorPrototype")).toBe(true);
  const protoReads = nodesOf(module, "call").filter((call) =>
    String(call["callee"] ?? "").includes("getPrototype"),
  );
  expect(protoReads.length).toBeGreaterThan(0);
  // The own-member arm stays: a write through `module["require"]` installs one.
  const ownness = calls.filter((call) => {
    if (call.fn !== "dyn.hasOwn") return false;
    const key = (call.args ?? [])[1] as Node | undefined;
    return key?.kind === "strLit" && key["value"] === "require";
  });
  expect(ownness.length).toBeGreaterThan(0);
  const guards = nodesOf(module, "logical").filter((node) => node.op === "||");
  expect(guards.length).toBeGreaterThan(0);
});

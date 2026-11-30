// A namespace read of a class that EVALUATES while the class is defined — an
// immediately invoked function, a static method the static initialization
// calls, a callback handed to a call there — reads the binding in its
// temporal dead zone. Node throws its ReferenceError; a compiled program has
// no checked lowering inside the class's own declaration, so the read keeps
// the cycle-namespace fence and refuses by name instead of answering the
// class value. A read that runs LATER (a top-level function called from the
// static initializer, an arrow called from it) keeps its runtime check and
// throws Node's error; tests/corpus carries that shape.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const BODY = [
  "export class Sink { static own = (() => ns.Sink)(); }",
  "export class Sink { static init() { return ns.Sink; } static own = this.init(); }",
  "export class Sink { static init() { return ns.Sink; } static own = Sink.init(); }",
  "export class Sink { static own = (function () { return ns.Sink; }).call(null); }",
  "export class Sink { static own = [0].map(() => ns.Sink)[0]; }",
  // An async function runs to its first await when it is called, so the read
  // happens during the definition and Node's rejection fails the load: the
  // site keeps the fence like the synchronous forms.
  "export class Sink { static own = (async () => ns.Sink)(); }",
  "export class Sink { static own = (async () => { return ns.Sink; })(); }",
];

async function compileCycle(body: string) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-definition-read-"));
  try {
    await writeFile(join(dir, "main.mjs"), 'import * as ns from "./re.mjs";\n' + body + "\n");
    await writeFile(join(dir, "re.mjs"), 'export { Sink } from "./main.mjs";\n');
    return await compile(join(dir, "main.mjs"), {
      outDir: dir,
      outPath: join(dir, "main.bin"),
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a namespace read that runs while its class is defined refuses by name", async () => {
  for (const body of BODY) {
    const result = await compileCycle(body);
    expect(result.ok, body).toBe(false);
    if (result.ok) continue;
    const refused = result.diagnostics.filter((d) => d.code === "SC1016");
    expect(refused.length, body).toBeGreaterThan(0);
  }
});

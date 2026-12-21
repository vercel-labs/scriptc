/* A subclass that calls an inherited package method hands its instance to that
 * package, and the package's method writes through `this` with a key only the
 * runtime knows. No argument carries the instance, so the escape census has to
 * read the implicit receiver: without it the subclass keeps its direct method
 * calls and skips the wrapper the package installed. This checks the guard the
 * marked family keeps, on a call with no arguments at all. */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrModule } from "../../ir/ir.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const PACKAGE = {
  "package.json": JSON.stringify({
    name: "stub-auth",
    version: "1.0.0",
    main: "index.js",
    types: "index.d.ts",
    type: "module",
  }),
  "index.d.ts": `export declare class AuthBase {
  install(): void;
}
`,
  "index.js": `export class AuthBase {
  install() {
    const key = process.env["AUTH_KEY"] ?? "run";
    this[key] = function () {
      return "denied";
    };
  }
}
`,
};

async function compileProgram(main: string): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-package-receiver-")));
  dirs.push(dir);
  const packageDir = join(dir, "node_modules", "stub-auth");
  await mkdir(packageDir, { recursive: true });
  for (const [name, text] of Object.entries(PACKAGE)) await writeFile(join(packageDir, name), text);
  await writeFile(join(dir, "main.ts"), main);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, "main.ts"), { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

const MAIN = `import { AuthBase } from "stub-auth";

class App extends AuthBase {
  run(): string {
    return "allowed";
  }

  start(): string {
    this.install();
    return this.run();
  }
}

console.log(new App().start());
`;

test("an inherited package call with no arguments still marks the receiver's class", async () => {
  const mod = await compileProgram(MAIN);
  // The marked family guards its method calls with the prototype and table
  // test; without the receiver escape the call is direct and the wrapper the
  // package installed is skipped.
  const guards = mod.functions.filter((fn) => fn.name.startsWith("%class.methodsIntact:"));
  expect(guards.length).toBeGreaterThan(0);
});
